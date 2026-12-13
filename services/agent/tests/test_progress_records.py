"""Personal records in get_progress: e1RM, heaviest load and most reps over the whole history.

Every record is one real set (its load, reps and day). Synthetic data only."""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path
from typing import Any

import pytest

from agent.storage.sqlite_store import SqliteShapeStore

PEPPER = "progress-records-test-pepper-0123456789"
TODAY = date(2026, 12, 13)


@pytest.fixture
def store(tmp_path: Path) -> SqliteShapeStore:
    s = SqliteShapeStore(tmp_path / "records.sqlite3", PEPPER)
    s.create_user("luan", "Luan", "luan-records-code-1234567890", timezone="America/Sao_Paulo")
    return s


def _uid(store: SqliteShapeStore) -> str:
    with store.connect() as db:
        return str(db.execute("SELECT id FROM users").fetchone()["id"])


_seq = iter(range(1, 10_000))


def _log(store: SqliteShapeStore, uid: str, day: str, name: str, work: list[dict[str, Any]]) -> str:
    sid = f"{next(_seq):032x}"
    payload = {"date": day, "session": "A", "complete": True, "exercises": [{"name": name, "work": work}]}
    store.upsert_workout(uid, sid, f"digest-{sid}", payload)
    return sid


def _pr(store: SqliteShapeStore, uid: str, name: str) -> dict[str, Any]:
    prs = store.get_progress(uid, today=TODAY)["prs"]
    return next(p for p in prs if p["exercise"] == name)


def test_each_record_is_one_real_set_and_the_legacy_fields_do_not_change(store: SqliteShapeStore) -> None:
    uid = _uid(store)
    _log(store, uid, "2026-10-02", "Supino Reto", [{"kg": 60, "reps": 15}, {"kg": 70, "reps": 10}])
    _log(store, uid, "2026-11-01", "Supino Reto", [{"kg": 100, "reps": 5}, {"kg": 90, "reps": 6}])
    _log(
        store,
        uid,
        "2026-11-20",
        "Supino Reto",
        [
            {"kg": 105, "reps": 1},
            {"kg": 90, "reps": 6, "type": "failure"},
            {"kg": 40, "reps": 25, "type": "dropset"},
        ],
    )
    undone = _log(store, uid, "2026-12-01", "Supino Reto", [{"kg": 300, "reps": 30}])
    assert store.undo_workout(uid, undone) == "undone"

    pr = _pr(store, uid, "Supino Reto")
    # The e1RM fields keep their meaning: 100 × 5 (Epley 116.67), on its own day.
    assert {k: pr[k] for k in ("bestKg", "bestReps", "bestE1rm", "date")} == {
        "bestKg": 100,
        "bestReps": 5,
        "bestE1rm": 116.67,
        "date": "2026-11-01",
    }
    assert pr["records"] == {
        "e1rm": {"kg": 100, "reps": 5, "e1rm": 116.67, "date": "2026-11-01"},
        # The heaviest single keeps its own 1 rep, never the 5 of the e1RM set.
        "load": {"kg": 105, "reps": 1, "date": "2026-11-20"},
        # The drop set (25 reps) and the undone workout (30 reps) do not count.
        "reps": {"kg": 60, "reps": 15, "date": "2026-10-02"},
    }
    assert "source" not in json.dumps(pr["records"])


def test_bodyweight_has_only_a_reps_record_on_the_day_it_was_done(store: SqliteShapeStore) -> None:
    uid = _uid(store)
    _log(store, uid, "2026-11-01", "Barra Fixa", [{"kg": 0, "reps": 12}])
    _log(store, uid, "2026-11-10", "Barra Fixa", [{"kg": 0, "reps": 10}, {"kg": 0, "reps": 15}])
    _log(store, uid, "2026-12-10", "Barra Fixa", [{"kg": 0, "reps": 11}])

    pr = _pr(store, uid, "Barra Fixa")
    # Unchanged legacy view of a loadless exercise: the latest session, e1RM 0.
    assert (pr["bestKg"], pr["bestReps"], pr["bestE1rm"], pr["date"]) == (0, 11, 0, "2026-12-10")
    # No fictitious 0 kg load record nor e1RM: just the real best set of reps, with its day.
    assert pr["records"] == {"e1rm": None, "load": None, "reps": {"kg": 0, "reps": 15, "date": "2026-11-10"}}


