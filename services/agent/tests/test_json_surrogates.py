"""Request JSON carrying a lone UTF-16 surrogate ("\\ud800") is a client error on every route,
never a 5xx, and nothing reaches the database; valid non-ASCII text (accents, emoji, CJK) still
round-trips. Python's `json` accepts the escape, but the result is not text: it cannot be
encoded for the response or bound by SQLite. All data is synthetic."""

from __future__ import annotations

import json
import sqlite3
from typing import Any

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.auth import strict_json_object
from agent.json_text import has_lone_surrogate, is_lone_surrogate_error
from agent.miniapp import parse_payload
from agent.storage.sqlite_store import SqliteShapeStore
from agent.voice_parser import VoiceParseError, parse_json_object

ORIGIN = "https://shape.example.test"
PEPPER = "json-surrogate-test-pepper-0123456789abcdef"
CODES = {"luan": "luan-surrogate-code-for-tests-01", "breno": "breno-surrogate-code-for-test-02"}
LONE = "\ud800"
VALID_TEXT = "Pão de queijo 💪 豆腐"


@pytest.fixture
def env(monkeypatch, tmp_path):
    path = tmp_path / "shape.sqlite3"
    store = SqliteShapeStore(path, PEPPER)
    ids = {slug: store.create_user(slug, slug.title(), code).id for slug, code in CODES.items()}
    status, league = store.create_league(ids["luan"], "Liga Teste")
    assert status == "created" and league is not None
    assert store.join_league(ids["breno"], league["inviteCode"])[0] == "joined"
    raw_token, _ = store.create_api_token(ids["luan"], "Claude", scope="read_write")
    for var in ("SHEET_API_URL", "SHEET_API_KEY", "SHAPE_PILOT_ACCESS_CODE", "SHAPE_DEFAULT_USER"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("SHAPE_BACKEND", "sqlite")
    monkeypatch.setenv("SHAPE_PILOT_ORIGIN", ORIGIN)
    monkeypatch.setenv("SHAPE_SQLITE_DB", str(path))
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    monkeypatch.setenv("SHAPE_PHOTOS_DIR", str(tmp_path / "photos"))
    return {
        "store": store,
        "path": path,
        "ids": ids,
        "league": league["id"],
        "invite": league["inviteCode"],
        "token": raw_token,
    }


def _client() -> TestClient:
    return TestClient(workout_asgi.app, base_url=ORIGIN)


def _sign_in(client: TestClient, env: dict[str, Any], slug: str = "luan") -> dict[str, str]:
    res = client.post("/api/session", json={"slug": slug, "code": CODES[slug]}, headers={"Origin": ORIGIN})
    assert res.status_code == 200
    return {"Origin": ORIGIN, "X-Shape-Account": env["ids"][slug]}


# Bookkeeping, not user data: the signed-in session's last-seen, and the password-change rate
# limit, which by design counts an attempt before the body is read.
_VOLATILE = {"sessions", "user_sessions", "login_attempts"}


def _counts(path) -> dict[str, int]:
    with sqlite3.connect(path) as db:
        names = [
            r[0]
            for r in db.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
            )
        ]
        return {
            n: db.execute(f'SELECT COUNT(*) FROM "{n}"').fetchone()[0] for n in names if n not in _VOLATILE
        }


def _raw(body: Any) -> str:
    # ensure_ascii (the default) writes a lone surrogate as the escape "\ud800": valid JSON syntax.
    text = json.dumps(body)
    assert "\\ud800" in text or "\\udfff" in text
    return text


def _bodies(valid: dict[str, Any], field: str) -> list[dict[str, Any]]:
    """The route's own valid body with a surrogate in an extra key, and in a nested value."""
    in_key = {**valid, f"x{LONE}": 1}
    nested = dict(valid)
    nested[field] = (
        {"deep": [f"a{LONE}b", {"k": "\udfff"}]} if field not in valid else f"{valid[field]}{LONE}"
    )
    return [in_key, nested, {**valid, "extra": {"list": ["ok", {"\udfff": [LONE]}]}}]


