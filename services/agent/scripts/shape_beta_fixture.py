"""Offline JSON Lines bridge to Shape's real ASGI app. Run only as a child process.

From services/agent with PYTHONUTF8=1 and PYTHONPATH=src:
    .venv/Scripts/python.exe -u scripts/shape_beta_fixture.py

After the ready line, send one request per line, for example:
    {"id":1,"method":"GET","path":"/api/healthz","headers":{},"body":""}
Close stdin to discard the accounts and database.
"""

from __future__ import annotations

import json
import logging
import os
import secrets
import sys
from contextlib import chdir, redirect_stderr, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING, Any
from urllib.parse import unquote

if TYPE_CHECKING:
    from starlette.testclient import TestClient

ORIGIN = "https://shape.test"
METHODS = ("GET", "POST", "DELETE", "PUT", "PATCH")


def _isolate(root: Path) -> None:
    # Keep only Windows system paths. In particular, no inherited service configuration,
    # proxy, user profile, database, credentials or dotenv selection reaches app imports.
    system = {key: os.environ[key] for key in ("SYSTEMROOT", "WINDIR") if key in os.environ}
    os.environ.clear()
    os.environ.update(system)
    os.environ.update(
        HOME=str(root),
        USERPROFILE=str(root),
        PYTHON_DOTENV_DISABLED="1",
        LITELLM_MODE="TEST",
        LITELLM_OFFLINE_MODE="true",
        SHAPE_BACKEND="sqlite",
        SHAPE_SQLITE_DB=str(root / "beta.sqlite3"),
        SHAPE_SESSION_PEPPER=secrets.token_urlsafe(32),
        SHAPE_PILOT_ORIGIN=ORIGIN,
    )


def _request(client: TestClient, data: dict[str, Any]) -> dict[str, Any]:
    method, path = data.get("method"), data.get("path")
    headers, body = data.get("headers"), data.get("body")
    if (
        method not in METHODS
        or not isinstance(path, str)
        or not path.startswith("/api/")
        or "#" in path
        or any(ord(c) < 32 for c in path)
        or not isinstance(headers, dict)
        or not all(isinstance(v, str) for v in headers.values())
        or not isinstance(body, str)
    ):
        raise ValueError
    # Reject dot segments before HTTPX can normalize them out of the API namespace.
    route = unquote(path.partition("?")[0])
    if "\\" in route or any(part in (".", "..") for part in route.split("/")):
        raise ValueError
    if any(k.lower() == "host" and v.lower() != "shape.test" for k, v in headers.items()):
        raise ValueError

    # A new request never merges the client's cookie jar. The caller owns all browser state.
    import httpx

    request = httpx.Request(method, ORIGIN + path, headers=headers, content=body.encode("utf-8"))
    try:
        response = client.send(request, follow_redirects=False)
    finally:
        client.cookies.clear()
    return {
        "id": data["id"],
        "status": response.status_code,
        "headers": dict(response.headers),
        "body": response.content.decode("utf-8"),
    }


def _reply(client: TestClient, line: str) -> dict[str, Any]:
    request_id = None
    try:
        data = json.loads(line)
        if not isinstance(data, dict) or type(data.get("id")) is not int:
            raise ValueError
        request_id = data["id"]
        return _request(client, data)
    except (ValueError, RecursionError):
        status = 400
    except Exception:
        status = 500
    print(f"Shape fixture request failed ({status})", file=sys.__stderr__, flush=True)
    return {
        "id": request_id,
        "status": status,
        "headers": {"content-type": "application/json", "cache-control": "no-store"},
        "body": '{"code":"fixture_error"}',
    }


def main() -> None:
    if len(sys.argv) != 1:
        raise SystemExit("Shape fixture accepts no arguments")
    logging.disable(logging.CRITICAL)
    output = sys.stdout
    with (
        TemporaryDirectory(prefix="shape-beta-") as directory,
        chdir(directory),
        open(os.devnull, "w") as sink,
        redirect_stdout(sink),
        redirect_stderr(sink),
    ):
        _isolate(Path(directory))
        from starlette.testclient import TestClient

        from agent.workout_asgi import app

        with TestClient(app, base_url=ORIGIN, follow_redirects=False) as client:
            store = app.state.store
            invite, _ = store.create_beta_invite(max_uses=1)
            revoked, info = store.create_beta_invite(max_uses=1)
            second, _ = store.create_beta_invite(max_uses=1)
            if not store.revoke_beta_invite(info["id"]):
                raise RuntimeError
            ready = {"ready": True, "invite": invite, "revoked": revoked, "second": second}
            print(json.dumps(ready), file=output, flush=True)
            for line in sys.stdin:
                print(json.dumps(_reply(client, line)), file=output, flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        raise SystemExit("Shape fixture failed") from None
