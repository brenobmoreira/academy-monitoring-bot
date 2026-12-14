"""Synthetic accounts and diaries only. Exercise the same row factory and schema as the app."""

from __future__ import annotations

import hashlib
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime
from threading import Barrier
from typing import Any

import pytest

from agent.storage.coaching import CoachingError, migrate, run
from agent.storage.sqlite_store import SqliteShapeStore

DAY = 86_400
# Monday UTC, still Sunday 13 Dec in the student's timezone.
NOW = int(datetime(2026, 12, 14, 2, 59, tzinfo=UTC).timestamp())
WEEK = "2026-12-07"
ROLES = {"coach": "training", "other": "training", "diet": "nutrition"}


@pytest.fixture
def store(tmp_path):
    store = SqliteShapeStore(tmp_path / "test.sqlite3", "synthetic-pepper-for-coaching")
    with store.connect(write=True) as db:
        migrate(db)
        db.executemany(
            """
            INSERT INTO users (id, slug, display_name, secret_hash, timezone, created_at, updated_at)
            VALUES (?, ?, ?, 'unused', ?, 0, 0)
            """,
            [
                ("student", "hidden-one", "Nome privado", "America/Sao_Paulo"),
                ("stranger", "hidden-two", "Outra pessoa", "UTC"),
                ("coach", "hidden-three", "Treinador A", "UTC"),
                ("other", "hidden-four", "Treinador B", "UTC"),
                ("diet", "hidden-five", "Nutri C", "UTC"),
            ],
        )
    return store


@pytest.fixture
def db(store):
    with store.connect() as connection:
        yield connection


def call(db, user, action, *, now=NOW, roles=ROLES, **data):
    return run(db, user, action, data, professionals=roles, now=now)


def grant_data(db, coach="coach", *, now=NOW):
    code = call(db, coach, "invite", now=now)["code"]
    preview = call(db, "student", "preview", code=code, now=now)
    return dict(code=code, scope=preview["scope"], name=preview["name"], alias="Ipê Azul", consent=True)


def grant(db, coach="coach"):
    return call(db, "student", "grant", **grant_data(db, coach))["id"]


@contextmanager
def error(status, code):
    with pytest.raises(CoachingError) as exc:
        yield
    assert (exc.value.status, exc.value.code, str(exc.value)) == (status, code, code)


def test_migration_is_additive_idempotent_and_joins_callers_transaction():
    db = sqlite3.connect(":memory:", isolation_level=None)
    try:
        db.execute("CREATE TABLE users(id TEXT PRIMARY KEY)")
        db.execute("PRAGMA user_version = 14")
        db.execute("BEGIN IMMEDIATE")
        migrate(db)
        migrate(db)
        assert db.in_transaction
        assert db.execute("PRAGMA user_version").fetchone()[0] == 14
        db.rollback()
        assert db.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall() == [("users",)]
    finally:
        db.close()


def test_invites_are_private_rotated_single_use_and_expire_at_boundary(db):
    with error(403, "professional_required"):
        call(db, "student", "invite")
    with error(403, "professional_required"):
        call(db, "coach", "invite", roles={})
    with error(403, "inactive_account"):
        call(db, "absent", "overview")
    old = call(db, "coach", "invite")
    invite = call(db, "coach", "invite")
    code = invite["code"]
    assert invite == {"code": code, "expiresAt": NOW + DAY}
    assert len(code) == 24 and old["code"] != code
    stored = db.execute("SELECT * FROM coaching_invites").fetchall()
    assert len(stored) == 1 and code not in tuple(stored[0])
    assert stored[0]["code_hash"] == hashlib.sha256(code.encode()).hexdigest()
    with error(404, "invite_not_found"):
        call(db, "student", "preview", code=old["code"])
    for action in ("preview", "grant"):
        data = {"code": code}
        if action == "grant":
            data.update(name="Treinador A", scope="training", alias="Teste", consent=True)
        with error(404, "invite_not_found"):
            call(db, "coach", action, **data)
        with error(404, "invite_not_found"):
            call(db, "student", action, now=NOW + DAY, **data)

    assert call(db, "student", "preview", code=code, now=NOW + DAY - 1) == {
        "name": "Treinador A",
        "scope": "training",
        "expiresAt": NOW + DAY,
    }
    assert call(db, "coach", "overview") == {"role": "training", "links": []}
    assert call(db, "student", "overview") == {"role": None, "links": []}
    assert db.execute("SELECT COUNT(*) FROM coaching_invites").fetchone()[0] == 1


