"""Private, opt-in product survey. This module does not subscribe or bill anyone."""

from __future__ import annotations

import json
import re
import sqlite3
from typing import Any

KEEP_SECONDS = 28 * 86400
CHOICES = ("consider", "unsure", "free")
CHANNELS = ("skip", "community", "professional", "invitation", "search", "other")


def professionals(raw: str) -> dict[str, str]:
    """Internal UUIDs only. Fail closed on duplicate, ambiguous or malformed configuration."""

    def to_map(rows: list[tuple[str, Any]]) -> dict[str, str]:
        valid: dict[str, str] = {}
        for key, scope in rows:
            if (
                key in valid
                or not re.fullmatch("[a-f0-9]{32}", key)
                or scope not in ("nutrition", "training")
            ):
                raise ValueError
            valid[key] = scope
        return valid

    if not raw or len(raw) > 65536:
        return {}
    try:
        result = json.loads(raw, object_pairs_hook=to_map)
        return result if isinstance(result, dict) else {}
    except (ValueError, RecursionError):
        return {}


def price_cents(raw: str) -> int | None:
    return int(raw) if re.fullmatch("[1-9][0-9]{0,5}", raw) else None


def migrate(db: sqlite3.Connection) -> None:
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS shape_pilot_interest (
            user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            price_cents INTEGER NOT NULL CHECK(price_cents BETWEEN 1 AND 999999),
            choice TEXT NOT NULL CHECK(choice IN ('consider','unsure','free')),
            channel TEXT NOT NULL
                CHECK(channel IN ('skip','community','professional','invitation','search','other')),
            expires_at INTEGER NOT NULL
        )
        """
    )

    db.execute("CREATE INDEX IF NOT EXISTS idx_pilot_expiry ON shape_pilot_interest(expires_at)")


def prune_if_due(db: sqlite3.Connection, now: int) -> None:
    """Keep a continuously running service clean without polling or a background job."""
    due = db.execute(
        """
        SELECT EXISTS(SELECT 1 FROM shape_pilot_interest WHERE expires_at<=?)
            OR EXISTS(SELECT 1 FROM coaching_invites WHERE expires_at<=?)
            OR EXISTS(SELECT 1 FROM coaching_links WHERE expires_at<=?)
        """,
        (now, now, now),
    ).fetchone()[0]
    if due:
        # SQLite is in autocommit mode on entry. Cascading foreign keys remove
        # the associated weekly reports in this same transaction.
        with db:
            db.execute("BEGIN IMMEDIATE")
            prune(db, now)


def prune(db: sqlite3.Connection, now: int) -> None:
    db.execute("DELETE FROM shape_pilot_interest WHERE expires_at <= ?", (now,))
    db.execute("DELETE FROM coaching_invites WHERE expires_at <= ?", (now,))
    db.execute("DELETE FROM coaching_links WHERE expires_at <= ?", (now,))


def interest(
    db: sqlite3.Connection,
    user_id: str,
    method: str,
    data: dict[str, Any],
    *,
    price: int | None,
    now: int,
) -> dict[str, Any]:
    if method == "DELETE":
        db.execute("DELETE FROM shape_pilot_interest WHERE user_id = ?", (user_id,))
    elif method == "PUT":
        data = {"channel": "skip", **data}
        if (
            not price
            or set(data) != {"priceCents", "choice", "channel", "consent"}
            or data["consent"] is not True
            or type(data["priceCents"]) is not int
            or data["priceCents"] != price
            or data["choice"] not in CHOICES
            or data["channel"] not in CHANNELS
        ):
            raise ValueError("invalid response")
        db.execute(
            """
            INSERT INTO shape_pilot_interest(user_id,price_cents,choice,channel,expires_at) VALUES(?,?,?,?,?)
            ON CONFLICT(user_id) DO UPDATE SET price_cents=excluded.price_cents, choice=excluded.choice,
                channel=excluded.channel, expires_at=excluded.expires_at
            """,
            (user_id, price, data["choice"], data["channel"], now + KEEP_SECONDS),
        )
    row = db.execute(
        "SELECT price_cents AS priceCents, choice, channel, expires_at AS expiresAt "
        "FROM shape_pilot_interest WHERE user_id=? AND expires_at>?",
        (user_id, now),
    ).fetchone()
    return {"priceCents": price, "response": dict(row) if row else None}
