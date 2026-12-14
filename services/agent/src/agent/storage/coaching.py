"""Private, time-limited coaching links. The diary is read only for scoped counts."""

from __future__ import annotations

import hashlib
import re
import secrets
import sqlite3
from collections.abc import Generator
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

_DAY = 86_400
_TOKEN = re.compile(r"[A-Za-z0-9_-]{24}")
_SCOPES = ("training", "nutrition")
_FIELDS = {
    "overview": set(),
    "invite": set(),
    "preview": {"code"},
    "grant": {"code", "scope", "name", "alias", "consent"},
    "revoke": {"id"},
    "detail": {"id"},
    "checkin": {"id", "obstacle"},
    "review": {"id", "week", "decision"},
    "outcome": {"id", "week", "outcome"},
}
_CHOICES = {
    "scope": _SCOPES,
    "obstacle": ("none", "schedule", "routine", "question"),
    "decision": ("keep", "discuss", "adjust_together"),
    "outcome": ("helped", "unsure", "difficult"),
}


class CoachingError(Exception):
    def __init__(self, status: int, code: str) -> None:
        super().__init__(code)
        self.status = status
        self.code = code


def migrate(db: sqlite3.Connection) -> None:
    """Join the store's migration transaction without committing or setting its version."""
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS coaching_invites (
            professional_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            code_hash TEXT NOT NULL UNIQUE,
            scope TEXT NOT NULL CHECK (scope IN ('training', 'nutrition')),
            expires_at INTEGER NOT NULL
        )
        """
    )
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS coaching_links (
            id TEXT PRIMARY KEY NOT NULL,
            student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            professional_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            scope TEXT NOT NULL CHECK (scope IN ('training', 'nutrition')),
            alias TEXT NOT NULL CHECK (length(alias) BETWEEN 1 AND 32),
            granted_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            last_viewed_at INTEGER,
            UNIQUE (student_id, scope),
            CHECK (student_id <> professional_id)
        )
        """
    )
    db.execute(
        "CREATE INDEX IF NOT EXISTS idx_coaching_professional ON coaching_links(professional_id, expires_at)"
    )
    db.execute("CREATE INDEX IF NOT EXISTS idx_invite_expiry ON coaching_invites(expires_at)")
    db.execute("CREATE INDEX IF NOT EXISTS idx_coaching_expiry ON coaching_links(expires_at)")
    db.execute(
        """
        CREATE TABLE IF NOT EXISTS coaching_checkins (
            link_id TEXT NOT NULL REFERENCES coaching_links(id) ON DELETE CASCADE,
            week TEXT NOT NULL,
            obstacle TEXT NOT NULL CHECK (obstacle IN ('none', 'schedule', 'routine', 'question')),
            decision TEXT CHECK (decision IN ('keep', 'discuss', 'adjust_together')),
            outcome TEXT CHECK (outcome IN ('helped', 'unsure', 'difficult')),
            PRIMARY KEY (link_id, week),
            CHECK (outcome IS NULL OR decision IS NOT NULL)
        )
        """
    )


def _validate(action: str, data: dict[str, Any]) -> None:
    if not isinstance(action, str) or not isinstance(data, dict) or data.keys() != _FIELDS.get(action):
        raise CoachingError(400, "invalid_request")
    for key, value in data.items():
        if key == "consent":
            if value is not True:
                raise CoachingError(400, "consent_required")
            continue
        if (
            not isinstance(value, str)
            or not value
            or not value.isprintable()
            or (key in ("code", "id") and not _TOKEN.fullmatch(value))
            or (key in _CHOICES and value not in _CHOICES[key])
        ):
            raise CoachingError(400, "invalid_request")
        if key == "week":
            try:
                day = date.fromisoformat(value)
            except ValueError:
                raise CoachingError(400, "invalid_request") from None
            if day.isoformat() != value or day.weekday() != 0:
                raise CoachingError(400, "invalid_request")
        elif key == "alias" and (
            len(value) > 32
            or value != value.strip()
            or not any(c.isalpha() for c in value)
            or not all(c.isalnum() or c in " ._’-'" for c in value)
        ):
            raise CoachingError(400, "invalid_request")


def _role(professionals: dict[str, str], user_id: str) -> str | None:
    scope = professionals.get(user_id)
    return scope if scope in _SCOPES else None


def _invite(db: sqlite3.Connection, user_id: str, role: str | None, now: int) -> dict[str, Any]:
    if not role:
        raise CoachingError(403, "professional_required")
    code = secrets.token_urlsafe(18)
    expires = now + _DAY
    db.execute(
        """
        INSERT INTO coaching_invites (professional_id, code_hash, scope, expires_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (professional_id) DO UPDATE SET
            code_hash = excluded.code_hash, scope = excluded.scope, expires_at = excluded.expires_at
        """,
        (user_id, hashlib.sha256(code.encode()).hexdigest(), role, expires),
    )
    return {"code": code, "expiresAt": expires}