def test_grant_requires_exact_preview_and_consent_and_never_returns_login_data(db):
    data = grant_data(db)
    for consent in (False, 0, 1, "true", None, []):
        with error(400, "consent_required"):
            call(db, "student", "grant", **(data | {"consent": consent}))
    for change in ({"scope": "nutrition"}, {"name": "Treinador B"}):
        with error(409, "preview_changed"):
            call(db, "student", "grant", **(data | change))
    db.execute("UPDATE users SET display_name = 'Treinador Z' WHERE id = 'coach'")
    with error(409, "preview_changed"):
        call(db, "student", "grant", **data)
    data["name"] = call(db, "student", "preview", code=data["code"])["name"]
    link = call(db, "student", "grant", **data)
    assert len(link["id"]) == 24 and link["id"] != data["code"]
    assert link == {
        "id": link["id"],
        "name": "Treinador Z",
        "side": "student",
        "scope": "training",
        "expiresAt": NOW + 28 * DAY,
        "lastViewedAt": None,
    }
    assert call(db, "student", "overview") == {"role": None, "links": [link]}
    assert call(db, "coach", "overview") == {
        "role": "training",
        "links": [link | {"name": "Ipê Azul", "side": "professional"}],
    }
    assert call(db, "other", "overview") == {"role": "training", "links": []}
    assert call(db, "stranger", "overview") == {"role": None, "links": []}
    with error(404, "invite_not_found"):
        call(db, "stranger", "grant", **data)
    with error(404, "invite_not_found"):
        call(db, "student", "preview", code=data["code"])


def test_requests_are_closed_to_extra_fields_wrong_types_and_free_text(db):
    data = grant_data(db)
    bad: list[tuple[Any, Any]] = [
        ("unknown", {}),
        ([], {}),
        ("overview", []),
        ("overview", {"user_id": "stranger"}),
        ("invite", {"scope": "training"}),
        ("preview", {"code": "a" * 23}),
        ("preview", {"code": "@" * 24}),
        ("grant", data | {"scope": []}),
        ("grant", data | {"name": 1}),
        ("grant", data | {"scope": "both"}),
        ("grant", data | {"student_id": "stranger"}),
        ("detail", {"id": "a" * 25}),
        ("revoke", {"id": None}),
        ("review", {"id": "a" * 24, "week": WEEK, "decision": "change plan"}),
        ("outcome", {"id": "a" * 24, "week": WEEK, "outcome": []}),
        ("checkin", {"id": "a" * 24, "obstacle": "notes"}),
        ("checkin", {"id": "a" * 24, "obstacle": "none", "message": "secret"}),
    ]
    bad.extend(("grant", {k: v for k, v in data.items() if k != field}) for field in data)
    for alias in ("", " ", " padded ", "x" * 33, "a\nb", "\ud800", "123456", "a@example.test", {}, None):
        bad.append(("grant", data | {"alias": alias}))
    for week in ("20261207", "2026-12-08", "2026-11-31", "2026-W50-1", "yesterday", None):
        bad.append(("review", {"id": "a" * 24, "week": week, "decision": "keep"}))
    for action, payload in bad:
        with error(400, "invalid_request"):
            run(db, "student", action, payload, professionals=ROLES, now=NOW)
    call(db, "student", "grant", **(data | {"alias": "Á" * 32}))


def test_trust_and_both_accounts_are_checked_on_every_action(db):
    link_id = grant(db)
    pending = grant_data(db)
    call(db, "student", "checkin", id=link_id, obstacle="none")
    for roles in ({}, {"other": "training"}, {"coach": "nutrition"}, {"coach": "invalid"}):
        assert call(db, "student", "overview", roles=roles)["links"] == []
        assert call(db, "coach", "overview", roles=roles)["links"] == []
        with error(404, "invite_not_found"):
            call(db, "stranger", "preview", code=pending["code"], roles=roles)
        with error(404, "invite_not_found"):
            call(db, "stranger", "grant", roles=roles, **pending)
        for user, action, extra in (
            ("student", "detail", {}),
            ("coach", "detail", {}),
            ("coach", "revoke", {}),
            ("student", "checkin", {"obstacle": "routine"}),
            ("coach", "review", {"week": WEEK, "decision": "keep"}),
            ("student", "outcome", {"week": WEEK, "outcome": "unsure"}),
        ):
            with error(404, "link_not_found"):
                call(db, user, action, roles=roles, id=link_id, **extra)
    for inactive, active in (("student", "coach"), ("coach", "student")):
        db.execute("UPDATE users SET is_active = 0 WHERE id = ?", (inactive,))
        with error(403, "inactive_account"):
            call(db, inactive, "detail", id=link_id)
        with error(404, "link_not_found"):
            call(db, active, "detail", id=link_id)
        assert call(db, active, "overview")["links"] == []
        if inactive == "coach":
            with error(404, "invite_not_found"):
                call(db, "stranger", "grant", **pending)
        db.execute("UPDATE users SET is_active = 1 WHERE id = ?", (inactive,))