def _routes(env: dict[str, Any]) -> list[tuple[str, str, dict[str, Any], str]]:
    league = env["league"]
    return [
        # profile / plan / meals / water / workouts
        ("PUT", "/api/profile", {"displayName": "Luan", "heightCm": 180}, "displayName"),
        ("PUT", "/api/plan", {"name": "Plano", "sessions": []}, "name"),
        ("POST", "/api/meals", {"id": "m-1", "date": "2026-12-01", "items": [{"name": "Arroz"}]}, "items"),
        ("POST", "/api/water", {"id": "w-1", "date": "2026-12-01", "waterL": 0.5}, "notes"),
        ("POST", "/api/workouts", {"id": "t-1", "date": "2026-12-01", "session": "Treino A"}, "session"),
        ("POST", "/api/checkins", {"date": "2026-12-01", "weightKg": 80}, "notes"),
        ("POST", "/api/exercises", {"name": "Supino"}, "name"),
        # foods
        (
            "POST",
            "/api/foods/custom",
            {
                "name": "Whey",
                "baseUnit": "g",
                "baseQty": 30,
                "kcal": 120,
                "protein": 24,
                "carbs": 2,
                "fat": 1,
            },
            "name",
        ),
        ("POST", "/api/foods/favorites", {"name": "Café", "items": []}, "name"),
        # leagues
        ("POST", "/api/leagues", {"name": "Liga Nova"}, "name"),
        ("POST", "/api/leagues/join", {"inviteCode": env["invite"]}, "inviteCode"),
        (
            "POST",
            f"/api/leagues/{league}/challenges",
            {"kind": "workout_days", "durationDays": 7, "target": 3, "startDate": "2026-12-01"},
            "kind",
        ),
        ("PUT", f"/api/leagues/{league}/feed/sharing", {"share": True}, "share"),
        ("PUT", f"/api/leagues/{league}/feed/reactions", {"eventKey": "abc", "reaction": "fire"}, "eventKey"),
        # plan share
        ("POST", "/api/plan-shares", {"name": "Meu plano"}, "name"),
        ("POST", "/api/plan-shares/preview", {"code": "abc"}, "code"),
        ("POST", "/api/plan-shares/import", {"code": "abc"}, "code"),
        # photos (JSON confirmation)
        ("DELETE", "/api/progress/photos", {"confirm": "APAGAR"}, "confirm"),
        # tokens
        ("POST", "/api/tokens", {"name": "Claude"}, "name"),
        # auth
        ("POST", "/api/account/password", {"current": "x", "next": "y"}, "next"),
    ]


def test_every_family_refuses_a_lone_surrogate_with_its_json_error_and_writes_nothing(env) -> None:
    with _client() as client:
        headers = _sign_in(client, env)
        before = _counts(env["path"])
        for method, path, valid, field in _routes(env):
            for body in _bodies(valid, field):
                res = client.request(
                    method,
                    path,
                    content=_raw(body),
                    headers={**headers, "Content-Type": "application/json"},
                )
                assert res.status_code == 400, (method, path, res.status_code, res.text)
                assert res.json() == {"status": "rejected", "code": "json"}, (method, path)
                assert "\\ud800" not in res.text and "\\udfff" not in res.text
        assert _counts(env["path"]) == before


@pytest.mark.parametrize(
    "path,valid,field",
    [
        ("/api/session", {"slug": "luan", "code": CODES["luan"]}, "slug"),
        (
            "/api/signup",
            {"inviteCode": "x", "user": "nova", "displayName": "Nova", "password": "p" * 12},
            "user",
        ),
    ],
)
def test_sign_in_and_sign_up_refuse_a_lone_surrogate(env, path, valid, field) -> None:
    with _client() as client:
        before = _counts(env["path"])
        for body in _bodies(valid, field):
            res = client.post(
                path, content=_raw(body), headers={"Origin": ORIGIN, "Content-Type": "application/json"}
            )
            assert res.status_code == 400 and res.json() == {"status": "rejected", "code": "json"}, res.text
        assert _counts(env["path"]) == before


def test_the_reported_challenge_case_is_a_400_not_a_503(env) -> None:
    with _client() as client:
        headers = {**_sign_in(client, env), "Content-Type": "application/json"}
        res = client.post(
            f"/api/leagues/{env['league']}/challenges", content='{"\\ud800": 1}', headers=headers
        )
        assert res.status_code == 400
        assert res.json() == {"status": "rejected", "code": "json"}


def test_mcp_answers_a_json_rpc_parse_error(env) -> None:
    headers = {"Authorization": f"Bearer {env['token']}", "Content-Type": "application/json"}
    with _client() as client:
        before = _counts(env["path"])
        valid = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "x", "arguments": {}}}
        bodies = [
            {**valid, LONE: 1},
            {**valid, "params": {"name": "log_water", "arguments": {"note": f"a{LONE}"}}},
            [valid, {**valid, "id": 2, "method": f"ping{LONE}"}],
        ]
        for body in bodies:
            res = client.post("/mcp", content=_raw(body), headers=headers)
            assert res.status_code == 400, res.text
            payload = res.json()
            assert payload["jsonrpc"] == "2.0" and payload["id"] is None
            assert payload["error"]["code"] == -32700
        assert _counts(env["path"]) == before


def test_percent_encoded_surrogates_in_path_and_query_never_reach_handlers_as_surrogates(env) -> None:
    # Starlette/uvicorn decode %ED%A0%80 with errors="replace": U+FFFD, never a lone surrogate.
    with _client() as client:
        headers = _sign_in(client, env)
        for path in (
            "/api/leagues/%ED%A0%80",
            "/api/leagues/%ED%A0%80/challenges",
            f"/api/leagues/{env['league']}/feed?before=%ED%A0%80",
            "/api/exercises/history?name=%ED%A0%80",
            "/api/workouts/%ED%A0%80",
            "/api/progress/photos/%ED%A0%80",
        ):
            res = client.get(path, headers=headers)
            assert res.status_code < 500, (path, res.status_code, res.text)


