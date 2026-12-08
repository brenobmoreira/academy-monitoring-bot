"""Meal photo draft: /api/meals/photo-draft and features.photoMeal (the model is always faked)."""

from __future__ import annotations

import asyncio
import base64
import json
import logging
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agent import photo_meal, workout_asgi
from agent.storage.sqlite_store import SqliteShapeStore

ORIGIN = "https://shape.example.test"
PEPPER = "photo-meal-backend-test-pepper-0123456789"
LUAN_CODE = "luan-photo-secret-code-123456"
BRENO_CODE = "breno-photo-secret-code-654321"
FAKE_KEY = "fake-llm-key-for-photo-tests-0123456789"
JPEG = b"\xff\xd8\xff\xe0" + b"PHOTOBYTES" * 100
WEBP = b"RIFF\x00\x00\x10\x00WEBP" + b"w" * 1024
ENV_NAMES = (
    "LLM_API_KEY",
    "LLM_MODEL",
    "LLM_FALLBACK_MODEL",
    "LLM_FALLBACK_API_KEY",
    "PHOTO_MODEL",
    "TRANSCRIBE_API_KEY",
    "TRANSCRIBE_MODEL",
    "TRANSCRIBE_FALLBACK_MODEL",
    "VOICE_PARSE_MODEL",
    "VOICE_PARSE_API_KEY",
    "VOICE_PARSE_FALLBACK_MODEL",
)
URL = "/api/meals/photo-draft"


def _draft(*items: dict[str, Any], note: str | None = None) -> dict[str, Any]:
    return {"items": list(items), "note": note}


def _item(name: str, grams: Any = 100, food_id: str | None = None, confidence: str = "high") -> dict:
    return {"name": name, "foodId": food_id, "grams": grams, "confidence": confidence}


@dataclass
class FakeCompletion:
    """`replies` are consumed in order (the last one repeats); exceptions are raised."""

    replies: list[Any] = field(default_factory=lambda: [_draft(_item("Arroz, tipo 1, cozido", 150))])
    delay: float = 0.0
    calls: list[dict[str, Any]] = field(default_factory=list)

    async def __call__(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        reply = self.replies[min(len(self.calls), len(self.replies)) - 1]
        if self.delay:
            await asyncio.sleep(self.delay)
        if isinstance(reply, BaseException):
            raise reply
        content = reply if isinstance(reply, str) else json.dumps(reply)
        return {"choices": [{"message": {"content": content}}]}


@dataclass
class Env:
    store: SqliteShapeStore
    luan_id: str
    luan_food_id: int
    breno_food_id: int

    def taco(self, name: str) -> dict[str, Any]:
        with self.store.connect() as db:
            return dict(db.execute("SELECT * FROM taco_foods WHERE name = ?", (name,)).fetchone())


def _sqlite_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, *, key: str = FAKE_KEY) -> Env:
    for name in ENV_NAMES:
        monkeypatch.delenv(name, raising=False)
    db_path = tmp_path / "photo.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    luan = store.create_user("luan", "Luan", LUAN_CODE, timezone="America/Sao_Paulo")
    breno = store.create_user("breno", "Breno", BRENO_CODE, timezone="America/Sao_Paulo")
    luan_food = store.upsert_user_food(luan.id, "Whey Isolado Luan", "g", 30, 120, 27, 1, 0.5)
    breno_food = store.upsert_user_food(breno.id, "Bolo Secreto Breno", "g", 100, 350, 5, 50, 12)
    env = {
        "SHAPE_BACKEND": "sqlite",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_SQLITE_DB": str(db_path),
        "SHAPE_SESSION_PEPPER": PEPPER,
        "LLM_MODEL": "gemini/gemini-3.8-flash",
        "LLM_API_KEY": key,
    }
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    return Env(store, luan.id, luan_food, breno_food)


def _client(completion: FakeCompletion) -> TestClient:
    return TestClient(workout_asgi.create_pilot_app(photo_completion=completion), base_url=ORIGIN)


def _sign_in(client: TestClient) -> None:
    res = client.post("/api/session", json={"user": "luan", "code": LUAN_CODE}, headers={"Origin": ORIGIN})
    assert res.status_code == 200, res.text


def _post(
    client: TestClient,
    body: bytes = JPEG,
    content_type: str = "image/jpeg",
    params: dict[str, str] | None = None,
    **headers: str,
) -> Any:
    return client.post(
        URL, content=body, params=params, headers={"Origin": ORIGIN, "Content-Type": content_type, **headers}
    )


