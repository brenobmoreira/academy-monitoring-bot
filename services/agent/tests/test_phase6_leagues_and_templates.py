"""Phase 6 PR 1 tests: Plan Templates Catalog, Closed Friends Leagues & Monthly Season Engine."""

from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.storage.sqlite_store import (
    LEAGUE_JOIN_LIMIT,
    LEAGUE_MAX_MEMBERS,
    LEAGUE_MAX_PER_USER,
    MUSCLE_GROUPS,
    SCHEMA_VERSION,
    SqliteShapeStore,
)

ORIGIN = "https://shape.example.test"
PEPPER = "phase6-leagues-templates-test-pepper-0123456789"
LUAN_CODE = "luan-secret-code-1234567890"
BRENO_CODE = "breno-secret-code-0987654321"
VITOR_CODE = "vitor-secret-code-1122334455"


def _make_sqlite_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> tuple[Path, SqliteShapeStore]:
    db_path = tmp_path / "shape_phase6.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    store.create_user("luan", "Luan", LUAN_CODE, timezone="America/Sao_Paulo")
    store.create_user("breno", "Breno", BRENO_CODE, timezone="America/Sao_Paulo")
    store.create_user("vitor", "Vitor", VITOR_CODE, timezone="America/Sao_Paulo")
    for key, value in {
        "SHAPE_BACKEND": "sqlite",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_SQLITE_DB": str(db_path),
        "SHAPE_SESSION_PEPPER": PEPPER,
    }.items():
        monkeypatch.setenv(key, value)
    return db_path, store


def _login(client: TestClient, slug: str, code: str) -> dict[str, str]:
    resp = client.post(
        "/api/session",
        json={"user": slug, "code": code},
        headers={"Origin": ORIGIN},
    )
    assert resp.status_code == 200
    cat = client.get("/api/catalog")
    assert cat.status_code == 200
    return {"Origin": ORIGIN, "X-Shape-Account": cat.json()["account"]}


def _collect_keys(obj: Any) -> set[str]:
    keys: set[str] = set()
    if isinstance(obj, dict):
        for k, v in obj.items():
            keys.add(str(k))
            keys |= _collect_keys(v)
    elif isinstance(obj, list):
        for item in obj:
            keys |= _collect_keys(item)
    return keys


