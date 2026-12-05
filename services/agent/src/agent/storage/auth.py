"""Authentication and secret-hashing primitives for the multi-user SQLite store."""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{1,31}$")

SCRYPT_N = 16384
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 32
SCRYPT_MAXMEM = 32 * 1024 * 1024


def validate_slug(slug: str) -> bool:
    """Return True if *slug* (after strip/lower) matches the allowed user slug pattern."""
    if not isinstance(slug, str):
        return False
    return bool(SLUG_RE.fullmatch(slug.strip().lower()))


def normalize_slug(slug: str) -> str:
    """Normalize and validate a user slug; raises ValueError if invalid."""
    if not isinstance(slug, str):
        raise ValueError("slug must be a string")
    normalized = slug.strip().lower()
    if not SLUG_RE.fullmatch(normalized):
        raise ValueError("invalid user slug: expected 2-32 chars matching ^[a-z0-9][a-z0-9_-]{1,31}$")
    return normalized


def hash_secret(secret: str) -> str:
    """Hash a user access code with scrypt and a random 16-byte salt."""
    if not isinstance(secret, str) or not secret:
        raise ValueError("secret must be a non-empty string")
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(
        secret.encode("utf-8"),
        salt=salt,
        n=SCRYPT_N,
        r=SCRYPT_R,
        p=SCRYPT_P,
        maxmem=SCRYPT_MAXMEM,
        dklen=SCRYPT_DKLEN,
    )
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt.hex()}${derived.hex()}"


def verify_secret(secret: str, stored_hash: str) -> bool:
    """Verify *secret* against a versioned scrypt hash in constant time."""
    if not isinstance(secret, str) or not isinstance(stored_hash, str):
        return False
    parts = stored_hash.split("$")
    if len(parts) != 6 or parts[0] != "scrypt":
        return False
    try:
        n = int(parts[1])
        r = int(parts[2])
        p = int(parts[3])
        salt = bytes.fromhex(parts[4])
        expected = bytes.fromhex(parts[5])
    except ValueError:
        return False
    if n < 2 or (n & (n - 1)) != 0 or r < 1 or p < 1 or not salt or not expected:
        return False
    try:
        derived = hashlib.scrypt(
            secret.encode("utf-8"),
            salt=salt,
            n=n,
            r=r,
            p=p,
            maxmem=max(SCRYPT_MAXMEM, 128 * n * r * 2),
            dklen=len(expected),
        )
    except (ValueError, UnicodeEncodeError):
        return False
    return hmac.compare_digest(derived, expected)


def hash_session_token(token: str, pepper: str) -> str:
    """Compute HMAC-SHA256 digest of a session token using *pepper*."""
    return hmac.new(pepper.encode("utf-8"), token.encode("utf-8"), "sha256").hexdigest()


def hash_ip(ip: str, pepper: str) -> str:
    """Compute a stable, non-reversible HMAC-SHA256 key for an IP address."""
    return hmac.new(pepper.encode("utf-8"), ip.strip().encode("utf-8"), "sha256").hexdigest()[:32]
