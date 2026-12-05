import os
import runpy
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

backup = runpy.run_path(str(Path(__file__).with_name("backup-shape-pilot.py")))["backup"]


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


if __name__ == "__main__":
    unittest.main()
