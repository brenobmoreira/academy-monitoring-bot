"""Phase 5 PR 2 tests: Product API (Plan, Progress, Check-ins, Custom Foods) & v1->v2 migration."""

from __future__ import annotations

import json
import sqlite3
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.storage.sqlite_store import SCHEMA_VERSION, FoodValidationError, SqliteShapeStore


def _today_sp() -> date:
    return datetime.now(ZoneInfo("America/Sao_Paulo")).date()


ORIGIN = "https://shape.example.test"
PEPPER = "phase5-product-api-test-pepper-0123456789"
LUAN_CODE = "luan-secret-code-1234567890"
BRENO_CODE = "breno-secret-code-0987654321"


def _make_sqlite_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> tuple[Path, SqliteShapeStore]:
    db_path = tmp_path / "shape_phase5.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    store.create_user("luan", "Luan", LUAN_CODE, timezone="America/Sao_Paulo")
    store.create_user("breno", "Breno", BRENO_CODE, timezone="America/Sao_Paulo")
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


def test_capabilities_sqlite_and_sheet_modes(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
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
        health = client.get("/api/healthz")
        assert health.status_code == 200
        assert health.json() == {"ok": True}

        caps = client.get("/api/capabilities")
        assert caps.status_code == 200
        assert caps.headers["Cache-Control"] == "no-store"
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

    # Sheet mode: authMode=single, all features=False, all new routes return 501
    for key, value in {
        "SHAPE_BACKEND": "sheet",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_PILOT_ACCESS_CODE": "a-long-fixture-code-never-used-in-production",
        "SHAPE_PILOT_DB": str(tmp_path / "pilot_sheet.sqlite3"),
        "SHEET_API_URL": "https://sheet.example.test/exec",
        "SHEET_API_KEY": "sheet-fixture-secret",
    }.items():
        monkeypatch.setenv(key, value)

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
            ("GET", "/api/plan"),
            ("PUT", "/api/plan"),
            ("POST", "/api/exercises"),
            ("GET", "/api/progress"),
            ("POST", "/api/checkins"),
            ("GET", "/api/foods/custom"),
            ("POST", "/api/foods/custom"),
            ("DELETE", "/api/foods/custom/1"),
            ("POST", "/api/foods/favorites"),
            ("DELETE", "/api/foods/favorites/1"),
        ]:
            resp = client.request(method, path)
            assert resp.status_code == 501, f"{method} {path} should return 501 in sheet mode"
            assert resp.json() == expected_501