@pytest.fixture
def setup(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> Iterator[tuple[Env, FakeCompletion, TestClient]]:
    env = _sqlite_env(monkeypatch, tmp_path)
    completion = FakeCompletion()
    with _client(completion) as client:
        _sign_in(client)
        yield env, completion, client


def _code(response: Any) -> tuple[int, str]:
    assert response.headers["cache-control"] == "no-store"
    return response.status_code, response.json()["code"]


def test_draft_is_built_from_the_table_never_from_the_model(setup) -> None:
    env, completion, client = setup
    rice = env.taco("Arroz, tipo 1, cozido")
    reply = _draft(
        {**_item("arroz", 150, f"t{rice['id']}"), "kcal": 9999},
        _item("Whey do Luan", 60, f"c{env.luan_food_id}", "medium"),
        _item("Molho desconhecido", 30, None, "high"),
        note="Não dá para ver o óleo usado no preparo.",
    )
    completion.replies = [reply]

    res = _post(client, params={"hint": "arroz integral"})

    assert res.status_code == 200, res.text
    assert res.headers["cache-control"] == "no-store"
    body = res.json()
    first, second, third = body["items"]
    assert first["name"] == "Arroz, tipo 1, cozido" and first["foodId"] == f"t{rice['id']}"
    assert first["kcal"] == round(rice["kcal"] * 1.5, 1)
    assert second["kcal"] == 240 and second["protein_g"] == 54
    assert third == {
        "name": "Molho desconhecido",
        "foodId": None,
        "grams": 30,
        "confidence": "low",
        "kcal": 0,
        "protein_g": 0,
        "carbs_g": 0,
        "fat_g": 0,
        "fiber_g": 0,
    }
    assert body["totals"]["kcal"] == round(rice["kcal"] * 1.5 + 240, 1)
    assert body["note"] == "Não dá para ver o óleo usado no preparo."


def test_prompt_carries_image_hint_common_and_own_foods_only(setup) -> None:
    env, completion, client = setup
    assert _post(client, params={"hint": "feijao preto"}).status_code == 200

    call = completion.calls[0]
    assert call["model"] == "gemini/gemini-3.8-flash" and call["api_key"] == FAKE_KEY
    text, image = call["messages"][1]["content"]
    assert image["image_url"]["url"] == "data:image/jpeg;base64," + base64.b64encode(JPEG).decode()
    assert "Dica do usuário: feijao preto" in text["text"]
    assert f"c{env.luan_food_id} Whey Isolado Luan" in text["text"]
    assert "Feijão, preto, cozido" in text["text"]
    assert "Bolo Secreto" not in text["text"]


def test_common_food_list_matches_the_seeded_catalog(setup) -> None:
    env, _, _ = setup
    with env.store.connect() as db:
        names = {photo_meal.norm(r["name"]) for r in db.execute("SELECT name FROM taco_foods").fetchall()}
    missing = [n for n in photo_meal.COMMON_FOODS if photo_meal.norm(n) not in names]
    assert not missing
    assert 100 <= len(photo_meal.COMMON_FOODS) <= 130


def test_fake_and_foreign_food_ids_are_rejected(setup) -> None:
    env, completion, client = setup
    completion.replies = [
        _draft(
            _item("Bolo Secreto Breno", 100, f"c{env.breno_food_id}"),
            _item("Coisa inventada", 100, "t99999999"),
        )
    ]
    items = _post(client).json()["items"]
    assert [(i["foodId"], i["kcal"], i["confidence"]) for i in items] == [
        (None, 0, "low"),
        (None, 0, "low"),
    ]


def test_name_fallback_matches_the_catalog_and_lowers_high_confidence(setup) -> None:
    env, completion, client = setup
    completion.replies = [_draft(_item("Arroz branco cozido", 100, "t99999999"))]
    item = _post(client).json()["items"][0]
    assert item["name"] == "Arroz, tipo 1, cozido"
    assert item["foodId"] == f"t{env.taco(item['name'])['id']}"
    assert item["confidence"] == "medium" and item["kcal"] > 0


def test_at_most_twelve_items_and_grams_within_range(setup) -> None:
    _, completion, client = setup
    completion.replies = [
        _draft(
            _item("Banana, prata, crua", 0.5),
            _item("Banana, prata, crua", 1501),
            _item("Banana, prata, crua", float("nan")),
            *[_item("Banana, prata, crua", 1 + n) for n in range(14)],
        )
    ]
    items = _post(client).json()["items"]
    assert [i["grams"] for i in items] == [1 + n for n in range(12)]


def test_webp_is_accepted(setup) -> None:
    _, completion, client = setup
    assert _post(client, WEBP, "image/webp").status_code == 200
    assert completion.calls[0]["messages"][1]["content"][1]["image_url"]["url"].startswith(
        "data:image/webp;base64,"
    )


def test_size_type_magic_bytes_and_hint_limits(setup) -> None:
    _, completion, client = setup
    big = b"\xff\xd8\xff" + b"x" * photo_meal.PHOTO_MAX_BYTES
    assert _code(_post(client, big)) == (413, "too_large")
    # Chunked upload (no Content-Length) hits the same ceiling while streaming.
    chunked: Any = iter([big])
    assert _code(_post(client, chunked)) == (413, "too_large")
    assert _code(_post(client, content_type="image/png")) == (415, "unsupported_format")
    assert _code(_post(client, content_type="application/json")) == (415, "unsupported_format")
    png = b"\x89PNG\r\n\x1a\n" + b"p" * 1024
    assert _code(_post(client, png)) == (415, "unsupported_format")
    assert _code(_post(client, WEBP, "image/jpeg")) == (415, "unsupported_format")
    assert _code(_post(client, b"")) == (415, "unsupported_format")
    assert _code(_post(client, params={"hint": "a" * 201})) == (422, "invalid_hint")
    assert completion.calls == []


def test_slow_upload_times_out(monkeypatch: pytest.MonkeyPatch, setup) -> None:
    _, completion, client = setup

    async def slow(*_args: Any, **_kwargs: Any) -> bytes:
        raise workout_asgi._VoiceError("timeout")

    monkeypatch.setattr(workout_asgi, "_read_audio", slow)
    assert _code(_post(client)) == (408, "upload_timeout")
    assert completion.calls == []


def test_only_a_web_session_of_this_origin_may_post(setup) -> None:
    _, completion, client = setup
    assert _code(_post(client, Authorization="Bearer shp_pat_" + "a" * 40)) == (403, "pat_forbidden")
    assert _code(_post(client, Origin="https://evil.example")) == (403, "origin_forbidden")
    assert _code(_post(client, **{"X-Shape-Account": "someone-else"})) == (409, "account_mismatch")
    client.cookies.clear()
    assert _code(_post(client)) == (401, "unauthenticated")
    assert completion.calls == []
    assert client.get(URL).headers["cache-control"] == "no-store"


def test_five_per_minute(setup) -> None:
    _, completion, client = setup
    for _ in range(5):
        assert _post(client).status_code == 200
    res = _post(client)
    assert _code(res) == (429, "rate_limited")
    assert res.headers["retry-after"] == "60"
    assert len(completion.calls) == 5


def test_thirty_per_day(setup) -> None:
    env, completion, client = setup
    for _ in range(30):
        assert env.store.check_rate_limit(f"photo_day:{env.luan_id}", window=86_400, limit=30)
    res = _post(client)
    assert _code(res) == (429, "rate_limited")
    assert res.headers["retry-after"] == "86400"
    assert completion.calls == []


def test_global_concurrency_is_shared_with_voice(setup) -> None:
    _, completion, client = setup
    gate = client.app.state.voice.gate  # type: ignore[attr-defined]
    assert gate.max_concurrent == 4
    gate._active = 4
    assert _code(_post(client)) == (429, "rate_limited")
    gate._active = 0
    assert completion.calls == []


def test_model_timeout_is_504(monkeypatch: pytest.MonkeyPatch, setup) -> None:
    _, completion, client = setup
    monkeypatch.setattr(photo_meal, "PHOTO_MODEL_TIMEOUT_S", 0.05)
    completion.delay = 1.0
    res = _post(client)
    assert _code(res) == (504, "timeout")
    assert "demorou" in res.json()["error"]["message"]


@pytest.mark.parametrize(
    "bad",
    [
        "isto não é JSON",
        {"itens": []},
        _draft({"name": "Arroz", "grams": "muito"}),
        _draft({"name": "Arroz", "grams": 10, "confidence": "certeza"}),
    ],
)
def test_invalid_output_retries_once_then_502(setup, bad: Any) -> None:
    _, completion, client = setup
    completion.replies = [bad]
    assert _code(_post(client)) == (502, "parse_failed")
    assert len(completion.calls) == 2


def test_retry_after_invalid_output_can_succeed(setup) -> None:
    _, completion, client = setup
    completion.replies = ["```quebrado", _draft(_item("Banana, prata, crua", 80))]
    assert _post(client).json()["items"][0]["grams"] == 80
    assert len(completion.calls) == 2


def test_provider_error_uses_the_fallback_model(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    monkeypatch.setenv("PHOTO_MODEL", "gemini/photo-model")
    monkeypatch.setenv("LLM_FALLBACK_MODEL", "gemini/fallback-model")
    completion = FakeCompletion(replies=[RuntimeError("boom"), _draft()])
    with _client(completion) as client:
        _sign_in(client)
        assert _post(client).json()["items"] == []
    assert [c["model"] for c in completion.calls] == ["gemini/photo-model", "gemini/fallback-model"]


@pytest.mark.parametrize("fallback_key", ["", "fake-fallback-key"])
def test_the_photo_never_falls_back_to_another_provider(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, fallback_key: str
) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    monkeypatch.setenv("LLM_FALLBACK_MODEL", "openai/gpt-vision")
    monkeypatch.setenv("LLM_FALLBACK_API_KEY", fallback_key)
    completion = FakeCompletion(replies=[RuntimeError("boom")])
    with _client(completion) as client:
        _sign_in(client)
        assert _code(_post(client)) == (502, "parse_failed")
    assert len(completion.calls) == 1


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("arroz\x00 integral\x07", "arroz integral"),
        ("a \u200b b\ufeff", "a b"),
        ("\U0001f468\u200d\U0001f373 fez", "\U0001f468\u200d\U0001f373 fez"),
        ("a" * 200 + "\x00", "a" * 200),
    ],
)
def test_hint_drops_invisible_characters_but_keeps_emoji(raw: str, clean: str) -> None:
    assert photo_meal.clean_hint([raw]) == clean


