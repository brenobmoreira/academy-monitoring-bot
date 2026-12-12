"""Progress photos (spec bloco 3, PR 3A-1): sanitization, private storage, API, schema v9, backup.

Every image here is synthetic: a handful of marker bytes shaped like a JPEG or a WebP, with a fake
GPS/EXIF/XMP payload whose text must never reach a stored file.
"""

from __future__ import annotations

import json
import logging
import os
import runpy
import sqlite3
import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from starlette.testclient import TestClient

from agent import progress_photos, workout_asgi
from agent.progress_photos import PhotoDirError, PhotoStorage, ProgressPhotoError, sanitize_image
from agent.storage.sqlite_store import SCHEMA_VERSION, SqliteShapeStore

ORIGIN = "https://shape.example.test"
PEPPER = "progress-photos-test-pepper-0123456789"
LUAN_CODE = "luan-secret-code-1234567890"
BRENO_CODE = "breno-secret-code-0987654321"
GPS = b"GPS-SECRET-23.5505S-46.6333W"
XMP = b"<x:xmpmeta>XMP-SECRET</x:xmpmeta>"
COMMENT = b"COMMENT-SECRET"
PHOTO_A = "a" * 32
PHOTO_B = "b" * 32
PHOTO_C = "c" * 32
UNKNOWN = "d" * 32
PHOTOS = "/api/progress/photos"
JPEG = "image/jpeg"
WEBP = "image/webp"


# ---- synthetic images ---------------------------------------------------------------------------


def _segment(marker: int, payload: bytes) -> bytes:
    return bytes((0xFF, marker)) + (len(payload) + 2).to_bytes(2, "big") + payload


def make_jpeg(
    width: int = 120,
    height: int = 160,
    *,
    metadata: bool = True,
    seed: int = 0,
    trailer: bytes = GPS,
) -> bytes:
    """SOI, JFIF (with a fake thumbnail), EXIF/XMP/ICC/COM, tables, a baseline frame, one scan, EOI."""
    out = bytearray(b"\xff\xd8")
    jfif = b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x01\x01" + b"THUMB-RGB"
    out += _segment(0xE0, jfif)
    if metadata:
        out += _segment(0xE1, b"Exif\x00\x00" + GPS)
        out += _segment(0xE1, b"http://ns.adobe.com/xap/1.0/\x00" + XMP)
        out += _segment(0xE2, b"ICC_PROFILE\x00" + b"device-serial-SECRET")
        out += _segment(0xED, b"Photoshop 3.0\x00" + GPS)
        out += _segment(0xFE, COMMENT)
    out += _segment(0xDB, b"\x00" + bytes(range(1, 65)))
    out += _segment(
        0xC0, b"\x08" + height.to_bytes(2, "big") + width.to_bytes(2, "big") + b"\x01\x01\x11\x00"
    )
    out += _segment(0xC4, b"\x00" + b"\x01" + bytes(15) + b"\x00")
    out += _segment(0xDD, b"\x00\x04")
    out += _segment(0xDA, b"\x01\x01\x00\x00\x3f\x00")
    out += bytes([0x12, 0x34, seed & 0xFF, 0xFF, 0x00, 0x56, 0xFF, 0xD0, 0x78])  # stuffing and a restart
    out += b"\xff\xd9"
    out += trailer  # appended after EOI, like a motion photo
    return bytes(out)


def _chunk(fourcc: bytes, payload: bytes) -> bytes:
    return fourcc + len(payload).to_bytes(4, "little") + payload + b"\x00" * (len(payload) & 1)


def _vp8l(width: int, height: int) -> bytes:
    bits = (width - 1) | ((height - 1) << 14)
    return _chunk(b"VP8L", b"\x2f" + bits.to_bytes(4, "little") + b"\x01\x02\x03")


def _vp8(width: int, height: int) -> bytes:
    frame = b"\x10\x02\x00" + b"\x9d\x01\x2a" + width.to_bytes(2, "little") + height.to_bytes(2, "little")
    return _chunk(b"VP8 ", frame + b"\x05\x06\x07")


def _riff(*chunks: bytes) -> bytes:
    body = b"WEBP" + b"".join(chunks)
    return b"RIFF" + len(body).to_bytes(4, "little") + body


