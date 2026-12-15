"""Standalone single-account Shape workout pilot. See the agent README for configuration."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import math
import os
import re
import secrets
import sqlite3
import time
import unicodedata
from collections.abc import AsyncGenerator, Awaitable, Callable, Generator
from contextlib import asynccontextmanager, contextmanager, suppress
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path
from typing import Any, Protocol, TypeGuard
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from pydantic import SecretStr, ValidationError
from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.middleware import Middleware
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import ClientDisconnect, Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from agent import progress_photos, progression
from agent.budget import MemoryBudget
from agent.json_text import has_lone_surrogate, is_lone_surrogate_error
from agent.league_feed import EVENT_KEY_RE
from agent.logs import describe, install, register_secrets
from agent.mcp_server import handle_mcp_get, handle_mcp_post
from agent.miniapp import MAX_PAYLOAD_BYTES, FoodPayload, WaterPayload, WorkoutPayload, catalog_v1
from agent.photo_meal import (
    PHOTO_BODY_READ_TIMEOUT_S,
    PHOTO_DAY_LIMIT,
    PHOTO_ERRORS,
    PHOTO_MAX_BYTES,
    PHOTO_MIMES,
    PHOTO_MIN_BYTES,
    PHOTO_MIN_LIMIT,
    Completion,
    PhotoConfig,
    PhotoError,
    PhotoServices,
    build_draft,
    build_photo_services,
    clean_hint,
    photo_candidates,
    sniff_image,
)
from agent.photo_meal import build_messages as build_photo_messages
from agent.plan_share import plan_payload as share_plan_payload
from agent.plan_share import range_warnings
from agent.progress_photos import PhotoStorage, ProgressPhotoError
from agent.rest_push import ExpiredSubscription, RestPush
from agent.settings import TranscribeSettings
from agent.sheet_client import SheetClient, write_outcome
from agent.storage import coaching, product_pilot
from agent.storage.auth import hash_ip, validate_slug
from agent.storage.exercise_match import EQUIPMENT, MAX_SECONDARY_MUSCLES
from agent.storage.plan_templates import list_plan_templates
from agent.storage.sqlite_store import (
    API_TOKEN_MAX_ACTIVE,
    API_TOKEN_PREFIX,
    API_TOKEN_RATE_LIMIT,
    API_TOKEN_RATE_WINDOW,
    API_TOKEN_SCOPES,
    LEAGUE_JOIN_WINDOW,
    PASSWORD_CHANGE_RATE_LIMIT,
    PASSWORD_CHANGE_RATE_WINDOW,
    PASSWORD_WHITESPACE_MESSAGE,
    REMEMBERED_SESSION_SECONDS,
    SIGNUP_RATE_LIMIT,
    SIGNUP_RATE_WINDOW,
    ApiTokenLimitError,
    ApiTokenValidationError,
    BetaInviteError,
    FoodValidationError,
    ImportMappingError,
    InvalidCredentialsError,
    PasswordValidationError,
    PasswordWhitespaceError,
    SessionRevokedError,
    SessionUser,
    SqliteShapeStore,
    exercise_norm,
    normalize_muscle_group,
)
from agent.transcribe import (
    AUDIO_TOKENS_PER_SECOND,
    MIN_BODY_BYTES,
    Audio,
    TranscribeError,
    Transcript,
    audio_format,
    build_transcriber,
    implied_audio_tokens,
)
from agent.voice_api import seconds_until_midnight
from agent.voice_limits import (
    CachedResponse,
    ConcurrencyGate,
    ConcurrencyLimitError,
    IdempotencyCache,
    IdempotencyConflictError,
    NoSpeechError,
    OwnerAborted,
)
from agent.voice_parser import (
    MAX_TEXT_CHARS,
    FoodContext,
    VoiceParseError,
    VoiceParser,
    WorkoutContext,
    build_messages,
    load_food_context,
    load_workout_context,
    sanitize_food,
    sanitize_workout,
)
from agent.workout_csv_import import MAX_BYTES as CSV_MAX_BYTES
from agent.workout_csv_import import WorkoutCsvError, parse_workout_csv
from agent.workout_limits import MAX_EXERCISES, MAX_WORK_SETS, MAX_WORKOUT_BYTES

log = logging.getLogger(__name__)
COOKIE_NAME = "__Secure-shape_pilot_session"
SESSION_SECONDS = 8 * 60 * 60
LOGIN_WINDOW = 60
LOGIN_LIMIT = 8
MAX_PLAN_PAYLOAD_BYTES = 32768
_SQLITE_INT64_MAX = 9223372036854775807
ALLOWED_CUSTOM_FOOD_UNITS = frozenset({"g", "ml", "kg", "l", "un"})
CHECKIN_MEASURE_RANGES: dict[str, tuple[float, float]] = {
    "waistCm": (10.0, 250.0),
    "hipCm": (10.0, 250.0),
    "chestCm": (10.0, 250.0),
    "armCm": (10.0, 250.0),
    "thighCm": (10.0, 250.0),
}
SUBMISSION_ID = re.compile(r"[0-9a-f]{32}")
LEAGUE_ID_RE = re.compile(r"[0-9a-f]{32}")
LEAGUE_INVITE_CODE_RE = re.compile(r"[A-Z2-9]{8}")
LEAGUE_MONTH_RE = re.compile(r"\d{4}-(0[1-9]|1[0-2])")
PROFILE_WRITE_ID = re.compile(r"[A-Za-z0-9_-]{8,120}")
ALLOWED_ANALYSIS_TYPES = frozenset(
    {
        "adaptacao",
        "recomposicao",
        "manutencao",
        "deficit",
        "ganho_controlado",
        "ganho_agressivo",
        "manutencao_pos_cut",
        "performance",
        "personalizado",
    }
)
PROFILE_MEASURE_RANGES: dict[str, tuple[float, float]] = {
    "waistCm": (30.0, 250.0),
    "hipCm": (30.0, 250.0),
    "chestCm": (30.0, 250.0),
    "armCm": (10.0, 100.0),
    "thighCm": (20.0, 150.0),
}
WORKOUT_CATALOG_KEYS = frozenset({"v", "today", "tz", "next", "sessions", "plan", "ex", "wk", "ws"})
_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "frame-ancestors 'none'",
}


def _env_number(name: str, default: float, low: float, high: float) -> float:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        raise RuntimeError(f"Invalid {name}") from None
    if not math.isfinite(value) or not low <= value <= high:
        raise RuntimeError(f"Invalid {name}")
    return value


def _provider(model: str) -> str:
    return model.split("/", 1)[0].strip().lower() if "/" in model else ""


def _same_provider(model_a: str, model_b: str) -> bool:
    provider_a = _provider(model_a)
    return bool(provider_a) and provider_a == _provider(model_b)


@dataclass(frozen=True)
class VoiceConfig:
    """Optional voice for the PWA (sqlite backend only). Absent keys = voice disabled, never an error."""

    enabled: bool = False
    transcribe_api_key: str = field(default="", repr=False)
    transcribe_model: str = "gemini/gemini-3.7-flash"
    transcribe_fallback_model: str = ""
    transcribe_fallback_api_key: str = field(default="", repr=False)
    transcribe_timeout_s: float = 25.0
    parse_api_key: str = field(default="", repr=False)
    parse_model: str = "gemini/gemini-3.8-flash"
    parse_fallback_model: str = ""
    parse_fallback_api_key: str = field(default="", repr=False)
    parse_timeout_s: float = 20.0
    max_bytes: int = 1_500_000
    max_seconds: int = 90
    daily_token_budget: int = 500_000
    user_daily_tokens: int = 120_000

    @classmethod
    def from_env(cls, backend: str) -> VoiceConfig:
        llm_key = os.getenv("LLM_API_KEY", "").strip()
        llm_model = os.getenv("LLM_MODEL", "").strip()
        llm_fb_model = os.getenv("LLM_FALLBACK_MODEL", "").strip()
        llm_fb_key = os.getenv("LLM_FALLBACK_API_KEY", "").strip()

        raw_tx_key = os.getenv("TRANSCRIBE_API_KEY", "").strip()
        raw_tx_fb_key = os.getenv("TRANSCRIBE_FALLBACK_API_KEY", "").strip()
        raw_parse_key = os.getenv("VOICE_PARSE_API_KEY", "").strip()
        raw_parse_fb_key = os.getenv("VOICE_PARSE_FALLBACK_API_KEY", "").strip()

        # Register every secret read from env for log masking even if voice ends up disabled.
        register_secrets((raw_tx_key, raw_tx_fb_key, raw_parse_key, raw_parse_fb_key, llm_key, llm_fb_key))

        transcribe_model = os.getenv("TRANSCRIBE_MODEL", "").strip() or "gemini/gemini-3.7-flash"
        if raw_tx_key:
            transcribe_key = raw_tx_key
        elif llm_key and llm_model and _same_provider(transcribe_model, llm_model):
            transcribe_key = llm_key
        else:
            transcribe_key = ""

        tx_fb_model = os.getenv("TRANSCRIBE_FALLBACK_MODEL", "").strip()
        tx_fb_key = raw_tx_fb_key
        if tx_fb_model and not tx_fb_key:
            if transcribe_key and _same_provider(tx_fb_model, transcribe_model):
                tx_fb_key = transcribe_key
            else:
                tx_fb_model = ""

        parse_model = (
            os.getenv("VOICE_PARSE_MODEL", "").strip()
            or llm_model
            or transcribe_model
            or "gemini/gemini-3.8-flash"
        )
        if raw_parse_key:
            parse_key = raw_parse_key
        elif llm_key and llm_model and _same_provider(parse_model, llm_model):
            parse_key = llm_key
        elif transcribe_key and _same_provider(parse_model, transcribe_model):
            parse_key = transcribe_key
        else:
            parse_key = ""

        parse_fb_model = os.getenv("VOICE_PARSE_FALLBACK_MODEL", "").strip() or llm_fb_model
        parse_fb_key = ""
        if parse_fb_model:
            if raw_parse_fb_key:
                parse_fb_key = raw_parse_fb_key
            elif llm_fb_key and llm_fb_model and _same_provider(parse_fb_model, llm_fb_model):
                parse_fb_key = llm_fb_key
            elif parse_key and _same_provider(parse_fb_model, parse_model):
                parse_fb_key = parse_key
            elif llm_key and llm_model and _same_provider(parse_fb_model, llm_model):
                parse_fb_key = llm_key
            elif transcribe_key and _same_provider(parse_fb_model, transcribe_model):
                parse_fb_key = transcribe_key
            else:
                parse_fb_model = ""

        switch = os.getenv("VOICE_API_ENABLED", "").strip().lower()
        max_bytes = int(_env_number("VOICE_MAX_BYTES", 1_500_000, 2048, 20_000_000))
        return cls(
            enabled=backend == "sqlite"
            and bool(transcribe_key)
            and bool(parse_key)
            and switch not in ("false", "0", "no", "off"),
            transcribe_api_key=transcribe_key,
            transcribe_model=transcribe_model,
            transcribe_fallback_model=tx_fb_model,
            transcribe_fallback_api_key=tx_fb_key,
            transcribe_timeout_s=_env_number("TRANSCRIBE_TIMEOUT_S", 25.0, 1.0, 120.0),
            parse_api_key=parse_key,
            parse_model=parse_model,
            parse_fallback_model=parse_fb_model,
            parse_fallback_api_key=parse_fb_key,
            parse_timeout_s=_env_number("VOICE_PARSE_TIMEOUT_S", 20.0, 1.0, 120.0),
            max_bytes=max_bytes,
            max_seconds=int(_env_number("VOICE_MAX_SECONDS", 90, 5, 600)),
            daily_token_budget=int(_env_number("VOICE_DAILY_TOKEN_BUDGET", 500_000, 1000, 1_000_000_000)),
            user_daily_tokens=int(_env_number("VOICE_USER_DAILY_TOKENS", 120_000, 1000, 1_000_000_000)),
        )


@dataclass(frozen=True)
class PilotConfig:
    origin: str
    access_digest: bytes = field(repr=False)
    db: Path
    sheet_url: str = field(repr=False)
    sheet_key: str = field(repr=False)
    timezone: ZoneInfo
    backend: str = "sheet"
    session_pepper: str = field(default="", repr=False)
    default_user: str | None = None
    trust_proxy_headers: bool = False
    voice: VoiceConfig = field(default_factory=VoiceConfig)
    photo: PhotoConfig = field(default_factory=PhotoConfig)

    @classmethod
    def from_env(cls) -> PilotConfig:
        backend = (os.getenv("SHAPE_BACKEND", "sheet").strip().lower()) or "sheet"
        if backend not in ("sheet", "sqlite"):
            raise RuntimeError("Invalid SHAPE_BACKEND; expected 'sheet' or 'sqlite'")

        origin = os.getenv("SHAPE_PILOT_ORIGIN", "").strip()
        try:
            site = urlsplit(origin)
            timezone = ZoneInfo(os.getenv("SHAPE_PILOT_TIMEZONE", "America/Sao_Paulo"))
            valid_origin = (
                site.scheme == "https"
                and bool(site.hostname)
                and origin == f"https://{site.netloc.lower()}"
                and site.username is None
                and site.port != 443
                and not any(char.isspace() for char in origin)
            )
        except (ValueError, ZoneInfoNotFoundError):
            raise RuntimeError("Invalid Shape pilot URL or timezone configuration") from None

        trust_proxy_headers = os.getenv("SHAPE_TRUST_PROXY_HEADERS", "").strip().lower() in (
            "1",
            "true",
            "yes",
        )

        if backend == "sqlite":
            db = os.getenv("SHAPE_SQLITE_DB", "").strip()
            pepper = os.getenv("SHAPE_SESSION_PEPPER", "")
            default_user = os.getenv("SHAPE_DEFAULT_USER", "").strip().lower() or None
            valid_pepper = pepper == pepper.strip() and len(pepper) >= 16
            if not valid_origin or not db or not valid_pepper:
                raise RuntimeError(
                    "Shape pilot sqlite backend requires explicit origin, SHAPE_SQLITE_DB "
                    "and SHAPE_SESSION_PEPPER (>= 16 chars)"
                )
            register_secrets((pepper,))
            return cls(
                origin=origin,
                access_digest=b"",
                db=Path(db).resolve(),
                sheet_url="",
                sheet_key="",
                timezone=timezone,
                backend="sqlite",
                session_pepper=pepper,
                default_user=default_user,
                trust_proxy_headers=trust_proxy_headers,
                voice=VoiceConfig.from_env("sqlite"),
                photo=PhotoConfig.from_env(),
            )

        raw_code = os.getenv("SHAPE_PILOT_ACCESS_CODE", "")
        code = raw_code.encode()
        db = os.getenv("SHAPE_PILOT_DB", "").strip()
        sheet_url = os.getenv("SHEET_API_URL", "").strip()
        sheet_key = os.getenv("SHEET_API_KEY", "").strip()
        try:
            sheet = urlsplit(sheet_url)
            valid_sheet = sheet.scheme == "https" and bool(sheet.hostname) and sheet.username is None
        except ValueError:
            raise RuntimeError("Invalid Shape pilot URL or timezone configuration") from None
        valid_code = raw_code == raw_code.strip() and 32 <= len(code) <= 256
        if not valid_origin or not valid_sheet or not valid_code or not db or not sheet_key:
            raise RuntimeError("Shape pilot requires explicit origin, access code, journal and Sheet API")
        register_secrets((raw_code, sheet_key))
        return cls(
            origin=origin,
            access_digest=hashlib.sha256(code).digest(),
            db=Path(db).resolve(),
            sheet_url=sheet_url,
            sheet_key=sheet_key,
            timezone=timezone,
            backend="sheet",
        )


class Journal:
    def __init__(self, path: Path, sheet_url: str) -> None:
        self.path = path
        sheet_hash = hashlib.sha256(sheet_url.encode()).hexdigest()
        with self.connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS account (
                    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                    id TEXT NOT NULL,
                    sheet_url_hash TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS login_attempts (attempted_at INTEGER NOT NULL);
                CREATE TABLE IF NOT EXISTS sessions (
                    token TEXT PRIMARY KEY,
                    expires_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS workouts (
                    id TEXT PRIMARY KEY,
                    digest TEXT NOT NULL,
                    status TEXT NOT NULL CHECK (status IN ('saved', 'uncertain', 'rejected'))
                );
                CREATE TABLE IF NOT EXISTS workout_undo (
                    submission TEXT PRIMARY KEY REFERENCES workouts(id),
                    write_id TEXT NOT NULL,
                    state TEXT NOT NULL CHECK (state IN ('available','uncertain','undone'))
                );
                CREATE TABLE IF NOT EXISTS nutrition (
                    id TEXT PRIMARY KEY,
                    digest TEXT NOT NULL,
                    status TEXT NOT NULL CHECK (status IN ('saved', 'uncertain', 'rejected'))
                );
                CREATE TABLE IF NOT EXISTS profile_onboarding (
                    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
                    completed_at INTEGER,
                    dismissed_at INTEGER
                );
                CREATE TABLE IF NOT EXISTS profile_writes (
                    id TEXT PRIMARY KEY,
                    digest TEXT NOT NULL,
                    status TEXT NOT NULL CHECK (status IN ('pending', 'saved', 'uncertain', 'rejected')),
                    response_json TEXT
                );
            """)
            db.execute("UPDATE profile_writes SET status = 'uncertain' WHERE status = 'pending'")
            db.execute(
                "INSERT OR IGNORE INTO account (singleton, id, sheet_url_hash) VALUES (1, ?, ?)",
                (secrets.token_hex(16), sheet_hash),
            )
            row = db.execute("SELECT id, sheet_url_hash FROM account WHERE singleton = 1").fetchone()
            if row[1] != sheet_hash:
                raise RuntimeError("Shape pilot journal is bound to a different SHEET_API_URL")
            self.account: str = row[0]
        with suppress(OSError):
            os.chmod(self.path, 0o600)

    @contextmanager
    def connect(self) -> Generator[sqlite3.Connection, None, None]:
        db = sqlite3.connect(self.path, timeout=5)
        try:
            with db:
                yield db
        finally:
            db.close()

    def login(self, now: int, token: str | None) -> bool:
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("DELETE FROM login_attempts WHERE attempted_at <= ?", (now - LOGIN_WINDOW,))
            attempts = db.execute("SELECT COUNT(*) FROM login_attempts").fetchone()[0]
            if attempts >= LOGIN_LIMIT:
                return False
            if token is None:
                db.execute("INSERT INTO login_attempts VALUES (?)", (now,))
            else:
                db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
                db.execute("INSERT INTO sessions VALUES (?, ?)", (token, now + SESSION_SECONDS))
            return True

    def active(self, token: str, now: int) -> bool:
        with self.connect() as db:
            return (
                db.execute(
                    "SELECT 1 FROM sessions WHERE token = ? AND expires_at > ?", (token, now)
                ).fetchone()
                is not None
            )

    def logout(self, token: str) -> None:
        with self.connect() as db:
            db.execute("DELETE FROM sessions WHERE token = ?", (token,))

    def claim(self, submission: str, digest: str, *, nutrition: bool = False) -> tuple[str, bool] | None:
        table = "nutrition" if nutrition else "workouts"
        with self.connect() as db:
            # Commit a reservation before any network call. A worker that stops at any later point
            # leaves an uncertain receipt. Retrying cannot replay the write, even on a legacy Sheet.
            if db.execute(
                f"INSERT OR IGNORE INTO {table}(id, digest, status) VALUES (?, ?, 'uncertain')",
                (submission, digest),
            ).rowcount:
                return None
            if not nutrition:
                return self._receipt(db, submission, digest)
            recorded, status = db.execute(
                "SELECT digest, status FROM nutrition WHERE id = ?", (submission,)
            ).fetchone()
            return status, recorded == digest

    @staticmethod
    def _receipt(db: sqlite3.Connection, submission: str, digest: str) -> tuple[str, bool]:
        recorded, status = db.execute(
            """
            SELECT w.digest, CASE WHEN u.state = 'undone' THEN 'undone' ELSE w.status END
            FROM workouts w
            LEFT JOIN workout_undo u ON u.submission = w.id
            WHERE w.id = ?
            """,
            (submission,),
        ).fetchone()
        return status, recorded == digest

    def finish_nutrition(self, submission: str, status: str) -> None:
        with self.connect() as db:
            db.execute("UPDATE nutrition SET status = ? WHERE id = ?", (status, submission))

    def finish(self, submission: str, status: str, write_id: str | None = None) -> None:
        with self.connect() as db:
            db.execute("UPDATE workouts SET status = ? WHERE id = ?", (status, submission))
            if status == "saved" and write_id:
                db.execute("INSERT INTO workout_undo VALUES (?, ?, 'available')", (submission, write_id))

    def claim_undo(self, submission: str) -> tuple[str, str | None]:
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute(
                "SELECT state, write_id FROM workout_undo WHERE submission = ?", (submission,)
            ).fetchone()
            if row is None:
                return "unavailable", None
            if row[0] != "available":
                return row[0], None
            db.execute("UPDATE workout_undo SET state = 'uncertain' WHERE submission = ?", (submission,))
            return "claimed", row[1]

    def finish_undo(self, submission: str, state: str) -> None:
        with self.connect() as db:
            db.execute("UPDATE workout_undo SET state = ? WHERE submission = ?", (state, submission))

    def status(self, submission: str) -> str:
        with self.connect() as db:
            row = db.execute(
                """
                SELECT CASE WHEN u.state = 'undone' THEN 'undone' ELSE w.status END
                FROM workouts w
                LEFT JOIN workout_undo u ON u.submission = w.id
                WHERE w.id = ?
                """,
                (submission,),
            ).fetchone()
            return row[0] if row else "missing"

    def onboarding_state(self) -> tuple[int | None, int | None]:
        with self.connect() as db:
            row = db.execute(
                "SELECT completed_at, dismissed_at FROM profile_onboarding WHERE singleton = 1"
            ).fetchone()
            return (row[0], row[1]) if row else (None, None)

    def mark_onboarding_completed(self, now: int) -> tuple[int | None, int | None]:
        with self.connect() as db:
            db.execute(
                """
                INSERT INTO profile_onboarding (singleton, completed_at, dismissed_at)
                VALUES (1, ?, NULL)
                ON CONFLICT(singleton) DO UPDATE SET
                    completed_at = COALESCE(profile_onboarding.completed_at, excluded.completed_at),
                    dismissed_at = NULL
                """,
                (now,),
            )
            row = db.execute(
                "SELECT completed_at, dismissed_at FROM profile_onboarding WHERE singleton = 1"
            ).fetchone()
            return (row[0], row[1]) if row else (now, None)

    def mark_onboarding_dismissed(self, now: int) -> tuple[int | None, int | None]:
        with self.connect() as db:
            db.execute(
                """
                INSERT INTO profile_onboarding (singleton, completed_at, dismissed_at)
                VALUES (1, NULL, ?)
                ON CONFLICT(singleton) DO UPDATE SET
                    dismissed_at = CASE
                        WHEN profile_onboarding.completed_at IS NOT NULL THEN NULL
                        ELSE excluded.dismissed_at
                    END
                """,
                (now,),
            )
            row = db.execute(
                "SELECT completed_at, dismissed_at FROM profile_onboarding WHERE singleton = 1"
            ).fetchone()
            return (row[0], row[1]) if row else (None, now)

    def claim_profile_write(
        self, submission: str, digest: str
    ) -> tuple[str, bool, dict[str, Any] | None] | None:
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute(
                "INSERT OR IGNORE INTO profile_writes(id, digest, status, response_json) "
                "VALUES (?, ?, 'pending', NULL)",
                (submission, digest),
            ).rowcount:
                return None
            recorded, status, raw_resp = db.execute(
                "SELECT digest, status, response_json FROM profile_writes WHERE id = ?",
                (submission,),
            ).fetchone()
            if recorded != digest:
                return status, False, None
            if status == "uncertain":
                reclaimed = db.execute(
                    "UPDATE profile_writes SET status = 'pending' WHERE id = ? AND status = 'uncertain'",
                    (submission,),
                ).rowcount
                if reclaimed:
                    return None
            saved = json.loads(raw_resp) if isinstance(raw_resp, str) and raw_resp else None
            return status, True, saved

    def finish_profile_write(
        self, submission: str, status: str, response: dict[str, Any] | None = None
    ) -> None:
        encoded = (
            json.dumps(response, ensure_ascii=False, separators=(",", ":"))
            if status == "saved" and response is not None
            else None
        )
        with self.connect() as db:
            db.execute(
                "UPDATE profile_writes SET status = ?, response_json = ? WHERE id = ?",
                (status, encoded, submission),
            )

    def release_profile_write(self, submission: str) -> None:
        with self.connect() as db:
            db.execute("DELETE FROM profile_writes WHERE id = ? AND status = 'pending'", (submission,))


