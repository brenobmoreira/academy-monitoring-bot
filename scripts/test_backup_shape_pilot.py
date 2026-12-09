import hashlib
import importlib.util
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

SCRIPT = Path(__file__).with_name("backup-shape-pilot.py")
_SPEC = importlib.util.spec_from_file_location("backup_shape_pilot", SCRIPT)
assert _SPEC is not None and _SPEC.loader is not None
MODULE = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(MODULE)  # a real module: the tests patch its helpers
backup = MODULE.backup
BackupFilesError = MODULE.BackupFilesError
USER = "1" * 32
OTHER = "2" * 32


class BackupTest(unittest.TestCase):
    def test_snapshot_of_active_wal_and_retention(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "journal"
            dest = Path(tmp) / "backups"
            dest.mkdir()
            unrelated = dest / "manual.sqlite3"
            unrelated.touch()
            with closing(sqlite3.connect(source)) as db:
                db.execute("PRAGMA journal_mode=WAL")
                db.execute("CREATE TABLE account(singleton INTEGER)")
                db.execute("INSERT INTO account VALUES (1)")
                db.commit()
                paths = [backup(source, dest) for _ in range(8)]
                with closing(sqlite3.connect(paths[-1])) as restored:
                    self.assertEqual(restored.execute("SELECT * FROM account").fetchall(), [(1,)])
            self.assertEqual(sorted(dest.glob("journal-*")), paths[1:])
            self.assertTrue(unrelated.is_file())
            if os.name == "posix":
                self.assertEqual(paths[-1].stat().st_mode & 0o777, 0o600)

    def test_bad_source_preserves_existing_snapshots(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "backups"
            dest.mkdir()
            existing = dest / "journal-20261202T010101123456Z.sqlite3"
            existing.touch()
            source = Path(tmp) / "journal"
            with self.assertRaises(sqlite3.Error):
                backup(source, dest)
            self.assertFalse(source.exists())
            source.write_bytes(b"invalid")
            with self.assertRaises(sqlite3.Error):
                backup(source, dest)
            self.assertEqual(list(dest.iterdir()), [existing])

    def test_idle_wal_journal_after_last_connection_closes(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "journal.sqlite3"
            with closing(sqlite3.connect(source)) as db:
                db.execute("PRAGMA journal_mode=WAL")
                db.execute("CREATE TABLE account(singleton INTEGER)")
                db.execute("INSERT INTO account VALUES (1)")
                db.commit()
            self.assertFalse(Path(str(source) + "-shm").exists())
            snapshot = backup(source, Path(tmp) / "backups")
            with closing(sqlite3.connect(snapshot)) as db:
                self.assertEqual(db.execute("SELECT singleton FROM account").fetchall(), [(1,)])

    def test_snapshot_of_multiuser_schema_empty_and_populated(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "multiuser.sqlite3"
            dest = Path(tmp) / "backups"
            with closing(sqlite3.connect(source)) as db:
                db.execute("PRAGMA journal_mode=WAL")
                db.execute("CREATE TABLE users(id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL)")
                db.commit()
                # Empty users table is valid in multi-user schema
                snap1 = backup(source, dest)
                with closing(sqlite3.connect(snap1)) as restored:
                    self.assertEqual(restored.execute("SELECT COUNT(*) FROM users").fetchone(), (0,))
                # Populated users table
                db.execute("INSERT INTO users VALUES ('u1', 'luan')")
                db.commit()
                snap2 = backup(source, dest)
                with closing(sqlite3.connect(snap2)) as restored:
                    self.assertEqual(restored.execute("SELECT slug FROM users").fetchall(), [("luan",)])

    def test_unknown_schema_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "other.sqlite3"
            dest = Path(tmp) / "backups"
            with closing(sqlite3.connect(source)) as db:
                db.execute("CREATE TABLE unrelated(x INTEGER)")
                db.commit()
            with self.assertRaises(ValueError):
                backup(source, dest)


def _photo_db(path: Path, photos: dict[tuple[str, str, str], bytes]) -> None:
    """A multi-user database whose progress_photos rows describe `photos` (user, id, ext) -> bytes."""
    with closing(sqlite3.connect(path)) as db:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("CREATE TABLE users(id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL)")
        db.execute(
            "CREATE TABLE progress_photos(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, mime TEXT NOT NULL,"
            " bytes INTEGER NOT NULL, sha256 TEXT NOT NULL)"
        )
        for user in {u for u, _, _ in photos}:
            db.execute("INSERT INTO users VALUES (?, ?)", (user, f"u{user[:1]}"))
        for (user, photo_id, ext), data in photos.items():
            mime = "image/jpeg" if ext == "jpg" else "image/webp"
            db.execute(
                "INSERT INTO progress_photos VALUES (?, ?, ?, ?, ?)",
                (photo_id, user, mime, len(data), hashlib.sha256(data).hexdigest()),
            )
        db.commit()


def _write_files(root: Path, photos: dict[tuple[str, str, str], bytes]) -> None:
    for (user, photo_id, ext), data in photos.items():
        path = root / user / f"{photo_id}.{ext}"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)


def _forget(db_path: Path, photo_id: str) -> None:
    with closing(sqlite3.connect(db_path)) as db:
        db.execute("DELETE FROM progress_photos WHERE id = ?", (photo_id,))
        db.commit()


def _pool(dest: Path) -> dict[str, bytes]:
    return {
        f"{p.parent.name}/{p.name}": p.read_bytes()
        for p in sorted((dest / "photos-pool").rglob("*"))
        if p.is_file()
    }


A = "a" * 32
B = "b" * 32
C = "c" * 32
PHOTOS = {
    (USER, A, "jpg"): b"jpeg-bytes-a" * 50,
    (USER, B, "webp"): b"webp-bytes-b" * 70,
    (OTHER, C, "jpg"): b"c" * 33,
}


class PhotoPoolTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name)
        self.db = self.root / "shape.sqlite3"
        self.files = self.root / "photos"
        self.dest = self.root / "backups"
        self.files.mkdir()
        _photo_db(self.db, PHOTOS)
        _write_files(self.files, PHOTOS)

    def expected_pool(self, photos=PHOTOS):
        return {f"{u}/{i}.{e}": d for (u, i, e), d in photos.items()}

    def test_files_are_copied_into_the_pool_next_to_the_snapshot(self):
        snapshot = backup(self.db, self.dest, self.files)
        self.assertEqual(_pool(self.dest), self.expected_pool())
        with closing(sqlite3.connect(snapshot)) as restored:
            self.assertEqual(restored.execute("SELECT COUNT(*) FROM progress_photos").fetchone(), (3,))
        self.assertEqual(sorted(p.name for p in self.dest.iterdir()), sorted(["photos-pool", snapshot.name]))
        self.assertEqual([p for p in (self.dest / "photos-pool").rglob(".partial-*")], [])
        if os.name == "posix":
            for path in (self.dest / "photos-pool").rglob("*"):
                self.assertEqual(path.stat().st_mode & 0o777, 0o700 if path.is_dir() else 0o600)

    def test_without_files_nothing_is_pooled(self):
        backup(self.db, self.dest)
        self.assertFalse((self.dest / "photos-pool").exists())

    def test_each_file_is_copied_only_once(self):
        backup(self.db, self.dest, self.files)
        before = {p: p.stat().st_ino for p in (self.dest / "photos-pool").rglob("*") if p.is_file()}
        copies = []
        original = MODULE._copy
        MODULE._copy = lambda *a, **k: copies.append(a) or original(*a, **k)
        self.addCleanup(setattr, MODULE, "_copy", original)
        for _ in range(3):
            backup(self.db, self.dest, self.files)
        self.assertEqual(copies, [])
        after = {p: p.stat().st_ino for p in (self.dest / "photos-pool").rglob("*") if p.is_file()}
        self.assertEqual(before, after)
        # A new photo is the only thing copied.
        new = {(USER, "d" * 32, "jpg"): b"new-photo"}
        _write_files(self.files, new)
        _photo_db(self.root / "second.sqlite3", {**PHOTOS, **new})
        backup(self.root / "second.sqlite3", self.dest, self.files)
        self.assertEqual([Path(a[1]).name for a in copies], [f"{'d' * 32}.jpg"])

    def test_pool_is_pruned_only_after_every_retained_snapshot_stops_referencing_a_photo(self):
        backup(self.db, self.dest, self.files)
        # The user deletes photo A: row and file go.
        _forget(self.db, A)
        (self.files / USER / f"{A}.jpg").unlink()
        expected = self.expected_pool()
        for run in range(6):  # snapshots 2..7: the first one still references A
            backup(self.db, self.dest, self.files)
            self.assertEqual(_pool(self.dest), expected, f"run {run}")
        self.assertEqual(len(list(self.dest.glob("journal-*"))), 7)
        backup(self.db, self.dest, self.files)  # the 8th rotates the first snapshot out
        del expected[f"{USER}/{A}.jpg"]
        self.assertEqual(_pool(self.dest), expected)
        self.assertEqual(len(list(self.dest.glob("journal-*"))), 7)

    def test_empty_user_folders_leave_the_pool(self):
        backup(self.db, self.dest, self.files)
        _forget(self.db, C)
        shutil.rmtree(self.files / OTHER)
        for _ in range(8):
            backup(self.db, self.dest, self.files)
        self.assertFalse((self.dest / "photos-pool" / OTHER).exists())

    def test_a_photo_missing_from_source_and_pool_fails_but_keeps_the_database_snapshot(self):
        (self.files / USER / f"{A}.jpg").unlink()
        with self.assertRaises(BackupFilesError) as caught:
            backup(self.db, self.dest, self.files)
        self.assertIn("1 foto", str(caught.exception))
        self.assertNotIn(A, str(caught.exception))  # counts only
        (snapshot,) = self.dest.glob("journal-*")
        with closing(sqlite3.connect(snapshot)) as restored:
            self.assertEqual(restored.execute("SELECT COUNT(*) FROM users").fetchone(), (2,))
        self.assertEqual(len(_pool(self.dest)), 2)  # the others were still backed up

    def test_a_photo_in_the_pool_survives_the_loss_of_the_source(self):
        backup(self.db, self.dest, self.files)
        shutil.rmtree(self.files)
        self.files.mkdir()
        backup(self.db, self.dest, self.files)  # the pool already has everything: no error
        self.assertEqual(_pool(self.dest), self.expected_pool())

    def test_size_and_content_are_checked_against_the_table(self):
        path = self.files / USER / f"{A}.jpg"
        path.write_bytes(path.read_bytes()[:-1])  # truncated
        with self.assertRaises(BackupFilesError):
            backup(self.db, self.dest, self.files)
        self.assertNotIn(f"{USER}/{A}.jpg", _pool(self.dest))  # nothing damaged is pooled
        path.write_bytes(PHOTOS[(USER, A, "jpg")][::-1])  # same size, other bytes
        with self.assertRaises(BackupFilesError):
            backup(self.db, self.dest, self.files)
        self.assertNotIn(f"{USER}/{A}.jpg", _pool(self.dest))

    def test_a_damaged_pool_copy_is_replaced_from_the_source_or_reported(self):
        backup(self.db, self.dest, self.files)
        pooled = self.dest / "photos-pool" / USER / f"{B}.webp"
        data = pooled.read_bytes()
        pooled.write_bytes(data[::-1])  # bit rot in the pool
        backup(self.db, self.dest, self.files)
        self.assertEqual(pooled.read_bytes(), data)  # healed from the good source
        pooled.write_bytes(data[::-1])
        (self.files / USER / f"{B}.webp").unlink()  # nothing good left anywhere
        with self.assertRaises(BackupFilesError):
            backup(self.db, self.dest, self.files)

    def test_a_photo_deleted_between_snapshot_and_copy_is_not_a_failure(self):
        staging = self.root / "staging.sqlite3"
        shutil.copy(self.db, staging)
        _forget(self.db, A)  # the live database no longer has it...
        (self.files / USER / f"{A}.jpg").unlink()  # ...and neither does the disk
        MODULE._drop_deleted_after_snapshot(staging, self.db, self.files, self.dest / "photos-pool")
        with closing(sqlite3.connect(staging)) as db:
            self.assertEqual(sorted(r[0] for r in db.execute("SELECT id FROM progress_photos")), [B, C])
        # But a photo the live database still lists, with no file, stays in the snapshot to be reported.
        staging2 = self.root / "staging2.sqlite3"
        shutil.copy(self.db, staging2)
        (self.files / USER / f"{B}.webp").unlink()
        MODULE._drop_deleted_after_snapshot(staging2, self.db, self.files, self.dest / "photos-pool")
        with closing(sqlite3.connect(staging2)) as db:
            self.assertEqual(sorted(r[0] for r in db.execute("SELECT id FROM progress_photos")), [B, C])

    def test_a_snapshot_that_references_a_missing_file_is_reported_on_later_runs_until_it_rotates_out(self):
        (self.files / USER / f"{A}.jpg").unlink()
        with self.assertRaises(BackupFilesError):
            backup(self.db, self.dest, self.files)
        _forget(self.db, A)  # the user deleted the photo whose file was already gone
        with self.assertRaises(BackupFilesError):
            backup(self.db, self.dest, self.files)  # the first snapshot still refers to it
        for _ in range(5):
            with self.assertRaises(BackupFilesError):
                backup(self.db, self.dest, self.files)
        backup(self.db, self.dest, self.files)  # the 8th run: the faulty snapshot is gone

    def test_full_restore_from_snapshot_and_pool(self):
        snapshot = backup(self.db, self.dest, self.files)
        restored_db = self.root / "restored" / "shape.sqlite3"
        restored_files = self.root / "restored" / "photos"
        restored_db.parent.mkdir()
        shutil.copy(snapshot, restored_db)
        shutil.copytree(self.dest / "photos-pool", restored_files)
        with closing(sqlite3.connect(restored_db)) as db:
            rows = db.execute("SELECT user_id, id, mime, bytes, sha256 FROM progress_photos").fetchall()
        self.assertEqual(len(rows), 3)
        for user, photo_id, mime, size, sha in rows:
            data = (
                restored_files / user / f"{photo_id}.{'jpg' if mime == 'image/jpeg' else 'webp'}"
            ).read_bytes()
            self.assertEqual((len(data), hashlib.sha256(data).hexdigest()), (size, sha))

    def test_a_database_without_photos_table_and_bad_inputs(self):
        legacy = self.root / "legacy.sqlite3"
        with closing(sqlite3.connect(legacy)) as db:
            db.execute("CREATE TABLE users(id TEXT PRIMARY KEY)")
            db.commit()
        backup(legacy, self.dest, self.files)  # a schema from before the photos: nothing to pool
        self.assertEqual(_pool(self.dest), {})
        with self.assertRaises(ValueError):
            backup(self.db, self.dest, self.root / "no-such-dir")
        bad = self.root / "bad.sqlite3"
        _photo_db(bad, {("../x", A, "jpg"): b"x"})
        with self.assertRaises(ValueError):
            backup(bad, self.root / "other-dest", self.files)

    def test_command_line_exit_code(self):
        run = lambda *args: subprocess.run(  # noqa: E731
            [sys.executable, "-X", "utf8", str(SCRIPT), str(self.db), str(self.dest), *args],
            capture_output=True,
            env={**os.environ, "PYTHONIOENCODING": "utf-8"},
            encoding="utf-8",
            text=True,
        )
        ok = run("--files", str(self.files))
        self.assertEqual(ok.returncode, 0, ok.stderr)
        (self.files / USER / f"{B}.webp").unlink()
        shutil.rmtree(self.dest / "photos-pool")
        failed = run("--files", str(self.files))
        self.assertEqual(failed.returncode, 1)
        self.assertIn("foto", failed.stderr)
        self.assertNotIn(B, failed.stderr + failed.stdout)


if __name__ == "__main__":
    unittest.main()
