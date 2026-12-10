import json
import sqlite3
import sys
import tempfile
import tomllib
import unittest
from contextlib import closing
from pathlib import Path

from client_config import IDENTITIES, SERVER, catalog_path, emit, launch_entry
from context_rag import index
from smoke_config import payload, probe


class ClientConfigTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="contexto com espaço ")
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)

    def database(self, client):
        database = self.folder / f"índice-{client}.sqlite3"
        index(catalog_path(client), database, IDENTITIES[client], "shape")
        return database

    def test_same_launch_across_native_formats(self):
        antigravity = json.loads(emit("antigravity", self.database("antigravity")))["mcpServers"][
            SERVER
        ]
        claude = json.loads(emit("claude", self.database("claude")))["mcpServers"][SERVER]
        codex = tomllib.loads(emit("codex", self.database("codex")))["mcp_servers"][SERVER]
        t3 = json.loads(emit("t3", self.database("t3"), "projeto-piloto"))
        self.assertEqual(set(t3), {"projectSettingsOverrides"})
        project = t3["projectSettingsOverrides"]["projeto-piloto"]["mcpServers"][SERVER]
        for client, item in (
            ("antigravity", antigravity),
            ("claude", claude),
            ("codex", codex),
            ("t3", project),
        ):
            self.assertEqual(Path(item["command"]), Path(sys.executable).resolve())
            self.assertEqual(
                item["args"][-3], str((self.folder / f"índice-{client}.sqlite3").resolve())
            )
            data = payload(probe([item["command"], *item["args"]])[4])
            if client == "antigravity":
                self.assertEqual(data["status"], "ok")
                self.assertTrue(data["resultados"][0]["link"])
            else:
                self.assertEqual(data["status"], "sem_dados")
                fixture = payload(probe([item["command"], *item["args"]], "fixture")[4])
                self.assertEqual(fixture["status"], "ok")
                self.assertEqual(fixture["resultados"][0]["fonte"], "shape-fixture")
                with closing(sqlite3.connect(item["args"][-3])) as connection:
                    ids = connection.execute("SELECT id FROM fontes").fetchall()
                self.assertEqual(ids, [("shape-fixture",)])
        self.assertEqual(antigravity["enabledTools"], ["buscar_contexto"])
        self.assertEqual(antigravity["args"][-1], "antigravity-shape")
        self.assertEqual(claude["args"][-1], "claude-shape")
        self.assertEqual(codex["args"][-1], "codex-shape")
        self.assertEqual(project["args"][-1], "t3-shape")

    def test_openbot_preview_is_disabled_and_reads_only_the_shape_fixture(self):
        config = json.loads(emit("openbot-pc", self.database("openbot-pc")))
        self.assertEqual(config["transport"], "stdio")
        self.assertFalse(config["enabled"])
        self.assertEqual(config["args"][-1], "openbot-shape")
        command = [config["command"], *config["args"]]
        responses = probe(command, "fixture")
        data = payload(responses[4])
        self.assertEqual(data["status"], "ok")
        self.assertEqual([item["fonte"] for item in data["resultados"]], ["shape-fixture"])
        other = payload(responses[5])
        self.assertEqual(other["status"], "sem_permissao")
        self.assertEqual(other["resultados"], [])

    def test_rejects_implicit_projects_and_missing_database(self):
        database = self.database("antigravity")
        with self.assertRaises(ValueError):
            emit("t3", database)
        with self.assertRaises(ValueError):
            emit("openbot-vps", database)
        with self.assertRaises(ValueError):
            emit("claude", database)
        with self.assertRaises(OSError):
            launch_entry("codex", database.with_suffix(".missing"))

    def test_changing_config_identity_cannot_read_official_sources_from_fixture_index(self):
        config = launch_entry("claude", self.database("claude"))
        args = config["args"]
        args[-1] = "antigravity-shape"
        self.assertEqual(payload(probe([config["command"], *args])[4])["status"], "sem_permissao")
        args[args.index("--catalogo") + 1] = str(catalog_path("antigravity"))
        self.assertEqual(payload(probe([config["command"], *args])[4])["status"], "sem_permissao")


if __name__ == "__main__":
    unittest.main()
