"""Create an online SQLite backup; keep the newest seven verified snapshots."""

import argparse
import os
import re
import sqlite3
import tempfile
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path


def backup(source: Path, directory: Path) -> Path:
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    final = directory / f"journal-{stamp}.sqlite3"
    with tempfile.NamedTemporaryFile(dir=directory, prefix=".partial-", delete=False) as tmp:
        staging = Path(tmp.name)
    try:
        with (
            closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as src,
            closing(sqlite3.connect(staging)) as dst,
        ):
            src.backup(dst)
            if dst.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("Falha na verificação de integridade do backup")
            if not dst.execute("SELECT 1 FROM account WHERE singleton = 1").fetchone():
                raise ValueError("O banco não contém uma conta do piloto")
        os.link(staging, final)
    finally:
        staging.unlink(missing_ok=True)

    snapshots = sorted(
        p for p in directory.iterdir()
        if re.fullmatch(r"journal-[0-9]{8}T[0-9]{12}Z\.sqlite3", p.name) and p.is_file()
    )
    for obsolete in snapshots[:-7]:
        obsolete.unlink()
    return final


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    print(backup(args.source, args.directory))
