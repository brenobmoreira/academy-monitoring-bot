"""Progress photos: private files on disk, metadata in SQLite (spec bloco 3, section 2).

A body photo is the most sensitive thing Shape holds, so the rules live in one place:

- the files sit in SHAPE_PHOTOS_DIR, never under the web root or the repository;
- every path is built from two ids that match ``[0-9a-f]{32}``; no name comes from the client;
- metadata (EXIF, GPS, XMP, comments) is stripped here even though the app already redraws the photo;
- a file and its row change together under SQLite's write lock;
- nothing here logs bytes, dates, angles or photo ids. Callers must not either, and must not log an
  OSError message from this module: it carries the path.

Stdlib only.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import shutil
import sqlite3
import tempfile
import time
from contextlib import suppress
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from agent.logs import describe
from agent.storage.sqlite_store import SqliteShapeStore

log = logging.getLogger(__name__)

PUBLIC_ROOT = "/srv/shape"  # Caddy serves /srv/shape/current to anyone.

MAX_BYTES = 700 * 1024
MAX_SIDE = 1600
MAX_PHOTOS = 300
MAX_TOTAL_BYTES = 150 * 1024 * 1024
UPLOADS_PER_DAY = 30
UPLOAD_WINDOW = 24 * 60 * 60
MIN_FREE_BYTES = 2 * 1024**3
ORPHAN_AGE_S = 60 * 60
WEIGHT_WINDOW_DAYS = 14
ANGLES = ("frente", "lado", "costas")
EXTENSIONS = {"image/jpeg": "jpg", "image/webp": "webp"}

ID_RE = re.compile(r"[0-9a-f]{32}")
_FILE_RE = re.compile(r"[0-9a-f]{32}\.(?:jpg|webp)")
_PARTIAL = ".partial-"


class ProgressPhotoError(Exception):
    """A refusal with the HTTP status and the closed code the API answers with."""

    def __init__(self, status_code: int, code: str) -> None:
        super().__init__(code)
        self.status_code = status_code
        self.code = code


class PhotoDirError(Exception):
    """Why SHAPE_PHOTOS_DIR cannot be used; the message is a closed reason code."""


# ---- Image validation and metadata stripping ---------------------------------------------------


@dataclass(frozen=True)
class CleanImage:
    data: bytes
    width: int
    height: int


def _invalid() -> ProgressPhotoError:
    return ProgressPhotoError(400, "invalid_image")


def sniff(data: bytes) -> str | None:
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def sanitize_image(data: bytes, mime: str) -> CleanImage:
    """Check the bytes against *mime* and return them without metadata.

    415 when the magic bytes are not the declared type; 400 when the structure is malformed or the
    longer side is above MAX_SIDE.
    """
    if mime not in EXTENSIONS or sniff(data) != mime:
        raise ProgressPhotoError(415, "unsupported_format")
    image = _clean_jpeg(data) if mime == "image/jpeg" else _clean_webp(data)
    if max(image.width, image.height) > MAX_SIDE:
        raise ProgressPhotoError(400, "dimensions")
    return image


# Frame headers: SOF0..SOF15 without DHT (C4), the reserved JPG (C8) and DAC (CC).
_JPEG_SOF = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}
_JPEG_TABLES = frozenset({0xDB, 0xC4, 0xCC, 0xDD})  # DQT, DHT, DAC, DRI


def _scan_end(data: bytes, pos: int) -> int:
    """Index of the marker that ends the entropy-coded data starting at *pos*."""
    while True:
        pos = data.find(0xFF, pos)
        if pos < 0 or pos + 1 >= len(data):
            raise _invalid()
        following = data[pos + 1]
        if following == 0x00 or 0xD0 <= following <= 0xD7:  # stuffed byte or restart marker
            pos += 2
        elif following == 0xFF:  # fill byte
            pos += 1
        else:
            return pos


def _clean_jpeg(data: bytes) -> CleanImage:
    """Rebuild the file from the segments a decoder needs.

    APP1-APP15 and COM go, APP0 survives only as a JFIF header without thumbnail, unknown markers
    are refused and whatever follows EOI (motion photos, appended previews) is dropped.
    """
    size = len(data)
    out = bytearray(b"\xff\xd8")
    pos = 2
    dims: tuple[int, int] | None = None
    scanned = False
    while True:
        if pos >= size or data[pos] != 0xFF:
            raise _invalid()
        while pos < size and data[pos] == 0xFF:
            pos += 1
        if pos >= size:
            raise _invalid()
        marker = data[pos]
        pos += 1
        if marker == 0xD9:  # EOI
            if dims is None or not scanned:
                raise _invalid()
            out += b"\xff\xd9"
            return CleanImage(bytes(out), *dims)
        length = int.from_bytes(data[pos : pos + 2], "big")
        if length < 2 or pos + length > size:
            raise _invalid()
        body = data[pos : pos + length]
        payload = body[2:]
        pos += length
        if marker == 0xE0:
            if payload.startswith(b"JFIF\x00") and len(payload) >= 14:
                out += b"\xff\xe0\x00\x10" + payload[:12] + b"\x00\x00"
            continue
        if 0xE1 <= marker <= 0xEF or marker == 0xFE:
            continue
        if marker in _JPEG_SOF:
            if dims is not None or len(payload) < 6 or payload[5] == 0:
                raise _invalid()
            if len(payload) != 6 + 3 * payload[5]:
                raise _invalid()
            height = int.from_bytes(payload[1:3], "big")
            width = int.from_bytes(payload[3:5], "big")
            if not width or not height:
                raise _invalid()
            dims = (width, height)
        elif marker == 0xDA:  # SOS: header, then the bitstream up to the next marker
            if dims is None:
                raise _invalid()
            end = _scan_end(data, pos)
            out += b"\xff\xda" + body + data[pos:end]
            pos = end
            scanned = True
            continue
        elif marker not in _JPEG_TABLES:
            raise _invalid()
        out += bytes((0xFF, marker)) + body


# EXIF, "XMP " and anything unknown are left behind.
_WEBP_KEEP = frozenset({b"VP8X", b"ICCP", b"ALPH", b"VP8 ", b"VP8L"})
_VP8X_ANIMATION = 0x02
_VP8X_XMP = 0x04
_VP8X_EXIF = 0x08


def _webp_chunks(data: bytes) -> list[tuple[bytes, bytes]]:
    end = 8 + int.from_bytes(data[4:8], "little")
    if end < 12 or end > len(data):
        raise _invalid()
    chunks: list[tuple[bytes, bytes]] = []
    pos = 12
    while pos < end:
        if pos + 8 > end:
            raise _invalid()
        length = int.from_bytes(data[pos + 4 : pos + 8], "little")
        total = 8 + length + (length & 1)
        if pos + total > end:
            raise _invalid()
        chunks.append((data[pos : pos + 4], data[pos + 8 : pos + 8 + length]))
        pos += total
    return chunks


def _webp_frame_size(fourcc: bytes, payload: bytes) -> tuple[int, int]:
    if fourcc == b"VP8 ":
        if len(payload) < 10 or payload[0] & 1 or payload[3:6] != b"\x9d\x01\x2a":
            raise _invalid()
        width = int.from_bytes(payload[6:8], "little") & 0x3FFF
        height = int.from_bytes(payload[8:10], "little") & 0x3FFF
    else:
        if len(payload) < 5 or payload[0] != 0x2F:
            raise _invalid()
        bits = int.from_bytes(payload[1:5], "little")
        if bits >> 29:  # version
            raise _invalid()
        width = (bits & 0x3FFF) + 1
        height = ((bits >> 14) & 0x3FFF) + 1
    if not width or not height:
        raise _invalid()
    return width, height


def _clean_webp(data: bytes) -> CleanImage:
    """Still images only: one VP8/VP8L frame, optionally behind a VP8X header."""
    chunks = _webp_chunks(data)
    names = [fourcc for fourcc, _ in chunks]
    frames = [(fourcc, payload) for fourcc, payload in chunks if fourcc in (b"VP8 ", b"VP8L")]
    if len(frames) != 1 or b"ANIM" in names or b"ANMF" in names:
        raise _invalid()
    width, height = _webp_frame_size(*frames[0])
    extended = b"VP8X" in names
    if extended:
        header = chunks[0][1]
        if names[0] != b"VP8X" or names.count(b"VP8X") != 1 or len(header) != 10:
            raise _invalid()
        canvas = (
            int.from_bytes(header[4:7], "little") + 1,
            int.from_bytes(header[7:10], "little") + 1,
        )
        if header[0] & _VP8X_ANIMATION or canvas != (width, height):
            raise _invalid()
    elif names[0] not in (b"VP8 ", b"VP8L"):
        raise _invalid()

    body = bytearray()
    for fourcc, payload in chunks:
        if fourcc not in _WEBP_KEEP or (not extended and fourcc != frames[0][0]):
            continue
        if fourcc == b"VP8X":
            payload = bytes((payload[0] & ~(_VP8X_EXIF | _VP8X_XMP) & 0xFF,)) + payload[1:]
        body += fourcc + len(payload).to_bytes(4, "little") + payload + b"\x00" * (len(payload) & 1)
    riff = b"RIFF" + (4 + len(body)).to_bytes(4, "little") + b"WEBP" + bytes(body)
    return CleanImage(riff, width, height)


# ---- Files -------------------------------------------------------------------------------------


def _repository_root() -> Path | None:
    for parent in Path(__file__).resolve().parents:
        if (parent / ".git").exists() or (parent / "services" / "agent" / "pyproject.toml").is_file():
            return parent
    return None


def _check_location(path: Path) -> None:
    """Refuse a directory inside (or around) the web root or the repository."""
    target = Path(os.path.normcase(path))
    for root, reason in ((PUBLIC_ROOT, "public_path"), (_repository_root(), "repository_path")):
        if root is None:
            continue
        forbidden = Path(os.path.normcase(os.path.realpath(root)))
        # An ancestor is refused too: this module sets the directory to 0700.
        if target.is_relative_to(forbidden) or forbidden.is_relative_to(target):
            raise PhotoDirError(reason)


class PhotoStorage:
    """``<root>/<user_id>/<photo_id>.<ext>``, directories 0700 and files 0600."""

    def __init__(self, root: Path) -> None:
        self.root = root

    @classmethod
    def open(cls, raw: str, *, create: bool = True) -> PhotoStorage:
        """Resolve symlinks, check the location and prove the directory is writable."""
        try:
            path = Path(os.path.realpath(raw))
            _check_location(path)
            if not Path(raw).is_absolute():
                raise PhotoDirError("relative_path")
            if create:
                path.mkdir(mode=0o700, parents=True, exist_ok=True)
            if not path.is_dir():
                raise PhotoDirError("missing")
            os.chmod(path, 0o700)
            with tempfile.NamedTemporaryFile(dir=path, prefix=_PARTIAL):
                pass
        except (OSError, ValueError):
            raise PhotoDirError("not_writable") from None
        return cls(path)

    def user_dir(self, user_id: str) -> Path:
        if ID_RE.fullmatch(user_id) is None:
            raise ValueError("invalid user id")
        return self.root / user_id

    def path(self, user_id: str, photo_id: str, mime: str) -> Path:
        if ID_RE.fullmatch(photo_id) is None:
            raise ValueError("invalid photo id")
        return self.user_dir(user_id) / f"{photo_id}.{EXTENSIONS[mime]}"

    def free_bytes(self) -> int:
        return shutil.disk_usage(self.root).free

    def write_temp(self, user_id: str, data: bytes) -> Path:
        """A durable 0600 temporary file next to its final place."""
        directory = self.user_dir(user_id)
        directory.mkdir(mode=0o700, exist_ok=True)
        os.chmod(directory, 0o700)
        handle, name = tempfile.mkstemp(dir=directory, prefix=_PARTIAL)
        temp = Path(name)
        try:
            with os.fdopen(handle, "wb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
        except BaseException:
            temp.unlink(missing_ok=True)
            raise
        return temp

    def place(self, temp: Path, user_id: str, photo_id: str, mime: str) -> None:
        final = self.path(user_id, photo_id, mime)
        os.replace(temp, final)
        os.chmod(final, 0o600)
        _sync_directory(final.parent)

    def read(self, user_id: str, photo_id: str, mime: str) -> bytes:
        return self.path(user_id, photo_id, mime).read_bytes()

    def exists(self, user_id: str, photo_id: str, mime: str) -> bool:
        return self.path(user_id, photo_id, mime).is_file()

    def remove(self, user_id: str, photo_id: str, mime: str) -> None:
        """Gone is gone; any other failure raises."""
        self.path(user_id, photo_id, mime).unlink(missing_ok=True)

    def files_of(self, user_id: str) -> list[Path]:
        """Photos and temporaries this module wrote for one account; other names are not ours."""
        directory = self.user_dir(user_id)
        try:
            entries = list(directory.iterdir())
        except FileNotFoundError:
            return []
        return [p for p in entries if p.name.startswith(_PARTIAL) or _FILE_RE.fullmatch(p.name)]


def _sync_directory(path: Path) -> None:
    if os.name != "posix":
        return
    handle = os.open(path, os.O_RDONLY)
    try:
        os.fsync(handle)
    finally:
        os.close(handle)


# ---- Operations (file and row together) --------------------------------------------------------


def _row(db: sqlite3.Connection, photo_id: str) -> sqlite3.Row | None:
    return db.execute(
        "SELECT id, user_id, angle, taken_date, mime, width, height, sha256 "
        "FROM progress_photos WHERE id = ?",
        (photo_id,),
    ).fetchone()


def _weight_near(db: sqlite3.Connection, user_id: str, taken_date: str) -> dict[str, Any] | None:
    """Closest check-in weight within 14 days; on a tie, the earlier one. Never stored."""
    day = date.fromisoformat(taken_date)
    span = timedelta(days=WEIGHT_WINDOW_DAYS)
    row = db.execute(
        """
        SELECT checkin_date, weight_kg FROM body_checkins
        WHERE user_id = ? AND weight_kg IS NOT NULL AND checkin_date BETWEEN ? AND ?
        ORDER BY ABS(julianday(checkin_date) - julianday(?)), checkin_date LIMIT 1
        """,
        (user_id, (day - span).isoformat(), (day + span).isoformat(), taken_date),
    ).fetchone()
    return None if row is None else {"kg": row["weight_kg"], "date": row["checkin_date"]}


def _view(db: sqlite3.Connection, user_id: str, row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "angle": row["angle"],
        "date": row["taken_date"],
        "width": row["width"],
        "height": row["height"],
        "weight": _weight_near(db, user_id, row["taken_date"]),
    }


def _usage(db: sqlite3.Connection, user_id: str) -> tuple[int, int]:
    row = db.execute(
        "SELECT COUNT(*), COALESCE(SUM(bytes), 0) FROM progress_photos WHERE user_id = ?", (user_id,)
    ).fetchone()
    return int(row[0]), int(row[1])


def _require_same(row: sqlite3.Row, user_id: str, digest: str) -> None:
    if row["user_id"] != user_id or row["sha256"] != digest:
        raise ProgressPhotoError(409, "id_conflict")


def save_photo(
    store: SqliteShapeStore,
    storage: PhotoStorage,
    user_id: str,
    *,
    photo_id: str,
    angle: str,
    taken_date: str,
    mime: str,
    data: bytes,
) -> dict[str, Any]:
    """Idempotent by id: the same stored bytes answer again, different ones are a conflict.

    Only a new photo counts against the daily limit. The temporary file is written and synced first;
    the rename and the INSERT happen under the write lock, so two requests for one id cannot undo
    each other.
    """
    image = sanitize_image(data, mime)
    digest = hashlib.sha256(image.data).hexdigest()
    with store.connect() as db:
        existing = _row(db, photo_id)
        if existing is not None:
            _require_same(existing, user_id, digest)
            if storage.exists(user_id, photo_id, existing["mime"]):
                return _view(db, user_id, existing)
    if existing is None and not store.check_rate_limit(
        f"photo_up:{user_id}", window=UPLOAD_WINDOW, limit=UPLOADS_PER_DAY
    ):
        raise ProgressPhotoError(429, "rate_limited")
    if storage.free_bytes() < MIN_FREE_BYTES:
        raise ProgressPhotoError(507, "storage_full")

    temp = storage.write_temp(user_id, image.data)
    try:
        with store.connect(write=True) as db:
            row = _row(db, photo_id)
            if row is not None:
                _require_same(row, user_id, digest)
                storage.place(temp, user_id, photo_id, row["mime"])  # the file had gone missing
                return _view(db, user_id, row)
            count, total = _usage(db, user_id)
            if count >= MAX_PHOTOS or total + len(image.data) > MAX_TOTAL_BYTES:
                raise ProgressPhotoError(409, "quota")
            storage.place(temp, user_id, photo_id, mime)
            try:
                db.execute(
                    """
                    INSERT INTO progress_photos
                        (id, user_id, angle, taken_date, mime, bytes, width, height, sha256, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        photo_id,
                        user_id,
                        angle,
                        taken_date,
                        mime,
                        len(image.data),
                        image.width,
                        image.height,
                        digest,
                        int(time.time()),
                    ),
                )
                saved = _row(db, photo_id)
                if saved is None:
                    raise sqlite3.DatabaseError("progress photo row missing after insert")
                view = _view(db, user_id, saved)
                db.execute("COMMIT")
            except BaseException:
                storage.remove(user_id, photo_id, mime)
                raise
            return view
    finally:
        temp.unlink(missing_ok=True)


