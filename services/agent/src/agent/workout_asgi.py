"""Standalone single-account Shape workout pilot. See the agent README for configuration."""

from __future__ import annotations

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
from collections.abc import AsyncGenerator, Generator
from contextlib import asynccontextmanager, contextmanager, suppress
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from pydantic import ValidationError
from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.middleware import Middleware
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import ClientDisconnect, Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from agent.logs import describe, install, register_secrets
from agent.miniapp import MAX_PAYLOAD_BYTES, FoodPayload, WaterPayload, WorkoutPayload, catalog_v1
from agent.sheet_client import SheetClient, write_outcome

log = logging.getLogger(__name__)
COOKIE_NAME = "__Secure-shape_pilot_session"
SESSION_SECONDS = 8 * 60 * 60
LOGIN_WINDOW = 60
LOGIN_LIMIT = 8
SUBMISSION_ID = re.compile(r"[0-9a-f]{32}")
WORKOUT_CATALOG_KEYS = frozenset({"v", "today", "tz", "next", "sessions", "plan", "ex", "wk", "ws"})
_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "frame-ancestors 'none'",
}


@dataclass(frozen=True)
class PilotConfig:
    origin: str
    access_digest: bytes = field(repr=False)
    db: Path
    sheet_url: str = field(repr=False)
    sheet_key: str = field(repr=False)
    timezone: ZoneInfo

    @classmethod
    def from_env(cls) -> PilotConfig:
        origin = os.getenv("SHAPE_PILOT_ORIGIN", "").strip()
        raw_code = os.getenv("SHAPE_PILOT_ACCESS_CODE", "")
        code = raw_code.encode()
        db = os.getenv("SHAPE_PILOT_DB", "").strip()
        sheet_url = os.getenv("SHEET_API_URL", "").strip()
        sheet_key = os.getenv("SHEET_API_KEY", "").strip()
        try:
            site, sheet = urlsplit(origin), urlsplit(sheet_url)
            timezone = ZoneInfo(os.getenv("SHAPE_PILOT_TIMEZONE", "America/Sao_Paulo"))
            valid_origin = (
                site.scheme == "https"
                and bool(site.hostname)
                and origin == f"https://{site.netloc.lower()}"
                and site.username is None
                and site.port != 443
                and not any(char.isspace() for char in origin)
            )
            valid_sheet = sheet.scheme == "https" and bool(sheet.hostname) and sheet.username is None
        except (ValueError, ZoneInfoNotFoundError):
            raise RuntimeError("Invalid Shape pilot URL or timezone configuration") from None
        valid_code = raw_code == raw_code.strip() and 32 <= len(code) <= 256
        if not valid_origin or not valid_sheet or not valid_code or not db or not sheet_key:
            raise RuntimeError("Shape pilot requires explicit origin, access code, journal and Sheet API")
        register_secrets((raw_code, sheet_key))
        return cls(
            origin,
            hashlib.sha256(code).digest(),
            Path(db).resolve(),
            sheet_url,
            sheet_key,
            timezone,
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
            """)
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


class RequestError(Exception):
    def __init__(self, status_code: int, code: str) -> None:
        self.status_code = status_code
        self.code = code


def _json(data: dict, status: int = 200) -> JSONResponse:
    return JSONResponse(data, status_code=status, headers={"Cache-Control": "no-store"})


def _reject(http_status: int, code: str) -> JSONResponse:
    return _json({"status": "rejected", "code": code}, http_status)


def _mutation(request: Request, config: PilotConfig) -> None:
    if request.headers.getlist("origin") != [config.origin]:
        raise RequestError(403, "origin")


async def _body(request: Request) -> dict:
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "application/json":
        raise RequestError(415, "content_type")
    body = bytearray()
    try:
        async for chunk in request.stream():
            if len(chunk) + len(body) > MAX_PAYLOAD_BYTES:
                raise RequestError(413, "body_size")
            body.extend(chunk)
        data = json.loads(body.decode("utf-8"))
    except (ValueError, RecursionError, ClientDisconnect):
        raise RequestError(400, "json") from None
    if not isinstance(data, dict):
        raise RequestError(400, "json")
    return data


def _token_digest(config: PilotConfig, token: str) -> str:
    return hmac.new(config.access_digest, token.encode(), "sha256").hexdigest()


def _session(request: Request, config: PilotConfig) -> str | None:
    token = request.cookies.get(COOKIE_NAME, "")
    if re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        return _token_digest(config, token)
    return None


async def _authorize(request: Request, *, check_account: bool = False) -> Journal:
    journal: Journal = request.app.state.journal
    token = _session(request, request.app.state.config)
    if token is None or not await run_in_threadpool(journal.active, token, int(time.time())):
        raise RequestError(401, "session")
    if check_account and request.headers.getlist("x-shape-account") != [journal.account]:
        raise RequestError(409, "account")
    return journal


async def sign_in(request: Request) -> JSONResponse:
    config: PilotConfig = request.app.state.config
    journal: Journal = request.app.state.journal
    _mutation(request, config)
    data = await _body(request)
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
    token = _session(request, config)
    if token is not None:
        await run_in_threadpool(request.app.state.journal.logout, token)
    response = _json({"status": "signed_out"})
    response.delete_cookie(COOKIE_NAME, path="/api", secure=True, httponly=True, samesite="strict")
    return response


async def healthz(_request: Request) -> JSONResponse:
    return _json({"ok": True})


async def catalog(request: Request) -> JSONResponse:
    journal = await _authorize(request)
    sheet: SheetClient = request.app.state.sheet
    response = await sheet.catalog()
    result = response.get("result")
    if response.get("ok") is not True or not isinstance(result, dict):
        return _reject(502, "catalog_unavailable")
    keys = WORKOUT_CATALOG_KEYS
    nutrition = request.query_params.getlist("include") == ["nutrition"]
    if nutrition:
        keys = keys | {"foods", "ft", "fh", "fu", "fv", "fav", "meals", "units", "goal", "day"}
    filtered = {k: v for k, v in catalog_v1(result, inline_foods=nutrition).items() if k in keys}
    return _json({"catalog": filtered, "account": journal.account})


def _exercise_key(name: str) -> str:
    # Match the exact combining-mark range in sheet4 Exercises.normalize.
    plain = re.sub(r"[\u0300-\u036f]", "", unicodedata.normalize("NFD", name))
    return " ".join(plain.lower().split())


async def exercise_history(request: Request) -> JSONResponse:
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
    journal = await _authorize(request, check_account=True)
    submission = request.path_params["submission"]
    if not SUBMISSION_ID.fullmatch(submission):
        return _reject(400, "submission_id")
    return _json({"status": await run_in_threadpool(journal.status, submission)})


async def request_error(_request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, RequestError):
        raise exc
    return _reject(exc.status_code, exc.code)


async def server_error(request: Request, call_next: RequestResponseEndpoint) -> Response:
    try:
        response = await call_next(request)
    except Exception as exc:
        log.warning("Shape pilot request failed: %s", describe(exc))
        response = _json({"status": "uncertain", "code": "service_unavailable"}, 503)
    if request.url.path.startswith("/api/"):
        for name, value in _SECURITY_HEADERS.items():
            response.headers.setdefault(name, value)
    return response


@asynccontextmanager
async def lifespan(app: Starlette) -> AsyncGenerator[None, None]:
    # The pilot uses exercise names in query strings, including unauthorized requests.
    logging.getLogger("uvicorn.access").disabled = True
    install()
    logging.getLogger("httpx").setLevel(logging.WARNING)
    config = PilotConfig.from_env()
    journal = await run_in_threadpool(Journal, config.db, config.sheet_url)
    async with httpx.AsyncClient() as http:
        app.state.config = config
        app.state.journal = journal
        app.state.sheet = SheetClient(
            config.sheet_url, config.sheet_key, http, prevent_write_redirect_replay=True
        )
        yield


app = Starlette(
    routes=[
        Route("/api/healthz", healthz, methods=["GET"]),
        Route("/api/session", sign_in, methods=["POST"]),
        Route("/api/session", sign_out, methods=["DELETE"]),
        Route("/api/catalog", catalog, methods=["GET"]),
        Route("/api/exercises/history", exercise_history, methods=["GET"]),
        Route("/api/workouts", workouts, methods=["POST"]),
        Route("/api/meals", submit_nutrition, methods=["POST"]),
        Route("/api/water", submit_nutrition, methods=["POST"]),
        Route("/api/workouts/{submission}", workout_status, methods=["GET"]),
        Route("/api/workouts/{submission}/undo", undo_workout, methods=["POST"]),
    ],
    exception_handlers={RequestError: request_error},
    middleware=[Middleware(BaseHTTPMiddleware, dispatch=server_error)],
    lifespan=lifespan,
)
