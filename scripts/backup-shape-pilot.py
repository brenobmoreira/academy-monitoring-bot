"""Create an online SQLite backup; keep the newest seven verified snapshots.

With --files <SHAPE_PHOTOS_DIR> the progress photos are backed up too, into an incremental pool
(<destination>/photos-pool/<user_id>/<photo_id>.<ext>). The files are immutable, so each one is
copied once; every snapshot of the database is the manifest of its generation, and the pool keeps
whatever any of the retained snapshots references.
"""

import argparse
import hashlib
import os
import re
import sqlite3
import sys
import tempfile
from contextlib import closing, suppress
from datetime import UTC, datetime
from pathlib import Path

KEEP = 7
POOL = "photos-pool"
_SNAPSHOT = re.compile(r"journal-[0-9]{8}T[0-9]{12}Z\.sqlite3")
_ID = re.compile(r"[0-9a-f]{32}")
_POOL_FILE = re.compile(r"[0-9a-f]{32}\.(?:jpg|webp)")
_EXTENSIONS = {"image/jpeg": "jpg", "image/webp": "webp"}
_PARTIAL = ".partial-"

Reference = tuple[str, str, str]  # user_id, photo_id, extension
Expected = tuple[int, str]  # bytes, sha256


class BackupFilesError(RuntimeError):
    """The database was backed up, but some photo files are missing or damaged. Counts only."""


def _snapshots(directory: Path) -> list[Path]:
    return sorted(p for p in directory.iterdir() if _SNAPSHOT.fullmatch(p.name) and p.is_file())


def _references(database: Path, *, live: bool = False) -> dict[Reference, Expected]:
    """The photos a database refers to; {} for a schema without the table (before v9).

    A snapshot is read as immutable: it is a finished file, and opening it as a WAL database would
    leave -wal and -shm files beside it. The live database needs its WAL.
    """
    uri = database.resolve().as_uri() + ("?mode=ro" if live else "?mode=ro&immutable=1")
    with closing(sqlite3.connect(uri, uri=True)) as db:
        has = db.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'progress_photos'")
        if has.fetchone() is None:
            return {}
        rows = db.execute("SELECT user_id, id, mime, bytes, sha256 FROM progress_photos").fetchall()
    refs: dict[Reference, Expected] = {}
    for user_id, photo_id, mime, size, sha in rows:
        if not (_ID.fullmatch(str(user_id)) and _ID.fullmatch(str(photo_id))) or mime not in _EXTENSIONS:
            raise ValueError("O banco referencia uma foto com identificador inválido")
        refs[(user_id, photo_id, _EXTENSIONS[mime])] = (int(size), str(sha))
    return refs


def _digest(path: Path) -> tuple[int, str]:
    sha = hashlib.sha256()
    size = 0
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            size += len(block)
            sha.update(block)
    return size, sha.hexdigest()


def _valid(path: Path, expected: Expected) -> bool:
    try:
        return path.is_file() and _digest(path) == expected
    except OSError:
        return False


def _copy(source: Path, target: Path, expected: Expected) -> bool:
    """Copy through a temporary file; the target appears only when size and hash are right."""
    if not _valid(source, expected):
        return False
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    handle, name = tempfile.mkstemp(dir=target.parent, prefix=_PARTIAL)
    temp = Path(name)
    try:
        with os.fdopen(handle, "wb") as out, source.open("rb") as stream:
            for block in iter(lambda: stream.read(1 << 20), b""):
                out.write(block)
            out.flush()
            os.fsync(out.fileno())
        if _digest(temp) != expected:
            return False
        os.replace(temp, target)
        return True
    except OSError:
        return False
    finally:
        temp.unlink(missing_ok=True)


def _ensure(ref: Reference, expected: Expected, files: Path, pool: Path) -> bool:
    """True when the pool holds a valid copy of the photo, copying it from the source if needed."""
    user_id, photo_id, ext = ref
    name = f"{photo_id}.{ext}"
    pooled = pool / user_id / name
    if _valid(pooled, expected):
        return True
    return _copy(files / user_id / name, pooled, expected)


def _drop_deleted_after_snapshot(staging: Path, source: Path, files: Path, pool: Path) -> None:
    """A photo deleted between the snapshot and the copy is not a backup failure: take its row out of
    the snapshot, which then matches the disk. A photo still in the live database stays and is
    reported by the final check."""
    refs = _references(staging)
    missing = [ref for ref, expected in refs.items() if not _ensure(ref, expected, files, pool)]
    if not missing:
        return
    live = _references(source, live=True)
    gone = [ref for ref in missing if ref not in live]
    if gone:
        with closing(sqlite3.connect(staging)) as db:
            db.executemany("DELETE FROM progress_photos WHERE user_id = ? AND id = ?", [r[:2] for r in gone])
            db.commit()


def _verify_and_prune(directory: Path, files: Path) -> int:
    """Every retained snapshot must have its photos in the pool; the rest of the pool goes.

    Returns how many referenced photos are missing or damaged in both the source and the pool.
    """
    pool = directory / POOL
    wanted: dict[Reference, Expected] = {}
    for snapshot in reversed(_snapshots(directory)):  # newest first
        for ref, expected in _references(snapshot).items():
            wanted.setdefault(ref, expected)
    problems = sum(1 for ref, expected in wanted.items() if not _ensure(ref, expected, files, pool))
    keep = {(user_id, f"{photo_id}.{ext}") for user_id, photo_id, ext in wanted}
    if pool.is_dir():
        for user_dir in pool.iterdir():
            if not user_dir.is_dir() or not _ID.fullmatch(user_dir.name):
                continue
            for path in user_dir.iterdir():
                stale = path.name.startswith(_PARTIAL) or (
                    _POOL_FILE.fullmatch(path.name) and (user_dir.name, path.name) not in keep
                )
                if stale and path.is_file():
                    path.unlink()
            with suppress(OSError):
                user_dir.rmdir()  # only if it is empty now
    return problems


def backup(source: Path, directory: Path, files: Path | None = None) -> Path:
    if files is not None and not files.is_dir():
        raise ValueError("--files precisa apontar para o diretório das fotos")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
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
            tables = {
                row[0]
                for row in dst.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
            }
            if "users" in tables:
                dst.execute("SELECT COUNT(*) FROM users").fetchone()
            elif "account" in tables:
                if not dst.execute("SELECT 1 FROM account WHERE singleton = 1").fetchone():
                    raise ValueError("O banco não contém uma conta do piloto")
            else:
                raise ValueError("O banco não contém schema válido do piloto (account ou users)")
        if files is not None:
            _drop_deleted_after_snapshot(staging, source, files, directory / POOL)
        os.link(staging, final)
    finally:
        staging.unlink(missing_ok=True)

    for obsolete in _snapshots(directory)[:-KEEP]:
        obsolete.unlink()
    if files is not None:
        problems = _verify_and_prune(directory, files)
        if problems:
            raise BackupFilesError(
                f"{final}: {problems} foto(s) referenciada(s) por snapshots retidos estão ausentes ou "
                "danificadas na origem e no pool; o snapshot do banco foi gravado mesmo assim"
            )
    return final


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--files", type=Path, default=None, help="SHAPE_PHOTOS_DIR: back up the photos too")
    args = parser.parse_args()
    try:
        print(backup(args.source, args.directory, args.files))
    except BackupFilesError as exc:
        print(exc, file=sys.stderr)
        raise SystemExit(1) from None
