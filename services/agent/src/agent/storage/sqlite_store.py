"""Multi-user SQLite storage backend for Shape Pilot (Phase 5)."""

from __future__ import annotations

import calendar
import hmac
import json
import math
import os
import re
import secrets
import sqlite3
import time
import unicodedata
import uuid
from collections.abc import Callable, Generator
from contextlib import contextmanager, suppress
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from functools import cache
from importlib.resources import files
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from agent.league_feed import EVENT_KEY_RE, member_events, sort_events
from agent.miniapp import catalog_v1
from agent.plan_share import (
    NO_RANGE_PRESCRIPTION,
    build_snapshot,
    has_full_range,
    normalize_code,
    privacy_warnings,
)
from agent.storage import coaching, product_pilot
from agent.storage.auth import (
    hash_ip,
    hash_secret,
    hash_session_token,
    normalize_slug,
    validate_slug,
    verify_secret,
)
from agent.storage.exercise_match import ExerciseEntry, ExerciseMatch, match_name
from agent.workout_csv_import import ParsedImport, build_exercise

SCHEMA_VERSION = 15
PLAN_SHARE_CODE_LEN = 12
PLAN_SHARE_TTL_SECONDS = 30 * 24 * 60 * 60
PLAN_SHARE_MAX_ACTIVE = 5
PLAN_SHARE_LIST_LIMIT = 20
IMPORT_JOB_SECONDS = 24 * 60 * 60  # how long a preview waits for its commit
IMPORT_BATCH_WORKOUTS = 200  # workouts per write transaction
IMPORT_LIST_LIMIT = 20
SESSION_SECONDS = 8 * 60 * 60
REMEMBERED_SESSION_SECONDS = 7 * 24 * 60 * 60
LOGIN_WINDOW = 60
LOGIN_LIMIT = 8
LOGIN_SLUG_LIMIT = 16
LOGIN_IP_LIMIT = 40
RECENT_GROUP_DAYS = 7
SECONDARY_SET_WEIGHT = 0.5  # a secondary muscle counts half a set on the weekly map
CATALOG_EXERCISES_MAX = 80  # `ex` of the page's catalog travels inside the Telegram URL

BETA_INVITE_PREFIX = "SHAPE-"
BETA_INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
BETA_INVITE_RANDOM_LEN = 8
BETA_INVITE_CUSTOM_RE = re.compile(r"^[A-Z0-9_-]{10,32}$")
# Stored display prefixes never reveal enough of the code to narrow a guess meaningfully:
# generated codes keep "SHAPE-" + 2 random chars; custom codes keep only 3 chars.
BETA_INVITE_GENERATED_PREFIX_LEN = 8
BETA_INVITE_CUSTOM_PREFIX_LEN = 3
# Rate-limit scopes owned by login(); its pruning must never touch other (longer-window) scopes.
LOGIN_SCOPE_PRUNE_SQL = (
    "DELETE FROM login_attempts WHERE attempted_at <= ? AND ("
    "scope_key LIKE 'slug\\_ip:%' ESCAPE '\\' "
    "OR scope_key LIKE 'slug:%' "
    "OR scope_key LIKE 'invalid\\_ip:%' ESCAPE '\\')"
)
BETA_INVITE_MAX_USES_LIMIT = 1000
BETA_INVITE_NOTE_MAX_LEN = 80
PASSWORD_MIN_LEN = 8
PASSWORD_MAX_LEN = 128
SIGNUP_RATE_WINDOW = 15 * 60
SIGNUP_RATE_LIMIT = 10
PASSWORD_CHANGE_RATE_WINDOW = 15 * 60
PASSWORD_CHANGE_RATE_LIMIT = 8

API_TOKEN_PREFIX = "shp_pat_"
API_TOKEN_MAX_ACTIVE = 10
API_TOKEN_SCOPES = frozenset({"read", "read_write"})
API_TOKEN_RATE_WINDOW = 60
API_TOKEN_RATE_LIMIT = 20

LEAGUE_INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
LEAGUE_INVITE_LEN = 8
LEAGUE_MAX_PER_USER = 10
LEAGUE_MAX_MEMBERS = 30
LEAGUE_JOIN_WINDOW = 60
LEAGUE_JOIN_LIMIT = 10
LEAGUE_CHALLENGE_KINDS = ("workout_days", "water_days")
LEAGUE_CHALLENGE_DURATIONS = (7, 14, 30)
LEAGUE_CHALLENGE_MAX_ACTIVE = 3
LEAGUE_CHALLENGE_GRACE_SECONDS = 48 * 3600  # a record only counts if made within 48 h of its day
LEAGUE_CHALLENGE_ENDED_VISIBLE_DAYS = 30
LEAGUE_SEASON_RULES: dict[str, int] = {
    "workoutDay": 30,
    "nutritionDay": 15,
    "proteinBonus": 5,
    "proteinBonusPct": 85,
    "waterDay": 10,
    "waterBonus": 5,
    "streak7Days": 20,
    "personalPr": 25,
}

MUSCLE_GROUPS: tuple[str, ...] = (
    "Peito",
    "Costas",
    "Ombros",
    "Bíceps",
    "Tríceps",
    "Antebraços",
    "Abdômen",
    "Trapézio",
    "Lombar",
    "Quadríceps",
    "Posteriores",
    "Glúteos",
    "Adutores",
    "Panturrilhas",
)

_MUSCLE_GROUP_ALIASES: dict[str, str] = {
    "peito": "Peito",
    "peitos": "Peito",
    "peitoral": "Peito",
    "peitorais": "Peito",
    "costa": "Costas",
    "costas": "Costas",
    "dorsal": "Costas",
    "dorsais": "Costas",
    "ombro": "Ombros",
    "ombros": "Ombros",
    "deltoide": "Ombros",
    "deltoides": "Ombros",
    "bicep": "Bíceps",
    "biceps": "Bíceps",
    "tricep": "Tríceps",
    "triceps": "Tríceps",
    "antebraco": "Antebraços",
    "antebracos": "Antebraços",
    "abdomen": "Abdômen",
    "abdomens": "Abdômen",
    "abdominal": "Abdômen",
    "abdominais": "Abdômen",
    "core": "Abdômen",
    "trapezio": "Trapézio",
    "trapezios": "Trapézio",
    "lombar": "Lombar",
    "lombares": "Lombar",
    "quadricep": "Quadríceps",
    "quadriceps": "Quadríceps",
    "posterior": "Posteriores",
    "posteriores": "Posteriores",
    "posterior de coxa": "Posteriores",
    "posterior de coxas": "Posteriores",
    "posteriores de coxa": "Posteriores",
    "posteriores de coxas": "Posteriores",
    "isquiotibial": "Posteriores",
    "isquiotibiais": "Posteriores",
    "gluteo": "Glúteos",
    "gluteos": "Glúteos",
    "adutor": "Adutores",
    "adutores": "Adutores",
    "panturrilha": "Panturrilhas",
    "panturrilhas": "Panturrilhas",
    "gemeo": "Panturrilhas",
    "gemeos": "Panturrilhas",
}

DEFAULT_MEALS: tuple[str, ...] = (
    "Café da manhã",
    "Lanche da manhã",
    "Almoço",
    "Lanche",
    "Pré-treino",
    "Pós-treino",
    "Jantar",
    "Ceia",
    "Outro",
)
DEFAULT_UNITS: tuple[str, ...] = (
    "g",
    "mg",
    "kg",
    "ml",
    "l",
    "un",
    "fatia",
    "colher",
    "porção",
)

ANALYSIS_TYPE_LABELS: dict[str, str] = {
    "adaptacao": "Adaptação",
    "recomposicao": "Recomposição corporal",
    "manutencao": "Manutenção",
    "deficit": "Déficit (perda de gordura)",
    "ganho_controlado": "Ganho controlado",
    "ganho_agressivo": "Ganho agressivo",
    "manutencao_pos_cut": "Manutenção pós-cut",
    "performance": "Performance",
    "personalizado": "Personalizado",
}

WORKOUT_CATALOG_KEYS = frozenset({"v", "today", "tz", "next", "sessions", "plan", "ex", "wk", "ws"})
NUTRITION_CATALOG_KEYS = WORKOUT_CATALOG_KEYS | frozenset(
    {"foods", "ft", "fh", "fu", "fv", "fx", "fav", "meals", "units", "goal", "day"}
)

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    secret_hash TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS login_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope_key TEXT NOT NULL,
    attempted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_scope ON login_attempts(scope_key, attempted_at);

CREATE TABLE IF NOT EXISTS profiles (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    height_cm REAL,
    start_weight_kg REAL,
    strength_per_week INTEGER,
    cardio_per_week INTEGER,
    onboarding_completed_at INTEGER,
    onboarding_dismissed_at INTEGER,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_objectives (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    analysis_type TEXT NOT NULL,
    name TEXT NOT NULL,
    reason TEXT,
    start_date TEXT NOT NULL,
    end_date TEXT,
    status TEXT NOT NULL DEFAULT 'Vigente',
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_objectives_user ON user_objectives(user_id, start_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS user_goals (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    start_date TEXT NOT NULL,
    kcal REAL,
    protein_g REAL,
    carbs_g REAL,
    fat_g REAL,
    water_l REAL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_goals_user ON user_goals(user_id, start_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS exercises_catalog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL,
    muscle_group TEXT NOT NULL DEFAULT '',
    UNIQUE(user_id, name_norm)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_exercises_global_norm
    ON exercises_catalog(name_norm) WHERE user_id IS NULL;

CREATE TABLE IF NOT EXISTS training_plans (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plans_user ON training_plans(user_id, is_active, created_at DESC);

CREATE TABLE IF NOT EXISTS plan_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id TEXT NOT NULL REFERENCES training_plans(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    UNIQUE(plan_id, name)
);

CREATE TABLE IF NOT EXISTS plan_exercises (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    plan_id TEXT NOT NULL REFERENCES training_plans(id) ON DELETE CASCADE,
    session_name TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    exercise_name TEXT NOT NULL,
    muscle_group TEXT NOT NULL DEFAULT '',
    work_sets INTEGER,
    reps_min INTEGER,
    reps_max INTEGER,
    rir_max REAL,
    rest_s INTEGER,
    alternative TEXT,
    prescription TEXT,
    active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_plan_exercises_plan ON plan_exercises(plan_id, position, id);

CREATE TABLE IF NOT EXISTS workout_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    submission_id TEXT NOT NULL,
    workout_date TEXT NOT NULL,
    session_name TEXT NOT NULL,
    complete INTEGER NOT NULL DEFAULT 0,
    undone_at INTEGER,
    created_at INTEGER NOT NULL,
    UNIQUE(user_id, submission_id)
);
CREATE INDEX IF NOT EXISTS idx_workout_logs_user_date
    ON workout_logs(user_id, workout_date DESC, id DESC);

CREATE TABLE IF NOT EXISTS workout_exercises (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workout_log_id INTEGER NOT NULL REFERENCES workout_logs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    exercise_name TEXT NOT NULL,
    exercise_norm TEXT NOT NULL,
    muscle_group TEXT NOT NULL DEFAULT '',
    warmup_json TEXT,
    feeder_json TEXT,
    work_json TEXT NOT NULL,
    best_kg REAL,
    best_e1rm REAL,
    work_sets_count INTEGER NOT NULL DEFAULT 0,
    pain INTEGER,
    note TEXT,
    equipment TEXT
);
CREATE INDEX IF NOT EXISTS idx_workout_exercises_log ON workout_exercises(workout_log_id);
CREATE INDEX IF NOT EXISTS idx_workout_exercises_norm ON workout_exercises(exercise_norm);

CREATE TABLE IF NOT EXISTS taco_foods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL UNIQUE,
    base_unit TEXT NOT NULL DEFAULT 'g',
    base_qty REAL NOT NULL DEFAULT 100,
    kcal REAL NOT NULL,
    protein_g REAL NOT NULL,
    carbs_g REAL NOT NULL,
    fat_g REAL NOT NULL,
    fiber_g REAL NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'taco',
    aliases TEXT NOT NULL DEFAULT '',
    portions_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS user_foods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL,
    base_unit TEXT NOT NULL DEFAULT 'g',
    base_qty REAL NOT NULL DEFAULT 100,
    kcal REAL NOT NULL,
    protein_g REAL NOT NULL,
    carbs_g REAL NOT NULL,
    fat_g REAL NOT NULL,
    fiber_g REAL NOT NULL DEFAULT 0,
    household_unit TEXT,
    per_household REAL,
    created_at INTEGER NOT NULL,
    UNIQUE(user_id, name_norm)
);

CREATE TABLE IF NOT EXISTS food_favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL,
    items_json TEXT NOT NULL,
    kcal REAL NOT NULL DEFAULT 0,
    protein_g REAL NOT NULL DEFAULT 0,
    carbs_g REAL NOT NULL DEFAULT 0,
    fat_g REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    UNIQUE(user_id, name_norm)
);

CREATE TABLE IF NOT EXISTS meal_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    submission_id TEXT NOT NULL,
    meal_date TEXT NOT NULL,
    meal_name TEXT NOT NULL,
    items_json TEXT NOT NULL,
    kcal REAL NOT NULL DEFAULT 0,
    protein_g REAL NOT NULL DEFAULT 0,
    carbs_g REAL NOT NULL DEFAULT 0,
    fat_g REAL NOT NULL DEFAULT 0,
    fiber_g REAL NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'manual',
    created_at INTEGER NOT NULL,
    UNIQUE(user_id, submission_id)
);
CREATE INDEX IF NOT EXISTS idx_meal_logs_user_date ON meal_logs(user_id, meal_date);

CREATE TABLE IF NOT EXISTS water_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    submission_id TEXT NOT NULL,
    log_date TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('delta', 'set')),
    amount_l REAL NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(user_id, submission_id)
);
CREATE INDEX IF NOT EXISTS idx_water_logs_user_date ON water_logs(user_id, log_date);

CREATE TABLE IF NOT EXISTS body_checkins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    checkin_date TEXT NOT NULL,
    weight_kg REAL,
    waist_cm REAL,
    hip_cm REAL,
    chest_cm REAL,
    arm_cm REAL,
    thigh_cm REAL,
    updated_at INTEGER NOT NULL,
    UNIQUE(user_id, checkin_date)
);
CREATE INDEX IF NOT EXISTS idx_body_checkins_user_date
    ON body_checkins(user_id, checkin_date DESC);

CREATE TABLE IF NOT EXISTS idempotency_receipts (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    submission_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    status TEXT NOT NULL,
    response_json TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind, submission_id)
);
"""


@dataclass(frozen=True)
class SessionUser:
    user_id: str
    slug: str
    display_name: str
    timezone: str


@dataclass(frozen=True)
class UserRecord:
    id: str
    slug: str
    display_name: str
    timezone: str
    is_active: bool
    created_at: int
    updated_at: int


@dataclass(frozen=True)
class LoginResult:
    ok: bool
    rate_limited: bool = False
    token: str | None = None
    user: SessionUser | None = None


@dataclass(frozen=True)
class WriteReceipt:
    """Atomic outcome of an idempotent store write inside BEGIN IMMEDIATE."""

    status: str
    matches: bool
    replayed: bool = False


@dataclass(frozen=True)
class ProfileWriteReceipt:
    """Atomic outcome of an idempotent profile write inside BEGIN IMMEDIATE."""

    status: str
    body: dict[str, Any] | None
    replayed: bool = False


class _IncompatibleFoodUnitError(Exception):
    """Raised when a food exists in user_foods or taco_foods but the given unit is incompatible."""


class ApiTokenLimitError(Exception):
    """Raised when a user already has the maximum number of active API tokens."""


class ApiTokenValidationError(ValueError):
    """Raised when API token creation parameters fail validation."""


class BetaInviteError(ValueError):
    """Raised when beta invite creation or redemption fails."""

    def __init__(self, message: str, *, code: str = "invalid_invite") -> None:
        super().__init__(message)
        self.code = code


class InvalidCredentialsError(Exception):
    """Raised when a user supplies invalid credentials for an account action."""


class PasswordValidationError(ValueError):
    """Raised when a password fails policy validation."""


class PasswordWhitespaceError(PasswordValidationError):
    """Raised when a new password starts or ends with whitespace."""


class SessionRevokedError(Exception):
    """Raised when the session authorizing an account action was revoked mid-request."""


PASSWORD_WHITESPACE_MESSAGE = "A senha não pode começar nem terminar com espaços."


def password_has_edge_whitespace(password: str) -> bool:
    """True when *password* starts or ends with whitespace (rejected for new passwords)."""
    return password != password.strip()


class FoodValidationError(ValueError):
    """Raised when food, favorite, or meal nutrition calculations fail validation."""

    def __init__(
        self,
        message: str,
        *,
        path: str = "body",
        errors: list[dict[str, str]] | None = None,
    ) -> None:
        super().__init__(message)
        self.errors: list[dict[str, str]] = (
            list(errors) if errors is not None else [{"path": path, "message": message}]
        )


def exercise_norm(name: str) -> str:
    """Normalize exercise name matching sheet4 Exercises.normalize."""
    plain = re.sub(r"[\u0300-\u036f]", "", unicodedata.normalize("NFD", name))
    return " ".join(plain.lower().split())


def normalize_muscle_group(name: Any) -> str | None:
    """Resolve a muscle group label/alias to its canonical Portuguese name, or None if invalid."""
    if not isinstance(name, str):
        return None
    return _MUSCLE_GROUP_ALIASES.get(exercise_norm(name))


def food_norm(name: str) -> str:
    """Normalize food name matching miniapp._food_key (NFC, lower, single spaces)."""
    return " ".join(unicodedata.normalize("NFC", name).lower().split())


def _check_food_edit(payload: dict[str, Any], existing: sqlite3.Row | None) -> None:
    # Legacy clients upsert by name. Explicit creation (0) must never replace a
    # matching row; editing must still target the same record in this account.
    if "expectedId" in payload:
        expected = payload["expectedId"]
        if type(expected) is not int or expected != (existing["id"] if existing else 0):
            raise FoodValidationError("record changed or name already in use", path="expectedId")


def _canonical_barcode(value: Any) -> str | None:
    if value is None or value == "":
        return None
    if not isinstance(value, str):
        raise FoodValidationError("expected a GTIN string", path="barcode")
    digits = value.replace(" ", "").replace("-", "")
    if len(digits) not in (8, 12, 13, 14) or not digits.isascii() or not digits.isdigit():
        raise FoodValidationError("expected 8, 12, 13 or 14 GTIN digits", path="barcode")
    # Count from the check digit, which has weight 1 for every GTIN length.
    checksum = sum(int(d) * (3 if i % 2 else 1) for i, d in enumerate(reversed(digits)))
    if not checksum or checksum % 10:
        raise FoodValidationError("invalid GTIN or check digit", path="barcode")
    return digits.zfill(14)


def _check_food_name(db: sqlite3.Connection, user_id: str, name_norm: str) -> None:
    if db.execute(
        "SELECT 1 FROM food_favorites WHERE user_id = ? AND name_norm = ? AND servings IS NOT NULL",
        (user_id, name_norm),
    ).fetchone():
        raise FoodValidationError("name already used by a recipe", path="name")


def _fmt_num(val: int | float) -> str:
    if isinstance(val, float) and val.is_integer():
        return str(int(val))
    if isinstance(val, float):
        return f"{val:g}"
    return str(val)


def _clean_num(val: float | int | None) -> int | float | None:
    if val is None:
        return None
    if isinstance(val, float):
        if not math.isfinite(val):
            return None
        rounded = round(val, 2)
        return int(rounded) if rounded.is_integer() else rounded
    return val


def format_prescription(
    work_sets: int | None,
    reps_min: int | None,
    reps_max: int | None,
    rir_max: float | None,
    rest_s: int | None,
    alternative: str | None = None,
) -> str:
    """Format a prescription string such as '2×6–10 RIR 1 · 120s'."""
    parts: list[str] = []
    reps: str | None = None
    if reps_min is not None and reps_max is not None and reps_min != reps_max:
        reps = f"{reps_min}–{reps_max}"
    elif reps_max is not None:
        reps = str(reps_max)
    elif reps_min is not None:
        reps = str(reps_min)

    if work_sets is not None or reps is not None:
        head = f"{work_sets if work_sets is not None else '?'}×{reps if reps is not None else '?'}"
        if rir_max is not None:
            head += f" RIR {_fmt_num(rir_max)}"
        parts.append(head)
    elif rir_max is not None:
        parts.append(f"RIR {_fmt_num(rir_max)}")

    if rest_s is not None:
        parts.append(f"{rest_s}s")
    if alternative:
        parts.append(f"alt.: {alternative}")
    return " · ".join(parts)


def format_sets_text(work: list[dict[str, Any]]) -> str:
    """Format work sets matching sheet4 Progression.setsText."""
    out: list[str] = []
    for s in work:
        kg = _fmt_num(s["kg"])
        reps = s["reps"]
        rir = s.get("rir")
        suffix = "" if rir is None else f" (RIR {_fmt_num(rir)})"
        if s.get("type") == "dropset":
            suffix += " (drop set)"
        elif s.get("type") == "failure":
            suffix += " (falha)"
        out.append(f"{kg} kg × {reps}{suffix}")
    return " · ".join(out)


def compute_work_metrics(work: list[dict[str, Any]]) -> tuple[float | None, float | None, int]:
    """Compute (best_kg, best_e1rm, work_sets_count) from work sets."""
    count = len(work)
    work = [row for row in work if row.get("type") != "dropset"]
    if not work:
        return None, None, count
    best_kg = max(float(s["kg"]) for s in work)
    e1rms: list[float] = []
    for s in work:
        kg = float(s["kg"])
        reps = int(s["reps"])
        e1rm = kg if reps <= 1 else round(kg * (1.0 + reps / 30.0), 2)
        e1rms.append(e1rm)
    return round(best_kg, 2), max(e1rms), count


_UNIT_ALIASES: dict[str, str] = {
    "grama": "g",
    "gramas": "g",
    "gr": "g",
    "miligrama": "mg",
    "miligramas": "mg",
    "quilo": "kg",
    "quilos": "kg",
    "kilo": "kg",
    "kilos": "kg",
    "mililitro": "ml",
    "mililitros": "ml",
    "litro": "l",
    "litros": "l",
    "unidade": "un",
    "unidades": "un",
    "und": "un",
    "un.": "un",
    "fatias": "fatia",
    "colheres": "colher",
    "porcao": "porção",
    "porcoes": "porção",
    "porções": "porção",
}
_MASS_UNITS: dict[str, float] = {"mg": 0.001, "g": 1.0, "kg": 1000.0}
_VOLUME_UNITS: dict[str, float] = {"ml": 1.0, "l": 1000.0}


def _normalize_unit(unit: str | None) -> str:
    if unit is None:
        return ""
    u = unicodedata.normalize("NFC", str(unit)).strip().lower()
    return _UNIT_ALIASES.get(u, u)


def _grams_of(qty_in_base: float, base_unit: str) -> float | None:
    """`qty_in_base` of a mass base unit expressed in grams; None for volume/household bases."""
    base = _normalize_unit(base_unit)
    if base not in _MASS_UNITS:
        return None
    return qty_in_base * _MASS_UNITS[base]


def _unit_family(unit: str) -> dict[str, float] | None:
    if unit in _MASS_UNITS:
        return _MASS_UNITS
    if unit in _VOLUME_UNITS:
        return _VOLUME_UNITS
    return None


def _convert_to_base_qty(
    qty: float,
    unit: str | None,
    base_unit: str,
    household_unit: str | None,
    per_household: float | None,
) -> float | None:
    norm_base = _normalize_unit(base_unit)
    norm_unit = _normalize_unit(unit) or norm_base
    family = _unit_family(norm_unit)
    base_family = _unit_family(norm_base)
    if family is not None:
        if family is not base_family:
            return None
        return round(qty * family[norm_unit] / family[norm_base], 4)
    norm_hh = _normalize_unit(household_unit)
    if norm_hh and norm_unit == norm_hh and per_household is not None and per_household > 0:
        return round(qty * per_household, 4)
    if norm_unit and norm_unit == norm_base:
        return round(qty, 4)
    return None


def _load_taco_rows() -> list[tuple[str, str, float, float, float, float, float]]:
    raw = json.loads(files("agent").joinpath("data/foods.taco.json").read_text("utf-8"))
    foods = raw.get("foods") or []
    rows: list[tuple[str, str, float, float, float, float, float]] = []
    for entry in foods:
        name = str(entry[0]).strip()
        rows.append(
            (
                name,
                food_norm(name),
                float(entry[1]),
                float(entry[2]),
                float(entry[3]),
                float(entry[4]),
                float(entry[5]),
            )
        )
    return rows


MEAL_SOURCES = frozenset({"manual", "voice", "photo", "barcode"})
FOOD_SOURCES = frozenset({"taco", "usda", "shape"})
_PORTION_LABEL_MAX = 40
_PORTION_GRAMS_MAX = 2000.0


@dataclass(frozen=True)
class ShapeBrData:
    """`foods.shape-br.json`: new catalog rows plus aliases/portions for existing TACO rows."""

    # (name, name_norm, kcal, protein, carbs, fat, fiber, source, aliases, portions_json)
    foods: list[tuple[str, str, float, float, float, float, float, str, str, str]]
    # (name_norm, aliases, portions_json) for rows already loaded from TACO
    extend: list[tuple[str, str, str]]


def _clean_aliases(raw: Any) -> str:
    if not isinstance(raw, str):
        raise ValueError("aliases must be a string")
    out: list[str] = []
    for part in raw.split("|"):
        alias = " ".join(part.split())
        if alias and alias not in out:
            out.append(alias)
    return "|".join(out)


def _clean_portions(raw: Any) -> str:
    if not isinstance(raw, list):
        raise ValueError("portions must be a list")
    out: list[dict[str, Any]] = []
    for entry in raw:
        if not isinstance(entry, list) or len(entry) != 2:
            raise ValueError("portion must be [label, grams]")
        label, grams = entry
        if not isinstance(label, str) or not label.strip() or len(label) > _PORTION_LABEL_MAX:
            raise ValueError("invalid portion label")
        if type(grams) not in (int, float) or not math.isfinite(grams) or not 0 < grams <= _PORTION_GRAMS_MAX:
            raise ValueError("invalid portion grams")
        out.append({"label": label.strip(), "g": grams})
    return json.dumps(out, ensure_ascii=False, separators=(",", ":"))


def _custom_food_object(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "name": row["name"],
        "baseUnit": row["base_unit"],
        "baseQty": _clean_num(row["base_qty"]),
        "kcal": _clean_num(row["kcal"]),
        "protein": _clean_num(row["protein_g"]),
        "carbs": _clean_num(row["carbs_g"]),
        "fat": _clean_num(row["fat_g"]),
        "fiber": _clean_num(row["fiber_g"]),
        "altUnit": row["household_unit"],
        "altUnitQty": _clean_num(row["per_household"]),
        **({"barcode": row["barcode"]} if row["barcode"] else {}),
    }


def _favorite_portions(row: sqlite3.Row, portions: float) -> tuple[float, float, float, float, float]:
    # Scale the full batch once. Rounding a single serving first would accumulate errors.
    scale = portions / (row["servings"] or 1)
    result = (
        row["kcal"] * scale,
        row["protein_g"] * scale,
        row["carbs_g"] * scale,
        row["fat_g"] * scale,
        (row["fiber_g"] or 0.0) * scale,
    )
    if not all(math.isfinite(v) for v in result):
        raise FoodValidationError("calculated nutrition totals must be finite", path="items")
    return result


def _favorite_object(row: sqlite3.Row) -> dict[str, Any]:
    obj: dict[str, Any] = {
        "id": int(row["id"]),
        "name": row["name"],
        "items": json.loads(row["items_json"]),
    }
    if row["servings"] is not None:
        obj["servings"] = row["servings"]
        keys = ("kcal", "protein", "carbs", "fat", "fiber")
        obj["perServing"] = dict(zip(keys, _favorite_portions(row, 1), strict=True))
    return obj


def _item_snapshot(
    item: dict[str, Any],
    macros: tuple[float, float, float, float, float],
    grams: float | None,
    food_ref: str | None,
) -> dict[str, Any]:
    snap: dict[str, Any] = dict(item)
    for key, value in zip(("kcal", "protein_g", "carbs_g", "fat_g", "fiber_g"), macros, strict=True):
        snap[key] = round(value, 2)
    if grams is not None:
        snap["grams"] = round(grams, 2)
    if food_ref is not None:
        snap["foodId"] = food_ref
    return snap


def _food_extra(name: str, aliases: Any, portions_json: Any) -> list[Any] | None:
    """[name, "a|b", [[label, grams], ...]] for the catalog, or None when the row has neither."""
    alias_text = aliases if isinstance(aliases, str) else ""
    try:
        raw_portions = json.loads(portions_json) if isinstance(portions_json, str) else []
    except ValueError:
        raw_portions = []
    if not isinstance(raw_portions, list):
        raw_portions = []
    portions = [
        [p["label"], p["g"]]
        for p in raw_portions
        if isinstance(p, dict) and isinstance(p.get("label"), str) and type(p.get("g")) in (int, float)
    ]
    if not alias_text and not portions:
        return None
    return [name, alias_text, portions]


@cache
def _load_shape_br() -> ShapeBrData:
    raw = json.loads(files("agent").joinpath("data/foods.shape-br.json").read_text("utf-8"))
    foods: list[tuple[str, str, float, float, float, float, float, str, str, str]] = []
    for entry in raw.get("foods") or []:
        name = str(entry[0]).strip()
        macros = [float(v) for v in entry[1:6]]
        if not all(math.isfinite(v) and v >= 0 for v in macros):
            raise ValueError(f"invalid macros for {name!r}")
        source = str(entry[6])
        if source not in FOOD_SOURCES:
            raise ValueError(f"invalid source for {name!r}")
        foods.append(
            (
                name,
                food_norm(name),
                macros[0],
                macros[1],
                macros[2],
                macros[3],
                macros[4],
                source,
                _clean_aliases(entry[7]),
                _clean_portions(entry[8]),
            )
        )
    extend = [
        (food_norm(str(entry[0])), _clean_aliases(entry[1]), _clean_portions(entry[2]))
        for entry in (raw.get("extend") or {}).get("foods") or []
    ]
    return ShapeBrData(foods=foods, extend=extend)


def _seed_shape_br(db: sqlite3.Connection) -> None:
    """Idempotent: new Shape BR rows are inserted once (by name_norm, never overwriting macros);
    aliases and portions are (re)applied to those rows and to the listed TACO rows."""
    data = _load_shape_br()
    db.executemany(
        """
        INSERT OR IGNORE INTO taco_foods
            (name, name_norm, base_unit, base_qty, kcal, protein_g, carbs_g, fat_g, fiber_g,
             source, aliases, portions_json)
        VALUES (?, ?, 'g', 100, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        data.foods,
    )
    db.executemany(
        "UPDATE taco_foods SET aliases = ?, portions_json = ? "
        "WHERE name_norm = ? AND (aliases != ? OR portions_json != ?)",
        [(a, p, n, a, p) for n, a, p in [(f[1], f[8], f[9]) for f in data.foods] + data.extend],
    )


@cache
def _load_exercise_catalog() -> tuple[dict[str, Any], ...]:
    raw = json.loads(files("agent").joinpath("data/exercises.shape-br.json").read_text("utf-8"))
    return tuple(raw["exercises"])


def _split_list(value: str | None) -> list[str]:
    return [item for item in (value or "").split("|") if item]


def _seed_exercise_catalog(db: sqlite3.Connection) -> None:
    """Idempotent upsert of the Shape BR exercises, by slug.

    A global row that already has the same name (sheet import) is only completed: it keeps its id,
    name and muscle group, because history and PRs are grouped by the name."""
    rows = db.execute(
        "SELECT id, slug, name_norm, muscle_group, aliases, muscle_secondary, equipment "
        "FROM exercises_catalog WHERE user_id IS NULL"
    ).fetchall()
    by_slug = {r["slug"]: r for r in rows if r["slug"]}
    by_norm = {r["name_norm"]: r for r in rows}
    for item in _load_exercise_catalog():
        norm = exercise_norm(item["name"])
        aliases = "|".join(dict.fromkeys(exercise_norm(a) for a in item["aliasesPt"] + item["aliasesEn"]))
        row = by_slug.get(item["slug"]) or by_norm.get(norm)
        if row is None:
            db.execute(
                """
                INSERT INTO exercises_catalog
                    (user_id, name, name_norm, muscle_group, slug, aliases, muscle_secondary,
                     equipment, source)
                VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, 'shape')
                """,
                (
                    item["name"],
                    norm,
                    item["group"],
                    item["slug"],
                    aliases,
                    "|".join(item["secondary"]),
                    item["equipment"],
                ),
            )
            continue
        group = row["muscle_group"] or item["group"]
        primary = normalize_muscle_group(group) or group
        secondary = "|".join(m for m in item["secondary"] if m != primary)
        values = (item["slug"], group, aliases, secondary, item["equipment"])
        current = tuple(
            row[col] for col in ("slug", "muscle_group", "aliases", "muscle_secondary", "equipment")
        )
        if values != current:
            db.execute(
                "UPDATE exercises_catalog SET slug = ?, muscle_group = ?, aliases = ?, "
                "muscle_secondary = ?, equipment = ? WHERE id = ?",
                (*values, row["id"]),
            )