def test_revoke_by_either_side_deletes_only_its_reports_and_releases_scope(db):
    training = grant(db)
    diet = grant(db, "diet")
    for link_id in (training, diet):
        call(db, "student", "checkin", id=link_id, obstacle="question")
    assert len(call(db, "student", "overview")["links"]) == 2
    pending = grant_data(db, "other")
    with error(409, "scope_in_use"):
        call(db, "student", "grant", **pending)
    for user in ("stranger", "diet", "other"):
        for action in ("detail", "revoke"):
            with error(404, "link_not_found"):
                call(db, user, action, id=training)
    assert call(db, "student", "revoke", id=training) == {"ok": True}
    with error(404, "link_not_found"):
        call(db, "coach", "detail", id=training)
    replacement = call(db, "student", "grant", **pending)
    assert replacement["id"] != training
    assert call(db, "other", "detail", id=replacement["id"])["checkins"] == []
    assert len(call(db, "diet", "detail", id=diet)["checkins"]) == 1
    assert call(db, "diet", "revoke", id=diet) == {"ok": True}
    assert db.execute("SELECT COUNT(*) FROM coaching_checkins").fetchone()[0] == 0
    assert call(db, "student", "overview")["links"] == [replacement | {"lastViewedAt": NOW}]


def test_expiry_hides_reports_and_releases_scope_without_inheriting_history(db):
    training = grant(db)
    call(db, "student", "checkin", id=training, obstacle="schedule")
    expires = NOW + 28 * DAY
    assert len(call(db, "coach", "overview", now=expires - 1)["links"]) == 1
    for user in ("student", "coach"):
        assert call(db, user, "overview", now=expires)["links"] == []
        with error(404, "link_not_found"):
            call(db, user, "detail", id=training, now=expires)
    with error(404, "link_not_found"):
        call(db, "coach", "review", id=training, week=WEEK, decision="keep", now=expires)
    fresh = call(db, "student", "grant", now=expires, **grant_data(db, now=expires))
    assert fresh["id"] != training
    assert db.execute("SELECT COUNT(*) FROM coaching_checkins").fetchone()[0] == 0


def test_paused_link_requires_explicit_revocation_before_replacement(db):
    old = grant(db)
    call(db, "student", "checkin", id=old, obstacle="routine")
    pending = grant_data(db, "other")
    with error(409, "scope_in_use"):
        call(db, "student", "grant", roles={"other": "training"}, **pending)
    assert db.execute("SELECT COUNT(*) FROM coaching_checkins WHERE link_id=?", (old,)).fetchone()[0] == 1
    assert call(db, "student", "overview", roles={"other": "training"})["paused"] == [
        {"id": old, "scope": "training"}
    ]
    assert call(db, "student", "revoke", id=old, roles={"other": "training"}) == {"ok": True}
    assert db.execute("SELECT COUNT(*) FROM coaching_checkins").fetchone()[0] == 0
    fresh = call(db, "student", "grant", roles={"other": "training"}, **pending)
    assert call(db, "coach", "overview")["links"] == []
    assert call(db, "student", "overview")["links"] == [fresh]
    assert call(db, "other", "detail", id=fresh["id"])["checkins"] == []
    with error(404, "link_not_found"):
        call(db, "coach", "detail", id=old)


def test_detail_shares_only_scoped_counts_in_student_local_windows_and_tracks_professional_reads(db):
    training = grant(db)
    diet = grant(db, "diet")
    db.executemany(
        """
        INSERT INTO workout_logs (submission_id, user_id, workout_date, complete, undone_at, source,
                                  import_id, session_name, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'Sessão privada', 0)
        """,
        [
            (str(i), "student", day, 1, None, "app", None)
            for i, day in enumerate(
                [
                    "2026-11-15",
                    "2026-11-16",
                    "2026-11-22",
                    "2026-11-23",
                    "2026-12-13",
                    "2026-12-13",
                    "2026-12-14",
                ]
            )
        ]
        + [
            ("undone", "student", "2026-12-10", 1, NOW, "app", None),
            ("partial", "student", "2026-12-10", 0, None, "app", None),
            ("hevy", "student", "2026-12-10", 1, None, "import_hevy", None),
            ("import", "student", "2026-12-10", 1, None, "app", "batch"),
            ("other", "stranger", "2026-12-10", 1, None, "app", None),
        ],
    )
    db.executemany(
        """
        INSERT INTO meal_logs (submission_id, user_id, meal_date, meal_name, items_json, kcal, created_at)
        VALUES (?, ?, ?, 'Refeição privada', '[{"name":"privado"}]', 345.0, 0)
        """,
        [
            ("a", "student", "2026-11-15"),
            ("b", "student", "2026-11-16"),
            ("c", "student", "2026-11-30"),
            ("d", "student", "2026-12-06"),
            ("e", "student", "2026-12-13"),
            ("f", "student", "2026-12-13"),
            ("g", "student", "2026-12-14"),
            ("h", "stranger", "2026-12-01"),
        ],
    )
    windows = [
        ("2026-11-16", "2026-11-22"),
        ("2026-11-23", "2026-11-29"),
        ("2026-11-30", "2026-12-06"),
        ("2026-12-07", "2026-12-13"),
    ]
    before = db.total_changes
    for role, link_id, counts in (("coach", training, [2, 1, 0, 2]), ("diet", diet, [1, 0, 2, 1])):
        assert call(db, "student", "detail", id=link_id)["link"]["lastViewedAt"] is None
        link = call(db, role, "overview")["links"][0]
        assert link["lastViewedAt"] is None
        assert call(db, role, "detail", id=link_id, now=NOW + 10) == {
            "link": link | {"lastViewedAt": NOW + 10},
            "weeks": [
                {"start": start, "end": end, "count": count}
                for (start, end), count in zip(windows, counts, strict=True)
            ],
            "checkins": [],
        }
        assert call(db, "student", "detail", id=link_id, now=NOW + 20)["link"]["lastViewedAt"] == NOW + 10
    assert db.total_changes == before + 2