def list_photos(store: SqliteShapeStore, user_id: str) -> dict[str, Any]:
    with store.connect() as db:
        rows = db.execute(
            "SELECT id, angle, taken_date, width, height FROM progress_photos WHERE user_id = ? "
            "ORDER BY taken_date DESC, created_at DESC, id",
            (user_id,),
        ).fetchall()
        count, total = _usage(db, user_id)
        return {
            "photos": [_view(db, user_id, row) for row in rows],
            "quota": {"count": count, "bytes": total, "maxCount": MAX_PHOTOS, "maxBytes": MAX_TOTAL_BYTES},
        }


def read_photo(
    store: SqliteShapeStore, storage: PhotoStorage, user_id: str, photo_id: str
) -> tuple[bytes, str]:
    """Another account's photo, an unknown id and a row without file are the same 404."""
    with store.connect() as db:
        row = db.execute(
            "SELECT mime FROM progress_photos WHERE id = ? AND user_id = ?", (photo_id, user_id)
        ).fetchone()
    if row is not None:
        with suppress(FileNotFoundError):
            return storage.read(user_id, photo_id, row["mime"]), row["mime"]
    raise ProgressPhotoError(404, "not_found")


def delete_photo(store: SqliteShapeStore, storage: PhotoStorage, user_id: str, photo_id: str) -> None:
    """File first, row second: if the unlink fails the row stays, so the delete can be retried."""
    with store.connect(write=True) as db:
        row = db.execute(
            "SELECT mime FROM progress_photos WHERE id = ? AND user_id = ?", (photo_id, user_id)
        ).fetchone()
        if row is None:
            raise ProgressPhotoError(404, "not_found")
        storage.remove(user_id, photo_id, row["mime"])
        db.execute("DELETE FROM progress_photos WHERE id = ? AND user_id = ?", (photo_id, user_id))