def test_capabilities_and_sheet_mode_501_for_phase6_routes(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    for name in (
        "TRANSCRIBE_API_KEY",
        "LLM_API_KEY",
        "VOICE_API_ENABLED",
        "SHAPE_COACH_PROFESSIONALS",
        "SHAPE_PILOT_PRICE_CENTS",
        "SHAPE_VAPID_PRIVATE_KEY",
    ):
        monkeypatch.delenv(name, raising=False)  # features.voice is env-driven
    _make_sqlite_env(monkeypatch, tmp_path)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        caps = client.get("/api/capabilities")
        assert caps.status_code == 200
        assert caps.json() == {
            "authMode": "multi",
            "features": {
                "plan": True,
                "progress": True,
                "checkins": True,
                "customFoods": True,
                "rememberLogin": True,
                "planTemplates": True,
                "leagues": True,
                "aiConnect": True,
                "signup": True,
                "rememberSignup": True,
                "changePassword": True,
                "voice": False,
                "foodPortions": True,
                "foodTools": True,
                "shapingWeek": True,
                "pilotManagement": True,
                "coaching": False,
                "offerSurvey": False,
                "photoMeal": False,
                "progression": True,
                "workoutImport": True,
                "progressPhotos": False,
                "planShare": True,
                "leagueFeed": True,
                "leagueChallenges": True,
            },
        }

    for key, value in {
        "SHAPE_BACKEND": "sheet",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_PILOT_ACCESS_CODE": "a-long-fixture-code-never-used-in-production",
        "SHAPE_PILOT_DB": str(tmp_path / "pilot_sheet_p6.sqlite3"),
        "SHEET_API_URL": "https://sheet.example.test/exec",
        "SHEET_API_KEY": "sheet-fixture-secret",
    }.items():
        monkeypatch.setenv(key, value)

    fake_id = "a" * 32
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        caps = client.get("/api/capabilities")
        assert caps.status_code == 200
        assert caps.json() == {
            "authMode": "single",
            "features": {
                "plan": False,
                "progress": False,
                "checkins": False,
                "customFoods": False,
                "rememberLogin": False,
                "planTemplates": False,
                "leagues": False,
                "aiConnect": False,
                "signup": False,
                "rememberSignup": False,
                "changePassword": False,
                "voice": False,
                "foodPortions": False,
                "foodTools": False,
                "shapingWeek": False,
                "pilotManagement": False,
                "coaching": False,
                "offerSurvey": False,
                "photoMeal": False,
                "progression": False,
                "workoutImport": False,
                "progressPhotos": False,
                "planShare": False,
                "leagueFeed": False,
                "leagueChallenges": False,
            },
        }
        expected_501 = {"status": "unsupported", "code": "sqlite_only"}
        for method, path in [
            ("GET", "/api/plan/templates"),
            ("GET", "/api/leagues"),
            ("POST", "/api/leagues"),
            ("POST", "/api/leagues/join"),
            ("GET", f"/api/leagues/{fake_id}"),
            ("POST", f"/api/leagues/{fake_id}/leave"),
            ("POST", f"/api/leagues/{fake_id}/rotate-code"),
            ("DELETE", f"/api/leagues/{fake_id}"),
        ]:
            resp = client.request(method, path)
            assert resp.status_code == 501, f"{method} {path} should return 501 in sheet mode"
            assert resp.json() == expected_501


def test_sqlite_v2_to_v3_migration_atomic_and_preserves_data(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    db_path = tmp_path / "legacy_v2.sqlite3"
    # Build a real v2 database (without leagues/league_members tables)
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
        PRAGMA journal_mode = WAL;
        CREATE TABLE users (
            id TEXT PRIMARY KEY,
            slug TEXT NOT NULL UNIQUE,
            display_name TEXT NOT NULL,
            secret_hash TEXT NOT NULL,
            timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE sessions (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE TABLE training_plans (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL
        );
        CREATE TABLE plan_sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            plan_id TEXT NOT NULL REFERENCES training_plans(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            position INTEGER NOT NULL DEFAULT 0,
            UNIQUE(plan_id, name)
        );
        CREATE TABLE plan_exercises (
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
        CREATE TABLE user_foods (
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
        CREATE TABLE workout_logs (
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
        PRAGMA user_version = 2;
        INSERT INTO users (id, slug, display_name, secret_hash, timezone, is_active, created_at, updated_at)
        VALUES ('u1', 'luan', 'Luan', 'scrypt$fake', 'America/Sao_Paulo', 1, 100, 100);
        INSERT INTO training_plans (id, user_id, name, is_active, created_at)
        VALUES ('P2', 'u1', 'Plano v2', 1, 100);
        INSERT INTO plan_sessions (plan_id, name, position) VALUES ('P2', 'Push', 0);
        INSERT INTO plan_exercises (
            plan_id, session_name, position, exercise_name, muscle_group,
            work_sets, reps_min, reps_max, active
        )
        VALUES ('P2', 'Push', 0, 'Supino Reto', 'Peito', 3, 6, 10, 1);
        INSERT INTO workout_logs (user_id, submission_id, workout_date, session_name, complete, created_at)
        VALUES ('u1', '11111111111111111111111111111111', '2026-04-01', 'Push', 1, 200);
        """
    )
    conn.commit()
    conn.close()

    observed: list[tuple[str, bool]] = []
    orig_connect = SqliteShapeStore.connect

    class _TxSpy:
        def __init__(self, inner: sqlite3.Connection) -> None:
            self._inner = inner

        def execute(self, sql: str, *args: Any, **kwargs: Any) -> sqlite3.Cursor:
            observed.append((" ".join(sql.split()), bool(self._inner.in_transaction)))
            return self._inner.execute(sql, *args, **kwargs)

        def __getattr__(self, name: str) -> object:
            return getattr(self._inner, name)

    @contextmanager
    def _wrapped_connect(self: SqliteShapeStore, *, write: bool = False):  # type: ignore[no-untyped-def]
        with orig_connect(self, write=write) as inner:
            yield _TxSpy(inner) if write else inner

    monkeypatch.setattr(SqliteShapeStore, "connect", _wrapped_connect)
    store = SqliteShapeStore(db_path, PEPPER)

    assert any(sql.startswith("CREATE TABLE IF NOT EXISTS leagues ") and in_tx for sql, in_tx in observed)
    assert any(
        sql.startswith("CREATE TABLE IF NOT EXISTS league_members ") and in_tx for sql, in_tx in observed
    )
    assert any(
        sql.startswith("CREATE INDEX IF NOT EXISTS idx_league_members_user") and in_tx
        for sql, in_tx in observed
    )
    assert any(sql == f"PRAGMA user_version = {SCHEMA_VERSION}" and in_tx for sql, in_tx in observed)

    with store.connect() as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        wk_count = db.execute("SELECT COUNT(*) FROM workout_logs WHERE user_id = 'u1'").fetchone()[0]
        assert wk_count == 1
        tables = {
            r["name"] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        assert {"leagues", "league_members"} <= tables

    plan = store.get_plan("u1")
    assert plan["plan"]["name"] == "Plano v2"
    assert plan["plan"]["sessions"][0]["exercises"][0]["name"] == "Supino Reto"


def test_plan_templates_catalog_and_apply_all_five_via_put_plan(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _make_sqlite_env(monkeypatch, tmp_path)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        # Unauthenticated rejected
        assert client.get("/api/plan/templates").status_code == 401

        luan_headers = _login(client, "luan", LUAN_CODE)
        # Missing X-Shape-Account -> 409
        assert client.get("/api/plan/templates", headers={"Origin": ORIGIN}).status_code == 409

        resp = client.get("/api/plan/templates", headers=luan_headers)
        assert resp.status_code == 200
        templates = resp.json()["templates"]
        assert len(templates) == 5
        assert [t["id"] for t in templates] == [
            "ppl_6x",
            "upper_lower_4x",
            "full_body_3x",
            "abc_3x",
            "lower_focus_4x",
        ]

        valid_groups = set(MUSCLE_GROUPS)
        for tpl in templates:
            assert isinstance(tpl["name"], str) and tpl["name"]
            assert isinstance(tpl["level"], str) and tpl["level"]
            assert isinstance(tpl["description"], str) and tpl["description"]
            assert tpl["daysPerWeek"] == len(tpl["sessions"])
            for sess in tpl["sessions"]:
                assert sess["exercises"]
                for ex in sess["exercises"]:
                    assert ex["muscleGroup"] in valid_groups

            put_res = client.put(
                "/api/plan",
                json={"name": tpl["name"], "sessions": tpl["sessions"]},
                headers=luan_headers,
            )
            assert put_res.status_code == 200, f"Template {tpl['id']} failed PUT /api/plan: {put_res.text}"
            saved = put_res.json()["plan"]
            assert saved["name"] == tpl["name"]
            assert [s["name"] for s in saved["sessions"]] == [s["name"] for s in tpl["sessions"]]

            cat = client.get("/api/catalog", headers=luan_headers).json()["catalog"]
            assert cat["sessions"] == [s["name"] for s in tpl["sessions"]]
            expected_ex_count = sum(len(s["exercises"]) for s in tpl["sessions"])
            assert len(cat["plan"]) == expected_ex_count


def test_leagues_full_lifecycle_permissions_rate_limit_and_limits(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _db_path, store = _make_sqlite_env(monkeypatch, tmp_path)

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        luan_h = _login(client, "luan", LUAN_CODE)

        # Validation & Origin checks
        assert client.post("/api/leagues", json={"name": "A"}, headers=luan_h).status_code == 422
        assert client.post("/api/leagues", json={"name": "X" * 51}, headers=luan_h).status_code == 422
        assert (
            client.post("/api/leagues", json={"name": "Liga", "extra": 1}, headers=luan_h).status_code == 422
        )
        assert (
            client.post(
                "/api/leagues",
                json={"name": "Liga Origem Ruim"},
                headers={"Origin": "https://evil.example", "X-Shape-Account": luan_h["X-Shape-Account"]},
            ).status_code
            == 403
        )

        # Create league (201)
        create_res = client.post("/api/leagues", json={"name": "  Turma do Shape  "}, headers=luan_h)
        assert create_res.status_code == 201
        league = create_res.json()["league"]
        league_id = league["id"]
        invite_code = league["inviteCode"]
        assert len(league_id) == 32
        assert len(invite_code) == 8
        assert not any(ch in invite_code for ch in "IO01")
        assert league["name"] == "Turma do Shape"
        assert league["role"] == "owner"
        assert league["memberCount"] == 1

        # List leagues for Luan
        list_luan = client.get("/api/leagues", headers=luan_h)
        assert list_luan.status_code == 200
        assert len(list_luan.json()["leagues"]) == 1
        summary = list_luan.json()["leagues"][0]
        assert summary["id"] == league_id
        assert summary["inviteCode"] == invite_code
        assert summary["role"] == "owner"
        assert summary["memberCount"] == 1
        assert summary["myRank"] == 1
        assert summary["myPoints"] == 0
        assert summary["leaderPoints"] == 0

        # Breno joins using lowercase + hyphen formatting
        breno_h = _login(client, "breno", BRENO_CODE)
        # Breno cannot use Luan's X-Shape-Account header
        assert client.get("/api/leagues", headers=luan_h).status_code == 409

        formatted_code = f"{invite_code[:4].lower()}-{invite_code[4:].lower()}"
        join_res = client.post("/api/leagues/join", json={"inviteCode": formatted_code}, headers=breno_h)
        assert join_res.status_code == 200
        assert join_res.json()["alreadyMember"] is False
        assert join_res.json()["league"]["id"] == league_id
        assert join_res.json()["league"]["role"] == "member"
        assert join_res.json()["league"]["memberCount"] == 2

        # Idempotent replay for Breno
        replay_join = client.post("/api/leagues/join", json={"inviteCode": invite_code}, headers=breno_h)
        assert replay_join.status_code == 200
        assert replay_join.json()["alreadyMember"] is True

        # Member (Breno) cannot rotate code or delete league -> 403
        assert client.post(f"/api/leagues/{league_id}/rotate-code", headers=breno_h).status_code == 403
        assert client.delete(f"/api/leagues/{league_id}", headers=breno_h).status_code == 403

        # Vitor (non-member) gets 404 on detail, leave, rotate-code, delete
        vitor_h = _login(client, "vitor", VITOR_CODE)
        assert client.get(f"/api/leagues/{league_id}", headers=vitor_h).status_code == 404
        assert client.post(f"/api/leagues/{league_id}/leave", headers=vitor_h).status_code == 404
        assert client.post(f"/api/leagues/{league_id}/rotate-code", headers=vitor_h).status_code == 404
        assert client.delete(f"/api/leagues/{league_id}", headers=vitor_h).status_code == 404
        # Invalid league_id format -> 404
        assert client.get("/api/leagues/not-a-hex-id", headers=vitor_h).status_code == 404

        # Invalid inviteCode format -> 422
        assert (
            client.post("/api/leagues/join", json={"inviteCode": "ABC"}, headers=vitor_h).status_code == 422
        )

        # Owner (Luan) rotates invite code -> old code fails (404), new code works
        luan_h = _login(client, "luan", LUAN_CODE)
        rot = client.post(f"/api/leagues/{league_id}/rotate-code", headers=luan_h)
        assert rot.status_code == 200
        new_code = rot.json()["inviteCode"]
        assert new_code != invite_code
        assert len(new_code) == 8

        vitor_h = _login(client, "vitor", VITOR_CODE)
        assert (
            client.post("/api/leagues/join", json={"inviteCode": invite_code}, headers=vitor_h).status_code
            == 404
        )
        vitor_join = client.post("/api/leagues/join", json={"inviteCode": new_code}, headers=vitor_h)
        assert vitor_join.status_code == 200
        assert vitor_join.json()["league"]["memberCount"] == 3

        # Owner (Luan) leaves -> Breno (oldest remaining member) is promoted to owner
        luan_h = _login(client, "luan", LUAN_CODE)
        leave_luan = client.post(f"/api/leagues/{league_id}/leave", headers=luan_h)
        assert leave_luan.status_code == 200
        assert leave_luan.json() == {"ok": True, "leagueDeleted": False}

        breno_h = _login(client, "breno", BRENO_CODE)
        breno_detail = client.get(f"/api/leagues/{league_id}", headers=breno_h)
        assert breno_detail.status_code == 200
        assert breno_detail.json()["league"]["role"] == "owner"
        assert breno_detail.json()["league"]["memberCount"] == 2

        # Breno (now owner) leaves -> Vitor becomes owner
        assert client.post(f"/api/leagues/{league_id}/leave", headers=breno_h).json() == {
            "ok": True,
            "leagueDeleted": False,
        }

        # Vitor (last member) leaves -> league is deleted atomically
        vitor_h = _login(client, "vitor", VITOR_CODE)
        assert client.post(f"/api/leagues/{league_id}/leave", headers=vitor_h).json() == {
            "ok": True,
            "leagueDeleted": True,
        }
        assert client.get(f"/api/leagues/{league_id}", headers=vitor_h).status_code == 404

        # Owner DELETE removes league and memberships
        luan_h = _login(client, "luan", LUAN_CODE)
        c2 = client.post("/api/leagues", json={"name": "Liga Para Deletar"}, headers=luan_h)
        lid2 = c2.json()["league"]["id"]
        code2 = c2.json()["league"]["inviteCode"]
        breno_h = _login(client, "breno", BRENO_CODE)
        assert (
            client.post("/api/leagues/join", json={"inviteCode": code2}, headers=breno_h).status_code == 200
        )
        luan_h = _login(client, "luan", LUAN_CODE)
        del_res = client.delete(f"/api/leagues/{lid2}", headers=luan_h)
        assert del_res.status_code == 200
        assert del_res.json() == {"ok": True, "deleted": True}
        breno_h = _login(client, "breno", BRENO_CODE)
        assert client.get(f"/api/leagues/{lid2}", headers=breno_h).status_code == 404

        # Rate limit 429 on brute-force of invalid invite codes (10 invalid -> 11th returns 429)
        for idx in range(LEAGUE_JOIN_LIMIT):
            bad_code = f"ZZZZ234{idx % 8 + 2}"
            r = client.post("/api/leagues/join", json={"inviteCode": bad_code}, headers=breno_h)
            assert r.status_code == 404
        rl = client.post("/api/leagues/join", json={"inviteCode": "ZZZZ9999"}, headers=breno_h)
        assert rl.status_code == 429
        assert rl.json()["code"] == "attempt_limit"
        assert "Retry-After" in rl.headers

        # Max 10 leagues per user (409 on 11th create)
        luan_h = _login(client, "luan", LUAN_CODE)
        created_ids: list[str] = []
        for i in range(LEAGUE_MAX_PER_USER):
            r = client.post("/api/leagues", json={"name": f"Liga {i + 1}"}, headers=luan_h)
            assert r.status_code == 201
            created_ids.append(r.json()["league"]["id"])
        assert client.post("/api/leagues", json={"name": "Liga 11"}, headers=luan_h).status_code == 409

        # Max 30 members per league (409 on 31st member)
        vitor_h = _login(client, "vitor", VITOR_CODE)
        full_league = client.post("/api/leagues", json={"name": "Liga Cheia"}, headers=vitor_h).json()[
            "league"
        ]
        full_code = full_league["inviteCode"]
        for i in range(LEAGUE_MAX_MEMBERS - 1):
            u = store.create_user(f"membro{i}", f"Membro {i}", f"secret-membro-{i:04d}-xxxx")
            st, _ = store.join_league(u.id, full_code)
            assert st == "joined"
        extra_u = store.create_user("membro_extra", "Membro Extra", "secret-membro-extra-xxxx")
        st_full, _ = store.join_league(extra_u.id, full_code)
        assert st_full == "league_full"


def test_league_monthly_scoring_engine_privacy_and_month_reset(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _db_path, store = _make_sqlite_env(monkeypatch, tmp_path)
    luan = store.get_user_by_slug("luan")
    breno = store.get_user_by_slug("breno")
    vitor = store.get_user_by_slug("vitor")
    assert luan is not None and breno is not None and vitor is not None

    # Set goals for Luan (protein 160g -> 85% = 136g; water 3.0L)
    store.upsert_profile(
        luan.id,
        None,
        None,
        {"date": "2026-03-01", "goals": {"kcal": 2400, "protein": 160, "waterL": 3.0}},
        today=date(2026, 3, 1),
        now=100,
    )
    # Body check-in with sensitive weight/measures to verify privacy exclusion
    store.upsert_body_checkin(luan.id, "2026-04-02", weight_kg=81.5, waist_cm=82.0, arm_cm=38.5, now=150)

    # Prior-month history for Luan (veteran on Supino Reto: 100kg x 5 -> e1rm = 116.67)
    store.upsert_workout(
        luan.id,
        "a" * 32,
        "da",
        {
            "date": "2026-03-20",
            "session": "A",
            "complete": True,
            "exercises": [{"name": "Supino Reto", "work": [{"kg": 100, "reps": 5}]}],
        },
        now=200,
    )

    # ---- April 2026 activity for Luan ----
    # 7 consecutive active days: 2026-04-01 .. 2026-04-07 -> streak +20
    # Day 1 (04-01): TWO workouts on the same day (anti-farm -> only 1x +30)
    #   Supino Reto 105kg x 5 (e1rm 122.5 > 116.67 prior -> veteran PR +25)
    store.upsert_workout(
        luan.id,
        "b" * 32,
        "db",
        {
            "date": "2026-04-01",
            "session": "A",
            "complete": True,
            "exercises": [{"name": "Supino Reto", "work": [{"kg": 105, "reps": 5}]}],
        },
        now=300,
    )
    store.upsert_workout(
        luan.id,
        "c" * 32,
        "dc",
        {
            "date": "2026-04-01",
            "session": "B",
            "complete": True,
            # Another Supino Reto PR in same month: must NOT count a second time!
            "exercises": [{"name": "Supino Reto", "work": [{"kg": 110, "reps": 5}]}],
        },
        now=310,
    )
    # Undone workout on 04-10 with huge PR: must NOT count for workouts, streak, or PRs
    store.upsert_workout(
        luan.id,
        "d" * 32,
        "dd",
        {
            "date": "2026-04-10",
            "session": "C",
            "complete": True,
            "exercises": [{"name": "Agachamento", "work": [{"kg": 250, "reps": 5}]}],
        },
        now=320,
    )
    assert store.undo_workout(luan.id, "d" * 32) == "undone"

    # Day 2 (04-02): meal with 140g protein (>= 85% of 160g -> +15 +5 = +20)
    #   + water set 2.0 + delta 1.0 = 3.0L (>= 3.0L -> +10 +5 = +15)
    store.add_meal(
        luan.id,
        "e" * 32,
        "de",
        {"date": "2026-04-02", "meal": "Almoço", "items": []},
        precomputed_macros=(1800.0, 140.0, 200.0, 40.0),
        now=400,
    )
    store.upsert_water(luan.id, "f" * 32, "df", {"date": "2026-04-02", "waterL": 2.0}, now=410)
    store.upsert_water(luan.id, "0" * 32, "d0", {"date": "2026-04-02", "waterDeltaL": 1.0}, now=420)

    # Day 3 (04-03): meal with 100g protein (< 85% of 160g -> +15 only)
    #   + water set 1.5L (< 3.0L -> +10 only)
    store.add_meal(
        luan.id,
        "1" * 32,
        "d1",
        {"date": "2026-04-03", "meal": "Almoço", "items": []},
        precomputed_macros=(1200.0, 100.0, 120.0, 30.0),
        now=430,
    )
    store.upsert_water(luan.id, "2" * 32, "d2", {"date": "2026-04-03", "waterL": 1.5}, now=440)

    # Days 4, 5, 6, 7 (04-04 .. 04-07): water 1.0L each (+10 each = +40) -> completes 7-day streak (+20)
    for idx, day_num in enumerate((4, 5, 6, 7), start=3):
        store.upsert_water(
            luan.id,
            f"{idx}" * 32,
            f"dw{day_num}",
            {"date": f"2026-04-0{day_num}", "waterL": 1.0},
            now=450 + idx,
        )

    # Day 15 (04-15): water set to 0.0L -> must NOT score or count as active day!
    store.upsert_water(luan.id, "7" * 32, "dzero", {"date": "2026-04-15", "waterL": 0.0}, now=500)

    # Expected Luan April 2026:
    # workouts: 1 day * 30 = 30
    # nutrition: (15+5) + 15 = 35
    # water: (10+5) + 10 + 4*10 = 65
    # streaks: 7 consecutive days -> 20
    # prs: 1 (Supino Reto veteran PR) -> 25
    # total = 175, workoutsCount = 1, activeDays = 7, prCount = 1

    # ---- April 2026 activity for Breno (Beginner PR rule!) ----
    # No prior history on Agachamento:
    # Session 1 (04-01): 80kg x 8 (1st session alone does NOT give PR)
    # Session 2 (04-05): 85kg x 8 (> 1st session -> beginner PR +25!)
    # Session 3 (04-09): 90kg x 8 (still max 1x per exercise in month -> total PRs = 1)
    # Plus Remada only 1 session (04-09): 60kg x 10 -> 0 PR (only 1 session, no prior)
    store.upsert_workout(
        breno.id,
        "8" * 32,
        "db1",
        {
            "date": "2026-04-01",
            "session": "A",
            "complete": True,
            "exercises": [{"name": "Agachamento", "work": [{"kg": 80, "reps": 8}]}],
        },
        now=600,
    )
    store.upsert_workout(
        breno.id,
        "9" * 32,
        "db2",
        {
            "date": "2026-04-05",
            "session": "A",
            "complete": True,
            "exercises": [{"name": "Agachamento", "work": [{"kg": 85, "reps": 8}]}],
        },
        now=610,
    )
    store.upsert_workout(
        breno.id,
        "a1" * 16,
        "db3",
        {
            "date": "2026-04-09",
            "session": "A",
            "complete": True,
            "exercises": [
                {"name": "Agachamento", "work": [{"kg": 90, "reps": 8}]},
                {"name": "Remada", "work": [{"kg": 60, "reps": 10}]},
            ],
        },
        now=620,
    )
    # Expected Breno April 2026:
    # workouts: 3 days * 30 = 90
    # nutrition: 0, water: 0, streaks: 0
    # prs: 1 (Agachamento beginner PR) = 25
    # total = 115, workoutsCount = 3, activeDays = 3, prCount = 1

    # ---- Vitor has 0 activity in April 2026 ----

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        luan_h = _login(client, "luan", LUAN_CODE)
        lid = client.post("/api/leagues", json={"name": "Liga Abril"}, headers=luan_h).json()["league"]["id"]
        code = client.get(f"/api/leagues/{lid}", headers=luan_h).json()["league"]["inviteCode"]

        breno_h = _login(client, "breno", BRENO_CODE)
        assert client.post("/api/leagues/join", json={"inviteCode": code}, headers=breno_h).status_code == 200
        vitor_h = _login(client, "vitor", VITOR_CODE)
        assert client.post("/api/leagues/join", json={"inviteCode": code}, headers=vitor_h).status_code == 200

        # Invalid month query -> 422
        for bad_month in ("2026-13", "2026-00", "2026-4", "abc", "1999-12"):
            assert client.get(f"/api/leagues/{lid}?month={bad_month}", headers=vitor_h).status_code == 422

        # Query April 2026 as Breno
        breno_h = _login(client, "breno", BRENO_CODE)
        res_apr = client.get(f"/api/leagues/{lid}?month=2026-04", headers=breno_h)
        assert res_apr.status_code == 200
        payload = res_apr.json()
        assert payload["season"]["month"] == "2026-04"
        assert payload["season"]["startDate"] == "2026-04-01"
        assert payload["season"]["endDate"] == "2026-04-30"
        assert payload["season"]["rules"]["workoutDay"] == 30

        board = payload["leaderboard"]
        assert [row["slug"] for row in board] == ["luan", "breno", "vitor"]
        assert [row["rank"] for row in board] == [1, 2, 3]

        luan_row, breno_row, vitor_row = board
        assert luan_row["isMe"] is False
        assert breno_row["isMe"] is True
        assert luan_row["totalPoints"] == 175
        assert luan_row["breakdown"] == {
            "workouts": 30,
            "nutrition": 35,
            "water": 65,
            "streaks": 20,
            "prs": 25,
        }
        assert luan_row["workoutsCount"] == 1
        assert luan_row["activeDays"] == 7
        assert luan_row["prCount"] == 1

        assert breno_row["totalPoints"] == 115
        assert breno_row["breakdown"] == {
            "workouts": 90,
            "nutrition": 0,
            "water": 0,
            "streaks": 0,
            "prs": 25,
        }
        assert breno_row["workoutsCount"] == 3
        assert breno_row["activeDays"] == 3
        assert breno_row["prCount"] == 1

        assert vitor_row["totalPoints"] == 0

        # Strict privacy verification: NO sensitive body/nutrition/load keys anywhere in response
        all_keys = _collect_keys(payload)
        forbidden_keys = {
            "weightKg",
            "weight_kg",
            "waistCm",
            "waist_cm",
            "hipCm",
            "chestCm",
            "armCm",
            "thighCm",
            "kcal",
            "protein",
            "protein_g",
            "carbs",
            "carbs_g",
            "fat",
            "fat_g",
            "waterL",
            "water_l",
            "bestKg",
            "best_kg",
            "bestE1rm",
            "best_e1rm",
            "userId",
            "user_id",
        }
        assert all_keys.isdisjoint(forbidden_keys), f"Leaked forbidden keys: {all_keys & forbidden_keys}"
        # Also verify exact allowed keys per leaderboard entry
        expected_entry_keys = {
            "rank",
            "displayName",
            "slug",
            "isMe",
            "role",
            "totalPoints",
            "breakdown",
            "workoutsCount",
            "activeDays",
            "prCount",
        }
        for row in board:
            assert set(row.keys()) == expected_entry_keys
        raw_json = json.dumps(payload)
        assert "81.5" not in raw_json  # Luan's body weight must never appear

        # Automatic monthly reset in May 2026 (?month=2026-05)
        res_may = client.get(f"/api/leagues/{lid}?month=2026-05", headers=breno_h)
        assert res_may.status_code == 200
        may_data = res_may.json()
        assert may_data["season"]["month"] == "2026-05"
        assert may_data["season"]["startDate"] == "2026-05-01"
        assert may_data["season"]["endDate"] == "2026-05-31"
        assert all(row["totalPoints"] == 0 for row in may_data["leaderboard"])
        assert all(row["rank"] == 1 for row in may_data["leaderboard"])


def test_beginner_pr_grouped_by_distinct_day(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _db_path, store = _make_sqlite_env(monkeypatch, tmp_path)
    luan = store.get_user_by_slug("luan")
    breno = store.get_user_by_slug("breno")
    assert luan is not None and breno is not None

    st, created = store.create_league(luan.id, "Liga PR Iniciante", now=100)
    assert st == "created" and created is not None
    lid = created["id"]
    st_j, _ = store.join_league(breno.id, created["inviteCode"], now=110)
    assert st_j == "joined"

    # Luan: 2 sessions of the same exercise on the SAME day (2028-02-29) with e1RM 80 and 90
    # Must result in 0 PRs (30 pts workout only, NOT 55)
    store.upsert_workout(
        luan.id,
        "a" * 32,
        "dl1",
        {
            "date": "2028-02-29",
            "session": "A",
            "complete": True,
            "exercises": [{"name": "Supino Reto", "work": [{"kg": 80, "reps": 1}]}],
        },
        now=200,
    )
    store.upsert_workout(
        luan.id,
        "b" * 32,
        "dl2",
        {
            "date": "2028-02-29",
            "session": "B",
            "complete": True,
            "exercises": [{"name": "Supino Reto", "work": [{"kg": 90, "reps": 1}]}],
        },
        now=210,
    )

    # Breno: 2 sessions on first day (2028-02-10: e1RM 80 & 90 -> baseline 90),
    # then a later day (2028-02-15: e1RM 85 <= 90 -> still 0 PRs)
    store.upsert_workout(
        breno.id,
        "c" * 32,
        "db1",
        {
            "date": "2028-02-10",
            "session": "A",
            "complete": True,
            "exercises": [{"name": "Agachamento", "work": [{"kg": 80, "reps": 1}]}],
        },
        now=220,
    )
    store.upsert_workout(
        breno.id,
        "d" * 32,
        "db2",
        {
            "date": "2028-02-10",
            "session": "B",
            "complete": True,
            "exercises": [{"name": "Agachamento", "work": [{"kg": 90, "reps": 1}]}],
        },
        now=230,
    )
    store.upsert_workout(
        breno.id,
        "e" * 32,
        "db3",
        {
            "date": "2028-02-15",
            "session": "A",
            "complete": True,
            "exercises": [{"name": "Agachamento", "work": [{"kg": 85, "reps": 1}]}],
        },
        now=240,
    )

    detail_before = store.get_league_detail(luan.id, lid, month="2028-02")
    assert detail_before is not None
    by_slug = {row["slug"]: row for row in detail_before["leaderboard"]}
    assert by_slug["luan"]["prCount"] == 0
    assert by_slug["luan"]["breakdown"]["prs"] == 0
    assert by_slug["luan"]["totalPoints"] == 30
    assert by_slug["breno"]["prCount"] == 0
    assert by_slug["breno"]["breakdown"]["prs"] == 0
    assert by_slug["breno"]["totalPoints"] == 60

    # Breno beats his first-day max (90) on a strictly later day (2028-02-20: e1RM 95) -> +25 pts
    store.upsert_workout(
        breno.id,
        "f" * 32,
        "db4",
        {
            "date": "2028-02-20",
            "session": "A",
            "complete": True,
            "exercises": [{"name": "Agachamento", "work": [{"kg": 95, "reps": 1}]}],
        },
        now=250,
    )
    detail_after = store.get_league_detail(luan.id, lid, month="2028-02")
    assert detail_after is not None
    by_slug_after = {row["slug"]: row for row in detail_after["leaderboard"]}
    assert by_slug_after["breno"]["prCount"] == 1
    assert by_slug_after["breno"]["breakdown"]["prs"] == 25
    assert by_slug_after["breno"]["totalPoints"] == 115


def test_join_league_idempotent_before_rate_limit(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _make_sqlite_env(monkeypatch, tmp_path)

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        luan_h = _login(client, "luan", LUAN_CODE)
        own_league = client.post("/api/leagues", json={"name": "Liga Propria"}, headers=luan_h).json()[
            "league"
        ]
        own_code = own_league["inviteCode"]

        vitor_h = _login(client, "vitor", VITOR_CODE)
        other_league = client.post("/api/leagues", json={"name": "Liga Outra"}, headers=vitor_h).json()[
            "league"
        ]
        other_code = other_league["inviteCode"]

        breno_h = _login(client, "breno", BRENO_CODE)
        j1 = client.post("/api/leagues/join", json={"inviteCode": own_code}, headers=breno_h)
        assert j1.status_code == 200
        assert j1.json()["alreadyMember"] is False

        # Accumulate LEAGUE_JOIN_LIMIT (10) invalid attempts in 60s
        for idx in range(LEAGUE_JOIN_LIMIT):
            bad_code = f"WWWW234{idx % 8 + 2}"
            r = client.post("/api/leagues/join", json={"inviteCode": bad_code}, headers=breno_h)
            assert r.status_code == 404

        # Sending own league's valid invite code MUST still return 200 alreadyMember: true
        replay = client.post("/api/leagues/join", json={"inviteCode": own_code}, headers=breno_h)
        assert replay.status_code == 200
        assert replay.json()["alreadyMember"] is True
        assert replay.json()["league"]["id"] == own_league["id"]

        # Sending another league's valid invite code MUST return 429
        other_res = client.post("/api/leagues/join", json={"inviteCode": other_code}, headers=breno_h)
        assert other_res.status_code == 429
        assert other_res.json()["code"] == "attempt_limit"

        # Sending an invalid invite code MUST also return 429
        bad_res = client.post("/api/leagues/join", json={"inviteCode": "WWWW9999"}, headers=breno_h)
        assert bad_res.status_code == 429
        assert bad_res.json()["code"] == "attempt_limit"


def test_deactivated_accounts_owner_promotion_orphan_deletion_and_capacity(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _db_path, store = _make_sqlite_env(monkeypatch, tmp_path)
    luan = store.get_user_by_slug("luan")
    breno = store.get_user_by_slug("breno")
    vitor = store.get_user_by_slug("vitor")
    assert luan is not None and breno is not None and vitor is not None

    # 1. Owner leaves league with older deactivated member (Breno) + newer active member (Vitor)
    st, league1 = store.create_league(luan.id, "Liga Promocao Ativa", now=100)
    assert st == "created" and league1 is not None
    lid1 = league1["id"]
    assert store.join_league(breno.id, league1["inviteCode"], now=200)[0] == "joined"
    assert store.join_league(vitor.id, league1["inviteCode"], now=300)[0] == "joined"

    with store.connect(write=True) as db:
        db.execute("UPDATE users SET is_active = 0 WHERE id = ?", (breno.id,))

    leave_st, leave_body = store.leave_league(luan.id, lid1, now=400)
    assert leave_st == "left"
    assert leave_body == {"ok": True, "leagueDeleted": False}

    vitor_detail = store.get_league_detail(vitor.id, lid1)
    assert vitor_detail is not None
    assert vitor_detail["league"]["role"] == "owner"
    assert vitor_detail["league"]["memberCount"] == 1

    # Vitor can rotate invite code and delete the league as the new owner
    rot_st, new_code = store.rotate_league_code(vitor.id, lid1, now=410)
    assert rot_st == "rotated" and new_code is not None
    assert store.delete_league(vitor.id, lid1) == "deleted"

    # 2. Owner leaves league where ONLY a deactivated member remains -> league deleted atomically
    st2, league2 = store.create_league(luan.id, "Liga Orfa", now=500)
    assert st2 == "created" and league2 is not None
    lid2 = league2["id"]
    assert store.join_league(breno.id, league2["inviteCode"], now=510)[0] == "joined"

    leave_st2, leave_body2 = store.leave_league(luan.id, lid2, now=520)
    assert leave_st2 == "left"
    assert leave_body2 == {"ok": True, "leagueDeleted": True}
    with store.connect() as db:
        assert db.execute("SELECT COUNT(*) FROM leagues WHERE id = ?", (lid2,)).fetchone()[0] == 0
        assert (
            db.execute("SELECT COUNT(*) FROM league_members WHERE league_id = ?", (lid2,)).fetchone()[0] == 0
        )

    # 3. Capacity consistency: deactivated members do NOT occupy slots against LEAGUE_MAX_MEMBERS
    st3, league3 = store.create_league(vitor.id, "Liga Lotacao Ativa", now=600)
    assert st3 == "created" and league3 is not None
    lid3 = league3["id"]
    code3 = league3["inviteCode"]
    joined_users: list[str] = []
    for i in range(LEAGUE_MAX_MEMBERS - 1):
        u = store.create_user(f"cap{i}", f"Cap {i}", f"secret-cap-{i:04d}-xxxx")
        assert store.join_league(u.id, code3, now=601 + i)[0] == "joined"
        joined_users.append(u.id)

    extra1 = store.create_user("cap_extra1", "Cap Extra 1", "secret-cap-extra1-xxxx")
    assert store.join_league(extra1.id, code3, now=700)[0] == "league_full"

    # Deactivate one existing member -> active memberCount drops to 29, allowing extra1 to join
    with store.connect(write=True) as db:
        db.execute("UPDATE users SET is_active = 0 WHERE id = ?", (joined_users[0],))

    detail_29 = store.get_league_detail(vitor.id, lid3)
    assert detail_29 is not None
    assert detail_29["league"]["memberCount"] == LEAGUE_MAX_MEMBERS - 1

    st_join_extra1, body_extra1 = store.join_league(extra1.id, code3, now=710)
    assert st_join_extra1 == "joined" and body_extra1 is not None
    assert body_extra1["memberCount"] == LEAGUE_MAX_MEMBERS

    # Now 30 active members again -> next active user gets league_full
    extra2 = store.create_user("cap_extra2", "Cap Extra 2", "secret-cap-extra2-xxxx")
    assert store.join_league(extra2.id, code3, now=720)[0] == "league_full"


def test_list_and_detail_leagues_use_consistent_read_transaction(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _db_path, store = _make_sqlite_env(monkeypatch, tmp_path)
    luan = store.get_user_by_slug("luan")
    assert luan is not None

    st, league = store.create_league(luan.id, "Liga Snapshot", now=100)
    assert st == "created" and league is not None
    lid = league["id"]
    store.upsert_workout(
        luan.id,
        "a" * 32,
        "ds1",
        {
            "date": "2026-04-01",
            "session": "A",
            "complete": True,
            "exercises": [{"name": "Supino Reto", "work": [{"kg": 100, "reps": 5}]}],
        },
        now=150,
    )

    orig_connect = SqliteShapeStore.connect

    def _run_with_read_spy(fn: Any) -> tuple[list[tuple[str, bool]], bool]:
        observed: list[tuple[str, bool]] = []
        end_in_tx: list[bool] = []

        class _ReadTxSpy:
            def __init__(self, inner: sqlite3.Connection) -> None:
                self._inner = inner

            def execute(self, sql: str, *args: Any, **kwargs: Any) -> sqlite3.Cursor:
                observed.append((" ".join(sql.split()), bool(self._inner.in_transaction)))
                return self._inner.execute(sql, *args, **kwargs)

            def __getattr__(self, name: str) -> object:
                return getattr(self._inner, name)

        @contextmanager
        def _wrapped_connect(self: SqliteShapeStore, *, write: bool = False):  # type: ignore[no-untyped-def]
            with orig_connect(self, write=write) as inner:
                if not write:
                    yield _ReadTxSpy(inner)
                    end_in_tx.append(bool(inner.in_transaction))
                else:
                    yield inner

        monkeypatch.setattr(SqliteShapeStore, "connect", _wrapped_connect)
        try:
            fn()
        finally:
            monkeypatch.setattr(SqliteShapeStore, "connect", orig_connect)
        return observed, any(end_in_tx)

    list_ops, list_left_open = _run_with_read_spy(lambda: store.list_leagues(luan.id, month="2026-04"))
    assert not list_left_open
    assert list_ops[0] == ("BEGIN", False)
    list_selects = [(sql, in_tx) for sql, in_tx in list_ops if sql.startswith("SELECT ")]
    assert len(list_selects) >= 5
    assert all(in_tx for _sql, in_tx in list_selects)
    assert list_ops[-1][0] in {"ROLLBACK", "COMMIT"}

    detail_ops, detail_left_open = _run_with_read_spy(
        lambda: store.get_league_detail(luan.id, lid, month="2026-04")
    )
    assert not detail_left_open
    assert detail_ops[0] == ("BEGIN", False)
    detail_selects = [(sql, in_tx) for sql, in_tx in detail_ops if sql.startswith("SELECT ")]
    assert len(detail_selects) >= 5
    assert all(in_tx for _sql, in_tx in detail_selects)
    assert detail_ops[-1][0] in {"ROLLBACK", "COMMIT"}


def test_reactivate_user_rejected_when_league_is_full(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "reactivate_cap.sqlite3", PEPPER)
    owner = store.create_user("owner0", "Owner", "secret-owner0-123456")
    st, league = store.create_league(owner.id, "Liga Lotada", now=100)
    assert st == "created" and league is not None
    lid = league["id"]
    code = league["inviteCode"]

    # Fill remaining 29 slots -> 30 active members total
    members = []
    for i in range(1, 30):
        u = store.create_user(f"membro{i}", f"Membro {i}", f"secret-membro-{i:02d}-12345")
        members.append(u)
        jst, _jleague = store.join_league(u.id, code, now=100 + i)
        assert jst == "joined"

    # Deactivate membro1 -> frees 1 slot -> membro30 joins -> back to 30 active members
    store.set_user_active("membro1", False, now=200)
    m30 = store.create_user("membro30", "Membro 30", "secret-membro-30-12345")
    jst30, _ = store.join_league(m30.id, code, now=210)
    assert jst30 == "joined"

    # Attempting to reactivate membro1 must fail so active members cannot exceed 30
    with pytest.raises(ValueError, match="already has 30 active members"):
        store.set_user_active("membro1", True, now=220)

    detail = store.get_league_detail(owner.id, lid, month="2026-04")
    assert detail is not None
    assert detail["league"]["memberCount"] == 30
    assert len(detail["leaderboard"]) == 30

    # Once another active member leaves, reactivating membro1 succeeds cleanly
    lst, _ = store.leave_league(m30.id, lid, now=230)
    assert lst == "left"
    reactivated = store.set_user_active("membro1", True, now=240)
    assert reactivated.is_active is True
    detail_after = store.get_league_detail(owner.id, lid, month="2026-04")
    assert detail_after is not None
    assert detail_after["league"]["memberCount"] == 30
