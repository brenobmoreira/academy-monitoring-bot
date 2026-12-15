"""Exercise the same child-process protocol as the offline browser rehearsal."""

import json
import os
import subprocess
import sys
from pathlib import Path
from threading import Timer
from typing import Any

AGENT = Path(__file__).resolve().parents[1]
ORIGIN = "https://shape.test"


def test_beta_fixture_protocol(tmp_path: Path) -> None:
    outside = tmp_path / "must-not-open.sqlite3"
    env = {key: os.environ[key] for key in ("SYSTEMROOT", "WINDIR") if key in os.environ}
    env.update(
        PYTHONUTF8="1",
        PYTHONPATH="src",
        TMPDIR=str(tmp_path),
        TEMP=str(tmp_path),
        TMP=str(tmp_path),
        SHAPE_BACKEND="sheet",
        SHAPE_SQLITE_DB=str(outside),
        SHAPE_PILOT_ORIGIN="https://ignored.test",
        SHAPE_DEFAULT_USER="ignored",
        LITELLM_MODE="DEV",
    )
    with subprocess.Popen(
        [sys.executable, "-u", "scripts/shape_beta_fixture.py"],
        cwd=AGENT,
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        encoding="utf-8",
    ) as child:
        assert child.stdin and child.stdout and child.stderr
        writer, reader = child.stdin, child.stdout

        def read_reply() -> dict[str, Any]:
            # Bound the handshake too. Killing the fixture unblocks a stuck pipe on Windows.
            timeout = Timer(120, child.kill)
            timeout.start()
            try:
                line = reader.readline()
                assert line, "Beta fixture exited or timed out before replying"
                return json.loads(line)
            finally:
                timeout.cancel()
                timeout.join()

        ready = read_reply()
        assert ready["ready"] is True
        assert len({ready["invite"], ready["revoked"], ready["second"]}) == 3
        (directory,) = tmp_path.glob("shape-beta-*")
        assert (directory / "beta.sqlite3").is_file()
        request_id = 0

        def call(
            path: str, status: int, method: str = "GET", body: str = "", **headers: str
        ) -> dict[str, Any]:
            nonlocal request_id
            request_id += 1
            line = {"id": request_id, "path": path, "method": method, "headers": headers, "body": body}
            print(json.dumps(line, ensure_ascii=False), file=writer, flush=True)
            reply = read_reply()
            assert reply["id"] == request_id
            assert reply["status"] == status
            return reply

        def signup(key: str, user: str, status: int) -> str:
            payload = {
                "inviteCode": ready[key],
                "user": user,
                "displayName": f"Ensaio João {user}",
                "password": "apenas-ensaio-123",
            }
            headers = {"Origin": ORIGIN, "Content-Type": "application/json"}
            reply = call("/api/signup", status, "POST", json.dumps(payload, ensure_ascii=False), **headers)
            data = json.loads(reply["body"])
            if status == 403:
                assert data["code"] == "invalid_invite"
                assert "set-cookie" not in reply["headers"]
                return ""
            assert data == {"ok": True, "account": user, "displayName": payload["displayName"]}
            assert reply["headers"]["cache-control"] == "no-store"
            cookie = reply["headers"]["set-cookie"]
            assert "HttpOnly" in cookie and "Secure" in cookie and "Path=/api" in cookie
            return cookie.split(";", 1)[0]

        signup("revoked", "recusado", 403)
        first = signup("invite", "teste1", 201)
        call("/api/catalog", 401)
        signup("invite", "repetido", 403)
        second = signup("second", "teste2", 201)
        call("/api/catalog", 401)
        one = json.loads(call("/api/catalog", 200, Cookie=first)["body"])["account"]
        two = json.loads(call("/api/catalog", 200, Cookie=second)["body"])["account"]
        assert one != two
        account = {"X-Shape-Account": one}
        call("/api/plan", 409, Cookie=second, **account)
        plan = call("/api/plan", 200, Cookie=first, **account)
        assert json.loads(plan["body"])["plan"] == {"id": None, "name": "Minha Ficha", "sessions": []}
        change = {"currentPassword": "apenas-ensaio-123", "newPassword": "nova-senha-ensaio-456"}
        headers = {"Origin": ORIGIN, "Content-Type": "application/json", "Cookie": first, **account}
        changed = call("/api/account/password", 200, "POST", json.dumps(change), **headers)
        rotated = changed["headers"]["set-cookie"].split(";", 1)[0]
        assert rotated != first
        call("/api/catalog", 401, Cookie=first)
        call("/api/catalog", 200, Cookie=rotated, **account)
        call("/api/session", 200, "DELETE", Cookie=rotated, Origin=ORIGIN)
        call("/api/catalog", 401, Cookie=rotated)
        call("/api/catalog", 200, Cookie=second)

        print("never-log-this", file=writer, flush=True)
        assert read_reply()["status"] == 400
        for path in ("/mcp", "//else.test/api/healthz", "https://else.test/api/", "/api/%2e%2e/mcp"):
            call(path, 400, body="never-log-this")
        call("/api/healthz", 400, Host="else.test")
        call("/api/unknown", 404)
        call("/api/healthz", 405, "PATCH")
        call("/api/healthz/", 307)
        call("/api/healthz?check=1", 200)
        writer.close()
        assert child.wait(timeout=30) == 0
        assert reader.read() == ""
        assert "never-log-this" not in child.stderr.read()
    assert not directory.exists()
    assert not outside.exists()
