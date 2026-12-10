import hashlib
import json
import secrets
import shutil
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path
from wsgiref.simple_server import WSGIRequestHandler, make_server
from wsgiref.validate import validator

from context_rag import index
from service import SearchService, Storage

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent


class QuietHandler(WSGIRequestHandler):
    def log_message(self, format, *args):
        pass


class SearchServiceTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.service_root = self.root / "service"
        self.service_root.mkdir()
        original = json.loads((ROOT / "context-rag.fixtures.json").read_text(encoding="utf-8"))
        self.credentials = {}
        self.tokens = {}
        self.scopes = {}
        for identity, project in (("t3-shape", "shape"), ("controle-outro", "outro-ficticio")):
            token = secrets.token_urlsafe(32)
            self.tokens[identity] = f"Bearer {token}"
            self.credentials[hashlib.sha256(token.encode("ascii")).digest()] = identity
            scope_dir = self.service_root / identity
            scope_dir.mkdir()
            grant = original["clientes"][identity]
            catalog = {
                **original,
                "clientes": {identity: grant},
                "fontes": [source for source in original["fontes"] if source["id"] in grant],
            }
            for source in catalog["fontes"]:
                relative = Path(source["arquivo"])
                target = scope_dir / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / relative, target)
            catalog_path = scope_dir / "catalog.json"
            database = scope_dir / "index.sqlite3"
            catalog_path.write_text(json.dumps(catalog), encoding="utf-8")
            index(catalog_path, database, identity, project)
            self.scopes[identity, project] = Storage(catalog_path, database)
        self.service = SearchService(self.service_root, self.credentials, self.scopes)

    def test_credential_selects_service_owned_scope_and_returns_citation(self):
        status, body = self.service.handle(
            self.tokens["t3-shape"], {"consulta": "offline", "projeto": "shape"}
        )
        self.assertEqual((status, body["status"]), (200, "ok"))
        hit = body["resultados"][0]
        self.assertEqual(hit["revisao"], "fixture-v1")
        self.assertTrue(hit["trecho"] and hit["link"] and hit["data_fonte"])
        shape = self.scopes["t3-shape", "shape"]
        self.assertFalse(
            (shape.catalog.parent / HERE.relative_to(ROOT) / "fixtures/outro-projeto.md").exists()
        )

    def test_missing_or_unknown_credential_gets_same_empty_response(self):
        request = {"consulta": "offline", "projeto": "shape"}
        for credential in (None, "Bearer " + secrets.token_urlsafe(32)):
            with self.subTest(present=credential is not None):
                status, body = self.service.handle(credential, request)
                self.assertEqual(
                    (status, body["status"], body["resultados"]), (401, "nao_autenticado", [])
                )

    def test_cross_project_and_identity_override_are_denied(self):
        token = self.tokens["controle-outro"]
        request = {"consulta": "offline", "projeto": "shape"}
        status, body = self.service.handle(token, request)
        self.assertEqual((status, body["status"], body["resultados"]), (403, "sem_permissao", []))
        for override in (
            {"cliente": "t3-shape"},
            {"banco": "index.sqlite3"},
            {"catalogo": "catalog.json"},
        ):
            with self.subTest(field=next(iter(override))):
                self.assertEqual(self.service.handle(token, request | override)[0], 400)

    def test_service_rejects_configured_storage_outside_root(self):
        external = self.root / "outside.json"
        external.touch()
        key = ("t3-shape", "shape")
        storage = Storage(external, self.scopes[key].database)
        with self.assertRaisesRegex(ValueError, "fora da raiz"):
            SearchService(self.service_root, self.credentials, self.scopes | {key: storage})

    def test_http_adapter_keeps_authentication_and_scope_separate(self):
        data = b'{"consulta":"offline","projeto":"shape"}'
        with make_server(
            "127.0.0.1", 0, validator(self.service.wsgi), handler_class=QuietHandler
        ) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                for authorization, request_body, expected in (
                    (None, b"", 401),
                    (self.tokens["t3-shape"], b"{", 400),
                    (self.tokens["controle-outro"], data, 403),
                    (self.tokens["t3-shape"], data, 200),
                ):
                    with self.subTest(status=expected, size=len(request_body)):
                        headers = {"Authorization": authorization} if authorization else {}
                        client = HTTPConnection("127.0.0.1", server.server_port, timeout=5)
                        try:
                            client.request("POST", "/buscar_contexto", request_body, headers)
                            response = client.getresponse()
                            body = json.loads(response.read())
                        finally:
                            client.close()
                        self.assertEqual(response.status, expected)
                        self.assertEqual(response.getheader("Cache-Control"), "no-store")
                        if expected == 401:
                            self.assertEqual(response.getheader("WWW-Authenticate"), "Bearer")
                        self.assertEqual(bool(body["resultados"]), expected == 200)
            finally:
                server.shutdown()
                worker.join()

    def test_wsgi_denies_uncredentialed_request_without_reading_body(self):
        class UnreadableBody:
            def read(self, size):
                raise AssertionError("Leitura do corpo sem identidade autenticada")

        for size in ("0", "1", "42"):
            with self.subTest(size=size):
                response = {}

                def start_response(status, headers, response=response):
                    response.update(status=status, headers=dict(headers))

                output = self.service.wsgi(
                    {
                        "PATH_INFO": "/buscar_contexto",
                        "REQUEST_METHOD": "POST",
                        "CONTENT_LENGTH": size,
                        "wsgi.input": UnreadableBody(),
                    },
                    start_response,
                )
                self.assertEqual(response["status"], "401 Unauthorized")
                self.assertEqual(response["headers"]["WWW-Authenticate"], "Bearer")
                self.assertEqual(json.loads(b"".join(output))["status"], "nao_autenticado")