class RequestError(Exception):
    def __init__(self, status_code: int, code: str) -> None:
        self.status_code = status_code
        self.code = code


def _json(data: dict, status: int = 200) -> JSONResponse:
    try:
        return JSONResponse(data, status_code=status, headers={"Cache-Control": "no-store"})
    except UnicodeEncodeError as exc:
        if not is_lone_surrogate_error(exc):
            raise
        # Text that is not valid Unicode (a lone surrogate) reached a response: answer a generic
        # client error and never echo the offending text.
        return JSONResponse(
            {"status": "rejected", "code": "invalid_text"},
            status_code=422,
            headers={"Cache-Control": "no-store"},
        )


def _reject(http_status: int, code: str) -> JSONResponse:
    return _json({"status": "rejected", "code": code}, http_status)


def _mutation(request: Request, config: PilotConfig) -> None:
    if request.headers.getlist("origin") != [config.origin]:
        raise RequestError(403, "origin")


async def _body(request: Request, *, max_bytes: int = MAX_PAYLOAD_BYTES) -> dict:
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "application/json":
        raise RequestError(415, "content_type")
    body = bytearray()
    try:
        async for chunk in request.stream():
            if len(chunk) + len(body) > max_bytes:
                raise RequestError(413, "body_size")
            body.extend(chunk)
        data = json.loads(body.decode("utf-8"))
    except (ValueError, RecursionError, ClientDisconnect):
        raise RequestError(400, "json") from None
    # A lone surrogate ("\\ud800") parses but is not text: refused like malformed JSON, before
    # any handler can echo it, store it or fail to encode it.
    if not isinstance(data, dict) or has_lone_surrogate(data):
        raise RequestError(400, "json")
    return data


def _token_digest(config: PilotConfig, token: str) -> str:
    return hmac.new(config.access_digest, token.encode(), "sha256").hexdigest()


def _raw_session_token(request: Request) -> str | None:
    token = request.cookies.get(COOKIE_NAME, "")
    if re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        return token
    return None


def _session(request: Request, config: PilotConfig) -> str | None:
    token = _raw_session_token(request)
    if token is not None:
        return _token_digest(config, token)
    return None


_TRUSTED_PROXY_HOSTS = frozenset({"127.0.0.1", "::1"})


def _client_ip(request: Request, *, trust_proxy_headers: bool = False) -> str | None:
    direct_host = request.client.host if (request.client and request.client.host) else None
    if trust_proxy_headers and direct_host in _TRUSTED_PROXY_HOSTS:
        xff = request.headers.get("x-forwarded-for", "")
        if xff:
            hops = [part.strip() for part in xff.split(",") if part.strip()]
            if hops:
                return hops[-1]
        real_ip = request.headers.get("x-real-ip", "").strip()
        if real_ip:
            return real_ip
    return direct_host


def _is_sqlite(request: Request) -> bool:
    return request.app.state.config.backend == "sqlite"


def _user_timezone(user: SessionUser, fallback: ZoneInfo) -> ZoneInfo:
    try:
        return ZoneInfo(user.timezone)
    except ZoneInfoNotFoundError:
        return fallback


async def _authorize(
    request: Request, *, check_account: bool = False, check_account_if_present: bool = False
) -> Journal:
    journal: Journal = request.app.state.journal
    token = _session(request, request.app.state.config)
    if token is None or not await run_in_threadpool(journal.active, token, int(time.time())):
        raise RequestError(401, "session")
    account_headers = request.headers.getlist("x-shape-account")
    if check_account and account_headers != [journal.account]:
        raise RequestError(409, "account")
    if check_account_if_present and account_headers and account_headers != [journal.account]:
        raise RequestError(409, "account")
    return journal


async def _authorize_sqlite(
    request: Request, *, check_account: bool = False, check_account_if_present: bool = False
) -> tuple[SqliteShapeStore, SessionUser]:
    store: SqliteShapeStore = request.app.state.store
    token = _raw_session_token(request)
    if token is None:
        raise RequestError(401, "session")
    user = await run_in_threadpool(store.active_session, token, now=int(time.time()))
    if user is None:
        raise RequestError(401, "session")
    account_headers = request.headers.getlist("x-shape-account")
    if check_account and account_headers != [user.user_id]:
        raise RequestError(409, "account")
    if check_account_if_present and account_headers and account_headers != [user.user_id]:
        raise RequestError(409, "account")
    return store, user


async def sign_in(request: Request) -> JSONResponse:
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    data = await _body(request)

    if config.backend == "sqlite":
        store: SqliteShapeStore = request.app.state.store
        remember = data.get("remember", False)
        if not isinstance(remember, bool):
            return _reject(401, "code")
        keys = set(data) - {"remember"}
        raw_slug: Any = None
        if keys == {"user", "code"}:
            raw_slug = data.get("user")
        elif keys == {"slug", "code"}:
            raw_slug = data.get("slug")
        elif keys == {"code"} and config.default_user is not None:
            raw_slug = config.default_user
        else:
            return _reject(401, "code")

        code = data.get("code")
        if not isinstance(raw_slug, str) or not isinstance(code, str):
            return _reject(401, "code")

        result = await run_in_threadpool(
            store.login,
            raw_slug,
            code,
            _client_ip(request, trust_proxy_headers=config.trust_proxy_headers),
            now=int(time.time()),
            remember=remember,
        )
        if result.rate_limited:
            response = _reject(429, "attempt_limit")
            response.headers["Retry-After"] = str(LOGIN_WINDOW)
            return response
        if not result.ok or result.token is None:
            return _reject(401, "code")
        response = _json({"status": "signed_in"})
        response.set_cookie(
            COOKIE_NAME,
            result.token,
            max_age=REMEMBERED_SESSION_SECONDS if remember else store.session_seconds,
            secure=True,
            httponly=True,
            samesite="strict",
            path="/api",
        )
        return response

    journal: Journal = request.app.state.journal
    code = data.get("code")
    try:
        candidate = code.encode() if isinstance(code, str) else b""
    except UnicodeEncodeError:
        candidate = b""
    valid = hmac.compare_digest(hashlib.sha256(candidate).digest(), config.access_digest)
    token = secrets.token_urlsafe(32) if valid and set(data) == {"code"} else None
    digest = _token_digest(config, token) if token is not None else None
    if not await run_in_threadpool(journal.login, int(time.time()), digest):
        response = _reject(429, "attempt_limit")
        response.headers["Retry-After"] = str(LOGIN_WINDOW)
        return response
    if token is None:
        return _reject(401, "code")
    response = _json({"status": "signed_in"})
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=SESSION_SECONDS,
        secure=True,
        httponly=True,
        samesite="strict",
        path="/api",
    )
    return response


async def sign_out(request: Request) -> JSONResponse:
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    if config.backend == "sqlite":
        raw_token = _raw_session_token(request)
        if raw_token is not None:
            pushes = request.app.state.rest_push
            if pushes:
                pushes.cancel(request.app.state.store.session_token_hash(raw_token))
            await run_in_threadpool(request.app.state.store.logout, raw_token)
    else:
        token = _session(request, config)
        if token is not None:
            await run_in_threadpool(request.app.state.journal.logout, token)
    response = _json({"status": "signed_out"})
    response.delete_cookie(COOKIE_NAME, path="/api", secure=True, httponly=True, samesite="strict")
    return response


MAX_AUTH_PAYLOAD_BYTES = 4096


def _reject_password_whitespace() -> JSONResponse:
    return _json(
        {"status": "rejected", "code": "password_whitespace", "message": PASSWORD_WHITESPACE_MESSAGE},
        422,
    )


async def sign_up(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    data = await _body(request, max_bytes=MAX_AUTH_PAYLOAD_BYTES)
    store: SqliteShapeStore = request.app.state.store

    now = int(time.time())
    client_ip = _client_ip(request, trust_proxy_headers=config.trust_proxy_headers)
    ip_key = hash_ip(client_ip, config.session_pepper) if (client_ip and client_ip.strip()) else "unknown"
    allowed = await run_in_threadpool(
        store.check_rate_limit,
        f"signup_ip:{ip_key}",
        window=SIGNUP_RATE_WINDOW,
        limit=SIGNUP_RATE_LIMIT,
        now=now,
    )
    if not allowed:
        response = _reject(429, "attempt_limit")
        response.headers["Retry-After"] = str(SIGNUP_RATE_WINDOW)
        return response

    required_keys = {"inviteCode", "user", "displayName", "password"}
    remember = data.get("remember", False)
    if not isinstance(remember, bool) or set(data) - {"remember"} != required_keys:
        return _reject(422, "invalid_signup")

    invite_code = data.get("inviteCode")
    raw_user = data.get("user")
    display_name = data.get("displayName")
    password = data.get("password")
    if (
        not isinstance(invite_code, str)
        or not isinstance(raw_user, str)
        or not isinstance(display_name, str)
        or not isinstance(password, str)
    ):
        return _reject(422, "invalid_signup")

    try:
        # User, invite use and first web session are committed in one transaction.
        created, token = await run_in_threadpool(
            store.redeem_beta_invite_and_create_user,
            invite_code,
            raw_user,
            display_name,
            password,
            tz=config.timezone.key,
            now=now,
            remember=remember,
        )
    except BetaInviteError as exc:
        if exc.code == "invalid_invite":
            return _reject(403, "invalid_invite")
        if exc.code == "slug_taken":
            return _reject(409, "slug_taken")
        if exc.code == "password_whitespace":
            return _reject_password_whitespace()
        return _reject(422, "invalid_signup")

    response = _json({"ok": True, "account": created.slug, "displayName": created.display_name}, 201)
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=store.signup_session_seconds(remember),
        secure=True,
        httponly=True,
        samesite="strict",
        path="/api",
    )
    return response


async def change_password(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    if _has_pat_authorization(request):
        return _reject(403, "pat_forbidden")
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account_if_present=True)

    now = int(time.time())
    allowed = await run_in_threadpool(
        store.check_rate_limit,
        f"pw_change:{user.user_id}",
        window=PASSWORD_CHANGE_RATE_WINDOW,
        limit=PASSWORD_CHANGE_RATE_LIMIT,
        now=now,
    )
    if not allowed:
        response = _reject(429, "attempt_limit")
        response.headers["Retry-After"] = str(PASSWORD_CHANGE_RATE_WINDOW)
        return response

    data = await _body(request, max_bytes=MAX_AUTH_PAYLOAD_BYTES)
    if set(data) != {"currentPassword", "newPassword"}:
        return _reject(422, "invalid_password")

    current_password = data.get("currentPassword")
    new_password = data.get("newPassword")
    if not isinstance(current_password, str) or not isinstance(new_password, str):
        return _reject(422, "invalid_password")

    raw_token = _raw_session_token(request)
    current_session_hash = store.session_token_hash(raw_token) if raw_token is not None else ""
    try:
        rotated_token = await run_in_threadpool(
            store.change_user_password,
            user.user_id,
            current_password,
            new_password,
            current_session_hash=current_session_hash,
            now=now,
        )
    except PasswordWhitespaceError:
        return _reject_password_whitespace()
    except PasswordValidationError:
        return _reject(422, "invalid_password")
    except InvalidCredentialsError:
        return _reject(401, "invalid_credentials")
    except SessionRevokedError:
        # A concurrent "Sair" revoked this session during scrypt: nothing was changed.
        response = _reject(401, "session_revoked")
        response.delete_cookie(COOKIE_NAME, path="/api", secure=True, httponly=True, samesite="strict")
        return response

    response = _json({"ok": True})
    if rotated_token is not None:
        response.set_cookie(
            COOKIE_NAME,
            rotated_token,
            max_age=SESSION_SECONDS,
            secure=True,
            httponly=True,
            samesite="strict",
            path="/api",
        )
    return response


async def healthz(_request: Request) -> JSONResponse:
    return _json({"ok": True})


async def rest_reminder(request: Request) -> JSONResponse:
    """One short-lived, generic alert per authenticated session. Never persist a subscription."""
    _mutation(request, request.app.state.config)
    pushes: RestPush | None = request.app.state.rest_push
    if not _is_sqlite(request) or not pushes:
        return _reject(404, "unavailable")
    store, user = await _authorize_sqlite(request, check_account=True)
    token = _raw_session_token(request)
    if not token:
        return _reject(401, "session")
    owner = store.session_token_hash(token)
    user_id = user.user_id
    data = await _body(request, max_bytes=4096)
    timer = data.get("id")
    if not isinstance(timer, str) or not re.fullmatch(r"[A-Za-z0-9_-]{16,80}", timer):
        return _reject(422, "timer")
    if request.method == "DELETE":
        if set(data) != {"id"}:
            return _reject(422, "timer")
        pushes.cancel(owner, timer)
        return _json({"status": "cancelled"})
    if set(data) != {"id", "subscription", "seconds"} or not isinstance(data["subscription"], dict):
        return _reject(422, "timer")

    def still_valid() -> bool:
        current = store.active_session_by_hash(owner)
        return current is not None and current.user_id == user_id

    try:
        scheduled = pushes.schedule(owner, data["subscription"], timer, data["seconds"], still_valid)
    except ExpiredSubscription:
        return _reject(410, "subscription_expired")
    except ValueError:
        return _reject(422, "timer")
    except OverflowError:
        return _reject(429, "rate_limit")
    return _json({"status": "scheduled" if scheduled else "cancelled"})


async def capabilities(request: Request) -> JSONResponse:
    is_sqlite = _is_sqlite(request)
    pushes = request.app.state.rest_push
    return _json(
        {
            "authMode": "multi" if is_sqlite else "single",
            **({"restPushPublicKey": pushes.public_key} if pushes else {}),
            "features": {
                "rememberLogin": is_sqlite,
                "plan": is_sqlite,
                "progress": is_sqlite,
                "checkins": is_sqlite,
                "customFoods": is_sqlite,
                "planTemplates": is_sqlite,
                "leagues": is_sqlite,
                "aiConnect": is_sqlite,
                "signup": is_sqlite,
                "rememberSignup": is_sqlite,
                "changePassword": is_sqlite,
                "voice": is_sqlite and _voice_services(request).available,
                "foodPortions": is_sqlite,
                "foodTools": is_sqlite,
                "shapingWeek": is_sqlite,
                "pilotManagement": is_sqlite,
                "coaching": is_sqlite and bool(request.app.state.professionals),
                "offerSurvey": is_sqlite and request.app.state.offer_price is not None,
                "photoMeal": is_sqlite and _photo_services(request).analyzer is not None,
                "progression": is_sqlite,
                "workoutImport": is_sqlite,
                "progressPhotos": is_sqlite and _photo_storage(request) is not None,
                "planShare": is_sqlite,
                "leagueFeed": is_sqlite,
                "leagueChallenges": is_sqlite,
            },
        }
    )


# Mirror ShapeCore.assistedMovement, including aliases on cached and custom plans.
_ASSISTED_MOVEMENT = re.compile(
    r"\b(?:assistid[ao]s?|assistencia|assisted|assistance|gravitr?on|contra ?pesos?|com ajuda)\b"
)


def _attach_progression(store: SqliteShapeStore, user_id: str, data: dict[str, Any]) -> None:
    """Add `plan[].lastWork = {date, next}` where a load suggestion exists (standalone only)."""
    rows = data.get("plan")
    if not rows:
        return
    inputs = store.progression_inputs(user_id, history_days=progression.HISTORY_DAYS)
    for row in rows:
        key = _exercise_key(row["e"])
        history = inputs["history"].get(key)
        if not history or _ASSISTED_MOVEMENT.search(re.sub(r"[^a-z0-9]+", " ", key)):
            continue
        suggestion = progression.suggest(
            history,
            inputs["prescriptions"].get((row.get("s"), key)),
            inputs["equipment"].get(key),
            today=inputs["today"],
        )
        if suggestion is not None:
            row["lastWork"] = {"date": history[0]["date"], "next": suggestion}


async def catalog(request: Request) -> JSONResponse:
    nutrition = request.query_params.getlist("include") == ["nutrition"]
    if _is_sqlite(request):
        store, user = await _authorize_sqlite(request, check_account_if_present=True)
        data = await run_in_threadpool(store.get_catalog, user.user_id, include_nutrition=nutrition)
        # Travels with the cached plan, including on an offline restart.
        data["workoutLimits"] = {
            "sets": MAX_WORK_SETS,
            "exercises": MAX_EXERCISES,
            "bytes": MAX_WORKOUT_BYTES,
            "techniques": True,
        }
        await run_in_threadpool(_attach_progression, store, user.user_id, data)
        return _json({"catalog": data, "account": user.user_id})

    journal = await _authorize(request, check_account_if_present=True)
    sheet: SheetClient = request.app.state.sheet
    response = await sheet.catalog()
    result = response.get("result")
    if response.get("ok") is not True or not isinstance(result, dict):
        return _reject(502, "catalog_unavailable")
    keys = WORKOUT_CATALOG_KEYS
    if nutrition:
        keys = keys | {"foods", "ft", "fh", "fu", "fv", "fav", "meals", "units", "goal", "day"}
    filtered = {k: v for k, v in catalog_v1(result, inline_foods=nutrition).items() if k in keys}
    return _json({"catalog": filtered, "account": journal.account})


