"""Hevy/Strong import (spec bloco 2, sections 4 and 6): schema v8, preview/commit/undo and the league
rule. Every CSV here is synthetic."""

from __future__ import annotations

import json
import logging
import sqlite3
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.storage.sqlite_store import SCHEMA_VERSION, SqliteShapeStore
from agent.workout_csv_import import parse_workout_csv

ORIGIN = "https://shape.example.test"
PEPPER = "import-test-session-pepper-very-secret-1234"
CODE = "luan-access-code-for-tests-0001"
OTHER_CODE = "breno-access-code-for-tests-0002"
SECRET_NOTE = "nota-pessoal-que-nao-pode-vazar"
SECRET_NAME = "Aparelho Secreto do Ze"

HEVY_HEADER = (
    "title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,"
    "set_index,set_type,weight_kg,reps,distance_km,duration_seconds,rpe"
)
PREVIEW = "/api/import/workouts/preview"
IMPORTS = "/api/import/workouts"


def _row(
    day: str = "2024-03-04",
    exercise: str = "Bench Press (Barbell)",
    kg: float = 60,
    reps: int = 8,
    *,
    set_type: str = "normal",
    title: str = "Push",
    notes: str = "",
) -> str:
    start = f"{day} 08:15:00"
    return f'"{title}","{start}","{start}","","{exercise}",,"{notes}",0,{set_type},{kg},{reps},,,'


def _csv(*rows: str) -> bytes:
    return "\n".join([HEVY_HEADER, *rows]).encode()