def test_plan_and_exercises_crud_idempotency_catalog_and_history_preservation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _make_sqlite_env(monkeypatch, tmp_path)
    today_str = _today_sp().isoformat()

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _login(client, "luan", LUAN_CODE)

        # Empty plan state
        empty = client.get("/api/plan", headers=headers)
        assert empty.status_code == 200
        empty_data = empty.json()
        assert empty_data["plan"] == {"id": None, "name": "Minha Ficha", "sessions": []}
        assert "Peito" in empty_data["muscleGroups"]
        assert "Quadríceps" in empty_data["muscleGroups"]

        # POST /api/exercises: create (201), idempotent replay (200), conflict (409), invalid (422)
        ex_create = client.post(
            "/api/exercises",
            json={"name": "Supino Inclinado Halter", "muscleGroup": "peito"},
            headers=headers,
        )
        assert ex_create.status_code == 201
        assert ex_create.json()["created"] is True
        assert ex_create.json()["exercise"]["muscleGroup"] == "Peito"

        ex_same = client.post(
            "/api/exercises",
            json={"name": "supino inclinado halter", "muscleGroup": "Peito"},
            headers=headers,
        )
        assert ex_same.status_code == 200
        assert ex_same.json()["created"] is False

        ex_conflict = client.post(
            "/api/exercises",
            json={"name": "Supino Inclinado Halter", "muscleGroup": "Costas"},
            headers=headers,
        )
        assert ex_conflict.status_code == 409

        ex_bad = client.post(
            "/api/exercises",
            json={"name": "X", "muscleGroup": "Invalido"},
            headers=headers,
        )
        assert ex_bad.status_code == 422

        # PUT /api/plan validation errors
        bad_plan = client.put(
            "/api/plan",
            json={
                "sessions": [
                    {"name": "A", "exercises": []},
                    {"name": "a", "exercises": []},  # duplicate case-insensitive
                ]
            },
            headers=headers,
        )
        assert bad_plan.status_code == 422

        bad_reps = client.put(
            "/api/plan",
            json={
                "sessions": [
                    {
                        "name": "A",
                        "exercises": [
                            {
                                "name": "Supino",
                                "muscleGroup": "Peito",
                                "setsTarget": 3,
                                "repsMin": 12,
                                "repsMax": 8,
                            }
                        ],
                    }
                ]
            },
            headers=headers,
        )
        assert bad_reps.status_code == 422

        # PUT /api/plan with idempotency id
        plan_id_hex = "a" * 32
        plan_payload = {
            "id": plan_id_hex,
            "name": "Upper / Lower",
            "sessions": [
                {
                    "name": "Upper",
                    "exercises": [
                        {
                            "name": "Supino Reto",
                            "muscleGroup": "Peito",
                            "setsTarget": 3,
                            "repsMin": 6,
                            "repsMax": 10,
                            "rirTarget": 1,
                            "restSeconds": 120,
                        },
                        {
                            "name": "Crucifixo Máquina",
                            "muscleGroup": "Peito",
                            "setsTarget": 2,
                            "repsMin": 10,
                            "repsMax": 15,
                            "active": False,
                        },
                    ],
                },
                {
                    "name": "Lower",
                    "exercises": [
                        {
                            "name": "Agachamento Livre",
                            "muscleGroup": "quadriceps",
                            "setsTarget": 4,
                            "repsMin": 5,
                            "repsMax": 8,
                            "restSeconds": 180,
                        }
                    ],
                },
            ],
        }
        put_res = client.put("/api/plan", json=plan_payload, headers=headers)
        assert put_res.status_code == 200
        put_body = put_res.json()
        assert put_body["status"] == "saved"
        assert put_body["plan"]["name"] == "Upper / Lower"
        assert len(put_body["plan"]["sessions"]) == 2
        assert put_body["plan"]["sessions"][0]["exercises"][0]["prescription"] == "3×6–10 RIR 1 · 120s"
        assert put_body["plan"]["sessions"][0]["exercises"][1]["active"] is False
        assert put_body["plan"]["sessions"][1]["exercises"][0]["muscleGroup"] == "Quadríceps"

        # Idempotent replay returns same saved body
        replay = client.put("/api/plan", json=plan_payload, headers=headers)
        assert replay.status_code == 200
        assert replay.json() == put_body

        # Conflict on same id with different payload -> 409
        conflict = client.put(
            "/api/plan",
            json={**plan_payload, "name": "Outro Nome"},
            headers=headers,
        )
        assert conflict.status_code == 409

        # Catalog immediately reflects active exercises & prescription compatible with restPresetsFor
        cat = client.get("/api/catalog", headers=headers).json()["catalog"]
        assert cat["sessions"] == ["Upper", "Lower"]
        plan_names = [row["e"] for row in cat["plan"]]
        assert "Supino Reto" in plan_names
        assert "Agachamento Livre" in plan_names
        assert "Crucifixo Máquina" not in plan_names  # inactive excluded from active workout catalog
        supino_row = next(row for row in cat["plan"] if row["e"] == "Supino Reto")
        assert "120s" in (supino_row.get("p") or "")

        # Log a workout with Supino Reto, then rename/remove Supino Reto from the plan
        wk_sub = "b" * 32
        wk_res = client.post(
            "/api/workouts",
            json={
                "v": 1,
                "t": "workout",
                "id": wk_sub,
                "args": {
                    "date": today_str,
                    "session": "Upper",
                    "complete": True,
                    "exercises": [{"name": "Supino Reto", "work": [{"kg": 80, "reps": 8, "rir": 1}]}],
                },
            },
            headers=headers,
        )
        assert wk_res.status_code == 200

        # Replace plan removing Supino Reto completely
        put_res2 = client.put(
            "/api/plan",
            json={
                "name": "Nova Ficha",
                "sessions": [
                    {
                        "name": "Push",
                        "exercises": [
                            {
                                "name": "Supino Máquina",
                                "muscleGroup": "Peito",
                                "setsTarget": 3,
                                "repsMin": 8,
                                "repsMax": 12,
                            }
                        ],
                    }
                ],
            },
            headers=headers,
        )
        assert put_res2.status_code == 200

        # Historical workout for Supino Reto MUST remain 100% intact!
        hist = client.get("/api/exercises/history", params={"name": "Supino Reto"}, headers=headers)
        assert hist.status_code == 200
        assert len(hist.json()["sessions"]) == 1
        assert hist.json()["sessions"][0]["work"][0]["kg"] == 80

        # Payload > MAX_PLAN_PAYLOAD_BYTES (32768) returns 413
        huge_body = json.dumps({"name": "A" * 33000, "sessions": []})
        huge_res = client.put(
            "/api/plan",
            content=huge_body,
            headers={**headers, "Content-Type": "application/json"},
        )
        assert huge_res.status_code == 413