def _exercise_library(db: sqlite3.Connection, user_id: str) -> dict[str, dict[str, Any]]:
    """Globals plus the user's own exercises by name_norm. A custom row wins over the global one of
    the same name and inherits what it leaves empty (slug, secondary muscles, equipment, aliases)."""
    out: dict[str, dict[str, Any]] = {}
    for r in db.execute(
        """
        SELECT id, user_id, slug, name, name_norm, muscle_group, aliases, muscle_secondary, equipment
        FROM exercises_catalog
        WHERE user_id IS NULL OR user_id = ?
        ORDER BY CASE WHEN user_id IS NULL THEN 0 ELSE 1 END ASC, id ASC
        """,
        (user_id,),
    ).fetchall():
        base = out.get(r["name_norm"])
        group = r["muscle_group"] or (base["group"] if base else "")
        secondary = _split_list(r["muscle_secondary"]) or (base["secondary"] if base else [])
        primary = normalize_muscle_group(group) or group
        out[r["name_norm"]] = {
            "id": int(r["id"]),
            "ids": (int(r["id"]), *(base["ids"] if base else ())),
            "slug": r["slug"] or (base["slug"] if base else None),
            "name": r["name"],
            "group": group,
            "secondary": [m for m in secondary if m != primary],
            "equipment": r["equipment"] or (base["equipment"] if base else ""),
            "aliases": _split_list(r["aliases"]) or (base["aliases"] if base else []),
        }
    return out


def _build_exercise_matcher(db: sqlite3.Connection, user_id: str) -> Callable[[str], ExerciseMatch]:
    """Load the user's names once and return a matcher for them (section 2.4 of the spec)."""
    library = _exercise_library(db, user_id)
    entries = [
        ExerciseEntry(item["name"], norm, item["equipment"], frozenset(item["aliases"]), item["ids"])
        for norm, item in library.items()
    ]
    # Names the user already trains with count as canonical, so history is never split.
    known = set(library)
    for r in db.execute(
        """
        SELECT pe.exercise_name AS name
        FROM plan_exercises pe
        JOIN training_plans tp ON tp.id = pe.plan_id
        WHERE tp.user_id = ? AND tp.is_active = 1
        UNION ALL
        SELECT we.exercise_name AS name
        FROM workout_exercises we
        JOIN workout_logs wl ON wl.id = we.workout_log_id
        WHERE wl.user_id = ? AND wl.undone_at IS NULL
        """,
        (user_id, user_id),
    ).fetchall():
        norm = exercise_norm(r["name"])
        if norm not in known:
            known.add(norm)
            entries.append(ExerciseEntry(r["name"], norm))
    user_aliases = {
        r["alias_norm"]: int(r["exercise_id"])
        for r in db.execute(
            "SELECT alias_norm, exercise_id FROM user_exercise_aliases WHERE user_id = ?",
            (user_id,),
        ).fetchall()
    }
    return lambda raw: match_name(exercise_norm(raw), entries, user_aliases)


def _muscle_group_by_norm(db: sqlite3.Connection, user_id: str) -> dict[str, str]:
    """Muscle group of each known name: the catalog (own rows win), then the active plan."""
    out: dict[str, str] = {}
    for r in db.execute(
        """
        SELECT name_norm, muscle_group FROM exercises_catalog
        WHERE user_id IS NULL OR user_id = ?
        ORDER BY CASE WHEN user_id IS NULL THEN 0 ELSE 1 END ASC
        """,
        (user_id,),
    ).fetchall():
        if r["muscle_group"]:
            out[r["name_norm"]] = r["muscle_group"]
    for r in db.execute(
        """
        SELECT pe.exercise_name, pe.muscle_group
        FROM plan_exercises pe
        JOIN training_plans tp ON tp.id = pe.plan_id
        WHERE tp.user_id = ? AND tp.is_active = 1
        """,
        (user_id,),
    ).fetchall():
        if r["muscle_group"]:
            out.setdefault(exercise_norm(r["exercise_name"]), r["muscle_group"])
    return out


def _app_exercises_by_date(
    db: sqlite3.Connection, user_id: str, canonical: Callable[[str], str]
) -> dict[str, set[str]]:
    """Exercises logged in the app (never imported ones) per date, to spot repeated workouts."""
    out: dict[str, set[str]] = {}
    for r in db.execute(
        """
        SELECT wl.workout_date, we.exercise_norm
        FROM workout_exercises we
        JOIN workout_logs wl ON wl.id = we.workout_log_id
        WHERE wl.user_id = ? AND wl.undone_at IS NULL AND wl.source NOT LIKE 'import%'
        """,
        (user_id,),
    ).fetchall():
        out.setdefault(r["workout_date"], set()).add(canonical(r["exercise_norm"]))
    return out


def _looks_repeated(imported: set[str], app: set[str] | None) -> bool:
    """At least half of the imported workout's exercises were already logged in the app that day."""
    return bool(imported and app) and len(imported & (app or set())) * 2 >= len(imported)


def _prune_import_jobs(db: sqlite3.Connection, ts: int) -> None:
    """Drop expired previews. One that was committed only in part is closed instead, so what it
    did write can still be undone."""
    db.execute(
        """
        UPDATE import_jobs SET status = 'committed', payload_json = NULL
        WHERE status = 'preview' AND expires_at <= ? AND EXISTS (
            SELECT 1 FROM workout_logs wl
            WHERE wl.user_id = import_jobs.user_id AND wl.import_id = import_jobs.id
        )
        """,
        (ts,),
    )
    db.execute(
        """
        DELETE FROM user_exercise_aliases WHERE import_id IN (
            SELECT id FROM import_jobs WHERE status = 'preview' AND expires_at <= ?
        )
        """,
        (ts,),
    )
    db.execute("DELETE FROM import_jobs WHERE status = 'preview' AND expires_at <= ?", (ts,))


def _committed_import(db: sqlite3.Connection, user_id: str, import_id: str) -> dict[str, Any] | None:
    """The result of this user's finished commit, or None (not theirs, undone, never finished)."""
    row = db.execute(
        "SELECT summary_json FROM import_jobs WHERE id = ? AND user_id = ? AND status = 'committed'",
        (import_id, user_id),
    ).fetchone()
    summary = json.loads(row["summary_json"]) if row is not None else {}
    if "imported" not in summary:  # closed by expiry after a partial write
        return None
    return {
        "importId": import_id,
        **{key: summary[key] for key in ("imported", "skippedDuplicates", "createdExercises")},
    }


class ImportMappingError(ValueError):
    """A commit whose mapping cannot be applied. `names` are exported exercise names."""

    def __init__(self, code: str, names: list[str]) -> None:
        super().__init__(code)
        self.code = code
        self.names = names


def _today_for_tz(tz_name: str, override: date | None = None) -> date:
    if override is not None:
        return override
    try:
        tz = ZoneInfo(tz_name)
    except ZoneInfoNotFoundError:
        tz = ZoneInfo("America/Sao_Paulo")
    return datetime.now(tz).date()


def _zone_or_default(tz_name: str) -> ZoneInfo:
    try:
        return ZoneInfo(tz_name)
    except ZoneInfoNotFoundError:
        return ZoneInfo("America/Sao_Paulo")


def _challenge_cutoff_ts(day_str: str, tz: ZoneInfo) -> int:
    """Last instant a record for *day_str* may be created and still count (end of the day + 48 h)."""
    nxt = date.fromisoformat(day_str) + timedelta(days=1)
    midnight = datetime(nxt.year, nxt.month, nxt.day, tzinfo=tz)
    return int(midnight.timestamp()) + LEAGUE_CHALLENGE_GRACE_SECONDS


def _missing_onboarding_fields(profile_data: dict[str, Any]) -> list[str]:
    missing: list[str] = []
    obj = profile_data.get("objective")
    if not isinstance(obj, dict) or not obj.get("analysisType"):
        missing.append("objective")
    goals = profile_data.get("goals") or {}
    if not isinstance(goals.get("kcal"), (int, float)):
        missing.append("goals.kcal")
    if not isinstance(goals.get("protein"), (int, float)):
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


