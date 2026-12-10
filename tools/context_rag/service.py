"""Authenticated search boundary for a future dedicated service host."""

import hashlib
import json
import re
from dataclasses import dataclass
from hmac import compare_digest
from pathlib import Path
from types import MappingProxyType

from context_rag import identifier, result, search


@dataclass(frozen=True)
class Storage:
    catalog: Path
    database: Path


class SearchService:
    """Resolve credentials and storage from service-owned configuration."""

    def __init__(self, root, credentials, scopes):
        self._credentials = tuple(credentials.items())
        identity_set = set()
        for digest, identity in self._credentials:
            if not isinstance(digest, bytes) or len(digest) != 32 or not identifier(identity):
                raise ValueError("Registro de credencial inválido")
            identity_set.add(identity)
        root = root.resolve(strict=True)
        self._scopes = MappingProxyType(
            {
                key: Storage(
                    self._resolve(root, storage.catalog),
                    self._resolve(root, storage.database),
                )
                for key, storage in scopes.items()
            }
        )
        if any(
            identity not in identity_set or not identifier(project)
            for identity, project in self._scopes
        ):
            raise ValueError("Escopo sem identidade válida")

    @staticmethod
    def _resolve(root, path):
        resolved = (root / path).resolve(strict=True)
        if not resolved.is_file() or not resolved.is_relative_to(root):
            raise ValueError("Arquivo fora da raiz do serviço")
        return resolved

    def _authenticate(self, authorization):
        credential = (
            re.fullmatch(r"Bearer ([A-Za-z0-9_-]{43})", authorization)
            if isinstance(authorization, str)
            else None
        )
        if credential is None:
            return None
        candidate = hashlib.sha256(credential[1].encode("ascii")).digest()
        identity = None
        for digest, registered_identity in self._credentials:
            if compare_digest(candidate, digest):
                identity = registered_identity
        return identity

    def handle(self, authorization, payload):
        identity = self._authenticate(authorization)
        if identity is None:
            return 401, result("nao_autenticado")
        return self._search(identity, payload)

    def _search(self, identity, payload):
        if (
            not isinstance(payload, dict)
            or payload.keys() - {"consulta", "projeto", "tipos"}
            or not identifier(payload.get("projeto"))
        ):
            return 400, result("requisicao_invalida")
        storage = self._scopes.get((identity, payload["projeto"]))
        if storage is None:
            return 403, result("sem_permissao")
        try:
            body = search(storage.catalog, storage.database, identity, **payload)
        except (TypeError, ValueError):
            return 400, result("requisicao_invalida")
        return (403 if body["status"] == "sem_permissao" else 200), body

    def wsgi(self, environ, start_response):
        """Expose the prototype contract without starting a listener."""
        if environ.get("PATH_INFO") != "/buscar_contexto":
            status, body = 404, result("inexistente")
        elif environ.get("REQUEST_METHOD") != "POST":
            status, body = 405, result("metodo_invalido")
        elif (identity := self._authenticate(environ.get("HTTP_AUTHORIZATION"))) is None:
            status, body = 401, result("nao_autenticado")
        else:
            try:
                size = int(environ.get("CONTENT_LENGTH", ""))
                if not 1 <= size <= 4096:
                    raise ValueError("Tamanho inválido")
                payload = json.loads(environ["wsgi.input"].read(size).decode("utf-8"))
            except (KeyError, ValueError):
                status, body = 400, result("requisicao_invalida")
            else:
                status, body = self._search(identity, payload)
        labels = {
            200: "OK",
            400: "Bad Request",
            401: "Unauthorized",
            403: "Forbidden",
            404: "Not Found",
            405: "Method Not Allowed",
        }
        headers = [("Content-Type", "application/json"), ("Cache-Control", "no-store")]
        if status == 401:
            headers.append(("WWW-Authenticate", "Bearer"))
        if status == 405:
            headers.append(("Allow", "POST"))
        start_response(f"{status} {labels[status]}", headers)
        return [json.dumps(body).encode("utf-8")]
