"""Call fixture tools through the native Codex App Server without a model turn."""

import argparse
import json
import os
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path
from queue import Empty, Queue
from time import monotonic

from client_config import SERVER, emit
from smoke_config import payload, require


def verify_tools(listed):
    servers = listed["data"]
    require(
        len(servers) == 1
        and servers[0]["name"] == SERVER
        and set(servers[0]["tools"]) == {"buscar_contexto"}
        and not listed.get("nextCursor"),
        "Codex não anunciou exclusivamente buscar_contexto em shape-contexto",
    )


def run(database):
    config = emit("codex", database)
    binary = shutil.which("codex.cmd") or shutil.which("codex")
    require(binary, "Codex não está no PATH")
    with tempfile.TemporaryDirectory(prefix="shape-codex-") as temp:
        profile, workspace = Path(temp) / "profile", Path(temp) / "workspace"
        profile.mkdir()
        workspace.mkdir()
        (profile / "config.toml").write_text(config, encoding="utf-8")
        env = {
            key: value
            for key, value in os.environ.items()
            if not key.upper().startswith(("CODEX_", "OPENAI_", "CHATGPT_"))
        }
        env["CODEX_HOME"] = str(profile)
        smoke([binary, "app-server", "--disable", "apps", "--disable", "plugins"], workspace, env)


def smoke(command, workspace, env):
    with subprocess.Popen(
        command,
        cwd=workspace,
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        encoding="utf-8",
    ) as process:
        if process.stdin is None or process.stdout is None:
            raise RuntimeError("Faltam os canais do Codex App Server")
        stdin, stdout = process.stdin, process.stdout
        lines: Queue[str | None] = Queue()

        def read():
            try:
                for line in stdout:
                    lines.put(line)
            finally:
                lines.put(None)

        reader = threading.Thread(target=read, daemon=True)
        reader.start()

        def request(method, params, number=None):
            message = {"method": method, "params": params}
            if number is not None:
                message["id"] = number
            stdin.write(json.dumps(message) + "\n")
            stdin.flush()
            if number is None:
                return None
            deadline = monotonic() + 15
            while True:
                try:
                    line = lines.get(timeout=max(0, deadline - monotonic()))
                except Empty:
                    raise SystemExit(f"{method}: tempo limite excedido") from None
                if line is None:
                    raise SystemExit(f"{method}: Codex encerrou sem resultado")
                response = json.loads(line)
                if response.get("id") == number:
                    require("result" in response, f"{method}: {response.get('error')}")
                    return response["result"]

        try:
            request("initialize", {"clientInfo": {"name": "shape-fixture", "version": "1"}}, 1)
            request("initialized", {})
            thread = request("thread/start", {"ephemeral": True, "sandbox": "read-only"}, 2)
            thread_id = thread["thread"]["id"]
            verify_tools(request("mcpServerStatus/list", {"threadId": thread_id}, 3))
            for number, project in enumerate(("shape", "outro-ficticio"), 4):
                response = request(
                    "mcpServer/tool/call",
                    {
                        "threadId": thread_id,
                        "server": SERVER,
                        "tool": "buscar_contexto",
                        "arguments": {"consulta": "offline", "projeto": project},
                    },
                    number,
                )
                body = payload(response)
                if project == "shape":
                    require(body["status"] == "ok", "Codex não recuperou a fixture")
                    hit = body["resultados"][0]
                    require(
                        hit["revisao"] == "fixture-v1" and hit["link"] and hit["trecho"],
                        "Codex não devolveu a citação da fixture",
                    )
                else:
                    require(
                        body["status"] == "sem_permissao" and not body["resultados"],
                        "Codex não confirmou a recusa",
                    )
        finally:
            stdin.close()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.terminate()
    print("Codex App Server: descoberta, fixture com citação e recusa verificadas.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("banco", type=Path)
    run(parser.parse_args().banco)
