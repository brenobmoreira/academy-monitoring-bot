"""Phase 6 PR 4 tests: Personal Access Tokens (PATs) + MCP Streamable HTTP (/mcp)."""

from __future__ import annotations

import json
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.mcp_server import MCP_MAX_BATCH_SIZE, MCP_MAX_BODY_BYTES, MCP_PROTOCOL_VERSION
from agent.storage.sqlite_store import (
    API_TOKEN_MAX_ACTIVE,
    API_TOKEN_PREFIX,
    SCHEMA_VERSION,
    ApiTokenLimitError,
    ApiTokenValidationError,
    SqliteShapeStore,
)

ORIGIN = "https://shape.example.test"
PEPPER = "phase6-mcp-connect-ai-test-pepper-0123456789"
LUAN_CODE = "luan-secret-code-1234567890"
BRENO_CODE = "breno-secret-code-0987654321"


def _make_sqlite_env(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    *,
    luan_tz: str = "America/Sao_Paulo",
    breno_tz: str = "America/Sao_Paulo",
) -> tuple[Path, SqliteShapeStore]:
    db_path = tmp_path / "shape_phase6_mcp.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    store.create_user("luan", "Luan", LUAN_CODE, timezone=luan_tz)
    store.create_user("breno", "Breno", BRENO_CODE, timezone=breno_tz)
    for key, value in {
        "SHAPE_BACKEND": "sqlite",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_SQLITE_DB": str(db_path),
        "SHAPE_SESSION_PEPPER": PEPPER,
    }.items():
        monkeypatch.setenv(key, value)
    return db_path, store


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


def _mcp_post(
    client: TestClient,
    token: str,
    payload: dict[str, Any] | list[Any],
    *,
    headers: dict[str, str] | None = None,
) -> Any:
    req_headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }
    if headers:
        req_headers.update(headers)
    return client.post("/mcp", content=json.dumps(payload), headers=req_headers)


