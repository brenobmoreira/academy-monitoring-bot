"""Emit scoped local MCP configuration to stdout, without installing anything."""

import argparse
import json
import re
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
SERVER = "shape-contexto"
IDENTITIES = {
    "antigravity": "antigravity-shape",
    "claude": "claude-shape",
    "codex": "codex-shape",
    "t3": "t3-shape",
    "openbot-pc": "openbot-shape",
}


def catalog_path(client):
    filename = (
        "context-rag.sources.json" if client == "antigravity" else "context-rag.fixtures.json"
    )
    return ROOT / filename


def launch_entry(client, database, catalog=None):
    if client not in IDENTITIES:
        raise ValueError("Cliente fora do piloto local")
    database = database.resolve(strict=True)
    if not database.is_file():
        raise ValueError("Informe o arquivo do índice local")
    try:
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
            scope = db.execute("SELECT cliente, projeto FROM escopo WHERE id = 1").fetchone()
    except sqlite3.Error as error:
        raise ValueError("Índice sem escopo legível") from error
    if scope != (IDENTITIES[client], "shape"):
        raise ValueError("Use um índice do Shape criado para a identidade deste cliente")
    return {
        "command": str(Path(sys.executable).resolve()),
        "args": [
            "-I",
            "-B",
            "-X",
            "utf8",
            str(HERE / "context_rag.py"),
            "mcp",
            "--catalogo",
            str(catalog.resolve(strict=True) if catalog else catalog_path(client)),
            "--banco",
            str(database),
            "--cliente",
            IDENTITIES[client],
        ],
    }


def emit(client, database, project=None, catalog=None):
    if client == "t3" and not (project and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", project)):
        raise ValueError("Informe o ID do projeto de teste no T3")
    if project is not None and client != "t3":
        raise ValueError("Informe o ID de projeto apenas para o T3")
    entry = launch_entry(client, database, catalog)
    if client == "antigravity":
        entry.update(
            {
                "enabledTools": ["buscar_contexto"],
                "tools": {"buscar_contexto": {"eager": True, "background": "off"}},
                "timeoutSeconds": 15,
            }
        )
    if client == "codex":
        lines = [f"[mcp_servers.{SERVER}]"]
        lines.extend(
            f"{key} = {json.dumps(value, ensure_ascii=False)}" for key, value in entry.items()
        )
        return "\n".join(lines)
    servers = {"mcpServers": {SERVER: entry}}
    if client == "t3":
        servers = {"projectSettingsOverrides": {project: servers}}
    if client == "openbot-pc":
        servers = {"name": SERVER, "transport": "stdio", **entry, "enabled": False}
    return json.dumps(servers, ensure_ascii=False, indent=2)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cliente", choices=IDENTITIES)
    parser.add_argument("--banco", required=True, type=Path)
    parser.add_argument("--projeto-t3")
    parser.add_argument("--catalogo", type=Path, help="catálogo real gerado por gerar_catalogo.py")
    args = parser.parse_args()
    try:
        print(emit(args.cliente, args.banco, args.projeto_t3, args.catalogo))
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
