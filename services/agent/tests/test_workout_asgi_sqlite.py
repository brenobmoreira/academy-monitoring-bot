"""End-to-end ASGI tests for workout_asgi in SHAPE_BACKEND=sqlite mode (including 2-user isolation)."""

from __future__ import annotations

from datetime import date, datetime
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.storage.sqlite_store import SqliteShapeStore


def _today_sp() -> date:
    return datetime.now(ZoneInfo("America/Sao_Paulo")).date()


ORIGIN = "https://shape.example.test"
PEPPER = "e2e-sqlite-session-pepper-very-secret-1234"
LUAN_CODE = "luan-access-code-for-tests-0001"
BRENO_CODE = "breno-access-code-for-tests-0002"


@pytest.fixture
def sqlite_env(monkeypatch, tmp_path):
    db_path = tmp_path / "multiuser.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    luan = store.create_user("luan", "Luan", LUAN_CODE)
    breno = store.create_user("breno", "Breno", BRENO_CODE)

    # Seed distinct training plans & custom exercises for each user
    store.upsert_exercise(luan.id, "Supino inclinado", "Peito")
    store.replace_training_plan(
        luan.id,
        "Plano Luan",
        ["Push", "Pull"],
        [
            {
                "session": "Push",
                "exercise": "Supino inclinado",
                "group": "Peito",
                "work_sets": 2,
                "reps_min": 6,
                "reps_max": 10,
            }
        ],
    )
    store.upsert_exercise(breno.id, "Agachamento livre", "Pernas")
    store.replace_training_plan(
        breno.id,
        "Plano Breno",
        ["Lower", "Upper"],
        [
            {
                "session": "Lower",
                "exercise": "Agachamento livre",
                "group": "Pernas",
                "work_sets": 3,
                "reps_min": 5,
                "reps_max": 8,
            }
        ],
    )

    # Ensure zero dependency on Sheet API env vars
    for var in ("SHEET_API_URL", "SHEET_API_KEY", "SHAPE_PILOT_ACCESS_CODE", "SHAPE_DEFAULT_USER"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("SHAPE_BACKEND", "sqlite")
    monkeypatch.setenv("SHAPE_PILOT_ORIGIN", ORIGIN)
    monkeypatch.setenv("SHAPE_SQLITE_DB", str(db_path))
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    return {"db": db_path, "luan": luan, "breno": breno}


def test_rest_delivery_is_bound_to_login_and_off_by_default(sqlite_env, monkeypatch):
    from unittest.mock import AsyncMock, Mock

    path = "/api/rest/reminder"
    event = {"id": "synthetic_alert_42", "subscription": {"endpoint": "not-sent"}, "seconds": 45}
    headers = {"Origin": ORIGIN, "X-Shape-Account": sqlite_env["luan"].id}
    monkeypatch.setattr(workout_asgi.RestPush, "from_env", lambda: None)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert "restPushPublicKey" not in client.get("/api/capabilities").json()
        assert client.post(path, json=event, headers=headers).status_code == 404
    service = Mock(public_key="public", close=AsyncMock())
    monkeypatch.setattr(workout_asgi.RestPush, "from_env", lambda: service)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert client.get("/api/capabilities").json()["restPushPublicKey"] == "public"
        assert client.post(path, json=event, headers=headers).status_code == 401
        assert _login(client, {"user": "luan", "code": LUAN_CODE}).status_code == 200
        assert client.post(path, json=event).status_code == 403
        other = {**headers, "X-Shape-Account": sqlite_env["breno"].id}
        assert client.post(path, json=event, headers=other).status_code == 409
        for bad in ({"note": "private"}, {"id": 4}, {"subscription": None}):
            assert client.post(path, json={**event, **bad}, headers=headers).status_code == 422
        service.schedule.assert_not_called()
        response = client.post(path, json=event, headers=headers)
        assert response.json() == {"status": "scheduled"}
        assert response.headers["Cache-Control"] == "no-store"
        owner, sub, timer, seconds, valid = service.schedule.call_args.args
        assert len(owner) == 64 and valid()
        assert (sub, timer, seconds) == (event["subscription"], event["id"], 45)
        service.schedule.return_value = False
        assert client.post(path, json=event, headers=headers).json() == {"status": "cancelled"}
        service.schedule.side_effect = ValueError
        assert client.post(path, json=event, headers=headers).status_code == 422
        service.schedule.side_effect = OverflowError
        assert client.post(path, json=event, headers=headers).status_code == 429
        service.schedule.side_effect = workout_asgi.ExpiredSubscription
        assert client.post(path, json=event, headers=headers).status_code == 410
        assert client.request("DELETE", path, json={"id": timer}, headers=other).status_code == 409
        assert client.request("DELETE", path, json={"id": timer}, headers=headers).status_code == 200
        service.cancel.assert_called_once_with(owner, timer)
        assert client.delete("/api/session", headers=headers).status_code == 200
        service.cancel.assert_called_with(owner)
        assert not valid()
    service.close.assert_awaited_once()


def _login(client: TestClient, payload: dict[str, Any], ip: str = "203.0.113.1") -> Any:
    return client.post(
        "/api/session",
        json=payload,
        headers={"Origin": ORIGIN, "X-Forwarded-For": ip},
    )


def test_sqlite_startup_validation(monkeypatch, tmp_path):
    for var in ("SHEET_API_URL", "SHEET_API_KEY", "SHAPE_PILOT_ACCESS_CODE", "SHAPE_SQLITE_DB"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("SHAPE_BACKEND", "sqlite")
    monkeypatch.setenv("SHAPE_PILOT_ORIGIN", ORIGIN)
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    # Setting SHAPE_PILOT_DB without SHAPE_SQLITE_DB MUST fail (no silent fallback)
    monkeypatch.setenv("SHAPE_PILOT_DB", str(tmp_path / "legacy-pilot.sqlite3"))
    with (
        pytest.raises(RuntimeError, match="SHAPE_SQLITE_DB"),
        TestClient(workout_asgi.app, base_url=ORIGIN),
    ):
        pass

    monkeypatch.setenv("SHAPE_SQLITE_DB", str(tmp_path / "x.sqlite3"))
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", "too-short")
    with (
        pytest.raises(RuntimeError, match="SHAPE_SESSION_PEPPER"),
        TestClient(workout_asgi.app, base_url=ORIGIN),
    ):
        pass

    monkeypatch.setenv("SHAPE_BACKEND", "invalid_backend")
    with (
        pytest.raises(RuntimeError, match="Invalid SHAPE_BACKEND"),
        TestClient(workout_asgi.app, base_url=ORIGIN),
    ):
        pass


@pytest.mark.parametrize("remember, lifetime", [(False, 8 * 3600), (True, 7 * 86400)])
def test_optional_remembered_session(sqlite_env, remember, lifetime):
    store = SqliteShapeStore(sqlite_env["db"], PEPPER)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert client.get("/api/capabilities").json()["features"]["rememberLogin"]
        credentials = {"user": "luan", "code": LUAN_CODE}
        assert _login(client, {**credentials, "remember": "true"}).status_code == 401
        response = _login(client, {**credentials, "remember": remember})
        assert response.status_code == 200
        cookie = response.headers["set-cookie"].lower()
        for attribute in (f"max-age={lifetime}", "secure", "httponly", "samesite=strict", "path=/api"):
            assert attribute in cookie
        token = response.cookies[workout_asgi.COOKIE_NAME]
        with store.connect() as db:
            created = db.execute(
                "SELECT created_at FROM sessions WHERE token_hash = ?", (store.session_token_hash(token),)
            ).fetchone()[0]
        assert store.active_session(token, now=created + lifetime - 1)
        assert store.active_session(token, now=created + lifetime) is None
        assert client.delete("/api/session", headers={"Origin": ORIGIN}).is_success
        assert store.active_session(token, now=created + 1) is None


def test_workout_techniques_and_history(sqlite_env):
    uid = sqlite_env["luan"].id
    store = SqliteShapeStore(sqlite_env["db"], PEPPER)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert _login(client, {"slug": "luan", "code": LUAN_CODE}).status_code == 200
        headers = {"Origin": ORIGIN, "X-Shape-Account": uid}
        work = [
            {"kg": 60, "reps": 8, "rir": 0, "type": "failure"},
            {"kg": 50, "reps": 25, "type": "dropset"},
        ]
        a = {"name": "Supino inclinado", "work": work, "supersetWith": "Remada"}
        b = {"name": "Remada", "work": [{"kg": 20, "reps": 5}], "supersetWith": a["name"]}

        def send(*exercises):
            args = {"date": _today_sp().isoformat(), "session": "Push", "exercises": exercises}
            body = {"v": 1, "t": "workout", "id": "b" * 32, "args": args}
            return client.post("/api/workouts", json=body, headers=headers)

        assert send(a).status_code == 422
        assert send({**a, "supersetWith": a["name"]}).status_code == 422
        assert send(a, {**b, "supersetWith": "Outra"}).status_code == 422
        for bad in [work[1], {**work[0], "rir": 1}, {**work[0], "type": "other"}]:
            assert send({**a, "work": [bad]}, b).status_code == 422
        assert send(a, b).json() == {"status": "saved"}
        assert send(a, b).json() == {"status": "saved"}
        history = client.get("/api/exercises/history", params={"name": a["name"]}, headers=headers).json()
        assert len(history["sessions"]) == 1
        last = history["sessions"][0]
        assert last["work"] == [work[0], {**work[1], "rir": None}]
        assert last["supersetWith"] == "Remada"
        exported = store.export_user_data(uid)["workouts"][0]["exercises"]
        assert [ex["superset_with"] for ex in exported] == [b["name"], a["name"]]
        assert [row["type"] for row in exported[0]["work"]] == ["failure", "dropset"]
        assert store.export_user_data(sqlite_env["breno"].id)["workouts"] == []
        text = client.get("/api/catalog").json()["catalog"]["plan"][0]["l"]
        assert "(falha)" in text and "(drop set)" in text
        pr = next(r for r in store.get_progress(uid)["prs"] if r["exercise"] == a["name"])
        assert pr["bestE1rm"] == 76
        with store.connect() as db:
            row = db.execute(
                "SELECT * FROM workout_exercises WHERE exercise_name = ?", (a["name"],)
            ).fetchone()
            assert row["work_sets_count"] == 2
            assert row["best_e1rm"] == 76


def test_previous_db_preserves_ordinary_workout_when_reopened(sqlite_env):
    uid = sqlite_env["luan"].id
    store = SqliteShapeStore(sqlite_env["db"], PEPPER)
    name = "Supino inclinado"
    args = {
        "date": _today_sp().isoformat(),
        "session": "Push",
        "exercises": [{"name": name, "work": [{"kg": 50, "reps": 6}]}],
    }
    store.upsert_workout(uid, "a" * 32, "digest", args)
    before = store.exercise_history(uid, name)
    with store.connect() as db:
        db.execute("ALTER TABLE workout_exercises DROP COLUMN superset_with")
        db.execute("PRAGMA user_version = 12")
        db.commit()
    for _ in range(2):
        reopened = SqliteShapeStore(sqlite_env["db"], PEPPER)
        assert reopened.exercise_history(uid, name) == before


def test_flexible_sets_round_trip_and_limits(sqlite_env):
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert _login(client, {"slug": "luan", "code": LUAN_CODE}).status_code == 200
        headers = {"Origin": ORIGIN, "X-Shape-Account": sqlite_env["luan"].id}
        limits = {"sets": 20, "exercises": 30, "bytes": 65536, "techniques": True}
        assert client.get("/api/catalog").json()["catalog"]["workoutLimits"] == limits
        work = [{"kg": 60 + i, "reps": 8, "rir": 2} for i in range(20)]
        exercises = [{"name": "Supino inclinado", "work": work}]
        args = {"date": _today_sp().isoformat(), "session": "Push", "exercises": exercises}
        body = {"v": 1, "t": "workout", "id": "f" * 32, "args": args}
        path = "/api/workouts"
        for invalid in ([], work + work[:1], work[:3] + [{"kg": 1001, "reps": 8}]):
            exercises[0]["work"] = invalid
            assert client.post(path, json=body, headers=headers).status_code == 422
        exercises[0]["work"] = work
        exercises.extend({"name": f"Extra {i}", "work": work} for i in range(30))
        assert client.post(path, json=body, headers=headers).status_code == 422
        exercises.pop()
        assert client.post(path, json={**body, "padding": "x" * 65536}, headers=headers).status_code == 413
        saved = client.post(path, json=body, headers=headers)
        assert len(saved.request.content) > 4096
        assert saved.json() == {"status": "saved"}
        assert client.post(path, json=body, headers=headers).json() == {"status": "saved"}
        history = client.get("/api/exercises/history", params={"name": "Supino inclinado"}, headers=headers)
        assert [row["work"] for row in history.json()["sessions"]] == [work]
        plan = client.get("/api/catalog?include=nutrition").json()["catalog"]
        assert plan["workoutLimits"] == limits
        assert plan["plan"][0]["l"].count(" kg") == 20
        work[3]["kg"] = 90
        assert client.post(path, json=body, headers=headers).status_code == 409


def test_sqlite_all_endpoints_and_default_user_compat(sqlite_env, monkeypatch):
    monkeypatch.setenv("SHAPE_DEFAULT_USER", "luan")
    today_s = _today_sp().isoformat()
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert client.app.state.sheet is None
        assert client.app.state.journal is None
        assert client.get("/api/healthz").json() == {"ok": True}

        # Login with SHAPE_DEFAULT_USER fallback (code only)
        res = _login(client, {"code": LUAN_CODE})
        assert res.status_code == 200
        assert "httponly" in res.headers["Set-Cookie"].lower()
        assert "samesite=strict" in res.headers["Set-Cookie"].lower()

        # Also works with {"slug": ...} alias
        assert _login(client, {"slug": "luan", "code": LUAN_CODE}).status_code == 200

        cat = client.get("/api/catalog").json()
        account = cat["account"]
        assert account == sqlite_env["luan"].id
        assert cat["catalog"]["sessions"] == ["Push", "Pull"]
        headers = {"Origin": ORIGIN, "X-Shape-Account": account}

        # Profile GET / PUT / onboarding-dismiss
        prof0 = client.get("/api/profile", headers=headers).json()
        assert prof0["supportsProfileWrite"] is True
        assert prof0["sheetApiVersion"] == "sqlite-v1"
        assert prof0["onboarding"]["needsOnboarding"] is True

        dismiss = client.post("/api/profile/onboarding-dismiss", headers=headers)
        assert dismiss.status_code == 200
        assert dismiss.json()["onboarding"]["dismissed"] is True

        put_body = {
            "id": "prof-write-001",
            "completeOnboarding": True,
            "profile": {
                "name": "Luan Lourenço",
                "heightCm": 178,
                "weightKg": 81.2,
                "measures": {"waistCm": 82},
            },
            "objective": {"analysisType": "recomposicao", "name": "Recomp 2026"},
            "routine": {"strengthPerWeek": 4, "cardioPerWeek": 2},
            "goals": {"kcal": 2400, "protein": 160, "carbs": 280, "fat": 70, "waterL": 3.2},
        }
        put_res = client.put("/api/profile", json=put_body, headers=headers)
        assert put_res.status_code == 200
        assert put_res.json()["status"] == "saved"
        assert put_res.json()["sheetApiVersion"] == "sqlite-v1"
        assert put_res.json()["onboarding"]["completed"] is True
        # Idempotent replay & conflict
        assert client.put("/api/profile", json=put_body, headers=headers).status_code == 200
        conflict_put = {**put_body, "routine": {"strengthPerWeek": 5}}
        assert client.put("/api/profile", json=conflict_put, headers=headers).status_code == 409

        # Workout POST, status GET, exercise history GET, undo POST
        sub = "a" * 32
        wk_payload = {
            "v": 1,
            "t": "workout",
            "id": sub,
            "args": {
                "date": today_s,
                "session": "Push",
                "complete": True,
                "exercises": [{"name": "Supino inclinado", "work": [{"kg": 70, "reps": 8, "rir": 1}]}],
            },
        }
        assert client.get(f"/api/workouts/{sub}", headers=headers).json() == {"status": "missing"}
        assert client.post("/api/workouts", json=wk_payload, headers=headers).json() == {"status": "saved"}
        assert client.get(f"/api/workouts/{sub}", headers=headers).json() == {"status": "saved"}

        hist = client.get("/api/exercises/history", params={"name": "SUPINO INCLINADO"}, headers=headers)
        assert hist.status_code == 200
        assert hist.json()["name"] == "Supino inclinado"
        assert len(hist.json()["sessions"]) == 1
        assert (
            client.get("/api/exercises/history", params={"name": "Inexistente"}, headers=headers).status_code
            == 404
        )

        undo = client.post(f"/api/workouts/{sub}/undo", json={}, headers=headers)
        assert undo.status_code == 200
        assert undo.json() == {"status": "undone"}
        assert client.get(f"/api/workouts/{sub}", headers=headers).json() == {"status": "undone"}

        # Meals & Water -> reflected in catalog?include=nutrition
        meal = {
            "v": 1,
            "t": "food",
            "id": "b" * 32,
            "args": {
                "date": today_s,
                "meal": "Almoço",
                "items": [{"food": "Arroz, tipo 1, cozido", "qty": 100, "unit": "g"}],
            },
        }
        water_delta = {"v": 1, "t": "water", "id": "c" * 32, "args": {"date": today_s, "waterDeltaL": 0.5}}
        water_set = {"v": 1, "t": "water", "id": "d" * 32, "args": {"date": today_s, "waterL": 2.5}}
        assert client.post("/api/meals", json=meal, headers=headers).json() == {"status": "saved"}
        assert client.post("/api/water", json=water_delta, headers=headers).json() == {"status": "saved"}
        assert client.post("/api/water", json=water_set, headers=headers).json() == {"status": "saved"}

        nut_cat = client.get("/api/catalog", params={"include": "nutrition"}).json()["catalog"]
        assert nut_cat["day"]["k"] == 128
        assert nut_cat["day"]["w"] == 2.5
        assert nut_cat["goal"]["k"] == 2400
        assert "fh" in nut_cat


def test_two_users_full_cross_isolation_luan_and_breno(sqlite_env):
    """Mandatory 2-user cross-isolation test: luan & breno in the same app and SQLite DB."""
    today_s = _today_sp().isoformat()
    with (
        TestClient(workout_asgi.app, base_url=ORIGIN) as luan_client,
        TestClient(workout_asgi.app, base_url=ORIGIN) as breno_client,
    ):
        assert _login(luan_client, {"user": "luan", "code": LUAN_CODE}, ip="203.0.113.10").status_code == 200
        assert (
            _login(breno_client, {"user": "breno", "code": BRENO_CODE}, ip="203.0.113.20").status_code == 200
        )

        luan_cat = luan_client.get("/api/catalog").json()
        breno_cat = breno_client.get("/api/catalog").json()
        luan_id = luan_cat["account"]
        breno_id = breno_cat["account"]
        assert luan_id != breno_id
        assert luan_cat["catalog"]["sessions"] == ["Push", "Pull"]
        assert breno_cat["catalog"]["sessions"] == ["Lower", "Upper"]

        luan_h = {"Origin": ORIGIN, "X-Shape-Account": luan_id}
        breno_h = {"Origin": ORIGIN, "X-Shape-Account": breno_id}

        # Swapped cookie + X-Shape-Account header MUST return 409
        assert luan_client.get("/api/profile", headers=breno_h).status_code == 409
        assert breno_client.get("/api/profile", headers=luan_h).status_code == 409

        # Each user saves profile, workout, meal, water
        assert (
            luan_client.put(
                "/api/profile",
                json={"profile": {"name": "Luan A", "weightKg": 80}, "goals": {"kcal": 2500, "protein": 160}},
                headers=luan_h,
            ).status_code
            == 200
        )
        assert (
            breno_client.put(
                "/api/profile",
                json={
                    "profile": {"name": "Breno B", "weightKg": 72},
                    "goals": {"kcal": 2100, "protein": 140},
                },
                headers=breno_h,
            ).status_code
            == 200
        )

        sub_luan = "1" * 32
        sub_breno = "2" * 32
        assert (
            luan_client.post(
                "/api/workouts",
                json={
                    "v": 1,
                    "t": "workout",
                    "id": sub_luan,
                    "args": {
                        "date": today_s,
                        "session": "Push",
                        "complete": True,
                        "exercises": [
                            {"name": "Supino inclinado", "work": [{"kg": 75, "reps": 8, "rir": 1}]}
                        ],
                    },
                },
                headers=luan_h,
            ).status_code
            == 200
        )
        assert (
            breno_client.post(
                "/api/workouts",
                json={
                    "v": 1,
                    "t": "workout",
                    "id": sub_breno,
                    "args": {
                        "date": today_s,
                        "session": "Lower",
                        "complete": True,
                        "exercises": [
                            {"name": "Agachamento livre", "work": [{"kg": 110, "reps": 5, "rir": 1}]}
                        ],
                    },
                },
                headers=breno_h,
            ).status_code
            == 200
        )

        # Meals & water isolated
        assert (
            luan_client.post(
                "/api/meals",
                json={
                    "v": 1,
                    "t": "food",
                    "id": "3" * 32,
                    "args": {
                        "date": today_s,
                        "meal": "Almoço",
                        "items": [{"food": "Arroz, tipo 1, cozido", "qty": 200, "unit": "g"}],
                    },
                },
                headers=luan_h,
            ).status_code
            == 200
        )
        assert (
            breno_client.post(
                "/api/water",
                json={"v": 1, "t": "water", "id": "4" * 32, "args": {"date": today_s, "waterL": 3.0}},
                headers=breno_h,
            ).status_code
            == 200
        )

        # Verify strict isolation in profile, history, workout status, nutrition catalog
        assert luan_client.get("/api/profile", headers=luan_h).json()["profile"]["weightKg"] == 80
        assert breno_client.get("/api/profile", headers=breno_h).json()["profile"]["weightKg"] == 72

        # "Agachamento Livre" is in the packaged catalog, so it is a known name for everyone, but
        # Breno's sessions of it never show up for Luan.
        other = luan_client.get(
            "/api/exercises/history", params={"name": "Agachamento livre"}, headers=luan_h
        )
        assert other.status_code == 200
        assert other.json()["sessions"] == []
        assert (
            breno_client.get(
                "/api/exercises/history", params={"name": "Supino inclinado"}, headers=breno_h
            ).status_code
            == 404
        )

        assert luan_client.get(f"/api/workouts/{sub_breno}", headers=luan_h).json() == {"status": "missing"}
        assert breno_client.get(f"/api/workouts/{sub_luan}", headers=breno_h).json() == {"status": "missing"}

        # Luan cannot undo Breno's workout; Breno's workout does NOT prevent Luan from undoing his own latest
        assert luan_client.post(f"/api/workouts/{sub_breno}/undo", json={}, headers=luan_h).status_code == 409
        assert luan_client.post(f"/api/workouts/{sub_luan}/undo", json={}, headers=luan_h).status_code == 200
        assert breno_client.get(f"/api/workouts/{sub_breno}", headers=breno_h).json() == {"status": "saved"}

        luan_nut = luan_client.get("/api/catalog", params={"include": "nutrition"}).json()["catalog"]
        breno_nut = breno_client.get("/api/catalog", params={"include": "nutrition"}).json()["catalog"]
        assert luan_nut["day"]["k"] == 256
        assert luan_nut["day"]["w"] == 0
        assert "k" not in breno_nut["day"]
        assert breno_nut["day"]["w"] == 3

        # Logout isolation: Luan logs out, Breno stays authenticated
        assert luan_client.delete("/api/session", headers={"Origin": ORIGIN}).status_code == 200
        assert luan_client.get("/api/catalog").status_code == 401
        assert breno_client.get("/api/catalog").status_code == 200

        # Independent rate limit on the SAME IP (NAT): 8 bad logins on breno lock breno, NOT luan!
        for _ in range(workout_asgi.LOGIN_LIMIT):
            assert (
                _login(breno_client, {"user": "breno", "code": "bad-code"}, ip="203.0.113.30").status_code
                == 401
            )
        locked = _login(breno_client, {"user": "breno", "code": BRENO_CODE}, ip="203.0.113.30")
        assert locked.status_code == 429
        assert "Retry-After" in locked.headers
        assert _login(luan_client, {"user": "luan", "code": LUAN_CODE}, ip="203.0.113.30").status_code == 200


def test_catalog_x_shape_account_header_validation(sqlite_env):
    with (
        TestClient(workout_asgi.app, base_url=ORIGIN) as luan_client,
        TestClient(workout_asgi.app, base_url=ORIGIN) as breno_client,
    ):
        assert _login(luan_client, {"user": "luan", "code": LUAN_CODE}).status_code == 200
        assert _login(breno_client, {"user": "breno", "code": BRENO_CODE}).status_code == 200

        # Without header -> bootstrap 200
        luan_cat = luan_client.get("/api/catalog")
        assert luan_cat.status_code == 200
        luan_id = luan_cat.json()["account"]
        breno_id = breno_client.get("/api/catalog").json()["account"]

        # With matching header -> 200
        ok_resp = luan_client.get("/api/catalog", headers={"X-Shape-Account": luan_id})
        assert ok_resp.status_code == 200
        assert ok_resp.json()["account"] == luan_id

        # With mismatched header -> 409
        bad_resp = luan_client.get("/api/catalog", headers={"X-Shape-Account": breno_id})
        assert bad_resp.status_code == 409
        assert bad_resp.json() == {"status": "rejected", "code": "account"}


def test_proxy_headers_trusted_only_when_flag_enabled_on_loopback(sqlite_env, monkeypatch):
    # Default (SHAPE_TRUST_PROXY_HEADERS unset): X-Forwarded-For is ignored, client.host is used.
    monkeypatch.delenv("SHAPE_TRUST_PROXY_HEADERS", raising=False)
    with TestClient(workout_asgi.app, base_url=ORIGIN, client=("127.0.0.1", 50000)) as client:
        for i in range(workout_asgi.LOGIN_LIMIT):
            # Attacker rotates spoofed X-Forwarded-For on each attempt
            resp = _login(client, {"user": "breno", "code": "wrong"}, ip=f"198.51.100.{i + 1}")
            assert resp.status_code == 401
        # Still rate limited because X-Forwarded-For was ignored and client.host stayed 127.0.0.1
        assert _login(client, {"user": "breno", "code": BRENO_CODE}, ip="198.51.100.99").status_code == 429
        # Luan on the same IP is still allowed
        assert _login(client, {"user": "luan", "code": LUAN_CODE}, ip="198.51.100.99").status_code == 200

    # With SHAPE_TRUST_PROXY_HEADERS=1 on loopback: rightmost XFF hop is trusted
    monkeypatch.setenv("SHAPE_TRUST_PROXY_HEADERS", "1")
    with TestClient(workout_asgi.app, base_url=ORIGIN, client=("127.0.0.1", 50000)) as client:
        for _ in range(workout_asgi.LOGIN_LIMIT):
            resp = client.post(
                "/api/session",
                json={"user": "luan", "code": "wrong"},
                headers={"Origin": ORIGIN, "X-Forwarded-For": "10.0.0.1, 203.0.113.55"},
            )
            assert resp.status_code == 401
        # Same rightmost IP -> 429
        assert (
            client.post(
                "/api/session",
                json={"user": "luan", "code": LUAN_CODE},
                headers={"Origin": ORIGIN, "X-Forwarded-For": "10.0.0.99, 203.0.113.55"},
            ).status_code
            == 429
        )
        # Different rightmost IP -> 200
        assert (
            client.post(
                "/api/session",
                json={"user": "luan", "code": LUAN_CODE},
                headers={"Origin": ORIGIN, "X-Forwarded-For": "203.0.113.56"},
            ).status_code
            == 200
        )
