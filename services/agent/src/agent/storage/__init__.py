"""Multi-user storage backends for Shape Pilot."""

from agent.storage.auth import (
    SLUG_RE,
    hash_ip,
    hash_secret,
    hash_session_token,
    normalize_slug,
    validate_slug,
    verify_secret,
)
from agent.storage.sqlite_store import (
    DEFAULT_MEALS,
    DEFAULT_UNITS,
    SCHEMA_VERSION,
    LoginResult,
    SessionUser,
    SqliteShapeStore,
    UserRecord,
)

__all__ = [
    "DEFAULT_MEALS",
    "DEFAULT_UNITS",
    "SCHEMA_VERSION",
    "SLUG_RE",
    "LoginResult",
    "SessionUser",
    "SqliteShapeStore",
    "UserRecord",
    "hash_ip",
    "hash_secret",
    "hash_session_token",
    "normalize_slug",
    "validate_slug",
    "verify_secret",
]