def test_atomic_migration_v3_to_v4_preserves_data_and_is_idempotent(tmp_path: Path) -> None:
    db_path = tmp_path / "v3_upgrade.sqlite3"
    store_initial = SqliteShapeStore(db_path, PEPPER)
    u = store_initial.create_user("luan", "Luan", LUAN_CODE)

    # Simulate a v3 database by dropping api_tokens and setting user_version = 3
    with sqlite3.connect(db_path) as conn:
        conn.execute("DROP TABLE IF EXISTS api_tokens")
        conn.execute("PRAGMA user_version = 3")
        conn.commit()

    # Re-open store -> atomic v3 -> v4 migration
    store = SqliteShapeStore(db_path, PEPPER)
    with store.connect() as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 4
        tables = {
            r["name"] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        assert "api_tokens" in tables
        indexes = {
            r["name"] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'index'").fetchall()
        }
        assert "idx_api_tokens_user_active" in indexes
        # User data preserved
        assert db.execute("SELECT slug FROM users WHERE id = ?", (u.id,)).fetchone()["slug"] == "luan"

    # Re-opening again is completely idempotent
    store2 = SqliteShapeStore(db_path, PEPPER)
    assert store2.get_user_by_slug("luan") is not None


def test_store_pat_lifecycle_security_and_limits(tmp_path: Path) -> None:
    db_path = tmp_path / "pat_store.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    luan = store.create_user("luan", "Luan", LUAN_CODE)
    breno = store.create_user("breno", "Breno", BRENO_CODE)
    now = int(time.time())

    # Validation errors
    with pytest.raises(ApiTokenValidationError):
        store.create_api_token(luan.id, "   ")
    with pytest.raises(ApiTokenValidationError):
        store.create_api_token(luan.id, "x" * 49)
    with pytest.raises(ApiTokenValidationError):
        store.create_api_token(luan.id, "Claude", scope="admin")
    with pytest.raises(ApiTokenValidationError):
        store.create_api_token(luan.id, "Claude", expires_at=now - 10, now=now)

    raw, info = store.create_api_token(luan.id, "  Claude Desktop  ", scope="read", now=now)
    assert raw.startswith(API_TOKEN_PREFIX)
    assert info["name"] == "Claude Desktop"
    assert info["scope"] == "read"
    assert info["tokenPrefix"].startswith(API_TOKEN_PREFIX)
    assert "token" not in info
    assert "token_hash" not in info

    # Raw token is NEVER stored in SQLite
    with store.connect() as db:
        row = db.execute(
            "SELECT token_hash, token_prefix FROM api_tokens WHERE id = ?",
            (info["id"],),
        ).fetchone()
        assert row is not None
        assert row["token_hash"] != raw
        assert raw not in str(row["token_hash"])
        assert raw not in str(row["token_prefix"])

    # List returns active tokens without secret/hash
    listed = store.list_api_tokens(luan.id, now=now)
    assert len(listed) == 1
    assert listed[0]["id"] == info["id"]
    assert "token" not in listed[0] and "token_hash" not in listed[0]
    assert store.list_api_tokens(breno.id, now=now) == []

    # Authenticate updates last_used_at
    auth = store.authenticate_api_token(raw, now=now + 60)
    assert auth is not None
    auth_user, auth_info = auth
    assert auth_user["user_id"] == luan.id
    assert auth_info["lastUsedAt"] == now + 60

    # Cross-user revoke fails
    assert store.revoke_api_token(breno.id, info["id"], now=now + 61) is False
    assert store.authenticate_api_token(raw, now=now + 62) is not None

    # Owner revoke succeeds and blocks auth
    assert store.revoke_api_token(luan.id, info["id"], now=now + 63) is True
    assert store.revoke_api_token(luan.id, info["id"], now=now + 64) is False
    assert store.authenticate_api_token(raw, now=now + 65) is None

    # Expired token rejected
    exp_raw, _ = store.create_api_token(luan.id, "Temp", scope="read", expires_at=now + 100, now=now)
    assert store.authenticate_api_token(exp_raw, now=now + 50) is not None
    assert store.authenticate_api_token(exp_raw, now=now + 100) is None

    # Inactive user rejected
    raw_breno, _ = store.create_api_token(breno.id, "Breno AI", scope="read", now=now)
    assert store.authenticate_api_token(raw_breno, now=now + 1) is not None
    store.set_user_active("breno", False, now=now + 2)
    assert store.authenticate_api_token(raw_breno, now=now + 3) is None

    # Limit of 10 active tokens per user
    for i in range(API_TOKEN_MAX_ACTIVE):
        store.create_api_token(luan.id, f"Key {i}", scope="read", now=now + 200 + i)
    with pytest.raises(ApiTokenLimitError):
        store.create_api_token(luan.id, "Key 11", scope="read", now=now + 300)


def test_capabilities_and_sheet_mode_501(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _make_sqlite_env(monkeypatch, tmp_path)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        caps = client.get("/api/capabilities")
        assert caps.status_code == 200
        assert caps.json()["features"]["aiConnect"] is True

    # Sheet mode: aiConnect=False, /api/tokens and /mcp return 501
    for key, value in {
        "SHAPE_BACKEND": "sheet",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_PILOT_ACCESS_CODE": "a-long-fixture-code-never-used-in-production",
        "SHAPE_PILOT_DB": str(tmp_path / "pilot_sheet_mcp.sqlite3"),
        "SHEET_API_URL": "https://sheet.example.test/exec",
        "SHEET_API_KEY": "sheet-fixture-secret",
    }.items():
        monkeypatch.setenv(key, value)

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        caps = client.get("/api/capabilities")
        assert caps.status_code == 200
        assert caps.json()["features"]["aiConnect"] is False

        assert client.get("/api/tokens").status_code == 501
        r_p = client.post("/api/tokens", json={"name": "Claude"}, headers={"Origin": ORIGIN})
        assert r_p.status_code == 501
        r_d = client.delete(
            "/api/tokens/00000000-0000-0000-0000-000000000000",
            headers={"Origin": ORIGIN},
        )
        assert r_d.status_code == 501
        assert client.get("/mcp").status_code == 501
        assert client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"}).status_code == 501


def test_rest_api_tokens_crud_isolation_limit_and_pat_blocking(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _make_sqlite_env(monkeypatch, tmp_path)

    with (
        TestClient(workout_asgi.app, base_url=ORIGIN) as client_a,
        TestClient(workout_asgi.app, base_url=ORIGIN) as client_b,
    ):
        # Unauthenticated rejected
        assert client_a.get("/api/tokens").status_code == 401

        headers_a = _login(client_a, "luan", LUAN_CODE)
        headers_b = _login(client_b, "breno", BRENO_CODE)

        # Initial list
        r_list = client_a.get("/api/tokens", headers=headers_a)
        assert r_list.status_code == 200
        assert r_list.headers["Cache-Control"] == "no-store"
        assert r_list.json() == {"tokens": [], "mcpPath": "/mcp", "maxActive": 10}

        # Validation errors
        assert client_a.post("/api/tokens", json={"name": ""}, headers=headers_a).status_code == 422
        assert client_a.post("/api/tokens", json={"name": "x" * 49}, headers=headers_a).status_code == 422
        r_bad_scope = client_a.post(
            "/api/tokens",
            json={"name": "Claude", "scope": "root"},
            headers=headers_a,
        )
        assert r_bad_scope.status_code == 422

        # Create PAT for user A
        r_create = client_a.post(
            "/api/tokens",
            json={"name": "Claude", "scope": "read"},
            headers=headers_a,
        )
        assert r_create.status_code == 201
        assert r_create.headers["Cache-Control"] == "no-store"
        body = r_create.json()
        raw_pat = body["token"]
        tok_id = body["tokenInfo"]["id"]
        assert raw_pat.startswith(API_TOKEN_PREFIX)
        assert body["tokenInfo"]["scope"] == "read"

        # PAT must NEVER authenticate on /api/tokens (with or without session cookie)
        pat_headers = {"Authorization": f"Bearer {raw_pat}", "Origin": ORIGIN}
        with TestClient(workout_asgi.app, base_url=ORIGIN) as anon:
            assert anon.get("/api/tokens", headers=pat_headers).status_code in (401, 403)
            r_esc = anon.post("/api/tokens", json={"name": "Escalate"}, headers=pat_headers)
            assert r_esc.status_code in (401, 403)
            assert anon.delete(f"/api/tokens/{tok_id}", headers=pat_headers).status_code in (401, 403)
        r_mix = client_a.get("/api/tokens", headers={**headers_a, "Authorization": f"Bearer {raw_pat}"})
        assert r_mix.status_code == 403

        # User B cannot see or revoke User A's token
        assert client_b.get("/api/tokens", headers=headers_b).json()["tokens"] == []
        r_del_b = client_b.delete(f"/api/tokens/{tok_id}", headers=headers_b)
        assert r_del_b.status_code == 404
        assert r_del_b.json() == {"error": "not_found"}

        # Limit 10 active tokens -> 11th returns 409 limit_reached
        for i in range(9):
            res = client_a.post("/api/tokens", json={"name": f"AI {i}"}, headers=headers_a)
            assert res.status_code == 201
        r_limit = client_a.post("/api/tokens", json={"name": "AI 11"}, headers=headers_a)
        assert r_limit.status_code == 409
        assert r_limit.json()["code"] == "limit_reached"

        # Revoke works for owner
        r_del_a = client_a.delete(f"/api/tokens/{tok_id}", headers=headers_a)
        assert r_del_a.status_code == 200
        assert r_del_a.headers["Cache-Control"] == "no-store"
        assert r_del_a.json() == {"revoked": True, "id": tok_id}

        # Second revoke returns 404
        assert client_a.delete(f"/api/tokens/{tok_id}", headers=headers_a).status_code == 404


def test_mcp_protocol_errors_and_all_7_tools_multi_tenant(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _, store = _make_sqlite_env(monkeypatch, tmp_path)
    luan = store.get_user_by_slug("luan")
    breno = store.get_user_by_slug("breno")
    assert luan is not None and breno is not None

    # Seed distinct data for Luan and Breno
    store.upsert_profile(
        luan.id,
        None,
        None,
        {
            "profile": {"name": "Luan", "heightCm": 178},
            "goals": {"kcal": 2400, "protein": 180, "waterL": 3.0},
        },
    )
    store.upsert_profile(
        breno.id,
        None,
        None,
        {
            "profile": {"name": "Breno", "heightCm": 182},
            "goals": {"kcal": 2900, "protein": 200, "waterL": 3.5},
        },
    )
    store.replace_training_plan(
        luan.id,
        "Upper Lower Luan",
        ["Upper A"],
        [
            {
                "session": "Upper A",
                "exercise": "Supino Reto",
                "group": "Peito",
                "work_sets": 4,
                "reps_min": 6,
                "reps_max": 8,
            }
        ],
    )
    store.create_league(luan.id, "Liga do Luan")
    store.create_league(breno.id, "Liga Secreta do Breno")

    tok_luan_read, tok_luan_read_info = store.create_api_token(luan.id, "Luan Read", scope="read")
    tok_luan_rw, _ = store.create_api_token(luan.id, "Luan RW", scope="read_write")
    tok_breno_read, _ = store.create_api_token(breno.id, "Breno Read", scope="read")

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        # GET /mcp -> 405 with Allow: POST
        r_get = client.get("/mcp")
        assert r_get.status_code == 405
        assert r_get.headers["Allow"] == "POST"
        assert r_get.headers["Cache-Control"] == "no-store"

        # Auth errors -> 401 + WWW-Authenticate
        for bad_headers in [
            {},
            {"Authorization": "Basic abc"},
            {"Authorization": "Bearer not-a-pat"},
            {"Authorization": f"Bearer {API_TOKEN_PREFIX}invalid_token_value_1234567890"},
        ]:
            r_unauth = client.post(
                "/mcp",
                json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
                headers=bad_headers,
            )
            assert r_unauth.status_code == 401
            assert 'Bearer realm="shape-mcp"' in r_unauth.headers["WWW-Authenticate"]
            assert r_unauth.headers["Cache-Control"] == "no-store"

        # Non-JSON Content-Type -> 415
        r_ct = client.post(
            "/mcp",
            content='{"jsonrpc":"2.0","id":1,"method":"ping"}',
            headers={"Authorization": f"Bearer {tok_luan_read}", "Content-Type": "text/plain"},
        )
        assert r_ct.status_code == 415

        # Payload > 64 KiB -> 413
        big_val = "a" * (MCP_MAX_BODY_BYTES + 10)
        oversized = '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"' + big_val + '"}}'
        r_big = client.post(
            "/mcp",
            content=oversized,
            headers={"Authorization": f"Bearer {tok_luan_read}", "Content-Type": "application/json"},
        )
        assert r_big.status_code == 413

        # Parse error (-32700)
        r_parse = client.post(
            "/mcp",
            content="{broken-json",
            headers={"Authorization": f"Bearer {tok_luan_read}", "Content-Type": "application/json"},
        )
        assert r_parse.json()["error"]["code"] == -32700

        # Invalid Request (-32600)
        r_inv = _mcp_post(client, tok_luan_read, {"jsonrpc": "1.0", "id": 1, "method": "ping"})
        assert r_inv.json()["error"]["code"] == -32600

        # Notification (no id) -> 202 Accepted empty body
        r_notif = _mcp_post(client, tok_luan_read, {"jsonrpc": "2.0", "method": "notifications/initialized"})
        assert r_notif.status_code == 202
        assert r_notif.content == b""
        assert r_notif.headers["Cache-Control"] == "no-store"

        # initialize & ping
        r_init = _mcp_post(client, tok_luan_read, {"jsonrpc": "2.0", "id": 1, "method": "initialize"})
        assert r_init.status_code == 200
        init_res = r_init.json()["result"]
        assert init_res["protocolVersion"] == MCP_PROTOCOL_VERSION
        assert init_res["serverInfo"]["name"] == "shape-mcp"
        assert init_res["capabilities"]["tools"]["listChanged"] is False

        r_ping = _mcp_post(client, tok_luan_read, {"jsonrpc": "2.0", "id": 2, "method": "ping"})
        assert r_ping.json()["result"] == {}

        # tools/list respects scope
        r_tools_read = _mcp_post(client, tok_luan_read, {"jsonrpc": "2.0", "id": 3, "method": "tools/list"})
        read_names = [t["name"] for t in r_tools_read.json()["result"]["tools"]]
        assert read_names == [
            "get_profile_and_goals",
            "get_training_plan",
            "get_progress_summary",
            "get_day_summary",
            "list_leagues",
        ]

        r_tools_rw = _mcp_post(client, tok_luan_rw, {"jsonrpc": "2.0", "id": 4, "method": "tools/list"})
        rw_names = [t["name"] for t in r_tools_rw.json()["result"]["tools"]]
        assert len(rw_names) == 7
        assert "log_water" in rw_names and "log_checkin" in rw_names

        # 1. get_profile_and_goals (multi-tenant isolation)
        r_prof_a = _mcp_post(
            client,
            tok_luan_read,
            {"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "get_profile_and_goals"}},
        )
        prof_a = r_prof_a.json()["result"]
        assert prof_a["isError"] is False
        assert prof_a["structuredContent"]["account"]["slug"] == "luan"
        assert prof_a["structuredContent"]["goals"]["kcal"] == 2400

        r_prof_b = _mcp_post(
            client,
            tok_breno_read,
            {"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {"name": "get_profile_and_goals"}},
        )
        assert r_prof_b.json()["result"]["structuredContent"]["account"]["slug"] == "breno"
        assert r_prof_b.json()["result"]["structuredContent"]["goals"]["kcal"] == 2900

        # 2. get_training_plan
        r_plan = _mcp_post(
            client,
            tok_luan_read,
            {"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": "get_training_plan"}},
        )
        assert r_plan.json()["result"]["isError"] is False
        assert r_plan.json()["result"]["structuredContent"]["plan"]["name"] == "Upper Lower Luan"

        # 3. get_progress_summary
        r_prog = _mcp_post(
            client,
            tok_luan_read,
            {
                "jsonrpc": "2.0",
                "id": 8,
                "method": "tools/call",
                "params": {"name": "get_progress_summary", "arguments": {"weeks": 8}},
            },
        )
        assert r_prog.json()["result"]["isError"] is False
        prog_sc = r_prog.json()["result"]["structuredContent"]
        assert prog_sc["weeks"] == 8
        assert "streak" in prog_sc and "heatmap" in prog_sc

        # 4. list_leagues (multi-tenant isolation)
        r_lg_a = _mcp_post(
            client,
            tok_luan_read,
            {"jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": {"name": "list_leagues"}},
        )
        lg_names_a = [lg["league"]["name"] for lg in r_lg_a.json()["result"]["structuredContent"]["leagues"]]
        assert lg_names_a == ["Liga do Luan"]

        # Scope read blocks write tools
        r_denied_w = _mcp_post(
            client,
            tok_luan_read,
            {
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {"name": "log_water", "arguments": {"ml": 500}},
            },
        )
        assert r_denied_w.json()["result"]["isError"] is True
        assert r_denied_w.json()["result"]["structuredContent"]["error"] == "permission_denied"

        r_denied_ck = _mcp_post(
            client,
            tok_luan_read,
            {
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {"name": "log_checkin", "arguments": {"weight_kg": 80.5}},
            },
        )
        assert r_denied_ck.json()["result"]["isError"] is True
        assert r_denied_ck.json()["result"]["structuredContent"]["error"] == "permission_denied"

        # 6. log_water with read_write token
        r_water = _mcp_post(
            client,
            tok_luan_rw,
            {
                "jsonrpc": "2.0",
                "id": 12,
                "method": "tools/call",
                "params": {"name": "log_water", "arguments": {"ml": 600, "date": "2026-04-10"}},
            },
        )
        w_res = r_water.json()["result"]
        assert w_res["isError"] is False
        assert w_res["structuredContent"]["water"]["totalMl"] == 600

        # Invalid ml rejected
        r_bad_w = _mcp_post(
            client,
            tok_luan_rw,
            {
                "jsonrpc": "2.0",
                "id": 13,
                "method": "tools/call",
                "params": {"name": "log_water", "arguments": {"ml": 10}},
            },
        )
        assert r_bad_w.json()["result"]["isError"] is True

        # 7. log_checkin with read_write token (only persisted fields; notes rejected)
        r_ck_notes = _mcp_post(
            client,
            tok_luan_rw,
            {
                "jsonrpc": "2.0",
                "id": 130,
                "method": "tools/call",
                "params": {
                    "name": "log_checkin",
                    "arguments": {
                        "weight_kg": 79.4,
                        "notes": "Jejum",
                        "date": "2026-04-10",
                    },
                },
            },
        )
        ck_notes_res = r_ck_notes.json()["result"]
        assert ck_notes_res["isError"] is True
        assert ck_notes_res["structuredContent"]["error"] == "invalid_arguments"
        assert "notes" in ck_notes_res["structuredContent"]["message"]

        r_ck = _mcp_post(
            client,
            tok_luan_rw,
            {
                "jsonrpc": "2.0",
                "id": 14,
                "method": "tools/call",
                "params": {
                    "name": "log_checkin",
                    "arguments": {
                        "weight_kg": 79.4,
                        "waist_cm": 81.5,
                        "date": "2026-04-10",
                    },
                },
            },
        )
        ck_res = r_ck.json()["result"]
        assert ck_res["isError"] is False
        assert ck_res["structuredContent"]["checkin"]["weightKg"] == 79.4
        assert ck_res["structuredContent"]["checkin"]["waistCm"] == 81.5
        assert "notes" not in ck_res["structuredContent"]

        # 5. get_day_summary reflects water + checkin for Luan, and NOT for Breno
        r_day_a = _mcp_post(
            client,
            tok_luan_read,
            {
                "jsonrpc": "2.0",
                "id": 15,
                "method": "tools/call",
                "params": {"name": "get_day_summary", "arguments": {"date": "2026-04-10"}},
            },
        )
        day_a = r_day_a.json()["result"]["structuredContent"]
        assert day_a["water"]["totalMl"] == 600
        assert day_a["checkin"]["weightKg"] == 79.4

        r_day_b = _mcp_post(
            client,
            tok_breno_read,
            {
                "jsonrpc": "2.0",
                "id": 16,
                "method": "tools/call",
                "params": {"name": "get_day_summary", "arguments": {"date": "2026-04-10"}},
            },
        )
        day_b = r_day_b.json()["result"]["structuredContent"]
        assert day_b["water"]["totalMl"] == 0
        assert day_b["checkin"] is None

        # Revoked token immediately gets 401 on /mcp
        assert store.revoke_api_token(luan.id, tok_luan_read_info["id"]) is True
        r_revoked = _mcp_post(client, tok_luan_read, {"jsonrpc": "2.0", "id": 17, "method": "ping"})
        assert r_revoked.status_code == 401


def test_mcp_respects_account_civil_timezone(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    # Pacific/Kiritimati (UTC+14) and Pacific/Honolulu (UTC-10) are 24h apart -> always different civil dates!
    _, store = _make_sqlite_env(
        monkeypatch,
        tmp_path,
        luan_tz="Pacific/Kiritimati",
        breno_tz="Pacific/Honolulu",
    )
    luan = store.get_user_by_slug("luan")
    breno = store.get_user_by_slug("breno")
    assert luan is not None and breno is not None

    tok_luan, _ = store.create_api_token(luan.id, "Kiritimati", scope="read_write")
    tok_breno, _ = store.create_api_token(breno.id, "Honolulu", scope="read_write")

    expected_luan = datetime.now(ZoneInfo("Pacific/Kiritimati")).date().isoformat()
    expected_breno = datetime.now(ZoneInfo("Pacific/Honolulu")).date().isoformat()
    assert expected_luan != expected_breno

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        r_a = _mcp_post(
            client,
            tok_luan,
            {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "get_day_summary"}},
        )
        r_b = _mcp_post(
            client,
            tok_breno,
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "get_day_summary"}},
        )
        assert r_a.json()["result"]["structuredContent"]["date"] == expected_luan
        assert r_b.json()["result"]["structuredContent"]["date"] == expected_breno


def test_mcp_jsonrpc_batch_requests(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _, store = _make_sqlite_env(monkeypatch, tmp_path)
    luan = store.get_user_by_slug("luan")
    assert luan is not None
    tok, _ = store.create_api_token(luan.id, "Batch Client", scope="read_write")

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        # Empty batch -> 400 with -32600
        r_empty = _mcp_post(client, tok, [])
        assert r_empty.status_code == 400
        assert r_empty.headers["Cache-Control"] == "no-store"
        assert r_empty.json()["error"]["code"] == -32600

        # Oversized batch -> 400 with -32600
        too_many = [{"jsonrpc": "2.0", "id": i, "method": "ping"} for i in range(MCP_MAX_BATCH_SIZE + 1)]
        r_over = _mcp_post(client, tok, too_many)
        assert r_over.status_code == 400
        assert r_over.json()["error"]["code"] == -32600

        # Notifications-only batch -> 202 Accepted empty body
        r_notifs = _mcp_post(
            client,
            tok,
            [
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                {"jsonrpc": "2.0", "method": "notifications/cancelled"},
            ],
        )
        assert r_notifs.status_code == 202
        assert r_notifs.content == b""
        assert r_notifs.headers["Cache-Control"] == "no-store"

        # Mixed batch: ping + tools/list + notification + invalid non-dict item
        r_mixed = _mcp_post(
            client,
            tok,
            [
                {"jsonrpc": "2.0", "id": 1, "method": "ping"},
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
                "not-an-object",
            ],
        )
        assert r_mixed.status_code == 200
        assert r_mixed.headers["Cache-Control"] == "no-store"
        body = r_mixed.json()
        assert isinstance(body, list) and len(body) == 3
        assert body[0] == {"jsonrpc": "2.0", "id": 1, "result": {}}
        assert body[1]["id"] == 2
        tool_defs = body[1]["result"]["tools"]
        checkin_schema = next(t["inputSchema"] for t in tool_defs if t["name"] == "log_checkin")
        assert "notes" not in checkin_schema["properties"]
        assert checkin_schema["additionalProperties"] is False
        assert body[2]["id"] is None
        assert body[2]["error"]["code"] == -32600


def test_mcp_origin_header_validation(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _, store = _make_sqlite_env(monkeypatch, tmp_path)
    luan = store.get_user_by_slug("luan")
    assert luan is not None
    tok, _ = store.create_api_token(luan.id, "Origin Client", scope="read")

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        # Missing Origin (CLI / Claude Desktop / server-to-server) -> allowed
        r_no_origin = _mcp_post(client, tok, {"jsonrpc": "2.0", "id": 1, "method": "ping"})
        assert r_no_origin.status_code == 200
        assert r_no_origin.json()["result"] == {}

        # Authorized Origin (exact and default-port/case normalized) -> allowed
        r_ok = _mcp_post(
            client,
            tok,
            {"jsonrpc": "2.0", "id": 2, "method": "ping"},
            headers={"Origin": ORIGIN},
        )
        assert r_ok.status_code == 200
        assert r_ok.json()["result"] == {}

        r_ok_norm = _mcp_post(
            client,
            tok,
            {"jsonrpc": "2.0", "id": 3, "method": "ping"},
            headers={"Origin": "HTTPS://SHAPE.EXAMPLE.TEST:443"},
        )
        assert r_ok_norm.status_code == 200

        # Unauthorized Origins -> 403 Forbidden with Cache-Control: no-store
        for bad_origin in ("https://evil.example", "*", "null", "http://shape.example.test"):
            r_bad = _mcp_post(
                client,
                tok,
                {"jsonrpc": "2.0", "id": 4, "method": "ping"},
                headers={"Origin": bad_origin},
            )
            assert r_bad.status_code == 403
            assert r_bad.headers["Cache-Control"] == "no-store"

        r_get_bad = client.get("/mcp", headers={"Origin": "https://evil.example"})
        assert r_get_bad.status_code == 403
        assert r_get_bad.headers["Cache-Control"] == "no-store"