def test_shaping_week_is_scoped_and_only_returns_synced_activity(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _, store = _make_sqlite_env(monkeypatch, tmp_path)
    today = _today_sp()
    path = "/api/shaping/week"
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert client.get(path).status_code == 401
        headers = _login(client, "luan", LUAN_CODE)
        uid = headers["X-Shape-Account"]
        empty = client.get(path, headers=headers)
        assert empty.headers["cache-control"] == "no-store"
        assert empty.json()["days"] == [0] * 14
        assert client.get(path, headers={**headers, "X-Shape-Account": "other"}).status_code == 409
        with store.connect(write=True) as db:
            db.execute("UPDATE profiles SET strength_per_week=4 WHERE user_id=?", (uid,))
            for i, (offset, done, undone, source) in enumerate(
                [
                    (0, 1, None, "app"),
                    (0, 1, None, "app"),
                    (1, 0, None, "app"),
                    (2, 1, 100, "app"),
                    (3, 1, None, "hevy"),
                    (13, 1, None, "app"),
                    (14, 1, None, "app"),
                    (-1, 1, None, "app"),
                ]
            ):
                db.execute(
                    "INSERT INTO workout_logs(user_id,submission_id,workout_date,session_name,complete,"
                    "undone_at,created_at,source) VALUES(?,?,?,'private',?,?,100,?)",
                    (uid, str(i), (today - timedelta(days=offset)).isoformat(), done, undone, source),
                )
            for i, days in enumerate((0, 0, 1, 7)):
                db.execute(
                    "INSERT INTO meal_logs(user_id,submission_id,meal_date,meal_name,items_json,created_at) "
                    "VALUES(?,?,?,'private','[]',100)",
                    (uid, str(i), (today - timedelta(days=days)).isoformat()),
                )
        assert client.get(path, headers=headers).json() == {
            "today": today.isoformat(),
            "strengthTarget": 4,
            "days": [1, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 6, 3],
            "weekWorkouts": 2,
        }
        other = _login(client, "breno", BRENO_CODE)
        assert client.get(path, headers=headers).status_code == 409
        assert client.get(path, headers=other).json()["days"] == [0] * 14


def test_progress_checkins_and_performance(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _db_path, store = _make_sqlite_env(monkeypatch, tmp_path)
    luan = store.get_user_by_slug("luan")
    assert luan is not None
    today_dt = _today_sp()
    d0 = today_dt.isoformat()
    d1 = (today_dt - timedelta(days=1)).isoformat()
    d2 = (today_dt - timedelta(days=2)).isoformat()
    d4 = (today_dt - timedelta(days=4)).isoformat()

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _login(client, "luan", LUAN_CODE)

        # Empty state progress
        empty = client.get("/api/progress", headers=headers)
        assert empty.status_code == 200
        ed = empty.json()
        assert ed["weeks"] == 12
        assert ed["streak"] == {"currentDays": 0, "bestDays": 0, "activeToday": False}
        assert len(ed["heatmap"]) == 12 * 7
        assert all(item["level"] == 0 for item in ed["heatmap"])
        assert ed["weightSeries"] == []
        assert ed["measuresSeries"] == []
        assert ed["prs"] == []
        assert len(ed["weeklyConsistency"]) == 12

        # Invalid weeks -> 422
        for bad in ("0", "53", "-1", "abc"):
            assert client.get(f"/api/progress?weeks={bad}", headers=headers).status_code == 422

        # Check-in partial upsert + idempotency + validation
        assert client.post("/api/checkins", json={}, headers=headers).status_code == 422
        assert client.post("/api/checkins", json={"weightKg": 500}, headers=headers).status_code == 422
        assert client.post("/api/checkins", json={"waistCm": 5}, headers=headers).status_code == 422

        chk_id = "c" * 32
        chk1 = client.post(
            "/api/checkins",
            json={"id": chk_id, "date": d1, "weightKg": 78.4, "waistCm": 81.5},
            headers=headers,
        )
        assert chk1.status_code == 200
        assert chk1.json()["checkin"]["weightKg"] == 78.4
        assert chk1.json()["checkin"]["waistCm"] == 81.5

        # Replay & conflict on checkin id
        assert (
            client.post(
                "/api/checkins",
                json={"id": chk_id, "date": d1, "weightKg": 78.4, "waistCm": 81.5},
                headers=headers,
            ).status_code
            == 200
        )
        assert (
            client.post(
                "/api/checkins",
                json={"id": chk_id, "date": d1, "weightKg": 79.0},
                headers=headers,
            ).status_code
            == 409
        )

        # Partial upsert on same date preserves weightKg and waistCm while adding armCm
        chk2 = client.post(
            "/api/checkins",
            json={"date": d1, "armCm": 37.2},
            headers=headers,
        )
        assert chk2.status_code == 200
        assert chk2.json()["checkin"]["weightKg"] == 78.4
        assert chk2.json()["checkin"]["waistCm"] == 81.5
        assert chk2.json()["checkin"]["armCm"] == 37.2

        # Reflected in GET /api/profile
        prof = client.get("/api/profile", headers=headers).json()
        assert prof["profile"]["weightKg"] == 78.4
        assert prof["profile"]["measures"]["armCm"] == 37.2

        # Populate workouts (1 active + 1 undone), meals, and water (set + delta)
        # d0: workout + water -> level 3
        store.upsert_workout(
            luan.id,
            "1" * 32,
            "d1",
            {
                "date": d0,
                "session": "A",
                "complete": True,
                "exercises": [{"name": "Supino Reto", "work": [{"kg": 100, "reps": 5}]}],
            },
        )
        # Undone workout with huge weight must NOT count in PRs or streak
        store.upsert_workout(
            luan.id,
            "2" * 32,
            "d2",
            {
                "date": d4,
                "session": "A",
                "complete": True,
                "exercises": [{"name": "Supino Reto", "work": [{"kg": 300, "reps": 10}]}],
            },
        )
        assert store.undo_workout(luan.id, "2" * 32) == "undone"

        # Water on d0: set 1.5, then delta +0.5 -> 2.0L
        store.upsert_water(luan.id, "3" * 32, "w1", {"date": d0, "waterL": 1.5}, now=100)
        store.upsert_water(luan.id, "4" * 32, "w2", {"date": d0, "waterDeltaL": 0.5}, now=200)

        # d1: meal only -> level 2
        store.add_meal(
            luan.id,
            "5" * 32,
            "m1",
            {"date": d1, "meal": "Almoço", "items": []},
            precomputed_macros=(600.0, 50.0, 60.0, 15.0),
        )

        # d2: water only -> level 1
        store.upsert_water(luan.id, "6" * 32, "w3", {"date": d2, "waterL": 3.0}, now=300)

        prog = client.get("/api/progress?weeks=4", headers=headers)
        assert prog.status_code == 200
        pd = prog.json()
        assert pd["streak"] == {"currentDays": 3, "bestDays": 3, "activeToday": True}
        hm = {item["date"]: item["level"] for item in pd["heatmap"]}
        assert hm[d0] == 3
        assert hm[d1] == 2
        assert hm[d2] == 1
        assert hm[d4] == 0  # undone workout ignored

        assert pd["weightSeries"] == [{"date": d1, "weightKg": 78.4}]
        assert len(pd["measuresSeries"]) == 1
        assert pd["measuresSeries"][0]["armCm"] == 37.2

        # PRs ignore undone 300kg workout
        assert len(pd["prs"]) == 1
        assert pd["prs"][0]["exercise"] == "Supino Reto"
        assert pd["prs"][0]["bestKg"] == 100
        assert pd["prs"][0]["bestReps"] == 5

        # Weekly consistency waterAvgL checks set+delta calculation
        cur_week = pd["weeklyConsistency"][-1]
        assert cur_week["workouts"] >= 1
        assert cur_week["waterAvgL"] > 0

    # Performance benchmark: 1 year of synthetic data (< 200 ms)
    breno = store.get_user_by_slug("breno")
    assert breno is not None
    with store.connect(write=True) as db:
        for i in range(365):
            day_s = (today_dt - timedelta(days=i)).isoformat()
            if i % 2 == 0:
                cur = db.execute(
                    "INSERT INTO workout_logs "
                    "(user_id, submission_id, workout_date, session_name, complete, created_at) "
                    "VALUES (?, ?, ?, 'A', 1, ?)",
                    (breno.id, f"{i:032x}", day_s, 1000 + i),
                )
                db.execute(
                    "INSERT INTO workout_exercises "
                    "(workout_log_id, position, exercise_name, exercise_norm, muscle_group, "
                    "work_json, best_kg, best_e1rm, work_sets_count) "
                    "VALUES (?, 0, 'Agachamento', 'agachamento', 'Quadríceps', ?, 120, 152, 3)",
                    (cur.lastrowid, json.dumps([{"kg": 120, "reps": 8}])),
                )
            db.execute(
                "INSERT INTO meal_logs "
                "(user_id, submission_id, meal_date, meal_name, items_json, "
                "kcal, protein_g, carbs_g, fat_g, created_at) "
                "VALUES (?, ?, ?, 'Almoço', '[]', 2200, 160, 220, 60, ?)",
                (breno.id, f"m{i:031x}", day_s, 1000 + i),
            )
            db.execute(
                "INSERT INTO water_logs (user_id, submission_id, log_date, mode, amount_l, created_at) "
                "VALUES (?, ?, ?, 'set', 2.5, ?)",
                (breno.id, f"w{i:031x}", day_s, 1000 + i),
            )
            if i % 7 == 0:
                db.execute(
                    "INSERT INTO body_checkins (user_id, checkin_date, weight_kg, waist_cm, updated_at) "
                    "VALUES (?, ?, ?, ?, ?)",
                    (breno.id, day_s, 80.0 - i * 0.01, 82.0, 1000 + i),
                )

    t0 = time.perf_counter()
    perf_res = store.get_progress(breno.id, weeks=52, today=today_dt)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    assert elapsed_ms < 200.0, f"get_progress(52 weeks) took {elapsed_ms:.1f} ms (>= 200 ms)"
    assert perf_res["streak"]["currentDays"] == 365
    assert len(perf_res["weeklyConsistency"]) == 52


def test_custom_foods_favorites_and_multiuser_isolation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _make_sqlite_env(monkeypatch, tmp_path)
    today_str = _today_sp().isoformat()

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        luan_headers = _login(client, "luan", LUAN_CODE)

        # Validation errors
        assert (
            client.post(
                "/api/foods/custom",
                json={
                    "name": "Whey",
                    "baseUnit": "ton",
                    "baseQty": 30,
                    "kcal": 120,
                    "protein": 24,
                    "carbs": 2,
                    "fat": 1,
                },
                headers=luan_headers,
            ).status_code
            == 422
        )
        assert (
            client.post(
                "/api/foods/custom",
                json={
                    "name": "Whey",
                    "baseUnit": "g",
                    "baseQty": 30,
                    "kcal": 120,
                    "protein": 24,
                    "carbs": 2,
                    "fat": 1,
                    "altUnit": "scoop",  # missing altUnitQty
                },
                headers=luan_headers,
            ).status_code
            == 422
        )

        # Create custom food (201) and update (200)
        f_create = client.post(
            "/api/foods/custom",
            json={
                "name": "Whey Isolado Luan",
                "baseUnit": "g",
                "baseQty": 30,
                "kcal": 115,
                "protein": 26,
                "carbs": 1.5,
                "fat": 0.5,
                "fiber": 1.0,
                "altUnit": "scoop",
                "altUnitQty": 30,
            },
            headers=luan_headers,
        )
        assert f_create.status_code == 201
        food_id = f_create.json()["food"]["id"]
        assert f_create.json()["food"]["fiber"] == 1
        assert f_create.json()["food"]["altUnit"] == "scoop"

        f_update = client.post(
            "/api/foods/custom",
            json={
                "name": "whey isolado luan",
                "baseUnit": "g",
                "baseQty": 30,
                "kcal": 120,
                "protein": 27,
                "carbs": 1,
                "fat": 0.5,
                "altUnit": "scoop",
                "altUnitQty": 30,
            },
            headers=luan_headers,
        )
        assert f_update.status_code == 200
        assert f_update.json()["food"]["id"] == food_id
        assert f_update.json()["food"]["kcal"] == 120

        # Create favorite (201)
        fav_create = client.post(
            "/api/foods/favorites",
            json={
                "name": "Shake Pós",
                "items": [{"food": "whey isolado luan", "qty": 1, "unit": "scoop"}],
            },
            headers=luan_headers,
        )
        assert fav_create.status_code == 201
        fav_id = fav_create.json()["favorite"]["id"]

        # Reflected immediately in GET /api/catalog?include=nutrition and POST /api/meals
        nut_cat = client.get("/api/catalog?include=nutrition", headers=luan_headers).json()["catalog"]
        assert "whey isolado luan" in nut_cat["foods"]
        assert "Shake Pós" in nut_cat["fav"]

        meal_res = client.post(
            "/api/meals",
            json={
                "v": 1,
                "t": "food",
                "id": "e" * 32,
                "args": {
                    "date": today_str,
                    "meal": "Pós-treino",
                    "items": [{"food": "whey isolado luan", "qty": 1, "unit": "scoop"}],
                },
            },
            headers=luan_headers,
        )
        assert meal_res.status_code == 200

        # Switch to Breno and verify strict isolation!
        breno_headers = _login(client, "breno", BRENO_CODE)
        assert client.get("/api/foods/custom", headers=breno_headers).json() == {
            "foods": [],
            "favorites": [],
        }
        # Breno cannot use Luan's X-Shape-Account header (409)
        for path in ("/api/plan", "/api/progress", "/api/foods/custom"):
            assert client.get(path, headers=luan_headers).status_code == 409
        # Breno cannot delete Luan's food or favorite (404)
        assert client.delete(f"/api/foods/custom/{food_id}", headers=breno_headers).status_code == 404
        assert client.delete(f"/api/foods/favorites/{fav_id}", headers=breno_headers).status_code == 404

        # Switch back to Luan: delete food & favorite, verify meal_logs history preserved
        luan_headers2 = _login(client, "luan", LUAN_CODE)
        assert client.delete(f"/api/foods/custom/{food_id}", headers=luan_headers2).json() == {
            "ok": True,
            "deleted": True,
        }
        assert client.delete(f"/api/foods/custom/{food_id}", headers=luan_headers2).status_code == 404
        assert client.delete(f"/api/foods/favorites/{fav_id}", headers=luan_headers2).json() == {
            "ok": True,
            "deleted": True,
        }
        # Historical meal kcal still present in today's catalog totals!
        nut_after = client.get("/api/catalog?include=nutrition", headers=luan_headers2).json()["catalog"]
        assert nut_after["day"]["k"] == 120


def test_sqlite_v1_to_v2_schema_migration_preserves_data(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy_v1.sqlite3"
    # Create a real v1 database (without plan_exercises.active and user_foods.fiber_g)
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
            prescription TEXT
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
            household_unit TEXT,
            per_household REAL,
            created_at INTEGER NOT NULL,
            UNIQUE(user_id, name_norm)
        );
        PRAGMA user_version = 1;
        INSERT INTO users (id, slug, display_name, secret_hash, timezone, is_active, created_at, updated_at)
        VALUES ('u1', 'luan', 'Luan', 'scrypt$fake', 'America/Sao_Paulo', 1, 100, 100);
        INSERT INTO training_plans (id, user_id, name, is_active, created_at)
        VALUES ('P1', 'u1', 'Plano v1', 1, 100);
        INSERT INTO plan_sessions (plan_id, name, position) VALUES ('P1', 'A', 0);
        INSERT INTO plan_exercises (
            plan_id, session_name, position, exercise_name, muscle_group, work_sets, reps_min, reps_max
        )
        VALUES ('P1', 'A', 0, 'Supino', 'Peito', 3, 8, 12);
        INSERT INTO user_foods (
            user_id, name, name_norm, base_unit, base_qty, kcal, protein_g, carbs_g, fat_g, created_at
        )
        VALUES ('u1', 'Aveia v1', 'aveia v1', 'g', 100, 389, 17, 66, 7, 100);
        """
    )
    conn.commit()
    conn.close()

    # Open with SqliteShapeStore -> upgrades v1 -> latest schema seamlessly without losing data
    store = SqliteShapeStore(db_path, PEPPER)
    with store.connect() as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION

    plan = store.get_plan("u1")
    assert plan["plan"]["name"] == "Plano v1"
    assert plan["plan"]["sessions"][0]["exercises"][0]["name"] == "Supino"
    assert plan["plan"]["sessions"][0]["exercises"][0]["active"] is True

    foods = store.list_custom_foods_and_favorites("u1")
    assert len(foods["foods"]) == 1
    assert foods["foods"][0]["name"] == "Aveia v1"
    assert foods["foods"][0]["fiber"] == 0


def test_sqlite_v1_to_v2_migration_runs_inside_atomic_transaction(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    db_path = tmp_path / "legacy_v1_tx.sqlite3"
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
            prescription TEXT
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
            household_unit TEXT,
            per_household REAL,
            created_at INTEGER NOT NULL,
            UNIQUE(user_id, name_norm)
        );
        PRAGMA user_version = 1;
        """
    )
    conn.commit()
    conn.close()

    from contextlib import contextmanager

    observed: list[tuple[str, bool]] = []
    orig_connect = SqliteShapeStore.connect

    class _TxSpy:
        def __init__(self, inner: sqlite3.Connection) -> None:
            self._inner = inner

        def execute(self, sql: str, *args: Any, **kwargs: Any) -> sqlite3.Cursor:
            observed.append((sql.strip(), bool(self._inner.in_transaction)))
            return self._inner.execute(sql, *args, **kwargs)

        def __getattr__(self, name: str) -> object:
            return getattr(self._inner, name)

    @contextmanager
    def _wrapped_connect(self: SqliteShapeStore, *, write: bool = False):  # type: ignore[no-untyped-def]
        with orig_connect(self, write=write) as inner:
            yield _TxSpy(inner) if write else inner

    monkeypatch.setattr(SqliteShapeStore, "connect", _wrapped_connect)
    store = SqliteShapeStore(db_path, PEPPER)
    assert any(sql.startswith("ALTER TABLE plan_exercises") and in_tx for sql, in_tx in observed)
    assert any(sql.startswith("ALTER TABLE user_foods") and in_tx for sql, in_tx in observed)
    assert any(sql == f"PRAGMA user_version = {SCHEMA_VERSION}" and in_tx for sql, in_tx in observed)
    with store.connect() as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION


def test_plan_roundtrip_preserves_imported_textual_prescription(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _, store = _make_sqlite_env(monkeypatch, tmp_path)
    luan = store.get_user_by_slug("luan")
    assert luan is not None

    # Seed an imported plan with NULL structured fields and textual prescription only
    with store.connect(write=True) as db:
        db.execute(
            "INSERT INTO training_plans (id, user_id, name, is_active, created_at) "
            "VALUES ('PIMP', ?, 'Ficha Importada', 1, 100)",
            (luan.id,),
        )
        db.execute("INSERT INTO plan_sessions (plan_id, name, position) VALUES ('PIMP', 'A', 0)")
        db.execute(
            """
            INSERT INTO plan_exercises (
                plan_id, session_name, position, exercise_name, muscle_group,
                work_sets, reps_min, reps_max, rir_max, rest_s, alternative, prescription, active
            ) VALUES (
                'PIMP', 'A', 0, 'Barra Fixa', 'Costas',
                NULL, NULL, NULL, NULL, NULL, NULL, '3x até a falha', 1
            )
            """
        )

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _login(client, "luan", LUAN_CODE)
        got = client.get("/api/plan", headers=headers)
        assert got.status_code == 200
        plan_data = got.json()["plan"]
        ex = plan_data["sessions"][0]["exercises"][0]
        assert ex["setsTarget"] is None
        assert ex["repsMin"] is None
        assert ex["repsMax"] is None
        assert ex["prescription"] == "3x até a falha"

        # Round-trip: change only the plan name and PUT /api/plan
        put_payload = {
            "name": "Ficha Importada Editada",
            "sessions": [
                {
                    "name": s["name"],
                    "exercises": [
                        {
                            "name": e["name"],
                            "muscleGroup": e["muscleGroup"],
                            "setsTarget": e["setsTarget"],
                            "repsMin": e["repsMin"],
                            "repsMax": e["repsMax"],
                            "rirTarget": e["rirTarget"],
                            "restSeconds": e["restSeconds"],
                            "prescription": e["prescription"],
                            "alternative": e["alternative"],
                            "active": e["active"],
                        }
                        for e in s["exercises"]
                    ],
                }
                for s in plan_data["sessions"]
            ],
        }
        updated = client.put("/api/plan", json=put_payload, headers=headers)
        assert updated.status_code == 200
        saved_ex = updated.json()["plan"]["sessions"][0]["exercises"][0]
        assert updated.json()["plan"]["name"] == "Ficha Importada Editada"
        assert saved_ex["setsTarget"] is None
        assert saved_ex["repsMin"] is None
        assert saved_ex["repsMax"] is None
        assert saved_ex["prescription"] == "3x até a falha"

        # Verify GET /api/catalog also preserves the textual prescription
        cat = client.get("/api/catalog", headers=headers).json()["catalog"]
        assert cat["plan"][0]["p"] == "3x até a falha"

        # Reject when neither structured fields nor textual prescription are present
        bad_empty = {
            "name": "Inválida",
            "sessions": [
                {
                    "name": "A",
                    "exercises": [
                        {
                            "name": "Barra Fixa",
                            "muscleGroup": "Costas",
                            "setsTarget": None,
                            "repsMin": None,
                            "repsMax": None,
                            "prescription": "",
                        }
                    ],
                }
            ],
        }
        assert client.put("/api/plan", json=bad_empty, headers=headers).status_code == 422

        # Keep strict validation when structured fields ARE sent (repsMax < repsMin)
        bad_range = {
            "name": "Inválida",
            "sessions": [
                {
                    "name": "A",
                    "exercises": [
                        {
                            "name": "Barra Fixa",
                            "muscleGroup": "Costas",
                            "setsTarget": 3,
                            "repsMin": 12,
                            "repsMax": 8,
                            "prescription": "3x12-8",
                        }
                    ],
                }
            ],
        }
        assert client.put("/api/plan", json=bad_range, headers=headers).status_code == 422


def test_favorites_reject_unknown_food_and_incompatible_unit(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _make_sqlite_env(monkeypatch, tmp_path)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _login(client, "luan", LUAN_CODE)
        # Create a custom food with baseUnit='g'
        res_food = client.post(
            "/api/foods/custom",
            json={
                "name": "Aveia Luan",
                "baseUnit": "g",
                "baseQty": 100,
                "kcal": 389,
                "protein": 17,
                "carbs": 66,
                "fat": 7,
            },
            headers=headers,
        )
        assert res_food.status_code == 201

        # 1) Unknown food -> 422 and nothing persisted
        bad_unknown = client.post(
            "/api/foods/favorites",
            json={
                "name": "Fav Desconhecido",
                "items": [
                    {"food": "Aveia Luan", "qty": 50, "unit": "g"},
                    {"food": "Alimento Inexistente XYZ", "qty": 100, "unit": "g"},
                ],
            },
            headers=headers,
        )
        assert bad_unknown.status_code == 422
        assert bad_unknown.json()["code"] == "invalid_favorite"

        # 2) Incompatible unit (ml for g-based food) -> 422 and nothing persisted
        bad_unit = client.post(
            "/api/foods/favorites",
            json={
                "name": "Fav Unidade Incompativel",
                "items": [{"food": "Aveia Luan", "qty": 100, "unit": "ml"}],
            },
            headers=headers,
        )
        assert bad_unit.status_code == 422
        assert bad_unit.json()["code"] == "invalid_favorite"

        # Verify zero favorites were persisted
        listing = client.get("/api/foods/custom", headers=headers).json()
        assert listing["favorites"] == []


def test_custom_food_rejects_tiny_base_qty_and_overflow_delete_ids(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _, store = _make_sqlite_env(monkeypatch, tmp_path)
    luan = store.get_user_by_slug("luan")
    assert luan is not None

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _login(client, "luan", LUAN_CODE)

        # baseQty: 1e-310 must be rejected with 422
        tiny_base = client.post(
            "/api/foods/custom",
            json={
                "name": "Alimento Minúsculo",
                "baseUnit": "g",
                "baseQty": 1e-310,
                "kcal": 100,
                "protein": 10,
                "carbs": 10,
                "fat": 2,
            },
            headers=headers,
        )
        assert tiny_base.status_code == 422

        # altUnitQty: 1e-310 must also be rejected with 422
        tiny_alt = client.post(
            "/api/foods/custom",
            json={
                "name": "Alimento Alt Minúsculo",
                "baseUnit": "g",
                "baseQty": 100,
                "kcal": 100,
                "protein": 10,
                "carbs": 10,
                "fat": 2,
                "altUnit": "scoop",
                "altUnitQty": 1e-310,
            },
            headers=headers,
        )
        assert tiny_alt.status_code == 422

        # Overflow int64 IDs on DELETE must return 404 cleanly (never 500/OverflowError)
        overflow_id = "9223372036854775808"
        assert client.delete(f"/api/foods/custom/{overflow_id}", headers=headers).status_code == 404
        assert client.delete(f"/api/foods/favorites/{overflow_id}", headers=headers).status_code == 404

    # Non-finite totals in add_meal raise FoodValidationError
    with pytest.raises(FoodValidationError):
        store.add_meal(
            luan.id,
            "f" * 32,
            "digest-inf",
            {"date": _today_sp().isoformat(), "meal": "Almoço", "items": []},
            precomputed_macros=(float("inf"), 0.0, 0.0, 0.0),
        )
