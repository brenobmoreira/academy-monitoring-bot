"""Test the public surface of the local survey report with fictitious data."""

from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
import time
from contextlib import closing
from pathlib import Path

import pytest

from agent.storage import product_pilot

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "shape_interest_report.py"


def _run(path: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--copia", str(path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=20,
        check=False,
    )


def _create(path: Path, n: int) -> None:
    now = int(time.time())
    with closing(sqlite3.connect(path)) as db:
        db.execute("PRAGMA user_version=15")
        db.execute("CREATE TABLE users(id TEXT PRIMARY KEY, is_active INTEGER)")
        product_pilot.migrate(db)
        for i in range(n + 2):
            uid = f"secret-user-{i}"
            db.execute("INSERT INTO users VALUES(?,?)", (uid, int(i != n)))
            db.execute(
                "INSERT INTO shape_pilot_interest VALUES(?,?,?,?,?)",
                (
                    uid,
                    1990 if i < 6 or i >= n else 9999,
                    ["consider", "unsure", "free"][i % 3],
                    "search" if i < 5 else "professional",
                    now - 5 if i == n + 1 else now + 3600,
                ),
            )
        db.commit()


def test_active_only_per_price_and_channel_without_identifiers_or_mutation(tmp_path: Path) -> None:
    path = tmp_path / "secret backup #1.sqlite"
    _create(path, 7)
    before = path.read_bytes()
    output = _run(path)
    assert output.returncode == 0 and not output.stderr
    assert "secret" not in output.stdout and "professional" not in output.stdout
    assert json.loads(output.stdout) == {
        "minimo_por_grupo": 5,
        "por_preco": [{"centavos": 1990, "respostas": 6, "consideraria": 2, "indecisos": 2, "gratuito": 2}],
        "por_canal": {"search": 5},
    }
    assert path.read_bytes() == before
    assert list(tmp_path.iterdir()) == [path]


def test_small_groups_are_suppressed(tmp_path: Path) -> None:
    path = tmp_path / "secret.sqlite"
    _create(path, 4)
    output = _run(path)
    assert output.returncode == 0 and not output.stderr
    assert json.loads(output.stdout) == {"minimo_por_grupo": 5, "por_preco": [], "por_canal": {}}


@pytest.mark.parametrize("scenario", ["missing", "invalid", "old", "-wal", "-shm", "-journal"])
def test_refuses_incomplete_backups_without_printing_paths_or_values(tmp_path: Path, scenario: str) -> None:
    path = tmp_path / "secret.sqlite"
    if scenario == "invalid":
        path.write_bytes(b"secret")
    elif scenario == "old":
        with closing(sqlite3.connect(path)) as db:
            db.execute("PRAGMA user_version=14")
    elif scenario != "missing":
        _create(path, 6)
        Path(str(path) + scenario).write_bytes(b"secret")
    output = _run(path)
    assert output.returncode == 2 and not output.stdout
    assert "secret" not in output.stderr and "Traceback" not in output.stderr
    if scenario == "missing":
        assert not path.exists()
