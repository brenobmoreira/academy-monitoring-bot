"""Tests for scripts/shape_admin.py and scripts/import_from_sheet.py."""

from __future__ import annotations

import asyncio
import io
import json
import os
import runpy
import sqlite3
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parent
AGENT_SRC = REPO_ROOT / "services" / "agent" / "src"
if str(AGENT_SRC) not in sys.path:
    sys.path.insert(0, str(AGENT_SRC))

from agent.storage.sqlite_store import SqliteShapeStore  # noqa: E402

shape_admin = runpy.run_path(str(SCRIPTS_DIR / "shape_admin.py"))
import_from_sheet = runpy.run_path(str(SCRIPTS_DIR / "import_from_sheet.py"))

PEPPER = "cli-test-session-pepper-at-least-16-chars"


def _run_cli(mod: dict, argv: list[str], capsys, stdin_text: str | None = None, monkeypatch=None):
    if stdin_text is not None and monkeypatch is not None:
        monkeypatch.setattr(sys, "stdin", io.StringIO(stdin_text))
    rc = mod["main"](argv)
    captured = capsys.readouterr()
    return rc, captured.out, captured.err


def test_shape_admin_full_lifecycle(tmp_path, capsys, monkeypatch):
    db_path = tmp_path / "admin.sqlite3"
    code_file = tmp_path / "luan.code"
    export_file = tmp_path / "luan-export.json"
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)

    # create-user with auto-generated secret written to --code-file (not stdout)
    rc, out, err = _run_cli(
        shape_admin,
        [
            "--db",
            str(db_path),
            "create-user",
            "--slug",
            "luan",
            "--name",
            "Luan",
            "--code-file",
            str(code_file),
        ],
        capsys,
    )
    assert rc == 0, err
    payload = json.loads(out)
    assert payload["slug"] == "luan"
    assert "generated_code" not in payload
    secret1 = code_file.read_text("utf-8").strip()
    assert len(secret1) >= 24
    if os.name == "posix":
        assert code_file.stat().st_mode & 0o777 == 0o600

    store = SqliteShapeStore(db_path, PEPPER)
    assert store.login("luan", secret1).ok

    # create-user with --code-stdin (never echoes secret)
    rc, out, err = _run_cli(
        shape_admin,
        [
            "--db",
            str(db_path),
            "create-user",
            "--slug",
            "breno",
            "--name",
            "Breno",
            "--code-stdin",
        ],
        capsys,
        stdin_text="breno-stdin-secret-12345\n",
        monkeypatch=monkeypatch,
    )
    assert rc == 0, err
    assert "breno-stdin-secret-12345" not in out
    assert store.login("breno", "breno-stdin-secret-12345").ok

    # list-users never leaks secrets
    rc, out, err = _run_cli(shape_admin, ["--db", str(db_path), "list-users"], capsys)
    assert rc == 0, err
    listed = json.loads(out)["users"]
    assert sorted(u["slug"] for u in listed) == ["breno", "luan"]
    assert "secret_hash" not in out

    # rotate-secret via stdin
    rc, out, err = _run_cli(
        shape_admin,
        ["--db", str(db_path), "rotate-secret", "--slug", "luan", "--code-stdin"],
        capsys,
        stdin_text="luan-rotated-secret-9999\n",
        monkeypatch=monkeypatch,
    )
    assert rc == 0, err
    assert "luan-rotated-secret-9999" not in out
    assert not store.login("luan", secret1).ok
    assert store.login("luan", "luan-rotated-secret-9999").ok

    # deactivate-user
    rc, out, err = _run_cli(
        shape_admin,
        ["--db", str(db_path), "deactivate-user", "--slug", "breno"],
        capsys,
    )
    assert rc == 0, err
    assert json.loads(out)["is_active"] is False
    assert not store.login("breno", "breno-stdin-secret-12345").ok

    # export-user
    rc, out, err = _run_cli(
        shape_admin,
        [
            "--db",
            str(db_path),
            "export-user",
            "--slug",
            "luan",
            "--output",
            str(export_file),
        ],
        capsys,
    )
    assert rc == 0, err
    exported = json.loads(export_file.read_text("utf-8"))
    assert exported["user"]["slug"] == "luan"
    assert "secret_hash" not in json.dumps(exported)