def _migrate_league_feed(db: sqlite3.Connection) -> None:
    """Schema v11 (PR 3C-2). Idempotent: v12 runs it again for a dev database that reached
    user_version 11 through the pre-rebase 3C-3 branch, which numbered its challenges v11."""
    # League feed: opt-in per league (NULL = not sharing) and one fire per person per event.
    lm_cols = {row["name"] for row in db.execute("PRAGMA table_info(league_members)").fetchall()}
    if "feed_since" not in lm_cols:
        db.execute("ALTER TABLE league_members ADD COLUMN feed_since TEXT")
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS league_reactions (
            league_id TEXT NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
            subject_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            event_key TEXT NOT NULL,
            reactor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (league_id, subject_user_id, event_key, reactor_user_id)
        )
        """
    )
    db.execute(
        "CREATE INDEX IF NOT EXISTS idx_league_reactions_reactor "
        "ON league_reactions(reactor_user_id, league_id)"
    )


class SqliteShapeStore:
    """Multi-user SQLite backend for Shape Pilot."""

    def __init__(
        self,
        path: Path | str,
        session_pepper: str,
        *,
        session_seconds: int = SESSION_SECONDS,
        login_window: int = LOGIN_WINDOW,
        login_limit: int = LOGIN_LIMIT,
        login_slug_limit: int = LOGIN_SLUG_LIMIT,
        login_ip_limit: int = LOGIN_IP_LIMIT,
    ) -> None:
        if not isinstance(session_pepper, str) or len(session_pepper) < 16:
            raise ValueError("session_pepper must be a string with at least 16 characters")
        self.path = Path(path).resolve()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._pepper = session_pepper
        self.session_seconds = session_seconds
        self.login_window = login_window
        self.login_limit = login_limit
        self.login_slug_limit = login_slug_limit
        self.login_ip_limit = login_ip_limit
        self._init_db()

    @contextmanager
    def connect(self, *, write: bool = False) -> Generator[sqlite3.Connection, None, None]:
        db = sqlite3.connect(self.path, timeout=5, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys = ON")
            db.execute("PRAGMA busy_timeout = 5000")
            if write:
                db.execute("BEGIN IMMEDIATE")
            try:
                yield db
            except BaseException:
                if write and db.in_transaction:
                    db.execute("ROLLBACK")
                raise
            else:
                if write and db.in_transaction:
                    db.execute("COMMIT")
        finally:
            db.close()

    def _init_db(self) -> None:
        with self.connect() as db:
            existing_tables = {
                row["name"]
                for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
            }
            if "account" in existing_tables and "users" not in existing_tables:
                raise RuntimeError(
                    "Refusing to initialize multi-user SqliteShapeStore on a legacy Journal database "
                    "(found legacy 'account' table without 'users'). "
                    "Configure a dedicated SHAPE_SQLITE_DB path."
                )
            if "sessions" in existing_tables:
                session_cols = {row["name"] for row in db.execute("PRAGMA table_info(sessions)").fetchall()}
                if "user_id" not in session_cols:
                    raise RuntimeError(
                        "Refusing to initialize multi-user SqliteShapeStore on a legacy database "
                        "(existing 'sessions' table lacks 'user_id' column). "
                        "Configure a dedicated SHAPE_SQLITE_DB path."
                    )
            db.execute("PRAGMA journal_mode = WAL")
            # Run idempotent base DDL outside the migration transaction because
            # executescript() issues an implicit COMMIT.
            db.executescript(_SCHEMA_SQL)
        # Dedicated BEGIN IMMEDIATE transaction for atomic schema migration and seed.
        with self.connect(write=True) as db:
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version < 2:
                pe_cols = {row["name"] for row in db.execute("PRAGMA table_info(plan_exercises)").fetchall()}
                if "active" not in pe_cols:
                    db.execute("ALTER TABLE plan_exercises ADD COLUMN active INTEGER NOT NULL DEFAULT 1")
                uf_cols = {row["name"] for row in db.execute("PRAGMA table_info(user_foods)").fetchall()}
                if "fiber_g" not in uf_cols:
                    db.execute("ALTER TABLE user_foods ADD COLUMN fiber_g REAL NOT NULL DEFAULT 0")
            if version < 3:
                db.execute(
                    """
                    CREATE TABLE IF NOT EXISTS leagues (
                        id TEXT PRIMARY KEY,
                        name TEXT NOT NULL,
                        invite_code TEXT NOT NULL UNIQUE,
                        owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        created_at INTEGER NOT NULL,
                        updated_at INTEGER NOT NULL
                    )
                    """
                )
                db.execute(
                    """
                    CREATE TABLE IF NOT EXISTS league_members (
                        league_id TEXT NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
                        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
                        joined_at INTEGER NOT NULL,
                        PRIMARY KEY (league_id, user_id)
                    )
                    """
                )
                db.execute("CREATE INDEX IF NOT EXISTS idx_league_members_user ON league_members(user_id)")
            if version < 4:
                db.execute(
                    """
                    CREATE TABLE IF NOT EXISTS api_tokens (
                        id TEXT PRIMARY KEY,
                        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        name TEXT NOT NULL,
                        token_prefix TEXT NOT NULL,
                        token_hash TEXT NOT NULL UNIQUE,
                        scope TEXT NOT NULL CHECK (scope IN ('read', 'read_write')),
                        created_at INTEGER NOT NULL,
                        last_used_at INTEGER,
                        expires_at INTEGER,
                        revoked_at INTEGER
                    )
                    """
                )
                db.execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_api_tokens_user_active
                        ON api_tokens(user_id, revoked_at, created_at DESC)
                    """
                )
            if version < 5:
                db.execute(
                    """
                    CREATE TABLE IF NOT EXISTS beta_invites (
                        id TEXT PRIMARY KEY,
                        code_prefix TEXT NOT NULL,
                        code_hash TEXT NOT NULL UNIQUE,
                        note TEXT NOT NULL DEFAULT '',
                        max_uses INTEGER NOT NULL,
                        uses_count INTEGER NOT NULL DEFAULT 0,
                        created_at INTEGER NOT NULL,
                        expires_at INTEGER,
                        revoked_at INTEGER
                    )
                    """
                )
                db.execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_beta_invites_created
                        ON beta_invites(created_at DESC)
                    """
                )
            if version < 6:
                # Catalog extras (Shape BR) and meal fiber/source. Checked column by column so a
                # half-applied or hand-patched database still converges.
                tf_cols = {row["name"] for row in db.execute("PRAGMA table_info(taco_foods)").fetchall()}
                for col, ddl in (
                    ("source", "source TEXT NOT NULL DEFAULT 'taco'"),
                    ("aliases", "aliases TEXT NOT NULL DEFAULT ''"),
                    ("portions_json", "portions_json TEXT NOT NULL DEFAULT '[]'"),
                ):
                    if col not in tf_cols:
                        db.execute(f"ALTER TABLE taco_foods ADD COLUMN {ddl}")
                ml_cols = {row["name"] for row in db.execute("PRAGMA table_info(meal_logs)").fetchall()}
                for col, ddl in (
                    ("fiber_g", "fiber_g REAL NOT NULL DEFAULT 0"),
                    ("source", "source TEXT NOT NULL DEFAULT 'manual'"),
                ):
                    if col not in ml_cols:
                        db.execute(f"ALTER TABLE meal_logs ADD COLUMN {ddl}")
            if version < 7:
                # Exercise catalog extras and the user's own name mappings.
                ex_cols = {
                    row["name"] for row in db.execute("PRAGMA table_info(exercises_catalog)").fetchall()
                }
                for col, ddl in (
                    ("slug", "slug TEXT"),
                    ("aliases", "aliases TEXT NOT NULL DEFAULT ''"),
                    ("muscle_secondary", "muscle_secondary TEXT NOT NULL DEFAULT ''"),
                    ("equipment", "equipment TEXT NOT NULL DEFAULT ''"),
                    ("source", "source TEXT NOT NULL DEFAULT 'legacy'"),
                ):
                    if col not in ex_cols:
                        db.execute(f"ALTER TABLE exercises_catalog ADD COLUMN {ddl}")
                db.execute(
                    "CREATE UNIQUE INDEX IF NOT EXISTS idx_exercises_global_slug "
                    "ON exercises_catalog(slug) WHERE user_id IS NULL AND slug IS NOT NULL"
                )
                db.execute(
                    """
                    CREATE TABLE IF NOT EXISTS user_exercise_aliases (
                        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        alias_norm TEXT NOT NULL,
                        exercise_id INTEGER NOT NULL
                            REFERENCES exercises_catalog(id) ON DELETE CASCADE,
                        created_at INTEGER NOT NULL,
                        PRIMARY KEY (user_id, alias_norm)
                    )
                    """
                )
            if version < 8:
                # Hevy/Strong import: every imported set, where a workout came from, and the jobs.
                we_cols = {
                    row["name"] for row in db.execute("PRAGMA table_info(workout_exercises)").fetchall()
                }
                if "sets_json" not in we_cols:
                    db.execute(
                        "ALTER TABLE workout_exercises ADD COLUMN sets_json TEXT NOT NULL DEFAULT '[]'"
                    )
                wl_cols = {row["name"] for row in db.execute("PRAGMA table_info(workout_logs)").fetchall()}
                for col, ddl in (
                    ("source", "source TEXT NOT NULL DEFAULT 'app'"),
                    ("import_id", "import_id TEXT"),
                ):
                    if col not in wl_cols:
                        db.execute(f"ALTER TABLE workout_logs ADD COLUMN {ddl}")
                alias_cols = {
                    row["name"] for row in db.execute("PRAGMA table_info(user_exercise_aliases)").fetchall()
                }
                if "import_id" not in alias_cols:  # set when an import's mapping taught the alias
                    db.execute("ALTER TABLE user_exercise_aliases ADD COLUMN import_id TEXT")
                db.execute(
                    "CREATE INDEX IF NOT EXISTS idx_workout_logs_import "
                    "ON workout_logs(user_id, import_id) WHERE import_id IS NOT NULL"
                )
                db.execute(
                    """
                    CREATE TABLE IF NOT EXISTS import_jobs (
                        id TEXT PRIMARY KEY,
                        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        format TEXT NOT NULL,
                        status TEXT NOT NULL,
                        payload_json TEXT,
                        summary_json TEXT NOT NULL DEFAULT '{}',
                        created_at INTEGER NOT NULL,
                        expires_at INTEGER NOT NULL
                    )
                    """
                )
                db.execute(
                    "CREATE INDEX IF NOT EXISTS idx_import_jobs_user ON import_jobs(user_id, created_at DESC)"
                )
            if version < 9:
                # Progress photos: metadata only, the files live in SHAPE_PHOTOS_DIR. `bytes` and
                # `sha256` describe the stored (sanitized) file.
                db.execute(
                    """
                    CREATE TABLE IF NOT EXISTS progress_photos (
                        id TEXT PRIMARY KEY,
                        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        angle TEXT NOT NULL CHECK (angle IN ('frente','lado','costas')),
                        taken_date TEXT NOT NULL,
                        mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/webp')),
                        bytes INTEGER NOT NULL,
                        width INTEGER NOT NULL,
                        height INTEGER NOT NULL,
                        sha256 TEXT NOT NULL,
                        created_at INTEGER NOT NULL
                    )
                    """
                )
                db.execute(
                    "CREATE INDEX IF NOT EXISTS idx_progress_photos_user_date "
                    "ON progress_photos(user_id, taken_date DESC, created_at DESC)"
                )
            if version < 10:
                # Plan links: an immutable snapshot, found by the HMAC of a 12-character code.
                db.execute(
                    """
                    CREATE TABLE IF NOT EXISTS plan_shares (
                        id TEXT PRIMARY KEY,
                        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        code_hash TEXT NOT NULL UNIQUE,
                        snapshot_json TEXT NOT NULL,
                        created_at INTEGER NOT NULL,
                        expires_at INTEGER NOT NULL,
                        revoked_at INTEGER,
                        import_count INTEGER NOT NULL DEFAULT 0
                    )
                    """
                )
                db.execute(
                    "CREATE INDEX IF NOT EXISTS idx_plan_shares_user ON plan_shares(user_id, created_at DESC)"
                )
            if version < 11:
                _migrate_league_feed(db)
            if version < 12:
                # Short league challenges (spec bloco 3, section 7). Progress is computed on read;
                # nothing here ever feeds the season score (D10).
                _migrate_league_feed(db)
                db.execute(
                    """
                    CREATE TABLE IF NOT EXISTS league_challenges (
                        id TEXT PRIMARY KEY,
                        league_id TEXT NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
                        created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        kind TEXT NOT NULL CHECK (kind IN ('workout_days', 'water_days')),
                        target INTEGER NOT NULL,
                        duration_days INTEGER NOT NULL CHECK (duration_days IN (7, 14, 30)),
                        start_date TEXT NOT NULL,
                        end_date TEXT NOT NULL,
                        created_at INTEGER NOT NULL,
                        cancelled_at INTEGER
                    )
                    """
                )
                db.execute(
                    "CREATE INDEX IF NOT EXISTS idx_league_challenges_league "
                    "ON league_challenges(league_id, end_date DESC)"
                )
                db.execute(
                    """
                    CREATE TABLE IF NOT EXISTS league_challenge_participants (
                        challenge_id TEXT NOT NULL REFERENCES league_challenges(id) ON DELETE CASCADE,
                        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                        joined_at INTEGER NOT NULL,
                        -- Private: the water goal frozen at entry. Never sent in any response.
                        water_goal_l REAL,
                        -- Soft leave, so that leaving and rejoining cannot lower the frozen goal.
                        left_at INTEGER,
                        PRIMARY KEY (challenge_id, user_id)
                    )
                    """
                )
                db.execute(
                    "CREATE INDEX IF NOT EXISTS idx_league_challenge_participants_user "
                    "ON league_challenge_participants(user_id)"
                )
                # The same dev database may hold the participants table without the R1 columns.
                lcp_cols = {
                    row["name"]
                    for row in db.execute("PRAGMA table_info(league_challenge_participants)").fetchall()
                }
                if "water_goal_l" not in lcp_cols:
                    db.execute("ALTER TABLE league_challenge_participants ADD COLUMN water_goal_l REAL")
                if "left_at" not in lcp_cols:
                    db.execute("ALTER TABLE league_challenge_participants ADD COLUMN left_at INTEGER")
            if version < 13:
                columns = {row["name"] for row in db.execute("PRAGMA table_info(workout_exercises)")}
                if "superset_with" not in columns:
                    db.execute("ALTER TABLE workout_exercises ADD COLUMN superset_with TEXT")
            if version < 14:
                columns = {row["name"] for row in db.execute("PRAGMA table_info(user_foods)")}
                if "barcode" not in columns:
                    db.execute("ALTER TABLE user_foods ADD COLUMN barcode TEXT")
                db.execute(
                    "CREATE UNIQUE INDEX IF NOT EXISTS idx_user_foods_barcode "
                    "ON user_foods(user_id, barcode) WHERE barcode IS NOT NULL"
                )
                columns = {row["name"] for row in db.execute("PRAGMA table_info(food_favorites)")}
                if "servings" not in columns:
                    db.execute(
                        "ALTER TABLE food_favorites ADD COLUMN servings INTEGER "
                        "CHECK (servings BETWEEN 1 AND 100)"
                    )
                if "fiber_g" not in columns:
                    db.execute("ALTER TABLE food_favorites ADD COLUMN fiber_g REAL")
            if version < 15:
                coaching.migrate(db)
                product_pilot.migrate(db)
            if version < SCHEMA_VERSION:
                db.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
            product_pilot.prune(db, int(time.time()))
            _prune_import_jobs(db, int(time.time()))  # no preview outlives its 24 h over a restart
            taco_count = db.execute("SELECT COUNT(*) FROM taco_foods").fetchone()[0]
            if taco_count == 0:
                taco_rows = _load_taco_rows()
                db.executemany(
                    """
                    INSERT OR IGNORE INTO taco_foods
                        (name, name_norm, base_unit, base_qty, kcal, protein_g, carbs_g, fat_g, fiber_g)
                    VALUES (?, ?, 'g', 100, ?, ?, ?, ?, ?)
                    """,
                    taco_rows,
                )
            _seed_shape_br(db)
            _seed_exercise_catalog(db)
        with suppress(OSError):
            os.chmod(self.path, 0o600)

    # ---- User management & Authentication ------------------------------------------------------

    def create_user(
        self,
        slug: str,
        display_name: str,
        secret: str,
        timezone: str = "America/Sao_Paulo",
        *,
        now: int | None = None,
    ) -> UserRecord:
        norm_slug = normalize_slug(slug)
        clean_name = display_name.strip()
        if not clean_name:
            raise ValueError("display_name must not be empty")
        try:
            ZoneInfo(timezone)
        except ZoneInfoNotFoundError:
            raise ValueError(f"invalid timezone: {timezone!r}") from None
        secret_hash = hash_secret(secret)
        ts = int(time.time()) if now is None else now
        user_id = uuid.uuid4().hex
        with self.connect(write=True) as db:
            db.execute(
                """
                INSERT INTO users (
                    id, slug, display_name, secret_hash, timezone, is_active, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, 1, ?, ?)
                """,
                (user_id, norm_slug, clean_name, secret_hash, timezone, ts, ts),
            )
            db.execute(
                "INSERT INTO profiles (user_id, updated_at) VALUES (?, ?)",
                (user_id, ts),
            )
        return UserRecord(
            id=user_id,
            slug=norm_slug,
            display_name=clean_name,
            timezone=timezone,
            is_active=True,
            created_at=ts,
            updated_at=ts,
        )

    def get_user_by_slug(self, slug: str) -> UserRecord | None:
        if not validate_slug(slug):
            return None
        norm = normalize_slug(slug)
        with self.connect() as db:
            row = db.execute(
                "SELECT id, slug, display_name, timezone, is_active, created_at, updated_at "
                "FROM users WHERE slug = ?",
                (norm,),
            ).fetchone()
            return self._row_to_user(row) if row else None

    def get_user_by_id(self, user_id: str) -> UserRecord | None:
        with self.connect() as db:
            row = db.execute(
                "SELECT id, slug, display_name, timezone, is_active, created_at, updated_at "
                "FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            return self._row_to_user(row) if row else None

    def rotate_user_secret(
        self,
        slug: str,
        new_secret: str,
        *,
        now: int | None = None,
        revoke_sessions: bool = True,
    ) -> UserRecord:
        norm = normalize_slug(slug)
        new_hash = hash_secret(new_secret)
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            row = db.execute("SELECT id FROM users WHERE slug = ?", (norm,)).fetchone()
            if row is None:
                raise KeyError(f"user not found: {norm}")
            db.execute(
                "UPDATE users SET secret_hash = ?, updated_at = ? WHERE id = ?",
                (new_hash, ts, row["id"]),
            )
            if revoke_sessions:
                db.execute("DELETE FROM sessions WHERE user_id = ?", (row["id"],))
            updated = db.execute(
                "SELECT id, slug, display_name, timezone, is_active, created_at, updated_at "
                "FROM users WHERE id = ?",
                (row["id"],),
            ).fetchone()
            return self._row_to_user(updated)

    def set_user_active(self, slug: str, is_active: bool, *, now: int | None = None) -> UserRecord:
        norm = normalize_slug(slug)
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            row = db.execute("SELECT id, is_active FROM users WHERE slug = ?", (norm,)).fetchone()
            if row is None:
                raise KeyError(f"user not found: {norm}")
            if is_active and not int(row["is_active"]):
                full_league = db.execute(
                    """
                    SELECT lm_self.league_id, COUNT(lm_other.user_id) AS active_count
                    FROM league_members lm_self
                    JOIN league_members lm_other ON lm_other.league_id = lm_self.league_id
                    JOIN users u_other ON u_other.id = lm_other.user_id
                    WHERE lm_self.user_id = ?
                      AND u_other.is_active = 1
                      AND lm_other.user_id != ?
                    GROUP BY lm_self.league_id
                    HAVING COUNT(lm_other.user_id) >= ?
                    LIMIT 1
                    """,
                    (row["id"], row["id"], LEAGUE_MAX_MEMBERS),
                ).fetchone()
                if full_league is not None:
                    raise ValueError(
                        f"cannot reactivate user {norm}: league {full_league['league_id']} "
                        f"already has {LEAGUE_MAX_MEMBERS} active members"
                    )
            db.execute(
                "UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?",
                (1 if is_active else 0, ts, row["id"]),
            )
            if not is_active:
                db.execute("DELETE FROM sessions WHERE user_id = ?", (row["id"],))
            updated = db.execute(
                "SELECT id, slug, display_name, timezone, is_active, created_at, updated_at "
                "FROM users WHERE id = ?",
                (row["id"],),
            ).fetchone()
            return self._row_to_user(updated)

    def list_users(self) -> list[UserRecord]:
        with self.connect() as db:
            rows = db.execute(
                "SELECT id, slug, display_name, timezone, is_active, created_at, updated_at "
                "FROM users ORDER BY created_at ASC, slug ASC"
            ).fetchall()
            return [self._row_to_user(r) for r in rows]

    @staticmethod
    def _row_to_user(row: sqlite3.Row) -> UserRecord:
        return UserRecord(
            id=row["id"],
            slug=row["slug"],
            display_name=row["display_name"],
            timezone=row["timezone"],
            is_active=bool(row["is_active"]),
            created_at=int(row["created_at"]),
            updated_at=int(row["updated_at"]),
        )

    def login(
        self,
        slug: str,
        code: str,
        ip_key: str | None = None,
        *,
        now: int | None = None,
        remember: bool = False,
    ) -> LoginResult:
        ts = int(time.time()) if now is None else now
        norm_slug = normalize_slug(slug) if validate_slug(slug) else None
        ip_h = hash_ip(ip_key, self._pepper) if (ip_key and ip_key.strip()) else None
        scope_limits: list[tuple[str, int]] = []
        if norm_slug is not None and ip_h is not None:
            # Never enforce a shared IP-only lockout across different slugs (NAT-safe).
            scope_limits.append((f"slug_ip:{norm_slug}:{ip_h}", self.login_limit))
            scope_limits.append((f"slug:{norm_slug}", self.login_slug_limit))
        elif norm_slug is not None:
            scope_limits.append((f"slug:{norm_slug}", self.login_limit))
        elif ip_h is not None:
            scope_limits.append((f"invalid_ip:{ip_h}", self.login_ip_limit))

        # Check rate limits first (before scrypt work) and prune old attempts.
        with self.connect(write=True) as db:
            cutoff = ts - self.login_window
            db.execute(LOGIN_SCOPE_PRUNE_SQL, (cutoff,))
            for scope, limit in scope_limits:
                count = db.execute(
                    "SELECT COUNT(*) FROM login_attempts WHERE scope_key = ?", (scope,)
                ).fetchone()[0]
                if count >= limit:
                    return LoginResult(ok=False, rate_limited=True)
            user_row = (
                db.execute(
                    "SELECT id, slug, display_name, secret_hash, timezone, is_active "
                    "FROM users WHERE slug = ?",
                    (norm_slug,),
                ).fetchone()
                if norm_slug is not None
                else None
            )

        verified_secret_hash = str(user_row["secret_hash"]) if user_row is not None else ""
        valid = (
            user_row is not None
            and bool(user_row["is_active"])
            and isinstance(code, str)
            and verify_secret(code, verified_secret_hash)
        )

        with self.connect(write=True) as db:
            # Re-check rate limits inside the write transaction to prevent concurrent bypasses.
            cutoff = ts - self.login_window
            db.execute(LOGIN_SCOPE_PRUNE_SQL, (cutoff,))
            for scope, limit in scope_limits:
                count = db.execute(
                    "SELECT COUNT(*) FROM login_attempts WHERE scope_key = ?", (scope,)
                ).fetchone()[0]
                if count >= limit:
                    return LoginResult(ok=False, rate_limited=True)

            if not valid or user_row is None:
                for scope, _limit in scope_limits:
                    db.execute(
                        "INSERT INTO login_attempts (scope_key, attempted_at) VALUES (?, ?)",
                        (scope, ts),
                    )
                return LoginResult(ok=False, rate_limited=False)

            # Re-read secret_hash & is_active inside BEGIN IMMEDIATE to prevent login race
            # against concurrent secret rotation or user deactivation.
            fresh_user = db.execute(
                "SELECT id, slug, display_name, secret_hash, timezone, is_active FROM users WHERE id = ?",
                (user_row["id"],),
            ).fetchone()
            if (
                fresh_user is None
                or int(fresh_user["is_active"]) != 1
                or not hmac.compare_digest(str(fresh_user["secret_hash"]), verified_secret_hash)
            ):
                return LoginResult(ok=False, rate_limited=False)

            token = secrets.token_urlsafe(32)
            token_hash = hash_session_token(token, self._pepper)
            db.execute("DELETE FROM sessions WHERE expires_at <= ?", (ts,))
            db.execute(
                "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
                (
                    token_hash,
                    fresh_user["id"],
                    ts + (REMEMBERED_SESSION_SECONDS if remember else self.session_seconds),
                    ts,
                ),
            )
            session_user = SessionUser(
                user_id=fresh_user["id"],
                slug=fresh_user["slug"],
                display_name=fresh_user["display_name"],
                timezone=fresh_user["timezone"],
            )
            return LoginResult(ok=True, rate_limited=False, token=token, user=session_user)

    def active_session(self, token: str, *, now: int | None = None) -> SessionUser | None:
        if not isinstance(token, str) or not token:
            return None
        return self.active_session_by_hash(self.session_token_hash(token), now=now)

    def active_session_by_hash(self, token_hash: str, *, now: int | None = None) -> SessionUser | None:
        """Recheck a server-side session without retaining the raw cookie for a delayed alert."""
        ts = int(time.time()) if now is None else now
        with self.connect() as db:
            product_pilot.prune_if_due(db, ts)
            row = db.execute(
                """
                SELECT u.id, u.slug, u.display_name, u.timezone
                FROM sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1
                """,
                (token_hash, ts),
            ).fetchone()
            if row is None:
                return None
            return SessionUser(
                user_id=row["id"],
                slug=row["slug"],
                display_name=row["display_name"],
                timezone=row["timezone"],
            )

    def logout(self, token: str) -> None:
        if not isinstance(token, str) or not token:
            return
        token_hash = hash_session_token(token, self._pepper)
        with self.connect(write=True) as db:
            db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))

    def session_token_hash(self, token: str) -> str:
        """Return the peppered hash under which *token* is stored in ``sessions``."""
        return hash_session_token(token, self._pepper)

    def create_session(self, user_id: str, *, now: int | None = None) -> str:
        """Create and persist a fresh web session token for an active user."""
        ts = int(time.time()) if now is None else now
        token = secrets.token_urlsafe(32)
        token_hash = hash_session_token(token, self._pepper)
        with self.connect(write=True) as db:
            row = db.execute("SELECT id, is_active FROM users WHERE id = ?", (user_id,)).fetchone()
            if row is None or int(row["is_active"]) != 1:
                raise KeyError(f"unknown or inactive user_id: {user_id}")
            db.execute("DELETE FROM sessions WHERE expires_at <= ?", (ts,))
            db.execute(
                "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
                (token_hash, user_id, ts + self.session_seconds, ts),
            )
        return token

    def change_user_password(
        self,
        user_id: str,
        current_password: str,
        new_password: str,
        keep_session_hash: str | None = None,
        *,
        current_session_hash: str | None = None,
        now: int | None = None,
    ) -> str | None:
        """Verify *current_password*, update password hash, and revoke other web sessions.

        When *keep_session_hash* is None (recommended), revokes all prior sessions and
        issues a fresh rotated session token in the same transaction, returning it.
        When *keep_session_hash* is provided, preserves only that session and returns None.

        When *current_session_hash* is provided (the session that authorized the request),
        it is re-validated inside ``BEGIN IMMEDIATE``; if a concurrent logout revoked it
        during the slow scrypt work, nothing is written and ``SessionRevokedError`` is raised.
        """
        if (
            not isinstance(new_password, str)
            or not PASSWORD_MIN_LEN <= len(new_password) <= PASSWORD_MAX_LEN
            or not new_password.strip()
        ):
            raise PasswordValidationError(
                f"new_password must be {PASSWORD_MIN_LEN}-{PASSWORD_MAX_LEN} non-whitespace characters"
            )
        if password_has_edge_whitespace(new_password):
            raise PasswordWhitespaceError(PASSWORD_WHITESPACE_MESSAGE)
        ts = int(time.time()) if now is None else now
        with self.connect() as db:
            user_row = db.execute(
                "SELECT id, secret_hash, is_active FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
        if (
            user_row is None
            or int(user_row["is_active"]) != 1
            or not isinstance(current_password, str)
            or not verify_secret(current_password, str(user_row["secret_hash"]))
        ):
            raise InvalidCredentialsError("invalid_credentials")

        verified_hash = str(user_row["secret_hash"])
        new_hash = hash_secret(new_password)
        rotated_token: str | None = None

        with self.connect(write=True) as db:
            fresh = db.execute(
                "SELECT id, secret_hash, is_active FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if (
                fresh is None
                or int(fresh["is_active"]) != 1
                or not hmac.compare_digest(str(fresh["secret_hash"]), verified_hash)
            ):
                raise InvalidCredentialsError("invalid_credentials")
            if current_session_hash is not None:
                live_session = db.execute(
                    "SELECT 1 FROM sessions WHERE token_hash = ? AND user_id = ? AND expires_at > ?",
                    (current_session_hash, user_id, ts),
                ).fetchone()
                if live_session is None:
                    raise SessionRevokedError("session_revoked")
            db.execute(
                "UPDATE users SET secret_hash = ?, updated_at = ? WHERE id = ?",
                (new_hash, ts, user_id),
            )
            if isinstance(keep_session_hash, str) and keep_session_hash:
                db.execute(
                    "DELETE FROM sessions WHERE user_id = ? AND token_hash != ?",
                    (user_id, keep_session_hash),
                )
            else:
                db.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
                db.execute("DELETE FROM sessions WHERE expires_at <= ?", (ts,))
                rotated_token = secrets.token_urlsafe(32)
                rotated_hash = hash_session_token(rotated_token, self._pepper)
                db.execute(
                    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
                    (rotated_hash, user_id, ts + self.session_seconds, ts),
                )
        return rotated_token

    # ---- Closed Beta Invites (Level 1) ---------------------------------------------------------

    @staticmethod
    def _row_to_beta_invite(row: sqlite3.Row, ts: int) -> dict[str, Any]:
        max_uses = int(row["max_uses"])
        uses_count = int(row["uses_count"])
        expires_at = int(row["expires_at"]) if row["expires_at"] is not None else None
        revoked_at = int(row["revoked_at"]) if row["revoked_at"] is not None else None
        active = revoked_at is None and (expires_at is None or expires_at > ts) and uses_count < max_uses
        return {
            "id": str(row["id"]),
            "codePrefix": str(row["code_prefix"]),
            "note": str(row["note"]),
            "maxUses": max_uses,
            "usesCount": uses_count,
            "createdAt": int(row["created_at"]),
            "expiresAt": expires_at,
            "revokedAt": revoked_at,
            "active": active,
        }

    def create_beta_invite(
        self,
        max_uses: int = 1,
        expires_in_days: int | None = 7,
        note: str = "",
        custom_code: str | None = None,
        *,
        now: int | None = None,
    ) -> tuple[str, dict[str, Any]]:
        """Create a closed-beta invite code, storing only its HMAC-SHA256 hash and safe prefix."""
        if type(max_uses) is not int or not 1 <= max_uses <= BETA_INVITE_MAX_USES_LIMIT:
            raise BetaInviteError(
                f"max_uses must be an integer between 1 and {BETA_INVITE_MAX_USES_LIMIT}",
                code="invalid_invite_params",
            )
        ts = int(time.time()) if now is None else now
        expires_at: int | None = None
        if expires_in_days is not None:
            if type(expires_in_days) is not int or not 1 <= expires_in_days <= 3650:
                raise BetaInviteError(
                    "expires_in_days must be None or an integer between 1 and 3650",
                    code="invalid_invite_params",
                )
            expires_at = ts + expires_in_days * 86400
        if not isinstance(note, str):
            raise BetaInviteError("note must be a string", code="invalid_invite_params")
        clean_note = note.strip()
        if len(clean_note) > BETA_INVITE_NOTE_MAX_LEN or (clean_note and not clean_note.isprintable()):
            raise BetaInviteError(
                f"note must be up to {BETA_INVITE_NOTE_MAX_LEN} printable characters",
                code="invalid_invite_params",
            )

        candidates: list[str] = []
        if custom_code is not None:
            if not isinstance(custom_code, str):
                raise BetaInviteError("custom_code must be a string", code="invalid_invite_params")
            normalized = custom_code.strip().upper()
            if not BETA_INVITE_CUSTOM_RE.fullmatch(normalized):
                raise BetaInviteError(
                    "custom_code must be 10-32 chars matching [A-Z0-9_-]",
                    code="invalid_invite_params",
                )
            candidates.append(normalized)
        else:
            for _ in range(5):
                suffix = "".join(secrets.choice(BETA_INVITE_ALPHABET) for _ in range(BETA_INVITE_RANDOM_LEN))
                candidates.append(f"{BETA_INVITE_PREFIX}{suffix}")

        prefix_len = (
            BETA_INVITE_CUSTOM_PREFIX_LEN if custom_code is not None else BETA_INVITE_GENERATED_PREFIX_LEN
        )
        invite_id = str(uuid.uuid4())
        with self.connect(write=True) as db:
            for raw_code in candidates:
                code_hash = hash_session_token(raw_code, self._pepper)
                code_prefix = raw_code[:prefix_len]
                try:
                    db.execute(
                        """
                        INSERT INTO beta_invites (
                            id, code_prefix, code_hash, note, max_uses, uses_count,
                            created_at, expires_at, revoked_at
                        )
                        VALUES (?, ?, ?, ?, ?, 0, ?, ?, NULL)
                        """,
                        (invite_id, code_prefix, code_hash, clean_note, max_uses, ts, expires_at),
                    )
                except sqlite3.IntegrityError:
                    if custom_code is not None:
                        raise BetaInviteError("invite code already exists", code="invite_exists") from None
                    continue
                row = db.execute(
                    """
                    SELECT id, code_prefix, note, max_uses, uses_count,
                           created_at, expires_at, revoked_at
                    FROM beta_invites
                    WHERE id = ?
                    """,
                    (invite_id,),
                ).fetchone()
                return raw_code, self._row_to_beta_invite(row, ts)

        raise RuntimeError("failed to generate unique beta invite code")

    def list_beta_invites(
        self,
        include_inactive: bool = False,
        *,
        now: int | None = None,
    ) -> list[dict[str, Any]]:
        """List beta invite metadata (never includes code_hash)."""
        ts = int(time.time()) if now is None else now
        with self.connect() as db:
            if include_inactive:
                rows = db.execute(
                    """
                    SELECT id, code_prefix, note, max_uses, uses_count,
                           created_at, expires_at, revoked_at
                    FROM beta_invites
                    ORDER BY created_at DESC, rowid DESC
                    """
                ).fetchall()
            else:
                rows = db.execute(
                    """
                    SELECT id, code_prefix, note, max_uses, uses_count,
                           created_at, expires_at, revoked_at
                    FROM beta_invites
                    WHERE revoked_at IS NULL
                      AND (expires_at IS NULL OR expires_at > ?)
                      AND uses_count < max_uses
                    ORDER BY created_at DESC, rowid DESC
                    """,
                    (ts,),
                ).fetchall()
        return [self._row_to_beta_invite(r, ts) for r in rows]

    def revoke_beta_invite(self, invite_id: str, *, now: int | None = None) -> bool:
        """Mark a beta invite as revoked. Returns True if an active invite was revoked."""
        if not isinstance(invite_id, str) or not invite_id.strip():
            return False
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            cur = db.execute(
                "UPDATE beta_invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
                (ts, invite_id.strip()),
            )
            return cur.rowcount > 0

    def signup_session_seconds(self, remember: bool) -> int:
        return REMEMBERED_SESSION_SECONDS if remember else self.session_seconds

    def redeem_beta_invite_and_create_user(
        self,
        invite_code: str,
        slug: str,
        display_name: str,
        password: str,
        tz: str = "America/Sao_Paulo",
        *,
        now: int | None = None,
        remember: bool = False,
    ) -> tuple[UserRecord, str]:
        """Atomically redeem a beta invite, create the user and its first web session.

        Everything (user, profile, ``uses_count`` and the session row) is written inside one
        ``BEGIN IMMEDIATE`` transaction: if any step fails, nothing is persisted. Returns the
        new user record and the raw session token.

        Always validates the invite before checking slug availability so uninvited callers
        cannot enumerate existing user slugs.
        """
        if not isinstance(invite_code, str):
            raise BetaInviteError("invalid or unavailable beta invite", code="invalid_invite")
        norm_code = invite_code.strip().upper()
        if not norm_code or len(norm_code) > 64:
            raise BetaInviteError("invalid or unavailable beta invite", code="invalid_invite")

        ts = int(time.time()) if now is None else now
        code_hash = hash_session_token(norm_code, self._pepper)

        with self.connect(write=True) as db:
            invite = db.execute(
                """
                SELECT id, code_hash, max_uses, uses_count, expires_at, revoked_at
                FROM beta_invites
                WHERE code_hash = ?
                """,
                (code_hash,),
            ).fetchone()
            if (
                invite is None
                or not hmac.compare_digest(str(invite["code_hash"]), code_hash)
                or invite["revoked_at"] is not None
                or (invite["expires_at"] is not None and int(invite["expires_at"]) <= ts)
                or int(invite["uses_count"]) >= int(invite["max_uses"])
            ):
                raise BetaInviteError("invalid or unavailable beta invite", code="invalid_invite")

            try:
                norm_slug = normalize_slug(slug)
            except ValueError as exc:
                raise BetaInviteError(str(exc), code="invalid_signup") from None

            if not isinstance(display_name, str):
                raise BetaInviteError("display_name must be a string", code="invalid_signup")
            clean_name = display_name.strip()
            if not 1 <= len(clean_name) <= 48 or not clean_name.isprintable():
                raise BetaInviteError(
                    "display_name must be 1-48 printable characters",
                    code="invalid_signup",
                )

            if (
                not isinstance(password, str)
                or not PASSWORD_MIN_LEN <= len(password) <= PASSWORD_MAX_LEN
                or not password.strip()
            ):
                raise BetaInviteError(
                    f"password must be {PASSWORD_MIN_LEN}-{PASSWORD_MAX_LEN} non-whitespace characters",
                    code="invalid_signup",
                )
            if password_has_edge_whitespace(password):
                raise BetaInviteError(PASSWORD_WHITESPACE_MESSAGE, code="password_whitespace")

            try:
                ZoneInfo(tz)
            except ZoneInfoNotFoundError:
                raise BetaInviteError(f"invalid timezone: {tz!r}", code="invalid_signup") from None

            existing = db.execute("SELECT 1 FROM users WHERE slug = ?", (norm_slug,)).fetchone()
            if existing is not None:
                raise BetaInviteError("slug already taken", code="slug_taken")

            secret_hash = hash_secret(password)
            user_id = uuid.uuid4().hex
            db.execute(
                """
                INSERT INTO users (
                    id, slug, display_name, secret_hash, timezone, is_active, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, 1, ?, ?)
                """,
                (user_id, norm_slug, clean_name, secret_hash, tz, ts, ts),
            )
            db.execute(
                "INSERT INTO profiles (user_id, updated_at) VALUES (?, ?)",
                (user_id, ts),
            )
            cur = db.execute(
                "UPDATE beta_invites SET uses_count = uses_count + 1 WHERE id = ? AND uses_count < max_uses",
                (invite["id"],),
            )
            if cur.rowcount != 1:
                raise BetaInviteError("invalid or unavailable beta invite", code="invalid_invite")

            token = secrets.token_urlsafe(32)
            expires_at = ts + self.signup_session_seconds(remember)
            db.execute("DELETE FROM sessions WHERE expires_at <= ?", (ts,))
            db.execute(
                "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)",
                (hash_session_token(token, self._pepper), user_id, expires_at, ts),
            )

        record = UserRecord(
            id=user_id,
            slug=norm_slug,
            display_name=clean_name,
            timezone=tz,
            is_active=True,
            created_at=ts,
            updated_at=ts,
        )
        return record, token

    # ---- Catalog & Exercise History ------------------------------------------------------------

    def get_catalog(
        self,
        user_id: str,
        *,
        include_nutrition: bool = False,
        today: date | None = None,
    ) -> dict[str, Any]:
        with self.connect() as db:
            user = db.execute(
                "SELECT id, display_name, timezone FROM users WHERE id = ?", (user_id,)
            ).fetchone()
            if user is None:
                raise KeyError(f"unknown user_id: {user_id}")
            tz_name = user["timezone"]
            today_date = _today_for_tz(tz_name, today)
            today_str = today_date.isoformat()

            # Active training plan
            plan_row = db.execute(
                "SELECT id FROM training_plans WHERE user_id = ? AND is_active = 1 "
                "ORDER BY created_at DESC LIMIT 1",
                (user_id,),
            ).fetchone()
            sessions: list[str] = []
            plan_rows_raw: list[sqlite3.Row] = []
            if plan_row is not None:
                sessions = [
                    r["name"]
                    for r in db.execute(
                        "SELECT name FROM plan_sessions WHERE plan_id = ? ORDER BY position ASC, id ASC",
                        (plan_row["id"],),
                    ).fetchall()
                ]
                plan_rows_raw = db.execute(
                    """
                    SELECT session_name, exercise_name, muscle_group,
                           work_sets, reps_min, reps_max, rir_max, rest_s, alternative, prescription
                    FROM plan_exercises
                    WHERE plan_id = ? AND active = 1
                    ORDER BY position ASC, id ASC
                    """,
                    (plan_row["id"],),
                ).fetchall()

            # Latest work sets per exercise_norm for this user (active workouts only)
            last_work_by_norm: dict[str, dict[str, Any]] = {}
            we_rows = db.execute(
                """
                SELECT we.exercise_norm, we.work_json, wl.workout_date, wl.session_name
                FROM workout_exercises we
                JOIN workout_logs wl ON wl.id = we.workout_log_id
                WHERE wl.user_id = ? AND wl.undone_at IS NULL AND wl.workout_date <= ?
                  AND we.work_json != '[]'
                ORDER BY wl.workout_date DESC, wl.source LIKE 'import%' ASC, wl.id DESC, we.id DESC
                """,
                (user_id, today_str),
            ).fetchall()
            for r in we_rows:
                norm = r["exercise_norm"]
                if norm not in last_work_by_norm:
                    work = json.loads(r["work_json"])
                    last_work_by_norm[norm] = {
                        "date": r["workout_date"],
                        "session": r["session_name"],
                        "work": work,
                        "text": format_sets_text(work),
                    }

            # Build plan entries
            plan_items: list[dict[str, Any]] = []
            plan_group_by_norm: dict[str, str] = {}
            for r in plan_rows_raw:
                ex_name = r["exercise_name"]
                ex_key = exercise_norm(ex_name)
                if r["muscle_group"]:
                    plan_group_by_norm.setdefault(ex_key, r["muscle_group"])
                presc = r["prescription"]
                if presc is None:
                    presc = format_prescription(
                        r["work_sets"],
                        r["reps_min"],
                        r["reps_max"],
                        r["rir_max"],
                        r["rest_s"],
                        r["alternative"],
                    )
                plan_items.append(
                    {
                        "session": r["session_name"],
                        "exercise": ex_name,
                        "group": r["muscle_group"] or None,
                        "prescription": presc or None,
                        "lastWork": last_work_by_norm.get(ex_key),
                    }
                )

            # Known exercises: global + user custom + plan exercises
            ex_map: dict[str, tuple[str, str]] = {}
            cat_ex_rows = db.execute(
                """
                SELECT name, name_norm, muscle_group, user_id, source
                FROM exercises_catalog
                WHERE user_id IS NULL OR user_id = ?
                ORDER BY CASE WHEN user_id IS NULL THEN 0 ELSE 1 END ASC, id ASC
                """,
                (user_id,),
            ).fetchall()
            for r in cat_ex_rows:
                ex_map[r["name_norm"]] = (r["name"], r["muscle_group"] or "")
            for r in plan_rows_raw:
                norm = exercise_norm(r["exercise_name"])
                if norm not in ex_map:
                    ex_map[norm] = (r["exercise_name"], r["muscle_group"] or "")
                elif not ex_map[norm][1] and r["muscle_group"]:
                    ex_map[norm] = (ex_map[norm][0], r["muscle_group"])
            # The page's list travels inside a Telegram URL: the packaged catalog only enters it
            # through the plan or the history (the full list has its own endpoint).
            history_norms = [
                r["exercise_norm"]
                for r in db.execute(
                    """
                    SELECT we.exercise_norm
                    FROM workout_exercises we
                    JOIN workout_logs wl ON wl.id = we.workout_log_id
                    WHERE wl.user_id = ? AND wl.undone_at IS NULL
                    GROUP BY we.exercise_norm
                    ORDER BY MAX(wl.workout_date) DESC, MAX(wl.id) DESC
                    """,
                    (user_id,),
                ).fetchall()
            ]
            wanted = dict.fromkeys(
                [
                    *(exercise_norm(r["exercise_name"]) for r in plan_rows_raw),
                    *(r["name_norm"] for r in cat_ex_rows if r["user_id"] is not None),
                    *history_norms,
                    *(r["name_norm"] for r in cat_ex_rows if r["source"] != "shape"),
                ]
            )
            listed = set([n for n in wanted if n in ex_map][:CATALOG_EXERCISES_MAX])
            exercises_list = [
                {"name": name, "group": grp} for key, (name, grp) in ex_map.items() if key in listed
            ]

            # nextSession from latest concluded workout
            next_session: str | None = None
            if sessions:
                last_concluded = db.execute(
                    """
                    SELECT session_name
                    FROM workout_logs
                    WHERE user_id = ? AND complete = 1 AND undone_at IS NULL
                      AND source NOT LIKE 'import%'
                    ORDER BY workout_date DESC, id DESC
                    LIMIT 1
                    """,
                    (user_id,),
                ).fetchone()
                if last_concluded is None:
                    next_session = sessions[0]
                else:
                    last_norm = exercise_norm(last_concluded["session_name"])
                    norm_sessions = [exercise_norm(s) for s in sessions]
                    if last_norm in norm_sessions:
                        idx = norm_sessions.index(last_norm)
                        next_session = sessions[(idx + 1) % len(sessions)]
                    else:
                        next_session = sessions[0]

            # weeklySessions: 4 Monday-based weeks ending with current week
            monday = today_date - timedelta(days=today_date.weekday())
            ws_start = monday - timedelta(days=21)
            ws_counts = [0, 0, 0, 0]
            concluded_rows = db.execute(
                """
                SELECT workout_date
                FROM workout_logs
                WHERE user_id = ? AND complete = 1 AND undone_at IS NULL
                  AND workout_date >= ? AND workout_date <= ?
                """,
                (user_id, ws_start.isoformat(), today_str),
            ).fetchall()
            for r in concluded_rows:
                wdate = date.fromisoformat(r["workout_date"])
                week_idx = (wdate - ws_start).days // 7
                if 0 <= week_idx < 4:
                    ws_counts[week_idx] += 1

            # recentGroups: last 7 days inclusive (today - 6 days .. today)
            recent_start = (today_date - timedelta(days=RECENT_GROUP_DAYS - 1)).isoformat()
            recent_rows = db.execute(
                """
                SELECT we.exercise_norm, we.muscle_group, we.work_sets_count
                FROM workout_exercises we
                JOIN workout_logs wl ON wl.id = we.workout_log_id
                WHERE wl.user_id = ? AND wl.undone_at IS NULL
                  AND wl.workout_date >= ? AND wl.workout_date <= ?
                """,
                (user_id, recent_start, today_str),
            ).fetchall()
            library = _exercise_library(db, user_id)
            group_sets: dict[str, float] = {}
            for r in recent_rows:
                sets = int(r["work_sets_count"] or 0)
                if sets <= 0:
                    continue
                grp = (
                    r["muscle_group"]
                    or (ex_map.get(r["exercise_norm"]) or ("", ""))[1]
                    or plan_group_by_norm.get(r["exercise_norm"], "")
                )
                if grp:
                    group_sets[grp] = group_sets.get(grp, 0) + sets
                known = library.get(r["exercise_norm"])
                for other in known["secondary"] if known else ():
                    if other != (normalize_muscle_group(grp) or grp):
                        group_sets[other] = group_sets.get(other, 0) + sets * SECONDARY_SET_WEIGHT
            recent_groups = [
                {"group": grp, "sets": int(sets) if sets == int(sets) else sets}
                for grp, sets in sorted(group_sets.items(), key=lambda kv: (-kv[1], kv[0]))
            ]

            raw_result: dict[str, Any] = {
                "today": today_str,
                "timezone": tz_name,
                "client": {"name": user["display_name"]},
                "nextSession": next_session,
                "sessions": sessions,
                "weeklySessions": ws_counts,
                "recentGroups": recent_groups,
                "exercises": exercises_list,
                "plan": plan_items,
            }

            barcodes: dict[str, str] = {}
            recipes: dict[str, dict[str, float]] = {}
            if include_nutrition:
                # Build food names & foodTable (TACO + user_foods, deduplicated by food_norm)
                taco_rows = db.execute(
                    "SELECT name, name_norm, base_unit, base_qty, kcal, protein_g, carbs_g, fat_g, "
                    "aliases, portions_json "
                    "FROM taco_foods ORDER BY id ASC"
                ).fetchall()
                user_food_rows = db.execute(
                    "SELECT name, name_norm, base_unit, base_qty, kcal, protein_g, carbs_g, fat_g, "
                    "household_unit, per_household, barcode "
                    "FROM user_foods WHERE user_id = ? ORDER BY id ASC",
                    (user_id,),
                ).fetchall()
                user_by_norm = {r["name_norm"]: r for r in user_food_rows}
                barcodes = {r["barcode"]: r["name"] for r in user_food_rows if r["barcode"]}
                foods_names: list[str] = []
                food_table: list[list[Any]] = []
                food_extras: list[list[Any]] = []
                seen_food_norms: set[str] = set()
                for r in taco_rows:
                    fn = r["name_norm"]
                    seen_food_norms.add(fn)
                    if fn in user_by_norm:
                        uf = user_by_norm[fn]
                        foods_names.append(uf["name"])
                        food_table.append(
                            [
                                uf["name"],
                                uf["base_unit"],
                                uf["base_qty"],
                                uf["kcal"],
                                uf["protein_g"],
                                uf["carbs_g"],
                                uf["fat_g"],
                                uf["household_unit"],
                                uf["per_household"],
                            ]
                        )
                    else:
                        foods_names.append(r["name"])
                        extra = _food_extra(r["name"], r["aliases"], r["portions_json"])
                        if extra is not None:
                            food_extras.append(extra)
                        food_table.append(
                            [
                                r["name"],
                                r["base_unit"],
                                r["base_qty"],
                                r["kcal"],
                                r["protein_g"],
                                r["carbs_g"],
                                r["fat_g"],
                                None,
                                None,
                            ]
                        )
                for r in user_food_rows:
                    if r["name_norm"] in seen_food_norms:
                        continue
                    foods_names.append(r["name"])
                    food_table.append(
                        [
                            r["name"],
                            r["base_unit"],
                            r["base_qty"],
                            r["kcal"],
                            r["protein_g"],
                            r["carbs_g"],
                            r["fat_g"],
                            r["household_unit"],
                            r["per_household"],
                        ]
                    )

                fav_rows = db.execute(
                    "SELECT name, servings, kcal, protein_g, carbs_g, fat_g, fiber_g "
                    "FROM food_favorites WHERE user_id = ? ORDER BY id ASC",
                    (user_id,),
                ).fetchall()
                fav_names = [r["name"] for r in fav_rows]
                # Provide per-serving totals only. Ingredients stay in the dedicated editor.
                nutrient_names = ("kcal", "protein", "carbs", "fat", "fiber")
                recipes = {
                    r["name"]: dict(zip(nutrient_names, _favorite_portions(r, 1), strict=True))
                    for r in fav_rows
                    if r["servings"] is not None
                }

                # Active goal for today
                goal_row = db.execute(
                    """
                    SELECT kcal, protein_g, carbs_g, fat_g, water_l
                    FROM user_goals
                    WHERE user_id = ? AND start_date <= ?
                    ORDER BY start_date DESC, created_at DESC, rowid DESC
                    LIMIT 1
                    """,
                    (user_id, today_str),
                ).fetchone()
                if goal_row is not None:
                    raw_result["phase"] = {
                        "goal": {
                            "kcal": goal_row["kcal"],
                            "protein": goal_row["protein_g"],
                            "carbs": goal_row["carbs_g"],
                            "fat": goal_row["fat_g"],
                            "waterL": goal_row["water_l"],
                        }
                    }

                # Today's meal totals
                meal_tot = db.execute(
                    """
                    SELECT COALESCE(SUM(kcal), 0) AS kcal,
                           COALESCE(SUM(protein_g), 0) AS protein,
                           COALESCE(SUM(carbs_g), 0) AS carbs,
                           COALESCE(SUM(fat_g), 0) AS fat,
                           COUNT(*) AS cnt
                    FROM meal_logs
                    WHERE user_id = ? AND meal_date = ?
                    """,
                    (user_id, today_str),
                ).fetchone()
                if meal_tot["cnt"] > 0:
                    raw_result["todayTotals"] = {
                        "kcal": meal_tot["kcal"],
                        "protein": meal_tot["protein"],
                        "carbs": meal_tot["carbs"],
                        "fat": meal_tot["fat"],
                    }

                # Today's water (ordered by created_at, rowid)
                water_total = self._compute_day_water(db, user_id, today_str)
                raw_result["todayDiary"] = {"waterL": water_total}

                raw_result["foods"] = foods_names
                raw_result["foodTable"] = food_table
                raw_result["foodExtras"] = food_extras
                raw_result["favorites"] = fav_names
                raw_result["meals"] = list(DEFAULT_MEALS)
                raw_result["units"] = list(DEFAULT_UNITS)

        allowed = NUTRITION_CATALOG_KEYS if include_nutrition else WORKOUT_CATALOG_KEYS
        compact = catalog_v1(raw_result, inline_foods=include_nutrition)
        result = {k: v for k, v in compact.items() if k in allowed}
        if barcodes:
            result["foodBarcodes"] = barcodes
        if recipes:
            result["recipeMacros"] = recipes
        return result

    @staticmethod
    def _compute_day_water(db: sqlite3.Connection, user_id: str, day_str: str) -> float:
        rows = db.execute(
            """
            SELECT mode, amount_l
            FROM water_logs
            WHERE user_id = ? AND log_date = ?
            ORDER BY created_at ASC, rowid ASC
            """,
            (user_id, day_str),
        ).fetchall()
        total = 0.0
        for r in rows:
            if r["mode"] == "set":
                total = float(r["amount_l"])
            else:
                total += float(r["amount_l"])
        return round(total, 2)

    def exercise_history(self, user_id: str, name: str, limit: int = 5) -> dict[str, Any] | None:
        norm = exercise_norm(name)
        with self.connect() as db:
            # Resolve canonical name: user catalog -> global catalog -> plan -> history
            canonical: str | None = None
            row = db.execute(
                """
                SELECT name FROM exercises_catalog
                WHERE name_norm = ? AND (user_id = ? OR user_id IS NULL)
                ORDER BY CASE WHEN user_id IS NOT NULL THEN 0 ELSE 1 END ASC
                LIMIT 1
                """,
                (norm, user_id),
            ).fetchone()
            if row is not None:
                canonical = row["name"]

            if canonical is None:
                plan_ex = db.execute(
                    """
                    SELECT pe.exercise_name
                    FROM plan_exercises pe
                    JOIN training_plans tp ON tp.id = pe.plan_id
                    WHERE tp.user_id = ?
                    ORDER BY tp.is_active DESC, tp.created_at DESC, pe.id ASC
                    """,
                    (user_id,),
                ).fetchall()
                for pe in plan_ex:
                    if exercise_norm(pe["exercise_name"]) == norm:
                        canonical = pe["exercise_name"]
                        break

            hist_rows = db.execute(
                """
                SELECT wl.workout_date, wl.source, we.exercise_name, we.work_json, we.superset_with
                FROM workout_exercises we
                JOIN workout_logs wl ON wl.id = we.workout_log_id
                WHERE wl.user_id = ? AND wl.undone_at IS NULL AND we.exercise_norm = ?
                  AND we.work_json != '[]'
                ORDER BY wl.workout_date DESC, wl.source LIKE 'import%' ASC, wl.id DESC
                LIMIT ?
                """,
                (user_id, norm, limit),
            ).fetchall()

            if canonical is None:
                if not hist_rows:
                    return None
                canonical = hist_rows[0]["exercise_name"]

            sessions: list[dict[str, Any]] = []
            for r in hist_rows:
                raw_work = json.loads(r["work_json"])
                work = [
                    {
                        "kg": w.get("kg"),
                        "reps": w.get("reps"),
                        "rir": w.get("rir"),
                        **({"type": w["type"]} if "type" in w else {}),
                    }
                    for w in raw_work
                ]
                session: dict[str, Any] = {"date": r["workout_date"], "work": work}
                if r["superset_with"]:
                    session["supersetWith"] = r["superset_with"]
                if r["source"].startswith("import"):
                    session["source"] = r["source"]
                sessions.append(session)
            return {"name": canonical, "sessions": sessions}

    def progression_inputs(
        self, user_id: str, *, history_days: int, today: date | None = None
    ) -> dict[str, Any]:
        """Read-only inputs of `agent.progression.suggest` for the active plan.

        `history[exercise_norm]` has one entry per date with a workout that was not undone, newest
        first; two sends on the same date are one session, in the order they were logged.
        `equipment[exercise_norm]` comes from the catalog, for plan names it recognizes (name or
        alias); the others are absent.
        """
        with self.connect() as db:
            user = db.execute("SELECT timezone FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None:
                raise KeyError(f"unknown user_id: {user_id}")
            today_date = _today_for_tz(user["timezone"], today)

            prescriptions: dict[tuple[str, str], dict[str, Any]] = {}
            for r in db.execute(
                """
                SELECT pe.session_name, pe.exercise_name, pe.reps_min, pe.reps_max, pe.rir_max
                FROM plan_exercises pe
                WHERE pe.active = 1 AND pe.plan_id = (
                    SELECT id FROM training_plans WHERE user_id = ? AND is_active = 1
                    ORDER BY created_at DESC LIMIT 1
                )
                ORDER BY pe.position ASC, pe.id ASC
                """,
                (user_id,),
            ):
                prescriptions.setdefault(
                    (r["session_name"], exercise_norm(r["exercise_name"])),
                    {k: r[k] for k in ("reps_min", "reps_max", "rir_max")},
                )

            library = _exercise_library(db, user_id)
            entries = [
                ExerciseEntry(item["name"], norm, item["equipment"], frozenset(item["aliases"]), item["ids"])
                for norm, item in library.items()
            ]
            user_aliases = {
                r["alias_norm"]: int(r["exercise_id"])
                for r in db.execute(
                    "SELECT alias_norm, exercise_id FROM user_exercise_aliases WHERE user_id = ?",
                    (user_id,),
                )
            }
            equipment: dict[str, str] = {}
            for _, norm in prescriptions:
                match = match_name(norm, entries, user_aliases)
                if match.name and (found := library[exercise_norm(match.name)]["equipment"]):
                    equipment[norm] = found

            by_date: dict[str, dict[str, dict[str, Any]]] = {}
            for r in db.execute(
                """
                SELECT we.exercise_norm, we.pain, wl.workout_date, wl.source,
                       CASE WHEN wl.source LIKE 'import%' AND we.sets_json != '[]'
                            THEN we.sets_json ELSE we.work_json END AS progression_sets
                FROM workout_exercises we
                JOIN workout_logs wl ON wl.id = we.workout_log_id
                WHERE wl.user_id = ? AND wl.undone_at IS NULL AND we.work_json != '[]'
                  AND wl.workout_date >= ? AND wl.workout_date <= ?
                ORDER BY wl.workout_date DESC, wl.source LIKE 'import%' ASC, wl.id ASC,
                         we.position ASC, we.id ASC
                """,
                (
                    user_id,
                    (today_date - timedelta(days=history_days)).isoformat(),
                    today_date.isoformat(),
                ),
            ):
                entry = by_date.setdefault(r["exercise_norm"], {}).setdefault(
                    r["workout_date"],
                    {"date": r["workout_date"], "work": [], "pain": 0, "source": r["source"]},
                )
                # App rows come first: an imported copy of the same day adds nothing.
                if r["source"].startswith("import") and not entry["source"].startswith("import"):
                    continue
                # Imported work_json is a two-set e1RM summary. The heaviest set can be
                # absent, so let progression select it from the full import in original order.
                entry["work"].extend(json.loads(r["progression_sets"]))
                entry["pain"] = max(entry["pain"], r["pain"] or 0)

        return {
            "today": today_date,
            "prescriptions": prescriptions,
            "equipment": equipment,
            "history": {norm: list(days.values()) for norm, days in by_date.items()},
        }

    # ---- Workouts ------------------------------------------------------------------------------

    def upsert_workout(
        self,
        user_id: str,
        submission_id: str,
        digest: str,
        payload: dict[str, Any],
        *,
        now: int | None = None,
    ) -> WriteReceipt:
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            existing = db.execute(
                """
                SELECT digest, status FROM idempotency_receipts
                WHERE user_id = ? AND kind = 'workout' AND submission_id = ?
                """,
                (user_id, submission_id),
            ).fetchone()
            if existing is not None:
                if existing["digest"] != digest:
                    return WriteReceipt(status=existing["status"], matches=False, replayed=False)
                return WriteReceipt(status=existing["status"], matches=True, replayed=True)

            cur = db.execute(
                """
                INSERT INTO workout_logs
                    (user_id, submission_id, workout_date, session_name, complete, undone_at, created_at)
                VALUES (?, ?, ?, ?, ?, NULL, ?)
                """,
                (
                    user_id,
                    submission_id,
                    payload["date"],
                    payload["session"],
                    1 if payload.get("complete") else 0,
                    ts,
                ),
            )
            log_id = cur.lastrowid

            grp_by_norm = _muscle_group_by_norm(db, user_id)

            for pos, ex in enumerate(payload.get("exercises") or []):
                ex_name = ex["name"]
                ex_norm = exercise_norm(ex_name)
                work = ex.get("work") or []
                best_kg, best_e1rm, work_sets_count = compute_work_metrics(work)
                grp = grp_by_norm.get(ex_norm, "")
                db.execute(
                    """
                    INSERT INTO workout_exercises (
                        workout_log_id, position, exercise_name, exercise_norm, muscle_group,
                        warmup_json, feeder_json, work_json,
                        best_kg, best_e1rm, work_sets_count, pain, note, equipment, superset_with
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        log_id,
                        pos,
                        ex_name,
                        ex_norm,
                        grp,
                        json.dumps(ex["warmup"], ensure_ascii=False)
                        if ex.get("warmup") is not None
                        else None,
                        json.dumps(ex["feeder"], ensure_ascii=False)
                        if ex.get("feeder") is not None
                        else None,
                        json.dumps(work, ensure_ascii=False),
                        best_kg,
                        best_e1rm,
                        work_sets_count,
                        ex.get("pain"),
                        ex.get("note"),
                        ex.get("equipment"),
                        ex.get("supersetWith"),
                    ),
                )

            db.execute(
                """
                INSERT INTO idempotency_receipts
                    (user_id, kind, submission_id, digest, status, response_json, created_at)
                VALUES (?, 'workout', ?, ?, 'saved', NULL, ?)
                """,
                (user_id, submission_id, digest, ts),
            )
            return WriteReceipt(status="saved", matches=True, replayed=False)

    def get_workout_status(self, user_id: str, submission_id: str) -> str:
        with self.connect() as db:
            row = db.execute(
                """
                SELECT status FROM idempotency_receipts
                WHERE user_id = ? AND kind = 'workout' AND submission_id = ?
                """,
                (user_id, submission_id),
            ).fetchone()
            return row["status"] if row is not None else "missing"

    def undo_workout(self, user_id: str, submission_id: str, *, now: int | None = None) -> str:
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            row = db.execute(
                """
                SELECT id, undone_at FROM workout_logs
                WHERE user_id = ? AND submission_id = ?
                """,
                (user_id, submission_id),
            ).fetchone()
            if row is None:
                return "unavailable"
            if row["undone_at"] is not None:
                return "undone"
            latest = db.execute(
                """
                SELECT id FROM workout_logs
                WHERE user_id = ? AND undone_at IS NULL AND source NOT LIKE 'import%'
                ORDER BY id DESC
                LIMIT 1
                """,
                (user_id,),
            ).fetchone()
            if latest is None or latest["id"] != row["id"]:
                return "not_latest"
            db.execute("UPDATE workout_logs SET undone_at = ? WHERE id = ?", (ts, row["id"]))
            db.execute(
                """
                UPDATE idempotency_receipts
                SET status = 'undone'
                WHERE user_id = ? AND kind = 'workout' AND submission_id = ?
                """,
                (user_id, submission_id),
            )
            return "undone"

    # ---- Hevy / Strong import --------------------------------------------------------------------

    def create_import_job(
        self, user_id: str, parsed: ParsedImport, *, now: int | None = None
    ) -> dict[str, Any]:
        """Match the exported names, flag repeated workouts and keep the normalized result for 24 h.
        Nothing is written to the workout history."""
        ts = int(time.time()) if now is None else now
        match = self.exercise_matcher(user_id)

        def canonical(norm: str) -> str:
            found = match(norm).name
            return exercise_norm(found) if found else norm

        with self.connect() as db:
            library = _exercise_library(db, user_id)
            imported_ids = {
                r["submission_id"]
                for r in db.execute(
                    "SELECT submission_id FROM workout_logs WHERE user_id = ? AND undone_at IS NULL",
                    (user_id,),
                )
            }
            app_days = _app_exercises_by_date(db, user_id, canonical)

        def public(name: str) -> dict[str, Any]:
            item: dict[str, Any] | None = library.get(exercise_norm(name))
            return {"id": item["id"] if item else None, "name": name}

        names: dict[str, dict[str, Any]] = {}  # every exported name, by norm
        listed: dict[str, dict[str, Any]] = {}  # the ones in workouts that are new
        stored: list[dict[str, Any]] = []
        duplicates = already = 0
        for workout in parsed["workouts"]:
            is_new = workout["submission_id"] not in imported_ids
            norms: list[str] = []
            for exercise in workout["exercises"]:
                norm = exercise_norm(exercise["name"])
                norms.append(norm)
                if norm not in names:
                    found = match(exercise["name"])
                    names[norm] = {
                        "raw": exercise["name"],
                        "name": found.name,
                        "via": found.method,
                        "suggestions": found.suggestions,
                    }
                if not is_new:
                    continue
                known = names[norm]
                if norm not in listed:
                    listed[norm] = {
                        "raw": known["raw"],
                        "count": 0,
                        "match": {**public(known["name"]), "via": known["via"]} if known["name"] else None,
                        # Only catalog entries can be picked by id.
                        "suggestions": [s for s in map(public, known["suggestions"]) if s["id"] is not None],
                    }
                listed[norm]["count"] += 1
            resolved = {exercise_norm(names[n]["name"] or n) for n in norms}
            repeated = is_new and _looks_repeated(resolved, app_days.get(workout["date"]))
            already += not is_new
            duplicates += repeated
            stored.append(
                {
                    "id": workout["submission_id"],
                    "date": workout["date"],
                    "session": workout["session_name"],
                    "duplicate": repeated,
                    "exercises": [
                        {"norm": norm, "sets": exercise["sets"]}
                        for norm, exercise in zip(norms, workout["exercises"], strict=True)
                    ],
                }
            )

        dates = [w["date"] for w in stored]
        date_range = {"from": min(dates), "to": max(dates)} if dates else None
        import_id = uuid.uuid4().hex
        payload = {
            "names": {n: {"raw": v["raw"], "name": v["name"]} for n, v in names.items()},
            "workouts": stored,
        }
        with self.connect(write=True) as db:
            _prune_import_jobs(db, ts)
            db.execute(
                """
                INSERT INTO import_jobs
                    (id, user_id, format, status, payload_json, summary_json, created_at, expires_at)
                VALUES (?, ?, ?, 'preview', ?, ?, ?, ?)
                """,
                (
                    import_id,
                    user_id,
                    parsed["format"],
                    json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
                    json.dumps({"dateRange": date_range}),
                    ts,
                    ts + IMPORT_JOB_SECONDS,
                ),
            )
        return {
            "importId": import_id,
            "format": parsed["format"],
            "workouts": len(stored),
            "dateRange": date_range,
            "sets": parsed["sets"],
            "skipped": dict(parsed["skipped"]),
            "duplicates": duplicates,
            "alreadyImported": already,
            "exercises": list(listed.values()),
        }

    def commit_import_job(
        self,
        user_id: str,
        import_id: str,
        mapping: dict[str, dict[str, Any]],
        *,
        remember: bool = True,
        skip_duplicates: bool = True,
        now: int | None = None,
    ) -> dict[str, Any] | None:
        """Write a previewed import. `mapping` values are {"exerciseId"}, {"create": {...}} or
        {"skip": True}, already shape-checked. None when the job is not this user's, expired or
        undone. Safe to repeat: a committed job answers with its saved summary (the response may
        have been lost), and submission ids are deterministic.

        Raises ImportMappingError (nothing written) when a name has no destination.
        """
        ts = int(time.time()) if now is None else now
        match = self.exercise_matcher(user_id)

        def canonical(norm: str) -> str:
            found = match(norm).name
            return exercise_norm(found) if found else norm

        job_sql = (
            "SELECT format, payload_json FROM import_jobs "
            "WHERE id = ? AND user_id = ? AND status = 'preview' AND expires_at > ?"
        )
        with self.connect(write=True) as db:
            _prune_import_jobs(db, ts)
            job = db.execute(job_sql, (import_id, user_id, ts)).fetchone()
            if job is None:
                return _committed_import(db, user_id, import_id)
            payload = json.loads(job["payload_json"])
            imported_ids = {
                r["submission_id"]
                for r in db.execute(
                    "SELECT submission_id FROM workout_logs WHERE user_id = ? AND undone_at IS NULL",
                    (user_id,),
                )
            }
            resolved, created = self._resolve_import_names(
                db, user_id, payload, mapping, imported_ids, import_id=import_id, remember=remember, ts=ts
            )

        source = f"import_{job['format']}"
        skipped_duplicates = 0
        workouts = payload["workouts"]
        for start in range(0, len(workouts), IMPORT_BATCH_WORKOUTS):
            with self.connect(write=True) as db:
                # Undone (or finished) meanwhile: write nothing more.
                if db.execute(job_sql, (import_id, user_id, ts)).fetchone() is None:
                    return _committed_import(db, user_id, import_id)
                grp_by_norm = _muscle_group_by_norm(db, user_id)
                app_days = _app_exercises_by_date(db, user_id, canonical)
                for workout in workouts[start : start + IMPORT_BATCH_WORKOUTS]:
                    # Names that resolve to the same exercise become one, with all their sets.
                    merged: dict[str, tuple[str, list[Any]]] = {}
                    for exercise in workout["exercises"]:
                        name = resolved.get(exercise["norm"])
                        if name is not None:
                            merged.setdefault(exercise_norm(name), (name, []))[1].extend(exercise["sets"])
                    if not merged:
                        continue
                    row = db.execute(
                        "SELECT id, undone_at, source FROM workout_logs "
                        "WHERE user_id = ? AND submission_id = ?",
                        (user_id, workout["id"]),
                    ).fetchone()
                    if row is not None and (
                        row["undone_at"] is None or not row["source"].startswith("import")
                    ):
                        continue
                    repeated = workout["duplicate"] or _looks_repeated(
                        set(merged), app_days.get(workout["date"])
                    )
                    if repeated and skip_duplicates:
                        skipped_duplicates += 1
                        continue
                    if row is not None:  # an undone import of the same workout is replaced
                        db.execute("DELETE FROM workout_logs WHERE id = ?", (row["id"],))
                    self._insert_imported_workout(
                        db, user_id, import_id, source, workout, merged, grp_by_norm, ts
                    )

        with self.connect(write=True) as db:
            imported = int(
                db.execute(
                    "SELECT COUNT(*) FROM workout_logs "
                    "WHERE user_id = ? AND import_id = ? AND undone_at IS NULL",
                    (user_id, import_id),
                ).fetchone()[0]
            )
            if not imported:  # nothing to list or undo, so nothing is remembered either
                db.execute(
                    "DELETE FROM user_exercise_aliases WHERE user_id = ? AND import_id = ?",
                    (user_id, import_id),
                )
            summary = {
                "imported": imported,
                "skippedDuplicates": skipped_duplicates,
                "createdExercises": created,
            }
            closed = db.execute(
                """
                UPDATE import_jobs
                SET status = 'committed', payload_json = NULL,
                    summary_json = json_patch(summary_json, ?)
                WHERE id = ? AND user_id = ? AND status = 'preview'
                """,
                (json.dumps(summary), import_id, user_id),
            ).rowcount
            if not closed:  # finished or undone by another request meanwhile
                return _committed_import(db, user_id, import_id)
        return {"importId": import_id, **summary}

    def _resolve_import_names(
        self,
        db: sqlite3.Connection,
        user_id: str,
        payload: dict[str, Any],
        mapping: dict[str, dict[str, Any]],
        imported_ids: set[str],
        *,
        import_id: str,
        remember: bool,
        ts: int,
    ) -> tuple[dict[str, str | None], int]:
        """Exported norm -> exercise name to store (None = skip), creating the requested exercises."""
        names = payload["names"]
        chosen: dict[str, dict[str, Any]] = {}
        unknown = [raw for raw in mapping if exercise_norm(raw) not in names]
        if unknown:
            raise ImportMappingError("invalid_mapping", unknown)
        for raw, target in mapping.items():
            chosen[exercise_norm(raw)] = target
        needed = {
            exercise["norm"]
            for workout in payload["workouts"]
            if workout["id"] not in imported_ids
            for exercise in workout["exercises"]
        }
        unresolved = [
            names[n]["raw"] for n in names if n in needed and n not in chosen and not names[n]["name"]
        ]
        if unresolved:
            raise ImportMappingError("unresolved_exercises", unresolved)

        library = _exercise_library(db, user_id)
        by_id = {row_id: item for item in library.values() for row_id in item["ids"]}
        resolved: dict[str, str | None] = {}
        item: dict[str, Any] | None
        created = 0
        for norm, known in names.items():
            target = chosen.get(norm)
            if target is None:
                resolved[norm] = known["name"]
                continue
            if target.get("skip"):
                resolved[norm] = None
                continue
            if "exerciseId" in target:
                item = by_id.get(target["exerciseId"])
                if item is None:
                    raise ImportMappingError("unknown_exercise", [known["raw"]])
                exercise_id = target["exerciseId"]
            else:
                new = target["create"]
                new_norm = exercise_norm(new["name"])
                item = library.get(new_norm)  # an existing name is reused, never shadowed
                if item is None:
                    cur = db.execute(
                        """
                        INSERT INTO exercises_catalog
                            (user_id, name, name_norm, muscle_group, equipment, source)
                        VALUES (?, ?, ?, ?, ?, 'user')
                        """,
                        (user_id, new["name"], new_norm, new["group"], new["equipment"]),
                    )
                    created += 1
                    item = library[new_norm] = {"id": int(cur.lastrowid or 0), "name": new["name"]}
                exercise_id = item["id"]
            resolved[norm] = item["name"]
            if remember:
                db.execute(
                    """
                    INSERT INTO user_exercise_aliases
                        (user_id, alias_norm, exercise_id, created_at, import_id)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(user_id, alias_norm)
                    DO UPDATE SET exercise_id = excluded.exercise_id, import_id = excluded.import_id
                    WHERE user_exercise_aliases.exercise_id != excluded.exercise_id
                    """,
                    (user_id, norm, exercise_id, ts, import_id),
                )
        return resolved, created

    @staticmethod
    def _insert_imported_workout(
        db: sqlite3.Connection,
        user_id: str,
        import_id: str,
        source: str,
        workout: dict[str, Any],
        exercises: dict[str, tuple[str, list[Any]]],
        grp_by_norm: dict[str, str],
        ts: int,
    ) -> None:
        log_id = db.execute(
            """
            INSERT INTO workout_logs
                (user_id, submission_id, workout_date, session_name, complete, created_at, source, import_id)
            VALUES (?, ?, ?, ?, 1, ?, ?, ?)
            """,
            (user_id, workout["id"], workout["date"], workout["session"], ts, source, import_id),
        ).lastrowid
        for position, (norm, (name, sets)) in enumerate(exercises.items()):
            built = build_exercise(name, sets)
            _, best_e1rm, _ = compute_work_metrics([dict(s) for s in built["work"]])
            # A heavy single may not be among the 2 best by e1RM; warm-ups and drop sets never count.
            best_kg = max((s["kg"] for s in sets if s["type"] in ("normal", "failure")), default=None)
            db.execute(
                """
                INSERT INTO workout_exercises (
                    workout_log_id, position, exercise_name, exercise_norm, muscle_group,
                    warmup_json, work_json, best_kg, best_e1rm, work_sets_count, sets_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    log_id,
                    position,
                    name,
                    norm,
                    grp_by_norm.get(norm, ""),
                    json.dumps(built["warmup"]) if built["warmup"] is not None else None,
                    json.dumps(built["work"]),
                    best_kg,
                    best_e1rm,
                    built["work_sets_count"],
                    json.dumps(sets),
                ),
            )

    def list_import_jobs(self, user_id: str, *, now: int | None = None) -> list[dict[str, Any]]:
        """Recent imports that still have workouts to undo. Counts only."""
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            _prune_import_jobs(db, ts)
            rows = db.execute(
                """
                SELECT j.id, j.format, j.created_at, j.summary_json,
                       COUNT(wl.id) AS workouts, MIN(wl.workout_date) AS first, MAX(wl.workout_date) AS last
                FROM import_jobs j
                JOIN workout_logs wl
                  ON wl.user_id = j.user_id AND wl.import_id = j.id AND wl.undone_at IS NULL
                WHERE j.user_id = ? AND j.status != 'undone'
                GROUP BY j.id
                ORDER BY j.created_at DESC, j.rowid DESC
                LIMIT ?
                """,
                (user_id, IMPORT_LIST_LIMIT),
            ).fetchall()
        return [
            {
                "importId": r["id"],
                "format": r["format"],
                "createdAt": r["created_at"],
                "workouts": r["workouts"],
                "dateRange": {"from": r["first"], "to": r["last"]},
                "skippedDuplicates": json.loads(r["summary_json"]).get("skippedDuplicates", 0),
            }
            for r in rows
        ]

    def undo_import(self, user_id: str, import_id: str, *, now: int | None = None) -> int | None:
        """Undo every workout of an import. Returns how many, or None when it is not this user's."""
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            job = db.execute(
                "SELECT 1 FROM import_jobs WHERE id = ? AND user_id = ?", (import_id, user_id)
            ).fetchone()
            if job is None:
                return None
            removed = db.execute(
                "UPDATE workout_logs SET undone_at = ? "
                "WHERE user_id = ? AND import_id = ? AND undone_at IS NULL",
                (ts, user_id, import_id),
            ).rowcount
            db.execute(
                "UPDATE import_jobs SET status = 'undone', payload_json = NULL WHERE id = ?",
                (import_id,),
            )
            db.execute(
                "DELETE FROM user_exercise_aliases WHERE user_id = ? AND import_id = ?",
                (user_id, import_id),
            )
        return removed

    # ---- Nutrition (Meals & Water) -------------------------------------------------------------

    def _resolve_food_macros(
        self, db: sqlite3.Connection, user_id: str, name: str, qty: float, unit: str | None
    ) -> tuple[float, float, float, float, float] | None:
        detail = self._resolve_food_detail(db, user_id, name, qty, unit)
        return None if detail is None else detail[0]

    def _resolve_food_detail(
        self, db: sqlite3.Connection, user_id: str, name: str, qty: float, unit: str | None
    ) -> tuple[tuple[float, float, float, float, float], float | None, str] | None:
        """Macros for `qty unit` of a catalog food, plus the grams eaten (None when the base unit
        is not grams) and the catalog ref (`c<id>` own food, `t<id>` shared table)."""
        fn = food_norm(name)
        uf = db.execute(
            """
            SELECT id, base_unit, base_qty, kcal, protein_g, carbs_g, fat_g, fiber_g,
                   household_unit, per_household
            FROM user_foods
            WHERE user_id = ? AND name_norm = ?
            """,
            (user_id, fn),
        ).fetchone()
        if uf is not None and uf["base_qty"] > 0:
            converted = _convert_to_base_qty(
                qty, unit, str(uf["base_unit"]), uf["household_unit"], uf["per_household"]
            )
            if converted is None:
                raise _IncompatibleFoodUnitError(
                    f"unit {unit!r} incompatible with base_unit {uf['base_unit']!r} for food {name!r}"
                )
            factor = converted / float(uf["base_qty"])
            result = (
                float(uf["kcal"]) * factor,
                float(uf["protein_g"]) * factor,
                float(uf["carbs_g"]) * factor,
                float(uf["fat_g"]) * factor,
                float(uf["fiber_g"]) * factor,
            )
            if not all(math.isfinite(v) for v in result):
                raise FoodValidationError("calculated nutrition totals must be finite", path="items")
            grams = _grams_of(converted, str(uf["base_unit"]))
            return result, grams, f"c{uf['id']}"

        tf = db.execute(
            "SELECT id, base_unit, base_qty, kcal, protein_g, carbs_g, fat_g, fiber_g "
            "FROM taco_foods WHERE name_norm = ?",
            (fn,),
        ).fetchone()
        if tf is not None and tf["base_qty"] > 0:
            converted = _convert_to_base_qty(qty, unit, str(tf["base_unit"]), None, None)
            if converted is None:
                raise _IncompatibleFoodUnitError(
                    f"unit {unit!r} incompatible with base_unit {tf['base_unit']!r} for food {name!r}"
                )
            factor = converted / float(tf["base_qty"])
            result = (
                float(tf["kcal"]) * factor,
                float(tf["protein_g"]) * factor,
                float(tf["carbs_g"]) * factor,
                float(tf["fat_g"]) * factor,
                float(tf["fiber_g"]) * factor,
            )
            if not all(math.isfinite(v) for v in result):
                raise FoodValidationError("calculated nutrition totals must be finite", path="items")
            grams = _grams_of(converted, str(tf["base_unit"]))
            return result, grams, f"t{tf['id']}"
        return None

    def _resolve_favorite_macros(
        self, db: sqlite3.Connection, user_id: str, name: str, portions: float
    ) -> tuple[float, float, float, float, float] | None:
        fn = food_norm(name)
        fav = db.execute(
            """
            SELECT items_json, kcal, protein_g, carbs_g, fat_g, fiber_g, servings
            FROM food_favorites
            WHERE user_id = ? AND name_norm = ?
            """,
            (user_id, fn),
        ).fetchone()
        if fav is None:
            return None
        if fav["servings"] is not None or any(
            fav[k] for k in ("kcal", "protein_g", "carbs_g", "fat_g", "fiber_g")
        ):
            return _favorite_portions(fav, portions)
        # Legacy favorites can be imported with ingredients alone.
        k = p = c = f = fib = 0.0
        for ing in json.loads(fav["items_json"]):
            if isinstance(ing, dict) and ing.get("food") and isinstance(ing.get("qty"), (int, float)):
                try:
                    m = self._resolve_food_macros(
                        db, user_id, str(ing["food"]), float(ing["qty"]), ing.get("unit")
                    )
                except _IncompatibleFoodUnitError:
                    m = None
                if m is not None:
                    k += m[0]
                    p += m[1]
                    c += m[2]
                    f += m[3]
                    fib += m[4]
        result = (k * portions, p * portions, c * portions, f * portions, fib * portions)
        if not all(math.isfinite(v) for v in result):
            raise FoodValidationError("calculated nutrition totals must be finite", path="items")
        return result

    def add_meal(
        self,
        user_id: str,
        submission_id: str,
        digest: str,
        payload: dict[str, Any],
        *,
        precomputed_macros: tuple[float, float, float, float] | None = None,
        now: int | None = None,
    ) -> WriteReceipt:
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            existing = db.execute(
                """
                SELECT digest, status FROM idempotency_receipts
                WHERE user_id = ? AND kind = 'food' AND submission_id = ?
                """,
                (user_id, submission_id),
            ).fetchone()
            if existing is not None:
                if existing["digest"] != digest:
                    return WriteReceipt(status=existing["status"], matches=False, replayed=False)
                return WriteReceipt(status=existing["status"], matches=True, replayed=True)

            items = payload.get("items") or []
            source = payload.get("source") or "manual"
            if source not in MEAL_SOURCES:
                raise FoodValidationError("invalid meal source", path="source")
            # Stored items: the payload item plus, when it was calculated, a snapshot of its
            # macros so history no longer depends on the current catalog. Old rows lack it.
            stored_items: list[Any] = list(items)
            if precomputed_macros is not None:
                total_kcal, total_protein, total_carbs, total_fat = precomputed_macros
                total_fiber = 0.0
            else:
                total_kcal = 0.0
                total_protein = 0.0
                total_carbs = 0.0
                total_fat = 0.0
                total_fiber = 0.0
                for index, item in enumerate(items):
                    if not isinstance(item, dict):
                        continue
                    macros: tuple[float, float, float, float, float] | None = None
                    grams: float | None = None
                    food_ref: str | None = None
                    if "food" in item:
                        try:
                            detail = self._resolve_food_detail(
                                db, user_id, str(item["food"]), float(item["qty"]), item.get("unit")
                            )
                        except _IncompatibleFoodUnitError:
                            # Food exists in user_foods/taco_foods but unit is incompatible:
                            # do NOT fall back to a same-named favorite.
                            detail = None
                        else:
                            if detail is None:
                                macros = self._resolve_favorite_macros(
                                    db, user_id, str(item["food"]), float(item["qty"])
                                )
                        if detail is not None:
                            macros, grams, food_ref = detail
                    elif "favorite" in item:
                        portions = float(item.get("portions") if item.get("portions") is not None else 1.0)
                        macros = self._resolve_favorite_macros(db, user_id, str(item["favorite"]), portions)
                    # "description" items contribute 0 macros and are preserved in items_json
                    if macros is not None:
                        total_kcal += macros[0]
                        total_protein += macros[1]
                        total_carbs += macros[2]
                        total_fat += macros[3]
                        total_fiber += macros[4]
                        stored_items[index] = _item_snapshot(item, macros, grams, food_ref)

            if not all(
                math.isfinite(v) for v in (total_kcal, total_protein, total_carbs, total_fat, total_fiber)
            ):
                raise FoodValidationError("calculated meal totals must be finite", path="items")

            db.execute(
                """
                INSERT INTO meal_logs
                    (user_id, submission_id, meal_date, meal_name, items_json,
                     kcal, protein_g, carbs_g, fat_g, fiber_g, source, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    user_id,
                    submission_id,
                    payload["date"],
                    payload["meal"],
                    json.dumps(stored_items, ensure_ascii=False),
                    round(total_kcal, 2),
                    round(total_protein, 2),
                    round(total_carbs, 2),
                    round(total_fat, 2),
                    round(total_fiber, 2),
                    source,
                    ts,
                ),
            )
            db.execute(
                """
                INSERT INTO idempotency_receipts
                    (user_id, kind, submission_id, digest, status, response_json, created_at)
                VALUES (?, 'food', ?, ?, 'saved', NULL, ?)
                """,
                (user_id, submission_id, digest, ts),
            )
            return WriteReceipt(status="saved", matches=True, replayed=False)

    def upsert_water(
        self,
        user_id: str,
        submission_id: str,
        digest: str,
        payload: dict[str, Any],
        *,
        now: int | None = None,
    ) -> WriteReceipt:
        ts = int(time.time()) if now is None else now
        if "waterL" in payload and payload["waterL"] is not None:
            mode = "set"
            amount = float(payload["waterL"])
        elif "waterDeltaL" in payload and payload["waterDeltaL"] is not None:
            mode = "delta"
            amount = float(payload["waterDeltaL"])
        else:
            raise ValueError("water payload requires waterL or waterDeltaL")

        with self.connect(write=True) as db:
            existing = db.execute(
                """
                SELECT digest, status FROM idempotency_receipts
                WHERE user_id = ? AND kind = 'water' AND submission_id = ?
                """,
                (user_id, submission_id),
            ).fetchone()
            if existing is not None:
                if existing["digest"] != digest:
                    return WriteReceipt(status=existing["status"], matches=False, replayed=False)
                return WriteReceipt(status=existing["status"], matches=True, replayed=True)

            db.execute(
                """
                INSERT INTO water_logs (user_id, submission_id, log_date, mode, amount_l, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (user_id, submission_id, payload["date"], mode, round(amount, 3), ts),
            )
            db.execute(
                """
                INSERT INTO idempotency_receipts
                    (user_id, kind, submission_id, digest, status, response_json, created_at)
                VALUES (?, 'water', ?, ?, 'saved', NULL, ?)
                """,
                (user_id, submission_id, digest, ts),
            )
            return WriteReceipt(status="saved", matches=True, replayed=False)

    # ---- Profile & Onboarding ------------------------------------------------------------------

    def _build_profile_snapshot(
        self, db: sqlite3.Connection, user_id: str, today_str: str
    ) -> tuple[dict[str, Any], int | None, int | None]:
        user = db.execute("SELECT display_name FROM users WHERE id = ?", (user_id,)).fetchone()
        if user is None:
            raise KeyError(f"unknown user_id: {user_id}")
        prof = db.execute(
            """
            SELECT height_cm, start_weight_kg, strength_per_week, cardio_per_week,
                   onboarding_completed_at, onboarding_dismissed_at
            FROM profiles WHERE user_id = ?
            """,
            (user_id,),
        ).fetchone()

        height_cm = _clean_num(prof["height_cm"]) if prof else None
        start_weight_kg = _clean_num(prof["start_weight_kg"]) if prof else None
        strength_pw = (
            int(prof["strength_per_week"]) if prof and prof["strength_per_week"] is not None else None
        )
        cardio_pw = int(prof["cardio_per_week"]) if prof and prof["cardio_per_week"] is not None else None
        completed_at = (
            int(prof["onboarding_completed_at"])
            if prof and prof["onboarding_completed_at"] is not None
            else None
        )
        dismissed_at = (
            int(prof["onboarding_dismissed_at"])
            if prof and prof["onboarding_dismissed_at"] is not None
            else None
        )

        latest_weight = db.execute(
            """
            SELECT checkin_date, weight_kg FROM body_checkins
            WHERE user_id = ? AND weight_kg IS NOT NULL AND checkin_date <= ?
            ORDER BY checkin_date DESC LIMIT 1
            """,
            (user_id, today_str),
        ).fetchone()
        weight_kg = _clean_num(latest_weight["weight_kg"]) if latest_weight else start_weight_kg
        weight_date = latest_weight["checkin_date"] if latest_weight else None

        latest_measures = db.execute(
            """
            SELECT checkin_date, waist_cm, hip_cm, chest_cm, arm_cm, thigh_cm
            FROM body_checkins
            WHERE user_id = ?
              AND (waist_cm IS NOT NULL OR hip_cm IS NOT NULL OR chest_cm IS NOT NULL
                   OR arm_cm IS NOT NULL OR thigh_cm IS NOT NULL)
            ORDER BY checkin_date DESC LIMIT 1
            """,
            (user_id,),
        ).fetchone()
        measures = (
            {
                "date": latest_measures["checkin_date"],
                "waistCm": _clean_num(latest_measures["waist_cm"]),
                "hipCm": _clean_num(latest_measures["hip_cm"]),
                "chestCm": _clean_num(latest_measures["chest_cm"]),
                "armCm": _clean_num(latest_measures["arm_cm"]),
                "thighCm": _clean_num(latest_measures["thigh_cm"]),
            }
            if latest_measures is not None
            else None
        )

        obj_row = db.execute(
            """
            SELECT id, analysis_type, name, start_date, status
            FROM user_objectives
            WHERE user_id = ? AND start_date <= ?
            ORDER BY start_date DESC, created_at DESC, rowid DESC
            LIMIT 1
            """,
            (user_id, today_str),
        ).fetchone()
        objective = (
            {
                "id": obj_row["id"],
                "name": obj_row["name"],
                "analysisType": obj_row["analysis_type"],
                "label": ANALYSIS_TYPE_LABELS.get(obj_row["analysis_type"], obj_row["analysis_type"]),
                "start": obj_row["start_date"],
                "status": obj_row["status"],
            }
            if obj_row is not None
            else None
        )

        goal_row = db.execute(
            """
            SELECT id, start_date, kcal, protein_g, carbs_g, fat_g, water_l
            FROM user_goals
            WHERE user_id = ? AND start_date <= ?
            ORDER BY start_date DESC, created_at DESC, rowid DESC
            LIMIT 1
            """,
            (user_id, today_str),
        ).fetchone()
        goals = {
            "id": goal_row["id"] if goal_row else None,
            "start": goal_row["start_date"] if goal_row else None,
            "kcal": _clean_num(goal_row["kcal"]) if goal_row else None,
            "protein": _clean_num(goal_row["protein_g"]) if goal_row else None,
            "carbs": _clean_num(goal_row["carbs_g"]) if goal_row else None,
            "fat": _clean_num(goal_row["fat_g"]) if goal_row else None,
            "waterL": _clean_num(goal_row["water_l"]) if goal_row else None,
        }

        snapshot = {
            "today": today_str,
            "profile": {
                "name": user["display_name"],
                "heightCm": height_cm,
                "startWeightKg": start_weight_kg,
                "weightKg": weight_kg,
                "weightDate": weight_date,
                "measures": measures,
            },
            "objective": objective,
            "routine": {
                "strengthPerWeek": strength_pw,
                "cardioPerWeek": cardio_pw,
            },
            "goals": goals,
        }
        return snapshot, completed_at, dismissed_at

    def get_profile(self, user_id: str, *, today: date | None = None) -> dict[str, Any]:
        with self.connect() as db:
            user = db.execute("SELECT timezone FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None:
                raise KeyError(f"unknown user_id: {user_id}")
            today_str = _today_for_tz(user["timezone"], today).isoformat()
            snapshot, completed_at, dismissed_at = self._build_profile_snapshot(db, user_id, today_str)
            missing = _missing_onboarding_fields(snapshot)
            return {
                **snapshot,
                "onboarding": _onboarding_summary(completed_at, dismissed_at, missing),
                "supportsProfileWrite": True,
                "sheetApiVersion": "sqlite-v1",
            }

    def upsert_profile(
        self,
        user_id: str,
        submission_id: str | None,
        digest: str | None,
        payload: dict[str, Any],
        *,
        complete_onboarding: bool = False,
        today: date | None = None,
        now: int | None = None,
    ) -> ProfileWriteReceipt:
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            if submission_id is not None and digest is not None:
                existing = db.execute(
                    """
                    SELECT digest, status, response_json FROM idempotency_receipts
                    WHERE user_id = ? AND kind = 'profile' AND submission_id = ?
                    """,
                    (user_id, submission_id),
                ).fetchone()
                if existing is not None:
                    if existing["digest"] != digest:
                        return ProfileWriteReceipt(status="conflict", body=None, replayed=False)
                    saved = (
                        json.loads(existing["response_json"])
                        if isinstance(existing["response_json"], str) and existing["response_json"]
                        else None
                    )
                    return ProfileWriteReceipt(status=existing["status"], body=saved, replayed=True)

            user = db.execute("SELECT timezone FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None:
                raise KeyError(f"unknown user_id: {user_id}")
            today_str = _today_for_tz(user["timezone"], today).isoformat()
            effective_date = payload.get("date") or today_str

            changed: dict[str, Any] = {
                "config": [],
                "objective": None,
                "goal": None,
                "diary": False,
                "measures": False,
            }

            db.execute(
                "INSERT OR IGNORE INTO profiles (user_id, updated_at) VALUES (?, ?)",
                (user_id, ts),
            )
            cur_prof = db.execute(
                "SELECT height_cm, start_weight_kg, strength_per_week, cardio_per_week "
                "FROM profiles WHERE user_id = ?",
                (user_id,),
            ).fetchone()

            prof_in = payload.get("profile") or {}
            if "name" in prof_in:
                db.execute(
                    "UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?",
                    (prof_in["name"], ts, user_id),
                )
                changed["config"].append("client.name")

            next_height = prof_in.get("heightCm", cur_prof["height_cm"])
            if "heightCm" in prof_in:
                changed["config"].append("client.heightCm")

            next_start_weight = cur_prof["start_weight_kg"]
            if "startWeightKg" in prof_in:
                next_start_weight = prof_in["startWeightKg"]
                changed["config"].append("client.startWeightKg")
            elif "weightKg" in prof_in and next_start_weight is None:
                next_start_weight = prof_in["weightKg"]
                changed["config"].append("client.startWeightKg")

            routine_in = payload.get("routine") or {}
            next_strength = routine_in.get("strengthPerWeek", cur_prof["strength_per_week"])
            if "strengthPerWeek" in routine_in:
                changed["config"].append("routine.strengthPerWeek")
            next_cardio = routine_in.get("cardioPerWeek", cur_prof["cardio_per_week"])
            if "cardioPerWeek" in routine_in:
                changed["config"].append("routine.cardioPerWeek")

            db.execute(
                """
                UPDATE profiles
                SET height_cm = ?, start_weight_kg = ?, strength_per_week = ?,
                    cardio_per_week = ?, updated_at = ?
                WHERE user_id = ?
                """,
                (next_height, next_start_weight, next_strength, next_cardio, ts, user_id),
            )

            # Body check-in (weight and/or measures)
            measures_in = prof_in.get("measures") or {}
            if "weightKg" in prof_in or measures_in:
                existing_chk = db.execute(
                    """
                    SELECT weight_kg, waist_cm, hip_cm, chest_cm, arm_cm, thigh_cm
                    FROM body_checkins WHERE user_id = ? AND checkin_date = ?
                    """,
                    (user_id, effective_date),
                ).fetchone()
                weight_val = prof_in.get("weightKg", existing_chk["weight_kg"] if existing_chk else None)
                waist_val = measures_in.get("waistCm", existing_chk["waist_cm"] if existing_chk else None)
                hip_val = measures_in.get("hipCm", existing_chk["hip_cm"] if existing_chk else None)
                chest_val = measures_in.get("chestCm", existing_chk["chest_cm"] if existing_chk else None)
                arm_val = measures_in.get("armCm", existing_chk["arm_cm"] if existing_chk else None)
                thigh_val = measures_in.get("thighCm", existing_chk["thigh_cm"] if existing_chk else None)
                db.execute(
                    """
                    INSERT INTO body_checkins (
                        user_id, checkin_date, weight_kg, waist_cm, hip_cm,
                        chest_cm, arm_cm, thigh_cm, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(user_id, checkin_date) DO UPDATE SET
                        weight_kg = excluded.weight_kg,
                        waist_cm = excluded.waist_cm,
                        hip_cm = excluded.hip_cm,
                        chest_cm = excluded.chest_cm,
                        arm_cm = excluded.arm_cm,
                        thigh_cm = excluded.thigh_cm,
                        updated_at = excluded.updated_at
                    """,
                    (
                        user_id,
                        effective_date,
                        weight_val,
                        waist_val,
                        hip_val,
                        chest_val,
                        arm_val,
                        thigh_val,
                        ts,
                    ),
                )
                if "weightKg" in prof_in:
                    changed["diary"] = True
                if measures_in:
                    changed["measures"] = True

            # Objective (append-only versioned, or update same-day latest)
            if "objective" in payload:
                obj_in = payload["objective"]
                analysis_type = obj_in["analysisType"]
                default_name = ANALYSIS_TYPE_LABELS.get(analysis_type, analysis_type)
                obj_name = obj_in.get("name") or default_name
                obj_reason = obj_in.get("reason")
                cur_obj = db.execute(
                    """
                    SELECT id, analysis_type, name, start_date
                    FROM user_objectives
                    WHERE user_id = ?
                    ORDER BY start_date DESC, created_at DESC, rowid DESC
                    LIMIT 1
                    """,
                    (user_id,),
                ).fetchone()
                if cur_obj is not None and cur_obj["start_date"] == effective_date:
                    db.execute(
                        """
                        UPDATE user_objectives
                        SET analysis_type = ?, name = ?, reason = COALESCE(?, reason)
                        WHERE id = ?
                        """,
                        (analysis_type, obj_name, obj_reason, cur_obj["id"]),
                    )
                    changed["objective"] = "updated"
                else:
                    if cur_obj is not None:
                        db.execute(
                            "UPDATE user_objectives SET end_date = ?, status = 'Encerrado' WHERE id = ?",
                            (effective_date, cur_obj["id"]),
                        )
                    obj_id = f"O{uuid.uuid4().hex[:8].upper()}"
                    db.execute(
                        """
                        INSERT INTO user_objectives (
                            id, user_id, analysis_type, name, reason,
                            start_date, end_date, status, created_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?, NULL, 'Vigente', ?)
                        """,
                        (
                            obj_id,
                            user_id,
                            analysis_type,
                            obj_name,
                            obj_reason or "Perfil atualizado no app",
                            effective_date,
                            ts,
                        ),
                    )
                    changed["objective"] = "created"

            # Goals
            if "goals" in payload:
                g_in = payload["goals"]
                cur_goal = db.execute(
                    """
                    SELECT id, start_date, kcal, protein_g, carbs_g, fat_g, water_l
                    FROM user_goals
                    WHERE user_id = ?
                    ORDER BY start_date DESC, created_at DESC, rowid DESC
                    LIMIT 1
                    """,
                    (user_id,),
                ).fetchone()
                next_kcal = g_in.get("kcal", cur_goal["kcal"] if cur_goal else None)
                next_protein = g_in.get("protein", cur_goal["protein_g"] if cur_goal else None)
                next_carbs = g_in["carbs"] if "carbs" in g_in else (cur_goal["carbs_g"] if cur_goal else None)
                next_fat = g_in["fat"] if "fat" in g_in else (cur_goal["fat_g"] if cur_goal else None)
                next_water = g_in.get("waterL", cur_goal["water_l"] if cur_goal else None)
                if cur_goal is not None and cur_goal["start_date"] == effective_date:
                    db.execute(
                        """
                        UPDATE user_goals
                        SET kcal = ?, protein_g = ?, carbs_g = ?, fat_g = ?, water_l = ?
                        WHERE id = ?
                        """,
                        (next_kcal, next_protein, next_carbs, next_fat, next_water, cur_goal["id"]),
                    )
                    changed["goal"] = "updated"
                else:
                    goal_id = f"M{uuid.uuid4().hex[:8].upper()}"
                    db.execute(
                        """
                        INSERT INTO user_goals
                            (id, user_id, start_date, kcal, protein_g, carbs_g, fat_g, water_l, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            goal_id,
                            user_id,
                            effective_date,
                            next_kcal,
                            next_protein,
                            next_carbs,
                            next_fat,
                            next_water,
                            ts,
                        ),
                    )
                    changed["goal"] = "created"

            snapshot, completed_at, dismissed_at = self._build_profile_snapshot(db, user_id, today_str)
            missing = _missing_onboarding_fields(snapshot)
            if complete_onboarding or not missing:
                completed_at = completed_at if completed_at is not None else ts
                dismissed_at = None
                db.execute(
                    """
                    UPDATE profiles
                    SET onboarding_completed_at = ?, onboarding_dismissed_at = NULL, updated_at = ?
                    WHERE user_id = ?
                    """,
                    (completed_at, ts, user_id),
                )

            body = {
                "ok": True,
                "status": "saved",
                **snapshot,
                "changed": changed,
                "onboarding": _onboarding_summary(completed_at, dismissed_at, missing),
                "supportsProfileWrite": True,
                "sheetApiVersion": "sqlite-v1",
            }
            if submission_id is not None and digest is not None:
                db.execute(
                    """
                    INSERT INTO idempotency_receipts
                        (user_id, kind, submission_id, digest, status, response_json, created_at)
                    VALUES (?, 'profile', ?, ?, 'saved', ?, ?)
                    """,
                    (
                        user_id,
                        submission_id,
                        digest,
                        json.dumps(body, ensure_ascii=False, separators=(",", ":")),
                        ts,
                    ),
                )
            return ProfileWriteReceipt(status="saved", body=body, replayed=False)

    def dismiss_onboarding(self, user_id: str, *, now: int | None = None) -> dict[str, Any]:
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            db.execute(
                "INSERT OR IGNORE INTO profiles (user_id, updated_at) VALUES (?, ?)",
                (user_id, ts),
            )
            db.execute(
                """
                UPDATE profiles
                SET onboarding_dismissed_at = CASE
                        WHEN onboarding_completed_at IS NOT NULL THEN NULL
                        ELSE ?
                    END,
                    updated_at = ?
                WHERE user_id = ?
                """,
                (ts, ts, user_id),
            )
            row = db.execute(
                "SELECT onboarding_completed_at, onboarding_dismissed_at FROM profiles WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            completed_at = (
                int(row["onboarding_completed_at"]) if row["onboarding_completed_at"] is not None else None
            )
            dismissed_at = (
                int(row["onboarding_dismissed_at"]) if row["onboarding_dismissed_at"] is not None else None
            )
            return {
                "ok": True,
                "onboarding": {
                    "needsOnboarding": False,
                    "completed": completed_at is not None,
                    "dismissed": dismissed_at is not None,
                    "completedAt": completed_at,
                    "dismissedAt": dismissed_at,
                },
            }

    # ---- Phase 5 Product API (Plan, Progress, Check-ins, Custom Foods & Favorites) -------------

    def _build_plan_snapshot(self, db: sqlite3.Connection, user_id: str) -> dict[str, Any]:
        plan_row = db.execute(
            """
            SELECT id, name FROM training_plans
            WHERE user_id = ? AND is_active = 1
            ORDER BY created_at DESC LIMIT 1
            """,
            (user_id,),
        ).fetchone()

        if plan_row is None:
            plan_obj: dict[str, Any] = {"id": None, "name": "Minha Ficha", "sessions": []}
        else:
            pid = plan_row["id"]
            sess_rows = db.execute(
                "SELECT id, name, position FROM plan_sessions "
                "WHERE plan_id = ? ORDER BY position ASC, id ASC",
                (pid,),
            ).fetchall()
            ex_rows = db.execute(
                """
                SELECT id, session_name, position, exercise_name, muscle_group,
                       work_sets, reps_min, reps_max, rir_max, rest_s,
                       alternative, prescription, active
                FROM plan_exercises
                WHERE plan_id = ?
                ORDER BY position ASC, id ASC
                """,
                (pid,),
            ).fetchall()
            ex_by_session: dict[str, list[dict[str, Any]]] = {}
            for r in ex_rows:
                sname = r["session_name"]
                bucket = ex_by_session.setdefault(sname, [])
                presc = r["prescription"]
                if presc is None:
                    presc = (
                        format_prescription(
                            r["work_sets"],
                            r["reps_min"],
                            r["reps_max"],
                            r["rir_max"],
                            r["rest_s"],
                            r["alternative"],
                        )
                        or None
                    )
                bucket.append(
                    {
                        "id": int(r["id"]),
                        "name": r["exercise_name"],
                        "muscleGroup": r["muscle_group"] or "",
                        "sortOrder": len(bucket),
                        "setsTarget": int(r["work_sets"]) if r["work_sets"] is not None else None,
                        "repsMin": int(r["reps_min"]) if r["reps_min"] is not None else None,
                        "repsMax": int(r["reps_max"]) if r["reps_max"] is not None else None,
                        "rirTarget": _clean_num(r["rir_max"]),
                        "restSeconds": int(r["rest_s"]) if r["rest_s"] is not None else None,
                        "prescription": presc,
                        "alternative": r["alternative"],
                        "active": bool(r["active"]),
                    }
                )

            sessions_out: list[dict[str, Any]] = []
            for idx, sr in enumerate(sess_rows):
                sessions_out.append(
                    {
                        "id": int(sr["id"]),
                        "name": sr["name"],
                        "sortOrder": idx,
                        "exercises": ex_by_session.get(sr["name"], []),
                    }
                )
            plan_obj = {"id": pid, "name": plan_row["name"], "sessions": sessions_out}

        # The packaged rows stay out: this list also feeds the voice prompt and the MCP tool.
        cat_rows = db.execute(
            """
            SELECT id, user_id, name, name_norm, muscle_group
            FROM exercises_catalog
            WHERE (user_id IS NULL AND source != 'shape') OR user_id = ?
            ORDER BY CASE WHEN user_id IS NULL THEN 0 ELSE 1 END ASC, id ASC
            """,
            (user_id,),
        ).fetchall()
        cat_by_norm: dict[str, dict[str, Any]] = {}
        for r in cat_rows:
            cat_by_norm[r["name_norm"]] = {
                "id": int(r["id"]),
                "name": r["name"],
                "muscleGroup": r["muscle_group"] or "",
                "custom": r["user_id"] is not None,
            }

        return {
            "plan": plan_obj,
            "exercisesCatalog": list(cat_by_norm.values()),
            "muscleGroups": list(MUSCLE_GROUPS),
        }

    def get_plan(self, user_id: str) -> dict[str, Any]:
        with self.connect() as db:
            user = db.execute("SELECT id FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None:
                raise KeyError(f"unknown user_id: {user_id}")
            return self._build_plan_snapshot(db, user_id)

    def put_plan(
        self,
        user_id: str,
        submission_id: str | None,
        digest: str | None,
        payload: dict[str, Any],
        *,
        now: int | None = None,
    ) -> ProfileWriteReceipt:
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            if submission_id is not None and digest is not None:
                existing = db.execute(
                    """
                    SELECT digest, status, response_json FROM idempotency_receipts
                    WHERE user_id = ? AND kind = 'plan' AND submission_id = ?
                    """,
                    (user_id, submission_id),
                ).fetchone()
                if existing is not None:
                    if existing["digest"] != digest:
                        return ProfileWriteReceipt(status="conflict", body=None, replayed=False)
                    saved = (
                        json.loads(existing["response_json"])
                        if isinstance(existing["response_json"], str) and existing["response_json"]
                        else None
                    )
                    return ProfileWriteReceipt(status=existing["status"], body=saved, replayed=True)

            user = db.execute("SELECT id FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None:
                raise KeyError(f"unknown user_id: {user_id}")

            plan_name = str(payload.get("name") or "Minha Ficha").strip() or "Minha Ficha"
            active_row = db.execute(
                """
                SELECT id FROM training_plans
                WHERE user_id = ? AND is_active = 1
                ORDER BY created_at DESC LIMIT 1
                """,
                (user_id,),
            ).fetchone()
            if active_row is not None:
                pid = str(active_row["id"])
                db.execute("UPDATE training_plans SET name = ? WHERE id = ?", (plan_name, pid))
                db.execute("DELETE FROM plan_sessions WHERE plan_id = ?", (pid,))
                db.execute("DELETE FROM plan_exercises WHERE plan_id = ?", (pid,))
            else:
                pid = f"P{uuid.uuid4().hex[:8].upper()}"
                db.execute(
                    "INSERT INTO training_plans (id, user_id, name, is_active, created_at) "
                    "VALUES (?, ?, ?, 1, ?)",
                    (pid, user_id, plan_name, ts),
                )

            global_norms = {
                r["name_norm"]
                for r in db.execute(
                    "SELECT name_norm FROM exercises_catalog WHERE user_id IS NULL"
                ).fetchall()
            }

            ex_pos = 0
            for s_idx, sess in enumerate(payload.get("sessions") or []):
                sname = str(sess["name"]).strip()
                db.execute(
                    "INSERT INTO plan_sessions (plan_id, name, position) VALUES (?, ?, ?)",
                    (pid, sname, s_idx),
                )
                for ex in sess.get("exercises") or []:
                    ex_name = str(ex["name"]).strip()
                    ex_norm = exercise_norm(ex_name)
                    mgroup = str(ex["muscleGroup"]).strip()
                    sets_target = int(ex["setsTarget"]) if ex.get("setsTarget") is not None else None
                    reps_min = int(ex["repsMin"]) if ex.get("repsMin") is not None else None
                    reps_max = int(ex["repsMax"]) if ex.get("repsMax") is not None else None
                    rir_target = ex.get("rirTarget")
                    rest_s = ex.get("restSeconds")
                    alternative = ex.get("alternative")
                    active_flag = 1 if ex.get("active", True) else 0
                    presc = ex.get("prescription")
                    if not presc:
                        presc = (
                            format_prescription(
                                sets_target,
                                reps_min,
                                reps_max,
                                rir_target,
                                rest_s,
                                alternative,
                            )
                            or None
                        )
                    db.execute(
                        """
                        INSERT INTO plan_exercises (
                            plan_id, session_name, position, exercise_name, muscle_group,
                            work_sets, reps_min, reps_max, rir_max, rest_s,
                            alternative, prescription, active
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            pid,
                            sname,
                            ex_pos,
                            ex_name,
                            mgroup,
                            sets_target,
                            reps_min,
                            reps_max,
                            rir_target,
                            rest_s,
                            alternative,
                            presc,
                            active_flag,
                        ),
                    )
                    ex_pos += 1

                    # Ensure new exercises are registered in the user's catalog
                    if ex_norm not in global_norms:
                        db.execute(
                            """
                            INSERT INTO exercises_catalog
                                (user_id, name, name_norm, muscle_group, source)
                            VALUES (?, ?, ?, ?, 'user')
                            ON CONFLICT(user_id, name_norm) DO UPDATE SET
                                muscle_group = CASE
                                    WHEN exercises_catalog.muscle_group = '' THEN excluded.muscle_group
                                    ELSE exercises_catalog.muscle_group
                                END
                            """,
                            (user_id, ex_name, ex_norm, mgroup),
                        )

            snapshot = self._build_plan_snapshot(db, user_id)
            body = {"ok": True, "status": "saved", **snapshot}
            if submission_id is not None and digest is not None:
                db.execute(
                    """
                    INSERT INTO idempotency_receipts
                        (user_id, kind, submission_id, digest, status, response_json, created_at)
                    VALUES (?, 'plan', ?, ?, 'saved', ?, ?)
                    """,
                    (
                        user_id,
                        submission_id,
                        digest,
                        json.dumps(body, ensure_ascii=False, separators=(",", ":")),
                        ts,
                    ),
                )
            return ProfileWriteReceipt(status="saved", body=body, replayed=False)

    def create_custom_exercise(
        self,
        user_id: str,
        name: str,
        muscle_group: str,
        *,
        equipment: str | None = None,
        secondary: list[str] | None = None,
    ) -> tuple[str, dict[str, Any]]:
        clean_name = name.strip()
        norm = exercise_norm(clean_name)

        def public(row_id: int, row_name: str, group: str, equip: str, others: list[str]) -> dict[str, Any]:
            obj: dict[str, Any] = {"id": row_id, "name": row_name, "muscleGroup": group, "custom": True}
            if equip:
                obj["equipment"] = equip
            if others:
                obj["secondary"] = others
            return obj

        with self.connect(write=True) as db:
            existing = db.execute(
                """
                SELECT id, name, muscle_group, equipment, muscle_secondary FROM exercises_catalog
                WHERE user_id = ? AND name_norm = ?
                """,
                (user_id, norm),
            ).fetchone()
            if existing is not None:
                existing_grp = normalize_muscle_group(existing["muscle_group"]) or existing["muscle_group"]
                others = _split_list(existing["muscle_secondary"])
                if (
                    existing_grp == muscle_group
                    and (equipment is None or equipment == existing["equipment"])
                    and (secondary is None or secondary == others)
                ):
                    return (
                        "exists",
                        public(
                            int(existing["id"]),
                            existing["name"],
                            existing["muscle_group"],
                            existing["equipment"],
                            others,
                        ),
                    )
                return ("conflict", {})
            cur = db.execute(
                """
                INSERT INTO exercises_catalog
                    (user_id, name, name_norm, muscle_group, equipment, muscle_secondary, source)
                VALUES (?, ?, ?, ?, ?, ?, 'user')
                """,
                (user_id, clean_name, norm, muscle_group, equipment or "", "|".join(secondary or [])),
            )
            return (
                "created",
                public(int(cur.lastrowid or 0), clean_name, muscle_group, equipment or "", secondary or []),
            )

    def exercise_library(self, user_id: str) -> list[dict[str, Any]]:
        """Every exercise the user can pick: the global catalog plus their own."""
        with self.connect() as db:
            library = _exercise_library(db, user_id)
        keys = ("id", "slug", "name", "group", "secondary", "equipment", "aliases")
        return [{key: item[key] for key in keys} for item in library.values()]

    def exercise_matcher(self, user_id: str) -> Callable[[str], ExerciseMatch]:
        """Load the user's names once and return a matcher for them (section 2.4 of the spec)."""
        with self.connect() as db:
            return _build_exercise_matcher(db, user_id)

    def match_exercise(self, user_id: str, raw: str) -> ExerciseMatch:
        return self.exercise_matcher(user_id)(raw)

    def set_user_exercise_alias(
        self, user_id: str, raw: str, exercise_id: int, *, now: int | None = None
    ) -> bool:
        """Remember that `raw` means this exercise for this user. False when the name is empty or the
        exercise is neither global nor theirs."""
        alias = exercise_norm(raw)
        with self.connect(write=True) as db:
            visible = db.execute(
                "SELECT 1 FROM exercises_catalog WHERE id = ? AND (user_id IS NULL OR user_id = ?)",
                (exercise_id, user_id),
            ).fetchone()
            if not alias or visible is None:
                return False
            db.execute(
                """
                INSERT INTO user_exercise_aliases (user_id, alias_norm, exercise_id, created_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(user_id, alias_norm)
                DO UPDATE SET exercise_id = excluded.exercise_id, import_id = NULL
                """,
                (user_id, alias, exercise_id, int(time.time()) if now is None else now),
            )
        return True

    def get_week_summary(self, user_id: str, *, today: date | None = None) -> dict[str, Any]:
        """Fourteen days in the account timezone. No weights, food names or personal measurements."""
        with self.connect() as db:
            owner = db.execute(
                "SELECT u.timezone, p.strength_per_week FROM users u "
                "LEFT JOIN profiles p ON p.user_id = u.id "
                "WHERE u.id = ? AND u.is_active = 1",
                (user_id,),
            ).fetchone()
            if owner is None:
                raise KeyError("inactive account")
            end = _today_for_tz(owner["timezone"], today)
            start = end - timedelta(days=13)
            params = (user_id, start.isoformat(), end.isoformat())
            # A single statement gives both series the same read snapshot.
            rows = db.execute(
                """
                SELECT workout_date AS day, SUM(complete = 1) AS finished,
                       SUM(complete = 0) AS partial, 0 AS meal
                FROM workout_logs
                WHERE user_id = ? AND workout_date BETWEEN ? AND ? AND source = 'app'
                      AND import_id IS NULL AND undone_at IS NULL
                GROUP BY workout_date
                UNION ALL
                SELECT meal_date AS day, 0, 0, 1 FROM meal_logs
                WHERE user_id = ? AND meal_date BETWEEN ? AND ? GROUP BY meal_date
                """,
                params + params,
            ).fetchall()

        days = {(start + timedelta(days=n)).isoformat(): 0 for n in range(14)}
        monday = (end - timedelta(days=end.weekday())).isoformat()
        session_count = 0
        for row in rows:
            if row["day"] not in days:
                continue
            if row["finished"]:
                days[row["day"]] |= 1
                if row["day"] >= monday:
                    session_count += row["finished"]
            if row["meal"]:
                days[row["day"]] |= 2
            if row["partial"]:
                days[row["day"]] |= 4
        return {
            "today": end.isoformat(),
            "days": list(days.values()),
            "strengthTarget": owner["strength_per_week"],
            "weekWorkouts": session_count,
        }

    def get_progress(
        self,
        user_id: str,
        *,
        weeks: int = 12,
        today: date | None = None,
    ) -> dict[str, Any]:
        with self.connect() as db:
            user = db.execute("SELECT timezone FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None:
                raise KeyError(f"unknown user_id: {user_id}")
            today_date = _today_for_tz(user["timezone"], today)
            today_str = today_date.isoformat()

            prof = db.execute(
                "SELECT strength_per_week FROM profiles WHERE user_id = ?", (user_id,)
            ).fetchone()
            strength_target = (
                int(prof["strength_per_week"])
                if prof is not None and prof["strength_per_week"] is not None
                else None
            )

            # 1. Active dates across workouts, meals, and water
            workout_counts_by_date: dict[str, int] = {}
            for r in db.execute(
                """
                SELECT workout_date, COUNT(*) AS cnt
                FROM workout_logs
                WHERE user_id = ? AND undone_at IS NULL AND workout_date <= ?
                GROUP BY workout_date
                """,
                (user_id, today_str),
            ).fetchall():
                workout_counts_by_date[r["workout_date"]] = int(r["cnt"])
            workout_dates = set(workout_counts_by_date)

            meal_totals_by_date: dict[str, tuple[float, float]] = {}
            for r in db.execute(
                """
                SELECT meal_date, COALESCE(SUM(kcal), 0) AS kcal, COALESCE(SUM(protein_g), 0) AS protein
                FROM meal_logs
                WHERE user_id = ? AND meal_date <= ?
                GROUP BY meal_date
                """,
                (user_id, today_str),
            ).fetchall():
                meal_totals_by_date[r["meal_date"]] = (float(r["kcal"]), float(r["protein"]))
            meal_dates = set(meal_totals_by_date)

            water_by_date: dict[str, float] = {}
            for r in db.execute(
                """
                SELECT log_date, mode, amount_l
                FROM water_logs
                WHERE user_id = ? AND log_date <= ?
                ORDER BY log_date ASC, created_at ASC, rowid ASC
                """,
                (user_id, today_str),
            ).fetchall():
                d_str = r["log_date"]
                if r["mode"] == "set":
                    water_by_date[d_str] = float(r["amount_l"])
                else:
                    water_by_date[d_str] = water_by_date.get(d_str, 0.0) + float(r["amount_l"])
            water_dates = set(water_by_date)

            active_dates = workout_dates | meal_dates | water_dates
            active_today = today_str in active_dates

            # Current streak (consecutive active days ending today, or yesterday if today not logged)
            current_days = 0
            cursor = today_date if active_today else (today_date - timedelta(days=1))
            while cursor.isoformat() in active_dates:
                current_days += 1
                cursor -= timedelta(days=1)

            # Best streak across all history
            best_days = 0
            if active_dates:
                sorted_ordinals = sorted(date.fromisoformat(d).toordinal() for d in active_dates)
                run = 1
                best_days = 1
                for i in range(1, len(sorted_ordinals)):
                    if sorted_ordinals[i] == sorted_ordinals[i - 1] + 1:
                        run += 1
                        if run > best_days:
                            best_days = run
                    else:
                        run = 1

            # Heatmap for last weeks * 7 days
            heatmap_days = weeks * 7
            heatmap_start = today_date - timedelta(days=heatmap_days - 1)
            heatmap: list[dict[str, Any]] = []
            for offset in range(heatmap_days):
                d_str = (heatmap_start + timedelta(days=offset)).isoformat()
                has_w = d_str in workout_dates
                has_m = d_str in meal_dates
                has_wa = d_str in water_dates
                if not (has_w or has_m or has_wa):
                    level = 0
                elif has_w and (has_m or has_wa):
                    level = 3
                elif has_w or has_m:
                    level = 2
                else:
                    level = 1
                heatmap.append({"date": d_str, "level": level})

            # 2. Body check-ins: weightSeries and measuresSeries
            weight_series: list[dict[str, Any]] = []
            measures_series: list[dict[str, Any]] = []
            for r in db.execute(
                """
                SELECT checkin_date, weight_kg, waist_cm, hip_cm, chest_cm, arm_cm, thigh_cm
                FROM body_checkins
                WHERE user_id = ?
                ORDER BY checkin_date ASC
                """,
                (user_id,),
            ).fetchall():
                if r["weight_kg"] is not None:
                    weight_series.append({"date": r["checkin_date"], "weightKg": _clean_num(r["weight_kg"])})
                if any(
                    r[col] is not None for col in ("waist_cm", "hip_cm", "chest_cm", "arm_cm", "thigh_cm")
                ):
                    measures_series.append(
                        {
                            "date": r["checkin_date"],
                            "waistCm": _clean_num(r["waist_cm"]),
                            "hipCm": _clean_num(r["hip_cm"]),
                            "chestCm": _clean_num(r["chest_cm"]),
                            "armCm": _clean_num(r["arm_cm"]),
                            "thighCm": _clean_num(r["thigh_cm"]),
                        }
                    )

            # 3. Weekly consistency for the last `weeks` ISO weeks (Monday..Sunday)
            current_monday = today_date - timedelta(days=today_date.weekday())
            first_monday = current_monday - timedelta(days=(weeks - 1) * 7)
            weekly_consistency: list[dict[str, Any]] = []
            for w_idx in range(weeks):
                wk_start = first_monday + timedelta(days=w_idx * 7)
                workouts_cnt = 0
                kcal_sum = 0.0
                prot_sum = 0.0
                meal_day_cnt = 0
                water_sum = 0.0
                water_day_cnt = 0
                active_day_cnt = 0
                for d_off in range(7):
                    d_str = (wk_start + timedelta(days=d_off)).isoformat()
                    if d_str > today_str:
                        break
                    if d_str in active_dates:
                        active_day_cnt += 1
                    if d_str in workout_counts_by_date:
                        workouts_cnt += workout_counts_by_date[d_str]
                    if d_str in meal_totals_by_date:
                        kcal_sum += meal_totals_by_date[d_str][0]
                        prot_sum += meal_totals_by_date[d_str][1]
                        meal_day_cnt += 1
                    if d_str in water_by_date:
                        water_sum += round(water_by_date[d_str], 2)
                        water_day_cnt += 1
                weekly_consistency.append(
                    {
                        "weekStart": wk_start.isoformat(),
                        "workouts": workouts_cnt,
                        "strengthTarget": strength_target,
                        "kcalAvg": round(kcal_sum / meal_day_cnt, 1) if meal_day_cnt else 0.0,
                        "proteinAvg": round(prot_sum / meal_day_cnt, 1) if meal_day_cnt else 0.0,
                        "waterAvgL": round(water_sum / water_day_cnt, 2) if water_day_cnt else 0.0,
                        "activeDays": active_day_cnt,
                    }
                )

            # 4. PRs per exercise_norm (excluding undone workouts)
            cat_group_by_norm: dict[str, str] = {}
            for r in db.execute(
                """
                SELECT name_norm, muscle_group FROM exercises_catalog
                WHERE user_id IS NULL OR user_id = ?
                ORDER BY CASE WHEN user_id IS NULL THEN 0 ELSE 1 END ASC
                """,
                (user_id,),
            ).fetchall():
                if r["muscle_group"]:
                    cat_group_by_norm[r["name_norm"]] = r["muscle_group"]

            pr_by_norm: dict[str, dict[str, Any]] = {}
            # exercise_norm -> criterion -> (rank, record); see _merge_pr_records.
            records_by_norm: dict[str, dict[str, tuple[tuple[float, ...], dict[str, Any]]]] = {}
            for r in db.execute(
                """
                SELECT we.exercise_norm, we.exercise_name, we.muscle_group,
                       we.work_json, we.sets_json, wl.workout_date, wl.source
                FROM workout_exercises we
                JOIN workout_logs wl ON wl.id = we.workout_log_id
                WHERE wl.user_id = ? AND wl.undone_at IS NULL
                ORDER BY wl.workout_date DESC, wl.id DESC
                """,
                (user_id,),
            ).fetchall():
                work = json.loads(r["work_json"])
                if not work:
                    continue
                best_set_kg = -1.0
                best_set_reps = 0
                best_set_e1rm = -1.0
                for s in work:
                    if s.get("type") == "dropset":
                        continue
                    kg = float(s.get("kg") or 0)
                    reps = int(s.get("reps") or 0)
                    e1rm = kg if reps <= 1 else round(kg * (1.0 + reps / 30.0), 2)
                    if (e1rm, kg, reps) > (best_set_e1rm, best_set_kg, best_set_reps):
                        best_set_e1rm = e1rm
                        best_set_kg = round(kg, 2)
                        best_set_reps = reps
                if best_set_e1rm < 0:
                    continue
                norm = r["exercise_norm"]
                wdate = r["workout_date"]
                self._merge_pr_records(
                    records_by_norm.setdefault(norm, {}),
                    self._pr_record_sets(work, r["sets_json"], r["source"]),
                    wdate,
                    r["source"],
                )
                grp = r["muscle_group"] or cat_group_by_norm.get(norm, "")
                prev = pr_by_norm.get(norm)
                if prev is None or (best_set_e1rm, best_set_kg, wdate) > (
                    prev["bestE1rm"],
                    prev["bestKg"],
                    prev["date"],
                ):
                    pr_by_norm[norm] = {
                        "exercise": r["exercise_name"],
                        "muscleGroup": grp,
                        "bestKg": _clean_num(best_set_kg),
                        "bestReps": best_set_reps,
                        "bestE1rm": _clean_num(best_set_e1rm),
                        "date": wdate,
                    }
                    if r["source"].startswith("import"):
                        pr_by_norm[norm]["source"] = r["source"]

            # Additive: the set behind each record, over the whole history (null when it has none).
            for norm, item in pr_by_norm.items():
                held = records_by_norm.get(norm, {})
                item["records"] = {
                    key: held[key][1] if key in held else None for key in ("e1rm", "load", "reps")
                }

            prs = sorted(
                pr_by_norm.values(),
                key=lambda x: (-float(x["bestE1rm"]), -int(str(x["date"]).replace("-", "")), x["exercise"]),
            )

            return {
                "today": today_str,
                "weeks": weeks,
                "streak": {
                    "currentDays": current_days,
                    "bestDays": best_days,
                    "activeToday": active_today,
                },
                "heatmap": heatmap,
                "weightSeries": weight_series,
                "measuresSeries": measures_series,
                "weeklyConsistency": weekly_consistency,
                "prs": prs,
            }

    @staticmethod
    def _pr_record_sets(work: list[Any], sets_json: str | None, source: str) -> list[tuple[float, int]]:
        """(kg, reps) of each valid work set of one exercise in one workout, in their order.

        An import keeps every set in sets_json but only its 2 best by e1RM in work_json, where the
        heaviest single or the longest set can be missing. Warm-ups and drop sets never count, and a
        set outside the app limits (kg 0..1000, whole reps 1..100) is not a valid set.
        """
        rows: Any = work
        if source.startswith("import") and sets_json:
            try:
                rows = json.loads(sets_json) or work
            except ValueError:
                rows = work
        out: list[tuple[float, int]] = []
        for s in rows if isinstance(rows, list) else []:
            if not isinstance(s, dict) or s.get("type") in ("warmup", "dropset"):
                continue
            kg, reps = s.get("kg"), s.get("reps")
            if not all(
                isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
                for v in (kg, reps)
            ):
                continue
            if 0 <= kg <= 1000 and 1 <= reps <= 100 and reps == int(reps):
                out.append((round(float(kg), 2), int(reps)))
        return out

    @staticmethod
    def _merge_pr_records(
        held: dict[str, tuple[tuple[float, ...], dict[str, Any]]],
        sets: list[tuple[float, int]],
        day: str,
        source: str,
    ) -> None:
        """Keep, per criterion, the one set that holds the record: best e1RM (then load, reps), heaviest
        load (then reps) and most reps (then load). Rows come newest first and a tie never replaces, so
        an exact tie keeps the most recent day, as bestE1rm/date do. A loadless set only competes for
        reps: no 0 kg load record and no e1RM.
        """
        for kg, reps in sets:
            e1rm = kg if reps <= 1 else round(kg * (1.0 + reps / 30.0), 2)
            for key, rank in (("e1rm", (e1rm, kg, reps)), ("load", (kg, reps)), ("reps", (reps, kg))):
                if (key != "reps" and kg <= 0) or (key in held and rank <= held[key][0]):
                    continue
                record: dict[str, Any] = {"kg": _clean_num(kg), "reps": reps}
                if key == "e1rm":
                    record["e1rm"] = _clean_num(e1rm)
                record["date"] = day
                if source.startswith("import"):
                    record["source"] = source
                held[key] = (rank, record)

    def upsert_checkin(
        self,
        user_id: str,
        submission_id: str | None,
        digest: str | None,
        payload: dict[str, Any],
        *,
        today: date | None = None,
        now: int | None = None,
    ) -> ProfileWriteReceipt:
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            if submission_id is not None and digest is not None:
                existing = db.execute(
                    """
                    SELECT digest, status, response_json FROM idempotency_receipts
                    WHERE user_id = ? AND kind = 'checkin' AND submission_id = ?
                    """,
                    (user_id, submission_id),
                ).fetchone()
                if existing is not None:
                    if existing["digest"] != digest:
                        return ProfileWriteReceipt(status="conflict", body=None, replayed=False)
                    saved = (
                        json.loads(existing["response_json"])
                        if isinstance(existing["response_json"], str) and existing["response_json"]
                        else None
                    )
                    return ProfileWriteReceipt(status=existing["status"], body=saved, replayed=True)

            user = db.execute("SELECT timezone FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None:
                raise KeyError(f"unknown user_id: {user_id}")
            checkin_date = payload.get("date") or _today_for_tz(user["timezone"], today).isoformat()

            db.execute(
                """
                INSERT INTO body_checkins (
                    user_id, checkin_date, weight_kg, waist_cm, hip_cm,
                    chest_cm, arm_cm, thigh_cm, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, checkin_date) DO UPDATE SET
                    weight_kg = COALESCE(excluded.weight_kg, body_checkins.weight_kg),
                    waist_cm = COALESCE(excluded.waist_cm, body_checkins.waist_cm),
                    hip_cm = COALESCE(excluded.hip_cm, body_checkins.hip_cm),
                    chest_cm = COALESCE(excluded.chest_cm, body_checkins.chest_cm),
                    arm_cm = COALESCE(excluded.arm_cm, body_checkins.arm_cm),
                    thigh_cm = COALESCE(excluded.thigh_cm, body_checkins.thigh_cm),
                    updated_at = excluded.updated_at
                """,
                (
                    user_id,
                    checkin_date,
                    payload.get("weightKg"),
                    payload.get("waistCm"),
                    payload.get("hipCm"),
                    payload.get("chestCm"),
                    payload.get("armCm"),
                    payload.get("thighCm"),
                    ts,
                ),
            )
            row = db.execute(
                """
                SELECT checkin_date, weight_kg, waist_cm, hip_cm, chest_cm, arm_cm, thigh_cm
                FROM body_checkins
                WHERE user_id = ? AND checkin_date = ?
                """,
                (user_id, checkin_date),
            ).fetchone()
            body = {
                "ok": True,
                "status": "saved",
                "checkin": {
                    "date": row["checkin_date"],
                    "weightKg": _clean_num(row["weight_kg"]),
                    "waistCm": _clean_num(row["waist_cm"]),
                    "hipCm": _clean_num(row["hip_cm"]),
                    "chestCm": _clean_num(row["chest_cm"]),
                    "armCm": _clean_num(row["arm_cm"]),
                    "thighCm": _clean_num(row["thigh_cm"]),
                },
            }
            if submission_id is not None and digest is not None:
                db.execute(
                    """
                    INSERT INTO idempotency_receipts
                        (user_id, kind, submission_id, digest, status, response_json, created_at)
                    VALUES (?, 'checkin', ?, ?, 'saved', ?, ?)
                    """,
                    (
                        user_id,
                        submission_id,
                        digest,
                        json.dumps(body, ensure_ascii=False, separators=(",", ":")),
                        ts,
                    ),
                )
            return ProfileWriteReceipt(status="saved", body=body, replayed=False)

    def list_custom_foods_and_favorites(self, user_id: str) -> dict[str, Any]:
        with self.connect() as db:
            foods = [
                _custom_food_object(r)
                for r in db.execute(
                    "SELECT * FROM user_foods WHERE user_id = ? ORDER BY id ASC",
                    (user_id,),
                ).fetchall()
            ]
            favorites = [
                _favorite_object(r)
                for r in db.execute(
                    "SELECT * FROM food_favorites WHERE user_id = ? ORDER BY id ASC",
                    (user_id,),
                ).fetchall()
            ]
            return {"foods": foods, "favorites": favorites}

    def save_custom_food(
        self,
        user_id: str,
        payload: dict[str, Any],
        *,
        now: int | None = None,
    ) -> tuple[bool, dict[str, Any]]:
        ts = int(time.time()) if now is None else now
        clean_name = str(payload["name"]).strip()
        fn = food_norm(clean_name)
        with self.connect(write=True) as db:
            existing = db.execute(
                "SELECT id, barcode FROM user_foods WHERE user_id = ? AND name_norm = ?",
                (user_id, fn),
            ).fetchone()
            _check_food_edit(payload, existing)
            created = existing is None
            _check_food_name(db, user_id, fn)
            barcode = existing["barcode"] if existing else None
            if "barcode" in payload:
                new_code = _canonical_barcode(payload["barcode"])
                if new_code:
                    if barcode and barcode != new_code:
                        raise FoodValidationError("clear the existing barcode first", path="barcode")
                    if db.execute("SELECT 1 FROM taco_foods WHERE name_norm = ?", (fn,)).fetchone():
                        raise FoodValidationError("name already used by a catalog food", path="name")
                    if db.execute(
                        "SELECT 1 FROM user_foods WHERE user_id = ? AND barcode = ? AND name_norm <> ?",
                        (user_id, new_code, fn),
                    ).fetchone():
                        raise FoodValidationError("barcode already linked to another food", path="barcode")
                barcode = new_code
            db.execute(
                """
                INSERT INTO user_foods (
                    user_id, name, name_norm, base_unit, base_qty,
                    kcal, protein_g, carbs_g, fat_g, fiber_g,
                    household_unit, per_household, created_at, barcode
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, name_norm) DO UPDATE SET
                    name = excluded.name,
                    base_unit = excluded.base_unit,
                    base_qty = excluded.base_qty,
                    kcal = excluded.kcal,
                    protein_g = excluded.protein_g,
                    carbs_g = excluded.carbs_g,
                    fat_g = excluded.fat_g,
                    fiber_g = excluded.fiber_g,
                    household_unit = excluded.household_unit,
                    per_household = excluded.per_household,
                    barcode = excluded.barcode
                """,
                (
                    user_id,
                    clean_name,
                    fn,
                    payload["baseUnit"],
                    float(payload["baseQty"]),
                    float(payload["kcal"]),
                    float(payload["protein"]),
                    float(payload["carbs"]),
                    float(payload["fat"]),
                    float(payload.get("fiber", 0.0)),
                    payload.get("altUnit"),
                    payload.get("altUnitQty"),
                    ts,
                    barcode,
                ),
            )
            row = db.execute(
                "SELECT * FROM user_foods WHERE user_id = ? AND name_norm = ?",
                (user_id, fn),
            ).fetchone()
            return created, _custom_food_object(row)

    def delete_custom_food(self, user_id: str, food_id: int) -> bool:
        with self.connect(write=True) as db:
            cur = db.execute(
                "DELETE FROM user_foods WHERE id = ? AND user_id = ?",
                (food_id, user_id),
            )
            return cur.rowcount > 0

    def save_food_favorite(
        self,
        user_id: str,
        payload: dict[str, Any],
        *,
        now: int | None = None,
    ) -> tuple[bool, dict[str, Any]]:
        ts = int(time.time()) if now is None else now
        clean_name = str(payload["name"]).strip()
        fn = food_norm(clean_name)
        items = payload["items"]
        servings = payload.get("servings")
        with self.connect(write=True) as db:
            existing = db.execute(
                "SELECT id, servings FROM food_favorites WHERE user_id = ? AND name_norm = ?",
                (user_id, fn),
            ).fetchone()
            _check_food_edit(payload, existing)
            created = existing is None
            if existing and existing["servings"] is not None and servings is None:
                raise FoodValidationError("servings required to edit a recipe", path="servings")
            if (
                servings is not None
                and db.execute(
                    "SELECT 1 FROM taco_foods WHERE name_norm = ? "
                    "UNION ALL SELECT 1 FROM user_foods WHERE user_id = ? AND name_norm = ?",
                    (fn, user_id, fn),
                ).fetchone()
            ):
                raise FoodValidationError("name already used by a food", path="name")
            k = p = c = f = fib = 0.0
            ingredient_errors: list[dict[str, str]] = []
            for idx, ing in enumerate(items):
                food_name = str(ing["food"])
                ing_unit = ing.get("unit")
                try:
                    m = self._resolve_food_macros(db, user_id, food_name, float(ing["qty"]), ing_unit)
                except _IncompatibleFoodUnitError as exc:
                    ingredient_errors.append({"path": f"items[{idx}].unit", "message": str(exc)})
                    continue
                except FoodValidationError as exc:
                    ingredient_errors.append({"path": f"items[{idx}]", "message": str(exc)})
                    continue
                if m is None:
                    ingredient_errors.append(
                        {"path": f"items[{idx}].food", "message": f"unknown food: {food_name!r}"}
                    )
                    continue
                k += m[0]
                p += m[1]
                c += m[2]
                f += m[3]
                fib += m[4]
            if ingredient_errors:
                raise FoodValidationError("invalid favorite ingredients", errors=ingredient_errors)
            if not all(math.isfinite(v) for v in (k, p, c, f, fib)):
                raise FoodValidationError("calculated favorite totals must be finite", path="items")
            db.execute(
                """
                INSERT INTO food_favorites
                    (user_id, name, name_norm, items_json, kcal, protein_g, carbs_g, fat_g,
                     fiber_g, servings, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, name_norm) DO UPDATE SET
                    name = excluded.name,
                    items_json = excluded.items_json,
                    kcal = excluded.kcal,
                    protein_g = excluded.protein_g,
                    carbs_g = excluded.carbs_g,
                    fat_g = excluded.fat_g,
                    fiber_g = excluded.fiber_g,
                    servings = excluded.servings
                """,
                (
                    user_id,
                    clean_name,
                    fn,
                    json.dumps(items, ensure_ascii=False),
                    k,
                    p,
                    c,
                    f,
                    fib,
                    servings,
                    ts,
                ),
            )
            row = db.execute(
                "SELECT * FROM food_favorites WHERE user_id = ? AND name_norm = ?",
                (user_id, fn),
            ).fetchone()
            return created, _favorite_object(row)

    def delete_food_favorite(self, user_id: str, favorite_id: int) -> bool:
        with self.connect(write=True) as db:
            cur = db.execute(
                "DELETE FROM food_favorites WHERE id = ? AND user_id = ?",
                (favorite_id, user_id),
            )
            return cur.rowcount > 0

    # ---- Closed Friends Leagues & Monthly Seasons (Phase 6) ------------------------------------

    @staticmethod
    def _generate_unique_invite_code(db: sqlite3.Connection) -> str:
        for _ in range(32):
            code = "".join(secrets.choice(LEAGUE_INVITE_ALPHABET) for _ in range(LEAGUE_INVITE_LEN))
            exists = db.execute("SELECT 1 FROM leagues WHERE invite_code = ?", (code,)).fetchone()
            if exists is None:
                return code
        raise RuntimeError("failed to generate unique league invite code")

    @staticmethod
    def _month_bounds(month_str: str) -> tuple[str, str]:
        year = int(month_str[:4])
        month_num = int(month_str[5:7])
        last_day = calendar.monthrange(year, month_num)[1]
        return f"{year:04d}-{month_num:02d}-01", f"{year:04d}-{month_num:02d}-{last_day:02d}"

    @staticmethod
    def _compute_member_season_score(
        db: sqlite3.Connection,
        user_id: str,
        month_start: str,
        month_end: str,
    ) -> dict[str, Any]:
        # 1. Active goals effective up to month_end (newest start_date first)
        goal_rows = db.execute(
            """
            SELECT start_date, protein_g, water_l
            FROM user_goals
            WHERE user_id = ? AND start_date <= ?
            ORDER BY start_date DESC, created_at DESC, rowid DESC
            """,
            (user_id, month_end),
        ).fetchall()

        def _active_goal_on(d_str: str) -> tuple[float | None, float | None]:
            for g in goal_rows:
                if g["start_date"] <= d_str:
                    p = float(g["protein_g"]) if g["protein_g"] is not None else None
                    w = float(g["water_l"]) if g["water_l"] is not None else None
                    return p, w
            return None, None

        # 2. Workouts: +30 per distinct day in month with active workout_log
        workout_dates = {
            str(r["workout_date"])
            for r in db.execute(
                """
                SELECT DISTINCT workout_date
                FROM workout_logs
                WHERE user_id = ?
                  AND undone_at IS NULL
                  AND source NOT LIKE 'import%'
                  AND workout_date >= ?
                  AND workout_date <= ?
                """,
                (user_id, month_start, month_end),
            ).fetchall()
        }
        workouts_count = len(workout_dates)
        workout_pts = workouts_count * LEAGUE_SEASON_RULES["workoutDay"]

        # 3. Nutrition: +15 per distinct meal day + 5 bonus if protein_g >= 85% of active goal
        meal_dates: set[str] = set()
        nutrition_pts = 0
        for r in db.execute(
            """
            SELECT meal_date, COALESCE(SUM(protein_g), 0) AS protein_g
            FROM meal_logs
            WHERE user_id = ?
              AND meal_date >= ?
              AND meal_date <= ?
            GROUP BY meal_date
            """,
            (user_id, month_start, month_end),
        ).fetchall():
            d_str = str(r["meal_date"])
            meal_dates.add(d_str)
            nutrition_pts += LEAGUE_SEASON_RULES["nutritionDay"]
            goal_protein, _ = _active_goal_on(d_str)
            if (
                goal_protein is not None
                and goal_protein > 0
                and float(r["protein_g"]) + 1e-9 >= goal_protein * 0.85
            ):
                nutrition_pts += LEAGUE_SEASON_RULES["proteinBonus"]

        # 4. Hydration: +10 per distinct day with water > 0 (set/delta) + 5 bonus if >= 100% goal
        water_by_date: dict[str, float] = {}
        for r in db.execute(
            """
            SELECT log_date, mode, amount_l
            FROM water_logs
            WHERE user_id = ?
              AND log_date >= ?
              AND log_date <= ?
            ORDER BY log_date ASC, created_at ASC, rowid ASC
            """,
            (user_id, month_start, month_end),
        ).fetchall():
            d_str = str(r["log_date"])
            if r["mode"] == "set":
                water_by_date[d_str] = float(r["amount_l"])
            else:
                water_by_date[d_str] = water_by_date.get(d_str, 0.0) + float(r["amount_l"])

        positive_water_dates: set[str] = set()
        water_pts = 0
        for d_str, total_l in water_by_date.items():
            if total_l > 0:
                positive_water_dates.add(d_str)
                water_pts += LEAGUE_SEASON_RULES["waterDay"]
                _, goal_water = _active_goal_on(d_str)
                if goal_water is not None and goal_water > 0 and total_l + 1e-9 >= goal_water:
                    water_pts += LEAGUE_SEASON_RULES["waterBonus"]

        # 5. Streaks within the month: contiguous active days -> (run_len // 7) * 20
        active_dates = workout_dates | meal_dates | positive_water_dates
        active_days = len(active_dates)
        streak_pts = 0
        if active_dates:
            ordinals = sorted(date.fromisoformat(d).toordinal() for d in active_dates)
            run_len = 1
            for idx in range(1, len(ordinals)):
                if ordinals[idx] == ordinals[idx - 1] + 1:
                    run_len += 1
                else:
                    streak_pts += (run_len // 7) * LEAGUE_SEASON_RULES["streak7Days"]
                    run_len = 1
            streak_pts += (run_len // 7) * LEAGUE_SEASON_RULES["streak7Days"]

        # 6. Personal PRs: +25 per distinct exercise_norm (max 1x/exercise/month, active logs, e1rm > 0)
        # Imported history only raises the bar: it never stands in for the app's own history, so a
        # made-up file with tiny loads cannot turn a first app workout into PRs.
        prior_app_max: dict[str, float] = {}
        prior_import_max: dict[str, float] = {}
        for r in db.execute(
            """
            SELECT we.exercise_norm,
                   MAX(CASE WHEN wl.source NOT LIKE 'import%' AND wl.workout_date < ?
                            THEN we.best_e1rm END) AS app_max,
                   MAX(CASE WHEN wl.source LIKE 'import%' THEN we.best_e1rm END) AS import_max
            FROM workout_exercises we
            JOIN workout_logs wl ON wl.id = we.workout_log_id
            WHERE wl.user_id = ?
              AND wl.undone_at IS NULL
              AND wl.workout_date <= ?
              AND we.best_e1rm IS NOT NULL
              AND we.best_e1rm > 0
            GROUP BY we.exercise_norm
            """,
            (month_start, user_id, month_end),
        ).fetchall():
            if r["app_max"] is not None:
                prior_app_max[str(r["exercise_norm"])] = float(r["app_max"])
            if r["import_max"] is not None:
                prior_import_max[str(r["exercise_norm"])] = float(r["import_max"])

        month_days_by_norm: dict[str, list[tuple[str, float]]] = {}
        for r in db.execute(
            """
            SELECT we.exercise_norm, wl.workout_date,
                   MAX(we.best_e1rm) AS day_e1rm
            FROM workout_exercises we
            JOIN workout_logs wl ON wl.id = we.workout_log_id
            WHERE wl.user_id = ?
              AND wl.undone_at IS NULL
              AND wl.source NOT LIKE 'import%'
              AND wl.workout_date >= ?
              AND wl.workout_date <= ?
              AND we.best_e1rm IS NOT NULL
              AND we.best_e1rm > 0
            GROUP BY we.exercise_norm, wl.workout_date
            ORDER BY wl.workout_date ASC
            """,
            (user_id, month_start, month_end),
        ).fetchall():
            month_days_by_norm.setdefault(str(r["exercise_norm"]), []).append(
                (str(r["workout_date"]), float(r["day_e1rm"]))
            )

        pr_count = 0
        for norm, day_entries in month_days_by_norm.items():
            imported_max = prior_import_max.get(norm, 0.0)
            if norm in prior_app_max:
                if max(val for _d, val in day_entries) > max(prior_app_max[norm], imported_max):
                    pr_count += 1
            elif len(day_entries) >= 2:
                first_date, first_e1rm = day_entries[0]
                bar = max(first_e1rm, imported_max)
                if any(d > first_date and val > bar for d, val in day_entries[1:]):
                    pr_count += 1
        pr_pts = pr_count * LEAGUE_SEASON_RULES["personalPr"]

        total_points = workout_pts + nutrition_pts + water_pts + streak_pts + pr_pts
        return {
            "totalPoints": total_points,
            "breakdown": {
                "workouts": workout_pts,
                "nutrition": nutrition_pts,
                "water": water_pts,
                "streaks": streak_pts,
                "prs": pr_pts,
            },
            "workoutsCount": workouts_count,
            "activeDays": active_days,
            "prCount": pr_count,
        }

    def _build_league_leaderboard(
        self,
        db: sqlite3.Connection,
        league_id: str,
        viewer_user_id: str,
        month_start: str,
        month_end: str,
    ) -> list[dict[str, Any]]:
        members = db.execute(
            """
            SELECT lm.user_id, lm.role, lm.joined_at, u.slug, u.display_name
            FROM league_members lm
            JOIN users u ON u.id = lm.user_id
            WHERE lm.league_id = ? AND u.is_active = 1
            ORDER BY lm.joined_at ASC, u.slug ASC
            """,
            (league_id,),
        ).fetchall()

        scored: list[tuple[tuple[int, int, int, int, int, str], dict[str, Any]]] = []
        for m in members:
            score = self._compute_member_season_score(db, str(m["user_id"]), month_start, month_end)
            sort_key = (
                -int(score["totalPoints"]),
                -int(score["activeDays"]),
                -int(score["workoutsCount"]),
                -int(score["prCount"]),
                int(m["joined_at"]),
                str(m["slug"]),
            )
            entry = {
                "rank": 0,
                "displayName": str(m["display_name"]),
                "slug": str(m["slug"]),
                "isMe": str(m["user_id"]) == viewer_user_id,
                "role": str(m["role"]),
                "totalPoints": int(score["totalPoints"]),
                "breakdown": score["breakdown"],
                "workoutsCount": int(score["workoutsCount"]),
                "activeDays": int(score["activeDays"]),
                "prCount": int(score["prCount"]),
            }
            scored.append((sort_key, entry))

        scored.sort(key=lambda item: item[0])
        leaderboard: list[dict[str, Any]] = []
        prev_perf: tuple[int, int, int, int] | None = None
        current_rank = 0
        for idx, (_key, entry) in enumerate(scored):
            perf = (
                entry["totalPoints"],
                entry["activeDays"],
                entry["workoutsCount"],
                entry["prCount"],
            )
            if perf != prev_perf:
                current_rank = idx + 1
                prev_perf = perf
            entry["rank"] = current_rank
            leaderboard.append(entry)
        return leaderboard

    def list_leagues(
        self,
        user_id: str,
        *,
        month: str | None = None,
        today: date | None = None,
    ) -> list[dict[str, Any]]:
        with self.connect() as db:
            db.execute("BEGIN")
            try:
                user = db.execute("SELECT timezone FROM users WHERE id = ?", (user_id,)).fetchone()
                if user is None:
                    raise KeyError(f"unknown user_id: {user_id}")
                month_str = month or _today_for_tz(user["timezone"], today).strftime("%Y-%m")
                month_start, month_end = self._month_bounds(month_str)

                rows = db.execute(
                    """
                    SELECT l.id, l.name, l.invite_code, lm.role, lm.joined_at
                    FROM league_members lm
                    JOIN leagues l ON l.id = lm.league_id
                    WHERE lm.user_id = ?
                    ORDER BY lm.joined_at ASC, l.created_at ASC, l.id ASC
                    """,
                    (user_id,),
                ).fetchall()

                result: list[dict[str, Any]] = []
                for r in rows:
                    lid = str(r["id"])
                    board = self._build_league_leaderboard(db, lid, user_id, month_start, month_end)
                    me = next((item for item in board if item["isMe"]), None)
                    leader_pts = board[0]["totalPoints"] if board else 0
                    result.append(
                        {
                            "id": lid,
                            "name": str(r["name"]),
                            "inviteCode": str(r["invite_code"]),
                            "role": str(r["role"]),
                            "memberCount": len(board),
                            "month": month_str,
                            "myRank": me["rank"] if me is not None else None,
                            "myPoints": me["totalPoints"] if me is not None else 0,
                            "leaderPoints": leader_pts,
                        }
                    )
                return result
            finally:
                if db.in_transaction:
                    db.execute("ROLLBACK")

    def create_league(
        self,
        user_id: str,
        name: str,
        *,
        now: int | None = None,
    ) -> tuple[str, dict[str, Any] | None]:
        ts = int(time.time()) if now is None else now
        clean_name = name.strip()
        with self.connect(write=True) as db:
            current_count = db.execute(
                """
                SELECT COUNT(*)
                FROM league_members lm
                JOIN leagues l ON l.id = lm.league_id
                JOIN users u ON u.id = lm.user_id
                WHERE lm.user_id = ? AND u.is_active = 1
                """,
                (user_id,),
            ).fetchone()[0]
            if current_count >= LEAGUE_MAX_PER_USER:
                return "user_limit", None
            league_id = uuid.uuid4().hex
            invite_code = self._generate_unique_invite_code(db)
            db.execute(
                """
                INSERT INTO leagues (id, name, invite_code, owner_user_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (league_id, clean_name, invite_code, user_id, ts, ts),
            )
            db.execute(
                """
                INSERT INTO league_members (league_id, user_id, role, joined_at)
                VALUES (?, ?, 'owner', ?)
                """,
                (league_id, user_id, ts),
            )
            return (
                "created",
                {
                    "id": league_id,
                    "name": clean_name,
                    "inviteCode": invite_code,
                    "role": "owner",
                    "memberCount": 1,
                    "createdAt": ts,
                },
            )

    def join_league(
        self,
        user_id: str,
        invite_code: str,
        *,
        now: int | None = None,
    ) -> tuple[str, dict[str, Any] | None]:
        ts = int(time.time()) if now is None else now
        scope = f"league_join:{user_id}"
        cutoff = ts - LEAGUE_JOIN_WINDOW
        with self.connect(write=True) as db:
            existing_league = db.execute(
                """
                SELECT l.id, l.name, l.invite_code, l.created_at, lm.role
                FROM leagues l
                JOIN league_members lm ON lm.league_id = l.id AND lm.user_id = ?
                WHERE l.invite_code = ?
                """,
                (user_id, invite_code),
            ).fetchone()
            if existing_league is not None:
                league_id = str(existing_league["id"])
                member_count = db.execute(
                    """
                    SELECT COUNT(*)
                    FROM league_members lm
                    JOIN users u ON u.id = lm.user_id
                    WHERE lm.league_id = ? AND u.is_active = 1
                    """,
                    (league_id,),
                ).fetchone()[0]
                return (
                    "already_member",
                    {
                        "id": league_id,
                        "name": str(existing_league["name"]),
                        "inviteCode": str(existing_league["invite_code"]),
                        "role": str(existing_league["role"]),
                        "memberCount": int(member_count),
                        "createdAt": int(existing_league["created_at"]),
                    },
                )

            db.execute(
                "DELETE FROM login_attempts WHERE scope_key = ? AND attempted_at <= ?",
                (scope, cutoff),
            )
            attempts = db.execute(
                "SELECT COUNT(*) FROM login_attempts WHERE scope_key = ?", (scope,)
            ).fetchone()[0]
            if attempts >= LEAGUE_JOIN_LIMIT:
                return "rate_limited", None

            league = db.execute(
                "SELECT id, name, invite_code, created_at FROM leagues WHERE invite_code = ?",
                (invite_code,),
            ).fetchone()
            if league is None:
                db.execute(
                    "INSERT INTO login_attempts (scope_key, attempted_at) VALUES (?, ?)",
                    (scope, ts),
                )
                return "not_found", None

            league_id = str(league["id"])
            active_members = db.execute(
                """
                SELECT COUNT(*)
                FROM league_members lm
                JOIN users u ON u.id = lm.user_id
                WHERE lm.league_id = ? AND u.is_active = 1
                """,
                (league_id,),
            ).fetchone()[0]
            if active_members >= LEAGUE_MAX_MEMBERS:
                return "league_full", None

            user_leagues = db.execute(
                """
                SELECT COUNT(*)
                FROM league_members lm
                JOIN leagues l ON l.id = lm.league_id
                JOIN users u ON u.id = lm.user_id
                WHERE lm.user_id = ? AND u.is_active = 1
                """,
                (user_id,),
            ).fetchone()[0]
            if user_leagues >= LEAGUE_MAX_PER_USER:
                return "user_limit", None

            db.execute(
                """
                INSERT INTO league_members (league_id, user_id, role, joined_at)
                VALUES (?, ?, 'member', ?)
                """,
                (league_id, user_id, ts),
            )
            member_count = db.execute(
                """
                SELECT COUNT(*)
                FROM league_members lm
                JOIN users u ON u.id = lm.user_id
                WHERE lm.league_id = ? AND u.is_active = 1
                """,
                (league_id,),
            ).fetchone()[0]
            return (
                "joined",
                {
                    "id": league_id,
                    "name": str(league["name"]),
                    "inviteCode": str(league["invite_code"]),
                    "role": "member",
                    "memberCount": int(member_count),
                    "createdAt": int(league["created_at"]),
                },
            )

    def get_league_detail(
        self,
        user_id: str,
        league_id: str,
        *,
        month: str | None = None,
        today: date | None = None,
    ) -> dict[str, Any] | None:
        with self.connect() as db:
            db.execute("BEGIN")
            try:
                user = db.execute("SELECT timezone FROM users WHERE id = ?", (user_id,)).fetchone()
                if user is None:
                    raise KeyError(f"unknown user_id: {user_id}")
                row = db.execute(
                    """
                    SELECT l.id, l.name, l.invite_code, l.created_at, lm.role
                    FROM league_members lm
                    JOIN leagues l ON l.id = lm.league_id
                    WHERE lm.league_id = ? AND lm.user_id = ?
                    """,
                    (league_id, user_id),
                ).fetchone()
                if row is None:
                    return None

                month_str = month or _today_for_tz(user["timezone"], today).strftime("%Y-%m")
                month_start, month_end = self._month_bounds(month_str)
                leaderboard = self._build_league_leaderboard(db, league_id, user_id, month_start, month_end)
                return {
                    "league": {
                        "id": str(row["id"]),
                        "name": str(row["name"]),
                        "inviteCode": str(row["invite_code"]),
                        "role": str(row["role"]),
                        "memberCount": len(leaderboard),
                        "createdAt": int(row["created_at"]),
                    },
                    "season": {
                        "month": month_str,
                        "startDate": month_start,
                        "endDate": month_end,
                        "rules": dict(LEAGUE_SEASON_RULES),
                    },
                    "leaderboard": leaderboard,
                }
            finally:
                if db.in_transaction:
                    db.execute("ROLLBACK")

    def leave_league(
        self,
        user_id: str,
        league_id: str,
        *,
        now: int | None = None,
    ) -> tuple[str, dict[str, Any] | None]:
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            membership = db.execute(
                "SELECT role FROM league_members WHERE league_id = ? AND user_id = ?",
                (league_id, user_id),
            ).fetchone()
            if membership is None:
                return "not_found", None

            self._purge_league_reactions(db, league_id, user_id)
            self._leave_league_challenges(db, league_id, user_id, ts)
            db.execute(
                "DELETE FROM league_members WHERE league_id = ? AND user_id = ?",
                (league_id, user_id),
            )
            next_member = db.execute(
                """
                SELECT lm.user_id
                FROM league_members lm
                JOIN users u ON u.id = lm.user_id
                WHERE lm.league_id = ? AND u.is_active = 1
                ORDER BY lm.joined_at ASC, lm.rowid ASC
                LIMIT 1
                """,
                (league_id,),
            ).fetchone()
            if next_member is None:
                db.execute("DELETE FROM leagues WHERE id = ?", (league_id,))
                return "left", {"ok": True, "leagueDeleted": True}

            if str(membership["role"]) == "owner":
                next_owner_id = str(next_member["user_id"])
                db.execute(
                    "UPDATE league_members SET role = 'owner' WHERE league_id = ? AND user_id = ?",
                    (league_id, next_owner_id),
                )
                db.execute(
                    "UPDATE leagues SET owner_user_id = ?, updated_at = ? WHERE id = ?",
                    (next_owner_id, ts, league_id),
                )
            return "left", {"ok": True, "leagueDeleted": False}

    @staticmethod
    def _leave_league_challenges(db: sqlite3.Connection, league_id: str, user_id: str, ts: int) -> None:
        """Leaving the league or being removed is a soft leave of every challenge in it.

        The row and its frozen (private) water goal stay, so coming back through a new invite and
        re-entering a challenge keeps the higher of the old and the current goal, exactly like
        leaving and re-entering the challenge itself (spec bloco 3, section 7).
        """
        db.execute(
            """
            UPDATE league_challenge_participants SET left_at = ?
            WHERE user_id = ? AND left_at IS NULL
              AND challenge_id IN (SELECT id FROM league_challenges WHERE league_id = ?)
            """,
            (ts, user_id, league_id),
        )

    # ---- League milestones feed (spec bloco 3, section 6) -------------------------------------

    @staticmethod
    def _purge_league_reactions(db: sqlite3.Connection, league_id: str, user_id: str) -> None:
        """Fires given and received by this person in this league (leaving, removal).

        Turning sharing off removes only the fires received, in its own query.
        """
        db.execute(
            "DELETE FROM league_reactions "
            "WHERE league_id = ? AND (subject_user_id = ? OR reactor_user_id = ?)",
            (league_id, user_id, user_id),
        )

    @staticmethod
    def _league_viewer(db: sqlite3.Connection, league_id: str, user_id: str) -> sqlite3.Row | None:
        return db.execute(
            """
            SELECT lm.role, lm.feed_since, u.timezone
            FROM league_members lm JOIN users u ON u.id = lm.user_id
            WHERE lm.league_id = ? AND lm.user_id = ?
            """,
            (league_id, user_id),
        ).fetchone()

    def _visible_feed_events(
        self,
        db: sqlite3.Connection,
        league_id: str,
        *,
        only_slug: str | None = None,
        today: date | None = None,
    ) -> list[dict[str, Any]]:
        """Events of everyone in the league who shares and is active, each tagged with its owner."""
        members = db.execute(
            """
            SELECT lm.user_id, lm.feed_since, u.slug, u.display_name, u.timezone
            FROM league_members lm JOIN users u ON u.id = lm.user_id
            WHERE lm.league_id = ? AND lm.feed_since IS NOT NULL AND u.is_active = 1
              AND (? IS NULL OR u.slug = ?)
            """,
            (league_id, only_slug, only_slug),
        ).fetchall()
        out: list[dict[str, Any]] = []
        for m in members:
            local_today = _today_for_tz(m["timezone"], today)
            for ev in member_events(
                db,
                str(m["user_id"]),
                local_today,
                str(m["feed_since"]),
                normalize_group=normalize_muscle_group,
            ):
                ev.update(
                    {
                        "slug": str(m["slug"]),
                        "displayName": str(m["display_name"]),
                        "_subject": str(m["user_id"]),
                    }
                )
                out.append(ev)
        return out

    def get_league_feed(
        self, user_id: str, league_id: str, *, today: date | None = None
    ) -> dict[str, Any] | None:
        with self.connect() as db:
            db.execute("BEGIN")
            try:
                viewer = self._league_viewer(db, league_id, user_id)
                if viewer is None:
                    return None
                events = sort_events(self._visible_feed_events(db, league_id, today=today))
                fires: dict[tuple[str, str], int] = {}
                mine: set[tuple[str, str]] = set()
                for r in db.execute(
                    """
                    SELECT r.subject_user_id, r.event_key, r.reactor_user_id
                    FROM league_reactions r JOIN users u ON u.id = r.reactor_user_id
                    WHERE r.league_id = ? AND u.is_active = 1
                    """,
                    (league_id,),
                ):
                    pair = (str(r["subject_user_id"]), str(r["event_key"]))
                    fires[pair] = fires.get(pair, 0) + 1
                    if str(r["reactor_user_id"]) == user_id:
                        mine.add(pair)
                shown = []
                for ev in events:
                    pair = (ev["_subject"], ev["key"])
                    shown.append(
                        {
                            "key": ev["key"],
                            "slug": ev["slug"],
                            "displayName": ev["displayName"],
                            "kind": ev["kind"],
                            "date": ev["date"],
                            "label": ev["label"],
                            "fires": fires.get(pair, 0),
                            "mine": pair in mine,
                        }
                    )
                return {"sharing": viewer["feed_since"] is not None, "events": shown}
            finally:
                if db.in_transaction:
                    db.execute("ROLLBACK")

    def set_feed_sharing(
        self, user_id: str, league_id: str, enabled: bool, *, today: date | None = None
    ) -> dict[str, Any] | None:
        with self.connect(write=True) as db:
            viewer = self._league_viewer(db, league_id, user_id)
            if viewer is None:
                return None
            if enabled:
                if viewer["feed_since"] is None:  # already on: keep the original day
                    since = _today_for_tz(viewer["timezone"], today).isoformat()
                    db.execute(
                        "UPDATE league_members SET feed_since = ? WHERE league_id = ? AND user_id = ?",
                        (since, league_id, user_id),
                    )
            else:
                db.execute(
                    "UPDATE league_members SET feed_since = NULL WHERE league_id = ? AND user_id = ?",
                    (league_id, user_id),
                )
                db.execute(
                    "DELETE FROM league_reactions WHERE league_id = ? AND subject_user_id = ?",
                    (league_id, user_id),
                )
            return {"sharing": enabled}

    def set_league_reaction(
        self,
        user_id: str,
        league_id: str,
        slug: str,
        key: str,
        on: bool,
        *,
        now: int | None = None,
        today: date | None = None,
    ) -> str:
        """`ok`, `not_found` (not a member / no such visible event) or `self` (own event)."""
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            if self._league_viewer(db, league_id, user_id) is None:
                return "not_found"
            if EVENT_KEY_RE.fullmatch(key) is None:
                return "not_found"
            subject = db.execute(
                """
                SELECT lm.user_id FROM league_members lm JOIN users u ON u.id = lm.user_id
                WHERE lm.league_id = ? AND u.slug = ?
                """,
                (league_id, slug),
            ).fetchone()
            if subject is None:
                return "not_found"
            subject_id = str(subject["user_id"])
            if subject_id == user_id:
                return "self"
            visible = self._visible_feed_events(db, league_id, only_slug=slug, today=today)
            if not any(ev["key"] == key for ev in visible):
                return "not_found"
            if on:
                db.execute(
                    """
                    INSERT OR IGNORE INTO league_reactions
                        (league_id, subject_user_id, event_key, reactor_user_id, created_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (league_id, subject_id, key, user_id, ts),
                )
            else:
                db.execute(
                    """
                    DELETE FROM league_reactions
                    WHERE league_id = ? AND subject_user_id = ? AND event_key = ? AND reactor_user_id = ?
                    """,
                    (league_id, subject_id, key, user_id),
                )
            return "ok"

    def remove_league_member(self, user_id: str, league_id: str, slug: str, *, now: int | None = None) -> str:
        """Owner-only removal. `removed`, `not_found`, `forbidden` or `self`."""
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            viewer = self._league_viewer(db, league_id, user_id)
            if viewer is None:
                return "not_found"
            if str(viewer["role"]) != "owner":
                return "forbidden"
            target = db.execute(
                """
                SELECT lm.user_id FROM league_members lm JOIN users u ON u.id = lm.user_id
                WHERE lm.league_id = ? AND u.slug = ?
                """,
                (league_id, slug),
            ).fetchone()
            if target is None:
                return "not_found"
            target_id = str(target["user_id"])
            if target_id == user_id:
                return "self"
            self._purge_league_reactions(db, league_id, target_id)
            self._leave_league_challenges(db, league_id, target_id, ts)
            db.execute(
                "DELETE FROM league_members WHERE league_id = ? AND user_id = ?", (league_id, target_id)
            )
            return "removed"

    def rotate_league_code(
        self,
        user_id: str,
        league_id: str,
        *,
        now: int | None = None,
    ) -> tuple[str, str | None]:
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            membership = db.execute(
                "SELECT role FROM league_members WHERE league_id = ? AND user_id = ?",
                (league_id, user_id),
            ).fetchone()
            if membership is None:
                return "not_found", None
            if str(membership["role"]) != "owner":
                return "forbidden", None
            new_code = self._generate_unique_invite_code(db)
            db.execute(
                "UPDATE leagues SET invite_code = ?, updated_at = ? WHERE id = ?",
                (new_code, ts, league_id),
            )
            return "rotated", new_code

    def delete_league(self, user_id: str, league_id: str) -> str:
        with self.connect(write=True) as db:
            membership = db.execute(
                "SELECT role FROM league_members WHERE league_id = ? AND user_id = ?",
                (league_id, user_id),
            ).fetchone()
            if membership is None:
                return "not_found"
            if str(membership["role"]) != "owner":
                return "forbidden"
            db.execute("DELETE FROM leagues WHERE id = ?", (league_id,))
            return "deleted"

    # ---- Short league challenges (spec bloco 3, section 7) -------------------------------------
    # Progress is computed on read, in each participant's own time zone. Nothing here touches the
    # season score (D10) and no water amount or goal ever leaves: only "done/target" day counts.

    @staticmethod
    def _challenge_done(
        db: sqlite3.Connection,
        challenge: sqlite3.Row,
        user_id: str,
        tz: ZoneInfo,
        today_str: str,
        water_goal_l: float | None,
    ) -> int:
        start, end = str(challenge["start_date"]), str(challenge["end_date"])
        last = min(end, today_str)
        if last < start:
            return 0
        if challenge["kind"] == "workout_days":
            days: set[str] = set()
            for r in db.execute(
                """
                SELECT workout_date, created_at
                FROM workout_logs
                WHERE user_id = ? AND undone_at IS NULL AND source NOT LIKE 'import%'
                  AND workout_date >= ? AND workout_date <= ?
                """,
                (user_id, start, last),
            ).fetchall():
                day = str(r["workout_date"])
                if int(r["created_at"]) <= _challenge_cutoff_ts(day, tz):
                    days.add(day)
            return len(days)

        # The goal frozen when the person joined: editing the profile later never rewrites a day.
        if water_goal_l is None or water_goal_l <= 0:
            return 0
        totals: dict[str, float] = {}
        for r in db.execute(
            """
            SELECT log_date, mode, amount_l, created_at
            FROM water_logs
            WHERE user_id = ? AND log_date >= ? AND log_date <= ?
            ORDER BY log_date ASC, created_at ASC, rowid ASC
            """,
            (user_id, start, last),
        ).fetchall():
            day = str(r["log_date"])
            if int(r["created_at"]) > _challenge_cutoff_ts(day, tz):
                continue
            if r["mode"] == "set":
                totals[day] = float(r["amount_l"])
            else:
                totals[day] = totals.get(day, 0.0) + float(r["amount_l"])
        return sum(1 for total in totals.values() if total + 1e-9 >= water_goal_l)

    @staticmethod
    def _current_water_goal(db: sqlite3.Connection, user_id: str, today_str: str) -> float | None:
        """The water goal in force today, or None when there is no positive one."""
        row = db.execute(
            """
            SELECT water_l FROM user_goals
            WHERE user_id = ? AND start_date <= ?
            ORDER BY start_date DESC, created_at DESC, rowid DESC
            LIMIT 1
            """,
            (user_id, today_str),
        ).fetchone()
        if row is None or row["water_l"] is None or float(row["water_l"]) <= 0:
            return None
        return float(row["water_l"])

    def _challenge_view(
        self,
        db: sqlite3.Connection,
        challenge: sqlite3.Row,
        viewer_id: str,
        viewer_role: str,
        viewer_today: str,
        today: date | None,
    ) -> dict[str, Any]:
        cid = str(challenge["id"])
        target = int(challenge["target"])
        participants: list[dict[str, Any]] = []
        for p in db.execute(
            """
            SELECT p.user_id, p.water_goal_l, u.display_name, u.timezone
            FROM league_challenge_participants p
            JOIN users u ON u.id = p.user_id
            JOIN league_members lm ON lm.league_id = ? AND lm.user_id = p.user_id
            WHERE p.challenge_id = ? AND p.left_at IS NULL AND u.is_active = 1
            ORDER BY p.joined_at ASC, p.rowid ASC
            """,
            (str(challenge["league_id"]), cid),
        ).fetchall():
            tz = _zone_or_default(str(p["timezone"]))
            # Each participant's own civil day decides what is still in the future for them.
            member_today = _today_for_tz(str(p["timezone"]), today).isoformat()
            done = self._challenge_done(db, challenge, str(p["user_id"]), tz, member_today, p["water_goal_l"])
            done = min(done, target)
            participants.append(
                {
                    "displayName": str(p["display_name"]),
                    "isMe": str(p["user_id"]) == viewer_id,
                    "done": done,
                    "completed": done >= target,
                }
            )
        # No name for a creator who left the league or whose account was deactivated.
        creator = db.execute(
            """
            SELECT u.display_name
            FROM league_members lm
            JOIN users u ON u.id = lm.user_id
            WHERE lm.league_id = ? AND lm.user_id = ? AND u.is_active = 1
            """,
            (str(challenge["league_id"]), str(challenge["created_by"])),
        ).fetchone()
        start, end = str(challenge["start_date"]), str(challenge["end_date"])
        status = "upcoming" if start > viewer_today else ("ended" if end < viewer_today else "active")
        mine = str(challenge["created_by"]) == viewer_id
        return {
            "id": cid,
            "kind": str(challenge["kind"]),
            "target": target,
            "durationDays": int(challenge["duration_days"]),
            "startDate": start,
            "endDate": end,
            "status": status,
            "createdByName": str(creator["display_name"]) if creator is not None else None,
            "createdByMe": mine,
            "canCancel": mine or viewer_role == "owner",
            "joined": any(x["isMe"] for x in participants),
            "participants": participants,
        }

    def list_league_challenges(
        self,
        user_id: str,
        league_id: str,
        *,
        today: date | None = None,
    ) -> dict[str, Any] | None:
        with self.connect() as db:
            db.execute("BEGIN")
            try:
                user = db.execute("SELECT timezone FROM users WHERE id = ?", (user_id,)).fetchone()
                if user is None:
                    raise KeyError(f"unknown user_id: {user_id}")
                member = db.execute(
                    "SELECT role FROM league_members WHERE league_id = ? AND user_id = ?",
                    (league_id, user_id),
                ).fetchone()
                if member is None:
                    return None
                viewer_today_date = _today_for_tz(str(user["timezone"]), today)
                viewer_today = viewer_today_date.isoformat()
                oldest = (viewer_today_date - timedelta(days=LEAGUE_CHALLENGE_ENDED_VISIBLE_DAYS)).isoformat()
                rows = db.execute(
                    """
                    SELECT * FROM league_challenges
                    WHERE league_id = ? AND cancelled_at IS NULL AND end_date >= ?
                    ORDER BY start_date ASC, created_at ASC, rowid ASC
                    """,
                    (league_id, oldest),
                ).fetchall()
                challenges = [
                    self._challenge_view(db, r, user_id, str(member["role"]), viewer_today, today)
                    for r in rows
                ]
                return {"challenges": challenges, "maxActive": LEAGUE_CHALLENGE_MAX_ACTIVE}
            finally:
                if db.in_transaction:
                    db.execute("ROLLBACK")

    def create_league_challenge(
        self,
        user_id: str,
        league_id: str,
        *,
        kind: str,
        duration_days: int,
        target: int,
        start_date: date | None = None,
        start_offset: str = "today",
        now: int | None = None,
        today: date | None = None,
    ) -> tuple[str, dict[str, Any] | None]:
        """The creator joins automatically (creating one is consenting to show the progress)."""
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            user = db.execute("SELECT timezone FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None:
                raise KeyError(f"unknown user_id: {user_id}")
            member = db.execute(
                "SELECT role FROM league_members WHERE league_id = ? AND user_id = ?",
                (league_id, user_id),
            ).fetchone()
            if member is None:
                return "not_found", None
            if kind not in LEAGUE_CHALLENGE_KINDS:
                return "invalid_kind", None
            if duration_days not in LEAGUE_CHALLENGE_DURATIONS:
                return "invalid_duration", None
            if not 1 <= target <= duration_days:
                return "invalid_target", None
            # `today` pins the civil day (tests); otherwise everything derives from `now`.
            now_utc = datetime.fromtimestamp(ts, UTC)
            today_date = today or now_utc.astimezone(_zone_or_default(str(user["timezone"]))).date()
            if start_date is None:
                start_date = today_date + timedelta(days=1 if start_offset == "tomorrow" else 0)
            if start_date not in (today_date, today_date + timedelta(days=1)):
                return "invalid_start", None
            water_goal_l = None
            if kind == "water_days":
                water_goal_l = self._current_water_goal(db, user_id, today_date.isoformat())
                if water_goal_l is None:
                    return "water_goal_required", None
            # A challenge stays "active" for the limit until its end date is over everywhere (UTC-12),
            # so the answer does not depend on the creator's time zone.
            limit_day = today or (now_utc - timedelta(hours=12)).date()
            active = db.execute(
                """
                SELECT COUNT(*) FROM league_challenges
                WHERE league_id = ? AND cancelled_at IS NULL AND end_date >= ?
                """,
                (league_id, limit_day.isoformat()),
            ).fetchone()[0]
            if active >= LEAGUE_CHALLENGE_MAX_ACTIVE:
                return "challenge_limit", None
            end_date = start_date + timedelta(days=duration_days - 1)
            cid = uuid.uuid4().hex
            db.execute(
                """
                INSERT INTO league_challenges
                    (id, league_id, created_by, kind, target, duration_days, start_date, end_date, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    cid,
                    league_id,
                    user_id,
                    kind,
                    target,
                    duration_days,
                    start_date.isoformat(),
                    end_date.isoformat(),
                    ts,
                ),
            )
            db.execute(
                """
                INSERT INTO league_challenge_participants (challenge_id, user_id, joined_at, water_goal_l)
                VALUES (?, ?, ?, ?)
                """,
                (cid, user_id, ts, water_goal_l),
            )
            row = db.execute("SELECT * FROM league_challenges WHERE id = ?", (cid,)).fetchone()
            return "created", self._challenge_view(
                db, row, user_id, str(member["role"]), today_date.isoformat(), today
            )

    def set_league_challenge_participation(
        self,
        user_id: str,
        league_id: str,
        challenge_id: str,
        *,
        join: bool,
        now: int | None = None,
        today: date | None = None,
    ) -> tuple[str, dict[str, Any] | None]:
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            user = db.execute("SELECT timezone FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None:
                raise KeyError(f"unknown user_id: {user_id}")
            member = db.execute(
                "SELECT role FROM league_members WHERE league_id = ? AND user_id = ?",
                (league_id, user_id),
            ).fetchone()
            challenge = db.execute(
                "SELECT * FROM league_challenges WHERE id = ? AND league_id = ?",
                (challenge_id, league_id),
            ).fetchone()
            if member is None or challenge is None or challenge["cancelled_at"] is not None:
                return "not_found", None
            today_date = _today_for_tz(str(user["timezone"]), today)
            today_str = today_date.isoformat()
            if join:
                if str(challenge["end_date"]) < today_str:
                    return "challenge_closed", None
                water_goal_l = None
                if challenge["kind"] == "water_days":
                    water_goal_l = self._current_water_goal(db, user_id, today_str)
                    if water_goal_l is None:
                        return "water_goal_required", None
                # Coming back keeps the higher of the old and the current goal.
                db.execute(
                    """
                    INSERT INTO league_challenge_participants
                        (challenge_id, user_id, joined_at, water_goal_l)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT (challenge_id, user_id) DO UPDATE SET
                        left_at = NULL,
                        water_goal_l = MAX(
                            COALESCE(water_goal_l, excluded.water_goal_l),
                            COALESCE(excluded.water_goal_l, water_goal_l)
                        )
                    WHERE left_at IS NOT NULL
                    """,
                    (challenge_id, user_id, ts, water_goal_l),
                )
            else:
                db.execute(
                    """
                    UPDATE league_challenge_participants SET left_at = ?
                    WHERE challenge_id = ? AND user_id = ? AND left_at IS NULL
                    """,
                    (ts, challenge_id, user_id),
                )
            return ("joined" if join else "left"), self._challenge_view(
                db, challenge, user_id, str(member["role"]), today_str, today
            )

    def cancel_league_challenge(
        self,
        user_id: str,
        league_id: str,
        challenge_id: str,
        *,
        now: int | None = None,
    ) -> str:
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            member = db.execute(
                "SELECT role FROM league_members WHERE league_id = ? AND user_id = ?",
                (league_id, user_id),
            ).fetchone()
            challenge = db.execute(
                "SELECT created_by, cancelled_at FROM league_challenges WHERE id = ? AND league_id = ?",
                (challenge_id, league_id),
            ).fetchone()
            if member is None or challenge is None:
                return "not_found"
            if str(challenge["created_by"]) != user_id and str(member["role"]) != "owner":
                return "forbidden"
            if challenge["cancelled_at"] is None:
                db.execute("UPDATE league_challenges SET cancelled_at = ? WHERE id = ?", (ts, challenge_id))
            return "cancelled"

    # ---- Plan links (spec bloco 3, section 5) --------------------------------------------------

    def plan_share_draft(
        self, user_id: str
    ) -> tuple[dict[str, Any], list[dict[str, str]], list[dict[str, str]]]:
        """What a link would carry now: the snapshot, what was left out and what looks private."""
        with self.connect() as db:
            if db.execute("SELECT 1 FROM users WHERE id = ?", (user_id,)).fetchone() is None:
                raise KeyError(f"unknown user_id: {user_id}")
            plan = self._build_plan_snapshot(db, user_id)["plan"]
            known_groups = _muscle_group_by_norm(db, user_id)
            global_norms = {
                r["name_norm"]
                for r in db.execute("SELECT name_norm FROM exercises_catalog WHERE user_id IS NULL")
            }

        def group_of(name: str, stored: str) -> str | None:
            return normalize_muscle_group(stored) or normalize_muscle_group(
                known_groups.get(exercise_norm(name))
            )

        snapshot, warnings = build_snapshot(plan, group_of)
        privacy = privacy_warnings(snapshot, lambda name: exercise_norm(name) not in global_norms)
        return snapshot, warnings, privacy

    def create_plan_share(
        self, user_id: str, snapshot: dict[str, Any], *, now: int | None = None
    ) -> dict[str, Any] | None:
        """Store the snapshot and return the link's code, which is never kept. None at the limit."""
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            db.execute(
                "DELETE FROM plan_shares WHERE user_id = ? AND (revoked_at IS NOT NULL OR expires_at <= ?)",
                (user_id, ts),
            )
            active = db.execute("SELECT COUNT(*) FROM plan_shares WHERE user_id = ?", (user_id,)).fetchone()[
                0
            ]
            if active >= PLAN_SHARE_MAX_ACTIVE:
                return None
            share_id = uuid.uuid4().hex
            expires_at = ts + PLAN_SHARE_TTL_SECONDS
            for _ in range(5):
                code = "".join(secrets.choice(LEAGUE_INVITE_ALPHABET) for _ in range(PLAN_SHARE_CODE_LEN))
                try:
                    db.execute(
                        """
                        INSERT INTO plan_shares
                            (id, user_id, code_hash, snapshot_json, created_at, expires_at)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (
                            share_id,
                            user_id,
                            hash_session_token(code, self._pepper),
                            json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")),
                            ts,
                            expires_at,
                        ),
                    )
                except sqlite3.IntegrityError:
                    continue
                return {
                    "id": share_id,
                    "code": code,
                    "createdAt": ts,
                    "expiresAt": expires_at,
                    "snapshot": snapshot,
                }
            raise RuntimeError("could not generate a unique plan share code")

    def list_plan_shares(self, user_id: str, *, now: int | None = None) -> list[dict[str, Any]]:
        ts = int(time.time()) if now is None else now
        with self.connect() as db:
            rows = db.execute(
                """
                SELECT id, snapshot_json, created_at, expires_at, import_count FROM plan_shares
                WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
                ORDER BY created_at DESC, id ASC LIMIT ?
                """,
                (user_id, ts, PLAN_SHARE_LIST_LIMIT),
            ).fetchall()
        out: list[dict[str, Any]] = []
        for row in rows:
            snapshot = json.loads(row["snapshot_json"])
            out.append(
                {
                    "id": row["id"],
                    "name": snapshot["name"],
                    "sessionCount": len(snapshot["sessions"]),
                    "exerciseCount": sum(len(s["exercises"]) for s in snapshot["sessions"]),
                    "createdAt": int(row["created_at"]),
                    "expiresAt": int(row["expires_at"]),
                    "importCount": int(row["import_count"]),
                }
            )
        return out

    def revoke_plan_share(self, user_id: str, share_id: str, *, now: int | None = None) -> bool:
        """False when the link is not this user's (or does not exist)."""
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            cur = db.execute(
                "UPDATE plan_shares SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND user_id = ?",
                (ts, share_id, user_id),
            )
            return cur.rowcount > 0

    def _active_plan_share(self, db: sqlite3.Connection, code: str | None, ts: int) -> sqlite3.Row | None:
        """The link for `code` while it is valid. Invalid, expired, revoked and a deactivated author
        all look the same: None."""
        normalized = normalize_code(code)
        if normalized is None:
            return None
        return db.execute(
            """
            SELECT ps.id, ps.snapshot_json, ps.expires_at, ps.code_hash
            FROM plan_shares ps JOIN users u ON u.id = ps.user_id
            WHERE ps.code_hash = ? AND ps.revoked_at IS NULL AND ps.expires_at > ? AND u.is_active = 1
            """,
            (hash_session_token(normalized, self._pepper), ts),
        ).fetchone()

    def get_plan_share(self, code: str, *, now: int | None = None) -> dict[str, Any] | None:
        ts = int(time.time()) if now is None else now
        with self.connect() as db:
            row = self._active_plan_share(db, code, ts)
        if row is None:
            return None
        return {"snapshot": json.loads(row["snapshot_json"]), "expiresAt": int(row["expires_at"])}

    def import_plan_share(
        self,
        user_id: str,
        code: str,
        request_id: str,
        build_payload: Callable[[dict[str, Any]], dict[str, Any] | None],
        *,
        now: int | None = None,
    ) -> tuple[str, dict[str, Any] | None]:
        """Create a NEW active plan from the link; the current one is kept, inactive. Idempotent by
        `request_id`. `build_payload` validates the snapshot (None = refused).

        Returns ("imported" | "replayed", {plan, previousPlanId}), or ("not_found" | "conflict" |
        "invalid", None). Workout logs, history and PRs are never touched."""
        ts = int(time.time()) if now is None else now
        normalized = normalize_code(code)
        if normalized is None:
            return "not_found", None
        code_hash = hash_session_token(normalized, self._pepper)
        with self.connect(write=True) as db:
            receipt = db.execute(
                """
                SELECT digest, response_json FROM idempotency_receipts
                WHERE user_id = ? AND kind = 'plan_import' AND submission_id = ?
                """,
                (user_id, request_id),
            ).fetchone()
            if receipt is not None:
                if receipt["digest"] != code_hash:
                    return "conflict", None
                return "replayed", json.loads(receipt["response_json"])
            row = self._active_plan_share(db, normalized, ts)
            if row is None:
                return "not_found", None
            payload = build_payload(json.loads(row["snapshot_json"]))
            if payload is None:
                return "invalid", None

            match = _build_exercise_matcher(db, user_id)
            known_groups = _muscle_group_by_norm(db, user_id)
            previous = db.execute(
                "SELECT id FROM training_plans WHERE user_id = ? AND is_active = 1 "
                "ORDER BY created_at DESC LIMIT 1",
                (user_id,),
            ).fetchone()
            db.execute("UPDATE training_plans SET is_active = 0 WHERE user_id = ?", (user_id,))
            plan_id = f"P{uuid.uuid4().hex[:8].upper()}"
            db.execute(
                "INSERT INTO training_plans (id, user_id, name, is_active, created_at) "
                "VALUES (?, ?, ?, 1, ?)",
                (plan_id, user_id, payload["name"], ts),
            )
            position = 0
            for s_idx, session in enumerate(payload["sessions"]):
                db.execute(
                    "INSERT INTO plan_sessions (plan_id, name, position) VALUES (?, ?, ?)",
                    (plan_id, session["name"], s_idx),
                )
                for ex in session["exercises"]:
                    found = match(ex["name"])
                    if found.name:
                        name = found.name
                        group = (
                            normalize_muscle_group(known_groups.get(exercise_norm(name))) or ex["muscleGroup"]
                        )
                    else:
                        name, group = ex["name"], ex["muscleGroup"]
                        db.execute(
                            """
                            INSERT INTO exercises_catalog (user_id, name, name_norm, muscle_group, source)
                            VALUES (?, ?, ?, ?, 'user')
                            ON CONFLICT(user_id, name_norm) DO NOTHING
                            """,
                            (user_id, name, exercise_norm(name), group),
                        )
                    prescription = (
                        format_prescription(
                            ex["setsTarget"], ex["repsMin"], ex["repsMax"], ex["rirTarget"], ex["restSeconds"]
                        )
                        if has_full_range(ex)
                        else NO_RANGE_PRESCRIPTION
                    )
                    db.execute(
                        """
                        INSERT INTO plan_exercises (
                            plan_id, session_name, position, exercise_name, muscle_group,
                            work_sets, reps_min, reps_max, rir_max, rest_s,
                            alternative, prescription, active
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 1)
                        """,
                        (
                            plan_id,
                            session["name"],
                            position,
                            name,
                            group,
                            ex["setsTarget"],
                            ex["repsMin"],
                            ex["repsMax"],
                            ex["rirTarget"],
                            ex["restSeconds"],
                            prescription,
                        ),
                    )
                    position += 1
            db.execute("UPDATE plan_shares SET import_count = import_count + 1 WHERE id = ?", (row["id"],))
            body = {
                "plan": self._build_plan_snapshot(db, user_id)["plan"],
                "previousPlanId": previous["id"] if previous is not None else None,
            }
            db.execute(
                """
                INSERT INTO idempotency_receipts
                    (user_id, kind, submission_id, digest, status, response_json, created_at)
                VALUES (?, 'plan_import', ?, ?, 'imported', ?, ?)
                """,
                (
                    user_id,
                    request_id,
                    code_hash,
                    json.dumps(body, ensure_ascii=False, separators=(",", ":")),
                    ts,
                ),
            )
            return "imported", body

    def activate_training_plan(self, user_id: str, plan_id: str) -> dict[str, Any] | None:
        """Make one of the user's own plans the active one. None when it is not theirs."""
        with self.connect(write=True) as db:
            owned = db.execute(
                "SELECT id FROM training_plans WHERE id = ? AND user_id = ?", (plan_id, user_id)
            ).fetchone()
            if owned is None:
                return None
            db.execute("UPDATE training_plans SET is_active = 0 WHERE user_id = ?", (user_id,))
            db.execute(
                "UPDATE training_plans SET is_active = 1 WHERE id = ? AND user_id = ?", (plan_id, user_id)
            )
            return self._build_plan_snapshot(db, user_id)["plan"]

    # ---- Catalog / Plan / Food / Check-in helpers (used by import CLI & tests) -----------------

    def upsert_exercise(self, user_id: str | None, name: str, muscle_group: str = "") -> int:
        clean_name = name.strip()
        norm = exercise_norm(clean_name)
        grp = muscle_group.strip()
        with self.connect(write=True) as db:
            if user_id is None:
                row = db.execute(
                    "SELECT id FROM exercises_catalog WHERE user_id IS NULL AND name_norm = ?",
                    (norm,),
                ).fetchone()
                if row is not None:
                    # The sheet now owns this row too, so it stays in the page's list (a packaged
                    # row would not). A blank group never erases the one already there.
                    db.execute(
                        "UPDATE exercises_catalog SET name = ?, "
                        "muscle_group = COALESCE(NULLIF(?, ''), muscle_group), source = 'legacy' "
                        "WHERE id = ?",
                        (clean_name, grp, row["id"]),
                    )
                    return int(row["id"])
                cur = db.execute(
                    "INSERT INTO exercises_catalog (user_id, name, name_norm, muscle_group) "
                    "VALUES (NULL, ?, ?, ?)",
                    (clean_name, norm, grp),
                )
                return int(cur.lastrowid or 0)
            db.execute(
                """
                INSERT INTO exercises_catalog (user_id, name, name_norm, muscle_group)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(user_id, name_norm) DO UPDATE SET
                    name = excluded.name,
                    muscle_group = CASE
                        WHEN excluded.muscle_group != '' THEN excluded.muscle_group
                        ELSE exercises_catalog.muscle_group
                    END
                """,
                (user_id, clean_name, norm, grp),
            )
            row = db.execute(
                "SELECT id FROM exercises_catalog WHERE user_id = ? AND name_norm = ?",
                (user_id, norm),
            ).fetchone()
            return int(row["id"])

    def replace_training_plan(
        self,
        user_id: str,
        name: str,
        sessions: list[str],
        exercises: list[dict[str, Any]],
        *,
        plan_id: str | None = None,
        now: int | None = None,
    ) -> str:
        ts = int(time.time()) if now is None else now
        pid = plan_id or f"P{uuid.uuid4().hex[:8].upper()}"
        with self.connect(write=True) as db:
            db.execute("UPDATE training_plans SET is_active = 0 WHERE user_id = ?", (user_id,))
            db.execute("DELETE FROM training_plans WHERE id = ? AND user_id = ?", (pid, user_id))
            db.execute(
                "INSERT INTO training_plans (id, user_id, name, is_active, created_at) "
                "VALUES (?, ?, ?, 1, ?)",
                (pid, user_id, name.strip() or "Plano atual", ts),
            )
            for pos, sname in enumerate(sessions):
                db.execute(
                    "INSERT OR IGNORE INTO plan_sessions (plan_id, name, position) VALUES (?, ?, ?)",
                    (pid, sname.strip(), pos),
                )
            for pos, ex in enumerate(exercises):
                db.execute(
                    """
                    INSERT INTO plan_exercises (
                        plan_id, session_name, position, exercise_name, muscle_group,
                        work_sets, reps_min, reps_max, rir_max, rest_s, alternative, prescription
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        pid,
                        str(ex["session"]).strip(),
                        pos,
                        str(ex["exercise"]).strip(),
                        str(ex.get("group") or "").strip(),
                        ex.get("work_sets"),
                        ex.get("reps_min"),
                        ex.get("reps_max"),
                        ex.get("rir_max"),
                        ex.get("rest_s"),
                        ex.get("alternative"),
                        ex.get("prescription"),
                    ),
                )
        return pid

    def upsert_user_food(
        self,
        user_id: str,
        name: str,
        base_unit: str,
        base_qty: float,
        kcal: float,
        protein_g: float,
        carbs_g: float,
        fat_g: float,
        household_unit: str | None = None,
        per_household: float | None = None,
        *,
        now: int | None = None,
    ) -> int:
        ts = int(time.time()) if now is None else now
        clean_name = name.strip()
        fn = food_norm(clean_name)
        with self.connect(write=True) as db:
            _check_food_name(db, user_id, fn)
            db.execute(
                """
                INSERT INTO user_foods (
                    user_id, name, name_norm, base_unit, base_qty,
                    kcal, protein_g, carbs_g, fat_g, household_unit, per_household, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, name_norm) DO UPDATE SET
                    name = excluded.name,
                    base_unit = excluded.base_unit,
                    base_qty = excluded.base_qty,
                    kcal = excluded.kcal,
                    protein_g = excluded.protein_g,
                    carbs_g = excluded.carbs_g,
                    fat_g = excluded.fat_g,
                    household_unit = excluded.household_unit,
                    per_household = excluded.per_household
                """,
                (
                    user_id,
                    clean_name,
                    fn,
                    base_unit,
                    base_qty,
                    kcal,
                    protein_g,
                    carbs_g,
                    fat_g,
                    household_unit,
                    per_household,
                    ts,
                ),
            )
            row = db.execute(
                "SELECT id FROM user_foods WHERE user_id = ? AND name_norm = ?",
                (user_id, fn),
            ).fetchone()
            return int(row["id"])

    def upsert_food_favorite(
        self,
        user_id: str,
        name: str,
        items: list[dict[str, Any]],
        kcal: float = 0.0,
        protein_g: float = 0.0,
        carbs_g: float = 0.0,
        fat_g: float = 0.0,
        *,
        now: int | None = None,
    ) -> int:
        ts = int(time.time()) if now is None else now
        clean_name = name.strip()
        fn = food_norm(clean_name)
        with self.connect(write=True) as db:
            db.execute(
                """
                INSERT INTO food_favorites
                    (user_id, name, name_norm, items_json, kcal, protein_g, carbs_g, fat_g, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, name_norm) DO UPDATE SET
                    name = excluded.name,
                    items_json = excluded.items_json,
                    kcal = excluded.kcal,
                    protein_g = excluded.protein_g,
                    carbs_g = excluded.carbs_g,
                    fat_g = excluded.fat_g,
                    fiber_g = NULL
                WHERE food_favorites.servings IS NULL
                """,
                (
                    user_id,
                    clean_name,
                    fn,
                    json.dumps(items, ensure_ascii=False),
                    kcal,
                    protein_g,
                    carbs_g,
                    fat_g,
                    ts,
                ),
            )
            row = db.execute(
                "SELECT id FROM food_favorites WHERE user_id = ? AND name_norm = ?",
                (user_id, fn),
            ).fetchone()
            return int(row["id"])

    def upsert_body_checkin(
        self,
        user_id: str,
        checkin_date: str,
        *,
        weight_kg: float | None = None,
        waist_cm: float | None = None,
        hip_cm: float | None = None,
        chest_cm: float | None = None,
        arm_cm: float | None = None,
        thigh_cm: float | None = None,
        now: int | None = None,
    ) -> None:
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            db.execute(
                """
                INSERT INTO body_checkins (
                    user_id, checkin_date, weight_kg, waist_cm, hip_cm,
                    chest_cm, arm_cm, thigh_cm, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(user_id, checkin_date) DO UPDATE SET
                    weight_kg = COALESCE(excluded.weight_kg, body_checkins.weight_kg),
                    waist_cm = COALESCE(excluded.waist_cm, body_checkins.waist_cm),
                    hip_cm = COALESCE(excluded.hip_cm, body_checkins.hip_cm),
                    chest_cm = COALESCE(excluded.chest_cm, body_checkins.chest_cm),
                    arm_cm = COALESCE(excluded.arm_cm, body_checkins.arm_cm),
                    thigh_cm = COALESCE(excluded.thigh_cm, body_checkins.thigh_cm),
                    updated_at = excluded.updated_at
                """,
                (user_id, checkin_date, weight_kg, waist_cm, hip_cm, chest_cm, arm_cm, thigh_cm, ts),
            )

    def get_receipt_digest(self, user_id: str, kind: str, submission_id: str) -> str | None:
        with self.connect() as db:
            row = db.execute(
                """
                SELECT digest FROM idempotency_receipts
                WHERE user_id = ? AND kind = ? AND submission_id = ?
                """,
                (user_id, kind, submission_id),
            ).fetchone()
            return str(row["digest"]) if row is not None else None

    # ---- Export --------------------------------------------------------------------------------

    def export_user_data(self, user_id: str) -> dict[str, Any]:
        """Return a portable JSON-serializable dump of all data for *user_id* (excluding secrets)."""
        with self.connect() as db:
            user = db.execute(
                "SELECT id, slug, display_name, timezone, is_active, created_at, updated_at "
                "FROM users WHERE id = ?",
                (user_id,),
            ).fetchone()
            if user is None:
                raise KeyError(f"unknown user_id: {user_id}")
            profile = db.execute(
                "SELECT height_cm, start_weight_kg, strength_per_week, cardio_per_week, "
                "onboarding_completed_at, onboarding_dismissed_at, updated_at "
                "FROM profiles WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            objectives = [
                dict(r)
                for r in db.execute(
                    "SELECT id, analysis_type, name, reason, start_date, end_date, status, created_at "
                    "FROM user_objectives WHERE user_id = ? ORDER BY start_date ASC, created_at ASC",
                    (user_id,),
                ).fetchall()
            ]
            goals = [
                dict(r)
                for r in db.execute(
                    "SELECT id, start_date, kcal, protein_g, carbs_g, fat_g, water_l, created_at "
                    "FROM user_goals WHERE user_id = ? ORDER BY start_date ASC, created_at ASC",
                    (user_id,),
                ).fetchall()
            ]
            exercises = [
                dict(r)
                for r in db.execute(
                    "SELECT name, muscle_group, muscle_secondary, equipment FROM exercises_catalog "
                    "WHERE user_id = ? ORDER BY id ASC",
                    (user_id,),
                ).fetchall()
            ]
            exercise_aliases = [
                dict(r)
                for r in db.execute(
                    "SELECT a.alias_norm, e.name AS exercise, a.created_at FROM user_exercise_aliases a "
                    "JOIN exercises_catalog e ON e.id = a.exercise_id "
                    "WHERE a.user_id = ? ORDER BY a.alias_norm ASC",
                    (user_id,),
                ).fetchall()
            ]
            plans: list[dict[str, Any]] = []
            for p in db.execute(
                "SELECT id, name, is_active, created_at FROM training_plans "
                "WHERE user_id = ? ORDER BY created_at ASC",
                (user_id,),
            ).fetchall():
                psessions = [
                    r["name"]
                    for r in db.execute(
                        "SELECT name FROM plan_sessions WHERE plan_id = ? ORDER BY position ASC, id ASC",
                        (p["id"],),
                    ).fetchall()
                ]
                pexercises = [
                    dict(r)
                    for r in db.execute(
                        """
                        SELECT session_name, position, exercise_name, muscle_group,
                               work_sets, reps_min, reps_max, rir_max, rest_s, alternative, prescription
                        FROM plan_exercises WHERE plan_id = ? ORDER BY position ASC, id ASC
                        """,
                        (p["id"],),
                    ).fetchall()
                ]
                plans.append(
                    {
                        "id": p["id"],
                        "name": p["name"],
                        "is_active": bool(p["is_active"]),
                        "created_at": p["created_at"],
                        "sessions": psessions,
                        "exercises": pexercises,
                    }
                )

            workouts: list[dict[str, Any]] = []
            for wl in db.execute(
                """
                SELECT id, submission_id, workout_date, session_name, complete, undone_at, created_at, source
                FROM workout_logs WHERE user_id = ? ORDER BY workout_date ASC, id ASC
                """,
                (user_id,),
            ).fetchall():
                w_ex = [
                    {
                        "exercise_name": r["exercise_name"],
                        "muscle_group": r["muscle_group"],
                        "warmup": json.loads(r["warmup_json"]) if r["warmup_json"] else None,
                        "feeder": json.loads(r["feeder_json"]) if r["feeder_json"] else None,
                        "work": json.loads(r["work_json"]),
                        "best_kg": r["best_kg"],
                        "best_e1rm": r["best_e1rm"],
                        "work_sets_count": r["work_sets_count"],
                        "pain": r["pain"],
                        "note": r["note"],
                        "equipment": r["equipment"],
                        "sets": json.loads(r["sets_json"]),
                        **({"superset_with": r["superset_with"]} if r["superset_with"] else {}),
                    }
                    for r in db.execute(
                        """
                        SELECT exercise_name, muscle_group, warmup_json, feeder_json, work_json,
                               best_kg, best_e1rm, work_sets_count, pain, note, equipment,
                               sets_json, superset_with
                        FROM workout_exercises WHERE workout_log_id = ? ORDER BY position ASC, id ASC
                        """,
                        (wl["id"],),
                    ).fetchall()
                ]
                workouts.append(
                    {
                        "submission_id": wl["submission_id"],
                        "workout_date": wl["workout_date"],
                        "session_name": wl["session_name"],
                        "complete": bool(wl["complete"]),
                        "undone_at": wl["undone_at"],
                        "created_at": wl["created_at"],
                        "source": wl["source"],
                        "exercises": w_ex,
                    }
                )

            user_foods = [
                dict(r)
                for r in db.execute(
                    """
                    SELECT name, base_unit, base_qty, kcal, protein_g, carbs_g, fat_g,
                           household_unit, per_household, barcode, created_at
                    FROM user_foods WHERE user_id = ? ORDER BY id ASC
                    """,
                    (user_id,),
                ).fetchall()
            ]
            favorites = [
                {
                    "name": r["name"],
                    "items": json.loads(r["items_json"]),
                    "kcal": r["kcal"],
                    "protein_g": r["protein_g"],
                    "carbs_g": r["carbs_g"],
                    "fat_g": r["fat_g"],
                    "servings": r["servings"],
                    "fiber_g": r["fiber_g"],
                    "created_at": r["created_at"],
                }
                for r in db.execute(
                    """
                    SELECT name, items_json, kcal, protein_g, carbs_g, fat_g, servings, fiber_g, created_at
                    FROM food_favorites WHERE user_id = ? ORDER BY id ASC
                    """,
                    (user_id,),
                ).fetchall()
            ]
            meals = [
                {
                    "submission_id": r["submission_id"],
                    "meal_date": r["meal_date"],
                    "meal_name": r["meal_name"],
                    "items": json.loads(r["items_json"]),
                    "kcal": r["kcal"],
                    "protein_g": r["protein_g"],
                    "carbs_g": r["carbs_g"],
                    "fat_g": r["fat_g"],
                    "fiber_g": r["fiber_g"] if r["fiber_g"] is not None else 0,
                    "source": r["source"] or "manual",
                    "created_at": r["created_at"],
                }
                for r in db.execute(
                    """
                    SELECT submission_id, meal_date, meal_name, items_json,
                           kcal, protein_g, carbs_g, fat_g, fiber_g, source, created_at
                    FROM meal_logs WHERE user_id = ? ORDER BY meal_date ASC, id ASC
                    """,
                    (user_id,),
                ).fetchall()
            ]
            water = [
                dict(r)
                for r in db.execute(
                    """
                    SELECT submission_id, log_date, mode, amount_l, created_at
                    FROM water_logs WHERE user_id = ? ORDER BY log_date ASC, created_at ASC, id ASC
                    """,
                    (user_id,),
                ).fetchall()
            ]
            checkins = [
                dict(r)
                for r in db.execute(
                    """
                    SELECT checkin_date, weight_kg, waist_cm, hip_cm, chest_cm, arm_cm, thigh_cm, updated_at
                    FROM body_checkins WHERE user_id = ? ORDER BY checkin_date ASC
                    """,
                    (user_id,),
                ).fetchall()
            ]
            progress_photos = [  # metadata only: the files are never part of the export
                dict(r)
                for r in db.execute(
                    """
                    SELECT id, angle, taken_date, mime, bytes, width, height, created_at
                    FROM progress_photos WHERE user_id = ? ORDER BY taken_date ASC, created_at ASC, id ASC
                    """,
                    (user_id,),
                ).fetchall()
            ]

            return {
                "schema_version": SCHEMA_VERSION,
                "user": {
                    "id": user["id"],
                    "slug": user["slug"],
                    "display_name": user["display_name"],
                    "timezone": user["timezone"],
                    "is_active": bool(user["is_active"]),
                    "created_at": user["created_at"],
                    "updated_at": user["updated_at"],
                },
                "profile": dict(profile) if profile else None,
                "objectives": objectives,
                "goals": goals,
                "exercises": exercises,
                "exercise_aliases": exercise_aliases,
                "training_plans": plans,
                "workouts": workouts,
                "user_foods": user_foods,
                "food_favorites": favorites,
                "meals": meals,
                "water_logs": water,
                "body_checkins": checkins,
                "progress_photos": progress_photos,
            }

    # ---- Personal Access Tokens (Phase 6 · MCP Connect AI) -------------------------------------

    def check_rate_limit(
        self,
        scope_key: str,
        *,
        window: int,
        limit: int,
        now: int | None = None,
    ) -> bool:
        """Return True and record the event if under the limit; False if rate-limited."""
        ts = int(time.time()) if now is None else now
        cutoff = ts - window
        with self.connect(write=True) as db:
            db.execute(
                "DELETE FROM login_attempts WHERE scope_key = ? AND attempted_at <= ?",
                (scope_key, cutoff),
            )
            attempts = int(
                db.execute(
                    "SELECT COUNT(*) FROM login_attempts WHERE scope_key = ?",
                    (scope_key,),
                ).fetchone()[0]
            )
            if attempts >= limit:
                return False
            db.execute(
                "INSERT INTO login_attempts (scope_key, attempted_at) VALUES (?, ?)",
                (scope_key, ts),
            )
            return True

    def create_api_token(
        self,
        user_id: str,
        name: str,
        scope: str = "read",
        expires_at: int | None = None,
        *,
        now: int | None = None,
    ) -> tuple[str, dict[str, Any]]:
        """Create a revocable Personal Access Token (PAT) for *user_id*."""
        if not isinstance(name, str):
            raise ApiTokenValidationError("name must be a string")
        clean_name = name.strip()
        if not 1 <= len(clean_name) <= 48 or not clean_name.isprintable():
            raise ApiTokenValidationError("name must be 1-48 printable characters")
        if not isinstance(scope, str) or scope not in API_TOKEN_SCOPES:
            raise ApiTokenValidationError("scope must be 'read' or 'read_write'")
        ts = int(time.time()) if now is None else now
        if expires_at is not None and (type(expires_at) is not int or expires_at <= ts):
            raise ApiTokenValidationError("expires_at must be a future unix timestamp")

        secret_part = secrets.token_urlsafe(32)
        raw_token = f"{API_TOKEN_PREFIX}{secret_part}"
        token_prefix = f"{API_TOKEN_PREFIX}{secret_part[:8]}"
        token_hash = hash_session_token(raw_token, self._pepper)
        token_id = str(uuid.uuid4())

        with self.connect(write=True) as db:
            user = db.execute("SELECT id, is_active FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None or not user["is_active"]:
                raise KeyError(f"unknown or inactive user_id: {user_id}")
            active_count = int(
                db.execute(
                    """
                    SELECT COUNT(*) FROM api_tokens
                    WHERE user_id = ?
                      AND revoked_at IS NULL
                      AND (expires_at IS NULL OR expires_at > ?)
                    """,
                    (user_id, ts),
                ).fetchone()[0]
            )
            if active_count >= API_TOKEN_MAX_ACTIVE:
                raise ApiTokenLimitError("maximum active API tokens reached")

            db.execute(
                """
                INSERT INTO api_tokens (
                    id, user_id, name, token_prefix, token_hash, scope,
                    created_at, last_used_at, expires_at, revoked_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL)
                """,
                (token_id, user_id, clean_name, token_prefix, token_hash, scope, ts, expires_at),
            )

        info: dict[str, Any] = {
            "id": token_id,
            "name": clean_name,
            "tokenPrefix": token_prefix,
            "scope": scope,
            "createdAt": ts,
            "lastUsedAt": None,
            "expiresAt": expires_at,
        }
        return raw_token, info

    def list_api_tokens(self, user_id: str, *, now: int | None = None) -> list[dict[str, Any]]:
        """List active (non-revoked, non-expired) PATs for *user_id*, newest first."""
        ts = int(time.time()) if now is None else now
        with self.connect() as db:
            rows = db.execute(
                """
                SELECT id, name, token_prefix, scope, created_at, last_used_at, expires_at
                FROM api_tokens
                WHERE user_id = ?
                  AND revoked_at IS NULL
                  AND (expires_at IS NULL OR expires_at > ?)
                ORDER BY created_at DESC, rowid DESC
                """,
                (user_id, ts),
            ).fetchall()
        return [
            {
                "id": str(r["id"]),
                "name": str(r["name"]),
                "tokenPrefix": str(r["token_prefix"]),
                "scope": str(r["scope"]),
                "createdAt": int(r["created_at"]),
                "lastUsedAt": int(r["last_used_at"]) if r["last_used_at"] is not None else None,
                "expiresAt": int(r["expires_at"]) if r["expires_at"] is not None else None,
            }
            for r in rows
        ]

    def revoke_api_token(
        self,
        user_id: str,
        token_id: str,
        *,
        now: int | None = None,
    ) -> bool:
        """Revoke an active PAT owned by *user_id*. Returns True if revoked."""
        if not isinstance(token_id, str) or not token_id:
            return False
        ts = int(time.time()) if now is None else now
        with self.connect(write=True) as db:
            cur = db.execute(
                """
                UPDATE api_tokens
                SET revoked_at = ?
                WHERE id = ?
                  AND user_id = ?
                  AND revoked_at IS NULL
                  AND (expires_at IS NULL OR expires_at > ?)
                """,
                (ts, token_id, user_id, ts),
            )
            return cur.rowcount > 0

    def authenticate_api_token(
        self,
        raw_token: str,
        *,
        now: int | None = None,
    ) -> tuple[dict[str, Any], dict[str, Any]] | None:
        """Authenticate a raw PAT, update last_used_at, and return (user_dict, token_info)."""
        if (
            not isinstance(raw_token, str)
            or not raw_token.startswith(API_TOKEN_PREFIX)
            or len(raw_token) < len(API_TOKEN_PREFIX) + 16
            or len(raw_token) > 256
        ):
            return None
        ts = int(time.time()) if now is None else now
        digest = hash_session_token(raw_token, self._pepper)
        with self.connect(write=True) as db:
            row = db.execute(
                """
                SELECT t.id, t.user_id, t.name, t.token_prefix, t.token_hash, t.scope,
                       t.created_at, t.last_used_at, t.expires_at,
                       u.slug, u.display_name, u.timezone, u.is_active
                FROM api_tokens t
                JOIN users u ON u.id = t.user_id
                WHERE t.token_hash = ?
                  AND t.revoked_at IS NULL
                  AND (t.expires_at IS NULL OR t.expires_at > ?)
                  AND u.is_active = 1
                """,
                (digest, ts),
            ).fetchone()
            if row is None:
                return None
            if not hmac.compare_digest(str(row["token_hash"]), digest):
                return None
            db.execute("UPDATE api_tokens SET last_used_at = ? WHERE id = ?", (ts, row["id"]))
            user_dict: dict[str, Any] = {
                "user_id": str(row["user_id"]),
                "slug": str(row["slug"]),
                "display_name": str(row["display_name"]),
                "timezone": str(row["timezone"]),
            }
            token_info: dict[str, Any] = {
                "id": str(row["id"]),
                "name": str(row["name"]),
                "tokenPrefix": str(row["token_prefix"]),
                "scope": str(row["scope"]),
                "createdAt": int(row["created_at"]),
                "lastUsedAt": ts,
                "expiresAt": int(row["expires_at"]) if row["expires_at"] is not None else None,
            }
            return user_dict, token_info

    def get_day_summary(
        self,
        user_id: str,
        day_str: str | None = None,
        *,
        today: date | None = None,
    ) -> dict[str, Any]:
        """Return civil-day summary (water, meals, workouts, checkin, active goal) for *user_id*."""
        with self.connect() as db:
            user = db.execute("SELECT timezone FROM users WHERE id = ?", (user_id,)).fetchone()
            if user is None:
                raise KeyError(f"unknown user_id: {user_id}")
            tz_name = str(user["timezone"])
            target_day = day_str or _today_for_tz(tz_name, today).isoformat()

            goal_row = db.execute(
                """
                SELECT kcal, protein_g, carbs_g, fat_g, water_l
                FROM user_goals
                WHERE user_id = ? AND start_date <= ?
                ORDER BY start_date DESC, created_at DESC, rowid DESC
                LIMIT 1
                """,
                (user_id, target_day),
            ).fetchone()
            goal = (
                {
                    "kcal": _clean_num(goal_row["kcal"]),
                    "proteinG": _clean_num(goal_row["protein_g"]),
                    "carbsG": _clean_num(goal_row["carbs_g"]),
                    "fatG": _clean_num(goal_row["fat_g"]),
                    "waterL": _clean_num(goal_row["water_l"]),
                }
                if goal_row is not None
                else None
            )

            water_l = self._compute_day_water(db, user_id, target_day)
            water = {
                "totalL": water_l,
                "totalMl": round(water_l * 1000),
                "goalL": goal["waterL"] if goal is not None else None,
            }

            meal_rows = db.execute(
                """
                SELECT meal_name, items_json, kcal, protein_g, carbs_g, fat_g
                FROM meal_logs
                WHERE user_id = ? AND meal_date = ?
                ORDER BY created_at ASC, id ASC
                """,
                (user_id, target_day),
            ).fetchall()
            meals_list: list[dict[str, Any]] = []
            tot_kcal = 0.0
            tot_prot = 0.0
            tot_carbs = 0.0
            tot_fat = 0.0
            for mr in meal_rows:
                kcal = float(mr["kcal"])
                prot = float(mr["protein_g"])
                carbs = float(mr["carbs_g"])
                fat = float(mr["fat_g"])
                tot_kcal += kcal
                tot_prot += prot
                tot_carbs += carbs
                tot_fat += fat
                try:
                    items = json.loads(mr["items_json"])
                except ValueError:
                    items = []
                meals_list.append(
                    {
                        "meal": str(mr["meal_name"]),
                        "kcal": _clean_num(kcal),
                        "proteinG": _clean_num(prot),
                        "carbsG": _clean_num(carbs),
                        "fatG": _clean_num(fat),
                        "items": items,
                    }
                )

            workout_rows = db.execute(
                """
                SELECT id, session_name, complete
                FROM workout_logs
                WHERE user_id = ? AND workout_date = ? AND undone_at IS NULL
                ORDER BY created_at ASC, id ASC
                """,
                (user_id, target_day),
            ).fetchall()
            workouts_list: list[dict[str, Any]] = []
            for wr in workout_rows:
                ex_rows = db.execute(
                    """
                    SELECT exercise_name, muscle_group, work_json, best_kg, best_e1rm, work_sets_count
                    FROM workout_exercises
                    WHERE workout_log_id = ?
                    ORDER BY position ASC, id ASC
                    """,
                    (wr["id"],),
                ).fetchall()
                ex_list: list[dict[str, Any]] = []
                for er in ex_rows:
                    try:
                        work_sets = json.loads(er["work_json"])
                    except ValueError:
                        work_sets = []
                    ex_list.append(
                        {
                            "name": str(er["exercise_name"]),
                            "muscleGroup": str(er["muscle_group"]),
                            "workSetsCount": int(er["work_sets_count"]),
                            "bestKg": _clean_num(er["best_kg"]),
                            "bestE1rm": _clean_num(er["best_e1rm"]),
                            "setsText": format_sets_text(work_sets) if isinstance(work_sets, list) else "",
                        }
                    )
                workouts_list.append(
                    {
                        "session": str(wr["session_name"]),
                        "complete": bool(wr["complete"]),
                        "exercises": ex_list,
                    }
                )

            ck_row = db.execute(
                """
                SELECT checkin_date, weight_kg, waist_cm, hip_cm, chest_cm, arm_cm, thigh_cm
                FROM body_checkins
                WHERE user_id = ? AND checkin_date = ?
                """,
                (user_id, target_day),
            ).fetchone()
            checkin = (
                {
                    "date": str(ck_row["checkin_date"]),
                    "weightKg": _clean_num(ck_row["weight_kg"]),
                    "waistCm": _clean_num(ck_row["waist_cm"]),
                    "hipCm": _clean_num(ck_row["hip_cm"]),
                    "chestCm": _clean_num(ck_row["chest_cm"]),
                    "armCm": _clean_num(ck_row["arm_cm"]),
                    "thighCm": _clean_num(ck_row["thigh_cm"]),
                }
                if ck_row is not None
                else None
            )

            return {
                "date": target_day,
                "timezone": tz_name,
                "goal": goal,
                "water": water,
                "meals": {
                    "count": len(meals_list),
                    "totals": {
                        "kcal": _clean_num(tot_kcal),
                        "proteinG": _clean_num(tot_prot),
                        "carbsG": _clean_num(tot_carbs),
                        "fatG": _clean_num(tot_fat),
                    },
                    "entries": meals_list,
                },
                "workouts": workouts_list,
                "checkin": checkin,
            }
