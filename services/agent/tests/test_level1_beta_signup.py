"""Level 1 Closed Beta tests: invite-only signup, password change, v4->v5 migration, and CLI."""

from __future__ import annotations

import importlib.util
import json
import sqlite3
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.storage import sqlite_store as sqlite_store_module
from agent.storage.sqlite_store import (
    PASSWORD_CHANGE_RATE_LIMIT,
    PASSWORD_CHANGE_RATE_WINDOW,
    PASSWORD_WHITESPACE_MESSAGE,
    SCHEMA_VERSION,
    SIGNUP_RATE_LIMIT,
    SIGNUP_RATE_WINDOW,
    BetaInviteError,
    PasswordWhitespaceError,
    SessionRevokedError,
    SqliteShapeStore,
)

ORIGIN = "https://shape.example.test"
PEPPER = "level1-beta-signup-password-test-pepper-0123456789"
LUAN_PASS = "luan-initial-pass-2026"


def _load_shape_admin_module() -> Any:
    repo_root = Path(__file__).resolve().parents[3]
    script_path = repo_root / "scripts" / "shape_admin.py"
    spec = importlib.util.spec_from_file_location("shape_admin_cli", script_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _make_sqlite_env(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    *,
    trust_proxy: bool = False,
) -> tuple[Path, SqliteShapeStore]:
    db_path = tmp_path / "shape_level1.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    store.create_user("luan", "Luan", LUAN_PASS)
    env = {
        "SHAPE_BACKEND": "sqlite",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_SQLITE_DB": str(db_path),
        "SHAPE_SESSION_PEPPER": PEPPER,
    }
    if trust_proxy:
        env["SHAPE_TRUST_PROXY_HEADERS"] = "1"
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    return db_path, store


def _make_sheet_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    for key, value in {
        "SHAPE_BACKEND": "sheet",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_PILOT_ACCESS_CODE": "a" * 40,
        "SHAPE_PILOT_DB": str(tmp_path / "sheet_journal.sqlite3"),
        "SHEET_API_URL": "https://script.google.com/macros/s/test/exec",
        "SHEET_API_KEY": "sheet-test-key",
    }.items():
        monkeypatch.setenv(key, value)


def _login(client: TestClient, slug: str, code: str) -> dict[str, str]:
    resp = client.post(
        "/api/session",
        json={"user": slug, "code": code},
        headers={"Origin": ORIGIN},
    )
    assert resp.status_code == 200
    cat = client.get("/api/catalog")
    assert cat.status_code == 200
    return {"Origin": ORIGIN, "X-Shape-Account": cat.json()["account"]}


def test_atomic_migration_v4_to_v5_preserves_users_leagues_and_tokens(tmp_path: Path) -> None:
    db_path = tmp_path / "v4_upgrade.sqlite3"
    store_initial = SqliteShapeStore(db_path, PEPPER)
    user = store_initial.create_user("luan", "Luan", LUAN_PASS)
    league_status, league = store_initial.create_league(user.id, "Turma v4")
    assert league_status == "created" and league is not None
    _raw_pat, pat_info = store_initial.create_api_token(user.id, "Claude", "read")

    # Simulate a v4 database by dropping beta_invites and setting user_version = 4.
    with sqlite3.connect(db_path) as conn:
        conn.execute("DROP TABLE IF EXISTS beta_invites")
        conn.execute("PRAGMA user_version = 4")
        conn.commit()

    store = SqliteShapeStore(db_path, PEPPER)
    with store.connect() as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        tables = {
            r["name"] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        assert "beta_invites" in tables
        indexes = {
            r["name"] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'index'").fetchall()
        }
        assert "idx_beta_invites_created" in indexes

    # Existing v4 data preserved.
    assert store.get_user_by_slug("luan") is not None
    assert any(lg["id"] == league["id"] for lg in store.list_leagues(user.id))
    assert any(tok["id"] == pat_info["id"] for tok in store.list_api_tokens(user.id))

    # Idempotent re-open.
    store2 = SqliteShapeStore(db_path, PEPPER)
    assert store2.get_user_by_slug("luan") is not None


def test_migration_v5_to_v6_adds_signup_invite_id_and_preserves_rows(tmp_path: Path) -> None:
    db_path = tmp_path / "v5_upgrade.sqlite3"
    store_initial = SqliteShapeStore(db_path, PEPPER)
    user = store_initial.create_user("luan", "Luan", LUAN_PASS)
    _code, invite_info = store_initial.create_beta_invite(max_uses=5, note="Turma v5")

    # Simulate a v5 database: users without signup_invite_id, user_version = 5.
    with sqlite3.connect(db_path) as conn:
        conn.execute("DROP INDEX IF EXISTS idx_users_signup_invite")
        cols = {r[1] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
        if "signup_invite_id" in cols:
            conn.execute("ALTER TABLE users DROP COLUMN signup_invite_id")
        conn.execute("PRAGMA user_version = 5")
        conn.commit()

    store = SqliteShapeStore(db_path, PEPPER)
    with store.connect() as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 6
        user_cols = {r["name"] for r in db.execute("PRAGMA table_info(users)").fetchall()}
        assert "signup_invite_id" in user_cols
        indexes = {
            r["name"] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'index'").fetchall()
        }
        assert "idx_users_signup_invite" in indexes
        row = db.execute("SELECT slug, signup_invite_id FROM users WHERE id = ?", (user.id,)).fetchone()
        assert row["slug"] == "luan"
        assert row["signup_invite_id"] is None
        invite_ids = {r["id"] for r in db.execute("SELECT id FROM beta_invites").fetchall()}
        assert invite_info["id"] in invite_ids

    # Existing login still works and re-open is idempotent.
    assert store.login("luan", LUAN_PASS).ok
    store2 = SqliteShapeStore(db_path, PEPPER)
    assert store2.get_user_by_slug("luan") is not None


def test_signup_records_invite_id(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "signup_invite.sqlite3", PEPPER)
    code, info = store.create_beta_invite(max_uses=5, note="Turma Academia")
    joao, _token = store.redeem_beta_invite_and_create_user(code, "joao", "João", "senha-segura-123")
    plain = store.create_user("luan", "Luan", LUAN_PASS)

    with store.connect() as db:
        invited = db.execute("SELECT signup_invite_id FROM users WHERE slug = ?", (joao.slug,)).fetchone()
        assert invited["signup_invite_id"] == info["id"]
        direct = db.execute("SELECT signup_invite_id FROM users WHERE id = ?", (plain.id,)).fetchone()
        assert direct["signup_invite_id"] is None


def test_beta_invite_store_and_cli_lifecycle(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    db_path = tmp_path / "cli_invites.sqlite3"
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    cli = _load_shape_admin_module()

    # create-invite via CLI (with --db after subcommand)
    rc = cli.main(
        [
            "create-invite",
            "--db",
            str(db_path),
            "--max-uses",
            "2",
            "--days",
            "15",
            "--note",
            "Turma Academia",
        ]
    )
    assert rc == 0
    created = json.loads(capsys.readouterr().out)
    assert created["action"] == "create-invite"
    assert created["code"].startswith("SHAPE-")
    # Fragment link: the code never reaches server/proxy HTTP logs.
    assert created["link"] == f"/shape/#invite={created['code']}"
    assert created["uses"] == "0/2"
    assert created["note"] == "Turma Academia"
    assert "code_hash" not in created

    # list-invites via CLI
    rc = cli.main(["list-invites", "--db", str(db_path)])
    assert rc == 0
    listed = json.loads(capsys.readouterr().out)["invites"]
    assert len(listed) == 1
    assert listed[0]["id"] == created["id"]
    # Stored prefix reveals at most "SHAPE-" + 2 random chars.
    assert listed[0]["prefix"] == created["code"][:8]
    assert len(listed[0]["prefix"]) == 8
    assert "code" not in listed[0]
    assert "code_hash" not in listed[0]

    # Store-level case-insensitive redemption + max_uses enforcement
    store = SqliteShapeStore(db_path, PEPPER)
    u1, u1_token = store.redeem_beta_invite_and_create_user(
        created["code"].lower(),
        "joao",
        "João",
        "senha-forte-123",
    )
    assert u1.slug == "joao"
    session_user = store.active_session(u1_token)
    assert session_user is not None and session_user.user_id == u1.id

    u2, _u2_token = store.redeem_beta_invite_and_create_user(
        f"  {created['code']}  ",
        "maria",
        "Maria",
        "outra-senha-456",
    )
    assert u2.slug == "maria"

    # Exhausted invite raises uniform invalid_invite
    with pytest.raises(BetaInviteError) as exc_info:
        store.redeem_beta_invite_and_create_user(created["code"], "pedro", "Pedro", "terceira-senha-789")
    assert exc_info.value.code == "invalid_invite"

    # Active list hides exhausted invite; --all shows it
    rc = cli.main(["list-invites", "--db", str(db_path)])
    assert rc == 0
    assert json.loads(capsys.readouterr().out)["invites"] == []

    rc = cli.main(["list-invites", "--db", str(db_path), "--all"])
    assert rc == 0
    all_invites = json.loads(capsys.readouterr().out)["invites"]
    assert len(all_invites) == 1
    assert all_invites[0]["uses"] == "2/2"
    assert all_invites[0]["active"] is False

    # Expiration and revocation
    now = int(time.time())
    exp_code, _ = store.create_beta_invite(max_uses=5, expires_in_days=1, note="Curto", now=now - 100000)
    with pytest.raises(BetaInviteError) as exp_exc:
        store.redeem_beta_invite_and_create_user(exp_code, "expuser", "Exp", "senha-valida-1", now=now)
    assert exp_exc.value.code == "invalid_invite"

    rev_code, rev_info = store.create_beta_invite(max_uses=5, expires_in_days=30, note="Revogar", now=now)
    rc = cli.main(["revoke-invite", "--db", str(db_path), "--id", rev_info["id"]])
    assert rc == 0
    rev_out = json.loads(capsys.readouterr().out)
    assert rev_out["revoked"] is True

    with pytest.raises(BetaInviteError) as rev_exc:
        store.redeem_beta_invite_and_create_user(rev_code, "revuser", "Rev", "senha-valida-2", now=now)
    assert rev_exc.value.code == "invalid_invite"


def test_http_signup_happy_path_errors_and_anti_enumeration(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _db_path, store = _make_sqlite_env(monkeypatch, tmp_path)
    now = int(time.time())
    valid_code, _ = store.create_beta_invite(max_uses=1, expires_in_days=30, note="Beta 1", now=now)
    expired_code, _ = store.create_beta_invite(max_uses=5, expires_in_days=1, note="Old", now=now - 200000)
    revoked_code, rev_info = store.create_beta_invite(max_uses=5, expires_in_days=30, note="Rev", now=now)
    store.revoke_beta_invite(rev_info["id"], now=now)

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        caps = client.get("/api/capabilities")
        assert caps.status_code == 200
        assert caps.json()["features"]["signup"] is True
        assert caps.json()["features"]["changePassword"] is True

        # Anti-enumeration: invalid invite + existing slug ("luan") MUST return 403 invalid_invite, NOT 409!
        for bad_code in ("SHAPE-INVALID0", expired_code, revoked_code):
            res = client.post(
                "/api/signup",
                json={
                    "inviteCode": bad_code,
                    "user": "luan",
                    "displayName": "Luan Clone",
                    "password": "valid-password-123",
                },
                headers={"Origin": ORIGIN},
            )
            assert res.status_code == 403
            assert res.json() == {"status": "rejected", "code": "invalid_invite"}
            assert res.headers.get("cache-control") == "no-store"

        # Valid invite + existing slug -> 409 slug_taken (invite NOT consumed!)
        taken = client.post(
            "/api/signup",
            json={
                "inviteCode": valid_code,
                "user": "luan",
                "displayName": "Luan Clone",
                "password": "valid-password-123",
            },
            headers={"Origin": ORIGIN},
        )
        assert taken.status_code == 409
        assert taken.json()["code"] == "slug_taken"

        # Short password -> 422 invalid_signup (invite NOT consumed!)
        short_pw = client.post(
            "/api/signup",
            json={
                "inviteCode": valid_code,
                "user": "novo",
                "displayName": "Novo",
                "password": "short",
            },
            headers={"Origin": ORIGIN},
        )
        assert short_pw.status_code == 422
        assert short_pw.json()["code"] == "invalid_signup"

        # Happy path -> 201 + cookie + functional catalog & profile with needsOnboarding=True
        ok = client.post(
            "/api/signup",
            json={
                "inviteCode": valid_code.lower(),
                "user": "joao",
                "displayName": "João Silva",
                "password": "minha-senha-segura-99",
            },
            headers={"Origin": ORIGIN},
        )
        assert ok.status_code == 201
        assert ok.headers.get("cache-control") == "no-store"
        assert ok.json() == {"ok": True, "account": "joao", "displayName": "João Silva"}
        set_cookie = ok.headers.get("set-cookie", "")
        assert workout_asgi.COOKIE_NAME in set_cookie
        assert "HttpOnly" in set_cookie
        assert "Secure" in set_cookie

        cat = client.get("/api/catalog")
        assert cat.status_code == 200
        account_id = cat.json()["account"]

        prof = client.get("/api/profile", headers={"X-Shape-Account": account_id})
        assert prof.status_code == 200
        assert prof.json()["onboarding"]["needsOnboarding"] is True

        # Exhausted invite now returns the exact same 403 invalid_invite
        exhausted = client.post(
            "/api/signup",
            json={
                "inviteCode": valid_code,
                "user": "outro",
                "displayName": "Outro",
                "password": "valid-password-123",
            },
            headers={"Origin": ORIGIN},
        )
        assert exhausted.status_code == 403
        assert exhausted.json() == {"status": "rejected", "code": "invalid_invite"}


def test_http_signup_rate_limit_by_ip(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _make_sqlite_env(monkeypatch, tmp_path)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        for _ in range(SIGNUP_RATE_LIMIT):
            r = client.post(
                "/api/signup",
                json={
                    "inviteCode": "SHAPE-NOPE1234",
                    "user": "someone",
                    "displayName": "Someone",
                    "password": "valid-password-123",
                },
                headers={"Origin": ORIGIN},
            )
            assert r.status_code == 403
        limited = client.post(
            "/api/signup",
            json={
                "inviteCode": "SHAPE-NOPE1234",
                "user": "someone",
                "displayName": "Someone",
                "password": "valid-password-123",
            },
            headers={"Origin": ORIGIN},
        )
        assert limited.status_code == 429
        assert limited.headers.get("retry-after") is not None
        assert limited.headers.get("cache-control") == "no-store"


def test_http_change_password_rotates_session_and_blocks_pat(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _db_path, store = _make_sqlite_env(monkeypatch, tmp_path)
    luan = store.get_user_by_slug("luan")
    assert luan is not None
    raw_pat, _ = store.create_api_token(luan.id, "Claude", "read_write")

    with (
        TestClient(workout_asgi.app, base_url=ORIGIN) as device_a,
        TestClient(workout_asgi.app, base_url=ORIGIN) as device_b,
        TestClient(workout_asgi.app, base_url=ORIGIN) as fresh_client,
    ):
        headers_a = _login(device_a, "luan", LUAN_PASS)
        _login(device_b, "luan", LUAN_PASS)

        # PAT explicitly blocked even if cookie is also present
        pat_res = device_a.post(
            "/api/account/password",
            json={"currentPassword": LUAN_PASS, "newPassword": "new-strong-password-1"},
            headers={**headers_a, "Authorization": f"Bearer {raw_pat}"},
        )
        assert pat_res.status_code == 403
        assert pat_res.json()["code"] == "pat_forbidden"

        # Wrong current password -> 401 invalid_credentials, session stays alive!
        wrong_res = device_a.post(
            "/api/account/password",
            json={"currentPassword": "wrong-password-xxx", "newPassword": "new-strong-password-1"},
            headers=headers_a,
        )
        assert wrong_res.status_code == 401
        assert wrong_res.json()["code"] == "invalid_credentials"
        assert wrong_res.headers.get("cache-control") == "no-store"
        assert device_a.get("/api/catalog").status_code == 200

        # Short new password -> 422 invalid_password
        short_res = device_a.post(
            "/api/account/password",
            json={"currentPassword": LUAN_PASS, "newPassword": "   "},
            headers=headers_a,
        )
        assert short_res.status_code == 422
        assert short_res.json()["code"] == "invalid_password"

        # Successful password change -> 200 + rotated cookie
        old_cookie = device_a.cookies.get(workout_asgi.COOKIE_NAME)
        ok_res = device_a.post(
            "/api/account/password",
            json={"currentPassword": LUAN_PASS, "newPassword": "nova-senha-segura-2026"},
            headers=headers_a,
        )
        assert ok_res.status_code == 200
        assert ok_res.json() == {"ok": True}
        assert ok_res.headers.get("cache-control") == "no-store"
        new_cookie = device_a.cookies.get(workout_asgi.COOKIE_NAME)
        assert new_cookie is not None and new_cookie != old_cookie

        # Current device remains authenticated with rotated cookie
        assert device_a.get("/api/catalog").status_code == 200

        # Other device's session was revoked!
        assert device_b.get("/api/catalog").status_code == 401

        # Old password rejected, new password accepted
        old_login = fresh_client.post(
            "/api/session",
            json={"user": "luan", "code": LUAN_PASS},
            headers={"Origin": ORIGIN},
        )
        assert old_login.status_code == 401

        new_login = fresh_client.post(
            "/api/session",
            json={"user": "luan", "code": "nova-senha-segura-2026"},
            headers={"Origin": ORIGIN},
        )
        assert new_login.status_code == 200


def test_sheet_mode_returns_501_for_signup_and_change_password(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _make_sheet_env(monkeypatch, tmp_path)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        caps = client.get("/api/capabilities")
        assert caps.status_code == 200
        assert caps.json()["features"]["signup"] is False
        assert caps.json()["features"]["changePassword"] is False

        r_signup = client.post(
            "/api/signup",
            json={
                "inviteCode": "SHAPE-12345678",
                "user": "joao",
                "displayName": "João",
                "password": "valid-password-123",
            },
            headers={"Origin": ORIGIN},
        )
        assert r_signup.status_code == 501

        r_pw = client.post(
            "/api/account/password",
            json={"currentPassword": "a" * 40, "newPassword": "new-password-1234"},
            headers={"Origin": ORIGIN},
        )
        assert r_pw.status_code == 501


def test_invite_prefix_lengths_and_custom_code_minimum(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "prefix.sqlite3", PEPPER)

    generated, gen_info = store.create_beta_invite(max_uses=1)
    assert generated.startswith("SHAPE-")
    assert gen_info["codePrefix"] == generated[:8]

    custom, custom_info = store.create_beta_invite(max_uses=1, custom_code="turma-academia-27")
    assert custom == "TURMA-ACADEMIA-27"
    assert custom_info["codePrefix"] == "TUR"
    with store.connect() as db:
        prefixes = {r["code_prefix"] for r in db.execute("SELECT code_prefix FROM beta_invites")}
    assert prefixes == {generated[:8], "TUR"}

    # Custom codes need 10..32 chars of [A-Z0-9_-].
    for bad in ("SHORT-123", "A" * 33, "COM ESPACO1"):
        with pytest.raises(BetaInviteError) as exc_info:
            store.create_beta_invite(max_uses=1, custom_code=bad)
        assert exc_info.value.code == "invalid_invite_params"
    _ten, ten_info = store.create_beta_invite(max_uses=1, custom_code="ABCDEFGHIJ")
    assert ten_info["codePrefix"] == "ABC"


def test_cli_custom_code_requires_ten_chars(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    db_path = tmp_path / "cli_custom.sqlite3"
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    cli = _load_shape_admin_module()
    rc = cli.main(["create-invite", "--db", str(db_path), "--code", "TURMA-ACADEMIA-27"])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["link"] == "/shape/#invite=TURMA-ACADEMIA-27"
    assert out["prefix"] == "TUR"


def test_login_prune_keeps_long_window_rate_limits(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "prune.sqlite3", PEPPER)
    user = store.create_user("luan", "Luan", LUAN_PASS)
    now = int(time.time())
    signup_scope = "signup_ip:abc123"
    pw_scope = f"pw_change:{user.id}"
    for _ in range(SIGNUP_RATE_LIMIT):
        assert store.check_rate_limit(
            signup_scope, window=SIGNUP_RATE_WINDOW, limit=SIGNUP_RATE_LIMIT, now=now
        )
    for _ in range(PASSWORD_CHANGE_RATE_LIMIT):
        assert store.check_rate_limit(
            pw_scope, window=PASSWORD_CHANGE_RATE_WINDOW, limit=PASSWORD_CHANGE_RATE_LIMIT, now=now
        )

    # A login 62s later (past the 60s login window) prunes only its own scopes.
    later = now + 62
    result = store.login("luan", LUAN_PASS, "203.0.113.7", now=later)
    assert result.ok
    store.login("luan", "wrong-password-x", "203.0.113.7", now=later)
    store.login("nobody-here", "wrong-password-x", "203.0.113.8", now=later)

    assert not store.check_rate_limit(
        signup_scope, window=SIGNUP_RATE_WINDOW, limit=SIGNUP_RATE_LIMIT, now=later
    )
    assert not store.check_rate_limit(
        pw_scope, window=PASSWORD_CHANGE_RATE_WINDOW, limit=PASSWORD_CHANGE_RATE_LIMIT, now=later
    )
    with store.connect() as db:
        counts = {
            r["scope_key"]: r["n"]
            for r in db.execute("SELECT scope_key, COUNT(*) AS n FROM login_attempts GROUP BY scope_key")
        }
    assert counts[signup_scope] == SIGNUP_RATE_LIMIT
    assert counts[pw_scope] == PASSWORD_CHANGE_RATE_LIMIT

    # Login's own expired attempts are still pruned.
    store.login("luan", LUAN_PASS, "203.0.113.7", now=later + 120)
    with store.connect() as db:
        stale = db.execute(
            "SELECT COUNT(*) FROM login_attempts WHERE (scope_key LIKE 'slug%' OR scope_key LIKE 'invalid%')"
            " AND attempted_at <= ?",
            (later + 120 - 60,),
        ).fetchone()[0]
    assert stale == 0


def test_password_edge_whitespace_rejected_on_store(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "ws.sqlite3", PEPPER)
    user = store.create_user("luan", "Luan", LUAN_PASS)
    code, _ = store.create_beta_invite(max_uses=5)

    for bad in (" senha-com-espaco", "senha-com-espaco ", "\tsenha-com-tab1"):
        with pytest.raises(BetaInviteError) as exc_info:
            store.redeem_beta_invite_and_create_user(code, "joao", "João", bad)
        assert exc_info.value.code == "password_whitespace"
        assert str(exc_info.value) == PASSWORD_WHITESPACE_MESSAGE
        with pytest.raises(PasswordWhitespaceError):
            store.change_user_password(user.id, LUAN_PASS, bad)

    # Inner spaces are fine; nothing was consumed by the rejected attempts.
    joao, _token = store.redeem_beta_invite_and_create_user(code, "joao", "João", "senha com espaco")
    assert joao.slug == "joao"
    assert store.list_beta_invites()[0]["usesCount"] == 1
    assert store.login("luan", LUAN_PASS).ok


def test_http_password_edge_whitespace_returns_422(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _db_path, store = _make_sqlite_env(monkeypatch, tmp_path)
    code, _ = store.create_beta_invite(max_uses=1)
    expected = {"status": "rejected", "code": "password_whitespace", "message": PASSWORD_WHITESPACE_MESSAGE}

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        signup = client.post(
            "/api/signup",
            json={"inviteCode": code, "user": "joao", "displayName": "João", "password": "senha-segura-1 "},
            headers={"Origin": ORIGIN},
        )
        assert signup.status_code == 422
        assert signup.json() == expected
        assert store.get_user_by_slug("joao") is None

        headers = _login(client, "luan", LUAN_PASS)
        change = client.post(
            "/api/account/password",
            json={"currentPassword": LUAN_PASS, "newPassword": " nova-senha-segura"},
            headers=headers,
        )
        assert change.status_code == 422
        assert change.json() == expected
        assert client.get("/api/catalog").status_code == 200
    assert store.login("luan", LUAN_PASS).ok


def test_change_password_aborts_when_session_revoked_concurrently(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "race.sqlite3", PEPPER)
    user = store.create_user("luan", "Luan", LUAN_PASS)
    login = store.login("luan", LUAN_PASS)
    assert login.ok and login.token is not None
    session_hash = store.session_token_hash(login.token)

    # "Sair" lands while scrypt runs: the session row is gone before BEGIN IMMEDIATE.
    store.logout(login.token)
    with pytest.raises(SessionRevokedError):
        store.change_user_password(
            user.id, LUAN_PASS, "nova-senha-segura-1", current_session_hash=session_hash
        )

    assert store.login("luan", LUAN_PASS).ok
    assert not store.login("luan", "nova-senha-segura-1").ok
    with store.connect() as db:
        # Only the session from the verification login above; no rotated session was issued.
        assert db.execute("SELECT COUNT(*) FROM sessions WHERE user_id = ?", (user.id,)).fetchone()[0] == 1

    # Expired sessions count as revoked too.
    login2 = store.login("luan", LUAN_PASS)
    assert login2.token is not None
    with pytest.raises(SessionRevokedError):
        store.change_user_password(
            user.id,
            LUAN_PASS,
            "nova-senha-segura-1",
            current_session_hash=store.session_token_hash(login2.token),
            now=int(time.time()) + store.session_seconds + 5,
        )
    assert store.login("luan", LUAN_PASS).ok


def test_http_change_password_returns_401_when_logout_races_scrypt(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    db_path, store = _make_sqlite_env(monkeypatch, tmp_path)
    real_verify = sqlite_store_module.verify_secret

    def verify_then_concurrent_logout(code: str, stored: str) -> bool:
        ok = real_verify(code, stored)
        with sqlite3.connect(db_path) as conn:
            conn.execute("DELETE FROM sessions")
        return ok

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = _login(client, "luan", LUAN_PASS)
        monkeypatch.setattr(sqlite_store_module, "verify_secret", verify_then_concurrent_logout)
        res = client.post(
            "/api/account/password",
            json={"currentPassword": LUAN_PASS, "newPassword": "nova-senha-segura-2027"},
            headers=headers,
        )
        assert res.status_code == 401
        assert res.json() == {"status": "rejected", "code": "session_revoked"}
        monkeypatch.setattr(sqlite_store_module, "verify_secret", real_verify)

    assert store.login("luan", LUAN_PASS).ok
    assert not store.login("luan", "nova-senha-segura-2027").ok
    with store.connect() as db:
        luan = store.get_user_by_slug("luan")
        assert luan is not None
        assert db.execute("SELECT COUNT(*) FROM sessions WHERE user_id = ?", (luan.id,)).fetchone()[0] == 1


def test_signup_session_is_created_in_the_same_transaction(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    store = SqliteShapeStore(tmp_path / "atomic.sqlite3", PEPPER)
    code, info = store.create_beta_invite(max_uses=2)

    def boom(_nbytes: int | None = None) -> str:
        raise RuntimeError("session token generation failed")

    monkeypatch.setattr(sqlite_store_module.secrets, "token_urlsafe", boom)
    with pytest.raises(RuntimeError):
        store.redeem_beta_invite_and_create_user(code, "joao", "João", "senha-segura-123")
    monkeypatch.undo()

    # All or nothing: no user, no profile, no invite use, no session.
    assert store.get_user_by_slug("joao") is None
    with store.connect() as db:
        assert (
            db.execute("SELECT uses_count FROM beta_invites WHERE id = ?", (info["id"],)).fetchone()[0] == 0
        )
        assert db.execute("SELECT COUNT(*) FROM profiles").fetchone()[0] == 0
        assert db.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0

    joao, token = store.redeem_beta_invite_and_create_user(code, "joao", "João", "senha-segura-123")
    active = store.active_session(token)
    assert active is not None and active.user_id == joao.id


FUNNEL_KEYS = {
    "invite_id",
    "code_prefix",
    "signups",
    "eligible_7d",
    "activated_7d",
    "eligible_week3",
    "active_week3",
}
FUNNEL_DAY = 86400
# 2026-03-10 15:00 UTC, midday in America/Sao_Paulo (same calendar date in both).
FUNNEL_SIGNUP = int(datetime(2026, 3, 10, 15, 0, tzinfo=UTC).timestamp())


def _funnel_signup(store: SqliteShapeStore, code: str, slug: str, *, now: int) -> str:
    user, _token = store.redeem_beta_invite_and_create_user(code, slug, "Pessoa", "senha-segura-123", now=now)
    return user.id


def _log_workouts(store: SqliteShapeStore, user_id: str, *dates: str, undone_at: int | None = None) -> None:
    with store.connect(write=True) as db:
        for day in dates:
            db.execute(
                "INSERT INTO workout_logs (user_id, submission_id, workout_date, session_name,"
                " complete, undone_at, created_at) VALUES (?, ?, ?, 'Upper', 1, ?, 0)",
                (user_id, uuid.uuid4().hex, day, undone_at),
            )


def _log_meals(store: SqliteShapeStore, user_id: str, *dates: str) -> None:
    with store.connect(write=True) as db:
        for day in dates:
            db.execute(
                "INSERT INTO meal_logs (user_id, submission_id, meal_date, meal_name, items_json,"
                " created_at) VALUES (?, ?, ?, 'Almoço', '[]', 0)",
                (user_id, uuid.uuid4().hex, day),
            )


def test_beta_funnel_counts_signups_activation_and_week3(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "funnel.sqlite3", PEPPER)
    code, info = store.create_beta_invite(max_uses=5, note="Turma A", now=FUNNEL_SIGNUP)
    now = FUNNEL_SIGNUP + 25 * FUNNEL_DAY

    first = _funnel_signup(store, code, "pessoa-um", now=FUNNEL_SIGNUP)
    _log_workouts(store, first, "2026-03-10", "2026-03-12", "2026-03-15")  # days 0, 2, 5
    _log_meals(store, first, "2026-03-25")  # day 15
    second = _funnel_signup(store, code, "pessoa-dois", now=FUNNEL_SIGNUP)
    _log_meals(store, second, "2026-03-11", "2026-03-11", "2026-03-11")  # one distinct date
    # Signed up 2 days before `now`: activated already, but too young to count in any rate.
    third = _funnel_signup(store, code, "pessoa-tres", now=now - 2 * FUNNEL_DAY)
    _log_workouts(store, third, "2026-04-02", "2026-04-03", "2026-04-04")
    demo = store.create_user("demo", "Demo", LUAN_PASS, now=FUNNEL_SIGNUP)
    _log_workouts(store, demo.id, "2026-03-10", "2026-03-11", "2026-03-12", "2026-03-25")

    assert store.beta_funnel(now=now) == [
        {
            "invite_id": info["id"],
            "code_prefix": info["codePrefix"],
            "signups": 3,
            "eligible_7d": 2,
            "activated_7d": 1,
            "eligible_week3": 2,
            "active_week3": 1,
        }
    ]


def test_beta_funnel_window_edges_and_undone_workouts(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "edges.sqlite3", PEPPER)
    code, _info = store.create_beta_invite(max_uses=5, now=FUNNEL_SIGNUP)
    # Day 7 is outside the first week; days 13 and 21 are outside week 3.
    outside = _funnel_signup(store, code, "fora", now=FUNNEL_SIGNUP)
    _log_workouts(store, outside, "2026-03-10", "2026-03-11", "2026-03-17", "2026-03-23", "2026-03-31")
    undone = _funnel_signup(store, code, "desfeito", now=FUNNEL_SIGNUP)
    _log_workouts(store, undone, "2026-03-10", "2026-03-11")
    _log_workouts(store, undone, "2026-03-12", "2026-03-24", undone_at=FUNNEL_SIGNUP)
    # Days 6 and 14/20 are inside; a workout and a meal on one date count once.
    inside = _funnel_signup(store, code, "dentro", now=FUNNEL_SIGNUP)
    _log_workouts(store, inside, "2026-03-10", "2026-03-16")
    _log_meals(store, inside, "2026-03-10", "2026-03-13", "2026-03-30")

    (row,) = store.beta_funnel(now=FUNNEL_SIGNUP + 21 * FUNNEL_DAY)
    assert (row["eligible_7d"], row["activated_7d"]) == (3, 1)
    assert (row["eligible_week3"], row["active_week3"]) == (3, 1)

    (just_before,) = store.beta_funnel(now=FUNNEL_SIGNUP + 7 * FUNNEL_DAY - 1)
    assert (just_before["eligible_7d"], just_before["activated_7d"]) == (0, 0)
    assert (just_before["eligible_week3"], just_before["active_week3"]) == (0, 0)


def test_beta_funnel_uses_user_local_date(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "tz.sqlite3", PEPPER)
    # 02:30 UTC on 03-10 is still 23:30 on 03-09 in America/Sao_Paulo.
    signup = int(datetime(2026, 3, 10, 2, 30, tzinfo=UTC).timestamp())
    code, _info = store.create_beta_invite(max_uses=2, now=signup)
    user_id = _funnel_signup(store, code, "noturno", now=signup)
    # Local day 0 is 03-09 (UTC dating would drop it) and local day 14 is 03-23.
    _log_workouts(store, user_id, "2026-03-09", "2026-03-10", "2026-03-11")
    _log_meals(store, user_id, "2026-03-23")

    (row,) = store.beta_funnel(now=signup + 25 * FUNNEL_DAY)
    assert row["activated_7d"] == 1
    assert row["active_week3"] == 1


def test_beta_funnel_keeps_revoked_invites_and_has_no_personal_fields(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "revoked.sqlite3", PEPPER)
    revoked_code, revoked = store.create_beta_invite(max_uses=5, now=FUNNEL_SIGNUP)
    expired_code, expired = store.create_beta_invite(max_uses=5, expires_in_days=1, now=FUNNEL_SIGNUP + 1)
    _unused_code, unused_revoked = store.create_beta_invite(max_uses=5, now=FUNNEL_SIGNUP + 2)
    _active_code, unused_active = store.create_beta_invite(max_uses=5, now=FUNNEL_SIGNUP + 3)
    _funnel_signup(store, revoked_code, "saiu", now=FUNNEL_SIGNUP + 10)
    _funnel_signup(store, expired_code, "antigo", now=FUNNEL_SIGNUP + 10)
    assert store.revoke_beta_invite(revoked["id"])
    assert store.revoke_beta_invite(unused_revoked["id"])

    rows = store.beta_funnel(now=FUNNEL_SIGNUP + 25 * FUNNEL_DAY)

    # Newest first; an invite nobody used drops out once it is no longer active.
    assert [(r["invite_id"], r["signups"]) for r in rows] == [
        (unused_active["id"], 0),
        (expired["id"], 1),
        (revoked["id"], 1),
    ]
    assert all(set(r) == FUNNEL_KEYS for r in rows)


def test_beta_funnel_counts_deactivated_users(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "inactive.sqlite3", PEPPER)
    code, _info = store.create_beta_invite(max_uses=2, now=FUNNEL_SIGNUP)
    user_id = _funnel_signup(store, code, "pausado", now=FUNNEL_SIGNUP)
    _log_workouts(store, user_id, "2026-03-10", "2026-03-11", "2026-03-12", "2026-03-24")
    store.set_user_active("pausado", False)

    (row,) = store.beta_funnel(now=FUNNEL_SIGNUP + 25 * FUNNEL_DAY)
    assert (row["signups"], row["activated_7d"], row["active_week3"]) == (1, 1, 1)


def test_beta_funnel_survives_invalid_user_timezone(tmp_path: Path) -> None:
    # One bad timezone row must not abort the whole export; it falls back to Sao Paulo.
    store = SqliteShapeStore(tmp_path / "badtz.sqlite3", PEPPER)
    code, _info = store.create_beta_invite(max_uses=3, now=FUNNEL_SIGNUP)
    bad = _funnel_signup(store, code, "fuso-ruim", now=FUNNEL_SIGNUP)
    empty = _funnel_signup(store, code, "fuso-vazio", now=FUNNEL_SIGNUP)
    with store.connect(write=True) as db:
        db.execute("UPDATE users SET timezone = 'Not/AZone' WHERE id = ?", (bad,))
        db.execute("UPDATE users SET timezone = '' WHERE id = ?", (empty,))
    _log_workouts(store, bad, "2026-03-10", "2026-03-11", "2026-03-12")

    (row,) = store.beta_funnel(now=FUNNEL_SIGNUP + 8 * FUNNEL_DAY)
    assert (row["signups"], row["eligible_7d"], row["activated_7d"]) == (2, 2, 1)


def test_read_beta_funnel_is_read_only_and_matches(tmp_path: Path) -> None:
    db_path = tmp_path / "ro.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    code, _info = store.create_beta_invite(max_uses=3, now=FUNNEL_SIGNUP)
    _funnel_signup(store, code, "leitura", now=FUNNEL_SIGNUP)
    now = FUNNEL_SIGNUP + 8 * FUNNEL_DAY
    assert SqliteShapeStore.read_beta_funnel(db_path, now=now) == store.beta_funnel(now=now)

    missing = tmp_path / "nao-existe.sqlite3"
    with pytest.raises(FileNotFoundError):
        SqliteShapeStore.read_beta_funnel(missing)
    assert not missing.exists()