def test_import_from_sheet_dry_run_and_idempotency(tmp_path, capsys, monkeypatch):
    db_path = tmp_path / "import.sqlite3"
    snap_path = tmp_path / "snapshot.json"
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)

    store = SqliteShapeStore(db_path, PEPPER)
    user = store.create_user("luan", "Luan", "secret-luan-12345")

    snapshot = {
        "catalog": {
            "today": "2026-10-20",
            "sessions": ["Upper", "Lower"],
            "exercises": [
                {"name": "Supino reto", "group": "Peito"},
                {"name": "Agachamento", "group": "Pernas"},
            ],
            "plan": [
                {
                    "session": "Upper",
                    "exercise": "Supino reto",
                    "group": "Peito",
                    "sets": 2,
                    "repsMin": 6,
                    "repsMax": 10,
                    "rirMax": 1,
                    "restS": 120,
                }
            ],
            "foodTable": [
                ["Arroz, tipo 1, cozido", "g", 100, 128, 2.5, 28.1, 0.2, None, None],
                ["Whey Isolado Custom", "g", 30, 115, 27, 1, 0.5, "scoop", 30],
            ],
            "favorites": [
                {
                    "name": "Café Proteico",
                    "items": [{"food": "Whey Isolado Custom", "qty": 1, "unit": "scoop"}],
                    "kcal": 115,
                    "protein": 27,
                    "carbs": 1,
                    "fat": 0.5,
                }
            ],
        },
        "profile": {
            "today": "2026-10-20",
            "profile": {
                "name": "Luan Lourenço",
                "heightCm": 178,
                "startWeightKg": 82.0,
                "weightKg": 80.4,
                "measures": {"waistCm": 82.5, "chestCm": 101},
            },
            "objective": {
                "analysisType": "recomposicao",
                "name": "Recomp",
                "start": "2026-09-01",
            },
            "routine": {"strengthPerWeek": 4, "cardioPerWeek": 2},
            "goals": {
                "start": "2026-09-01",
                "kcal": 2400,
                "protein": 155,
                "carbs": 290,
                "fat": 65,
                "waterL": 3.0,
            },
        },
        "workouts": {
            "sessions": [
                {
                    "date": "2026-10-18",
                    "session": "Upper",
                    "complete": True,
                    "exercises": [
                        {
                            "name": "Supino reto",
                            "work": [{"kg": 80, "reps": 8, "rir": 1}],
                        }
                    ],
                }
            ]
        },
        "diary": {
            "days": [
                {
                    "date": "2026-10-19",
                    "weightKg": 80.5,
                    "waterL": 2.8,
                    "meals": [
                        {
                            "meal": "Almoço",
                            "items": [
                                {
                                    "food": "Arroz, tipo 1, cozido",
                                    "qty": 150,
                                    "unit": "g",
                                }
                            ],
                        }
                    ],
                }
            ]
        },
    }
    snap_path.write_text(json.dumps(snapshot, ensure_ascii=False), encoding="utf-8")

    # 1. Dry-run writes nothing
    rc, out, err = _run_cli(
        import_from_sheet,
        [
            "--db",
            str(db_path),
            "--slug",
            "luan",
            "--from-json",
            str(snap_path),
            "--dry-run",
        ],
        capsys,
    )
    assert rc == 0, err
    dry_res = json.loads(out)
    assert dry_res["dry_run"] is True
    assert dry_res["counts"]["workouts"] == 1
    assert dry_res["counts"]["user_foods"] == 1  # TACO item skipped!
    assert store.export_user_data(user.id)["workouts"] == []
    assert store.export_user_data(user.id)["meals"] == []

    # 2. Real import
    rc, out, err = _run_cli(
        import_from_sheet,
        ["--db", str(db_path), "--slug", "luan", "--from-json", str(snap_path)],
        capsys,
    )
    assert rc == 0, err
    first_dump = store.export_user_data(user.id)
    assert len(first_dump["workouts"]) == 1
    assert len(first_dump["meals"]) == 1
    assert len(first_dump["water_logs"]) == 1
    assert len(first_dump["user_foods"]) == 1
    assert len(first_dump["food_favorites"]) == 1
    assert len(first_dump["objectives"]) == 1
    assert len(first_dump["goals"]) == 1
    assert len(first_dump["training_plans"]) == 1

    # 3. Re-import is strictly idempotent (zero duplicates, skipped_identical > 0, conflicts == 0)
    rc, out, err = _run_cli(
        import_from_sheet,
        ["--db", str(db_path), "--slug", "luan", "--from-json", str(snap_path)],
        capsys,
    )
    assert rc == 0, err
    replay_res = json.loads(out)
    assert replay_res["inserted"] == 0
    assert replay_res["skipped_identical"] >= 3  # profile + workout + water + meal
    assert replay_res["conflicts"] == 0
    second_dump = store.export_user_data(user.id)
    assert len(second_dump["workouts"]) == 1
    assert len(second_dump["meals"]) == 1
    assert len(second_dump["water_logs"]) == 1
    assert len(second_dump["user_foods"]) == 1
    assert len(second_dump["food_favorites"]) == 1
    assert len(second_dump["body_checkins"]) == len(first_dump["body_checkins"])
    assert len(second_dump["objectives"]) == 1
    assert len(second_dump["goals"]) == 1
    assert len(second_dump["training_plans"]) == 1

    # 4. Altered snapshot with same workout submission_id produces conflict and exits non-zero
    altered = json.loads(json.dumps(snapshot))
    altered["workouts"]["sessions"][0]["exercises"][0]["work"][0]["kg"] = 95
    altered_path = tmp_path / "snapshot-altered.json"
    altered_path.write_text(json.dumps(altered, ensure_ascii=False), encoding="utf-8")
    rc, out, err = _run_cli(
        import_from_sheet,
        ["--db", str(db_path), "--slug", "luan", "--from-json", str(altered_path)],
        capsys,
    )
    assert rc != 0
    conflict_res = json.loads(out)
    assert conflict_res["conflicts"] == 1
    assert conflict_res["counts"]["workouts"] == 0
    assert conflict_res["conflict_details"][0]["kind"] == "workout"
    # Original workout remains untouched
    after_conflict = store.export_user_data(user.id)
    assert after_conflict["workouts"][0]["exercises"][0]["work"][0]["kg"] == 80