def test_a_mixed_exercise_keeps_load_and_reps_from_their_own_sets(store: SqliteShapeStore) -> None:
    uid = _uid(store)
    _log(store, uid, "2026-11-01", "Mergulho nas Paralelas", [{"kg": 0, "reps": 20}])
    _log(store, uid, "2026-11-08", "Mergulho nas Paralelas", [{"kg": 10, "reps": 8}, {"kg": 0, "reps": 14}])

    records = _pr(store, uid, "Mergulho nas Paralelas")["records"]
    assert records == {
        "e1rm": {"kg": 10, "reps": 8, "e1rm": 12.67, "date": "2026-11-08"},
        "load": {"kg": 10, "reps": 8, "date": "2026-11-08"},
        "reps": {"kg": 0, "reps": 20, "date": "2026-11-01"},
    }


def test_ties_prefer_the_stronger_set_then_the_most_recent_day_like_the_e1rm_pr(
    store: SqliteShapeStore,
) -> None:
    uid = _uid(store)
    _log(store, uid, "2026-10-01", "Remada Curvada", [{"kg": 70, "reps": 10}])
    _log(store, uid, "2026-10-08", "Remada Curvada", [{"kg": 80, "reps": 10}])
    _log(store, uid, "2026-10-15", "Remada Curvada", [{"kg": 80, "reps": 10}])
    _log(store, uid, "2026-10-22", "Remada Curvada", [{"kg": 70, "reps": 10}, {"kg": 80, "reps": 9}])

    pr = _pr(store, uid, "Remada Curvada")
    assert pr["date"] == "2026-10-15"
    assert pr["records"] == {
        "e1rm": {"kg": 80, "reps": 10, "e1rm": 106.67, "date": "2026-10-15"},
        # Same load: more reps wins. Same set: the most recent day, as bestE1rm/date already do.
        "load": {"kg": 80, "reps": 10, "date": "2026-10-15"},
        # Same reps: the heavier set wins over the newer 70 × 10.
        "reps": {"kg": 80, "reps": 10, "date": "2026-10-15"},
    }


def test_sets_outside_the_app_limits_are_not_records(store: SqliteShapeStore) -> None:
    uid = _uid(store)
    with store.connect(write=True) as db:
        log_id = db.execute(
            "INSERT INTO workout_logs "
            "(user_id, submission_id, workout_date, session_name, complete, created_at) "
            "VALUES (?, ?, '2026-11-01', 'A', 1, 1)",
            (uid, "f" * 32),
        ).lastrowid
        work = [
            {"kg": 120, "reps": 10},
            {"kg": 200, "reps": 0},
            {"kg": 1500, "reps": 5},
            {"kg": 100, "reps": 150},
            {"kg": -5, "reps": 30},
            {"kg": 110, "reps": 9.5},
            {"kg": True, "reps": 40},
        ]
        db.execute(
            "INSERT INTO workout_exercises "
            "(workout_log_id, position, exercise_name, exercise_norm, muscle_group, "
            "work_json, best_kg, best_e1rm, work_sets_count) "
            "VALUES (?, 0, 'Leg Press', 'leg press', '', ?, 0, 0, 7)",
            (log_id, json.dumps(work)),
        )

    one = {"kg": 120, "reps": 10, "date": "2026-11-01"}
    assert _pr(store, uid, "Leg Press")["records"] == {"e1rm": {**one, "e1rm": 160}, "load": one, "reps": one}