def _exercise_key(name: str) -> str:
    # Match the exact combining-mark range in sheet4 Exercises.normalize.
    plain = re.sub(r"[\u0300-\u036f]", "", unicodedata.normalize("NFD", name))
    return " ".join(plain.lower().split())


async def exercise_history(request: Request) -> JSONResponse:
    sqlite_auth: tuple[SqliteShapeStore, SessionUser] | None = None
    if _is_sqlite(request):
        sqlite_auth = await _authorize_sqlite(request, check_account=True)
    else:
        await _authorize(request, check_account=True)

    query = request.query_params
    raw_name = query.get("name", "")
    name = "".join(" " if unicodedata.category(c) == "Zs" else c for c in raw_name).strip(" ")
    limit = query.get("limit", "5")
    if (
        set(query) - {"name", "limit"}
        or len(query.getlist("name")) != 1
        or len(query.getlist("limit")) > 1
        or not 1 <= len(name) <= 120
        or not name.isprintable()
        or not re.fullmatch(r"[1-9]|10", limit)
    ):
        return _reject(400, "invalid_query")

    if sqlite_auth is not None:
        store, user = sqlite_auth
        hist = await run_in_threadpool(store.exercise_history, user.user_id, name, int(limit))
        if hist is None:
            return _reject(404, "unknown_exercise")
        return _json(hist)

    sheet: SheetClient = request.app.state.sheet
    response = await sheet.exercise_history(name, int(limit))
    errors = response.get("errors")
    if response.get("ok") is False and isinstance(errors, list) and len(errors) == 1:
        error = errors[0]
        if (
            isinstance(error, dict)
            and error.get("code") == "not_in_catalog"
            and error.get("path") == "args.name"
        ):
            return _reject(404, "unknown_exercise")
    result = response.get("result")
    if (
        response.get("ok") is not True
        or not isinstance(result, dict)
        or not isinstance(result.get("name"), str)
        or _exercise_key(result["name"]) != _exercise_key(name)
        or not isinstance(result.get("sessions"), list)
    ):
        return _reject(502, "history_unavailable")

    sessions = []
    for entry in result["sessions"][: int(limit)]:
        if (
            not isinstance(entry, dict)
            or not isinstance(entry.get("date"), str)
            or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", entry["date"])
            or not isinstance(entry.get("work"), list)
        ):
            return _reject(502, "history_unavailable")
        work = []
        for row in entry["work"]:
            if (
                not isinstance(row, dict)
                or "reps" not in row
                or any(type(row.get(k)) not in (int, float, type(None)) for k in ("kg", "reps", "rir"))
            ):
                return _reject(502, "history_unavailable")
            work.append({key: row.get(key) for key in ("kg", "reps", "rir")})
        sessions.append({"date": entry.get("date"), "work": work})
    return _json({"name": result["name"], "sessions": sessions})


def _outcome(status: str) -> JSONResponse:
    if status == "rejected":
        return _reject(422, "sheet_rejected")
    return _json({"status": status}, 503 if status == "uncertain" else 200)