_LINKS = """
    SELECT l.*, p.display_name AS professional_name, s.timezone
    FROM coaching_links l
    JOIN users p ON p.id = l.professional_id AND p.is_active = 1
    JOIN users s ON s.id = l.student_id AND s.is_active = 1
    WHERE (l.student_id = ? OR l.professional_id = ?) AND l.expires_at > ?
"""


def _public_link(row: sqlite3.Row, user_id: str) -> dict[str, Any]:
    student = row["student_id"] == user_id
    return {
        "id": row["id"],
        "side": "student" if student else "professional",
        "name": row["professional_name"] if student else row["alias"],
        "scope": row["scope"],
        "expiresAt": row["expires_at"],
        "lastViewedAt": row["last_viewed_at"],
    }


def _delete_link(db: sqlite3.Connection, link_id: str) -> None:
    # Also remove reports on standalone connections without SQLite foreign key enforcement.
    db.execute("DELETE FROM coaching_checkins WHERE link_id = ?", (link_id,))
    db.execute("DELETE FROM coaching_links WHERE id = ?", (link_id,))


def _preview_or_grant(
    db: sqlite3.Connection, user_id: str, data: dict[str, Any], professionals: dict[str, str], now: int
) -> dict[str, Any]:
    digest = hashlib.sha256(data["code"].encode()).hexdigest()
    invite = db.execute(
        """
        SELECT i.professional_id, i.scope, i.expires_at, p.display_name
        FROM coaching_invites i JOIN users p ON p.id = i.professional_id
        WHERE i.code_hash = ? AND i.expires_at > ? AND p.is_active = 1 AND p.id <> ?
        """,
        (digest, now, user_id),
    ).fetchone()
    if not invite or _role(professionals, invite["professional_id"]) != invite["scope"]:
        raise CoachingError(404, "invite_not_found")
    name, scope = invite["display_name"], invite["scope"]
    if "consent" not in data:
        return {"name": name, "scope": scope, "expiresAt": invite["expires_at"]}
    if (data["name"], data["scope"]) != (name, scope):
        raise CoachingError(409, "preview_changed")

    existing = db.execute(
        """
        SELECT id, expires_at FROM coaching_links WHERE student_id = ? AND scope = ?
        """,
        (user_id, scope),
    ).fetchone()
    if existing:
        # Disabling a professional suspends access. It is never consent to
        # destroy the student's reports when a different invitation arrives.
        if existing["expires_at"] > now:
            raise CoachingError(409, "scope_in_use")
        _delete_link(db, existing["id"])
    if db.execute("DELETE FROM coaching_invites WHERE code_hash = ?", (digest,)).rowcount != 1:
        raise CoachingError(404, "invite_not_found")
    link_id = secrets.token_urlsafe(18)
    db.execute(
        """
        INSERT INTO coaching_links (id, student_id, professional_id, scope, alias, granted_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (link_id, user_id, invite["professional_id"], scope, data["alias"], now, now + 28 * _DAY),
    )
    row = db.execute(_LINKS + " AND l.id = ?", (user_id, user_id, now, link_id)).fetchone()
    return _public_link(row, user_id)


def _today(now: int, timezone: str) -> date:
    try:
        zone = ZoneInfo(timezone)
    except (ValueError, ZoneInfoNotFoundError):
        zone = ZoneInfo("America/Sao_Paulo")
    return datetime.fromtimestamp(now, zone).date()


def _weeks(db: sqlite3.Connection, row: sqlite3.Row, today: date) -> list[dict[str, Any]]:
    if row["scope"] == "training":
        sql = """
            SELECT COUNT(*) FROM workout_logs
            WHERE user_id = ? AND workout_date BETWEEN ? AND ? AND complete = 1
              AND undone_at IS NULL AND source = 'app' AND import_id IS NULL
        """
    else:
        sql = """
            SELECT COUNT(DISTINCT meal_date) FROM meal_logs
            WHERE user_id = ? AND meal_date BETWEEN ? AND ?
        """
    weeks = []
    for offset in (21, 14, 7, 0):
        end = today - timedelta(days=offset)
        start = (end - timedelta(days=6)).isoformat()
        count = db.execute(sql, (row["student_id"], start, end.isoformat())).fetchone()[0]
        weeks.append({"start": start, "end": end.isoformat(), "count": count})
    return weeks


_REPORTS = "SELECT week, obstacle, decision, outcome FROM coaching_checkins WHERE link_id = ?"


def _report(
    db: sqlite3.Connection, action: str, data: dict[str, Any], student: bool, today: date
) -> dict[str, Any]:
    if (student and action == "review") or (not student and action != "review"):
        raise CoachingError(403, "wrong_side")
    link_id = data["id"]
    # A stable calendar week identifies reports even as the four diary windows advance daily.
    week = (today - timedelta(days=today.weekday())).isoformat()
    if action == "checkin":
        changed = db.execute(
            """
            INSERT INTO coaching_checkins (link_id, week, obstacle) VALUES (?, ?, ?)
            ON CONFLICT (link_id, week) DO NOTHING
            """,
            (link_id, week, data["obstacle"]),
        )
    else:
        week = data["week"]
        if action == "review":
            changed = db.execute(
                """
                UPDATE coaching_checkins SET decision = ?
                WHERE link_id = ? AND week = ? AND decision IS NULL
                """,
                (data["decision"], link_id, week),
            )
        else:
            changed = db.execute(
                """
                UPDATE coaching_checkins SET outcome = ?
                WHERE link_id = ? AND week = ? AND decision IS NOT NULL AND outcome IS NULL
                """,
                (data["outcome"], link_id, week),
            )
    report = db.execute(_REPORTS + " AND week = ?", (link_id, week)).fetchone()
    if not report:
        raise CoachingError(404, "checkin_not_found")
    if not changed.rowcount:
        raise CoachingError(409, "checkin_conflict")
    return dict(report)


@contextmanager
def _transaction(db: sqlite3.Connection, *, write: bool) -> Generator[None, None, None]:
    """Serialize grants even on a standalone connection. Preserve any caller-owned transaction."""
    nested = db.in_transaction
    begin = "BEGIN IMMEDIATE" if write else "BEGIN"
    db.execute("SAVEPOINT coaching" if nested else begin)
    try:
        yield
    except BaseException:
        if nested:
            db.execute("ROLLBACK TO coaching")
            db.execute("RELEASE coaching")
        else:
            db.execute("ROLLBACK")
        raise
    else:
        db.execute("RELEASE coaching" if nested else "COMMIT")


def run(
    db: sqlite3.Connection,
    user_id: str,
    action: str,
    data: dict[str, Any],
    *,
    professionals: dict[str, str],
    now: int,
) -> dict[str, Any]:
    _validate(action, data)
    with _transaction(db, write=action not in ("overview", "preview")):
        if not db.execute("SELECT 1 FROM users WHERE id = ? AND is_active = 1", (user_id,)).fetchone():
            raise CoachingError(403, "inactive_account")
        role = _role(professionals, user_id)
        if action == "overview":
            rows = db.execute(_LINKS + " ORDER BY l.granted_at DESC, l.id", (user_id, user_id, now))
            links = [
                _public_link(row, user_id)
                for row in rows
                if _role(professionals, row["professional_id"]) == row["scope"]
            ]
            # The student can always withdraw, including when a professional has
            # left the pilot or the operator has disabled new enrollments.
            live = {link["id"] for link in links}
            paused = [
                dict(item)
                for item in db.execute(
                    "SELECT id, scope FROM coaching_links WHERE student_id=? AND expires_at>?",
                    (user_id, now),
                )
                if item["id"] not in live
            ]
            return {"role": role, "links": links, **({"paused": paused} if paused else {})}
        if action == "invite":
            return _invite(db, user_id, role, now)
        if action in ("preview", "grant"):
            return _preview_or_grant(db, user_id, data, professionals, now)

        if (
            action == "revoke"
            and db.execute(
                "SELECT 1 FROM coaching_links WHERE id=? AND student_id=? AND expires_at>?",
                (data["id"], user_id, now),
            ).fetchone()
        ):
            _delete_link(db, data["id"])
            return {"ok": True}
        row = db.execute(_LINKS + " AND l.id = ?", (user_id, user_id, now, data["id"])).fetchone()
        if not row or _role(professionals, row["professional_id"]) != row["scope"]:
            raise CoachingError(404, "link_not_found")
        if action == "revoke":
            _delete_link(db, row["id"])
            return {"ok": True}

        student = row["student_id"] == user_id
        today = _today(now, row["timezone"])
        if action == "detail":
            link = _public_link(row, user_id)
            if not student:
                db.execute("UPDATE coaching_links SET last_viewed_at = ? WHERE id = ?", (now, row["id"]))
                link["lastViewedAt"] = now
            reports = db.execute(_REPORTS + " ORDER BY week DESC", (row["id"],))
            return {
                "link": link,
                "weeks": _weeks(db, row, today),
                "checkins": [dict(report) for report in reports],
            }
        return _report(db, action, data, student, today)
