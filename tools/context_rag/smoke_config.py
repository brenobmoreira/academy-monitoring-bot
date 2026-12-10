"""Check the exact local Antigravity launch configuration without a model call."""

import argparse
import json
import subprocess
from pathlib import Path


def probe(command, kind="documentacao"):
    methods = [
        (
            "initialize",
            {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": {"name": "local-smoke", "version": "1"},
            },
        ),
        ("notifications/initialized", {}),
        ("tools/list", {}),
        (
            "tools/call",
            {
                "name": "buscar_contexto",
                "arguments": {
                    "consulta": "instalação offline service worker",
                    "projeto": "shape",
                    "tipos": [kind],
                },
            },
        ),
        (
            "tools/call",
            {
                "name": "buscar_contexto",
                "arguments": {
                    "consulta": "offline",
                    "projeto": "outro-ficticio",
                },
            },
        ),
    ]
    requests = []
    for number, (method, params) in enumerate(methods, 1):
        request = {"jsonrpc": "2.0", "method": method, "params": params}
        if not method.startswith("notifications/"):
            request["id"] = number
        requests.append(json.dumps(request, ensure_ascii=False))
    output = subprocess.run(
        command,
        input=("\n".join(requests) + "\n").encode("utf-8"),
        capture_output=True,
        check=True,
        timeout=15,
    )
    return {entry["id"]: entry["result"] for entry in map(json.loads, output.stdout.splitlines())}


def payload(response):
    return json.loads(response["content"][0]["text"])


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path)
    args = parser.parse_args()
    config = json.loads(args.config.read_text(encoding="utf-8"))["mcpServers"]["shape-contexto"]
    command = [config["command"], *config["args"]]
    results = probe(command)
    require(
        [tool["name"] for tool in results[3]["tools"]] == ["buscar_contexto"], "Falha na descoberta"
    )
    allowed = payload(results[4])
    require(allowed["status"] == "ok", "Falha na consulta Shape")
    hit = allowed["resultados"][0]
    require(
        hit["fonte"] == "shape-instalacao"
        and all(hit[k] for k in ("link", "revisao", "data_fonte")),
        "Falha na referência oficial",
    )
    require(
        any("service worker" in item["trecho"] for item in allowed["resultados"]),
        "Faltou o trecho sobre o service worker",
    )
    denied = payload(results[5])
    require(
        denied["status"] == "sem_permissao" and not denied["resultados"], "Vazamento entre projetos"
    )
    restricted_command = command.copy()
    restricted_command[restricted_command.index("--cliente") + 1] = "restrito"
    restricted = payload(probe(restricted_command)[4])
    require(
        restricted["status"] == "sem_permissao" and not restricted["resultados"],
        "Cliente restrito recebeu evidência",
    )
    print(
        json.dumps(
            {
                "descoberta": "buscar_contexto",
                "shape": "ok",
                "outro_projeto": "sem_permissao",
                "cliente_restrito": "sem_permissao",
                "fonte": hit["link"],
                "data": hit["data_fonte"],
            }
        )
    )


if __name__ == "__main__":
    main()