def _normalize_numbers(value: Any) -> Any:
    if isinstance(value, bool):
        return value
    if isinstance(value, float):
        if math.isfinite(value) and value.is_integer():
            return int(value)
        return value
    if isinstance(value, dict):
        return {k: _normalize_numbers(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_normalize_numbers(v) for v in value]
    return value


def _canonical_digest(args: dict[str, Any]) -> str:
    canonical = json.dumps(
        _normalize_numbers(args),
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    )
    return hashlib.sha256(canonical.encode()).hexdigest()


async def workouts(request: Request) -> JSONResponse:
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    if config.backend == "sqlite":
        store, user = await _authorize_sqlite(request, check_account=True)
        data = await _body(request, max_bytes=MAX_WORKOUT_BYTES)
        tz = _user_timezone(user, config.timezone)
        try:
            payload = WorkoutPayload.model_validate(
                data, context={"today": datetime.now(tz).date(), "sqlite_workout": True}
            )
            args = payload.args.model_dump(mode="json", exclude_none=True)
            digest = _canonical_digest(args)
        except (ValidationError, ValueError):
            return _reject(422, "workout")
        receipt = await run_in_threadpool(
            store.upsert_workout, user.user_id, payload.id, digest, args, now=int(time.time())
        )
        if not receipt.matches:
            return _json({"status": "uncertain", "code": "submission_conflict"}, 409)
        return _outcome(receipt.status)

    journal = await _authorize(request, check_account=True)
    data = await _body(request)
    try:
        payload = WorkoutPayload.model_validate(data, context={"today": datetime.now(config.timezone).date()})
        args = payload.args.model_dump(mode="json", exclude_none=True)
        digest = _canonical_digest(args)
    except (ValidationError, ValueError):
        return _reject(422, "workout")

    receipt = await run_in_threadpool(journal.claim, payload.id, digest)
    if receipt is not None:
        status, matches = receipt
        if not matches:
            return _json({"status": "uncertain", "code": "submission_conflict"}, 409)
        return _outcome(status)

    sheet: SheetClient = request.app.state.sheet
    try:
        response = await sheet.upsert_workout(
            args["date"],
            args["session"],
            args["exercises"],
            args["complete"],
            request_id=f"shape:{journal.account}:{payload.id}",
        )
        outcome = write_outcome(response)
        if outcome == "uncertain":
            return _outcome("uncertain")
        status = "saved" if outcome == "committed" else "rejected"
        result = response.get("result")
        write_id = result.get("writeId") if isinstance(result, dict) else None
        await run_in_threadpool(
            journal.finish, payload.id, status, write_id if isinstance(write_id, str) else None
        )
    except Exception as exc:
        log.warning("Shape pilot workout outcome unavailable: %s", describe(exc))
        return _outcome("uncertain")
    return _outcome(status)


async def undo_workout(request: Request) -> JSONResponse:
    _mutation(request, request.app.state.config)
    if _is_sqlite(request):
        store, user = await _authorize_sqlite(request, check_account=True)
        submission = request.path_params["submission"]
        if not SUBMISSION_ID.fullmatch(submission):
            return _reject(400, "submission_id")
        if await _body(request):
            return _reject(422, "undo_payload")
        state = await run_in_threadpool(store.undo_workout, user.user_id, submission, now=int(time.time()))
        if state == "undone":
            return _json({"status": "undone"})
        return _reject(409, state)

    journal = await _authorize(request, check_account=True)
    submission = request.path_params["submission"]
    if not SUBMISSION_ID.fullmatch(submission):
        return _reject(400, "submission_id")
    if await _body(request):
        return _reject(422, "undo_payload")
    state, write_id = await run_in_threadpool(journal.claim_undo, submission)
    if state == "undone":
        return _json({"status": "undone"})
    if state == "uncertain":
        return _outcome("uncertain")
    if write_id is None:
        return _reject(409, state)
    sheet: SheetClient = request.app.state.sheet
    response = await sheet.undo(write_id)
    outcome = write_outcome(response)
    codes = {
        error["code"]
        for error in (response.get("errors") or [])
        if isinstance(error, dict) and isinstance(error.get("code"), str)
    }
    if outcome == "committed" or (outcome == "not_committed" and codes == {"already_undone"}):
        await run_in_threadpool(journal.finish_undo, submission, "undone")
        return _json({"status": "undone"})
    if outcome == "not_committed":
        await run_in_threadpool(journal.finish_undo, submission, "available")
        return _reject(409, "not_latest" if codes == {"not_latest"} else "undo_rejected")
    return _outcome("uncertain")


async def submit_nutrition(request: Request) -> JSONResponse:
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    if config.backend == "sqlite":
        store, user = await _authorize_sqlite(request, check_account=True)
        body = await _body(request)
        model = FoodPayload if request.url.path == "/api/meals" else WaterPayload
        tz = _user_timezone(user, config.timezone)
        try:
            payload = model.model_validate(body, context={"today": datetime.now(tz).date()})
        except ValidationError:
            return _reject(422, "nutrition")
        args = payload.args.model_dump(mode="json", exclude_none=True, warnings=False)
        digest = _canonical_digest(args)
        if isinstance(payload, FoodPayload):
            try:
                receipt = await run_in_threadpool(
                    store.add_meal, user.user_id, payload.id, digest, args, now=int(time.time())
                )
            except FoodValidationError:
                return _reject(422, "nutrition")
        else:
            receipt = await run_in_threadpool(
                store.upsert_water, user.user_id, payload.id, digest, args, now=int(time.time())
            )
        if not receipt.matches:
            return _json({"status": "uncertain", "code": "submission_conflict"}, 409)
        return _outcome(receipt.status)

    journal = await _authorize(request, check_account=True)
    body = await _body(request)
    model = FoodPayload if request.url.path == "/api/meals" else WaterPayload
    try:
        payload = model.model_validate(body, context={"today": datetime.now(config.timezone).date()})
    except ValidationError:
        return _reject(422, "nutrition")
    args = payload.args.model_dump(mode="json", exclude_none=True, warnings=False)
    digest = _canonical_digest(args)
    key = f"{payload.t}:{payload.id}"
    receipt = await run_in_threadpool(journal.claim, key, digest, nutrition=True)
    if receipt is not None:
        status, matches = receipt
        return (
            _outcome(status)
            if matches
            else _json({"status": "uncertain", "code": "submission_conflict"}, 409)
        )
    sheet: SheetClient = request.app.state.sheet
    request_id = f"shape:{journal.account}:{key}"
    if isinstance(payload, FoodPayload):
        response = await sheet.add_food(args["date"], args["meal"], args["items"], request_id=request_id)
    else:
        day = args.pop("date")
        response = await sheet.upsert_diary(day, args, request_id=request_id)
    outcome = write_outcome(response)
    if outcome == "uncertain":
        return _outcome("uncertain")
    status = "saved" if outcome == "committed" else "rejected"
    await run_in_threadpool(journal.finish_nutrition, key, status)
    return _outcome(status)


async def workout_status(request: Request) -> JSONResponse:
    if _is_sqlite(request):
        store, user = await _authorize_sqlite(request, check_account=True)
        submission = request.path_params["submission"]
        if not SUBMISSION_ID.fullmatch(submission):
            return _reject(400, "submission_id")
        return _json({"status": await run_in_threadpool(store.get_workout_status, user.user_id, submission)})

    journal = await _authorize(request, check_account=True)
    submission = request.path_params["submission"]
    if not SUBMISSION_ID.fullmatch(submission):
        return _reject(400, "submission_id")
    return _json({"status": await run_in_threadpool(journal.status, submission)})


def _is_finite_number(value: Any) -> TypeGuard[int | float]:
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except (OverflowError, ValueError):
        return False


def _is_unknown_op_response(response: dict[str, Any]) -> bool:
    if response.get("ok") is not False:
        return False
    errors = response.get("errors")
    if not isinstance(errors, list):
        return False
    return any(isinstance(e, dict) and e.get("code") == "unknown_op" for e in errors)


def _response_error_codes(response: dict[str, Any]) -> set[str]:
    errors = response.get("errors")
    if not isinstance(errors, list):
        return set()
    return {e["code"] for e in errors if isinstance(e, dict) and isinstance(e.get("code"), str)}


def _as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _as_opt_dict(value: Any) -> dict[str, Any] | None:
    return value if isinstance(value, dict) else None


def _normalize_profile_payload(raw: dict[str, Any], fallback_today: str) -> dict[str, Any]:
    prof = _as_dict(raw.get("profile"))
    measures_raw = _as_opt_dict(prof.get("measures"))
    measures = None
    if measures_raw is not None:
        measures = {
            "date": measures_raw.get("date") if isinstance(measures_raw.get("date"), str) else None,
            **{
                k: measures_raw.get(k) if _is_finite_number(measures_raw.get(k)) else None
                for k in PROFILE_MEASURE_RANGES
            },
        }
    obj_raw = _as_opt_dict(raw.get("objective"))
    objective = (
        {
            "id": obj_raw.get("id") if isinstance(obj_raw.get("id"), str) else None,
            "name": obj_raw.get("name") if isinstance(obj_raw.get("name"), str) else None,
            "analysisType": obj_raw.get("analysisType")
            if isinstance(obj_raw.get("analysisType"), str)
            else None,
            "label": obj_raw.get("label") if isinstance(obj_raw.get("label"), str) else None,
            "start": obj_raw.get("start") if isinstance(obj_raw.get("start"), str) else None,
            "status": obj_raw.get("status") if isinstance(obj_raw.get("status"), str) else None,
        }
        if obj_raw is not None
        else None
    )
    routine_raw = _as_dict(raw.get("routine"))
    goals_raw = _as_dict(raw.get("goals"))
    return {
        "today": raw.get("today") if isinstance(raw.get("today"), str) else fallback_today,
        "profile": {
            "name": prof.get("name") if isinstance(prof.get("name"), str) else None,
            "heightCm": prof.get("heightCm") if _is_finite_number(prof.get("heightCm")) else None,
            "startWeightKg": prof.get("startWeightKg")
            if _is_finite_number(prof.get("startWeightKg"))
            else None,
            "weightKg": prof.get("weightKg") if _is_finite_number(prof.get("weightKg")) else None,
            "weightDate": prof.get("weightDate") if isinstance(prof.get("weightDate"), str) else None,
            "measures": measures,
        },
        "objective": objective,
        "routine": {
            "strengthPerWeek": routine_raw.get("strengthPerWeek")
            if _is_finite_number(routine_raw.get("strengthPerWeek"))
            else None,
            "cardioPerWeek": routine_raw.get("cardioPerWeek")
            if _is_finite_number(routine_raw.get("cardioPerWeek"))
            else None,
        },
        "goals": {
            "id": goals_raw.get("id") if isinstance(goals_raw.get("id"), str) else None,
            "start": goals_raw.get("start") if isinstance(goals_raw.get("start"), str) else None,
            "kcal": goals_raw.get("kcal") if _is_finite_number(goals_raw.get("kcal")) else None,
            "protein": goals_raw.get("protein") if _is_finite_number(goals_raw.get("protein")) else None,
            "carbs": goals_raw.get("carbs") if _is_finite_number(goals_raw.get("carbs")) else None,
            "fat": goals_raw.get("fat") if _is_finite_number(goals_raw.get("fat")) else None,
            "waterL": goals_raw.get("waterL") if _is_finite_number(goals_raw.get("waterL")) else None,
        },
    }


def _legacy_profile_from_catalog_phase(
    catalog_result: dict[str, Any], phase_result: dict[str, Any] | None, fallback_today: str
) -> dict[str, Any]:
    client = _as_dict(catalog_result.get("client"))
    phase = phase_result if isinstance(phase_result, dict) else _as_dict(catalog_result.get("phase"))
    objective = _as_opt_dict(phase.get("objective"))
    goal = _as_dict(phase.get("goal"))
    today_diary = _as_dict(catalog_result.get("todayDiary"))
    start_weight = objective.get("startWeightKg") if objective is not None else None
    weight_kg = (
        today_diary.get("weightKg") if _is_finite_number(today_diary.get("weightKg")) else start_weight
    )
    return _normalize_profile_payload(
        {
            "today": catalog_result.get("today") or fallback_today,
            "profile": {
                "name": client.get("name"),
                "heightCm": None,
                "startWeightKg": start_weight,
                "weightKg": weight_kg,
                "weightDate": catalog_result.get("today")
                if _is_finite_number(today_diary.get("weightKg"))
                else None,
                "measures": None,
            },
            "objective": objective,
            "routine": {
                "strengthPerWeek": goal.get("strengthPerWeek"),
                "cardioPerWeek": goal.get("cardioPerWeek"),
            },
            "goals": {
                "id": goal.get("id"),
                "start": goal.get("start"),
                "kcal": goal.get("kcal"),
                "protein": goal.get("protein"),
                "carbs": goal.get("carbs"),
                "fat": goal.get("fat"),
                "waterL": goal.get("waterL"),
            },
        },
        fallback_today,
    )


def _missing_onboarding_fields(data: dict[str, Any]) -> list[str]:
    missing: list[str] = []
    obj = _as_opt_dict(data.get("objective"))
    if obj is None or not obj.get("analysisType"):
        missing.append("objective")
    goals = _as_dict(data.get("goals"))
    if not _is_finite_number(goals.get("kcal")):
        missing.append("goals.kcal")
    if not _is_finite_number(goals.get("protein")):
        missing.append("goals.protein")
    return missing


def _onboarding_summary(
    completed_at: int | None, dismissed_at: int | None, missing_fields: list[str]
) -> dict[str, Any]:
    completed = completed_at is not None
    dismissed = dismissed_at is not None
    return {
        "needsOnboarding": (not completed) and (not dismissed) and bool(missing_fields),
        "completed": completed,
        "dismissed": dismissed,
        "completedAt": completed_at,
        "dismissedAt": dismissed_at,
        "missingFields": missing_fields,
    }


def _validate_profile_put(
    data: dict[str, Any], today: date
) -> tuple[dict[str, Any] | None, str | None, bool, list[dict[str, str]]]:
    errors: list[dict[str, str]] = []

    def add_err(path: str, message: str) -> None:
        errors.append({"path": path, "message": message})

    allowed_top = {"id", "date", "completeOnboarding", "profile", "objective", "routine", "goals"}
    for key in data:
        if key not in allowed_top:
            add_err(key, "unknown field")

    submission_id: str | None = None
    if "id" in data:
        raw_id = data["id"]
        if not isinstance(raw_id, str) or not PROFILE_WRITE_ID.fullmatch(raw_id):
            add_err("id", "expected 8-120 alphanumeric/_/- characters")
        else:
            submission_id = raw_id

    complete_onboarding = False
    if "completeOnboarding" in data:
        if type(data["completeOnboarding"]) is not bool:
            add_err("completeOnboarding", "expected boolean")
        else:
            complete_onboarding = data["completeOnboarding"]

    sheet_payload: dict[str, Any] = {}
    if "date" in data:
        raw_date = data["date"]
        ok_date = False
        if isinstance(raw_date, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw_date):
            try:
                parsed = date.fromisoformat(raw_date)
                ok_date = parsed.isoformat() == raw_date and raw_date >= "2000-01-01" and parsed <= today
            except ValueError:
                ok_date = False
        if not ok_date:
            add_err("date", "invalid or future date")
        else:
            sheet_payload["date"] = raw_date

    def check_number(val: Any, path: str, low: float, high: float) -> int | float | None:
        if not _is_finite_number(val):
            add_err(path, "expected finite number")
            return None
        if not low <= float(val) <= high:
            add_err(path, f"must be between {low:g} and {high:g}")
            return None
        return val

    def check_int(val: Any, path: str, low: int, high: int) -> int | None:
        if type(val) is bool or not _is_finite_number(val):
            add_err(path, "expected integer")
            return None
        if isinstance(val, float):
            if not val.is_integer():
                add_err(path, "expected integer")
                return None
            val = int(val)
        if not low <= val <= high:
            add_err(path, f"must be between {low} and {high}")
            return None
        return val

    def check_text(val: Any, path: str, max_len: int) -> str | None:
        if not isinstance(val, str):
            add_err(path, "expected string")
            return None
        trimmed = val.strip()
        if not trimmed or len(trimmed) > max_len or not trimmed.isprintable():
            add_err(path, f"expected 1-{max_len} printable characters")
            return None
        return trimmed

    if "profile" in data:
        raw_profile = data["profile"]
        if not isinstance(raw_profile, dict):
            add_err("profile", "expected object")
        elif not raw_profile:
            add_err("profile", "must not be empty")
        else:
            prof_out: dict[str, Any] = {}
            for k in raw_profile:
                if k not in {"name", "heightCm", "weightKg", "startWeightKg", "measures"}:
                    add_err(f"profile.{k}", "unknown field")
            if "name" in raw_profile:
                v = check_text(raw_profile["name"], "profile.name", 100)
                if v is not None:
                    prof_out["name"] = v
            if "heightCm" in raw_profile:
                v = check_number(raw_profile["heightCm"], "profile.heightCm", 100, 250)
                if v is not None:
                    prof_out["heightCm"] = v
            if "weightKg" in raw_profile:
                v = check_number(raw_profile["weightKg"], "profile.weightKg", 25, 300)
                if v is not None:
                    prof_out["weightKg"] = v
            if "startWeightKg" in raw_profile:
                v = check_number(raw_profile["startWeightKg"], "profile.startWeightKg", 25, 300)
                if v is not None:
                    prof_out["startWeightKg"] = v
            if "measures" in raw_profile:
                raw_m = raw_profile["measures"]
                if not isinstance(raw_m, dict):
                    add_err("profile.measures", "expected object")
                elif not raw_m:
                    add_err("profile.measures", "must not be empty")
                else:
                    m_out: dict[str, Any] = {}
                    for mk, mv in raw_m.items():
                        if mk not in PROFILE_MEASURE_RANGES:
                            add_err(f"profile.measures.{mk}", "unknown field")
                            continue
                        low, high = PROFILE_MEASURE_RANGES[mk]
                        checked = check_number(mv, f"profile.measures.{mk}", low, high)
                        if checked is not None:
                            m_out[mk] = checked
                    if m_out:
                        prof_out["measures"] = m_out
            if prof_out:
                sheet_payload["profile"] = prof_out

    if "objective" in data:
        raw_obj = data["objective"]
        if not isinstance(raw_obj, dict):
            add_err("objective", "expected object")
        else:
            obj_out: dict[str, Any] = {}
            for k in raw_obj:
                if k not in {"analysisType", "name", "reason"}:
                    add_err(f"objective.{k}", "unknown field")
            analysis_type = raw_obj.get("analysisType")
            if not isinstance(analysis_type, str) or analysis_type not in ALLOWED_ANALYSIS_TYPES:
                add_err("objective.analysisType", "unsupported analysisType")
            else:
                obj_out["analysisType"] = analysis_type
            if "name" in raw_obj:
                v = check_text(raw_obj["name"], "objective.name", 120)
                if v is not None:
                    obj_out["name"] = v
            if "reason" in raw_obj:
                v = check_text(raw_obj["reason"], "objective.reason", 200)
                if v is not None:
                    obj_out["reason"] = v
            if obj_out:
                sheet_payload["objective"] = obj_out

    if "routine" in data:
        raw_routine = data["routine"]
        if not isinstance(raw_routine, dict):
            add_err("routine", "expected object")
        elif not raw_routine:
            add_err("routine", "must not be empty")
        else:
            r_out: dict[str, Any] = {}
            for k in raw_routine:
                if k not in {"strengthPerWeek", "cardioPerWeek"}:
                    add_err(f"routine.{k}", "unknown field")
            if "strengthPerWeek" in raw_routine:
                v = check_int(raw_routine["strengthPerWeek"], "routine.strengthPerWeek", 0, 14)
                if v is not None:
                    r_out["strengthPerWeek"] = v
            if "cardioPerWeek" in raw_routine:
                v = check_int(raw_routine["cardioPerWeek"], "routine.cardioPerWeek", 0, 14)
                if v is not None:
                    r_out["cardioPerWeek"] = v
            if r_out:
                sheet_payload["routine"] = r_out

    if "goals" in data:
        raw_goals = data["goals"]
        if not isinstance(raw_goals, dict):
            add_err("goals", "expected object")
        elif not raw_goals:
            add_err("goals", "must not be empty")
        else:
            g_out: dict[str, Any] = {}
            for k in raw_goals:
                if k not in {"kcal", "protein", "carbs", "fat", "waterL"}:
                    add_err(f"goals.{k}", "unknown field")
            if "kcal" in raw_goals:
                v = check_number(raw_goals["kcal"], "goals.kcal", 500, 10000)
                if v is not None:
                    g_out["kcal"] = v
            if "protein" in raw_goals:
                v = check_number(raw_goals["protein"], "goals.protein", 20, 500)
                if v is not None:
                    g_out["protein"] = v
            if "waterL" in raw_goals:
                v = check_number(raw_goals["waterL"], "goals.waterL", 0.5, 15)
                if v is not None:
                    g_out["waterL"] = v
            if "carbs" in raw_goals:
                if raw_goals["carbs"] is None:
                    g_out["carbs"] = None
                else:
                    v = check_number(raw_goals["carbs"], "goals.carbs", 0, 1500)
                    if v is not None:
                        g_out["carbs"] = v
            if "fat" in raw_goals:
                if raw_goals["fat"] is None:
                    g_out["fat"] = None
                else:
                    v = check_number(raw_goals["fat"], "goals.fat", 0, 500)
                    if v is not None:
                        g_out["fat"] = v
            if g_out:
                sheet_payload["goals"] = g_out

    has_section = any(k in sheet_payload for k in ("profile", "objective", "routine", "goals"))
    if not has_section and not errors:
        add_err("body", "at least one of profile, objective, routine or goals is required")

    if errors:
        return None, submission_id, complete_onboarding, errors
    return sheet_payload, submission_id, complete_onboarding, []


async def get_profile(request: Request) -> JSONResponse:
    config: PilotConfig = request.app.state.config
    if config.backend == "sqlite":
        store, user = await _authorize_sqlite(request, check_account=True)
        body = await run_in_threadpool(store.get_profile, user.user_id)
        return _json(body)

    journal = await _authorize(request, check_account=True)
    sheet: SheetClient = request.app.state.sheet
    today_str = datetime.now(config.timezone).date().isoformat()
    response = await sheet.profile_get()

    supports_write = True
    sheet_api_version = "v13"
    if _is_unknown_op_response(response):
        supports_write = False
        sheet_api_version = "legacy"
        cat_resp = await sheet.catalog()
        cat_result = cat_resp.get("result")
        if cat_resp.get("ok") is not True or not isinstance(cat_result, dict):
            return _reject(502, "profile_unavailable")
        phase_date = cat_result.get("today") if isinstance(cat_result.get("today"), str) else today_str
        phase_resp = await sheet.phase(phase_date)
        phase_result = (
            phase_resp.get("result")
            if phase_resp.get("ok") is True and isinstance(phase_resp.get("result"), dict)
            else None
        )
        normalized = _legacy_profile_from_catalog_phase(cat_result, phase_result, today_str)
    else:
        result = response.get("result")
        if response.get("ok") is not True or not isinstance(result, dict):
            return _reject(502, "profile_unavailable")
        normalized = _normalize_profile_payload(result, today_str)

    completed_at, dismissed_at = await run_in_threadpool(journal.onboarding_state)
    missing = _missing_onboarding_fields(normalized)
    return _json(
        {
            **normalized,
            "onboarding": _onboarding_summary(completed_at, dismissed_at, missing),
            "supportsProfileWrite": supports_write,
            "sheetApiVersion": sheet_api_version,
        }
    )


async def put_profile(request: Request) -> JSONResponse:
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    if config.backend == "sqlite":
        store, user = await _authorize_sqlite(request, check_account=True)
        data = await _body(request)
        tz = _user_timezone(user, config.timezone)
        today = datetime.now(tz).date()
        sheet_payload, submission_id, complete_onboarding, errors = _validate_profile_put(data, today)
        if sheet_payload is None:
            return _json({"status": "rejected", "code": "invalid_profile", "errors": errors}, 400)
        digest = (
            _canonical_digest({"payload": sheet_payload, "completeOnboarding": complete_onboarding})
            if submission_id is not None
            else None
        )
        receipt = await run_in_threadpool(
            store.upsert_profile,
            user.user_id,
            submission_id,
            digest,
            sheet_payload,
            complete_onboarding=complete_onboarding,
            today=today,
            now=int(time.time()),
        )
        if receipt.status == "conflict":
            return _json({"status": "uncertain", "code": "submission_conflict"}, 409)
        if receipt.body is None:
            return _json({"status": "uncertain", "code": "profile_uncertain"}, 503)
        return _json(receipt.body)

    journal = await _authorize(request, check_account=True)
    data = await _body(request)
    today = datetime.now(config.timezone).date()
    sheet_payload, submission_id, complete_onboarding, errors = _validate_profile_put(data, today)
    if sheet_payload is None:
        return _json({"status": "rejected", "code": "invalid_profile", "errors": errors}, 400)

    claimed = False
    if submission_id is not None:
        digest = _canonical_digest({"payload": sheet_payload, "completeOnboarding": complete_onboarding})
        receipt = await run_in_threadpool(journal.claim_profile_write, submission_id, digest)
        if receipt is not None:
            status, matches, saved_response = receipt
            if not matches:
                return _json({"status": "uncertain", "code": "submission_conflict"}, 409)
            if status == "saved" and isinstance(saved_response, dict):
                return _json(saved_response)
            if status in ("uncertain", "pending"):
                return _json({"status": "uncertain", "code": "profile_uncertain"}, 503)
            return _reject(422, "sheet_rejected")
        claimed = True

    settled = False
    sheet: SheetClient = request.app.state.sheet
    request_id = f"shape:{journal.account}:profile:{submission_id}" if submission_id else None
    try:
        try:
            response = await sheet.profile_upsert(sheet_payload, request_id=request_id)
        except Exception as exc:
            log.warning("Shape pilot profile write failed: %s", describe(exc))
            return _json({"status": "uncertain", "code": "profile_uncertain"}, 503)

        outcome = write_outcome(response)
        if outcome == "uncertain":
            return _json({"status": "uncertain", "code": "profile_uncertain"}, 503)
        if outcome == "not_committed":
            codes = _response_error_codes(response)
            if codes & {"unknown_op", "unauthorized", "unavailable"}:
                if claimed and submission_id is not None:
                    await run_in_threadpool(journal.release_profile_write, submission_id)
                    settled = True
                if "unknown_op" in codes:
                    return _reject(503, "profile_write_unsupported")
                return _reject(502, "profile_unavailable")
            if claimed and submission_id is not None:
                await run_in_threadpool(journal.finish_profile_write, submission_id, "rejected")
                settled = True
            return _reject(422, "sheet_rejected")

        result = response.get("result")
        if not isinstance(result, dict):
            return _json({"status": "uncertain", "code": "profile_uncertain"}, 503)

        normalized = _normalize_profile_payload(result, today.isoformat())
        missing = _missing_onboarding_fields(normalized)
        if complete_onboarding or not missing:
            completed_at, dismissed_at = await run_in_threadpool(
                journal.mark_onboarding_completed, int(time.time())
            )
        else:
            completed_at, dismissed_at = await run_in_threadpool(journal.onboarding_state)

        body = {
            "ok": True,
            "status": "saved",
            **normalized,
            "changed": result.get("changed") if isinstance(result.get("changed"), dict) else {},
            "onboarding": _onboarding_summary(completed_at, dismissed_at, missing),
            "supportsProfileWrite": True,
            "sheetApiVersion": "v13",
        }
        if claimed and submission_id is not None:
            await run_in_threadpool(journal.finish_profile_write, submission_id, "saved", body)
            settled = True
        return _json(body)
    finally:
        if claimed and not settled and submission_id is not None:
            with suppress(Exception):
                journal.finish_profile_write(submission_id, "uncertain")


async def dismiss_onboarding(request: Request) -> JSONResponse:
    _mutation(request, request.app.state.config)
    if _is_sqlite(request):
        store, user = await _authorize_sqlite(request, check_account=True)
        body = await run_in_threadpool(store.dismiss_onboarding, user.user_id, now=int(time.time()))
        return _json(body)

    journal = await _authorize(request, check_account=True)
    completed_at, dismissed_at = await run_in_threadpool(journal.mark_onboarding_dismissed, int(time.time()))
    return _json(
        {
            "ok": True,
            "onboarding": {
                "needsOnboarding": False,
                "completed": completed_at is not None,
                "dismissed": dismissed_at is not None,
                "completedAt": completed_at,
                "dismissedAt": dismissed_at,
            },
        }
    )


def _unsupported_sqlite_only() -> JSONResponse:
    return _json({"status": "unsupported", "code": "sqlite_only"}, 501)


def _parse_int_strict(val: Any, low: int, high: int) -> int | None:
    if type(val) is bool or not _is_finite_number(val):
        return None
    if isinstance(val, float):
        if not val.is_integer():
            return None
        val = int(val)
    if not low <= val <= high:
        return None
    return val


def _parse_text_strict(val: Any, max_len: int) -> str | None:
    if not isinstance(val, str):
        return None
    trimmed = val.strip()
    if not trimmed or len(trimmed) > max_len or not trimmed.isprintable():
        return None
    return trimmed


def _validate_plan_put(
    data: dict[str, Any],
) -> tuple[dict[str, Any] | None, str | None, list[dict[str, str]]]:
    errors: list[dict[str, str]] = []

    def add_err(path: str, message: str) -> None:
        errors.append({"path": path, "message": message})

    for key in data:
        if key not in {"id", "name", "sessions"}:
            add_err(key, "unknown field")

    submission_id: str | None = None
    if "id" in data and data["id"] is not None:
        raw_id = data["id"]
        if not isinstance(raw_id, str) or not SUBMISSION_ID.fullmatch(raw_id):
            add_err("id", "expected 32 hex characters")
        else:
            submission_id = raw_id

    plan_name = "Minha Ficha"
    if "name" in data and data["name"] is not None:
        checked_name = _parse_text_strict(data["name"], 80)
        if checked_name is None:
            add_err("name", "expected 1-80 printable characters")
        else:
            plan_name = checked_name

    raw_sessions = data.get("sessions")
    sessions_out: list[dict[str, Any]] = []
    if not isinstance(raw_sessions, list):
        add_err("sessions", "expected array")
    elif len(raw_sessions) > 12:
        add_err("sessions", "at most 12 sessions allowed")
    else:
        seen_session_norms: set[str] = set()
        for s_idx, raw_sess in enumerate(raw_sessions):
            s_path = f"sessions[{s_idx}]"
            if not isinstance(raw_sess, dict):
                add_err(s_path, "expected object")
                continue
            for sk in raw_sess:
                if sk not in {"name", "exercises"}:
                    add_err(f"{s_path}.{sk}", "unknown field")
            s_name = _parse_text_strict(raw_sess.get("name"), 80)
            if s_name is None:
                add_err(f"{s_path}.name", "expected 1-80 printable characters")
            else:
                s_norm = exercise_norm(s_name)
                if s_norm in seen_session_norms:
                    add_err(f"{s_path}.name", "duplicate session name")
                else:
                    seen_session_norms.add(s_norm)

            raw_exercises = raw_sess.get("exercises")
            ex_out: list[dict[str, Any]] = []
            if not isinstance(raw_exercises, list):
                add_err(f"{s_path}.exercises", "expected array")
            elif len(raw_exercises) > MAX_EXERCISES:
                add_err(f"{s_path}.exercises", f"at most {MAX_EXERCISES} exercises per session")
            else:
                allowed_ex = {
                    "name",
                    "muscleGroup",
                    "setsTarget",
                    "repsMin",
                    "repsMax",
                    "rirTarget",
                    "restSeconds",
                    "prescription",
                    "alternative",
                    "active",
                }
                for e_idx, raw_ex in enumerate(raw_exercises):
                    e_path = f"{s_path}.exercises[{e_idx}]"
                    if not isinstance(raw_ex, dict):
                        add_err(e_path, "expected object")
                        continue
                    for ek in raw_ex:
                        if ek not in allowed_ex:
                            add_err(f"{e_path}.{ek}", "unknown field")
                    ex_name = _parse_text_strict(raw_ex.get("name"), 80)
                    if ex_name is None:
                        add_err(f"{e_path}.name", "expected 1-80 printable characters")
                    mgroup = normalize_muscle_group(raw_ex.get("muscleGroup"))
                    if mgroup is None:
                        add_err(f"{e_path}.muscleGroup", "invalid muscleGroup")
                    presc: str | None = None
                    if (
                        "prescription" in raw_ex
                        and raw_ex["prescription"] is not None
                        and raw_ex["prescription"] != ""
                    ):
                        parsed_presc = _parse_text_strict(raw_ex["prescription"], 160)
                        if parsed_presc is None:
                            add_err(f"{e_path}.prescription", "expected 1-160 printable characters")
                        else:
                            presc = parsed_presc

                    raw_sets = raw_ex.get("setsTarget")
                    raw_reps_min = raw_ex.get("repsMin")
                    raw_reps_max = raw_ex.get("repsMax")

                    sets_target: int | None = None
                    if raw_sets is not None:
                        sets_target = _parse_int_strict(raw_sets, 1, MAX_WORK_SETS)
                        if sets_target is None:
                            add_err(f"{e_path}.setsTarget", "expected integer 1..20")

                    reps_min: int | None = None
                    if raw_reps_min is not None:
                        reps_min = _parse_int_strict(raw_reps_min, 1, 100)
                        if reps_min is None:
                            add_err(f"{e_path}.repsMin", "expected integer 1..100")

                    reps_max: int | None = None
                    if raw_reps_max is not None:
                        reps_max = _parse_int_strict(raw_reps_max, 1, 200)
                        if reps_max is None or (reps_min is not None and reps_max < reps_min):
                            add_err(f"{e_path}.repsMax", "expected integer >= repsMin and <= 200")

                    has_all_structured = (
                        sets_target is not None and reps_min is not None and reps_max is not None
                    )
                    if not has_all_structured and presc is None:
                        if raw_sets is None:
                            add_err(f"{e_path}.setsTarget", "expected integer 1..20 or prescription")
                        if raw_reps_min is None:
                            add_err(f"{e_path}.repsMin", "expected integer 1..100 or prescription")
                        if raw_reps_max is None:
                            add_err(
                                f"{e_path}.repsMax", "expected integer >= repsMin and <= 200 or prescription"
                            )

                    rir_target: float | None = None
                    if "rirTarget" in raw_ex and raw_ex["rirTarget"] is not None:
                        raw_rir = raw_ex["rirTarget"]
                        if not _is_finite_number(raw_rir) or not 0.0 <= float(raw_rir) <= 10.0:
                            add_err(f"{e_path}.rirTarget", "expected number 0..10 or null")
                        else:
                            rir_target = float(raw_rir)

                    rest_s: int | None = None
                    if "restSeconds" in raw_ex and raw_ex["restSeconds"] is not None:
                        parsed_rest = _parse_int_strict(raw_ex["restSeconds"], 15, 600)
                        if parsed_rest is None:
                            add_err(f"{e_path}.restSeconds", "expected integer 15..600 or null")
                        else:
                            rest_s = parsed_rest

                    alt: str | None = None
                    if (
                        "alternative" in raw_ex
                        and raw_ex["alternative"] is not None
                        and raw_ex["alternative"] != ""
                    ):
                        parsed_alt = _parse_text_strict(raw_ex["alternative"], 80)
                        if parsed_alt is None:
                            add_err(f"{e_path}.alternative", "expected 1-80 printable characters")
                        else:
                            alt = parsed_alt

                    active = True
                    if "active" in raw_ex:
                        if type(raw_ex["active"]) is not bool:
                            add_err(f"{e_path}.active", "expected boolean")
                        else:
                            active = raw_ex["active"]

                    if (
                        ex_name is not None
                        and mgroup is not None
                        and (has_all_structured or presc is not None)
                    ):
                        ex_out.append(
                            {
                                "name": ex_name,
                                "muscleGroup": mgroup,
                                "setsTarget": sets_target,
                                "repsMin": reps_min,
                                "repsMax": reps_max,
                                "rirTarget": rir_target,
                                "restSeconds": rest_s,
                                "prescription": presc,
                                "alternative": alt,
                                "active": active,
                            }
                        )
            if s_name is not None:
                sessions_out.append({"name": s_name, "exercises": ex_out})

    if errors:
        return None, submission_id, errors
    return {"name": plan_name, "sessions": sessions_out}, submission_id, []


def _validate_exercise_create(
    data: dict[str, Any],
) -> tuple[tuple[str, str, str | None, list[str] | None] | None, list[dict[str, str]]]:
    errors: list[dict[str, str]] = []
    for key in data:
        if key not in {"name", "muscleGroup", "equipment", "secondary"}:
            errors.append({"path": key, "message": "unknown field"})
    name = _parse_text_strict(data.get("name"), 80)
    if name is None:
        errors.append({"path": "name", "message": "expected 1-80 printable characters"})
    mgroup = normalize_muscle_group(data.get("muscleGroup"))
    if mgroup is None:
        errors.append({"path": "muscleGroup", "message": "invalid muscleGroup"})
    equipment = data.get("equipment")
    if equipment is not None and (not isinstance(equipment, str) or equipment not in EQUIPMENT):
        errors.append({"path": "equipment", "message": "invalid equipment"})
    secondary: list[str] | None = None
    raw_secondary = data.get("secondary")
    if raw_secondary is not None:
        groups = (
            [normalize_muscle_group(m) for m in raw_secondary] if isinstance(raw_secondary, list) else None
        )
        if groups is None or len(groups) > MAX_SECONDARY_MUSCLES or None in groups:
            errors.append({"path": "secondary", "message": "expected up to 3 muscle groups"})
        else:
            secondary = [g for g in groups if g is not None]
            if mgroup in secondary or len(set(secondary)) != len(secondary):
                errors.append({"path": "secondary", "message": "repeated muscle group"})
    if errors or name is None or mgroup is None:
        return None, errors
    return (name, mgroup, equipment, secondary), []


def _validate_checkin_post(
    data: dict[str, Any], today: date
) -> tuple[dict[str, Any] | None, str | None, list[dict[str, str]]]:
    errors: list[dict[str, str]] = []
    allowed = {"id", "date", "weightKg", "waistCm", "hipCm", "chestCm", "armCm", "thighCm"}
    for key in data:
        if key not in allowed:
            errors.append({"path": key, "message": "unknown field"})

    submission_id: str | None = None
    if "id" in data and data["id"] is not None:
        raw_id = data["id"]
        if not isinstance(raw_id, str) or not SUBMISSION_ID.fullmatch(raw_id):
            errors.append({"path": "id", "message": "expected 32 hex characters"})
        else:
            submission_id = raw_id

    out: dict[str, Any] = {}
    if "date" in data and data["date"] is not None:
        raw_date = data["date"]
        ok_date = False
        if isinstance(raw_date, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw_date):
            try:
                parsed = date.fromisoformat(raw_date)
                ok_date = parsed.isoformat() == raw_date and raw_date >= "2000-01-01" and parsed <= today
            except ValueError:
                ok_date = False
        if not ok_date:
            errors.append({"path": "date", "message": "invalid or future date"})
        else:
            out["date"] = raw_date

    metric_count = 0
    if "weightKg" in data and data["weightKg"] is not None:
        val = data["weightKg"]
        if not _is_finite_number(val) or not 20.0 <= float(val) <= 350.0:
            errors.append({"path": "weightKg", "message": "must be between 20 and 350"})
        else:
            out["weightKg"] = float(val)
            metric_count += 1

    for field_name, (low, high) in CHECKIN_MEASURE_RANGES.items():
        if field_name in data and data[field_name] is not None:
            val = data[field_name]
            if not _is_finite_number(val) or not low <= float(val) <= high:
                errors.append({"path": field_name, "message": f"must be between {low:g} and {high:g}"})
            else:
                out[field_name] = float(val)
                metric_count += 1

    if metric_count == 0 and not errors:
        errors.append({"path": "body", "message": "at least one numeric metric is required"})

    if errors:
        return None, submission_id, errors
    return out, submission_id, []


def _validate_custom_food_post(data: dict[str, Any]) -> tuple[dict[str, Any] | None, list[dict[str, str]]]:
    errors: list[dict[str, str]] = []
    allowed = {
        "name",
        "baseUnit",
        "baseQty",
        "kcal",
        "protein",
        "carbs",
        "fat",
        "fiber",
        "altUnit",
        "altUnitQty",
        "barcode",
        "expectedId",
    }
    for key in data:
        if key not in allowed:
            errors.append({"path": key, "message": "unknown field"})

    name = _parse_text_strict(data.get("name"), 80)
    if name is None:
        errors.append({"path": "name", "message": "expected 1-80 printable characters"})

    raw_unit = data.get("baseUnit")
    base_unit = raw_unit.strip().lower() if isinstance(raw_unit, str) else ""
    if base_unit not in ALLOWED_CUSTOM_FOOD_UNITS:
        errors.append({"path": "baseUnit", "message": "unsupported baseUnit"})

    base_qty = data.get("baseQty")
    base_qty_num: float | None = None
    if not _is_finite_number(base_qty) or not 0.01 <= float(base_qty) <= 100000.0:
        errors.append({"path": "baseQty", "message": "expected finite number between 0.01 and 100000"})
    else:
        base_qty_num = float(base_qty)

    macros: dict[str, float] = {}
    for mk in ("kcal", "protein", "carbs", "fat"):
        mv = data.get(mk)
        if not _is_finite_number(mv) or not 0.0 <= float(mv) <= 100000.0:
            errors.append({"path": mk, "message": "expected finite number >= 0"})
        else:
            macros[mk] = float(mv)

    fiber = 0.0
    if "fiber" in data and data["fiber"] is not None:
        fv = data["fiber"]
        if not _is_finite_number(fv) or not 0.0 <= float(fv) <= 100000.0:
            errors.append({"path": "fiber", "message": "expected finite number >= 0"})
        else:
            fiber = float(fv)

    raw_alt_unit = data.get("altUnit")
    raw_alt_qty = data.get("altUnitQty")
    has_alt_unit = raw_alt_unit is not None and raw_alt_unit != ""
    has_alt_qty = raw_alt_qty is not None
    alt_unit: str | None = None
    alt_qty: float | None = None
    if has_alt_unit or has_alt_qty:
        alt_unit = _parse_text_strict(raw_alt_unit, 20)
        if alt_unit is None:
            errors.append({"path": "altUnit", "message": "expected 1-20 printable characters"})
        if not _is_finite_number(raw_alt_qty) or not 0.01 <= float(raw_alt_qty) <= 100000.0:
            errors.append({"path": "altUnitQty", "message": "expected finite number between 0.01 and 100000"})
        else:
            alt_qty = float(raw_alt_qty)

    if errors or name is None or base_qty_num is None:
        return None, errors
    return (
        {
            "name": name,
            "baseUnit": base_unit,
            "baseQty": base_qty_num,
            "kcal": macros["kcal"],
            "protein": macros["protein"],
            "carbs": macros["carbs"],
            "fat": macros["fat"],
            "fiber": fiber,
            "altUnit": alt_unit,
            "altUnitQty": alt_qty,
            **({"barcode": data["barcode"]} if "barcode" in data else {}),
            **({"expectedId": data["expectedId"]} if "expectedId" in data else {}),
        },
        [],
    )


def _validate_favorite_post(data: dict[str, Any]) -> tuple[dict[str, Any] | None, list[dict[str, str]]]:
    errors: list[dict[str, str]] = []
    for key in data:
        if key not in {"name", "items", "servings", "expectedId"}:
            errors.append({"path": key, "message": "unknown field"})

    servings = data.get("servings")
    if "servings" in data and (type(servings) is not int or not 1 <= servings <= 100):
        errors.append({"path": "servings", "message": "expected an integer between 1 and 100"})

    name = _parse_text_strict(data.get("name"), 80)
    if name is None:
        errors.append({"path": "name", "message": "expected 1-80 printable characters"})

    raw_items = data.get("items")
    items_out: list[dict[str, Any]] = []
    if not isinstance(raw_items, list) or not 1 <= len(raw_items) <= 25:
        errors.append({"path": "items", "message": "expected array with 1-25 items"})
    else:
        for idx, raw_item in enumerate(raw_items):
            ip = f"items[{idx}]"
            if not isinstance(raw_item, dict):
                errors.append({"path": ip, "message": "expected object"})
                continue
            for ik in raw_item:
                if ik not in {"food", "qty", "unit"}:
                    errors.append({"path": f"{ip}.{ik}", "message": "unknown field"})
            food_name = _parse_text_strict(raw_item.get("food"), 120)
            if food_name is None:
                errors.append({"path": f"{ip}.food", "message": "expected 1-120 printable characters"})
            qty = raw_item.get("qty")
            if not _is_finite_number(qty) or not 0.0 < float(qty) <= 100000.0:
                errors.append({"path": f"{ip}.qty", "message": "expected finite number > 0"})
            unit: str | None = None
            if "unit" in raw_item and raw_item["unit"] is not None and raw_item["unit"] != "":
                unit = _parse_text_strict(raw_item["unit"], 20)
                if unit is None:
                    errors.append({"path": f"{ip}.unit", "message": "expected 1-20 printable characters"})
            if food_name is not None and _is_finite_number(qty) and float(qty) > 0:
                item_clean: dict[str, Any] = {"food": food_name, "qty": float(qty)}
                if unit is not None:
                    item_clean["unit"] = unit
                items_out.append(item_clean)

    if errors or name is None:
        return None, errors
    return {
        "name": name,
        "items": items_out,
        "servings": servings,
        **({"expectedId": data["expectedId"]} if "expectedId" in data else {}),
    }, []


async def get_plan(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user = await _authorize_sqlite(request, check_account=True)
    body = await run_in_threadpool(store.get_plan, user.user_id)
    return _json(body)


async def put_plan(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    data = await _body(request, max_bytes=MAX_PLAN_PAYLOAD_BYTES)
    plan_payload, submission_id, errors = _validate_plan_put(data)
    if plan_payload is None:
        return _json({"status": "rejected", "code": "invalid_plan", "errors": errors}, 422)
    digest = _canonical_digest(plan_payload) if submission_id is not None else None
    receipt = await run_in_threadpool(
        store.put_plan,
        user.user_id,
        submission_id,
        digest,
        plan_payload,
        now=int(time.time()),
    )
    if receipt.status == "conflict":
        return _json({"status": "uncertain", "code": "submission_conflict"}, 409)
    if receipt.body is None:
        return _json({"status": "uncertain", "code": "plan_uncertain"}, 503)
    return _json(receipt.body)


async def create_exercise(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    data = await _body(request)
    parsed, errors = _validate_exercise_create(data)
    if parsed is None:
        return _json({"status": "rejected", "code": "invalid_exercise", "errors": errors}, 422)
    name, mgroup, equipment, secondary = parsed
    outcome, ex_obj = await run_in_threadpool(
        store.create_custom_exercise,
        user.user_id,
        name,
        mgroup,
        equipment=equipment,
        secondary=secondary,
    )
    if outcome == "conflict":
        return _reject(409, "exercise_conflict")
    status = 201 if outcome == "created" else 200
    return _json({"exercise": ex_obj, "created": outcome == "created"}, status)


async def exercise_catalog(request: Request) -> Response:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user = await _authorize_sqlite(request, check_account=True)
    exercises = await run_in_threadpool(store.exercise_library, user.user_id)
    response = JSONResponse({"exercises": exercises})
    etag = f'"{hashlib.sha256(bytes(response.body)).hexdigest()[:32]}"'
    headers = {"ETag": etag, "Cache-Control": "private, max-age=86400", "Vary": "Cookie"}
    seen = request.headers.get("if-none-match", "")
    if etag in (tag.strip().removeprefix("W/") for tag in seen.split(",")):
        return Response(status_code=304, headers=headers)
    response.headers.update(headers)
    return response


async def coaching_action(request: Request) -> JSONResponse:
    """Invite credentials and private link IDs belong in the body, never in a URL."""
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    _mutation(request, request.app.state.config)
    store, user = await _authorize_sqlite(request, check_account=True)
    professionals = request.app.state.professionals
    action = request.path_params["action"]
    # An account can still discover and withdraw its consent if the pilot stops.
    if not professionals and action not in {"overview", "revoke"}:
        return _reject(404, "unavailable")
    data = await _body(request, max_bytes=2048)

    def execute() -> dict[str, Any]:
        with store.connect() as db:
            return coaching.run(
                db, user.user_id, action, data, professionals=professionals, now=int(time.time())
            )

    try:
        return _json(await run_in_threadpool(execute))
    except coaching.CoachingError as exc:
        return _reject(exc.status, exc.code)


async def pilot_interest(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    write = request.method in {"PUT", "DELETE"}
    if write:
        _mutation(request, request.app.state.config)
    store, user = await _authorize_sqlite(request, check_account=True)
    price = request.app.state.offer_price
    if not price and request.method == "PUT":
        return _reject(404, "unavailable")
    data = await _body(request, max_bytes=1024) if request.method == "PUT" else {}

    def execute() -> dict[str, Any]:
        with store.connect(write=write) as db:
            return product_pilot.interest(
                db, user.user_id, request.method, data, price=price, now=int(time.time())
            )

    try:
        return _json(await run_in_threadpool(execute))
    except ValueError:
        return _reject(422, "invalid_interest")


async def get_shaping_week(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user = await _authorize_sqlite(request, check_account=True)
    return _json(await run_in_threadpool(store.get_week_summary, user.user_id))


async def get_progress(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user = await _authorize_sqlite(request, check_account=True)
    query = request.query_params
    if set(query) - {"weeks"} or len(query.getlist("weeks")) > 1:
        return _reject(422, "invalid_weeks")
    raw_weeks = query.get("weeks", "12")
    if not re.fullmatch(r"[1-9]\d*", raw_weeks):
        return _reject(422, "invalid_weeks")
    weeks = int(raw_weeks)
    if not 1 <= weeks <= 52:
        return _reject(422, "invalid_weeks")
    body = await run_in_threadpool(store.get_progress, user.user_id, weeks=weeks)
    return _json(body)


async def post_checkin(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    data = await _body(request)
    tz = _user_timezone(user, config.timezone)
    today = datetime.now(tz).date()
    checkin_payload, submission_id, errors = _validate_checkin_post(data, today)
    if checkin_payload is None:
        return _json({"status": "rejected", "code": "invalid_checkin", "errors": errors}, 422)
    digest = _canonical_digest(checkin_payload) if submission_id is not None else None
    receipt = await run_in_threadpool(
        store.upsert_checkin,
        user.user_id,
        submission_id,
        digest,
        checkin_payload,
        today=today,
        now=int(time.time()),
    )
    if receipt.status == "conflict":
        return _json({"status": "uncertain", "code": "submission_conflict"}, 409)
    if receipt.body is None:
        return _json({"status": "uncertain", "code": "checkin_uncertain"}, 503)
    return _json(receipt.body)


async def get_custom_foods(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user = await _authorize_sqlite(request, check_account=True)
    body = await run_in_threadpool(store.list_custom_foods_and_favorites, user.user_id)
    return _json(body)


async def post_custom_food(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    data = await _body(request)
    food_payload, errors = _validate_custom_food_post(data)
    if food_payload is None:
        return _json({"status": "rejected", "code": "invalid_food", "errors": errors}, 422)
    try:
        created, food_obj = await run_in_threadpool(
            store.save_custom_food, user.user_id, food_payload, now=int(time.time())
        )
    except FoodValidationError as exc:
        return _json({"status": "rejected", "code": "invalid_food", "errors": exc.errors}, 422)
    return _json({"food": food_obj, "created": created}, 201 if created else 200)


def _parse_sqlite_rowid(raw_id: str) -> int | None:
    if not raw_id or len(raw_id) > 19 or not re.fullmatch(r"[1-9]\d*", raw_id):
        return None
    val = int(raw_id)
    if not 1 <= val <= _SQLITE_INT64_MAX:
        return None
    return val


async def delete_custom_food(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    food_id = _parse_sqlite_rowid(request.path_params.get("food_id", ""))
    if food_id is None:
        return _reject(404, "not_found")
    deleted = await run_in_threadpool(store.delete_custom_food, user.user_id, food_id)
    if not deleted:
        return _reject(404, "not_found")
    return _json({"ok": True, "deleted": True})


async def post_food_favorite(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    data = await _body(request)
    fav_payload, errors = _validate_favorite_post(data)
    if fav_payload is None:
        return _json({"status": "rejected", "code": "invalid_favorite", "errors": errors}, 422)
    try:
        created, fav_obj = await run_in_threadpool(
            store.save_food_favorite, user.user_id, fav_payload, now=int(time.time())
        )
    except FoodValidationError as exc:
        return _json({"status": "rejected", "code": "invalid_favorite", "errors": exc.errors}, 422)
    return _json({"favorite": fav_obj, "created": created}, 201 if created else 200)


async def delete_food_favorite(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    fav_id = _parse_sqlite_rowid(request.path_params.get("favorite_id", ""))
    if fav_id is None:
        return _reject(404, "not_found")
    deleted = await run_in_threadpool(store.delete_food_favorite, user.user_id, fav_id)
    if not deleted:
        return _reject(404, "not_found")
    return _json({"ok": True, "deleted": True})


async def get_plan_templates(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    await _authorize_sqlite(request, check_account=True)
    return _json({"templates": list_plan_templates()})


def _parse_league_id(raw_id: str) -> str | None:
    if not raw_id or not LEAGUE_ID_RE.fullmatch(raw_id):
        return None
    return raw_id


def _parse_league_month(raw_month: str) -> str | None:
    if not LEAGUE_MONTH_RE.fullmatch(raw_month):
        return None
    year = int(raw_month[:4])
    if not 2000 <= year <= 2100:
        return None
    return raw_month


async def list_leagues(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user = await _authorize_sqlite(request, check_account=True)
    leagues = await run_in_threadpool(store.list_leagues, user.user_id)
    return _json({"leagues": leagues})


async def create_league(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    data = await _body(request)
    errors: list[dict[str, str]] = []
    for key in data:
        if key != "name":
            errors.append({"path": key, "message": "unknown field"})
    raw_name = data.get("name")
    name: str | None = None
    if not isinstance(raw_name, str):
        errors.append({"path": "name", "message": "expected string"})
    else:
        trimmed = raw_name.strip()
        if not 2 <= len(trimmed) <= 50 or not trimmed.isprintable():
            errors.append({"path": "name", "message": "expected 2-50 printable characters"})
        else:
            name = trimmed
    if errors or name is None:
        return _json({"status": "rejected", "code": "invalid_league", "errors": errors}, 422)
    status, league = await run_in_threadpool(store.create_league, user.user_id, name, now=int(time.time()))
    if status == "user_limit":
        return _reject(409, "league_limit")
    assert league is not None
    return _json({"league": league}, 201)


async def join_league(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    data = await _body(request)
    errors: list[dict[str, str]] = []
    for key in data:
        if key != "inviteCode":
            errors.append({"path": key, "message": "unknown field"})
    raw_code = data.get("inviteCode")
    code: str | None = None
    if not isinstance(raw_code, str):
        errors.append({"path": "inviteCode", "message": "expected string"})
    else:
        normalized = raw_code.strip().upper().replace("-", "")
        if not LEAGUE_INVITE_CODE_RE.fullmatch(normalized):
            errors.append({"path": "inviteCode", "message": "expected 8-character invite code"})
        else:
            code = normalized
    if errors or code is None:
        return _json({"status": "rejected", "code": "invalid_invite_code", "errors": errors}, 422)
    status, league = await run_in_threadpool(store.join_league, user.user_id, code, now=int(time.time()))
    if status == "rate_limited":
        response = _reject(429, "attempt_limit")
        response.headers["Retry-After"] = str(LEAGUE_JOIN_WINDOW)
        return response
    if status == "not_found":
        return _reject(404, "not_found")
    if status == "league_full":
        return _reject(409, "league_full")
    if status == "user_limit":
        return _reject(409, "league_limit")
    assert league is not None
    return _json({"league": league, "alreadyMember": status == "already_member"})


async def get_league_detail(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user = await _authorize_sqlite(request, check_account=True)
    league_id = _parse_league_id(request.path_params.get("league_id", ""))
    if league_id is None:
        return _reject(404, "not_found")
    query = request.query_params
    if set(query) - {"month"} or len(query.getlist("month")) > 1:
        return _reject(422, "invalid_month")
    month_param: str | None = None
    if "month" in query:
        month_param = _parse_league_month(query.get("month", ""))
        if month_param is None:
            return _reject(422, "invalid_month")
    detail = await run_in_threadpool(store.get_league_detail, user.user_id, league_id, month=month_param)
    if detail is None:
        return _reject(404, "not_found")
    return _json(detail)


async def leave_league(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    league_id = _parse_league_id(request.path_params.get("league_id", ""))
    if league_id is None:
        return _reject(404, "not_found")
    status, payload = await run_in_threadpool(
        store.leave_league, user.user_id, league_id, now=int(time.time())
    )
    if status == "not_found" or payload is None:
        return _reject(404, "not_found")
    return _json(payload)


async def rotate_league_code(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    league_id = _parse_league_id(request.path_params.get("league_id", ""))
    if league_id is None:
        return _reject(404, "not_found")
    status, new_code = await run_in_threadpool(
        store.rotate_league_code, user.user_id, league_id, now=int(time.time())
    )
    if status == "not_found":
        return _reject(404, "not_found")
    if status == "forbidden":
        return _reject(403, "forbidden")
    assert new_code is not None
    return _json({"ok": True, "inviteCode": new_code})


async def delete_league(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    league_id = _parse_league_id(request.path_params.get("league_id", ""))
    if league_id is None:
        return _reject(404, "not_found")
    status = await run_in_threadpool(store.delete_league, user.user_id, league_id)
    if status == "not_found":
        return _reject(404, "not_found")
    if status == "forbidden":
        return _reject(403, "forbidden")
    return _json({"ok": True, "deleted": True})


LEAGUE_REACTION_WINDOW = 60
LEAGUE_REACTION_LIMIT = 60  # fires given or taken back per minute, per person
LEAGUE_CHALLENGE_CREATE_WINDOW = 3600
LEAGUE_CHALLENGE_CREATE_LIMIT = 10  # challenges created per hour, per person (cancelled rows are kept)


async def _league_social_preflight(request: Request, *, mutation: bool) -> tuple[SqliteShapeStore, str, str]:
    """Web session only: PAT (403) -> Origin (403) -> session (401) -> account (409) -> league id (404)."""
    store, user_id = await _plan_share_preflight(request, mutation=mutation)
    league_id = _parse_league_id(request.path_params.get("league_id", ""))
    if league_id is None:
        raise RequestError(404, "not_found")
    return store, user_id, league_id


async def get_league_feed(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id, league_id = await _league_social_preflight(request, mutation=False)
    feed = await run_in_threadpool(store.get_league_feed, user_id, league_id)
    if feed is None:
        return _reject(404, "not_found")
    return _json(feed)


async def put_league_feed_sharing(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id, league_id = await _league_social_preflight(request, mutation=True)
    data = await _body(request)
    enabled = data.get("enabled")
    if _body_keys(data, {"enabled"}) is not None or not isinstance(enabled, bool):
        return _reject(422, "invalid_request")
    result = await run_in_threadpool(store.set_feed_sharing, user_id, league_id, enabled)
    if result is None:
        return _reject(404, "not_found")
    return _json(result)


_CHALLENGE_ID_RE = re.compile(r"[0-9a-f]{32}")
_CHALLENGE_KINDS = ("workout_days", "water_days")
_CHALLENGE_DURATIONS = (7, 14, 30)
_ISO_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")


async def _challenge_preflight(request: Request, *, mutation: bool) -> tuple[SqliteShapeStore, str]:
    """PAT (403) -> Origin (403) -> session (401) -> account (409). Callers answer 501 first."""
    if _has_pat_authorization(request):
        raise RequestError(403, "pat_forbidden")
    if mutation:
        _mutation(request, request.app.state.config)
    store, user = await _authorize_sqlite(request, check_account=True)
    return store, user.user_id


def _challenge_path_ids(request: Request, *, with_challenge: bool) -> tuple[str, str] | None:
    league_id = _parse_league_id(request.path_params.get("league_id", ""))
    if league_id is None:
        return None
    if not with_challenge:
        return league_id, ""
    cid = request.path_params.get("challenge_id", "")
    if not _CHALLENGE_ID_RE.fullmatch(cid):
        return None
    return league_id, cid


def _challenge_error(status: str) -> JSONResponse | None:
    if status == "not_found":
        return _reject(404, "not_found")
    if status == "forbidden":
        return _reject(403, "forbidden")
    if status == "water_goal_required":
        return _reject(422, "water_goal_required")
    if status == "challenge_limit":
        return _reject(409, "challenge_limit")
    if status == "challenge_closed":
        return _reject(409, "challenge_closed")
    if status in {"invalid_kind", "invalid_duration", "invalid_target", "invalid_start"}:
        return _reject(422, "invalid_challenge")
    return None


async def list_league_challenges(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _challenge_preflight(request, mutation=False)
    ids = _challenge_path_ids(request, with_challenge=False)
    if ids is None:
        return _reject(404, "not_found")
    result = await run_in_threadpool(store.list_league_challenges, user_id, ids[0])
    if result is None:
        return _reject(404, "not_found")
    return _json(result)


async def _league_reaction(request: Request, *, on: bool) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id, league_id = await _league_social_preflight(request, mutation=True)
    data = await _body(request)
    slug, key = data.get("slug"), data.get("key")
    if (
        _body_keys(data, {"slug", "key"}) is not None
        or not isinstance(slug, str)
        or not validate_slug(slug)
        or not isinstance(key, str)
        or EVENT_KEY_RE.fullmatch(key) is None
    ):
        return _reject(422, "invalid_request")
    allowed = await run_in_threadpool(
        store.check_rate_limit,
        f"league_react:{user_id}",
        window=LEAGUE_REACTION_WINDOW,
        limit=LEAGUE_REACTION_LIMIT,
        now=int(time.time()),
    )
    if not allowed:
        response = _reject(429, "rate_limited")
        response.headers["Retry-After"] = str(LEAGUE_REACTION_WINDOW)
        return response
    status = await run_in_threadpool(
        store.set_league_reaction, user_id, league_id, slug, key, on, now=int(time.time())
    )
    if status == "not_found":
        return _reject(404, "not_found")
    if status == "self":
        return _reject(400, "cannot_react_to_self")
    return _json({"ok": True, "key": key, "slug": slug, "mine": on})


async def put_league_reaction(request: Request) -> JSONResponse:
    return await _league_reaction(request, on=True)


async def delete_league_reaction(request: Request) -> JSONResponse:
    return await _league_reaction(request, on=False)


async def remove_league_member(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id, league_id = await _league_social_preflight(request, mutation=True)
    slug = request.path_params.get("slug", "")
    if not validate_slug(slug):
        return _reject(404, "not_found")
    status = await run_in_threadpool(store.remove_league_member, user_id, league_id, slug)
    if status == "not_found":
        return _reject(404, "not_found")
    if status == "forbidden":
        return _reject(403, "forbidden")
    if status == "self":
        return _reject(400, "cannot_remove_self")
    return _json({"ok": True, "removed": slug})


def _int_field(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


async def create_league_challenge(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _challenge_preflight(request, mutation=True)
    ids = _challenge_path_ids(request, with_challenge=False)
    if ids is None:
        return _reject(404, "not_found")
    data = await _body(request)
    errors: list[dict[str, str]] = []
    for key in data:
        if key not in {"kind", "durationDays", "target", "startOffset", "startDate"}:
            errors.append({"path": key, "message": "unknown field"})
    kind = data.get("kind")
    if kind not in _CHALLENGE_KINDS:
        errors.append({"path": "kind", "message": "expected workout_days or water_days"})
    duration = _int_field(data.get("durationDays"))
    if duration not in _CHALLENGE_DURATIONS:
        errors.append({"path": "durationDays", "message": "expected 7, 14 or 30"})
    target = _int_field(data.get("target"))
    if target is None or target < 1 or (duration in _CHALLENGE_DURATIONS and target > (duration or 0)):
        errors.append({"path": "target", "message": "expected 1 up to durationDays"})
    offset = data.get("startOffset", "today")
    start_date: date | None = None
    if "startDate" in data:
        raw_start = data["startDate"]
        if "startOffset" in data or not isinstance(raw_start, str) or not _ISO_DATE_RE.fullmatch(raw_start):
            errors.append({"path": "startDate", "message": "expected one of startOffset or YYYY-MM-DD"})
        else:
            try:
                start_date = date.fromisoformat(raw_start)
            except ValueError:
                errors.append({"path": "startDate", "message": "invalid date"})
    elif not isinstance(offset, str) or offset not in {"today", "tomorrow"}:
        errors.append({"path": "startOffset", "message": "expected today or tomorrow"})
    if errors or target is None or duration is None:
        return _json({"status": "rejected", "code": "invalid_challenge", "errors": errors}, 422)
    allowed = await run_in_threadpool(
        store.check_rate_limit,
        f"league_challenge_create:{user_id}",
        window=LEAGUE_CHALLENGE_CREATE_WINDOW,
        limit=LEAGUE_CHALLENGE_CREATE_LIMIT,
        now=int(time.time()),
    )
    if not allowed:
        response = _reject(429, "rate_limited")
        response.headers["Retry-After"] = str(LEAGUE_CHALLENGE_CREATE_WINDOW)
        return response
    status, challenge = await run_in_threadpool(
        store.create_league_challenge,
        user_id,
        ids[0],
        kind=str(kind),
        duration_days=duration,
        target=target,
        start_date=start_date,
        start_offset=str(offset),
        now=int(time.time()),
    )
    if (failure := _challenge_error(status)) is not None:
        return failure
    return _json({"challenge": challenge}, 201)


async def _challenge_participation(request: Request, *, join: bool) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _challenge_preflight(request, mutation=True)
    ids = _challenge_path_ids(request, with_challenge=True)
    if ids is None:
        return _reject(404, "not_found")
    status, challenge = await run_in_threadpool(
        store.set_league_challenge_participation,
        user_id,
        ids[0],
        ids[1],
        join=join,
        now=int(time.time()),
    )
    if (failure := _challenge_error(status)) is not None:
        return failure
    return _json({"challenge": challenge})


async def join_league_challenge(request: Request) -> JSONResponse:
    return await _challenge_participation(request, join=True)


async def leave_league_challenge(request: Request) -> JSONResponse:
    return await _challenge_participation(request, join=False)


async def cancel_league_challenge(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _challenge_preflight(request, mutation=True)
    ids = _challenge_path_ids(request, with_challenge=True)
    if ids is None:
        return _reject(404, "not_found")
    status = await run_in_threadpool(
        store.cancel_league_challenge, user_id, ids[0], ids[1], now=int(time.time())
    )
    if (failure := _challenge_error(status)) is not None:
        return failure
    return _json({"ok": True, "cancelled": True})


_API_TOKEN_ID_RE = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")


def _has_pat_authorization(request: Request) -> bool:
    for header in request.headers.getlist("authorization"):
        parts = header.strip().split(None, 1)
        if len(parts) == 2 and parts[0].lower() == "bearer" and parts[1].strip().startswith(API_TOKEN_PREFIX):
            return True
    return False


async def list_api_tokens(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    if _has_pat_authorization(request):
        return _reject(403, "pat_forbidden")
    store, user = await _authorize_sqlite(request, check_account=True)
    tokens = await run_in_threadpool(store.list_api_tokens, user.user_id, now=int(time.time()))
    return _json({"tokens": tokens, "mcpPath": "/mcp", "maxActive": API_TOKEN_MAX_ACTIVE})


async def create_api_token(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    if _has_pat_authorization(request):
        return _reject(403, "pat_forbidden")
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    now = int(time.time())
    allowed = await run_in_threadpool(
        store.check_rate_limit,
        f"pat_create:{user.user_id}",
        window=API_TOKEN_RATE_WINDOW,
        limit=API_TOKEN_RATE_LIMIT,
        now=now,
    )
    if not allowed:
        response = _reject(429, "attempt_limit")
        response.headers["Retry-After"] = str(API_TOKEN_RATE_WINDOW)
        return response

    data = await _body(request)
    errors: list[dict[str, str]] = []
    allowed_keys = {"name", "scope", "expiresAt"}
    for key in data:
        if key not in allowed_keys:
            errors.append({"path": key, "message": "unknown field"})

    raw_name = data.get("name")
    name: str | None = None
    if not isinstance(raw_name, str):
        errors.append({"path": "name", "message": "expected string"})
    else:
        trimmed = raw_name.strip()
        if not 1 <= len(trimmed) <= 48 or not trimmed.isprintable():
            errors.append({"path": "name", "message": "expected 1-48 printable characters"})
        else:
            name = trimmed

    raw_scope = data.get("scope", "read")
    scope: str | None = None
    if not isinstance(raw_scope, str) or raw_scope not in API_TOKEN_SCOPES:
        errors.append({"path": "scope", "message": "expected 'read' or 'read_write'"})
    else:
        scope = raw_scope

    expires_at: int | None = None
    if "expiresAt" in data and data["expiresAt"] is not None:
        raw_exp = data["expiresAt"]
        if type(raw_exp) is not int or raw_exp <= now or raw_exp > _SQLITE_INT64_MAX:
            errors.append({"path": "expiresAt", "message": "expected future unix timestamp"})
        else:
            expires_at = raw_exp

    if errors or name is None or scope is None:
        return _json({"status": "rejected", "code": "invalid_token", "errors": errors}, 422)

    try:
        raw_token, token_info = await run_in_threadpool(
            store.create_api_token,
            user.user_id,
            name,
            scope,
            expires_at,
            now=now,
        )
    except ApiTokenLimitError:
        return _reject(409, "limit_reached")
    except ApiTokenValidationError:
        return _reject(422, "invalid_token")

    return _json({"token": raw_token, "tokenInfo": token_info}, 201)


async def delete_api_token(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    if _has_pat_authorization(request):
        return _reject(403, "pat_forbidden")
    config: PilotConfig = request.app.state.config
    _mutation(request, config)
    store, user = await _authorize_sqlite(request, check_account=True)
    now = int(time.time())
    allowed = await run_in_threadpool(
        store.check_rate_limit,
        f"pat_revoke:{user.user_id}",
        window=API_TOKEN_RATE_WINDOW,
        limit=API_TOKEN_RATE_LIMIT,
        now=now,
    )
    if not allowed:
        response = _reject(429, "attempt_limit")
        response.headers["Retry-After"] = str(API_TOKEN_RATE_WINDOW)
        return response

    token_id = request.path_params.get("token_id", "")
    if not _API_TOKEN_ID_RE.fullmatch(token_id):
        return _json({"error": "not_found"}, 404)

    revoked = await run_in_threadpool(store.revoke_api_token, user.user_id, token_id, now=now)
    if not revoked:
        return _json({"error": "not_found"}, 404)
    return _json({"revoked": True, "id": token_id})


# ---------------------------------------------------------------------------------------------
# Voice for the PWA: /api/voice/transcribe and /api/voice/parse (sqlite backend, web session only)
# Nothing below logs audio, transcripts, typed text, prompts, model output or secrets.
# ---------------------------------------------------------------------------------------------

VOICE_TX_MIN_LIMIT = 6
VOICE_TX_DAY_LIMIT = 30
VOICE_PARSE_MIN_LIMIT = 10
VOICE_PARSE_DAY_LIMIT = 50
VOICE_MINUTE = 60
VOICE_DAY = 86_400
VOICE_GLOBAL_CONCURRENCY = 4
VOICE_PARSE_MAX_BYTES = 8192
VOICE_BODY_READ_TIMEOUT_S = 15.0
_VOICE_IDEMPOTENCY_RE = re.compile(r"[0-9a-f]{32}")
_VOICE_DIGITS_RE = re.compile(r"[0-9]{1,12}")
_VOICE_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")

_VOICE_ERRORS: dict[str, tuple[int, bool, str]] = {
    "bad_request": (400, False, "Requisição inválida."),
    "unauthenticated": (401, False, "Sua sessão expirou. Entre de novo."),
    "origin_forbidden": (403, False, "Origem não permitida."),
    "pat_forbidden": (403, False, "Tokens de IA não podem usar a voz."),
    "account_mismatch": (409, False, "A conta mudou. Recarregue o app."),
    "idempotency_conflict": (409, False, "Esta chave de envio já foi usada com outro áudio. Grave de novo."),
    "too_large": (413, False, "O envio passou do tamanho máximo. Grave um trecho mais curto."),
    "too_long": (413, False, "O áudio ficou longo demais. Grave um trecho mais curto."),
    "unsupported_format": (415, False, "Formato de áudio não suportado."),
    "unsupported_media_type": (415, False, "Envie JSON."),
    "invalid_request": (422, False, "Texto inválido: envie de 1 a 2000 caracteres."),
    "no_speech": (422, False, "Não ouvi nada. Fale mais perto do microfone."),
    "rate_limited": (429, True, "Muitas tentativas seguidas. Aguarde um pouco e tente de novo."),
    "budget_exhausted": (429, True, "Limite diário de voz atingido. Tente amanhã ou digite."),
    "not_supported": (501, False, "Voz disponível só no modo multiusuário."),
    "transcription_failed": (502, True, "Não consegui transcrever agora. Tente de novo."),
    "parse_failed": (502, True, "Não consegui entender o texto agora. Tente de novo ou preencha à mão."),
    "disabled": (503, False, "A voz está desativada neste servidor."),
    "timeout": (504, True, "Demorou demais. Tente de novo."),
    "internal": (500, True, "Erro interno. Tente de novo."),
}


class _VoiceError(Exception):
    def __init__(self, code: str, *, retry_after: int | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.retry_after = retry_after


def _voice_error(code: str, *, retry_after: int | None = None) -> JSONResponse:
    if code not in _VOICE_ERRORS:
        code = "internal"
    status, retryable, message = _VOICE_ERRORS[code]
    response = _json(
        {
            "status": "rejected",
            "code": code,
            "error": {"code": code, "message": message, "retryable": retryable},
        },
        status,
    )
    if retry_after is not None:
        response.headers["Retry-After"] = str(max(1, int(retry_after)))
    return response


class TranscriberLike(Protocol):
    async def transcribe(
        self, audio: Audio, *, principal_key: str, deadline_s: float | None = None
    ) -> Transcript: ...


@dataclass
class VoiceServices:
    transcriber: TranscriberLike | None = None
    parser: VoiceParser | None = None
    idempotency: IdempotencyCache = field(
        default_factory=lambda: IdempotencyCache(error_code=_voice_idempotency_code)
    )
    gate: ConcurrencyGate = field(default_factory=lambda: ConcurrencyGate(VOICE_GLOBAL_CONCURRENCY))
    inflight_users: set[str] = field(default_factory=set)

    @property
    def available(self) -> bool:
        return self.transcriber is not None and self.parser is not None


def _voice_idempotency_code(exc: BaseException) -> str | None:
    if isinstance(exc, TranscribeError | _VoiceError | NoSpeechError):
        return exc.code
    return None


def _voice_services(request: Request) -> VoiceServices:
    services = getattr(request.app.state, "voice", None)
    return services if isinstance(services, VoiceServices) else VoiceServices()


def build_voice_services(
    config: PilotConfig,
    *,
    transcriber: TranscriberLike | None = None,
    voice_parser: VoiceParser | None = None,
) -> VoiceServices:
    """Voice collaborators for the app; injected ones win (tests run without network). Voice stays
    off unless the backend is sqlite and VoiceConfig is enabled."""
    voice = config.voice
    if config.backend != "sqlite" or not voice.enabled:
        return VoiceServices()
    budget = MemoryBudget(
        principal_daily=min(voice.user_daily_tokens, voice.daily_token_budget),
        global_daily=voice.daily_token_budget,
        timezone=str(config.timezone),
    )
    if transcriber is None:
        try:
            settings = TranscribeSettings(
                TRANSCRIBE_MODEL=voice.transcribe_model,
                TRANSCRIBE_API_KEY=SecretStr(voice.transcribe_api_key) if voice.transcribe_api_key else None,
                TRANSCRIBE_FALLBACK_MODEL=voice.transcribe_fallback_model or None,
                TRANSCRIBE_FALLBACK_API_KEY=(
                    SecretStr(voice.transcribe_fallback_api_key)
                    if voice.transcribe_fallback_api_key
                    else None
                ),
                TRANSCRIBE_TIMEOUT_S=voice.transcribe_timeout_s,
                TRANSCRIBE_DEADLINE_S=max(45.0, voice.transcribe_timeout_s),
                VOICE_MAX_SECONDS=voice.max_seconds,
                VOICE_DAILY_TOKENS=min(voice.user_daily_tokens, voice.daily_token_budget),
                VOICE_GLOBAL_DAILY_TOKENS=voice.daily_token_budget,
            )
            transcriber = build_transcriber(settings, budget)
        except (ValidationError, ValueError) as exc:
            log.warning("PWA voice disabled: invalid transcription settings (%s)", describe(exc))
            return VoiceServices()
    if voice_parser is None:
        voice_parser = VoiceParser(
            model=voice.parse_model,
            fallback_model=voice.parse_fallback_model,
            api_key=voice.parse_api_key or None,
            fallback_api_key=voice.parse_fallback_api_key or None,
            timeout_s=voice.parse_timeout_s,
            budget=budget,
        )
    return VoiceServices(transcriber=transcriber, parser=voice_parser)


async def _voice_preflight(
    request: Request, services: VoiceServices, *, need: str
) -> tuple[SqliteShapeStore, str]:
    """Shared order: sqlite (501) -> enabled (503) -> PAT (403) -> Origin (403) -> session (401)."""
    if not _is_sqlite(request):
        raise _VoiceError("not_supported")
    if (need == "transcribe" and services.transcriber is None) or (
        need == "parse" and services.parser is None
    ):
        raise _VoiceError("disabled")
    if _has_pat_authorization(request):
        raise _VoiceError("pat_forbidden")
    if request.headers.getlist("origin") != [request.app.state.config.origin]:
        raise _VoiceError("origin_forbidden")
    try:
        store, user = await _authorize_sqlite(request, check_account_if_present=True)
    except RequestError as exc:
        raise _VoiceError("account_mismatch" if exc.status_code == 409 else "unauthenticated") from None
    return store, user.user_id


async def _voice_check_limit(
    store: SqliteShapeStore, user_id: str, scope: str, window: int, limit: int
) -> None:
    allowed = await run_in_threadpool(
        store.check_rate_limit, f"{scope}:{user_id}", window=window, limit=limit, now=int(time.time())
    )
    if not allowed:
        raise _VoiceError("rate_limited", retry_after=window)


def _single_header(request: Request, name: str) -> str | None:
    values = request.headers.getlist(name)
    if not values:
        return None
    if len(values) != 1 or any(ord(ch) < 32 or ord(ch) == 127 for ch in values[0]):
        raise _VoiceError("bad_request")
    return values[0].strip(" \t")


async def _read_audio(
    request: Request, *, max_bytes: int, declared: int | None, timeout_s: float | None = None
) -> bytes:
    chunks: list[bytes] = []
    total = 0
    deadline = VOICE_BODY_READ_TIMEOUT_S if timeout_s is None else timeout_s
    try:
        async with asyncio.timeout(deadline):
            async for chunk in request.stream():
                if not chunk:
                    continue
                total += len(chunk)
                if total > max_bytes:
                    chunks.clear()
                    raise _VoiceError("too_large")
                chunks.append(bytes(chunk))
    except TimeoutError:
        chunks.clear()
        raise _VoiceError("timeout") from None
    except ClientDisconnect:
        chunks.clear()
        raise _VoiceError("bad_request") from None
    if declared is not None and total != declared:
        chunks.clear()
        raise _VoiceError("bad_request")
    data = b"".join(chunks)
    chunks.clear()
    return data


def _log_voice(route: str, code: str, status: int, started: float) -> None:
    latency_ms = max(0, round((time.perf_counter() - started) * 1000))
    log.info("pwa voice %s: status=%d code=%s latency_ms=%d", route, status, code, latency_ms)


async def voice_transcribe(request: Request) -> JSONResponse:
    started = time.perf_counter()
    services = _voice_services(request)
    config: PilotConfig = request.app.state.config
    user_key: str | None = None
    try:
        store, user_id = await _voice_preflight(request, services, need="transcribe")
        transcriber = services.transcriber
        if transcriber is None:
            raise _VoiceError("disabled")

        # Headers before a single body byte.
        content_type = _single_header(request, "content-type")
        base_mime = (content_type or "").split(";", 1)[0].strip().lower()
        if not base_mime or audio_format(base_mime) is None:
            raise _VoiceError("unsupported_format")
        raw_length = _single_header(request, "content-length")
        declared: int | None = None
        if raw_length is not None:
            if _VOICE_DIGITS_RE.fullmatch(raw_length) is None:
                raise _VoiceError("bad_request")
            declared = int(raw_length)
            if declared > config.voice.max_bytes:
                raise _VoiceError("too_large")
        idempotency_key = _single_header(request, "idempotency-key")
        if idempotency_key is not None and _VOICE_IDEMPOTENCY_RE.fullmatch(idempotency_key) is None:
            raise _VoiceError("bad_request")
        duration_ms: int | None = None
        raw_duration = _single_header(request, "x-audio-duration-ms")
        if raw_duration is not None:
            if _VOICE_DIGITS_RE.fullmatch(raw_duration) is None:
                raise _VoiceError("bad_request")
            duration_ms = int(raw_duration)
            if duration_ms > config.voice.max_seconds * 1000:
                raise _VoiceError("too_long")

        await _voice_check_limit(store, user_id, "voice_tx_min", VOICE_MINUTE, VOICE_TX_MIN_LIMIT)

        if user_id in services.inflight_users:
            raise _VoiceError("rate_limited", retry_after=2)
        services.inflight_users.add(user_id)
        user_key = user_id
        principal_key = f"shape:{user_id}"
        async with services.gate.slot():
            audio_bytes = await _read_audio(request, max_bytes=config.voice.max_bytes, declared=declared)
            if len(audio_bytes) < MIN_BODY_BYTES:
                raise _VoiceError("bad_request")
            digest = hashlib.sha256(audio_bytes).hexdigest()

            async def run() -> CachedResponse:
                nonlocal audio_bytes
                # Daily quota applies only to new audio reaching the provider (not replays or rejects).
                await _voice_check_limit(store, user_id, "voice_tx_day", VOICE_DAY, VOICE_TX_DAY_LIMIT)
                audio = Audio(mime_type=base_mime, data=audio_bytes)
                audio_bytes = b""
                transcript = await transcriber.transcribe(audio, principal_key=principal_key)
                implied = implied_audio_tokens(transcript.usage)
                if (
                    implied is not None
                    and implied * 100 > AUDIO_TOKENS_PER_SECOND * config.voice.max_seconds * 115
                ):
                    raise TranscribeError("too_long")
                return CachedResponse(
                    status=200,
                    body={"text": transcript.text, "durationMs": duration_ms, "model": transcript.model},
                )

            try:
                if idempotency_key is None:
                    cached = await run()
                else:
                    cached = await services.idempotency.run(principal_key, idempotency_key, digest, run)
            finally:
                audio_bytes = b""
        _log_voice("transcribe", "ok", 200, started)
        return _json(dict(cached.body))
    except _VoiceError as exc:
        code, retry_after = exc.code, exc.retry_after
    except ConcurrencyLimitError as exc:
        code, retry_after = "rate_limited", exc.retry_after
    except IdempotencyConflictError:
        code, retry_after = "idempotency_conflict", None
    except NoSpeechError:
        code, retry_after = "no_speech", None
    except OwnerAborted:
        code, retry_after = "transcription_failed", None
    except TranscribeError as exc:
        retry_after = None
        if exc.code == "budget_exhausted":
            code = "budget_exhausted"
            retry_after = seconds_until_midnight(datetime.now(config.timezone), config.timezone)
        elif exc.code in ("no_speech", "too_long", "timeout", "disabled", "unsupported_format"):
            code = exc.code
        else:
            code = "transcription_failed"
    except Exception as exc:
        log.warning("pwa voice transcribe failed: cause=%s", describe(exc))
        code, retry_after = "internal", None
    finally:
        if user_key is not None:
            services.inflight_users.discard(user_key)
    response = _voice_error(code, retry_after=retry_after)
    _log_voice("transcribe", code, response.status_code, started)
    return response


def _validate_parse_body(data: dict[str, Any]) -> tuple[str, str, str | None]:
    if not set(data) <= {"text", "view", "date"}:
        raise _VoiceError("invalid_request")
    text = data.get("text")
    view = data.get("view")
    raw_date = data.get("date")
    if not isinstance(text, str) or view not in ("workout", "food"):
        raise _VoiceError("invalid_request")
    text = text.strip()
    if not 1 <= len(text) <= MAX_TEXT_CHARS or any(ord(ch) < 32 and ch not in "\n\t" for ch in text):
        raise _VoiceError("invalid_request")
    day: str | None = None
    if raw_date is not None:
        if not isinstance(raw_date, str) or _VOICE_DATE_RE.fullmatch(raw_date) is None:
            raise _VoiceError("invalid_request")
        try:
            date.fromisoformat(raw_date)
        except ValueError:
            raise _VoiceError("invalid_request") from None
        day = raw_date
    return text, str(view), day


async def voice_parse(request: Request) -> JSONResponse:
    started = time.perf_counter()
    services = _voice_services(request)
    try:
        store, user_id = await _voice_preflight(request, services, need="parse")
        parser = services.parser
        if parser is None:
            raise _VoiceError("disabled")
        await _voice_check_limit(store, user_id, "voice_parse_min", VOICE_MINUTE, VOICE_PARSE_MIN_LIMIT)
        try:
            async with asyncio.timeout(VOICE_BODY_READ_TIMEOUT_S):
                data = await _body(request, max_bytes=VOICE_PARSE_MAX_BYTES)
        except TimeoutError:
            raise _VoiceError("timeout") from None
        except RequestError as exc:
            code = {413: "too_large", 415: "unsupported_media_type"}.get(exc.status_code, "bad_request")
            raise _VoiceError(code) from None
        text, view, day = _validate_parse_body(data)
        await _voice_check_limit(store, user_id, "voice_parse_day", VOICE_DAY, VOICE_PARSE_DAY_LIMIT)

        context: WorkoutContext | FoodContext
        if view == "workout":
            context = await run_in_threadpool(load_workout_context, store, user_id, text)
        else:
            context = await run_in_threadpool(load_food_context, store, user_id, text)
        messages = build_messages("workout" if view == "workout" else "food", text, context)
        raw = await parser.complete(messages, principal_key=f"shape:{user_id}")
        if isinstance(context, WorkoutContext):
            result = sanitize_workout(raw, context)
        else:
            result = sanitize_food(raw, context)
        if day is not None:
            result["date"] = day
        _log_voice("parse", "ok", 200, started)
        return _json(result)
    except _VoiceError as exc:
        code, retry_after = exc.code, exc.retry_after
    except VoiceParseError as exc:
        code, retry_after = exc.code, None
        if exc.code == "budget_exhausted":
            tz: ZoneInfo = request.app.state.config.timezone
            retry_after = seconds_until_midnight(datetime.now(tz), tz)
    except Exception as exc:
        log.warning("pwa voice parse failed: cause=%s", describe(exc))
        code, retry_after = "internal", None
    response = _voice_error(code, retry_after=retry_after)
    _log_voice("parse", code, response.status_code, started)
    return response


# ---------------------------------------------------------------------------------------------
# Meal photo: /api/meals/photo-draft (sqlite backend, web session only). The logic lives in
# agent.photo_meal; the photo is never written anywhere and never logged.
# ---------------------------------------------------------------------------------------------


def _photo_services(request: Request) -> PhotoServices:
    services = getattr(request.app.state, "photo", None)
    return services if isinstance(services, PhotoServices) else PhotoServices()


def _photo_error(code: str, *, retry_after: int | None = None) -> JSONResponse:
    if code not in PHOTO_ERRORS:
        code = "internal"
    status, retryable, message = PHOTO_ERRORS[code]
    response = _json(
        {
            "status": "rejected",
            "code": code,
            "error": {"code": code, "message": message, "retryable": retryable},
        },
        status,
    )
    if retry_after is not None:
        response.headers["Retry-After"] = str(max(1, int(retry_after)))
    return response


async def meal_photo_draft(request: Request) -> JSONResponse:
    started = time.perf_counter()
    services = _photo_services(request)
    size = 0
    user_key: str | None = None
    try:
        if not _is_sqlite(request):
            raise PhotoError("not_supported")
        analyzer = services.analyzer
        if analyzer is None:
            raise PhotoError("disabled")
        if _has_pat_authorization(request):
            raise PhotoError("pat_forbidden")
        if request.headers.getlist("origin") != [request.app.state.config.origin]:
            raise PhotoError("origin_forbidden")
        try:
            store, user = await _authorize_sqlite(request, check_account_if_present=True)
        except RequestError as exc:
            raise PhotoError("account_mismatch" if exc.status_code == 409 else "unauthenticated") from None

        # Headers before a single body byte.
        mime = (_single_header(request, "content-type") or "").split(";", 1)[0].strip().lower()
        if mime not in PHOTO_MIMES:
            raise PhotoError("unsupported_format")
        raw_length = _single_header(request, "content-length")
        declared: int | None = None
        if raw_length is not None:
            if _VOICE_DIGITS_RE.fullmatch(raw_length) is None:
                raise PhotoError("bad_request")
            declared = int(raw_length)
            if declared > PHOTO_MAX_BYTES:
                raise PhotoError("too_large")
        hint = clean_hint(request.query_params.getlist("hint"))

        await _voice_check_limit(store, user.user_id, "photo_min", VOICE_MINUTE, PHOTO_MIN_LIMIT)
        if user.user_id in services.inflight_users:
            raise PhotoError("rate_limited", retry_after=2)
        services.inflight_users.add(user.user_id)
        user_key = user.user_id
        # The same global gate as voice: at most 4 media requests in flight in this process.
        async with _voice_services(request).gate.slot():
            image = await _read_audio(
                request, max_bytes=PHOTO_MAX_BYTES, declared=declared, timeout_s=PHOTO_BODY_READ_TIMEOUT_S
            )
            size = len(image)
            if size < PHOTO_MIN_BYTES or sniff_image(image) != mime:
                raise PhotoError("unsupported_format")
            await _voice_check_limit(store, user.user_id, "photo_day", VOICE_DAY, PHOTO_DAY_LIMIT)
            candidates = await run_in_threadpool(photo_candidates, store, user.user_id, hint)
            messages = build_photo_messages(image, mime, hint, candidates)
            image = b""
            draft = await analyzer.analyze(messages)
            result = await run_in_threadpool(build_draft, store, user.user_id, draft)
        _log_photo("ok", 200, started, size, len(result["items"]))
        return _json(result)
    except PhotoError as exc:
        code, retry_after = exc.code, exc.retry_after
    except _VoiceError as exc:
        # Shared body reader and rate limiter: their timeout is the upload, not the model.
        code, retry_after = ("upload_timeout" if exc.code == "timeout" else exc.code), exc.retry_after
    except ConcurrencyLimitError as exc:
        code, retry_after = "rate_limited", exc.retry_after
    except Exception as exc:
        log.warning("meal photo failed: cause=%s", describe(exc))
        code, retry_after = "internal", None
    finally:
        if user_key is not None:
            services.inflight_users.discard(user_key)
    response = _photo_error(code, retry_after=retry_after)
    _log_photo(code, response.status_code, started, size, 0)
    return response


def _log_photo(code: str, status: int, started: float, size: int, items: int) -> None:
    latency_ms = max(0, round((time.perf_counter() - started) * 1000))
    log.info(
        "meal photo: status=%d code=%s bytes=%d items=%d latency_ms=%d",
        status,
        code,
        size,
        items,
        latency_ms,
    )


# Hevy / Strong import: /api/import/* (sqlite backend, web session only). The CSV stays in memory:
# it is never written to disk or the database, and logs carry counts only.

IMPORT_PREVIEW_DAY_LIMIT = 5
IMPORT_PREVIEW_WINDOW = 24 * 60 * 60
IMPORT_BODY_READ_TIMEOUT_S = 15.0
IMPORT_COMMIT_MAX_BYTES = 32 * 1024
_IMPORT_ID_RE = re.compile(r"[0-9a-f]{32}")
_IMPORT_READ_ERRORS = {"too_large": 413, "timeout": 408, "bad_request": 400}


async def _import_preflight(request: Request, *, mutation: bool) -> tuple[SqliteShapeStore, str]:
    """PAT (403) -> Origin (403) -> session (401) -> account (409). Callers answer 501 first."""
    if _has_pat_authorization(request):
        raise RequestError(403, "pat_forbidden")
    if mutation:
        _mutation(request, request.app.state.config)
    store, user = await _authorize_sqlite(request, check_account=True)
    return store, user.user_id


async def import_preview(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _import_preflight(request, mutation=True)
    query = request.query_params
    fmt = query.get("format", "auto")
    unit = query.get("unit", "kg")
    if (
        set(query) - {"format", "unit"}
        or len(query.getlist("format")) > 1
        or len(query.getlist("unit")) > 1
        or fmt not in ("auto", "hevy", "strong")
        or unit not in ("kg", "lb")
    ):
        return _reject(422, "invalid_query")
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "text/csv":
        return _reject(415, "content_type")
    declared: int | None = None
    raw_length = request.headers.get("content-length")
    if raw_length is not None:
        if _VOICE_DIGITS_RE.fullmatch(raw_length) is None:
            return _reject(400, "bad_request")
        declared = int(raw_length)
        if declared > CSV_MAX_BYTES:
            return _reject(413, "too_large")
    try:
        data = await _read_audio(  # the shared bounded body reader
            request, max_bytes=CSV_MAX_BYTES, declared=declared, timeout_s=IMPORT_BODY_READ_TIMEOUT_S
        )
    except _VoiceError as exc:
        return _reject(_IMPORT_READ_ERRORS.get(exc.code, 400), exc.code)
    allowed = await run_in_threadpool(
        store.check_rate_limit,
        f"import_preview:{user_id}",
        window=IMPORT_PREVIEW_WINDOW,
        limit=IMPORT_PREVIEW_DAY_LIMIT,
        now=int(time.time()),
    )
    if not allowed:
        response = _reject(429, "rate_limited")
        response.headers["Retry-After"] = str(IMPORT_PREVIEW_WINDOW)
        return response
    try:
        parsed = await run_in_threadpool(
            parse_workout_csv,
            data,
            user_id,
            fmt,
            unit,
        )
    except WorkoutCsvError as exc:
        log.info("import preview rejected: status=%d code=%s bytes=%d", exc.status, exc.code, len(data))
        if exc.code == "too_many_exercises":  # this message is written for the person
            return _json({"status": "rejected", "code": exc.code, "message": str(exc)}, exc.status)
        return _reject(exc.status, exc.code)
    result = await run_in_threadpool(store.create_import_job, user_id, parsed)
    log.info(
        "import preview: format=%s bytes=%d workouts=%d sets=%d names=%d",
        result["format"],
        len(data),
        result["workouts"],
        result["sets"],
        len(result["exercises"]),
    )
    return _json(result)


def _parse_import_mapping(raw: Any) -> dict[str, dict[str, Any]] | None:
    """Shape of the commit's `mapping`; None when any entry is malformed."""
    if not isinstance(raw, dict):
        return None
    out: dict[str, dict[str, Any]] = {}
    for name, target in raw.items():
        if not isinstance(target, dict) or len(target) != 1:
            return None
        if target.get("skip") is True:
            out[name] = {"skip": True}
        elif type(target.get("exerciseId")) is int and 0 < target["exerciseId"] < 2**63:
            out[name] = {"exerciseId": target["exerciseId"]}
        elif isinstance(new := target.get("create"), dict):
            parsed, errors = _validate_exercise_create(
                {
                    "name": new.get("name"),
                    "muscleGroup": new.get("group"),
                    "equipment": new.get("equipment") or None,
                }
            )
            if parsed is None or errors or set(new) - {"name", "group", "equipment"}:
                return None
            exercise_name, group, equipment, _ = parsed
            out[name] = {"create": {"name": exercise_name, "group": group, "equipment": equipment or ""}}
        else:
            return None
    return out


async def import_commit(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _import_preflight(request, mutation=True)
    data = await _body(request, max_bytes=IMPORT_COMMIT_MAX_BYTES)
    mapping = _parse_import_mapping(data.get("mapping", {}))
    remember = data.get("remember", True)
    skip_duplicates = data.get("skipDuplicates", True)
    if (
        set(data) - {"mapping", "remember", "skipDuplicates"}
        or mapping is None
        or not isinstance(remember, bool)
        or not isinstance(skip_duplicates, bool)
    ):
        return _reject(422, "invalid_mapping")
    import_id = request.path_params["import_id"]
    if _IMPORT_ID_RE.fullmatch(import_id) is None:
        return _reject(404, "import_not_found")
    try:
        result = await run_in_threadpool(
            store.commit_import_job,
            user_id,
            import_id,
            mapping,
            remember=remember,
            skip_duplicates=skip_duplicates,
        )
    except ImportMappingError as exc:
        return _json({"status": "rejected", "code": exc.code, "exercises": exc.names}, 422)
    if result is None:
        return _reject(404, "import_not_found")
    log.info(
        "import commit: imported=%d duplicates=%d created=%d",
        result["imported"],
        result["skippedDuplicates"],
        result["createdExercises"],
    )
    return _json(result)


async def import_list(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _import_preflight(request, mutation=False)
    imports = await run_in_threadpool(store.list_import_jobs, user_id)
    return _json({"imports": imports})


async def import_delete(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _import_preflight(request, mutation=True)
    import_id = request.path_params["import_id"]
    removed = (
        await run_in_threadpool(store.undo_import, user_id, import_id)
        if _IMPORT_ID_RE.fullmatch(import_id)
        else None
    )
    if removed is None:
        return _reject(404, "import_not_found")
    log.info("import undo: workouts=%d", removed)
    return _json({"importId": import_id, "removed": removed})


# Progress photos: /api/progress/photos* (sqlite backend, web session only; no MCP tool). Logs carry
# the operation, status, closed code, size and duration: never bytes, dates, angles or photo ids.

PROGRESS_PHOTO_BODY_READ_TIMEOUT_S = 15.0
_PROGRESS_PHOTO_DATE_YEARS = 5

PhotoHandler = Callable[
    [Request, SqliteShapeStore, SessionUser, PhotoStorage], Awaitable[tuple[Response, int]]
]
PhotoEndpoint = Callable[[Request], Awaitable[Response]]


def _photo_storage(request: Request) -> PhotoStorage | None:
    return getattr(request.app.state, "progress_photos", None)


def _progress_photo_route(
    operation: str, *, mutation: bool = False
) -> Callable[[PhotoHandler], PhotoEndpoint]:
    """Backend (501) -> configured (503) -> PAT (403) -> Origin (403) -> session (401) ->
    account (409), then the handler, and one log line whatever happened."""

    def decorate(handler: PhotoHandler) -> PhotoEndpoint:
        async def endpoint(request: Request) -> Response:
            started = time.perf_counter()
            size = 0
            code = "ok"
            try:
                if not _is_sqlite(request):
                    code = "sqlite_only"
                    response: Response = _unsupported_sqlite_only()
                else:
                    storage = _photo_storage(request)
                    if storage is None:
                        raise RequestError(503, "disabled")
                    if _has_pat_authorization(request):
                        raise RequestError(403, "pat_forbidden")
                    if mutation:
                        _mutation(request, request.app.state.config)
                    store, user = await _authorize_sqlite(request, check_account=True)
                    response, size = await handler(request, store, user, storage)
            except (RequestError, ProgressPhotoError) as exc:
                code = exc.code
                response = _reject(exc.status_code, code)
                if code == "rate_limited":
                    response.headers["Retry-After"] = str(progress_photos.UPLOAD_WINDOW)
            except OSError as exc:  # describe() never reads the message, which carries the path
                log.warning("progress photo storage failed: cause=%s", describe(exc))
                code = "storage_unavailable"
                response = _reject(503, code)
            log.info(
                "progress photo %s: status=%d code=%s bytes=%d latency_ms=%d",
                operation,
                response.status_code,
                code,
                size,
                max(0, round((time.perf_counter() - started) * 1000)),
            )
            return response

        return endpoint

    return decorate


def _photo_upload_query(request: Request, user: SessionUser) -> tuple[str, str, str]:
    query = request.query_params
    if sorted(key for key, _ in query.multi_items()) != ["angle", "date", "id"]:
        raise ProgressPhotoError(422, "invalid_query")
    photo_id, angle, raw_date = query["id"], query["angle"], query["date"]
    if progress_photos.ID_RE.fullmatch(photo_id) is None or angle not in progress_photos.ANGLES:
        raise ProgressPhotoError(422, "invalid_query")
    today = datetime.now(_user_timezone(user, request.app.state.config.timezone)).date()
    try:
        taken = date.fromisoformat(raw_date)
    except ValueError:
        raise ProgressPhotoError(422, "invalid_date") from None
    year = today.year - _PROGRESS_PHOTO_DATE_YEARS
    oldest = today.replace(year=year, day=28 if (today.month, today.day) == (2, 29) else today.day)
    if taken.isoformat() != raw_date or not oldest <= taken <= today:
        raise ProgressPhotoError(422, "invalid_date")
    return photo_id, angle, raw_date


def _photo_path_id(request: Request) -> str:
    photo_id = request.path_params["photo_id"]
    if progress_photos.ID_RE.fullmatch(photo_id) is None:
        raise ProgressPhotoError(404, "not_found")
    return photo_id


@_progress_photo_route("upload", mutation=True)
async def progress_photo_upload(
    request: Request, store: SqliteShapeStore, user: SessionUser, storage: PhotoStorage
) -> tuple[Response, int]:
    # Query and headers before a single body byte.
    photo_id, angle, taken_date = _photo_upload_query(request, user)
    mime = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if mime not in progress_photos.EXTENSIONS:
        raise ProgressPhotoError(415, "unsupported_format")
    declared: int | None = None
    raw_length = request.headers.get("content-length")
    if raw_length is not None:
        if _VOICE_DIGITS_RE.fullmatch(raw_length) is None:
            raise ProgressPhotoError(400, "bad_request")
        declared = int(raw_length)
        if declared > progress_photos.MAX_BYTES:
            raise ProgressPhotoError(413, "too_large")
    try:
        data = await _read_audio(  # the shared bounded body reader
            request,
            max_bytes=progress_photos.MAX_BYTES,
            declared=declared,
            timeout_s=PROGRESS_PHOTO_BODY_READ_TIMEOUT_S,
        )
    except _VoiceError as exc:
        raise ProgressPhotoError(_IMPORT_READ_ERRORS.get(exc.code, 400), exc.code) from None
    photo = await run_in_threadpool(
        progress_photos.save_photo,
        store,
        storage,
        user.user_id,
        photo_id=photo_id,
        angle=angle,
        taken_date=taken_date,
        mime=mime,
        data=data,
    )
    return _json({"status": "saved", "photo": photo}), len(data)


@_progress_photo_route("list")
async def progress_photo_list(
    _request: Request, store: SqliteShapeStore, user: SessionUser, _storage: PhotoStorage
) -> tuple[Response, int]:
    return _json(await run_in_threadpool(progress_photos.list_photos, store, user.user_id)), 0


@_progress_photo_route("get")
async def progress_photo_get(
    request: Request, store: SqliteShapeStore, user: SessionUser, storage: PhotoStorage
) -> tuple[Response, int]:
    data, mime = await run_in_threadpool(
        progress_photos.read_photo, store, storage, user.user_id, _photo_path_id(request)
    )
    headers = {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
    }
    return Response(data, media_type=mime, headers=headers), len(data)


@_progress_photo_route("delete", mutation=True)
async def progress_photo_delete(
    request: Request, store: SqliteShapeStore, user: SessionUser, storage: PhotoStorage
) -> tuple[Response, int]:
    photo_id = _photo_path_id(request)
    await run_in_threadpool(progress_photos.delete_photo, store, storage, user.user_id, photo_id)
    return _json({"deleted": True, "id": photo_id}), 0


@_progress_photo_route("delete_all", mutation=True)
async def progress_photo_delete_all(
    request: Request, store: SqliteShapeStore, user: SessionUser, storage: PhotoStorage
) -> tuple[Response, int]:
    if await _body(request) != {"confirm": "APAGAR"}:
        raise ProgressPhotoError(422, "confirm_required")
    purge = await run_in_threadpool(progress_photos.delete_all_photos, store, storage, user.user_id)
    if purge.failed:
        raise ProgressPhotoError(503, "storage_unavailable")
    return _json({"deleted": purge.photos}), 0


# Plan links: /api/plan-shares/* and /api/plan/activate (sqlite backend, web session only).
# The code travels in POST bodies only, so it never lands in a URL or a log.

PLAN_SHARE_WINDOW = 60
PLAN_SHARE_LIMIT = 10  # preview + import attempts per minute, per person
PLAN_SHARE_MAX_BYTES = 4096
_SHARE_ID_RE = re.compile(r"[0-9a-f]{32}")
_DIGEST_RE = re.compile(r"[0-9a-f]{64}")


def _validated_share_payload(snapshot: Any) -> dict[str, Any] | None:
    payload, _, _ = _validate_plan_put(share_plan_payload(snapshot))
    return payload


def _body_keys(data: dict, allowed: set[str]) -> JSONResponse | None:
    if set(data) - allowed:
        return _reject(422, "invalid_request")
    return None


async def _plan_share_preflight(request: Request, *, mutation: bool) -> tuple[SqliteShapeStore, str]:
    """PAT (403) -> Origin (403) -> session (401) -> account (409). Callers answer 501 first."""
    if _has_pat_authorization(request):
        raise RequestError(403, "pat_forbidden")
    if mutation:
        _mutation(request, request.app.state.config)
    store, user = await _authorize_sqlite(request, check_account=True)
    return store, user.user_id


async def _share_draft_or_error(
    store: SqliteShapeStore, user_id: str
) -> tuple[tuple[dict, list, list] | None, JSONResponse | None]:
    snapshot, warnings, privacy = await run_in_threadpool(store.plan_share_draft, user_id)
    if not any(session["exercises"] for session in snapshot["sessions"]):
        return None, _reject(422, "empty_plan")
    payload, _, errors = _validate_plan_put(share_plan_payload(snapshot))
    if payload is None:
        return None, _json({"status": "rejected", "code": "plan_not_shareable", "errors": errors[:10]}, 422)
    return (snapshot, warnings, privacy), None


async def plan_share_draft(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _plan_share_preflight(request, mutation=True)
    data = await _body(request, max_bytes=PLAN_SHARE_MAX_BYTES)
    if (bad := _body_keys(data, set())) is not None:
        return bad
    result, error = await _share_draft_or_error(store, user_id)
    if error is not None or result is None:
        assert error is not None
        return error
    snapshot, warnings, privacy = result
    return _json(
        {
            "snapshot": snapshot,
            "warnings": warnings,
            "privacyWarnings": privacy,
            "digest": _canonical_digest(snapshot),
        }
    )


async def create_plan_share(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _plan_share_preflight(request, mutation=True)
    data = await _body(request, max_bytes=PLAN_SHARE_MAX_BYTES)
    if (bad := _body_keys(data, {"digest"})) is not None:
        return bad
    digest = data.get("digest")
    if digest is not None and (not isinstance(digest, str) or not _DIGEST_RE.fullmatch(digest)):
        return _reject(422, "invalid_request")
    result, error = await _share_draft_or_error(store, user_id)
    if error is not None or result is None:
        assert error is not None
        return error
    snapshot, warnings, privacy = result
    if digest is not None and digest != _canonical_digest(snapshot):
        return _reject(409, "plan_changed")  # what was previewed is no longer what would be sent
    created = await run_in_threadpool(store.create_plan_share, user_id, snapshot, now=int(time.time()))
    if created is None:
        return _reject(409, "share_limit")
    log.info("plan share created")
    return _json({**created, "warnings": warnings, "privacyWarnings": privacy}, 201)


async def list_plan_shares(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _plan_share_preflight(request, mutation=False)
    shares = await run_in_threadpool(store.list_plan_shares, user_id, now=int(time.time()))
    return _json({"shares": shares})


async def revoke_plan_share(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _plan_share_preflight(request, mutation=True)
    share_id = request.path_params["share_id"]
    revoked = (
        await run_in_threadpool(store.revoke_plan_share, user_id, share_id, now=int(time.time()))
        if _SHARE_ID_RE.fullmatch(share_id)
        else False
    )
    if not revoked:
        return _reject(404, "share_not_found")
    return _json({"ok": True, "id": share_id})


async def _plan_share_rate_limited(store: SqliteShapeStore, user_id: str) -> JSONResponse | None:
    allowed = await run_in_threadpool(
        store.check_rate_limit,
        f"plan_share:{user_id}",
        window=PLAN_SHARE_WINDOW,
        limit=PLAN_SHARE_LIMIT,
        now=int(time.time()),
    )
    if allowed:
        return None
    response = _reject(429, "rate_limited")
    response.headers["Retry-After"] = str(PLAN_SHARE_WINDOW)
    return response


def _share_not_found() -> JSONResponse:
    # One answer for invalid, expired, revoked and a deactivated author: nothing to tell them apart.
    return _reject(404, "share_not_found")


async def preview_plan_share(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _plan_share_preflight(request, mutation=True)
    data = await _body(request, max_bytes=PLAN_SHARE_MAX_BYTES)
    if _body_keys(data, {"code"}) is not None or not isinstance(data.get("code"), str):
        return _reject(422, "invalid_request")
    if (limited := await _plan_share_rate_limited(store, user_id)) is not None:
        return limited
    found = await run_in_threadpool(store.get_plan_share, data["code"], now=int(time.time()))
    if found is None:
        return _share_not_found()
    snapshot = found["snapshot"]
    return _json(
        {"snapshot": snapshot, "warnings": range_warnings(snapshot), "expiresAt": found["expiresAt"]}
    )


async def import_plan_share(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _plan_share_preflight(request, mutation=True)
    data = await _body(request, max_bytes=PLAN_SHARE_MAX_BYTES)
    request_id = data.get("id")
    if (
        _body_keys(data, {"code", "id"}) is not None
        or not isinstance(data.get("code"), str)
        or not isinstance(request_id, str)
        or not SUBMISSION_ID.fullmatch(request_id)
    ):
        return _reject(422, "invalid_request")
    if (limited := await _plan_share_rate_limited(store, user_id)) is not None:
        return limited
    status, body = await run_in_threadpool(
        store.import_plan_share,
        user_id,
        data["code"],
        request_id,
        _validated_share_payload,
        now=int(time.time()),
    )
    if status == "conflict":
        return _reject(409, "submission_conflict")
    if status == "invalid":
        return _reject(422, "invalid_share")
    if body is None:
        return _share_not_found()
    log.info("plan share imported: replayed=%s", status == "replayed")
    return _json(body)


async def activate_plan(request: Request) -> JSONResponse:
    if not _is_sqlite(request):
        return _unsupported_sqlite_only()
    store, user_id = await _plan_share_preflight(request, mutation=True)
    data = await _body(request, max_bytes=PLAN_SHARE_MAX_BYTES)
    plan_id = data.get("planId")
    if (
        _body_keys(data, {"planId"}) is not None
        or not isinstance(plan_id, str)
        or not 1 <= len(plan_id) <= 64
    ):
        return _reject(422, "invalid_request")
    plan = await run_in_threadpool(store.activate_training_plan, user_id, plan_id)
    if plan is None:  # someone else's plan looks exactly like one that does not exist
        return _reject(404, "plan_not_found")
    return _json({"plan": plan})


async def request_error(_request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, RequestError):
        raise exc
    return _reject(exc.status_code, exc.code)


async def server_error(request: Request, call_next: RequestResponseEndpoint) -> Response:
    try:
        response = await call_next(request)
    except Exception as exc:
        if isinstance(exc, UnicodeEncodeError) and is_lone_surrogate_error(exc):
            # Untrusted text that is not valid Unicode (response encoding, SQLite binds): a client
            # error, never an outage. Neither the offending text nor str(exc) is logged or echoed.
            log.warning("Shape pilot request refused: text is not valid Unicode (%s)", request.url.path)
            response = _reject(422, "invalid_text")
        elif isinstance(exc, UnicodeEncodeError):
            # Any other codec failure is a server bug: keep it an outage, log only the codec.
            log.warning(
                "Shape pilot request failed: UnicodeEncodeError (%s, %s)", exc.encoding, request.url.path
            )
            response = _json({"status": "uncertain", "code": "service_unavailable"}, 503)
        else:
            log.warning("Shape pilot request failed: %s", describe(exc))
            response = _json({"status": "uncertain", "code": "service_unavailable"}, 503)
    if request.url.path.startswith("/api/") or request.url.path == "/mcp":
        for name, value in _SECURITY_HEADERS.items():
            response.headers.setdefault(name, value)
    no_store = (
        "/api/voice/",
        "/api/meals/photo-draft",
        "/api/import/",
        "/api/progress/photos",
        "/api/plan-shares",
        "/api/plan/activate",
    )
    if request.url.path.startswith(no_store):
        response.headers.setdefault("Cache-Control", "no-store")
    return response


@asynccontextmanager
async def lifespan(app: Starlette) -> AsyncGenerator[None, None]:
    # The pilot uses exercise names in query strings, including unauthorized requests.
    logging.getLogger("uvicorn.access").disabled = True
    install()
    logging.getLogger("httpx").setLevel(logging.WARNING)
    config = PilotConfig.from_env()
    app.state.config = config
    overrides = getattr(app.state, "voice_overrides", None) or {}
    app.state.voice = build_voice_services(
        config,
        transcriber=overrides.get("transcriber"),
        voice_parser=overrides.get("voice_parser"),
    )
    app.state.photo = build_photo_services(
        config.photo, backend=config.backend, completion=overrides.get("photo_completion")
    )
    app.state.progress_photos = None
    app.state.rest_push = None
    app.state.professionals = product_pilot.professionals(os.getenv("SHAPE_COACH_PROFESSIONALS", ""))
    app.state.offer_price = product_pilot.price_cents(os.getenv("SHAPE_PILOT_PRICE_CENTS", ""))
    if config.backend == "sqlite":
        app.state.store = await run_in_threadpool(SqliteShapeStore, config.db, config.session_pepper)
        app.state.progress_photos = await run_in_threadpool(progress_photos.start, app.state.store)
        app.state.journal = None
        app.state.sheet = None
        app.state.rest_push = RestPush.from_env()
        try:
            yield
        finally:
            if app.state.rest_push:
                await app.state.rest_push.close()
        return
    journal = await run_in_threadpool(Journal, config.db, config.sheet_url)
    async with httpx.AsyncClient() as http:
        app.state.journal = journal
        app.state.store = None
        app.state.sheet = SheetClient(
            config.sheet_url, config.sheet_key, http, prevent_write_redirect_replay=True
        )
        yield


def _routes() -> list[Route]:
    return [
        Route("/api/healthz", healthz, methods=["GET"]),
        Route("/api/capabilities", capabilities, methods=["GET"]),
        Route("/api/rest/reminder", rest_reminder, methods=["POST", "DELETE"]),
        Route("/api/session", sign_in, methods=["POST"]),
        Route("/api/session", sign_out, methods=["DELETE"]),
        Route("/api/signup", sign_up, methods=["POST"]),
        Route("/api/account/password", change_password, methods=["POST"]),
        Route("/api/catalog", catalog, methods=["GET"]),
        Route("/api/plan", get_plan, methods=["GET"]),
        Route("/api/plan", put_plan, methods=["PUT"]),
        Route("/api/plan/templates", get_plan_templates, methods=["GET"]),
        Route("/api/plan/activate", activate_plan, methods=["POST"]),
        Route("/api/plan-shares", list_plan_shares, methods=["GET"]),
        Route("/api/plan-shares", create_plan_share, methods=["POST"]),
        Route("/api/plan-shares/draft", plan_share_draft, methods=["POST"]),
        Route("/api/plan-shares/preview", preview_plan_share, methods=["POST"]),
        Route("/api/plan-shares/import", import_plan_share, methods=["POST"]),
        Route("/api/plan-shares/{share_id}", revoke_plan_share, methods=["DELETE"]),
        Route("/api/leagues", list_leagues, methods=["GET"]),
        Route("/api/leagues", create_league, methods=["POST"]),
        Route("/api/leagues/join", join_league, methods=["POST"]),
        Route("/api/leagues/{league_id}", get_league_detail, methods=["GET"]),
        Route("/api/leagues/{league_id}", delete_league, methods=["DELETE"]),
        Route("/api/leagues/{league_id}/leave", leave_league, methods=["POST"]),
        Route("/api/leagues/{league_id}/challenges", list_league_challenges, methods=["GET"]),
        Route("/api/leagues/{league_id}/challenges", create_league_challenge, methods=["POST"]),
        Route(
            "/api/leagues/{league_id}/challenges/{challenge_id}/participation",
            join_league_challenge,
            methods=["PUT"],
        ),
        Route(
            "/api/leagues/{league_id}/challenges/{challenge_id}/participation",
            leave_league_challenge,
            methods=["DELETE"],
        ),
        Route(
            "/api/leagues/{league_id}/challenges/{challenge_id}",
            cancel_league_challenge,
            methods=["DELETE"],
        ),
        Route("/api/leagues/{league_id}/rotate-code", rotate_league_code, methods=["POST"]),
        Route("/api/leagues/{league_id}/feed", get_league_feed, methods=["GET"]),
        Route("/api/leagues/{league_id}/feed/sharing", put_league_feed_sharing, methods=["PUT"]),
        Route("/api/leagues/{league_id}/feed/reactions", put_league_reaction, methods=["PUT"]),
        Route("/api/leagues/{league_id}/feed/reactions", delete_league_reaction, methods=["DELETE"]),
        Route("/api/leagues/{league_id}/members/{slug}", remove_league_member, methods=["DELETE"]),
        Route("/api/exercises", create_exercise, methods=["POST"]),
        Route("/api/exercises/catalog", exercise_catalog, methods=["GET"]),
        Route("/api/progress", get_progress, methods=["GET"]),
        Route("/api/shaping/week", get_shaping_week, methods=["GET"]),
        Route("/api/coaching/{action}", coaching_action, methods=["POST"]),
        Route("/api/pilot/interest", pilot_interest, methods=["GET", "PUT", "DELETE"]),
        Route("/api/progress/photos", progress_photo_list, methods=["GET"]),
        Route("/api/progress/photos", progress_photo_upload, methods=["POST"]),
        Route("/api/progress/photos", progress_photo_delete_all, methods=["DELETE"]),
        Route("/api/progress/photos/{photo_id}", progress_photo_get, methods=["GET"]),
        Route("/api/progress/photos/{photo_id}", progress_photo_delete, methods=["DELETE"]),
        Route("/api/checkins", post_checkin, methods=["POST"]),
        Route("/api/foods/custom", get_custom_foods, methods=["GET"]),
        Route("/api/foods/custom", post_custom_food, methods=["POST"]),
        Route("/api/foods/custom/{food_id}", delete_custom_food, methods=["DELETE"]),
        Route("/api/foods/favorites", post_food_favorite, methods=["POST"]),
        Route("/api/foods/favorites/{favorite_id}", delete_food_favorite, methods=["DELETE"]),
        Route("/api/profile", get_profile, methods=["GET"]),
        Route("/api/profile", put_profile, methods=["PUT"]),
        Route("/api/profile/onboarding-dismiss", dismiss_onboarding, methods=["POST"]),
        Route("/api/exercises/history", exercise_history, methods=["GET"]),
        Route("/api/workouts", workouts, methods=["POST"]),
        Route("/api/meals", submit_nutrition, methods=["POST"]),
        Route("/api/meals/photo-draft", meal_photo_draft, methods=["POST"]),
        Route("/api/water", submit_nutrition, methods=["POST"]),
        Route("/api/workouts/{submission}", workout_status, methods=["GET"]),
        Route("/api/workouts/{submission}/undo", undo_workout, methods=["POST"]),
        Route("/api/import/workouts", import_list, methods=["GET"]),
        Route("/api/import/workouts/preview", import_preview, methods=["POST"]),
        Route("/api/import/workouts/{import_id}/commit", import_commit, methods=["POST"]),
        Route("/api/import/{import_id}", import_delete, methods=["DELETE"]),
        Route("/api/tokens", list_api_tokens, methods=["GET"]),
        Route("/api/tokens", create_api_token, methods=["POST"]),
        Route("/api/tokens/{token_id}", delete_api_token, methods=["DELETE"]),
        Route("/api/voice/transcribe", voice_transcribe, methods=["POST"]),
        Route("/api/voice/parse", voice_parse, methods=["POST"]),
        Route("/mcp", handle_mcp_get, methods=["GET"]),
        Route("/mcp", handle_mcp_post, methods=["POST"]),
    ]


def create_pilot_app(
    *,
    transcriber: TranscriberLike | None = None,
    voice_parser: VoiceParser | None = None,
    photo_completion: Completion | None = None,
) -> Starlette:
    """The pilot app; `transcriber`/`voice_parser`/`photo_completion` replace the network-backed
    collaborators (tests). They are used only when the backend is sqlite and the feature is
    enabled by configuration."""
    pilot = Starlette(
        routes=_routes(),
        exception_handlers={RequestError: request_error},
        middleware=[Middleware(BaseHTTPMiddleware, dispatch=server_error)],
        lifespan=lifespan,
    )
    pilot.state.voice_overrides = {
        "transcriber": transcriber,
        "voice_parser": voice_parser,
        "photo_completion": photo_completion,
    }
    return pilot


app = create_pilot_app()