def test_import_dry_run_is_strictly_read_only(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    snap_path = tmp_path / "snap.json"
    snap_path.write_text(
        json.dumps(
            {
                "catalog": {"today": "2026-10-20", "sessions": ["A"]},
                "workouts": {
                    "rows": [
                        {
                            "date": "2026-10-18",
                            "session": "A",
                            "state": "Concluído",
                            "plan": "P1",
                            "name": "Supino reto",
                            "work": [{"kg": 80, "reps": 8, "rir": 1}],
                        }
                    ]
                },
                "diary": {"days": []},
            }
        ),
        encoding="utf-8",
    )

    # 1. Non-existent DB path: --dry-run must NOT create the file or parent directory
    missing_db = tmp_path / "never_created" / "shape.sqlite3"
    rc, out, err = _run_cli(
        import_from_sheet,
        [
            "--db",
            str(missing_db),
            "--slug",
            "luan",
            "--from-json",
            str(snap_path),
            "--dry-run",
        ],
        capsys,
    )
    assert rc == 0, err
    res = json.loads(out)
    assert res["dry_run"] is True
    assert res["db_exists"] is False
    assert res["counts"]["workouts"] == 1
    assert not missing_db.exists()
    assert not missing_db.parent.exists()

    # 2. Existing checkpointed WAL DB: --dry-run must NOT alter file bytes/mtime or create -wal/-shm
    existing_db = tmp_path / "existing.sqlite3"
    store = SqliteShapeStore(existing_db, PEPPER)
    store.create_user("luan", "Luan", "secret-luan-12345")
    wal_file = Path(f"{existing_db}-wal")
    shm_file = Path(f"{existing_db}-shm")
    assert not wal_file.exists()
    assert not shm_file.exists()
    before_bytes = existing_db.read_bytes()
    before_mtime = existing_db.stat().st_mtime_ns

    rc, out, err = _run_cli(
        import_from_sheet,
        [
            "--db",
            str(existing_db),
            "--slug",
            "luan",
            "--from-json",
            str(snap_path),
            "--dry-run",
        ],
        capsys,
    )
    assert rc == 0, err
    res2 = json.loads(out)
    assert res2["dry_run"] is True
    assert res2["db_exists"] is True
    assert res2["inserted"] == 1
    assert existing_db.stat().st_mtime_ns == before_mtime
    assert existing_db.read_bytes() == before_bytes
    assert not wal_file.exists()
    assert not shm_file.exists()

    # 3. Non-empty -wal file present: --dry-run aborts with clear diagnostic without modifying anything
    wal_bytes = b"simulated-uncheckpointed-wal-data"
    wal_file.write_bytes(wal_bytes)
    rc, out, err = _run_cli(
        import_from_sheet,
        [
            "--db",
            str(existing_db),
            "--slug",
            "luan",
            "--from-json",
            str(snap_path),
            "--dry-run",
        ],
        capsys,
    )
    assert rc != 0
    err_payload = json.loads(err)
    assert "uncheckpointed WAL" in err_payload["error"]
    assert "checkpoint" in err_payload["error"].lower()
    assert existing_db.read_bytes() == before_bytes
    assert wal_file.read_bytes() == wal_bytes
    assert not shm_file.exists()


def test_import_real_sheet4_workout_range_format_pagination_and_abort(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    db_path = tmp_path / "sheet4-real.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    user = store.create_user("luan", "Luan", "secret-luan-12345")

    class FakeSheetClient:
        def __init__(self, fail_op: str | None = None) -> None:
            self.fail_op = fail_op
            self.workout_calls: list[tuple[str, str]] = []
            self.diary_calls: list[tuple[str, str]] = []

        async def catalog(self) -> dict:
            if self.fail_op == "catalog":
                return {"ok": False, "errors": [{"code": "unauthorized"}]}
            return {
                "ok": True,
                "result": {
                    "today": "2026-10-20",
                    "sessions": ["Upper", "Lower"],
                    "exercises": [
                        {"name": "Supino reto", "group": "Peito"},
                        {"name": "Remada curvada", "group": "Costas"},
                        {"name": "Agachamento livre", "group": "Pernas"},
                    ],
                },
            }

        async def profile_get(self) -> dict:
            if self.fail_op == "profile":
                return {"ok": False, "errors": [{"code": "unavailable"}]}
            return {
                "ok": True,
                "result": {"today": "2026-10-20", "profile": {"name": "Luan"}},
            }

        async def phase(self, day: str) -> dict:
            if self.fail_op == "phase":
                return {"ok": False, "errors": [{"code": "unavailable"}]}
            return {"ok": True, "result": {"date": day}}

        async def workout_range(self, start: str, end: str) -> dict:
            self.workout_calls.append((start, end))
            span = (date.fromisoformat(end) - date.fromisoformat(start)).days + 1
            if span > 92:
                return {
                    "ok": False,
                    "errors": [{"code": "out_of_range", "message": f"max 92, got {span}"}],
                }
            if self.fail_op == "workout_range":
                return {"ok": False, "errors": [{"code": "sheet_error"}]}
            # Real Sheet4 workout.range format: one row per exercise
            rows = []
            if start <= "2026-10-18" <= end:
                rows.extend(
                    [
                        {
                            "date": "2026-10-18",
                            "session": "Upper",
                            "state": "Concluído",
                            "plan": "P1",
                            "name": "Supino reto",
                            "group": "Peito",
                            "equipment": "Barra olímpica",
                            "warmup": {"kg": 40, "reps": 10},
                            "feeder": {"kg": 60, "reps": 5},
                            "work": [
                                {"kg": 80, "reps": 8, "rir": 1},
                                {"kg": 80, "reps": 7, "rir": 0},
                            ],
                            "workSets": 2,
                            "volume": 1200,
                            "pain": 1,
                            "note": "Ombro ok",
                        },
                        {
                            "date": "2026-10-18",
                            "session": "Upper",
                            "state": "Concluído",
                            "plan": "P1",
                            "name": "Remada curvada",
                            "group": "Costas",
                            "work": [{"kg": 70, "reps": 10, "rir": 1}],
                            "workSets": 1,
                            "volume": 700,
                        },
                    ]
                )
            if start <= "2026-06-15" <= end:
                rows.append(
                    {
                        "date": "2026-06-15",
                        "session": "Lower",
                        "state": "Parcial",
                        "plan": "P1",
                        "name": "Agachamento livre",
                        "group": "Pernas",
                        "work": [{"kg": 100, "reps": 6, "rir": 2}],
                    }
                )
            return {"ok": True, "result": {"from": start, "to": end, "rows": rows}}

        async def diary_range(self, start: str, end: str) -> dict:
            self.diary_calls.append((start, end))
            span = (date.fromisoformat(end) - date.fromisoformat(start)).days + 1
            if span > 92:
                return {"ok": False, "errors": [{"code": "out_of_range"}]}
            if self.fail_op == "diary_range":
                return {"ok": False, "errors": [{"code": "sheet_error"}]}
            days = []
            if start <= "2026-10-18" <= end:
                days.append({"date": "2026-10-18", "weightKg": 80.2, "waterL": 3.0})
            return {"ok": True, "result": {"from": start, "to": end, "days": days}}

    # 1. Fetch 200 days -> must chunk into <= 92 inclusive days per call (3 chunks)
    fake = FakeSheetClient()
    snap = asyncio.run(
        import_from_sheet["fetch_sheet_snapshot"]("https://sheet.test", "k", days=200, client=fake)
    )
    assert len(fake.workout_calls) == 3
    assert fake.workout_calls == fake.diary_calls
    for c_from, c_to in fake.workout_calls:
        assert (date.fromisoformat(c_to) - date.fromisoformat(c_from)).days + 1 <= 92
    # Contiguous coverage from 2026-04-04 to 2026-10-20 (200 inclusive days)
    assert fake.workout_calls[0][0] == "2026-04-04"
    assert fake.workout_calls[-1][1] == "2026-10-20"

    # 2. Import grouped real Sheet4 rows into SQLite and verify all fields and ordering
    res = import_from_sheet["import_snapshot"](store, "luan", snap, dry_run=False)
    assert res["conflicts"] == 0
    assert res["counts"]["workouts"] == 2
    dump = store.export_user_data(user.id)
    assert len(dump["workouts"]) == 2
    lower_wk, upper_wk = dump["workouts"]
    assert lower_wk["workout_date"] == "2026-06-15"
    assert lower_wk["session_name"] == "Lower"
    assert lower_wk["complete"] is False
    assert [e["exercise_name"] for e in lower_wk["exercises"]] == ["Agachamento livre"]

    assert upper_wk["workout_date"] == "2026-10-18"
    assert upper_wk["session_name"] == "Upper"
    assert upper_wk["complete"] is True
    assert [e["exercise_name"] for e in upper_wk["exercises"]] == [
        "Supino reto",
        "Remada curvada",
    ]
    supino = upper_wk["exercises"][0]
    assert supino["warmup"] == {"kg": 40, "reps": 10}
    assert supino["feeder"] == {"kg": 60, "reps": 5}
    assert supino["work"] == [
        {"kg": 80, "reps": 8, "rir": 1},
        {"kg": 80, "reps": 7, "rir": 0},
    ]
    assert supino["pain"] == 1
    assert supino["note"] == "Ombro ok"
    assert supino["equipment"] == "Barra olímpica"

    # 3. Any failed API call aborts with RuntimeError before writing anything
    for fail_op in ("catalog", "profile", "phase", "workout_range", "diary_range"):
        with pytest.raises(RuntimeError, match="failed"):
            asyncio.run(
                import_from_sheet["fetch_sheet_snapshot"](
                    "https://sheet.test",
                    "k",
                    days=100,
                    client=FakeSheetClient(fail_op=fail_op),
                )
            )


def test_import_real_sheet4_diary_range_daily_totals_without_meals(tmp_path):
    """Real Sheet4 diary.range payloads omit `meals` and only carry daily macro totals
    (`kcal`, `protein`, `carbs`, `fat`, `fiber`, `waterL`). Live migration must preserve
    those daily totals in `meal_logs` and reflect them in `get_catalog(include_nutrition=True)`."""
    db_path = tmp_path / "sheet4-diary-totals.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    user = store.create_user("luan", "Luan", "secret-luan-12345")

    snapshot = {
        "catalog": {"today": "2026-10-18", "sessions": ["Upper"]},
        "diary": {
            "from": "2026-10-17",
            "to": "2026-10-18",
            "days": [
                {
                    "date": "2026-10-17",
                    "weightKg": 80.5,
                    "waterL": 2.5,
                    "dayState": "Parcial",
                    "ids": {"objective": "O1", "goal": "M1", "plan": "P1"},
                },
                {
                    "date": "2026-10-18",
                    "weightKg": 80.2,
                    "waterL": 3.1,
                    "kcal": 2350.5,
                    "protein": 158.4,
                    "carbs": 265.2,
                    "fat": 68.1,
                    "fiber": 29.0,
                    "dayState": "Completo",
                    "ids": {"objective": "O1", "goal": "M1", "plan": "P1"},
                },
            ],
        },
        "workouts": {"rows": []},
    }

    res = import_from_sheet["import_snapshot"](store, "luan", snapshot, dry_run=False)
    assert res["conflicts"] == 0
    assert res["counts"]["meals"] == 1
    assert res["counts"]["daily_meal_summaries"] == 1
    assert res["counts"]["water_days"] == 2
    assert res["inserted"] == 3  # 2 water days + 1 daily meal summary

    dump = store.export_user_data(user.id)
    assert len(dump["meals"]) == 1
    meal = dump["meals"][0]
    assert meal["meal_date"] == "2026-10-18"
    assert meal["meal_name"] == "Resumo importado"
    assert meal["kcal"] == 2350.5
    assert meal["protein_g"] == 158.4
    assert meal["carbs_g"] == 265.2
    assert meal["fat_g"] == 68.1
    assert meal["items"][0]["fiber"] == 29.0

    cat = store.get_catalog(user.id, include_nutrition=True, today=date(2026, 10, 18))
    assert cat["day"]["k"] == 2350.5
    assert cat["day"]["p"] == 158.4
    assert cat["day"]["c"] == 265.2
    assert cat["day"]["g"] == 68.1
    assert cat["day"]["w"] == 3.1

    # Re-importing the exact same snapshot is strictly idempotent via atomic WriteReceipt.replayed
    replay = import_from_sheet["import_snapshot"](store, "luan", snapshot, dry_run=False)
    assert replay["inserted"] == 0
    assert replay["skipped_identical"] == 3
    assert replay["conflicts"] == 0

    # Altering daily kcal for the same date produces a conflict and keeps original meal_logs intact
    altered = json.loads(json.dumps(snapshot))
    altered["diary"]["days"][1]["kcal"] = 2600.0
    conflict = import_from_sheet["import_snapshot"](store, "luan", altered, dry_run=False)
    assert conflict["conflicts"] == 1
    assert conflict["conflict_details"][0]["kind"] == "food"
    assert store.export_user_data(user.id)["meals"][0]["kcal"] == 2350.5


def test_import_detailed_meals_preserves_original_index(tmp_path: Path) -> None:
    db_path = tmp_path / "shape.sqlite3"
    store = SqliteShapeStore(db_path, session_pepper="p" * 32)
    user = store.create_user("luan", "Luan", "secret-luan-12345")

    snapshot = {
        "diary": {
            "days": [
                {
                    "date": "2026-10-19",
                    "meals": [
                        {"meal": "Café", "items": []},
                        {
                            "meal": "Almoço",
                            "items": [{"description": "Prato feito", "kcal": 650, "protein": 45}],
                        },
                    ],
                }
            ]
        },
        "workouts": {"rows": []},
    }

    res = import_from_sheet["import_snapshot"](store, "luan", snapshot, dry_run=False)
    assert res["conflicts"] == 0
    assert res["counts"]["meals"] == 1
    assert res["inserted"] == 1

    expected_sub_id = import_from_sheet["_deterministic_id"]("meal", user.id, "2026-10-19:1:Almoço")
    dump = store.export_user_data(user.id)
    assert len(dump["meals"]) == 1
    assert dump["meals"][0]["submission_id"] == expected_sub_id


def test_cli_funnel_prints_json(tmp_path, capsys, monkeypatch):
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    db_path = tmp_path / "funnel.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    code, info = store.create_beta_invite(max_uses=5, note="contato pessoa@exemplo.com")
    user, _token = store.redeem_beta_invite_and_create_user(
        code, "pessoa-secreta", "Nome Secreto", "senha-segura-123"
    )

    rc, out, err = _run_cli(shape_admin, ["--db", str(db_path), "funnel"], capsys)

    assert rc == 0, err
    payload = json.loads(out)
    assert set(payload) == {"generated_at", "invites"}
    assert datetime.fromisoformat(payload["generated_at"]).utcoffset() == timedelta(0)
    assert [(i["invite_id"], i["signups"]) for i in payload["invites"]] == [(info["id"], 1)]
    for private in (
        "pessoa-secreta",
        "Nome Secreto",
        user.id,
        code,
        "code_hash",
        "pessoa@exemplo.com",
        '"note"',
    ):
        assert private not in out


def test_cli_funnel_output_file_mode_and_atomic(tmp_path, capsys, monkeypatch):
    db_path = tmp_path / "funnel.sqlite3"
    SqliteShapeStore(db_path, PEPPER).create_beta_invite(max_uses=5)
    out_dir = tmp_path / "metrics"
    out_dir.mkdir()
    target = out_dir / "funnel.json"
    argv = ["--db", str(db_path), "funnel", "--output", str(target)]

    rc, _out, err = _run_cli(shape_admin, argv, capsys)
    assert rc == 0, err
    assert len(json.loads(target.read_text("utf-8"))["invites"]) == 1
    assert list(out_dir.iterdir()) == [target]
    if os.name == "posix":
        assert target.stat().st_mode & 0o777 == 0o644

    # A failed publish keeps the previous file and leaves no temp file behind.
    previous = target.read_bytes()

    def fail_replace(_src, _dst):
        raise OSError("disk full")

    monkeypatch.setattr(os, "replace", fail_replace)
    rc, _out, err = _run_cli(shape_admin, argv, capsys)
    assert rc != 0
    assert "disk full" in json.loads(err)["error"]
    assert target.read_bytes() == previous
    assert list(out_dir.iterdir()) == [target]


def test_cli_funnel_missing_output_dir_fails_cleanly(tmp_path, capsys):
    db_path = tmp_path / "funnel.sqlite3"
    SqliteShapeStore(db_path, PEPPER)
    target = tmp_path / "missing" / "funnel.json"

    rc, out, err = _run_cli(shape_admin, ["--db", str(db_path), "funnel", "--output", str(target)], capsys)

    assert rc != 0
    assert out == ""
    assert "output directory does not exist" in json.loads(err)["error"]
    assert not target.parent.exists()


def test_cli_funnel_refuses_missing_database(tmp_path, capsys):
    db_path = tmp_path / "typo.sqlite3"

    rc, out, err = _run_cli(shape_admin, ["--db", str(db_path), "funnel"], capsys)

    assert rc != 0
    assert out == ""
    assert "database not found" in json.loads(err)["error"]
    assert not db_path.exists()


def test_cli_funnel_refuses_old_schema(tmp_path, capsys):
    db_path = tmp_path / "old.sqlite3"
    SqliteShapeStore(db_path, PEPPER)
    with sqlite3.connect(db_path) as db:
        db.execute("PRAGMA user_version = 5")

    rc, out, err = _run_cli(shape_admin, ["--db", str(db_path), "funnel"], capsys)

    assert rc != 0
    assert out == ""
    assert "schema is v5" in json.loads(err)["error"]
    with sqlite3.connect(db_path) as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == 5
