"""Tests for scripts/shape_admin.py and scripts/import_from_sheet.py."""

from __future__ import annotations

import io
import json
import os
import runpy
import sys
from pathlib import Path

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
        ["--db", str(db_path), "create-user", "--slug", "breno", "--name", "Breno", "--code-stdin"],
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
        ["--db", str(db_path), "export-user", "--slug", "luan", "--output", str(export_file)],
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
            "objective": {"analysisType": "recomposicao", "name": "Recomp", "start": "2026-09-01"},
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
                    "exercises": [{"name": "Supino reto", "work": [{"kg": 80, "reps": 8, "rir": 1}]}],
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
                            "items": [{"food": "Arroz, tipo 1, cozido", "qty": 150, "unit": "g"}],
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
        ["--db", str(db_path), "--slug", "luan", "--from-json", str(snap_path), "--dry-run"],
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

    # 3. Re-import is strictly idempotent (zero duplicates)
    rc, out, err = _run_cli(
        import_from_sheet,
        ["--db", str(db_path), "--slug", "luan", "--from-json", str(snap_path)],
        capsys,
    )
    assert rc == 0, err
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