def test_an_import_counts_every_work_set_it_kept_not_only_the_two_best(store: SqliteShapeStore) -> None:
    uid = _uid(store)
    sets = [
        {"kg": 20, "reps": 30, "rir": None, "rpe": None, "type": "warmup"},
        {"kg": 80, "reps": 10, "rir": None, "rpe": None, "type": "normal"},
        {"kg": 85, "reps": 8, "rir": 0, "rpe": None, "type": "failure"},
        {"kg": 90, "reps": 1, "rir": None, "rpe": None, "type": "normal"},
        {"kg": 50, "reps": 20, "rir": None, "rpe": None, "type": "normal"},
        {"kg": 40, "reps": 25, "rir": None, "rpe": None, "type": "dropset"},
    ]
    workout = {"id": "imp-" + "a" * 32, "date": "2024-03-04", "session": "Push"}
    with store.connect(write=True) as db:
        SqliteShapeStore._insert_imported_workout(
            db, uid, "imp-job", "import_hevy", workout, {"supino reto": ("Supino Reto", sets)}, {}, 1
        )
        stored = db.execute("SELECT work_json FROM workout_exercises").fetchone()["work_json"]
    # work_json keeps only the 2 best by e1RM: the heaviest single and the longest set are not there.
    assert [(s["kg"], s["reps"]) for s in json.loads(stored)] == [(80, 10), (85, 8)]

    pr = _pr(store, uid, "Supino Reto")
    assert (pr["bestKg"], pr["bestReps"], pr["bestE1rm"], pr["source"]) == (85, 8, 107.67, "import_hevy")
    assert pr["records"] == {
        "e1rm": {"kg": 85, "reps": 8, "e1rm": 107.67, "date": "2024-03-04", "source": "import_hevy"},
        "load": {"kg": 90, "reps": 1, "date": "2024-03-04", "source": "import_hevy"},
        "reps": {"kg": 50, "reps": 20, "date": "2024-03-04", "source": "import_hevy"},
    }

    # A later app session that beats only the reps record takes only that one, without the import source.
    _log(store, uid, "2024-04-01", "Supino Reto", [{"kg": 30, "reps": 22}])
    records = _pr(store, uid, "Supino Reto")["records"]
    assert records["reps"] == {"kg": 30, "reps": 22, "date": "2024-04-01"}
    assert records["load"]["source"] == records["e1rm"]["source"] == "import_hevy"

    with store.connect(write=True) as db:
        db.execute("UPDATE workout_logs SET undone_at = 2 WHERE source = 'import_hevy'")
    records = _pr(store, uid, "Supino Reto")["records"]
    assert records == {
        "e1rm": {"kg": 30, "reps": 22, "e1rm": 52, "date": "2024-04-01"},
        "load": {"kg": 30, "reps": 22, "date": "2024-04-01"},
        "reps": {"kg": 30, "reps": 22, "date": "2024-04-01"},
    }


def test_every_pr_item_gets_records_and_keeps_its_previous_keys(store: SqliteShapeStore) -> None:
    uid = _uid(store)
    _log(store, uid, "2026-11-01", "Agachamento Livre", [{"kg": 120, "reps": 5}])
    _log(store, uid, "2026-11-02", "Prancha", [{"kg": 0, "reps": 1}])
    _log(store, uid, "2026-11-03", "Crucifixo", [{"kg": 20, "reps": 12, "type": "dropset"}])

    prs = store.get_progress(uid, today=TODAY)["prs"]
    assert [p["exercise"] for p in prs] == ["Agachamento Livre", "Prancha"]  # drop sets alone are no PR
    for p in prs:
        assert set(p) == {"exercise", "muscleGroup", "bestKg", "bestReps", "bestE1rm", "date", "records"}
        assert set(p["records"]) == {"e1rm", "load", "reps"}
    json.dumps(prs)  # plain JSON for the API and the MCP tool