@dataclass(frozen=True)
class Purge:
    photos: int  # rows removed
    files: int  # files unlinked, orphans and temporaries included
    failed: int  # files that could not be unlinked; their rows are kept


def delete_all_photos(store: SqliteShapeStore, storage: PhotoStorage, user_id: str) -> Purge:
    with store.connect(write=True) as db:
        removed = failed = 0
        stuck: set[str] = set()
        for path in storage.files_of(user_id):
            try:
                path.unlink()
                removed += 1
            except FileNotFoundError:
                pass
            except OSError:
                failed += 1
                stuck.add(path.name)
        gone = [
            (row["id"], user_id)
            for row in db.execute("SELECT id, mime FROM progress_photos WHERE user_id = ?", (user_id,))
            if f"{row['id']}.{EXTENSIONS[row['mime']]}" not in stuck
        ]
        db.executemany("DELETE FROM progress_photos WHERE id = ? AND user_id = ?", gone)
    if not failed:
        with suppress(OSError):
            storage.user_dir(user_id).rmdir()
    return Purge(len(gone), removed, failed)


def sweep_orphans(store: SqliteShapeStore, storage: PhotoStorage, *, now: float | None = None) -> int:
    """Remove temporaries and files without a row that are more than an hour old.

    Only inside the directory of an account that exists: pointing the service at an empty or wrong
    database must not erase everybody's photos.
    """
    cutoff = (time.time() if now is None else now) - ORPHAN_AGE_S
    removed = 0
    with store.connect(write=True) as db:
        known = {
            (row["user_id"], f"{row['id']}.{EXTENSIONS[row['mime']]}")
            for row in db.execute("SELECT id, user_id, mime FROM progress_photos")
        }
        for user in db.execute("SELECT id FROM users").fetchall():
            user_id = user["id"]
            if ID_RE.fullmatch(user_id) is None:
                continue
            for path in storage.files_of(user_id):
                if (user_id, path.name) in known:
                    continue
                with suppress(OSError):
                    if path.stat().st_mtime <= cutoff:
                        path.unlink()
                        removed += 1
    return removed


def start(store: SqliteShapeStore) -> PhotoStorage | None:
    """The storage for SHAPE_PHOTOS_DIR, or None (feature off). Sweeps orphans on the way up."""
    raw = os.getenv("SHAPE_PHOTOS_DIR", "").strip()
    if not raw:
        return None
    try:
        storage = PhotoStorage.open(raw)
    except PhotoDirError as exc:
        log.warning("progress photos disabled: reason=%s", exc)
        return None
    try:
        removed = sweep_orphans(store, storage)
    except (OSError, sqlite3.Error) as exc:
        log.warning("progress photos orphan sweep failed: cause=%s", describe(exc))
    else:
        log.info("progress photos orphan sweep: removed=%d", removed)
    return storage