def test_reports_are_weekly_role_bound_and_each_step_is_write_once(db):
    link_id = grant(db)
    diet = grant(db, "diet")
    review = dict(id=link_id, week=WEEK, decision="adjust_together")
    outcome = dict(id=link_id, week=WEEK, outcome="helped")
    with error(404, "checkin_not_found"):
        call(db, "coach", "review", **review)
    with error(403, "wrong_side"):
        call(db, "coach", "checkin", id=link_id, obstacle="question")
    first = call(db, "student", "checkin", id=link_id, obstacle="routine")
    assert first == {"week": WEEK, "obstacle": "routine", "decision": None, "outcome": None}
    with error(409, "checkin_conflict"):
        call(db, "student", "checkin", id=link_id, obstacle="schedule", now=NOW + 59)
    with error(403, "wrong_side"):
        call(db, "student", "review", **review)
    with error(404, "link_not_found"):
        call(db, "diet", "review", **review)
    with error(404, "checkin_not_found"):
        call(db, "diet", "review", **(review | {"id": diet}))
    with error(409, "checkin_conflict"):
        call(db, "student", "outcome", **outcome)
    decided = call(db, "coach", "review", **review)
    assert decided == first | {"decision": "adjust_together"}
    with error(409, "checkin_conflict"):
        call(db, "coach", "review", **(review | {"decision": "keep"}))
    with error(403, "wrong_side"):
        call(db, "coach", "outcome", **outcome)
    second = call(db, "student", "checkin", id=link_id, obstacle="none", now=NOW + 60)
    assert second["week"] == "2026-12-14"
    result = call(db, "student", "outcome", **outcome, now=NOW + DAY)
    assert result == decided | {"outcome": "helped"}
    with error(409, "checkin_conflict"):
        call(db, "student", "outcome", **(outcome | {"outcome": "unsure"}), now=NOW + DAY)
    detail = call(db, "student", "detail", id=link_id, now=NOW + DAY)
    assert detail["checkins"] == [second, result]
    assert detail["link"]["lastViewedAt"] is None


def test_grant_rollback_restores_invite_without_committing_outer_work(db):
    data = grant_data(db)
    db.execute("BEGIN IMMEDIATE")
    db.execute(
        """CREATE TEMP TRIGGER fail_insert BEFORE INSERT ON coaching_links
           BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END"""
    )
    with pytest.raises(sqlite3.IntegrityError, match="synthetic failure"):
        call(db, "student", "grant", **data)
    assert db.in_transaction
    db.execute("DROP TRIGGER fail_insert")
    call(db, "student", "grant", **data)
    assert db.in_transaction
    db.rollback()
    assert call(db, "student", "overview")["links"] == []
    call(db, "student", "grant", **data)


@pytest.mark.parametrize("same_invite", [True, False])
def test_racing_grants_consume_one_invite_and_fill_one_scope(store, db, same_invite):
    first = grant_data(db)
    second = first if same_invite else grant_data(db, "other")
    barrier = Barrier(2, timeout=5)

    def attempt(user, data):
        with store.connect() as connection:
            barrier.wait()
            try:
                call(connection, user, "grant", **data)
            except CoachingError as exc:
                return exc.code
            return "granted"

    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(attempt, "student", first)
        main = attempt("stranger" if same_invite else "student", second)
        assert {main, future.result()} == {"granted", "invite_not_found" if same_invite else "scope_in_use"}
    assert db.execute("SELECT COUNT(*) FROM coaching_links").fetchone()[0] == 1
    assert db.execute("SELECT COUNT(*) FROM coaching_invites").fetchone()[0] == int(not same_invite)