def _vp8x(width: int, height: int, flags: int) -> bytes:
    payload = bytes((flags, 0, 0, 0)) + (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little")
    return _chunk(b"VP8X", payload)


def make_webp(width: int = 120, height: int = 160, *, metadata: bool = True, lossy: bool = False) -> bytes:
    frame = _vp8(width, height) if lossy else _vp8l(width, height)
    if not metadata:
        return _riff(frame)
    flags = 0x20 | 0x08 | 0x04  # ICC, EXIF and XMP announced
    return _riff(
        _vp8x(width, height, flags),
        _chunk(b"ICCP", b"icc-bytes!"),
        frame,
        _chunk(b"EXIF", b"Exif\x00\x00" + GPS),
        _chunk(b"XMP ", XMP),
        _chunk(b"JUNK", b"unknown-chunk-" + GPS),
    )


# ---- fixtures -----------------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def _plenty_of_disk(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(PhotoStorage, "free_bytes", lambda self: 100 * 1024**3)


@pytest.fixture
def env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> dict[str, Any]:
    db_path = tmp_path / "shape.sqlite3"
    photos = tmp_path / "photos"
    store = SqliteShapeStore(db_path, PEPPER)
    luan = store.create_user("luan", "Luan", LUAN_CODE)
    breno = store.create_user("breno", "Breno", BRENO_CODE)
    for key, value in {
        "SHAPE_BACKEND": "sqlite",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_SQLITE_DB": str(db_path),
        "SHAPE_SESSION_PEPPER": PEPPER,
        "SHAPE_PHOTOS_DIR": str(photos),
    }.items():
        monkeypatch.setenv(key, value)
    return {"store": store, "db": db_path, "photos": photos, "luan": luan.id, "breno": breno.id}


def _login(client: TestClient, slug: str, code: str, user_id: str) -> dict[str, str]:
    res = client.post("/api/session", json={"slug": slug, "code": code}, headers={"Origin": ORIGIN})
    assert res.status_code == 200
    return {"Origin": ORIGIN, "X-Shape-Account": user_id}


@pytest.fixture
def client(env: dict[str, Any]) -> Iterator[TestClient]:
    with TestClient(workout_asgi.app, base_url=ORIGIN) as c:
        yield c


@pytest.fixture
def luan(client: TestClient, env: dict[str, Any]) -> dict[str, str]:
    return _login(client, "luan", LUAN_CODE, env["luan"])


@pytest.fixture
def breno_client(env: dict[str, Any], client: TestClient) -> Iterator[tuple[TestClient, dict[str, str]]]:
    with TestClient(workout_asgi.app, base_url=ORIGIN) as other:
        yield other, _login(other, "breno", BRENO_CODE, env["breno"])


def _today() -> str:
    return datetime.now(ZoneInfo("America/Sao_Paulo")).date().isoformat()


def _upload(
    client: TestClient,
    headers: dict[str, str],
    data: bytes | Iterator[bytes],
    *,
    photo_id: str = PHOTO_A,
    angle: str = "frente",
    day: str | None = None,
    mime: str = JPEG,
    query: str | None = None,
) -> Any:
    query = query if query is not None else f"?id={photo_id}&angle={angle}&date={day or _today()}"
    return client.post(PHOTOS + query, content=data, headers={**headers, "Content-Type": mime})


def _rows(env: dict[str, Any], sql: str = "SELECT id FROM progress_photos ORDER BY id") -> list[tuple]:
    with env["store"].connect() as db:
        return [tuple(r) for r in db.execute(sql).fetchall()]


def _files(env: dict[str, Any]) -> list[Path]:
    root: Path = env["photos"]
    return sorted(p for p in root.rglob("*") if p.is_file())


def _checkin(env: dict[str, Any], user_id: str, day: str, kg: float | None) -> None:
    with env["store"].connect(write=True) as db:
        db.execute(
            "INSERT INTO body_checkins (user_id, checkin_date, weight_kg, updated_at) VALUES (?, ?, ?, ?)",
            (user_id, day, kg, 1),
        )


# ---- 1. sanitization (pure) ---------------------------------------------------------------------


def test_jpeg_metadata_is_stripped_and_the_image_survives() -> None:
    raw = make_jpeg()
    assert GPS in raw
    clean = sanitize_image(raw, JPEG)
    assert (clean.width, clean.height) == (120, 160)
    for secret in (GPS, XMP, COMMENT, b"device-serial", b"Exif", b"THUMB-RGB", b"Photoshop"):
        assert secret not in clean.data
    assert clean.data.startswith(b"\xff\xd8\xff\xe0\x00\x10JFIF\x00")
    assert clean.data.endswith(b"\xff\xd9") and clean.data.count(b"\xff\xd9") == 1
    for marker in (b"\xff\xdb", b"\xff\xc0", b"\xff\xc4", b"\xff\xdd", b"\xff\xda"):
        assert marker in clean.data
    assert b"\x12\x34\x00\xff\x00\x56\xff\xd0\x78" in clean.data  # the bitstream, byte for byte
    assert sanitize_image(clean.data, JPEG).data == clean.data  # idempotent
    # APP1..APP15 and COM, one by one.
    for marker in (*range(0xE1, 0xF0), 0xFE):
        body = bytearray(make_jpeg(metadata=False))
        at = body.index(b"\xff\xdb")
        body[at:at] = _segment(marker, b"leak-" + GPS)
        assert GPS not in sanitize_image(bytes(body), JPEG).data


def test_jpeg_comment_between_progressive_scans_is_stripped() -> None:
    base = make_jpeg(metadata=False, trailer=b"")
    scan2 = _segment(0xFE, COMMENT) + _segment(0xC4, b"\x10" + b"\x01" + bytes(15) + b"\x00")
    scan2 += _segment(0xDA, b"\x01\x01\x10\x00\x3f\x00") + b"\x99\xaa"
    data = base[:-2] + scan2 + b"\xff\xd9"
    clean = sanitize_image(data, JPEG)
    assert clean.data.count(b"\xff\xda") == 2 and COMMENT not in clean.data and b"\x99\xaa" in clean.data


@pytest.mark.parametrize(
    "mutate",
    [
        lambda d: d[: len(d) // 2],  # cut inside the segments
        lambda d: d.replace(b"\xff\xd9", b"", 1),  # no EOI
        lambda d: d[:2] + b"\xff\xe0\x00\x01" + d[2:],  # impossible length
        lambda d: d[:2] + b"\xff\x00" + d[2:],  # junk where a marker belongs
        lambda d: d[:2] + _segment(0xF3, b"unknown") + d[2:],  # reserved JPGn marker
    ],
)
def test_jpeg_malformed_is_400(mutate: Any) -> None:
    with pytest.raises(ProgressPhotoError) as caught:
        sanitize_image(mutate(make_jpeg(metadata=False, trailer=b"")), JPEG)
    assert (caught.value.status_code, caught.value.code) == (400, "invalid_image")


def test_jpeg_without_frame_or_scan_or_with_two_frames_is_400() -> None:
    frame = _segment(0xC0, b"\x08\x00\x10\x00\x10\x01\x01\x11\x00")
    for data in (
        b"\xff\xd8" + b"\xff\xd9",
        b"\xff\xd8" + frame + b"\xff\xd9",  # no scan
        b"\xff\xd8" + frame + frame + _segment(0xDA, b"\x01\x01\x00\x00\x3f\x00") + b"\x01\xff\xd9",
        b"\xff\xd8" + _segment(0xDA, b"\x01\x01\x00\x00\x3f\x00") + b"\x01\xff\xd9",  # scan before frame
        b"\xff\xd8" + _segment(0xC0, b"\x08\x00\x00\x00\x10\x01\x01\x11\x00") + b"\xff\xd9",  # height 0
    ):
        with pytest.raises(ProgressPhotoError) as caught:
            sanitize_image(data, JPEG)
        assert caught.value.status_code == 400


def test_dimensions_are_read_from_the_header_and_capped() -> None:
    assert sanitize_image(make_jpeg(1600, 900), JPEG).width == 1600
    assert sanitize_image(make_jpeg(900, 1600), JPEG).height == 1600
    for big in (
        make_jpeg(1601, 100),
        make_jpeg(100, 1601),
        make_webp(1601, 100),
        make_webp(100, 1601, lossy=True),
    ):
        with pytest.raises(ProgressPhotoError) as caught:
            sanitize_image(big, JPEG if big[:2] == b"\xff\xd8" else WEBP)
        assert (caught.value.status_code, caught.value.code) == (400, "dimensions")


@pytest.mark.parametrize("lossy", [False, True])
def test_webp_exif_xmp_and_unknown_chunks_go_and_the_container_is_consistent(lossy: bool) -> None:
    raw = make_webp(lossy=lossy)
    clean = sanitize_image(raw, WEBP)
    assert (clean.width, clean.height) == (120, 160)
    for secret in (GPS, XMP, b"EXIF", b"XMP ", b"JUNK"):
        assert secret not in clean.data
    data = clean.data
    assert data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    assert int.from_bytes(data[4:8], "little") == len(data) - 8  # RIFF size corrected
    assert data[12:16] == b"VP8X" and data[20] == 0x20  # ICC kept; EXIF and XMP flags cleared
    assert b"ICCP" in data and (b"VP8 " in data) == lossy
    assert sanitize_image(data, WEBP).data == data


def test_webp_plain_and_trailing_bytes_are_dropped() -> None:
    plain = make_webp(metadata=False)
    assert sanitize_image(plain + GPS, WEBP).data == plain
    simple_with_exif = _riff(_vp8l(10, 10), _chunk(b"EXIF", GPS))  # EXIF without a VP8X header
    assert GPS not in sanitize_image(simple_with_exif, WEBP).data


@pytest.mark.parametrize(
    "data",
    [
        _riff(),  # nothing inside
        _riff(_vp8l(10, 10), _vp8l(10, 10)),  # two frames
        _riff(_vp8x(10, 10, 0x02), _vp8l(10, 10)),  # animation flag
        _riff(_vp8x(10, 10, 0), _chunk(b"ANIM", b"\x00" * 6), _chunk(b"ANMF", b"\x00" * 16), _vp8l(10, 10)),
        _riff(_vp8x(11, 10, 0), _vp8l(10, 10)),  # canvas differs from the frame
        _riff(_chunk(b"EXIF", b"x"), _vp8l(10, 10)),  # not a VP8X and not a frame first
        _riff(_vp8l(10, 10), _vp8x(10, 10, 0)),  # VP8X after the frame
        _riff(_chunk(b"VP8L", b"\x2e\x00\x00\x00\x00")),  # bad VP8L signature
        _riff(_chunk(b"VP8 ", b"\x10\x02\x00\x00\x00\x00\x0a\x00\x0a\x00")),  # bad VP8 start code
        _riff(_chunk(b"VP8L", b"\x2f\x00\x00\x00\xe0")),  # version bits set
        make_webp()[:-9],  # cut: a chunk runs past the end
        b"RIFF\x04\x00\x00\x00WEBP",  # header only
        b"RIFF\xff\xff\xff\x7fWEBP" + _vp8l(10, 10),  # RIFF size beyond the data
    ],
)
def test_webp_malformed_is_400(data: bytes) -> None:
    with pytest.raises(ProgressPhotoError) as caught:
        sanitize_image(data, WEBP)
    assert (caught.value.status_code, caught.value.code) == (400, "invalid_image")


def test_magic_bytes_must_match_the_content_type() -> None:
    cases = [
        (make_jpeg(), WEBP),
        (make_webp(), JPEG),
        (b"\x89PNG\r\n\x1a\n" + bytes(64), JPEG),
        (b"GIF89a" + bytes(64), WEBP),
        (b"", JPEG),
        (make_jpeg(), "image/png"),
        (make_jpeg(), "image/heic"),
    ]
    for data, mime in cases:
        with pytest.raises(ProgressPhotoError) as caught:
            sanitize_image(data, mime)
        assert (caught.value.status_code, caught.value.code) == (415, "unsupported_format")


# ---- 2. the directory ---------------------------------------------------------------------------


def test_directory_under_the_web_root_or_the_repository_is_refused(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.chdir(tmp_path)
    repo = progress_photos._repository_root()
    assert repo is not None
    for bad, reason in (
        ("/srv/shape", "public_path"),
        ("/srv/shape/photos", "public_path"),
        ("/srv/shape/current/x/y", "public_path"),
        ("/srv", "public_path"),  # an ancestor would be chmod 0700 under the web root
        (str(repo / "photos"), "repository_path"),
        (str(repo), "repository_path"),
    ):
        with pytest.raises(PhotoDirError, match=reason):
            PhotoStorage.open(bad)
    with pytest.raises(PhotoDirError, match="relative_path"):
        PhotoStorage.open("photos-relative")
    assert not Path("/srv/shape").exists() or not Path("/srv/shape/photos").exists()
    assert not (repo / "photos").exists()  # refusing must not create anything there


def test_symlink_into_a_forbidden_place_is_resolved_and_refused(tmp_path: Path) -> None:
    repo = progress_photos._repository_root()
    assert repo is not None
    link = tmp_path / "innocent"
    try:
        link.symlink_to(repo, target_is_directory=True)
    except OSError:
        pytest.skip("symlinks need privileges on this machine")
    with pytest.raises(PhotoDirError, match="repository_path"):
        PhotoStorage.open(str(link / "photos"))


def test_directory_that_is_not_writable_is_refused(tmp_path: Path) -> None:
    afile = tmp_path / "file"
    afile.write_text("x")
    with pytest.raises(PhotoDirError):
        PhotoStorage.open(str(afile / "photos"))
    with pytest.raises(PhotoDirError, match="missing"):
        PhotoStorage.open(str(tmp_path / "absent"), create=False)


@pytest.mark.skipif(os.name != "posix", reason="POSIX permission bits")
def test_permissions_are_private(env: dict[str, Any], client: TestClient, luan: dict[str, str]) -> None:
    assert _upload(client, luan, make_jpeg()).status_code == 200
    root: Path = env["photos"]
    (photo,) = _files(env)
    assert root.stat().st_mode & 0o777 == 0o700
    assert photo.parent.stat().st_mode & 0o777 == 0o700
    assert photo.stat().st_mode & 0o777 == 0o600


def test_paths_come_only_from_validated_ids(tmp_path: Path) -> None:
    storage = PhotoStorage.open(str(tmp_path / "p"))
    user = "1" * 32
    assert storage.path(user, PHOTO_A, JPEG) == storage.root / user / f"{PHOTO_A}.jpg"
    assert storage.path(user, PHOTO_A, WEBP).suffix == ".webp"
    for bad in ("../x", "..", "a/b", "a\\b", "", "A" * 32, "g" * 32, "a" * 31, "a" * 33, "a" * 32 + "\n"):
        with pytest.raises(ValueError):
            storage.path(user, bad, JPEG)
        with pytest.raises(ValueError):
            storage.path(bad, PHOTO_A, JPEG)


def test_feature_flag_follows_backend_and_directory(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, Any], tmp_path: Path
) -> None:
    def flag() -> bool:
        with TestClient(workout_asgi.app, base_url=ORIGIN) as c:
            return c.get("/api/capabilities").json()["features"]["progressPhotos"]

    assert flag() is True
    monkeypatch.delenv("SHAPE_PHOTOS_DIR")
    assert flag() is False
    monkeypatch.setenv("SHAPE_PHOTOS_DIR", "/srv/shape/photos")
    assert flag() is False  # a directory under the web root never switches the feature on
    monkeypatch.setenv("SHAPE_PHOTOS_DIR", str(tmp_path / "ok"))
    assert flag() is True
    for key, value in {
        "SHAPE_BACKEND": "sheet",
        "SHAPE_PILOT_ACCESS_CODE": "a-long-fixture-code-never-used-in-production",
        "SHAPE_PILOT_DB": str(tmp_path / "pilot_sheet.sqlite3"),
        "SHEET_API_URL": "https://sheet.example.test/exec",
        "SHEET_API_KEY": "sheet-fixture-secret",
    }.items():
        monkeypatch.setenv(key, value)
    assert flag() is False


# ---- 3. API: access control ---------------------------------------------------------------------


ROUTES = [
    ("GET", PHOTOS, None),
    ("POST", f"{PHOTOS}?id={PHOTO_A}&angle=frente&date=2026-01-01", b"x"),
    ("DELETE", PHOTOS, b'{"confirm": "APAGAR"}'),
    ("GET", f"{PHOTOS}/{PHOTO_A}", None),
    ("DELETE", f"{PHOTOS}/{PHOTO_A}", None),
]


def _call(client: TestClient, method: str, path: str, body: bytes | None, headers: dict[str, str]) -> Any:
    ctype = "application/json" if method == "DELETE" else JPEG
    return client.request(method, path, content=body, headers={"Content-Type": ctype, **headers})


@pytest.mark.parametrize(("method", "path", "body"), ROUTES)
def test_no_session_is_401(
    client: TestClient, env: dict[str, Any], method: str, path: str, body: Any
) -> None:
    res = _call(client, method, path, body, {"Origin": ORIGIN, "X-Shape-Account": env["luan"]})
    assert (res.status_code, res.json()["code"]) == (401, "session")


@pytest.mark.parametrize(("method", "path", "body"), ROUTES)
def test_account_header_is_required_and_must_match(
    client: TestClient, luan: dict[str, str], env: dict[str, Any], method: str, path: str, body: Any
) -> None:
    for headers in ({"Origin": ORIGIN}, {"Origin": ORIGIN, "X-Shape-Account": env["breno"]}):
        res = _call(client, method, path, body, headers)
        assert (res.status_code, res.json()["code"]) == (409, "account")


@pytest.mark.parametrize(("method", "path", "body"), ROUTES)
def test_pat_is_forbidden_even_with_a_valid_session(
    client: TestClient, luan: dict[str, str], env: dict[str, Any], method: str, path: str, body: Any
) -> None:
    pat = {"Authorization": "Bearer shp_pat_" + "x" * 40}
    res = _call(client, method, path, body, {**luan, **pat})
    assert (res.status_code, res.json()["code"]) == (403, "pat_forbidden")
    anonymous = _call(client, method, path, body, pat)  # and with no session at all
    assert (anonymous.status_code, anonymous.json()["code"]) == (403, "pat_forbidden")


@pytest.mark.parametrize(("method", "path", "body"), [r for r in ROUTES if r[0] != "GET"])
def test_mutations_need_the_exact_origin(
    client: TestClient, luan: dict[str, str], method: str, path: str, body: Any
) -> None:
    for origin in ("https://evil.example", None, ORIGIN + "/", ORIGIN.upper()):
        headers = {"X-Shape-Account": luan["X-Shape-Account"]}
        if origin is not None:
            headers["Origin"] = origin
        res = _call(client, method, path, body, headers)
        assert (res.status_code, res.json()["code"]) == (403, "origin")
    assert _rows_count(client, luan) == 0


def _rows_count(client: TestClient, headers: dict[str, str]) -> int:
    return len(client.get(PHOTOS, headers=headers).json()["photos"])


def test_sheet_backend_is_501_and_missing_directory_is_503(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, Any], luan: dict[str, str], tmp_path: Path
) -> None:
    monkeypatch.delenv("SHAPE_PHOTOS_DIR")
    with TestClient(workout_asgi.app, base_url=ORIGIN) as c:
        headers = _login(c, "luan", LUAN_CODE, env["luan"])
        for method, path, body in ROUTES:
            res = _call(c, method, path, body, headers)
            assert (res.status_code, res.json()["code"]) == (503, "disabled")
    for key, value in {
        "SHAPE_BACKEND": "sheet",
        "SHAPE_PILOT_ACCESS_CODE": "a-long-fixture-code-never-used-in-production",
        "SHAPE_PILOT_DB": str(tmp_path / "pilot_sheet.sqlite3"),
        "SHEET_API_URL": "https://sheet.example.test/exec",
        "SHEET_API_KEY": "sheet-fixture-secret",
    }.items():
        monkeypatch.setenv(key, value)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as c:
        for method, path, body in ROUTES:
            res = _call(c, method, path, body, {"Origin": ORIGIN})
            assert (res.status_code, res.json()) == (501, {"status": "unsupported", "code": "sqlite_only"})


def test_the_mcp_server_has_no_photo_tool() -> None:
    from agent import mcp_server

    names = [t["name"] for t in mcp_server._TOOL_DEFINITIONS]
    assert names and not [n for n in names if "photo" in n or "foto" in n or "progress_photo" in n]
    assert "progress/photos" not in Path(mcp_server.__file__).read_text(encoding="utf-8")


# ---- 4. API: upload, read, delete ---------------------------------------------------------------


def test_upload_list_get_and_delete_round_trip(
    env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    raw = make_jpeg()
    res = _upload(client, luan, raw, day="2026-03-01", angle="lado")
    assert res.status_code == 200
    assert res.headers["cache-control"] == "no-store"
    photo = res.json()["photo"]
    assert res.json()["status"] == "saved"
    assert photo == {
        "id": PHOTO_A,
        "angle": "lado",
        "date": "2026-03-01",
        "width": 120,
        "height": 160,
        "weight": None,
    }

    (stored,) = _files(env)
    assert stored == env["photos"].resolve() / env["luan"] / f"{PHOTO_A}.jpg"
    assert GPS not in stored.read_bytes()  # sanitized before it ever touched the disk
    assert not [p for p in env["photos"].rglob(".partial-*")]
    (row,) = _rows(env, "SELECT bytes, mime, width, height, user_id FROM progress_photos")
    assert row == (stored.stat().st_size, JPEG, 120, 160, env["luan"])

    listing = client.get(PHOTOS, headers=luan)
    assert listing.status_code == 200 and listing.headers["cache-control"] == "no-store"
    assert listing.json() == {
        "photos": [photo],
        "quota": {
            "count": 1,
            "bytes": stored.stat().st_size,
            "maxCount": 300,
            "maxBytes": 150 * 1024 * 1024,
        },
    }

    got = client.get(f"{PHOTOS}/{PHOTO_A}", headers=luan)
    assert got.status_code == 200 and got.content == stored.read_bytes()
    assert got.headers["content-type"] == JPEG
    assert got.headers["cache-control"] == "private, no-store"
    assert got.headers["x-content-type-options"] == "nosniff"
    assert got.headers["content-disposition"] == "inline"

    gone = client.delete(f"{PHOTOS}/{PHOTO_A}", headers=luan)
    assert (gone.status_code, gone.json()) == (200, {"deleted": True, "id": PHOTO_A})
    assert not stored.exists() and _rows(env) == []
    assert client.get(f"{PHOTOS}/{PHOTO_A}", headers=luan).status_code == 404
    assert client.delete(f"{PHOTOS}/{PHOTO_A}", headers=luan).status_code == 404


def test_webp_is_stored_with_its_own_type(
    env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    assert _upload(client, luan, make_webp(), mime=WEBP, angle="costas").status_code == 200
    (stored,) = _files(env)
    assert stored.suffix == ".webp" and GPS not in stored.read_bytes()
    got = client.get(f"{PHOTOS}/{PHOTO_A}", headers=luan)
    assert got.headers["content-type"] == WEBP and got.content == stored.read_bytes()


def test_list_is_newest_first(client: TestClient, luan: dict[str, str]) -> None:
    for photo_id, day in ((PHOTO_A, "2026-01-10"), (PHOTO_B, "2026-03-10"), (PHOTO_C, "2026-02-10")):
        assert (
            _upload(client, luan, make_jpeg(seed=ord(photo_id[0])), photo_id=photo_id, day=day).status_code
            == 200
        )
    days = [p["date"] for p in client.get(PHOTOS, headers=luan).json()["photos"]]
    assert days == ["2026-03-10", "2026-02-10", "2026-01-10"]


def test_upload_is_idempotent_by_id_and_conflicts_on_other_bytes(
    env: dict[str, Any], client: TestClient, luan: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(progress_photos, "UPLOADS_PER_DAY", 1)
    raw = make_jpeg()
    first = _upload(client, luan, raw)
    again = _upload(client, luan, raw)  # a replay must not spend the daily limit
    assert first.status_code == again.status_code == 200 and first.json() == again.json()
    assert len(_rows(env)) == 1 and len(_files(env)) == 1
    different = _upload(client, luan, make_jpeg(seed=9))
    assert (different.status_code, different.json()["code"]) == (409, "id_conflict")
    assert _files(env)[0].read_bytes() == sanitize_image(raw, JPEG).data  # untouched
    assert _upload(client, luan, make_webp(), photo_id=PHOTO_A, mime=WEBP).status_code == 409
    assert _upload(client, luan, make_jpeg(seed=3), photo_id=PHOTO_B).status_code == 429  # limit was 1


def test_a_replay_brings_back_a_missing_file(
    env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    raw = make_jpeg()
    assert _upload(client, luan, raw).status_code == 200
    (stored,) = _files(env)
    stored.unlink()
    assert client.get(f"{PHOTOS}/{PHOTO_A}", headers=luan).status_code == 404  # a row without a file
    assert _upload(client, luan, raw).status_code == 200
    assert stored.read_bytes() == sanitize_image(raw, JPEG).data
    assert client.get(f"{PHOTOS}/{PHOTO_A}", headers=luan).status_code == 200


def test_size_limit_declared_and_streamed(
    env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    limit = progress_photos.MAX_BYTES
    assert limit == 700 * 1024
    big = make_jpeg() + b"\x00" * limit  # over the limit
    res = _upload(client, luan, big)
    assert (res.status_code, res.json()["code"]) == (413, "too_large")

    def chunks() -> Iterator[bytes]:  # no Content-Length: the reader has to stop it
        for _ in range(limit // 1000 + 5):
            yield b"\x00" * 1000

    res = _upload(client, luan, chunks())
    assert (res.status_code, res.json()["code"]) == (413, "too_large")
    assert _rows(env) == [] and _files(env) == []


def test_body_read_timeout_is_408(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    async def slow(*_args: Any, **kwargs: Any) -> bytes:
        assert kwargs["timeout_s"] == 15.0 and kwargs["max_bytes"] == 700 * 1024
        raise workout_asgi._VoiceError("timeout")

    monkeypatch.setattr(workout_asgi, "_read_audio", slow)
    res = _upload(client, luan, make_jpeg())
    assert (res.status_code, res.json()["code"]) == (408, "timeout")


@pytest.mark.parametrize(
    ("data", "mime", "status", "code"),
    [
        (make_jpeg(), "image/png", 415, "unsupported_format"),
        (make_jpeg(), "text/plain", 415, "unsupported_format"),
        (make_jpeg(), WEBP, 415, "unsupported_format"),  # bytes are not what the header says
        (b"\x89PNG\r\n\x1a\n" + bytes(200), JPEG, 415, "unsupported_format"),
        (make_jpeg()[:60], JPEG, 400, "invalid_image"),
        (make_jpeg(1601, 100), JPEG, 400, "dimensions"),
        (make_webp(100, 1700), WEBP, 400, "dimensions"),
    ],
)
def test_bad_images_are_refused_without_leaving_anything(
    env: dict[str, Any],
    client: TestClient,
    luan: dict[str, str],
    data: bytes,
    mime: str,
    status: int,
    code: str,
) -> None:
    res = _upload(client, luan, data, mime=mime)
    assert (res.status_code, res.json()["code"]) == (status, code)
    assert _rows(env) == [] and _files(env) == []


def test_query_is_validated(env: dict[str, Any], client: TestClient, luan: dict[str, str]) -> None:
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    ok = f"id={PHOTO_A}&angle=frente&date={today.isoformat()}"
    five_years = today.replace(
        year=today.year - 5, day=28 if (today.month, today.day) == (2, 29) else today.day
    )
    bad = {
        "angle": f"id={PHOTO_A}&angle=perfil&date={today.isoformat()}",
        "angle_case": f"id={PHOTO_A}&angle=Frente&date={today.isoformat()}",
        "id_short": f"id={'a' * 31}&angle=frente&date={today.isoformat()}",
        "id_upper": f"id={'A' * 32}&angle=frente&date={today.isoformat()}",
        "id_traversal": f"id=..%2F..%2Fetc&angle=frente&date={today.isoformat()}",
        "missing_id": f"angle=frente&date={today.isoformat()}",
        "extra": ok + "&x=1",
        "twice": ok + "&angle=lado",
        "none": "",
    }
    for name, query in bad.items():
        res = _upload(client, luan, make_jpeg(), query="?" + query if query else "")
        assert (res.status_code, res.json()["code"]) == (422, "invalid_query"), name
    for name, day in {
        "future": (today + timedelta(days=1)).isoformat(),
        "too_old": (five_years - timedelta(days=1)).isoformat(),
        "garbage": "2026-13-45",
        "short": "2026-1-5",
        "slashes": "2026/01/05",
        "empty": "",
    }.items():
        res = _upload(client, luan, make_jpeg(), query=f"?id={PHOTO_A}&angle=frente&date={day}")
        assert (res.status_code, res.json()["code"]) == (422, "invalid_date"), name
    assert _rows(env) == []
    assert _upload(client, luan, make_jpeg(), query=f"?{ok}").status_code == 200
    assert (
        _upload(client, luan, make_jpeg(seed=1), photo_id=PHOTO_B, day=five_years.isoformat()).status_code
        == 200
    )


def test_per_photo_and_per_account_quota(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    assert (progress_photos.MAX_PHOTOS, progress_photos.MAX_TOTAL_BYTES) == (300, 150 * 1024 * 1024)
    monkeypatch.setattr(progress_photos, "MAX_PHOTOS", 2)
    assert _upload(client, luan, make_jpeg(seed=1), photo_id=PHOTO_A).status_code == 200
    assert _upload(client, luan, make_jpeg(seed=2), photo_id=PHOTO_B).status_code == 200
    res = _upload(client, luan, make_jpeg(seed=3), photo_id=PHOTO_C)
    assert (res.status_code, res.json()["code"]) == (409, "quota")
    assert len(_files(env)) == 2 and len(_rows(env)) == 2  # the refused one left no file behind
    assert (
        _upload(client, luan, make_jpeg(seed=1), photo_id=PHOTO_A).status_code == 200
    )  # a replay is no new photo
    client.delete(f"{PHOTOS}/{PHOTO_A}", headers=luan)
    assert _upload(client, luan, make_jpeg(seed=3), photo_id=PHOTO_C).status_code == 200

    monkeypatch.setattr(progress_photos, "MAX_PHOTOS", 300)
    monkeypatch.setattr(progress_photos, "MAX_TOTAL_BYTES", sum(p.stat().st_size for p in _files(env)) + 10)
    res = _upload(client, luan, make_jpeg(seed=4), photo_id=UNKNOWN)
    assert (res.status_code, res.json()["code"]) == (409, "quota")


def test_the_quota_is_per_account(
    monkeypatch: pytest.MonkeyPatch,
    client: TestClient,
    luan: dict[str, str],
    breno_client: tuple[TestClient, dict[str, str]],
) -> None:
    other, breno = breno_client
    monkeypatch.setattr(progress_photos, "MAX_PHOTOS", 1)
    assert _upload(client, luan, make_jpeg(seed=1), photo_id=PHOTO_A).status_code == 200
    assert _upload(client, luan, make_jpeg(seed=2), photo_id=PHOTO_B).status_code == 409
    assert _upload(other, breno, make_jpeg(seed=2), photo_id=PHOTO_B).status_code == 200


def test_daily_upload_limit(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    assert (progress_photos.UPLOADS_PER_DAY, progress_photos.UPLOAD_WINDOW) == (30, 86_400)
    monkeypatch.setattr(progress_photos, "UPLOADS_PER_DAY", 2)
    assert _upload(client, luan, make_jpeg(seed=1), photo_id=PHOTO_A).status_code == 200
    assert _upload(client, luan, make_jpeg(seed=2), photo_id=PHOTO_B).status_code == 200
    res = _upload(client, luan, make_jpeg(seed=3), photo_id=PHOTO_C)
    assert (res.status_code, res.json()["code"]) == (429, "rate_limited")
    assert res.headers["retry-after"] == "86400"
    assert len(_files(env)) == 2
    with env["store"].connect() as db:
        scopes = {r[0] for r in db.execute("SELECT scope_key FROM login_attempts")}
    assert f"photo_up:{env['luan']}" in scopes


def test_disk_nearly_full_is_507(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    assert progress_photos.MIN_FREE_BYTES == 2 * 1024**3
    monkeypatch.setattr(PhotoStorage, "free_bytes", lambda self: 2 * 1024**3 - 1)
    res = _upload(client, luan, make_jpeg())
    assert (res.status_code, res.json()["code"]) == (507, "storage_full")
    assert _rows(env) == [] and _files(env) == []
    monkeypatch.setattr(PhotoStorage, "free_bytes", lambda self: 2 * 1024**3)
    assert _upload(client, luan, make_jpeg()).status_code == 200


# ---- 5. isolation between accounts --------------------------------------------------------------


def test_another_account_cannot_read_delete_or_tell_the_photo_exists(
    env: dict[str, Any],
    client: TestClient,
    luan: dict[str, str],
    breno_client: tuple[TestClient, dict[str, str]],
) -> None:
    other, breno = breno_client
    assert _upload(client, luan, make_jpeg(), photo_id=PHOTO_A).status_code == 200
    (stored,) = _files(env)
    before = stored.read_bytes()

    theirs = other.get(f"{PHOTOS}/{PHOTO_A}", headers=breno)
    nothing = other.get(f"{PHOTOS}/{UNKNOWN}", headers=breno)
    assert theirs.status_code == nothing.status_code == 404
    assert (
        theirs.content == nothing.content
        and theirs.headers["content-type"] == nothing.headers["content-type"]
    )
    assert dict(theirs.headers).keys() == dict(nothing.headers).keys()

    assert other.get(PHOTOS, headers=breno).json()["photos"] == []
    d_theirs = other.delete(f"{PHOTOS}/{PHOTO_A}", headers=breno)
    d_nothing = other.delete(f"{PHOTOS}/{UNKNOWN}", headers=breno)
    assert d_theirs.status_code == d_nothing.status_code == 404 and d_theirs.content == d_nothing.content
    assert stored.read_bytes() == before and len(_rows(env)) == 1

    # Another account's id never overwrites or replaces the first account's photo.
    res = _upload(other, breno, make_jpeg(), photo_id=PHOTO_A)
    assert (res.status_code, res.json()["code"]) == (409, "id_conflict")
    assert stored.read_bytes() == before and not (env["photos"] / env["breno"]).exists()

    other.request(
        "DELETE",
        PHOTOS,
        content=b'{"confirm": "APAGAR"}',
        headers={"Content-Type": "application/json", **breno},
    )
    assert stored.read_bytes() == before and len(_rows(env)) == 1  # delete-all is per account
    assert client.get(f"{PHOTOS}/{PHOTO_A}", headers=luan).content == before


def test_malformed_photo_ids_in_the_path_are_the_same_404(client: TestClient, luan: dict[str, str]) -> None:
    for bad in ("...", "a..b", "abc", "A" * 32, "a" * 33, "a" * 32 + "%00"):
        got = client.get(f"{PHOTOS}/{bad}", headers=luan)
        assert (got.status_code, got.json()) == (404, {"status": "rejected", "code": "not_found"}), bad
        assert client.delete(f"{PHOTOS}/{bad}", headers=luan).status_code == 404
    # An encoded slash never reaches a handler at all: the router has no such route.
    assert client.get(f"{PHOTOS}/..%2F..%2Fetc%2Fpasswd", headers=luan).status_code == 404


def test_a_deactivated_account_loses_access_but_keeps_its_files(
    env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    assert _upload(client, luan, make_jpeg()).status_code == 200
    env["store"].set_user_active("luan", False)
    assert client.get(PHOTOS, headers=luan).status_code == 401
    assert len(_files(env)) == 1 and len(_rows(env)) == 1


# ---- 6. delete semantics ------------------------------------------------------------------------


def test_delete_keeps_the_row_when_the_file_cannot_be_removed(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    assert _upload(client, luan, make_jpeg()).status_code == 200
    real = PhotoStorage.remove

    def broken(self: PhotoStorage, *args: Any) -> None:
        raise PermissionError(13, "Permission denied", f"/secret/{PHOTO_A}.jpg")

    monkeypatch.setattr(PhotoStorage, "remove", broken)
    res = client.delete(f"{PHOTOS}/{PHOTO_A}", headers=luan)
    assert (res.status_code, res.json()["code"]) == (503, "storage_unavailable")
    assert len(_rows(env)) == 1 and len(_files(env)) == 1
    assert PHOTO_A not in res.text and "secret" not in res.text
    monkeypatch.setattr(PhotoStorage, "remove", real)
    assert client.delete(f"{PHOTOS}/{PHOTO_A}", headers=luan).status_code == 200
    assert _rows(env) == [] and _files(env) == []


def test_delete_of_a_row_whose_file_is_already_gone_succeeds(
    env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    assert _upload(client, luan, make_jpeg()).status_code == 200
    _files(env)[0].unlink()
    assert client.delete(f"{PHOTOS}/{PHOTO_A}", headers=luan).status_code == 200
    assert _rows(env) == []


def test_delete_all_needs_the_confirmation_and_removes_everything(
    env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    for photo_id, seed in ((PHOTO_A, 1), (PHOTO_B, 2)):
        assert _upload(client, luan, make_jpeg(seed=seed), photo_id=photo_id).status_code == 200
    user_dir = env["photos"] / env["luan"]
    stray = user_dir / (UNKNOWN + ".jpg")  # an orphan of this account goes too
    stray.write_bytes(b"orphan")
    json_headers = {"Content-Type": "application/json", **luan}
    for body in (b"{}", b'{"confirm": "apagar"}', b'{"confirm": "APAGAR", "x": 1}', b"[]", b"nope"):
        res = client.request("DELETE", PHOTOS, content=body, headers=json_headers)
        assert res.status_code in (400, 422), body
    assert client.request("DELETE", PHOTOS, headers=luan).status_code in (400, 415)
    assert len(_rows(env)) == 2 and len(_files(env)) == 3

    res = client.request("DELETE", PHOTOS, content=b'{"confirm": "APAGAR"}', headers=json_headers)
    assert (res.status_code, res.json()) == (200, {"deleted": 2})
    assert _rows(env) == [] and _files(env) == [] and not user_dir.exists()
    assert client.request(
        "DELETE", PHOTOS, content=b'{"confirm": "APAGAR"}', headers=json_headers
    ).json() == {"deleted": 0}


def test_delete_all_with_a_stuck_file_keeps_that_row(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    for photo_id, seed in ((PHOTO_A, 1), (PHOTO_B, 2)):
        assert _upload(client, luan, make_jpeg(seed=seed), photo_id=photo_id).status_code == 200
    real_unlink = Path.unlink

    def flaky(self: Path, missing_ok: bool = False) -> None:
        if self.name == f"{PHOTO_A}.jpg":
            raise PermissionError(13, "no")
        real_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", flaky)
    res = client.request(
        "DELETE",
        PHOTOS,
        content=b'{"confirm": "APAGAR"}',
        headers={"Content-Type": "application/json", **luan},
    )
    assert (res.status_code, res.json()["code"]) == (503, "storage_unavailable")
    assert _rows(env) == [(PHOTO_A,)]  # only the one still on disk keeps its row
    assert [p.name for p in _files(env)] == [f"{PHOTO_A}.jpg"]
    monkeypatch.setattr(Path, "unlink", real_unlink)
    res = client.request(
        "DELETE",
        PHOTOS,
        content=b'{"confirm": "APAGAR"}',
        headers={"Content-Type": "application/json", **luan},
    )
    assert res.json() == {"deleted": 1} and _files(env) == []


def test_a_failed_insert_removes_the_file(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    def boom(*_args: Any) -> None:
        raise sqlite3.OperationalError("disk I/O error")

    monkeypatch.setattr(progress_photos, "_weight_near", boom)  # runs after the INSERT, before COMMIT
    res = _upload(client, luan, make_jpeg())
    assert res.status_code == 503
    assert _rows(env) == [] and _files(env) == []


def test_a_failure_before_the_rename_leaves_no_temporary_file(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    def boom(*_args: Any) -> None:
        raise OSError(28, "No space left on device", f"/secret/{PHOTO_A}")

    monkeypatch.setattr(PhotoStorage, "place", boom)
    res = _upload(client, luan, make_jpeg())
    assert (res.status_code, res.json()["code"]) == (503, "storage_unavailable")
    assert _rows(env) == [] and _files(env) == []


def test_concurrent_uploads_of_one_id_leave_one_row_and_one_file(env: dict[str, Any]) -> None:
    storage = PhotoStorage.open(str(env["photos"]))
    data = make_jpeg()

    def go(_: int) -> dict[str, Any]:
        return progress_photos.save_photo(
            env["store"],
            storage,
            env["luan"],
            photo_id=PHOTO_A,
            angle="frente",
            taken_date=_today(),
            mime=JPEG,
            data=data,
        )

    with ThreadPoolExecutor(8) as pool:
        results = list(pool.map(go, range(8)))
    assert all(r == results[0] for r in results)
    assert len(_rows(env)) == 1 and len(_files(env)) == 1
    assert _files(env)[0].read_bytes() == sanitize_image(data, JPEG).data


# ---- 7. weight next to the photo ----------------------------------------------------------------


def test_weight_is_the_nearest_checkin_within_14_days(
    env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    luan_id = env["luan"]
    for day, kg in (("2026-02-01", 82.0), ("2026-02-05", None), ("2026-02-20", 80.5), ("2026-04-01", 70.0)):
        _checkin(env, luan_id, day, kg)
    _checkin(env, env["breno"], "2026-02-12", 99.9)  # someone else's, never used

    def weight(day: str, seed: int) -> Any:
        photo_id = f"{seed:032x}"
        assert _upload(client, luan, make_jpeg(seed=seed), photo_id=photo_id, day=day).status_code == 200
        return next(p for p in client.get(PHOTOS, headers=luan).json()["photos"] if p["id"] == photo_id)[
            "weight"
        ]

    assert weight("2026-02-03", 1) == {"kg": 82.0, "date": "2026-02-01"}  # nearest, null weight skipped
    assert weight("2026-02-10", 2) == {"kg": 82.0, "date": "2026-02-01"}  # tie (9 and 10 days): the earlier
    assert weight("2026-02-11", 3) == {"kg": 80.5, "date": "2026-02-20"}  # 9 days vs 10: the closer one
    assert weight("2026-02-15", 4) == {"kg": 80.5, "date": "2026-02-20"}
    assert weight("2026-03-10", 5) is None  # nothing within 14 days
    assert weight("2026-02-16", 6) == {"kg": 80.5, "date": "2026-02-20"}
    assert weight("2026-03-06", 7) == {"kg": 80.5, "date": "2026-02-20"}  # exactly 14 days
    assert weight("2026-03-07", 8) is None  # 15 days

    _checkin(env, luan_id, "2026-03-09", 78.0)  # a check-in added later updates the old photo
    photos = {p["date"]: p["weight"] for p in client.get(PHOTOS, headers=luan).json()["photos"]}
    assert photos["2026-03-10"] == {"kg": 78.0, "date": "2026-03-09"}
    assert "weight" not in {c[1] for c in _rows(env, "SELECT * FROM pragma_table_info('progress_photos')")}


# ---- 8. orphans ---------------------------------------------------------------------------------


def _age(path: Path, seconds: float) -> None:
    stamp = time.time() - seconds
    os.utime(path, (stamp, stamp))


def test_orphan_sweep_removes_only_old_files_of_ours_without_a_row(env: dict[str, Any]) -> None:
    store: SqliteShapeStore = env["store"]
    storage = PhotoStorage.open(str(env["photos"]))
    user_dir = env["photos"] / env["luan"]
    user_dir.mkdir(parents=True)
    kept = progress_photos.save_photo(
        store,
        storage,
        env["luan"],
        photo_id=PHOTO_A,
        angle="frente",
        taken_date=_today(),
        mime=JPEG,
        data=make_jpeg(),
    )
    assert kept["id"] == PHOTO_A
    old_orphan = user_dir / f"{PHOTO_B}.jpg"
    new_orphan = user_dir / f"{PHOTO_C}.webp"
    old_temp = user_dir / ".partial-abc123"
    new_temp = user_dir / ".partial-fresh"
    foreign = user_dir / "notes.txt"  # a name this module never writes
    for path in (old_orphan, new_orphan, old_temp, new_temp, foreign):
        path.write_bytes(b"x")
    for path in (old_orphan, old_temp, foreign, user_dir / f"{PHOTO_A}.jpg"):
        _age(path, 3 * 3600)
    stranger = env["photos"] / ("9" * 32)  # a directory of an account this database does not know
    stranger.mkdir()
    (stranger / f"{PHOTO_B}.jpg").write_bytes(b"x")
    _age(stranger / f"{PHOTO_B}.jpg", 9 * 3600)
    loose = env["photos"] / f"{PHOTO_B}.jpg"
    loose.write_bytes(b"x")
    _age(loose, 9 * 3600)

    assert progress_photos.sweep_orphans(store, storage) == 2
    assert not old_orphan.exists() and not old_temp.exists()
    for survivor in (
        new_orphan,
        new_temp,
        foreign,
        user_dir / f"{PHOTO_A}.jpg",
        stranger / f"{PHOTO_B}.jpg",
        loose,
    ):
        assert survivor.exists(), survivor.name
    assert progress_photos.sweep_orphans(store, storage) == 0
    assert progress_photos.sweep_orphans(store, storage, now=time.time() + 2 * 3600) == 2  # now they are old


def test_the_service_sweeps_on_startup_and_logs_only_the_count(
    env: dict[str, Any], caplog: pytest.LogCaptureFixture
) -> None:
    user_dir = env["photos"] / env["luan"]
    user_dir.mkdir(parents=True)
    orphan = user_dir / f"{PHOTO_B}.jpg"
    orphan.write_bytes(b"x")
    _age(orphan, 5 * 3600)
    with caplog.at_level(logging.INFO), TestClient(workout_asgi.app, base_url=ORIGIN):
        pass
    assert not orphan.exists()
    messages = [r.getMessage() for r in caplog.records if "orphan sweep" in r.getMessage()]
    assert messages == ["progress photos orphan sweep: removed=1"]


def test_an_unsafe_directory_logs_only_the_reason(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, Any], caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv("SHAPE_PHOTOS_DIR", "/srv/shape/private-photos")
    with caplog.at_level(logging.INFO), TestClient(workout_asgi.app, base_url=ORIGIN) as c:
        assert c.get("/api/capabilities").json()["features"]["progressPhotos"] is False
    assert [r.getMessage() for r in caplog.records if "disabled" in r.getMessage()] == [
        "progress photos disabled: reason=public_path"
    ]


# ---- 9. logs ------------------------------------------------------------------------------------


def test_logs_never_carry_bytes_dates_angles_or_ids(
    env: dict[str, Any], client: TestClient, luan: dict[str, str], caplog: pytest.LogCaptureFixture
) -> None:
    day = "2026-03-17"
    with caplog.at_level(logging.DEBUG):
        _upload(client, luan, make_jpeg(), angle="costas", day=day)
        client.get(PHOTOS, headers=luan)
        client.get(f"{PHOTOS}/{PHOTO_A}", headers=luan)
        client.get(f"{PHOTOS}/{UNKNOWN}", headers=luan)
        _upload(client, luan, make_jpeg(seed=5), angle="costas", day=day)  # a 409
        _upload(client, luan, make_jpeg(), query="?id=zz&angle=costas&date=" + day)  # a 422
        client.delete(f"{PHOTOS}/{PHOTO_A}", headers=luan)
    text = "\n".join(f"{r.name} {r.getMessage()} {r.exc_text or ''} {r.args}" for r in caplog.records)
    assert "progress photo upload: status=200 code=ok bytes=" in text
    assert "progress photo delete: status=200" in text and "status=404 code=not_found" in text
    for leak in (PHOTO_A, UNKNOWN, day, "costas", "frente", "GPS", "SECRET", env["luan"], "\\xff"):
        assert leak not in text, leak
    for record in caplog.records:
        if record.getMessage().startswith("progress photo "):
            assert record.levelno == logging.INFO and "latency_ms=" in record.getMessage()


def test_storage_errors_are_logged_without_the_path(
    monkeypatch: pytest.MonkeyPatch,
    env: dict[str, Any],
    client: TestClient,
    luan: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    assert _upload(client, luan, make_jpeg()).status_code == 200

    def boom(self: PhotoStorage, *args: Any) -> bytes:
        raise PermissionError(13, "Permission denied", f"{env['photos']}/{env['luan']}/{PHOTO_A}.jpg")

    monkeypatch.setattr(PhotoStorage, "read", boom)
    with caplog.at_level(logging.DEBUG):
        res = client.get(f"{PHOTOS}/{PHOTO_A}", headers=luan)
    assert (res.status_code, res.json()["code"]) == (503, "storage_unavailable")
    text = "\n".join(f"{r.getMessage()} {r.exc_text or ''}" for r in caplog.records)
    assert "PermissionError" in text and PHOTO_A not in text and env["luan"] not in text


# ---- 10. schema v9, export ----------------------------------------------------------------------


def _downgrade_to_v8(path: Path, *, keep_table: bool = False) -> None:
    with closing(sqlite3.connect(path)) as db:
        if not keep_table:
            db.execute("DROP TABLE progress_photos")
        db.execute("PRAGMA user_version = 8")
        db.commit()


@pytest.mark.parametrize("half_applied", [False, True])
def test_v8_to_v9_keeps_the_data_and_is_idempotent(tmp_path: Path, half_applied: bool) -> None:
    path = tmp_path / "shape.sqlite3"
    store = SqliteShapeStore(path, PEPPER)
    user_id = store.create_user("luan", "Luan", LUAN_CODE).id
    with store.connect(write=True) as db:
        db.execute(
            "INSERT INTO body_checkins (user_id, checkin_date, weight_kg, updated_at) "
            "VALUES (?, '2026-01-01', 80, 1)",
            (user_id,),
        )
    assert SCHEMA_VERSION >= 9
    _downgrade_to_v8(path, keep_table=half_applied)
    for _ in range(2):
        store = SqliteShapeStore(path, PEPPER)
        with store.connect() as db:
            assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
            cols = {r["name"]: r for r in db.execute("PRAGMA table_info(progress_photos)").fetchall()}
            assert list(cols) == [
                "id",
                "user_id",
                "angle",
                "taken_date",
                "mime",
                "bytes",
                "width",
                "height",
                "sha256",
                "created_at",
            ]
            assert all(cols[c]["notnull"] for c in cols if c != "id")
            assert db.execute("SELECT weight_kg FROM body_checkins").fetchall()[0][0] == 80
            indexes = [r["name"] for r in db.execute("PRAGMA index_list(progress_photos)").fetchall()]
            assert "idx_progress_photos_user_date" in indexes
            assert [r["name"] for r in db.execute("PRAGMA index_info(idx_progress_photos_user_date)")] == [
                "user_id",
                "taken_date",
                "created_at",
            ]


def test_the_table_constraints_hold(env: dict[str, Any]) -> None:
    with env["store"].connect(write=True) as db:
        good = (PHOTO_A, env["luan"], "frente", "2026-01-01", JPEG, 1, 1, 1, "h", 1)
        sql = "INSERT INTO progress_photos VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        db.execute(sql, good)
        for bad in (
            (PHOTO_B, env["luan"], "cima", "2026-01-01", JPEG, 1, 1, 1, "h", 1),
            (PHOTO_B, env["luan"], "lado", "2026-01-01", "image/gif", 1, 1, 1, "h", 1),
            (PHOTO_B, "no-such-user", "lado", "2026-01-01", JPEG, 1, 1, 1, "h", 1),
            (PHOTO_A, env["luan"], "lado", "2026-01-01", JPEG, 1, 1, 1, "h", 1),
        ):
            with pytest.raises(sqlite3.IntegrityError):
                db.execute(sql, bad)


def test_export_carries_the_metadata_and_never_the_bytes(
    env: dict[str, Any], client: TestClient, luan: dict[str, str]
) -> None:
    assert _upload(client, luan, make_jpeg(), angle="lado", day="2026-03-01").status_code == 200
    dump = env["store"].export_user_data(env["luan"])
    assert dump["schema_version"] == SCHEMA_VERSION
    (photo,) = dump["progress_photos"]
    assert set(photo) == {"id", "angle", "taken_date", "mime", "bytes", "width", "height", "created_at"}
    assert (photo["id"], photo["angle"], photo["taken_date"], photo["mime"]) == (
        PHOTO_A,
        "lado",
        "2026-03-01",
        JPEG,
    )
    assert photo["bytes"] == _files(env)[0].stat().st_size
    json.dumps(dump)  # serializable, so no bytes in there
    assert env["store"].export_user_data(env["breno"])["progress_photos"] == []


# ---- 11. backup and restore with the pool -------------------------------------------------------


BACKUP = runpy.run_path(str(Path(__file__).resolve().parents[3] / "scripts" / "backup-shape-pilot.py"))


def test_backup_with_files_then_a_full_restore_serves_the_same_bytes(
    env: dict[str, Any], client: TestClient, luan: dict[str, str], tmp_path: Path
) -> None:
    raws = {PHOTO_A: make_jpeg(seed=1), PHOTO_B: make_webp()}
    assert _upload(client, luan, raws[PHOTO_A], photo_id=PHOTO_A).status_code == 200
    assert _upload(client, luan, raws[PHOTO_B], photo_id=PHOTO_B, mime=WEBP).status_code == 200
    stored = {p.name: p.read_bytes() for p in _files(env)}

    dest = tmp_path / "backups"
    snapshot = BACKUP["backup"](env["db"], dest, env["photos"])
    pool = dest / "photos-pool" / env["luan"]
    assert {p.name: p.read_bytes() for p in pool.iterdir()} == stored

    # Disaster: the database and the photos directory are gone. Restore the snapshot and the pool.
    restored_db = tmp_path / "restore" / "shape.sqlite3"
    restored_photos = tmp_path / "restore" / "photos"
    restored_db.parent.mkdir()
    restored_db.write_bytes(snapshot.read_bytes())
    import shutil

    shutil.copytree(dest / "photos-pool", restored_photos)
    # A photo that only the restored copy of the disk has (uploaded after the snapshot) is an orphan.
    (restored_photos / env["luan"] / f"{PHOTO_C}.jpg").write_bytes(b"newer-than-the-snapshot")
    _age(restored_photos / env["luan"] / f"{PHOTO_C}.jpg", 3 * 3600)

    store = SqliteShapeStore(restored_db, PEPPER)
    storage = PhotoStorage.open(str(restored_photos))
    assert progress_photos.sweep_orphans(store, storage) == 1
    for photo_id, mime in ((PHOTO_A, JPEG), (PHOTO_B, WEBP)):
        data, got_mime = progress_photos.read_photo(store, storage, env["luan"], photo_id)
        assert (data, got_mime) == (stored[f"{photo_id}.{progress_photos.EXTENSIONS[mime]}"], mime)
        with store.connect() as db:
            row = db.execute("SELECT bytes, sha256 FROM progress_photos WHERE id = ?", (photo_id,)).fetchone()
        assert row["bytes"] == len(data)
        import hashlib

        assert row["sha256"] == hashlib.sha256(data).hexdigest()


# ---- 12. the CLI --------------------------------------------------------------------------------

ADMIN = runpy.run_path(str(Path(__file__).resolve().parents[3] / "scripts" / "shape_admin.py"))


def test_purge_photos_cli(
    env: dict[str, Any],
    client: TestClient,
    luan: dict[str, str],
    breno_client: tuple[TestClient, dict[str, str]],
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    other, breno = breno_client
    assert _upload(client, luan, make_jpeg(seed=1), photo_id=PHOTO_A).status_code == 200
    assert _upload(client, luan, make_jpeg(seed=2), photo_id=PHOTO_B).status_code == 200
    assert _upload(other, breno, make_jpeg(seed=3), photo_id=PHOTO_C).status_code == 200
    user_dir = env["photos"] / env["luan"]
    (user_dir / ".partial-crashed").write_bytes(b"temp")
    (user_dir / f"{UNKNOWN}.jpg").write_bytes(b"orphan")
    base = ["--db", str(env["db"]), "purge-photos", "--slug", "luan", "--photos-dir", str(env["photos"])]

    assert ADMIN["main"](base) == 1  # no --confirm: nothing happens
    assert len(_rows(env)) == 3 and len(_files(env)) == 5
    monkeypatch.delenv("SHAPE_PHOTOS_DIR")
    assert (
        ADMIN["main"](["--db", str(env["db"]), "purge-photos", "--slug", "luan", "--confirm"]) == 1
    )  # no dir
    assert (
        ADMIN["main"](
            [
                "--db",
                str(env["db"]),
                "purge-photos",
                "--slug",
                "nobody",
                "--photos-dir",
                str(env["photos"]),
                "--confirm",
            ]
        )
        == 1
    )
    wrong = tmp = env["photos"].parent / "elsewhere"
    wrong.mkdir()
    assert (
        ADMIN["main"](
            ["--db", str(env["db"]), "purge-photos", "--slug", "luan", "--photos-dir", str(tmp), "--confirm"]
        )
        == 1
    )
    assert len(_rows(env)) == 3 and len(_files(env)) == 5  # a wrong directory purges nothing

    capsys.readouterr()
    assert ADMIN["main"]([*base, "--confirm"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out == {"action": "purge-photos", "slug": "luan", "photos": 2, "files": 4, "failed": 0}
    assert _rows(env) == [(PHOTO_C,)] and [p.name for p in _files(env)] == [f"{PHOTO_C}.jpg"]
    assert not user_dir.exists()
    assert client.get(f"{PHOTOS}/{PHOTO_A}", headers=luan).status_code == 404
    assert other.get(f"{PHOTOS}/{PHOTO_C}", headers=breno).status_code == 200  # nobody else is touched
    assert ADMIN["main"]([*base, "--confirm"]) == 0  # and it is repeatable


def test_purge_photos_reports_files_it_could_not_remove(
    monkeypatch: pytest.MonkeyPatch,
    env: dict[str, Any],
    client: TestClient,
    luan: dict[str, str],
    capsys: pytest.CaptureFixture[str],
) -> None:
    assert _upload(client, luan, make_jpeg(seed=1), photo_id=PHOTO_A).status_code == 200
    real_unlink = Path.unlink

    def stuck(self: Path, missing_ok: bool = False) -> None:
        if self.suffix == ".jpg":
            raise PermissionError(13, "no")
        real_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", stuck)
    code = ADMIN["main"](
        [
            "--db",
            str(env["db"]),
            "purge-photos",
            "--slug",
            "luan",
            "--photos-dir",
            str(env["photos"]),
            "--confirm",
        ]
    )
    assert code == 1 and _rows(env) == [(PHOTO_A,)]
    assert json.loads(capsys.readouterr().out)["failed"] == 1