def test_valid_non_ascii_text_round_trips(env) -> None:
    with _client() as client:
        headers = _sign_in(client, env)
        food = {
            "name": VALID_TEXT,
            "baseUnit": "g",
            "baseQty": 30,
            "kcal": 120,
            "protein": 24,
            "carbs": 2,
            "fat": 1,
        }
        # Sent both raw (UTF-8) and escaped, a valid surrogate pair included ("💪" = 💪).
        res = client.post(
            "/api/foods/custom",
            content=json.dumps(food, ensure_ascii=False).encode("utf-8"),
            headers={**headers, "Content-Type": "application/json"},
        )
        assert res.status_code == 201, res.text
        assert res.json()["food"]["name"] == VALID_TEXT
        listed = client.get("/api/foods/custom", headers=headers).json()
        assert VALID_TEXT in json.dumps(listed, ensure_ascii=False)

        league_name = "Liga 💪 Ação 中文"
        res = client.post(
            "/api/leagues",
            content=json.dumps({"name": league_name}),  # ensure_ascii: 💪 travels as a surrogate pair
            headers={**headers, "Content-Type": "application/json"},
        )
        assert res.status_code in (200, 201), res.text
        names = [lg["name"] for lg in client.get("/api/leagues", headers=headers).json()["leagues"]]
        assert league_name in names


def test_the_json_helper_never_turns_an_encoding_error_into_a_5xx() -> None:
    res = workout_asgi._json({"errors": [{"path": f"x{LONE}"}]}, 422)
    assert res.status_code == 422
    assert json.loads(bytes(res.body)) == {"status": "rejected", "code": "invalid_text"}


def test_the_json_helper_lets_other_encoding_errors_surface(monkeypatch) -> None:
    def explode(*_a: Any, **_k: Any) -> Any:
        raise UnicodeEncodeError("latin-1", "ção", 0, 1, "ordinal not in range")

    monkeypatch.setattr(workout_asgi, "JSONResponse", explode)
    with pytest.raises(UnicodeEncodeError):
        workout_asgi._json({"ok": True})


def test_is_lone_surrogate_error() -> None:
    with pytest.raises(UnicodeEncodeError) as caught:
        LONE.encode("utf-8")
    assert is_lone_surrogate_error(caught.value)
    with pytest.raises(UnicodeEncodeError) as caught:
        "ção".encode("ascii")
    assert not is_lone_surrogate_error(caught.value)


@pytest.mark.parametrize(
    ("error", "status", "code"),
    [
        (UnicodeEncodeError("utf-8", f"a{LONE}", 1, 2, "surrogates not allowed"), 422, "invalid_text"),
        (
            UnicodeEncodeError("latin-1", "secret-ção", 7, 8, "ordinal not in range"),
            503,
            "service_unavailable",
        ),
    ],
)
def test_the_middleware_maps_only_surrogate_errors_to_422(
    env, monkeypatch, caplog, error, status, code
) -> None:
    def explode(*_a: Any, **_k: Any) -> Any:
        raise error

    with _client() as client:
        headers = _sign_in(client, env)
        monkeypatch.setattr(workout_asgi.SqliteShapeStore, "list_custom_foods_and_favorites", explode)
        with caplog.at_level("WARNING"):
            res = client.get("/api/foods/custom", headers=headers)
    assert res.status_code == status
    assert res.json()["code"] == code
    assert res.headers.get("X-Content-Type-Options") == "nosniff"
    assert "secret" not in caplog.text and LONE not in caplog.text


def test_has_lone_surrogate() -> None:
    assert not has_lone_surrogate({"a": [VALID_TEXT, 1, None, {"b": "ç"}]})
    assert has_lone_surrogate({"a": [{"b": "\udfff"}]})
    assert has_lone_surrogate({LONE: 1})
    deep: Any = LONE
    for _ in range(5000):
        deep = [deep]
    assert has_lone_surrogate(deep)


def test_shared_parsers_refuse_a_lone_surrogate() -> None:
    with pytest.raises(ValueError):
        strict_json_object(b'{"v": 1, "kind": "tg_link", "credential": "a\\ud800"}')
    with pytest.raises(ValueError):
        strict_json_object('{"\\udfff": 1}')
    assert strict_json_object('{"name": "\\ud83d\\udcaa"}') == {"name": "💪"}

    with pytest.raises(VoiceParseError):
        parse_json_object('{"items": [{"name": "a\\ud800"}]}')
    assert parse_json_object('{"items": [{"name": "Pão 💪"}]}') == {"items": [{"name": "Pão 💪"}]}

    from datetime import date

    payload, errors = parse_payload('{"kind": "water", "\\ud800": 1}', date(2026, 12, 1))
    assert payload is None and errors == ["os dados do formulário não são um JSON válido"]
