import subprocess
import tempfile
import unittest
from pathlib import Path

from context_rag import search
from gerar_catalogo import build, sensitive_kinds

NOTE = "---\ntype: projeto\nupdated: 2026-12-07\n---\n# Nota\n\n## Voz\nO bot entende áudio.\n"


class RealCatalogTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        base = Path(temporary.name)
        self.repo, self.vault, self.folder = base / "repo", base / "vault", base / "privado"
        (self.repo / "docs").mkdir(parents=True)
        self.vault.mkdir()
        (self.repo / "README.md").write_text("# Projeto\n\nRegistra treino.\n", encoding="utf-8")
        (self.vault / "Nota.md").write_text(NOTE, encoding="utf-8")
        self.git("init", "-q")
        self.git("remote", "add", "origin", "https://github.com/exemplo/projeto.git")
        self.git("add", "README.md")
        self.git("-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-qm", "doc")

    def git(self, *args):
        subprocess.run(["git", "-C", str(self.repo), *args], check=True, capture_output=True)

    def build(self):
        return build(self.repo, self.vault, ["Nota.md"], self.folder)

    def query(self, text, project="shape"):
        catalog = self.folder / "context-rag.real.json"
        database = self.folder / "real-claude-shape.sqlite3"
        return search(catalog, database, "claude-shape", text, project)

    def test_answers_from_repo_and_note_with_citation(self):
        self.assertEqual(self.build()["fontes"], 2)
        (hit,) = self.query("áudio")["resultados"]
        self.assertEqual((hit["tipo"], hit["data_fonte"]), ("nota", "2026-12-07"))
        self.assertTrue(hit["revisao"].startswith("sha256-"))
        self.assertTrue(hit["link"].startswith("obsidian://"))
        (hit,) = self.query("treino")["resultados"]
        self.assertEqual(len(hit["revisao"]), 40)
        # The commit is not in origin/main, so no web link is invented for it.
        self.assertTrue(hit["link"].startswith("file://"))
        self.assertEqual(self.query("treino", "outro-ficticio")["status"], "sem_permissao")

    def test_edited_note_is_not_served_before_a_new_screening(self):
        self.build()
        (self.vault / "Nota.md").write_text(NOTE + "novo\n", encoding="utf-8")
        result = self.query("áudio")
        self.assertEqual((result["status"], result["resultados"]), ("indice_desatualizado", []))

    def test_refuses_sensitive_content_and_output_inside_sources(self):
        (self.vault / "Nota.md").write_text("fale com alguem@exemplo.com", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "e-mail"):
            self.build()
        self.assertFalse(self.folder.exists())
        with self.assertRaisesRegex(ValueError, "fora do repositório"):
            build(self.repo, self.vault, [], self.repo / "saida")

    def test_refuses_uncommitted_document(self):
        (self.repo / "README.md").write_text("# mudou\n", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "sem commit"):
            self.build()

    def test_screen_patterns(self):
        self.assertEqual(sensitive_kinds("servidor em 127.0.0.1, token: <seu-token>"), [])
        self.assertEqual(sensitive_kinds("api_key = abcd1234efgh5678ijkl"), ["segredo atribuído"])
        self.assertEqual(sensitive_kinds("ssh root@203.0.113.9"), ["IP público"])


if __name__ == "__main__":
    unittest.main()