def test_provider_error_without_fallback_is_not_retried(setup) -> None:
    _, completion, client = setup
    completion.replies = [RuntimeError("boom")]
    assert _code(_post(client)) == (502, "parse_failed")
    assert len(completion.calls) == 1


def test_no_image_hint_or_model_output_reaches_the_log(setup, caplog: pytest.LogCaptureFixture) -> None:
    _, completion, client = setup
    completion.replies = [
        RuntimeError("PHOTOBYTES leaked by provider"),
    ]
    with caplog.at_level(logging.DEBUG):
        _post(client, params={"hint": "segredo-da-dica"})
        completion.replies = [_draft(_item("Prato Sigiloso", 100))]
        assert _post(client).status_code == 200
    text = caplog.text
    # httpx is the test client itself (it prints the request URL); every other logger is the server.
    server = "\n".join(r.getMessage() for r in caplog.records if not r.name.startswith("httpx"))
    for leaked in ("PHOTOBYTES", base64.b64encode(JPEG).decode()[:40], "segredo-da-dica", "Sigiloso"):
        assert leaked not in server
    assert FAKE_KEY not in text
    assert f"status=200 code=ok bytes={len(JPEG)} items=1" in text


def test_capability_requires_sqlite_model_and_key(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    def feature() -> tuple[bool, int]:
        with _client(FakeCompletion()) as client:
            flag = client.get("/api/capabilities").json()["features"]["photoMeal"]
            return flag, _post(client).status_code

    _sqlite_env(monkeypatch, tmp_path)
    assert feature() == (True, 401)
    monkeypatch.delenv("LLM_API_KEY")
    assert feature() == (False, 503)
    monkeypatch.setenv("LLM_API_KEY", FAKE_KEY)
    monkeypatch.delenv("LLM_MODEL")
    assert feature() == (False, 503)
    # Without LLM_MODEL the key's provider is unknown, so PHOTO_MODEL alone does not get it.
    monkeypatch.setenv("PHOTO_MODEL", "gemini/photo-model")
    assert feature() == (False, 503)
    # LLM_API_KEY is never sent to another provider.
    monkeypatch.setenv("LLM_MODEL", "gemini/gemini-3.8-flash")
    monkeypatch.setenv("PHOTO_MODEL", "openai/gpt-vision")
    assert feature() == (False, 503)


def test_sheet_backend_has_no_photo() -> None:
    config = photo_meal.PhotoConfig(model="gemini/x", api_key=FAKE_KEY)
    assert photo_meal.build_photo_services(config, backend="sheet").analyzer is None
    assert photo_meal.build_photo_services(config, backend="sqlite").analyzer is not None


def test_saving_the_reviewed_plate_records_source_photo(setup) -> None:
    env, _, client = setup
    res = client.post(
        "/api/meals",
        json={
            "v": 1,
            "t": "food",
            "id": "a" * 32,
            "args": {
                "date": workout_asgi.datetime.now(workout_asgi.ZoneInfo("America/Sao_Paulo"))
                .date()
                .isoformat(),
                "meal": "Almoço",
                "items": [{"food": "Arroz, tipo 1, cozido", "qty": 150, "unit": "g", "measure": "Estimada"}],
                "source": "photo",
            },
        },
        headers={"Origin": ORIGIN, "X-Shape-Account": env.luan_id},
    )
    assert res.status_code == 200, res.text
    with env.store.connect() as db:
        assert db.execute("SELECT source FROM meal_logs").fetchone()["source"] == "photo"
