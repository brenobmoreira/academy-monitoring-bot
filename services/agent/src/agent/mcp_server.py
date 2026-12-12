"""Stateless MCP Streamable HTTP (JSON-RPC 2.0) server for Shape (Phase 6 · PR 4).

Zero external dependencies: uses only Python stdlib + Starlette + SqliteShapeStore.
Authenticated strictly via revocable Personal Access Tokens (Authorization: Bearer shp_pat_...).
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import time
import uuid
from datetime import date, datetime
from typing import Any
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect, Request
from starlette.responses import JSONResponse, Response

from agent.json_text import has_lone_surrogate
from agent.storage.sqlite_store import SqliteShapeStore

MCP_PROTOCOL_VERSION = "2025-03-26"
MCP_SERVER_NAME = "shape-mcp"
MCP_SERVER_VERSION = "1.0.0"
MCP_MAX_BODY_BYTES = 64 * 1024  # 64 KiB
MCP_MAX_BATCH_SIZE = 20
MCP_AUTH_FAIL_WINDOW = 60
MCP_AUTH_FAIL_LIMIT = 30

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")

_NO_STORE_HEADERS = {"Cache-Control": "no-store"}
_UNAUTHORIZED_HEADERS = {
    "WWW-Authenticate": 'Bearer realm="shape-mcp"',
    "Cache-Control": "no-store",
}


class _ToolArgError(ValueError):
    """Raised when MCP tool arguments fail validation."""


_TOOL_DEFINITIONS: tuple[dict[str, Any], ...] = (
    {
        "name": "get_profile_and_goals",
        "scope": "read",
        "description": (
            "Retorna o perfil do usuário, objetivo vigente, rotina, metas nutricionais "
            "e fuso horário da conta."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "get_training_plan",
        "scope": "read",
        "description": (
            "Retorna a ficha ativa de treino do usuário, incluindo sessões e exercícios prescritos."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
    {
        "name": "get_progress_summary",
        "scope": "read",
        "description": (
            "Retorna o resumo de progresso (consistência, peso/medidas, aderência e PRs) "
            "nas últimas N semanas."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "weeks": {
                    "type": "integer",
                    "minimum": 4,
                    "maximum": 52,
                    "default": 12,
                    "description": "Número de semanas a incluir (4 a 52, padrão 12).",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "get_day_summary",
        "scope": "read",
        "description": (
            "Retorna o resumo de um dia civil (água, refeições, treinos e check-in) na timezone da conta."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "date": {
                    "type": "string",
                    "pattern": r"^\d{4}-\d{2}-\d{2}$",
                    "description": "Data civil no formato YYYY-MM-DD (padrão: hoje na timezone da conta).",
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "list_leagues",
        "scope": "read",
        "description": (
            "Lista as ligas privadas do usuário e a classificação da temporada mensal "
            "(respeitando privacidade)."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "month": {
                    "type": "string",
                    "pattern": r"^\d{4}-(0[1-9]|1[0-2])$",
                    "description": (
                        "Mês da temporada no formato YYYY-MM (padrão: mês atual na timezone da conta)."
                    ),
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "log_water",
        "scope": "read_write",
        "description": (
            "Registra consumo de água (delta em mL) para o dia civil informado ou hoje na timezone da conta."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "ml": {
                    "type": "integer",
                    "minimum": 50,
                    "maximum": 5000,
                    "description": "Quantidade de água em mililitros (50 a 5000).",
                },
                "date": {
                    "type": "string",
                    "pattern": r"^\d{4}-\d{2}-\d{2}$",
                    "description": "Data civil no formato YYYY-MM-DD (padrão: hoje na timezone da conta).",
                },
            },
            "required": ["ml"],
            "additionalProperties": False,
        },
    },
    {
        "name": "log_checkin",
        "scope": "read_write",
        "description": (
            "Registra check-in corporal (peso em kg e/ou cintura em cm) para a data informada ou hoje."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "weight_kg": {
                    "type": "number",
                    "minimum": 20,
                    "maximum": 350,
                    "description": "Peso corporal em kg (20 a 350).",
                },
                "waist_cm": {
                    "type": "number",
                    "minimum": 10,
                    "maximum": 250,
                    "description": "Medida da cintura em cm (10 a 250).",
                },
                "date": {
                    "type": "string",
                    "pattern": r"^\d{4}-\d{2}-\d{2}$",
                    "description": "Data civil no formato YYYY-MM-DD (padrão: hoje na timezone da conta).",
                },
            },
            "additionalProperties": False,
        },
    },
)

_TOOLS_BY_NAME: dict[str, dict[str, Any]] = {t["name"]: t for t in _TOOL_DEFINITIONS}


def _tools_for_scope(scope: str) -> list[dict[str, Any]]:
    allowed_scopes = {"read", "read_write"} if scope == "read_write" else {"read"}
    return [
        {
            "name": t["name"],
            "description": t["description"],
            "inputSchema": t["inputSchema"],
        }
        for t in _TOOL_DEFINITIONS
        if t["scope"] in allowed_scopes
    ]


def _jsonrpc_error(
    req_id: str | int | None,
    code: int,
    message: str,
    *,
    http_status: int = 200,
    data: dict[str, Any] | None = None,
) -> JSONResponse:
    err: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    return JSONResponse(
        {"jsonrpc": "2.0", "id": req_id, "error": err},
        status_code=http_status,
        headers=_NO_STORE_HEADERS,
    )


def _tool_result(data: dict[str, Any], *, is_error: bool = False) -> dict[str, Any]:
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return {
        "content": [{"type": "text", "text": text}],
        "structuredContent": data,
        "isError": is_error,
    }


def _extract_bearer_token(request: Request) -> str | None:
    auth_values = request.headers.getlist("authorization")
    if len(auth_values) != 1:
        return None
    header = auth_values[0].strip()
    parts = header.split(None, 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None
    token = parts[1].strip()
    if not token or any(ch.isspace() for ch in token):
        return None
    return token


def _user_today_str(tz_name: str) -> str:
    try:
        tz = ZoneInfo(tz_name)
    except ZoneInfoNotFoundError:
        tz = ZoneInfo("America/Sao_Paulo")
    return datetime.now(tz).date().isoformat()


def _parse_iso_date(raw: Any, tz_name: str) -> str:
    if raw is None:
        return _user_today_str(tz_name)
    if not isinstance(raw, str) or not _DATE_RE.fullmatch(raw):
        raise _ToolArgError("date must be in YYYY-MM-DD format")
    try:
        parsed = date.fromisoformat(raw)
    except ValueError:
        raise _ToolArgError("date is not a valid calendar date") from None
    if not 2000 <= parsed.year <= 2100:
        raise _ToolArgError("date year must be between 2000 and 2100")
    return parsed.isoformat()


def _parse_month(raw: Any) -> str | None:
    if raw is None:
        return None
    if not isinstance(raw, str) or not _MONTH_RE.fullmatch(raw):
        raise _ToolArgError("month must be in YYYY-MM format")
    year = int(raw[:4])
    if not 2000 <= year <= 2100:
        raise _ToolArgError("month year must be between 2000 and 2100")
    return raw


def _is_finite_number(val: Any) -> bool:
    if type(val) not in (int, float):
        return False
    try:
        return math.isfinite(val)
    except (OverflowError, ValueError):
        return False


def _execute_tool(
    store: SqliteShapeStore,
    user: dict[str, Any],
    tool_name: str,
    arguments: dict[str, Any],
) -> dict[str, Any]:
    user_id = str(user["user_id"])
    tz_name = str(user["timezone"])

    if tool_name == "get_profile_and_goals":
        if arguments:
            raise _ToolArgError("get_profile_and_goals accepts no arguments")
        profile = store.get_profile(user_id)
        return {
            "account": {
                "slug": user["slug"],
                "displayName": user["display_name"],
                "timezone": tz_name,
            },
            **profile,
        }

    if tool_name == "get_training_plan":
        if arguments:
            raise _ToolArgError("get_training_plan accepts no arguments")
        return store.get_plan(user_id)

    if tool_name == "get_progress_summary":
        unknown = set(arguments) - {"weeks"}
        if unknown:
            raise _ToolArgError(f"unknown argument(s): {', '.join(sorted(unknown))}")
        weeks = 12
        if "weeks" in arguments and arguments["weeks"] is not None:
            raw_weeks = arguments["weeks"]
            if type(raw_weeks) is not int or not 4 <= raw_weeks <= 52:
                raise _ToolArgError("weeks must be an integer between 4 and 52")
            weeks = raw_weeks
        return store.get_progress(user_id, weeks=weeks)

    if tool_name == "get_day_summary":
        unknown = set(arguments) - {"date"}
        if unknown:
            raise _ToolArgError(f"unknown argument(s): {', '.join(sorted(unknown))}")
        day_str = _parse_iso_date(arguments.get("date"), tz_name)
        return store.get_day_summary(user_id, day_str=day_str)

    if tool_name == "list_leagues":
        unknown = set(arguments) - {"month"}
        if unknown:
            raise _ToolArgError(f"unknown argument(s): {', '.join(sorted(unknown))}")
        month = _parse_month(arguments.get("month"))
        leagues = store.list_leagues(user_id, month=month)
        detailed: list[dict[str, Any]] = []
        for lg in leagues:
            detail = store.get_league_detail(user_id, lg["id"], month=month)
            if detail is not None:
                detailed.append(detail)
        return {"leagues": detailed, "count": len(detailed)}

    if tool_name == "log_water":
        unknown = set(arguments) - {"ml", "date"}
        if unknown:
            raise _ToolArgError(f"unknown argument(s): {', '.join(sorted(unknown))}")
        if "ml" not in arguments:
            raise _ToolArgError("ml is required")
        raw_ml = arguments["ml"]
        if type(raw_ml) is not int or not 50 <= raw_ml <= 5000:
            raise _ToolArgError("ml must be an integer between 50 and 5000")
        day_str = _parse_iso_date(arguments.get("date"), tz_name)
        water_delta_l = round(raw_ml / 1000.0, 3)
        payload = {"date": day_str, "waterDeltaL": water_delta_l}
        submission_id = f"mcp-{uuid.uuid4().hex}"
        digest = hashlib.sha256(
            json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest()
        receipt = store.upsert_water(user_id, submission_id, digest, payload, now=int(time.time()))
        summary = store.get_day_summary(user_id, day_str=day_str)
        return {
            "ok": receipt.status == "saved",
            "status": receipt.status,
            "date": day_str,
            "addedMl": raw_ml,
            "water": summary["water"],
        }

    if tool_name == "log_checkin":
        unknown = set(arguments) - {"weight_kg", "waist_cm", "date"}
        if unknown:
            raise _ToolArgError(f"unknown argument(s): {', '.join(sorted(unknown))}")
        day_str = _parse_iso_date(arguments.get("date"), tz_name)
        payload: dict[str, Any] = {"date": day_str}
        has_metric = False
        if "weight_kg" in arguments and arguments["weight_kg"] is not None:
            w = arguments["weight_kg"]
            if not _is_finite_number(w) or not 20.0 <= float(w) <= 350.0:
                raise _ToolArgError("weight_kg must be a number between 20 and 350")
            payload["weightKg"] = round(float(w), 2)
            has_metric = True
        if "waist_cm" in arguments and arguments["waist_cm"] is not None:
            wc = arguments["waist_cm"]
            if not _is_finite_number(wc) or not 10.0 <= float(wc) <= 250.0:
                raise _ToolArgError("waist_cm must be a number between 10 and 250")
            payload["waistCm"] = round(float(wc), 2)
            has_metric = True
        if not has_metric:
            raise _ToolArgError("at least one of weight_kg or waist_cm is required")
        receipt = store.upsert_checkin(user_id, None, None, payload, now=int(time.time()))
        return dict(receipt.body) if receipt.body is not None else {"ok": True, "status": receipt.status}

    raise _ToolArgError(f"unknown tool: {tool_name}")


def _normalize_origin(raw: str) -> str | None:
    if not raw or raw == "*" or raw.lower() == "null":
        return None
    if any(ch.isspace() or ord(ch) < 0x20 for ch in raw):
        return None
    try:
        parsed = urlsplit(raw)
        port = parsed.port
    except ValueError:
        return None
    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        return None
    if not parsed.hostname or parsed.username is not None or parsed.password is not None:
        return None
    if parsed.path or parsed.query or parsed.fragment:
        return None
    host = parsed.hostname.lower()
    if ":" in host:
        host = f"[{host}]"
    if port is None or (scheme == "https" and port == 443) or (scheme == "http" and port == 80):
        return f"{scheme}://{host}"
    return f"{scheme}://{host}:{port}"


def _allowed_origins_for_request(request: Request) -> frozenset[str]:
    config = request.app.state.config
    configured = getattr(config, "allowed_origins", None)
    raw_origins: tuple[str, ...]
    if configured is not None:
        raw_origins = tuple(str(o) for o in configured)
    else:
        origin = getattr(config, "origin", "")
        raw_origins = (str(origin),) if origin else ()
    allowed: set[str] = set()
    for raw in raw_origins:
        norm = _normalize_origin(raw.strip())
        if norm is not None:
            allowed.add(norm)
    return frozenset(allowed)


def _is_origin_allowed(request: Request) -> bool:
    origins = request.headers.getlist("origin")
    if not origins:
        return True
    if len(origins) != 1:
        return False
    normalized = _normalize_origin(origins[0])
    if normalized is None:
        return False
    return normalized in _allowed_origins_for_request(request)


def _jsonrpc_result_obj(req_id: str | int | None, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _jsonrpc_error_obj(
    req_id: str | int | None,
    code: int,
    message: str,
    *,
    data: dict[str, Any] | None = None,
) -> dict[str, Any]:
    err: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    return {"jsonrpc": "2.0", "id": req_id, "error": err}


async def _dispatch_jsonrpc_item(
    item: Any,
    store: SqliteShapeStore,
    user: dict[str, Any],
    token_info: dict[str, Any],
) -> tuple[dict[str, Any] | None, int]:
    if not isinstance(item, dict) or item.get("jsonrpc") != "2.0":
        return _jsonrpc_error_obj(None, -32600, "Invalid Request"), 400

    method = item.get("method")
    if not isinstance(method, str) or not method:
        return _jsonrpc_error_obj(None, -32600, "Invalid Request"), 400

    has_id = "id" in item
    req_id = item.get("id")
    if has_id and (type(req_id) is bool or (req_id is not None and not isinstance(req_id, (str, int)))):
        return _jsonrpc_error_obj(None, -32600, "Invalid Request"), 400

    # JSON-RPC Notification (no "id"): acknowledge without response body.
    if not has_id:
        return None, 202

    params = item.get("params")
    if params is not None and not isinstance(params, dict):
        return _jsonrpc_error_obj(req_id, -32602, "Invalid params: expected object"), 200

    if method == "initialize":
        return (
            _jsonrpc_result_obj(
                req_id,
                {
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": {
                        "name": MCP_SERVER_NAME,
                        "version": MCP_SERVER_VERSION,
                    },
                },
            ),
            200,
        )

    if method == "ping":
        return _jsonrpc_result_obj(req_id, {}), 200

    if method == "tools/list":
        return _jsonrpc_result_obj(req_id, {"tools": _tools_for_scope(str(token_info["scope"]))}), 200

    if method == "tools/call":
        call_params = params or {}
        tool_name = call_params.get("name")
        if not isinstance(tool_name, str) or not tool_name:
            return _jsonrpc_error_obj(req_id, -32602, "Invalid params: missing tool name"), 200
        tool_def = _TOOLS_BY_NAME.get(tool_name)
        if tool_def is None:
            return _jsonrpc_error_obj(req_id, -32602, f"Unknown tool: {tool_name}"), 200

        # Re-verify token scope before executing write tools.
        token_scope = str(token_info["scope"])
        if tool_def["scope"] == "read_write" and token_scope != "read_write":
            return (
                _jsonrpc_result_obj(
                    req_id,
                    _tool_result(
                        {
                            "error": "permission_denied",
                            "message": (
                                f"Permissão negada: o token com escopo '{token_scope}' "
                                f"não pode executar '{tool_name}'."
                            ),
                            "requiredScope": "read_write",
                        },
                        is_error=True,
                    ),
                ),
                200,
            )

        raw_args = call_params.get("arguments")
        if raw_args is None:
            tool_args: dict[str, Any] = {}
        elif isinstance(raw_args, dict):
            tool_args = raw_args
        else:
            return _jsonrpc_error_obj(req_id, -32602, "Invalid params: arguments must be an object"), 200

        try:
            data = await run_in_threadpool(_execute_tool, store, user, tool_name, tool_args)
        except _ToolArgError as exc:
            return (
                _jsonrpc_result_obj(
                    req_id,
                    _tool_result({"error": "invalid_arguments", "message": str(exc)}, is_error=True),
                ),
                200,
            )
        return _jsonrpc_result_obj(req_id, _tool_result(data, is_error=False)), 200

    return _jsonrpc_error_obj(req_id, -32601, f"Method not found: {method}"), 200


async def handle_mcp_get(request: Request) -> Response:
    """Stateless Streamable HTTP: GET /mcp is not allowed (501 on non-SQLite backend)."""
    if request.app.state.config.backend != "sqlite" or request.app.state.store is None:
        return JSONResponse(
            {"error": "not_supported"},
            status_code=501,
            headers=_NO_STORE_HEADERS,
        )
    if not _is_origin_allowed(request):
        return JSONResponse(
            {"error": "forbidden_origin"},
            status_code=403,
            headers=_NO_STORE_HEADERS,
        )
    return Response(
        status_code=405,
        headers={"Allow": "POST", "Cache-Control": "no-store"},
    )


async def handle_mcp_post(request: Request) -> Response:
    """Handle MCP Streamable HTTP JSON-RPC 2.0 POST requests (single or batch)."""
    if request.app.state.config.backend != "sqlite" or request.app.state.store is None:
        return JSONResponse(
            {"error": "not_supported"},
            status_code=501,
            headers=_NO_STORE_HEADERS,
        )

    if not _is_origin_allowed(request):
        return JSONResponse(
            {"error": "forbidden_origin"},
            status_code=403,
            headers=_NO_STORE_HEADERS,
        )

    store: SqliteShapeStore = request.app.state.store
    raw_token = _extract_bearer_token(request)
    if raw_token is None:
        return JSONResponse(
            {"error": "unauthorized"},
            status_code=401,
            headers=_UNAUTHORIZED_HEADERS,
        )

    auth = await run_in_threadpool(store.authenticate_api_token, raw_token, now=int(time.time()))
    if auth is None:
        return JSONResponse(
            {"error": "unauthorized"},
            status_code=401,
            headers=_UNAUTHORIZED_HEADERS,
        )
    user, token_info = auth

    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type != "application/json":
        return JSONResponse(
            {"error": "unsupported_media_type"},
            status_code=415,
            headers=_NO_STORE_HEADERS,
        )

    body = bytearray()
    try:
        async for chunk in request.stream():
            if len(chunk) + len(body) > MCP_MAX_BODY_BYTES:
                return JSONResponse(
                    {"error": "payload_too_large"},
                    status_code=413,
                    headers=_NO_STORE_HEADERS,
                )
            body.extend(chunk)
        payload = json.loads(body.decode("utf-8"))
    except (ValueError, UnicodeDecodeError, RecursionError, ClientDisconnect):
        return _jsonrpc_error(None, -32700, "Parse error", http_status=400)
    if has_lone_surrogate(payload):
        # "\\ud800" parses but is not text: a parse error, like any other invalid JSON text.
        return _jsonrpc_error(None, -32700, "Parse error", http_status=400)

    if isinstance(payload, list):
        if not payload or len(payload) > MCP_MAX_BATCH_SIZE:
            return _jsonrpc_error(None, -32600, "Invalid Request", http_status=400)
        responses: list[dict[str, Any]] = []
        for item in payload:
            resp_obj, _ = await _dispatch_jsonrpc_item(item, store, user, token_info)
            if resp_obj is not None:
                responses.append(resp_obj)
        if not responses:
            return Response(status_code=202, headers=_NO_STORE_HEADERS)
        return JSONResponse(responses, status_code=200, headers=_NO_STORE_HEADERS)

    if isinstance(payload, dict):
        resp_obj, http_status = await _dispatch_jsonrpc_item(payload, store, user, token_info)
        if resp_obj is None:
            return Response(status_code=202, headers=_NO_STORE_HEADERS)
        return JSONResponse(resp_obj, status_code=http_status, headers=_NO_STORE_HEADERS)

    return _jsonrpc_error(None, -32600, "Invalid Request", http_status=400)
