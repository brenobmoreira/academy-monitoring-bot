"""End-to-end ASGI tests for workout_asgi in SHAPE_BACKEND=sqlite mode (including 2-user isolation)."""

from __future__ import annotations

from datetime import date
from typing import Any

import pytest
from agent import workout_asgi
from agent.storage.sqlite_store import SqliteShapeStore
from starlette.testclient import TestClient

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


def _login(client: TestClient, payload: dict[str, Any], ip: str = "203.0.113.1") -> Any:
    return client.post(
        "/api/session",
        json=payload,
        headers={"Origin": ORIGIN, "X-Forwarded-For": ip},
    )


def test_sqlite_startup_validation(monkeypatch, tmp_path):
    for var in ("SHEET_API_URL", "SHEET_API_KEY", "SHAPE_PILOT_ACCESS_CODE"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("SHAPE_BACKEND", "sqlite")
    monkeypatch.setenv("SHAPE_PILOT_ORIGIN", ORIGIN)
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


def test_sqlite_all_endpoints_and_default_user_compat(sqlite_env, monkeypatch):
    monkeypatch.setenv("SHAPE_DEFAULT_USER", "luan")
    today_s = date.today().isoformat()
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
    today_s = date.today().isoformat()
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

        assert (
            luan_client.get(
                "/api/exercises/history", params={"name": "Agachamento livre"}, headers=luan_h
            ).status_code
            == 404
        )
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

        # Independent rate limit: 8 bad logins on luan (IP .30) lock luan, not breno (IP .40)
        for _ in range(workout_asgi.LOGIN_LIMIT):
            assert (
                _login(luan_client, {"user": "luan", "code": "bad-code"}, ip="203.0.113.30").status_code
                == 401
            )
        locked = _login(luan_client, {"user": "luan", "code": LUAN_CODE}, ip="203.0.113.31")
        assert locked.status_code == 429
        assert "Retry-After" in locked.headers
        assert (
            _login(breno_client, {"user": "breno", "code": BRENO_CODE}, ip="203.0.113.40").status_code == 200
        )