@pytest.fixture
def env(monkeypatch, tmp_path):
    path = tmp_path / "shape.sqlite3"
    store = SqliteShapeStore(path, PEPPER)
    luan = store.create_user("luan", "Luan", CODE)
    breno = store.create_user("breno", "Breno", OTHER_CODE)
    for var in ("SHEET_API_URL", "SHEET_API_KEY", "SHAPE_PILOT_ACCESS_CODE", "SHAPE_DEFAULT_USER"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("SHAPE_BACKEND", "sqlite")
    monkeypatch.setenv("SHAPE_PILOT_ORIGIN", ORIGIN)
    monkeypatch.setenv("SHAPE_SQLITE_DB", str(path))
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    return {"store": store, "path": path, "luan": luan.id, "breno": breno.id}


def _sign_in(client: TestClient, user_id: str, slug: str = "luan", code: str = CODE) -> dict[str, str]:
    res = client.post("/api/session", json={"slug": slug, "code": code}, headers={"Origin": ORIGIN})
    assert res.status_code == 200
    return {"Origin": ORIGIN, "X-Shape-Account": user_id}


def _preview(
    client: TestClient, headers: dict[str, str], data: bytes | Iterator[bytes], query: str = ""
) -> Any:
    return client.post(PREVIEW + query, content=data, headers={**headers, "Content-Type": "text/csv"})


def _commit(client: TestClient, headers: dict[str, str], import_id: str, **body: Any) -> Any:
    return client.post(f"{IMPORTS}/{import_id}/commit", json=body, headers=headers)


def _import(client: TestClient, headers: dict[str, str], data: bytes, **body: Any) -> dict[str, Any]:
    preview = _preview(client, headers, data)
    assert preview.status_code == 200, preview.text
    res = _commit(client, headers, preview.json()["importId"], **body)
    assert res.status_code == 200, res.text
    return res.json()


def _rows(store: SqliteShapeStore, sql: str, *args: Any) -> list[tuple]:
    with store.connect() as db:
        return [tuple(r) for r in db.execute(sql, args).fetchall()]


def _app_workout(
    store: SqliteShapeStore, user_id: str, n: int, day: str, name: str, kg: float, reps: int = 8
) -> str:
    submission = f"{n:032x}"
    payload = {
        "date": day,
        "session": "Treino A",
        "complete": True,
        "exercises": [{"name": name, "work": [{"kg": kg, "reps": reps}]}],
    }
    assert store.upsert_workout(user_id, submission, f"d{n}", payload, now=1000 + n).status == "saved"
    return submission


def _score(store: SqliteShapeStore, user_id: str, start: str, end: str) -> dict[str, Any]:
    with store.connect() as db:
        return store._compute_member_season_score(db, user_id, start, end)


# ---- migration ----------------------------------------------------------------------------------


def _downgrade_to_v7(path: Path) -> None:
    with sqlite3.connect(path) as db:
        db.execute("DROP INDEX idx_workout_logs_import")
        db.execute("DROP TABLE import_jobs")
        db.execute("ALTER TABLE workout_exercises DROP COLUMN sets_json")
        db.execute("ALTER TABLE workout_logs DROP COLUMN source")
        db.execute("ALTER TABLE workout_logs DROP COLUMN import_id")
        db.execute("PRAGMA user_version = 7")
    db.close()


@pytest.mark.parametrize("half_applied", [False, True])
def test_v7_to_v8_keeps_history_and_is_idempotent(tmp_path: Path, half_applied: bool) -> None:
    path = tmp_path / "shape.sqlite3"
    store = SqliteShapeStore(path, PEPPER)
    user_id = store.create_user("luan", "Luan", CODE).id
    _app_workout(store, user_id, 1, "2024-03-04", "Supino Reto Barra", 80)
    history = store.exercise_history(user_id, "Supino Reto Barra", 5)
    _downgrade_to_v7(path)
    if half_applied:
        with sqlite3.connect(path) as db:
            db.execute("ALTER TABLE workout_logs ADD COLUMN source TEXT NOT NULL DEFAULT 'app'")
        db.close()

    for _ in range(2):
        store = SqliteShapeStore(path, PEPPER)
        assert _rows(store, "PRAGMA user_version") == [(SCHEMA_VERSION,)] == [(8,)]
        assert _rows(store, "SELECT source, import_id FROM workout_logs") == [("app", None)]
        assert _rows(store, "SELECT sets_json FROM workout_exercises") == [("[]",)]
        assert _rows(store, "SELECT COUNT(*) FROM import_jobs") == [(0,)]
        assert store.exercise_history(user_id, "Supino Reto Barra", 5) == history


# ---- end to end ---------------------------------------------------------------------------------


def test_preview_commit_and_undo(env) -> None:
    store, luan = env["store"], env["luan"]
    data = _csv(
        _row(kg=20, reps=12, set_type="warmup"),
        _row(kg=60, reps=8),
        _row(kg=70, reps=6),
        _row(kg=50, reps=10),
        _row(kg=40, reps=12, set_type="dropset"),
        _row(exercise=SECRET_NAME, kg=30, reps=10, notes=SECRET_NOTE),
        # Only warm-ups: kept in sets_json, never the "last time".
        _row("2024-03-11", kg=20, reps=12, set_type="warmup"),
    )
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _sign_in(client, luan)
        assert client.get("/api/capabilities").json()["features"]["workoutImport"] is True
        res = _preview(client, headers, data)
        assert res.status_code == 200
        assert res.headers["cache-control"] == "no-store"
        preview = res.json()
        assert preview["format"] == "hevy"
        assert (preview["workouts"], preview["sets"]) == (2, 7)
        assert preview["dateRange"] == {"from": "2024-03-04", "to": "2024-03-11"}
        assert preview["skipped"] == {"cardio": 0, "invalid": 0}
        assert (preview["duplicates"], preview["alreadyImported"]) == (0, 0)
        bench, secret = preview["exercises"]
        assert bench["raw"] == "Bench Press (Barbell)" and bench["count"] == 2
        assert bench["match"]["name"] == "Supino Reto Barra" and bench["match"]["id"]
        assert secret["match"] is None
        # A preview writes no history.
        assert _rows(store, "SELECT COUNT(*) FROM workout_logs") == [(0,)]
        assert client.get(IMPORTS, headers=headers).json() == {"imports": []}

        done = _commit(
            client,
            headers,
            preview["importId"],
            mapping={SECRET_NAME: {"create": {"name": "Meu aparelho", "group": "Peito"}}},
            remember=True,
        )
        assert done.status_code == 200, done.text
        assert done.headers["cache-control"] == "no-store"
        assert done.json() == {
            "importId": preview["importId"],
            "imported": 2,
            "skippedDuplicates": 0,
            "createdExercises": 1,
        }
        assert _rows(store, "SELECT status, payload_json FROM import_jobs") == [("committed", None)]
        assert _rows(store, "SELECT DISTINCT source, import_id FROM workout_logs") == [
            ("import_hevy", preview["importId"])
        ]
        stored = _rows(
            store,
            "SELECT work_json, warmup_json, sets_json, work_sets_count, best_kg FROM workout_exercises "
            "WHERE exercise_name = 'Supino Reto Barra' ORDER BY id",
        )
        work, warmup, sets, count, best_kg = stored[0]
        # The two best by e1RM, in the order done; the drop set only counts as volume.
        assert [(s["kg"], s["reps"]) for s in json.loads(work)] == [(60, 8), (70, 6)]
        assert json.loads(warmup) == {"kg": 20, "reps": 12}
        assert [s["type"] for s in json.loads(sets)] == ["warmup", "normal", "normal", "normal", "dropset"]
        assert (count, best_kg) == (4, 70)
        assert stored[1][0] == "[]" and len(json.loads(stored[1][2])) == 1

        history = store.exercise_history(luan, "Supino Reto Barra", 5)
        assert history is not None
        assert history["sessions"] == [
            {"date": "2024-03-04", "work": history["sessions"][0]["work"], "source": "import_hevy"}
        ]
        # The warm-up-only day is newer but is not the "last time".
        store.replace_training_plan(
            luan, "Plano", ["Push"], [{"session": "Push", "exercise": "Supino Reto Barra"}]
        )
        catalog = store.get_catalog(luan, today=date(2024, 3, 20))
        assert catalog["plan"][0]["l"] == "60 kg × 8 · 70 kg × 6"
        prs = store.get_progress(luan, today=date(2024, 3, 20))["prs"]
        assert {p["source"] for p in prs} == {"import_hevy"}

        listed = client.get(IMPORTS, headers=headers).json()["imports"]
        assert [(i["importId"], i["format"], i["workouts"]) for i in listed] == [
            (preview["importId"], "hevy", 2)
        ]
        assert "payload" not in json.dumps(listed) and SECRET_NOTE not in json.dumps(listed)

        # The same job cannot be committed twice.
        assert _commit(client, headers, preview["importId"]).status_code == 404

        undone = client.delete(f"/api/import/{preview['importId']}", headers=headers)
        assert undone.status_code == 200
        assert undone.json() == {"importId": preview["importId"], "removed": 2}
        assert undone.headers["cache-control"] == "no-store"
        assert _rows(store, "SELECT COUNT(*) FROM workout_logs WHERE undone_at IS NULL") == [(0,)]
        assert client.get(IMPORTS, headers=headers).json() == {"imports": []}
        assert store.exercise_history(luan, "Supino Reto Barra", 5) == {
            "name": "Supino Reto Barra",
            "sessions": [],
        }

        # After an undo the same file comes back.
        again = _import(client, headers, data)
        assert again["imported"] == 2 and again["createdExercises"] == 0
        assert _rows(store, "SELECT COUNT(*) FROM workout_logs") == [(2,)]


def test_reimport_does_not_duplicate_and_a_longer_export_adds_only_the_new(env) -> None:
    store, luan = env["store"], env["luan"]
    first = _csv(_row("2024-03-04"), _row("2024-03-06", SECRET_NAME))
    longer = _csv(_row("2024-03-04"), _row("2024-03-06", SECRET_NAME), _row("2024-03-08"))
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _sign_in(client, luan)
        skip = {SECRET_NAME: {"create": {"name": SECRET_NAME, "group": "Costas", "equipment": "maquina"}}}
        assert _import(client, headers, first, mapping=skip)["imported"] == 2

        preview = _preview(client, headers, first).json()
        assert preview["alreadyImported"] == 2 and preview["exercises"] == []
        assert _commit(client, headers, preview["importId"]).json()["imported"] == 0

        preview = _preview(client, headers, longer).json()
        assert preview["alreadyImported"] == 2
        assert [e["raw"] for e in preview["exercises"]] == ["Bench Press (Barbell)"]
        assert _commit(client, headers, preview["importId"]).json()["imported"] == 1
    assert _rows(store, "SELECT COUNT(*), COUNT(DISTINCT submission_id) FROM workout_logs") == [(3, 3)]


def test_unresolved_name_blocks_the_commit(env) -> None:
    store, luan = env["store"], env["luan"]
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _sign_in(client, luan)
        import_id = _preview(client, headers, _csv(_row(), _row(exercise=SECRET_NAME))).json()["importId"]
        res = _commit(client, headers, import_id, mapping={})
        assert res.status_code == 422
        assert res.json()["code"] == "unresolved_exercises"
        assert res.json()["exercises"] == [SECRET_NAME]
        for mapping, code in (
            ({SECRET_NAME: {"exerciseId": 999999}}, "unknown_exercise"),
            ({SECRET_NAME: {"skip": True}, "Nunca visto": {"skip": True}}, "invalid_mapping"),
            ({SECRET_NAME: {"create": {"name": "X"}}}, "invalid_mapping"),
            ({SECRET_NAME: {"skip": True, "exerciseId": 1}}, "invalid_mapping"),
        ):
            res = _commit(client, headers, import_id, mapping=mapping)
            assert (res.status_code, res.json()["code"]) == (422, code), mapping
        assert _rows(store, "SELECT COUNT(*) FROM workout_logs") == [(0,)]
        assert _rows(store, "SELECT COUNT(*) FROM user_exercise_aliases") == [(0,)]
        ok = _commit(client, headers, import_id, mapping={SECRET_NAME: {"skip": True}})
        assert ok.json()["imported"] == 1
    assert _rows(store, "SELECT exercise_name FROM workout_exercises") == [("Supino Reto Barra",)]


def test_two_names_mapped_to_one_exercise_are_merged_before_picking_the_best_sets(env) -> None:
    store, luan = env["store"], env["luan"]
    data = _csv(
        _row(kg=60, reps=8),
        _row(kg=65, reps=8),
        _row(exercise=SECRET_NAME, kg=90, reps=5),
        _row(exercise=SECRET_NAME, kg=20, reps=5),
    )
    bench_id = store.match_exercise(luan, "Supino Reto Barra").exercise_id
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _sign_in(client, luan)
        _import(client, headers, data, mapping={SECRET_NAME: {"exerciseId": bench_id}})
        rows = _rows(store, "SELECT work_json, work_sets_count, best_kg FROM workout_exercises")
        assert len(rows) == 1
        assert [s["kg"] for s in json.loads(rows[0][0])] == [65, 90]
        assert rows[0][1:] == (4, 90)
        # Remembered for the next import (and for voice).
        assert store.match_exercise(luan, SECRET_NAME).name == "Supino Reto Barra"


def test_possible_duplicate_of_an_app_workout_is_skipped_by_default(env) -> None:
    store, luan = env["store"], env["luan"]
    _app_workout(store, luan, 1, "2024-03-04", "Supino Reto Barra", 60)
    data = _csv(_row("2024-03-04"), _row("2024-03-06"))
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _sign_in(client, luan)
        preview = _preview(client, headers, data).json()
        assert preview["duplicates"] == 1
        res = _commit(client, headers, preview["importId"]).json()
        assert (res["imported"], res["skippedDuplicates"]) == (1, 1)
        # Asking for them brings the repeated one in too.
        preview = _preview(client, headers, data).json()
        res = _commit(client, headers, preview["importId"], skipDuplicates=False).json()
        assert (res["imported"], res["skippedDuplicates"]) == (1, 0)


def test_large_import_is_written_in_batches(env, monkeypatch) -> None:
    monkeypatch.setattr("agent.storage.sqlite_store.IMPORT_BATCH_WORKOUTS", 2)
    store, luan = env["store"], env["luan"]
    parsed = parse_workout_csv(_csv(*[_row(f"2024-03-{d:02d}") for d in range(1, 8)]), luan)
    job = store.create_import_job(luan, parsed)
    result = store.commit_import_job(luan, job["importId"], {})
    assert result is not None and result["imported"] == 7


def test_expired_jobs_cannot_be_committed_and_are_pruned(env) -> None:
    store, luan = env["store"], env["luan"]
    parsed = parse_workout_csv(_csv(_row()), luan)
    job = store.create_import_job(luan, parsed, now=1000)
    assert store.commit_import_job(luan, job["importId"], {}, now=1000 + 24 * 60 * 60) is None
    store.create_import_job(luan, parsed, now=1000 + 24 * 60 * 60)
    assert _rows(store, "SELECT COUNT(*) FROM import_jobs") == [(1,)]


# ---- league -------------------------------------------------------------------------------------


def test_imports_never_score_but_are_the_pr_baseline(env) -> None:
    store, luan = env["store"], env["luan"]
    march = ("2024-03-01", "2024-03-31")
    before = _score(store, luan, *march)
    data = _csv(
        _row("2024-02-20", kg=100, reps=5),
        *[_row(f"2024-03-{d:02d}", kg=80 + d, reps=5) for d in range(1, 9)],
    )
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        _import(client, _sign_in(client, luan), data)
    # Eight imported days in a row: no workout day, no streak, no PR.
    assert _score(store, luan, *march) == before
    assert before["totalPoints"] == 0

    # Weaker than the imported history (100 x 5): a workout day, not a PR.
    _app_workout(store, luan, 1, "2024-03-20", "Supino Reto Barra", 95, 5)
    assert _score(store, luan, *march)["totalPoints"] == 30
    # Better than it, including the imports dated inside the season: now it is a PR.
    _app_workout(store, luan, 2, "2024-03-21", "Supino Reto Barra", 102, 5)
    assert _score(store, luan, *march)["totalPoints"] == 30 * 2 + 25


def test_import_does_not_block_undoing_the_latest_app_workout(env) -> None:
    store, luan = env["store"], env["luan"]
    submission = _app_workout(store, luan, 1, "2024-03-04", "Agachamento Livre", 100)
    job = store.create_import_job(luan, parse_workout_csv(_csv(_row("2024-04-01")), luan))
    assert store.commit_import_job(luan, job["importId"], {}) is not None
    assert store.undo_workout(luan, submission) == "undone"


# ---- guards -------------------------------------------------------------------------------------


def test_auth_pat_origin_and_isolation(env) -> None:
    store, luan, breno = env["store"], env["luan"], env["breno"]
    token, _ = store.create_api_token(luan, "Claude", "read_write")
    pat = {"Authorization": f"Bearer {token}", "Origin": ORIGIN, "Content-Type": "text/csv"}
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        for method, url in (
            ("POST", PREVIEW),
            ("POST", f"{IMPORTS}/{'0' * 32}/commit"),
            ("GET", IMPORTS),
            ("DELETE", f"/api/import/{'0' * 32}"),
        ):
            res = client.request(method, url, headers=pat, content=_csv(_row()))
            assert (res.status_code, res.json()["code"]) == (403, "pat_forbidden"), url
            assert res.headers["cache-control"] == "no-store"
        assert _preview(client, {"Origin": ORIGIN}, _csv(_row())).status_code == 401

        headers = _sign_in(client, luan)
        assert _preview(client, {**headers, "Origin": "https://evil.test"}, _csv(_row())).status_code == 403
        assert _preview(client, {"Origin": ORIGIN}, _csv(_row())).status_code == 409
        res = client.post(PREVIEW, content=_csv(_row()), headers={**headers, "Content-Type": "text/plain"})
        assert res.status_code == 415
        assert _preview(client, headers, _csv(_row()), "?format=other").status_code == 422
        res = _preview(client, headers, b"a,b\n1,2")
        assert (res.status_code, res.json()["code"]) == (422, "unknown_format")
        import_id = _preview(client, headers, _csv(_row())).json()["importId"]

        other = _sign_in(client, breno, "breno", OTHER_CODE)
        assert _commit(client, other, import_id).status_code == 404
        assert client.delete(f"/api/import/{import_id}", headers=other).status_code == 404
        assert client.get(IMPORTS, headers=other).json() == {"imports": []}

        headers = _sign_in(client, luan)
        assert _commit(client, headers, import_id).json()["imported"] == 1
        other = _sign_in(client, breno, "breno", OTHER_CODE)
        assert client.get(IMPORTS, headers=other).json() == {"imports": []}
        assert client.delete(f"/api/import/{import_id}", headers=other).status_code == 404
    assert _rows(store, "SELECT COUNT(*) FROM workout_logs WHERE undone_at IS NULL") == [(1,)]


def test_size_limit_and_daily_preview_limit(env) -> None:
    luan = env["luan"]
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _sign_in(client, luan)
        res = _preview(client, headers, b"x" * (5 * 1024 * 1024 + 1))
        assert (res.status_code, res.json()["code"]) == (413, "too_large")
        # Chunked, so without a declared length: the stream is cut at the limit.
        res = _preview(client, headers, iter([b"x" * (1024 * 1024)] * 6))
        assert res.status_code == 413
        for _ in range(5):
            assert _preview(client, headers, _csv(_row())).status_code == 200
        res = _preview(client, headers, _csv(_row()))
        assert (res.status_code, res.json()["code"]) == (429, "rate_limited")
        assert res.headers["retry-after"] == "86400"


def test_the_sheet_backend_has_no_import(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("SHAPE_BACKEND", "sheet")
    monkeypatch.setenv("SHEET_API_URL", "https://sheet.example.test/exec")
    monkeypatch.setenv("SHEET_API_KEY", "sheet-key-for-tests")
    monkeypatch.setenv("SHAPE_PILOT_ACCESS_CODE", CODE * 2)
    monkeypatch.setenv("SHAPE_PILOT_ORIGIN", ORIGIN)
    monkeypatch.setenv("SHAPE_PILOT_DB", str(tmp_path / "journal.sqlite3"))
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        res = client.post(PREVIEW, content=_csv(_row()), headers={"Origin": ORIGIN})
        assert res.status_code == 501
        assert res.headers["cache-control"] == "no-store"
        assert client.get(IMPORTS).status_code == 501
        assert client.get("/api/capabilities").json()["features"]["workoutImport"] is False


def test_logs_and_database_never_hold_the_csv_or_notes(env, caplog) -> None:
    luan = env["luan"]
    data = _csv(_row(exercise=SECRET_NAME, notes=SECRET_NOTE, title="Treino"))
    with caplog.at_level(logging.DEBUG), TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _sign_in(client, luan)
        import_id = _preview(client, headers, data).json()["importId"]
        _commit(client, headers, import_id, mapping={})  # 422 with the name in the response only
        _commit(client, headers, import_id, mapping={SECRET_NAME: {"skip": True}})
        _preview(client, headers, b"title\n" + SECRET_NOTE.encode())
    assert "import preview" in caplog.text
    assert SECRET_NOTE not in caplog.text and SECRET_NAME not in caplog.text
    with sqlite3.connect(env["path"]) as db:
        dump = "\n".join(db.iterdump())
    db.close()
    assert SECRET_NOTE not in dump and SECRET_NAME not in dump
