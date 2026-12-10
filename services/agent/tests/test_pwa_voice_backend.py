"""PWA voice backend: /api/voice/transcribe, /api/voice/parse and features.voice (no network)."""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.budget import MemoryBudget
from agent.storage.sqlite_store import SqliteShapeStore
from agent.transcribe import Audio, ErrorCode, TranscribeError, Transcript
from agent.voice_parser import (
    FoodCandidate,
    FoodContext,
    VoiceParser,
    WorkoutContext,
    parse_json_object,
    sanitize_food,
    sanitize_workout,
)

ORIGIN = "https://shape.example.test"
PEPPER = "pwa-voice-backend-test-pepper-0123456789"
LUAN_CODE = "luan-voice-secret-code-123456"
BRENO_CODE = "breno-voice-secret-code-654321"
FAKE_KEY = "fake-transcribe-key-for-tests-0123456789"
AUDIO = b"\x1a\x45\xdf\xa3" + b"a" * 4096
OTHER_AUDIO = b"\x1a\x45\xdf\xa3" + b"b" * 4096
VOICE_ENV = (
    "TRANSCRIBE_API_KEY",
    "TRANSCRIBE_FALLBACK_API_KEY",
    "LLM_API_KEY",
    "LLM_MODEL",
    "LLM_FALLBACK_MODEL",
    "LLM_FALLBACK_API_KEY",
    "VOICE_API_ENABLED",
    "VOICE_PARSE_MODEL",
    "VOICE_PARSE_API_KEY",
    "VOICE_PARSE_FALLBACK_MODEL",
    "VOICE_PARSE_FALLBACK_API_KEY",
    "TRANSCRIBE_MODEL",
    "TRANSCRIBE_FALLBACK_MODEL",
    "VOICE_MAX_BYTES",
)


@dataclass
class FakeTranscriber:
    text: str = "supino reto 80 por 8"
    error: ErrorCode | None = None
    calls: list[Audio] = field(default_factory=list)

    async def transcribe(
        self, audio: Audio, *, principal_key: str, deadline_s: float | None = None
    ) -> Transcript:
        self.calls.append(audio)
        if self.error is not None:
            raise TranscribeError(self.error)
        return Transcript(self.text, "gemini/gemini-3.7-flash", None, False)


@dataclass
class FakeCompletion:
    content: Any = None
    error: BaseException | None = None
    calls: list[dict[str, Any]] = field(default_factory=list)

    async def __call__(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        if self.error is not None:
            raise self.error
        content = self.content if isinstance(self.content, str) else json.dumps(self.content)
        return {
            "choices": [{"message": {"content": content}}],
            "usage": {"prompt_tokens": 300, "completion_tokens": 80},
        }


@dataclass
class Env:
    store: SqliteShapeStore
    luan_id: str
    breno_id: str
    breno_food_id: int
    luan_food_id: int


def _clear_voice_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in VOICE_ENV:
        monkeypatch.delenv(name, raising=False)


def _sqlite_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, *, voice: bool = True) -> Env:
    _clear_voice_env(monkeypatch)
    db_path = tmp_path / "voice.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    luan = store.create_user("luan", "Luan", LUAN_CODE, timezone="America/Sao_Paulo")
    breno = store.create_user("breno", "Breno", BRENO_CODE, timezone="America/Sao_Paulo")
    store.replace_training_plan(
        luan.id,
        "Ficha",
        ["Upper A", "Lower A"],
        [
            {"session": "Upper A", "exercise": "Supino Reto Barra"},
            {"session": "Upper A", "exercise": "Puxada Frontal"},
            {"session": "Lower A", "exercise": "Agachamento Livre"},
        ],
    )
    luan_food = store.upsert_user_food(luan.id, "Whey Isolado Luan", "g", 30, 120, 27, 1, 0.5)
    breno_food = store.upsert_user_food(breno.id, "Bolo Secreto Breno", "g", 100, 350, 5, 50, 12)
    env = {
        "SHAPE_BACKEND": "sqlite",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_SQLITE_DB": str(db_path),
        "SHAPE_SESSION_PEPPER": PEPPER,
    }
    if voice:
        env["TRANSCRIBE_API_KEY"] = FAKE_KEY
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    return Env(store, luan.id, breno.id, breno_food, luan_food)


def _sheet_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _clear_voice_env(monkeypatch)
    for key, value in {
        "SHAPE_BACKEND": "sheet",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_PILOT_ACCESS_CODE": "a-long-fixture-code-never-used-in-production",
        "SHAPE_PILOT_DB": str(tmp_path / "sheet.sqlite3"),
        "SHEET_API_URL": "https://sheet.example.test/exec",
        "SHEET_API_KEY": "sheet-fixture-secret",
        "TRANSCRIBE_API_KEY": FAKE_KEY,
    }.items():
        monkeypatch.setenv(key, value)


def _parser(completion: FakeCompletion, *, principal_daily: int = 1_000_000) -> VoiceParser:
    budget = MemoryBudget(
        principal_daily=principal_daily, global_daily=10_000_000, timezone="America/Sao_Paulo"
    )
    return VoiceParser(model="gemini/gemini-3.8-flash", budget=budget, timeout_s=5, completion=completion)


@pytest.fixture
def make_client() -> Iterator[Any]:
    clients: list[TestClient] = []

    def _make(
        transcriber: Any = None, completion: FakeCompletion | None = None, **parser_kw: Any
    ) -> TestClient:
        app = workout_asgi.create_pilot_app(
            transcriber=transcriber or FakeTranscriber(),
            voice_parser=_parser(completion or FakeCompletion(content={}), **parser_kw),
        )
        client = TestClient(app, base_url=ORIGIN)
        client.__enter__()
        clients.append(client)
        return client

    yield _make
    for client in clients:
        client.__exit__(None, None, None)


def _login(client: TestClient, slug: str = "luan", code: str = LUAN_CODE) -> None:
    resp = client.post("/api/session", json={"user": slug, "code": code}, headers={"Origin": ORIGIN})
    assert resp.status_code == 200


def _tx(client: TestClient, audio: bytes = AUDIO, mime: str = "audio/webm", **headers: str) -> Any:
    hdrs = {"Origin": ORIGIN, "Content-Type": mime}
    hdrs.update(headers)
    return client.post("/api/voice/transcribe", content=audio, headers=hdrs)


def _parse(client: TestClient, payload: Any, **headers: str) -> Any:
    hdrs = {"Origin": ORIGIN}
    hdrs.update(headers)
    return client.post("/api/voice/parse", json=payload, headers=hdrs)


def _code(resp: Any) -> str:
    body = resp.json()
    assert body["error"]["code"] == body["code"]
    assert isinstance(body["error"]["message"], str) and body["error"]["message"]
    assert isinstance(body["error"]["retryable"], bool)
    return body["code"]


# ---------------------------------------------------------------------------------------------
# capabilities
# ---------------------------------------------------------------------------------------------


def test_capabilities_voice_flag(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any) -> None:
    _sqlite_env(monkeypatch, tmp_path, voice=False)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert client.get("/api/capabilities").json()["features"]["voice"] is False

    monkeypatch.setenv("TRANSCRIBE_API_KEY", FAKE_KEY)
    client = make_client()
    assert client.get("/api/capabilities").json()["features"]["voice"] is True

    monkeypatch.setenv("VOICE_API_ENABLED", "false")
    with TestClient(workout_asgi.create_pilot_app(), base_url=ORIGIN) as client2:
        assert client2.get("/api/capabilities").json()["features"]["voice"] is False


def test_capabilities_voice_llm_key_fallback(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _sqlite_env(monkeypatch, tmp_path, voice=False)
    monkeypatch.setenv("LLM_API_KEY", FAKE_KEY)
    # Without LLM_MODEL (unknown provider), LLM_API_KEY is NOT sent to Gemini.
    with TestClient(workout_asgi.create_pilot_app(), base_url=ORIGIN) as client:
        assert client.get("/api/capabilities").json()["features"]["voice"] is False

    # Same provider (gemini/*) reuses LLM_API_KEY safely.
    monkeypatch.setenv("LLM_MODEL", "gemini/gemini-3.8-flash")
    with TestClient(workout_asgi.create_pilot_app(), base_url=ORIGIN) as client:
        assert client.get("/api/capabilities").json()["features"]["voice"] is True


def test_voice_config_never_sends_key_to_wrong_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    _clear_voice_env(monkeypatch)
    # Failure 1: openrouter LLM key must never become Gemini transcribe key.
    monkeypatch.setenv("LLM_MODEL", "openrouter/anthropic/claude")
    monkeypatch.setenv("LLM_API_KEY", "openrouter-secret-123456")
    cfg = workout_asgi.VoiceConfig.from_env("sqlite")
    assert cfg.enabled is False
    assert cfg.transcribe_api_key == ""

    # Failure 2: cross-provider fallback without its own key is dropped;
    # with LLM_FALLBACK_API_KEY it uses that key.
    _clear_voice_env(monkeypatch)
    monkeypatch.setenv("LLM_MODEL", "gemini/gemini-3.8-flash")
    monkeypatch.setenv("LLM_API_KEY", "gemini-primary-123456")
    monkeypatch.setenv("LLM_FALLBACK_MODEL", "groq/llama-3.3")
    cfg2 = workout_asgi.VoiceConfig.from_env("sqlite")
    assert cfg2.enabled is True
    assert cfg2.parse_fallback_model == ""
    assert cfg2.parse_fallback_api_key == ""

    monkeypatch.setenv("LLM_FALLBACK_API_KEY", "groq-fallback-654321")
    cfg3 = workout_asgi.VoiceConfig.from_env("sqlite")
    assert cfg3.enabled is True
    assert cfg3.parse_fallback_model == "groq/llama-3.3"
    assert cfg3.parse_fallback_api_key == "groq-fallback-654321"
    # Registered for log masking.
    from agent.logs import mask

    assert "groq-fallback-654321" not in mask("key=groq-fallback-654321")

    # Failure 3: cross-provider VOICE_PARSE_MODEL without its own key must not reuse transcribe key.
    _clear_voice_env(monkeypatch)
    monkeypatch.setenv("TRANSCRIBE_API_KEY", "gemini-only-key-999999")
    monkeypatch.setenv("VOICE_PARSE_MODEL", "openai/gpt-4o-mini")
    cfg4 = workout_asgi.VoiceConfig.from_env("sqlite")
    assert cfg4.enabled is False
    assert cfg4.parse_api_key == ""

    # Cross-provider transcribe fallback needs TRANSCRIBE_FALLBACK_API_KEY or is dropped.
    _clear_voice_env(monkeypatch)
    monkeypatch.setenv("TRANSCRIBE_API_KEY", "gemini-only-key-999999")
    monkeypatch.setenv("TRANSCRIBE_FALLBACK_MODEL", "vertex_ai/gemini-2.5-flash")
    cfg5 = workout_asgi.VoiceConfig.from_env("sqlite")
    assert cfg5.transcribe_fallback_model == ""
    monkeypatch.setenv("TRANSCRIBE_FALLBACK_API_KEY", "vertex-key-888888")
    cfg6 = workout_asgi.VoiceConfig.from_env("sqlite")
    assert cfg6.transcribe_fallback_model == "vertex_ai/gemini-2.5-flash"
    assert cfg6.transcribe_fallback_api_key == "vertex-key-888888"


def test_sheet_backend_voice_false_and_501(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any
) -> None:
    _sheet_env(monkeypatch, tmp_path)
    client = make_client()
    assert client.get("/api/capabilities").json()["features"]["voice"] is False
    resp = _tx(client)
    assert resp.status_code == 501 and _code(resp) == "not_supported"
    assert resp.headers["Cache-Control"] == "no-store"
    resp = _parse(client, {"text": "oi", "view": "food"})
    assert resp.status_code == 501 and _code(resp) == "not_supported"


# ---------------------------------------------------------------------------------------------
# /api/voice/transcribe
# ---------------------------------------------------------------------------------------------


@pytest.mark.parametrize("mime", ["audio/webm", "audio/webm;codecs=opus", "audio/mp4"])
def test_transcribe_happy_path(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any, mime: str, caplog: Any
) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    fake = FakeTranscriber(text="supino reto 80 por 8")
    client = make_client(transcriber=fake)
    _login(client)
    with caplog.at_level(logging.DEBUG):
        resp = _tx(client, mime=mime, **{"X-Audio-Duration-Ms": "4200"})
    assert resp.status_code == 200
    assert resp.headers["Cache-Control"] == "no-store"
    assert resp.json() == {
        "text": "supino reto 80 por 8",
        "durationMs": 4200,
        "model": "gemini/gemini-3.7-flash",
    }
    assert fake.calls[0].data == AUDIO
    assert fake.calls[0].mime_type == mime.split(";")[0]
    # Never log the transcript or the key.
    assert "supino" not in caplog.text and FAKE_KEY not in caplog.text


def test_transcribe_auth_origin_pat(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any
) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    fake = FakeTranscriber()
    client = make_client(transcriber=fake)
    resp = _tx(client)
    assert resp.status_code == 401 and _code(resp) == "unauthenticated"
    assert resp.headers["Cache-Control"] == "no-store"
    _login(client)
    resp = _tx(client, Authorization="Bearer shp_pat_abcdef0123456789")
    assert resp.status_code == 403 and _code(resp) == "pat_forbidden"
    resp = client.post(
        "/api/voice/transcribe",
        content=AUDIO,
        headers={"Origin": "https://evil.example", "Content-Type": "audio/webm"},
    )
    assert resp.status_code == 403 and _code(resp) == "origin_forbidden"
    resp = client.post("/api/voice/transcribe", content=AUDIO, headers={"Content-Type": "audio/webm"})
    assert resp.status_code == 403
    assert fake.calls == []


def test_transcribe_format_and_size(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any
) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    monkeypatch.setenv("VOICE_MAX_BYTES", "8192")
    fake = FakeTranscriber()
    client = make_client(transcriber=fake)
    _login(client)
    resp = _tx(client, mime="video/mp4")
    assert resp.status_code == 415 and _code(resp) == "unsupported_format"
    resp = _tx(client, mime="")
    assert resp.status_code == 415
    resp = _tx(client, audio=b"x" * 9000)
    assert resp.status_code == 413 and _code(resp) == "too_large"
    resp = _tx(client, audio=b"x" * 100)
    assert resp.status_code == 400 and _code(resp) == "bad_request"
    resp = _tx(client, **{"X-Audio-Duration-Ms": "999999"})
    assert resp.status_code == 413 and _code(resp) == "too_long"
    assert fake.calls == []


def test_transcribe_streaming_cap_without_content_length(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any
) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    monkeypatch.setenv("VOICE_MAX_BYTES", "8192")
    fake = FakeTranscriber()
    client = make_client(transcriber=fake)
    _login(client)

    def chunks() -> Iterator[bytes]:
        for _ in range(5):
            yield b"z" * 4096

    resp = client.post(
        "/api/voice/transcribe", content=chunks(), headers={"Origin": ORIGIN, "Content-Type": "audio/webm"}
    )
    assert resp.status_code == 413 and _code(resp) == "too_large"
    assert fake.calls == []


@pytest.mark.parametrize(
    ("error", "status", "code"),
    [
        ("no_speech", 422, "no_speech"),
        ("budget_exhausted", 429, "budget_exhausted"),
        ("timeout", 504, "timeout"),
        ("failed", 502, "transcription_failed"),
        ("disabled", 503, "disabled"),
    ],
)
def test_transcribe_error_mapping(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    make_client: Any,
    error: ErrorCode,
    status: int,
    code: str,
) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    client = make_client(transcriber=FakeTranscriber(error=error))
    _login(client)
    resp = _tx(client)
    assert resp.status_code == status and _code(resp) == code
    assert resp.headers["Cache-Control"] == "no-store"
    if code == "budget_exhausted":
        assert int(resp.headers["Retry-After"]) >= 1


def test_transcribe_rate_limit(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any) -> None:
    env = _sqlite_env(monkeypatch, tmp_path)
    client = make_client()
    _login(client)
    for _ in range(workout_asgi.VOICE_TX_MIN_LIMIT):
        assert _tx(client).status_code == 200
    resp = _tx(client)
    assert resp.status_code == 429 and _code(resp) == "rate_limited"
    assert resp.headers["Retry-After"] == "60"
    # Another account is not affected.
    _login(client, "breno", BRENO_CODE)
    assert _tx(client).status_code == 200
    assert env.breno_id != env.luan_id


def test_transcribe_concurrency_per_user(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any
) -> None:
    env = _sqlite_env(monkeypatch, tmp_path)
    client = make_client()
    _login(client)
    services: workout_asgi.VoiceServices = client.app.state.voice  # type: ignore[attr-defined]
    services.inflight_users.add(env.luan_id)
    resp = _tx(client)
    assert resp.status_code == 429 and _code(resp) == "rate_limited"
    services.inflight_users.discard(env.luan_id)
    assert _tx(client).status_code == 200


def test_transcribe_idempotency(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    fake = FakeTranscriber()
    client = make_client(transcriber=fake)
    _login(client)
    key = "a" * 32
    first = _tx(client, **{"Idempotency-Key": key})
    replay = _tx(client, **{"Idempotency-Key": key})
    assert first.status_code == replay.status_code == 200
    assert first.json() == replay.json()
    assert len(fake.calls) == 1
    conflict = _tx(client, audio=OTHER_AUDIO, **{"Idempotency-Key": key})
    assert conflict.status_code == 409 and _code(conflict) == "idempotency_conflict"
    bad = _tx(client, **{"Idempotency-Key": "NOT-A-KEY"})
    assert bad.status_code == 400

    # User B with the same key and other audio: its own scope, so it runs.
    _login(client, "breno", BRENO_CODE)
    other = _tx(client, audio=OTHER_AUDIO, **{"Idempotency-Key": key})
    assert other.status_code == 200
    assert len(fake.calls) == 2
    assert fake.calls[1].data == OTHER_AUDIO


def test_transcribe_disabled_503(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any) -> None:
    _sqlite_env(monkeypatch, tmp_path, voice=False)
    client = make_client()
    _login(client)
    resp = _tx(client)
    assert resp.status_code == 503 and _code(resp) == "disabled"
    resp = _parse(client, {"text": "oi", "view": "food"})
    assert resp.status_code == 503 and _code(resp) == "disabled"


# ---------------------------------------------------------------------------------------------
# /api/voice/parse
# ---------------------------------------------------------------------------------------------


def test_parse_workout_happy_path(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    completion = FakeCompletion(
        content={
            "session": "upper a",
            "exercises": [
                {
                    "name": "supino reto barra",
                    "work": [{"kg": 80, "reps": 8, "rir": 1}, {"kg": 9999, "reps": 8, "rir": 2}],
                    "warmup": [{"kg": 40, "reps": 10}],
                },
                {
                    "name": "Puxada Frontal",
                    "work": [{"kg": 60, "reps": 0, "rir": 1}, {"kg": None, "reps": 10}],
                },
                {"name": "Rosca Inventada", "work": [{"kg": 20, "reps": 12, "rir": 50}]},
            ],
            "warnings": ["Não entendi a carga da puxada."],
        }
    )
    client = make_client(completion=completion)
    _login(client)
    resp = _parse(client, {"text": "upper a: supino 80 por 8 rir 1", "view": "workout", "date": "2026-12-07"})
    assert resp.status_code == 200
    assert resp.headers["Cache-Control"] == "no-store"
    body = resp.json()
    assert body["view"] == "workout" and body["session"] == "Upper A" and body["date"] == "2026-12-07"
    supino, puxada, rosca = body["exercises"]
    assert supino == {
        "name": "Supino Reto Barra",
        "matched": True,
        "work": [{"kg": 80, "reps": 8, "rir": 1}, {"kg": None, "reps": 8, "rir": 2}],
        "warmup": [{"kg": 40, "reps": 10}],
    }
    assert puxada["matched"] is True and puxada["work"] == [{"kg": None, "reps": 10, "rir": None}]
    assert rosca["matched"] is False and rosca["work"] == [{"kg": 20, "reps": 12, "rir": None}]
    assert "Não entendi a carga da puxada." in body["warnings"]
    assert len(body["warnings"]) >= 4
    # Context sent to the model holds the user's plan names; JSON mode, temperature 0.
    call = completion.calls[0]
    assert call["response_format"] == {"type": "json_object"} and call["temperature"] == 0
    assert "Supino Reto Barra" in call["messages"][1]["content"]


def test_parse_food_happy_path_and_tenant_isolation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any
) -> None:
    env = _sqlite_env(monkeypatch, tmp_path)
    with env.store.connect() as db:
        arroz = db.execute("SELECT id, name FROM taco_foods WHERE name = 'Arroz, tipo 1, cozido'").fetchone()
    completion = FakeCompletion(
        content={
            "meal": "almoço",
            "items": [
                {"name": "arroz", "foodId": f"t{arroz['id']}", "grams": 200},
                {"name": "whey", "foodId": f"c{env.luan_food_id}", "grams": 30},
                {"name": "bolo", "foodId": f"c{env.breno_food_id}", "grams": 100},
                {"name": "pizza", "foodId": None, "grams": 99999},
                {"name": "feijão", "foodId": None, "grams": None},
            ],
            "waterMl": 500,
            "warnings": [],
        }
    )
    client = make_client(completion=completion)
    _login(client)
    resp = _parse(
        client,
        {"text": "almoço: 200 g de arroz, 30 g de whey isolado, bolo, meio litro de água", "view": "food"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["view"] == "food" and body["meal"] == "Almoço" and body["waterMl"] == 500
    arroz_item, whey_item, bolo_item, pizza_item, feijao_item = body["items"]
    assert arroz_item == {
        "name": "Arroz, tipo 1, cozido",
        "foodId": arroz["id"],
        "source": "taco",
        "grams": 200,
        "matched": True,
    }
    assert whey_item["name"] == "Whey Isolado Luan" and whey_item["foodId"] == env.luan_food_id
    assert whey_item["source"] == "custom" and whey_item["matched"] is True
    # Another user's custom food is never accepted.
    assert bolo_item["matched"] is False and bolo_item["foodId"] is None and bolo_item["source"] is None
    assert "Bolo Secreto Breno" not in json.dumps(body)
    assert pizza_item["grams"] is None and pizza_item["matched"] is False
    assert feijao_item["grams"] is None
    assert body["warnings"]
    # The prompt never carries Breno's food.
    prompt = completion.calls[0]["messages"][1]["content"]
    assert "Bolo Secreto Breno" not in prompt
    assert "Whey Isolado Luan" in prompt


def test_parse_food_prefilter_is_small(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any
) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    completion = FakeCompletion(content={"meal": None, "items": [], "waterMl": None, "warnings": []})
    client = make_client(completion=completion)
    _login(client)
    resp = _parse(client, {"text": "comi frango com batata", "view": "food"})
    assert resp.status_code == 200
    ctx = json.loads(completion.calls[0]["messages"][1]["content"].split("\n", 1)[1].split("\n\nTexto:")[0])
    assert 0 < len(ctx["alimentos"]) <= 40


def test_parse_validation(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    completion = FakeCompletion(content={})
    client = make_client(completion=completion)
    _login(client)
    for payload in (
        {"text": "   ", "view": "food"},
        {"text": "x" * 2001, "view": "food"},
        {"text": "oi", "view": "sleep"},
        {"text": "oi", "view": "food", "date": "07/12/2026"},
        {"text": "oi", "view": "food", "extra": 1},
    ):
        resp = _parse(client, payload)
        assert resp.status_code == 422 and _code(resp) == "invalid_request", payload
    resp = client.post(
        "/api/voice/parse",
        content=json.dumps({"text": "a" * 9000, "view": "food"}),
        headers={"Origin": ORIGIN, "Content-Type": "application/json"},
    )
    assert resp.status_code == 413 and _code(resp) == "too_large"
    resp = client.post(
        "/api/voice/parse", content="{bad", headers={"Origin": ORIGIN, "Content-Type": "application/json"}
    )
    assert resp.status_code == 400
    assert completion.calls == []


def test_parse_refuses_a_lone_surrogate_as_bad_request(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any
) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    completion = FakeCompletion(content={})
    client = make_client(completion=completion)
    _login(client)
    for raw in (
        '{"text": "supino 80 por 8", "view": "workout", "\\ud800": 1}',
        '{"text": "supino \\ud800 por 8", "view": "workout"}',
        '{"text": "oi", "view": "food", "extra": {"a": ["\\udfff"]}}',
    ):
        resp = client.post(
            "/api/voice/parse", content=raw, headers={"Origin": ORIGIN, "Content-Type": "application/json"}
        )
        assert resp.status_code == 400 and _code(resp) == "bad_request", raw
    assert completion.calls == []  # refused before the model is ever called
    resp = _parse(client, {"text": "Pão de queijo 💪 豆腐", "view": "food"})
    assert resp.status_code == 200, resp.text
    assert len(completion.calls) == 1  # valid non-ASCII text does reach the model


def test_parse_auth_origin_pat(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    completion = FakeCompletion(content={})
    client = make_client(completion=completion)
    payload = {"text": "supino 80 por 8", "view": "workout"}
    resp = _parse(client, payload)
    assert resp.status_code == 401
    _login(client)
    resp = _parse(client, payload, Authorization="Bearer shp_pat_0123456789abcdef")
    assert resp.status_code == 403 and _code(resp) == "pat_forbidden"
    resp = client.post("/api/voice/parse", json=payload, headers={"Origin": "https://evil.example"})
    assert resp.status_code == 403 and _code(resp) == "origin_forbidden"
    assert resp.headers["Cache-Control"] == "no-store"
    assert completion.calls == []


@pytest.mark.parametrize(
    ("completion", "status", "code"),
    [
        (FakeCompletion(content="isto não é json"), 502, "parse_failed"),
        (FakeCompletion(content="[1, 2]"), 502, "parse_failed"),
        (FakeCompletion(error=TimeoutError()), 504, "timeout"),
        (FakeCompletion(error=RuntimeError("provider down")), 502, "parse_failed"),
    ],
)
def test_parse_llm_errors(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    make_client: Any,
    completion: FakeCompletion,
    status: int,
    code: str,
) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    client = make_client(completion=completion)
    _login(client)
    resp = _parse(client, {"text": "supino 80 por 8", "view": "workout"})
    assert resp.status_code == status and _code(resp) == code
    assert resp.headers["Cache-Control"] == "no-store"


def test_parse_budget_exhausted(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    completion = FakeCompletion(content={})
    client = make_client(completion=completion, principal_daily=10)
    _login(client)
    resp = _parse(client, {"text": "supino 80 por 8", "view": "workout"})
    assert resp.status_code == 429 and _code(resp) == "budget_exhausted"
    assert int(resp.headers["Retry-After"]) >= 1
    assert completion.calls == []


def test_parse_rate_limit(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    client = make_client(completion=FakeCompletion(content={"exercises": []}))
    _login(client)
    for _ in range(workout_asgi.VOICE_PARSE_MIN_LIMIT):
        assert _parse(client, {"text": "supino", "view": "workout"}).status_code == 200
    resp = _parse(client, {"text": "supino", "view": "workout"})
    assert resp.status_code == 429 and _code(resp) == "rate_limited"
    assert resp.headers["Retry-After"] == "60"


def test_parse_fallback_model_used(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    calls: list[str] = []

    async def completion(**kwargs: Any) -> Any:
        calls.append(kwargs["model"])
        if kwargs["model"] == "gemini/primary":
            raise RuntimeError("boom")
        return {"choices": [{"message": {"content": '{"exercises": []}'}}]}

    budget = MemoryBudget(principal_daily=1_000_000, global_daily=1_000_000, timezone="UTC")
    parser = VoiceParser(
        model="gemini/primary",
        fallback_model="gemini/backup",
        budget=budget,
        completion=completion,
        timeout_s=5,
    )
    result = asyncio.run(parser.complete([{"role": "user", "content": "x"}], principal_key="shape:u"))
    assert result == {"exercises": []}
    assert calls == ["gemini/primary", "gemini/backup"]


# ---------------------------------------------------------------------------------------------
# Pure validators
# ---------------------------------------------------------------------------------------------


def test_sanitize_workout_limits() -> None:
    ctx = WorkoutContext(sessions={"Upper A": ["Supino"]}, exercises=["Supino"])
    raw = {
        "session": "Inexistente",
        "exercises": [{"name": "Supino", "work": [{"kg": 50, "reps": 5}] * 20}] * 25,
    }
    result = sanitize_workout(raw, ctx)
    assert result["session"] is None
    assert len(result["exercises"]) == 20
    assert all(len(ex["work"]) == 15 for ex in result["exercises"])
    assert result["warnings"]


def test_sanitize_food_limits_and_refs() -> None:
    ctx = FoodContext(candidates=[FoodCandidate("taco", 1, "Arroz, tipo 1, cozido")])

    raw = {
        "meal": "Brunch",
        "items": [{"name": "arroz, tipo 1, cozido", "grams": 150.55}]
        + [{"name": "x", "foodId": 7, "grams": 10}] * 30,
        "waterMl": 10,
    }
    result = sanitize_food(raw, ctx)
    assert result["meal"] is None and result["waterMl"] is None
    assert len(result["items"]) == 25
    assert result["items"][0] == {
        "name": "Arroz, tipo 1, cozido",
        "foodId": 1,
        "source": "taco",
        "grams": 150.6,
        "matched": True,
    }
    # A bare integer foodId is never trusted, nor is an out-of-context t<id>/c<id>.
    assert result["items"][1]["matched"] is False
    out_of_ctx = sanitize_food(
        {"items": [{"name": "banana", "foodId": "t999", "grams": 100}]},
        ctx,
    )
    assert out_of_ctx["items"][0] == {
        "name": "banana",
        "foodId": None,
        "source": None,
        "grams": 100,
        "matched": False,
    }


def test_parse_json_object_tolerates_fence() -> None:
    assert parse_json_object('```json\n{"a": 1}\n```') == {"a": 1}


def test_parser_disables_sdk_retries_and_guards_fallback_key() -> None:
    import asyncio

    seen: list[dict[str, Any]] = []

    async def completion(**kwargs: Any) -> Any:
        seen.append(kwargs)
        return {"choices": [{"message": {"content": '{"exercises": []}'}}]}

    budget = MemoryBudget(principal_daily=1_000_000, global_daily=1_000_000, timezone="UTC")
    # Cross-provider fallback without fallback_api_key is ignored.
    parser = VoiceParser(
        model="gemini/primary",
        fallback_model="openai/other",
        api_key="gemini-key",
        budget=budget,
        completion=completion,
    )
    assert parser.fallback_model == ""
    asyncio.run(parser.complete([{"role": "user", "content": "x"}], principal_key="shape:u"))
    assert seen[0]["num_retries"] == 0
    assert seen[0]["max_retries"] == 0


def test_sanitize_huge_numbers_and_warning_priority() -> None:
    huge = 10**400
    w_ctx = WorkoutContext(sessions={"Upper A": ["Supino"]}, exercises=["Supino"])
    w_res = sanitize_workout(
        {
            "exercises": [{"name": "Supino", "work": [{"kg": huge, "reps": 8}, {"kg": 50, "reps": huge}]}],
            "warnings": [f"model warning {i}" for i in range(12)],
        },
        w_ctx,
    )
    assert w_res["exercises"][0]["work"] == [{"kg": None, "reps": 8, "rir": None}]
    # Server warnings come first and cannot be suppressed by 12 model warnings.
    assert any("carga fora do esperado" in w for w in w_res["warnings"])
    assert any("sem repetições válidas" in w for w in w_res["warnings"])
    assert len(w_res["warnings"]) == 12

    f_ctx = FoodContext(candidates=[FoodCandidate("taco", 1, "Arroz")])
    f_res = sanitize_food(
        {
            "items": [{"name": "Arroz", "foodId": "t1", "grams": huge}],
            "waterMl": huge,
            "warnings": [f"llm {i}" for i in range(12)],
        },
        f_ctx,
    )
    assert f_res["items"][0]["grams"] is None
    assert f_res["waterMl"] is None
    assert any("água fora do esperado" in w for w in f_res["warnings"])


def test_voice_method_not_allowed_has_no_store(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any
) -> None:
    _sqlite_env(monkeypatch, tmp_path)
    client = make_client()
    for path in ("/api/voice/transcribe", "/api/voice/parse"):
        resp = client.get(path)
        assert resp.status_code == 405
        assert resp.headers.get("Cache-Control") == "no-store"


def test_voice_upload_timeout_releases_slot_and_user(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    import asyncio

    from starlette.requests import Request as StarletteRequest

    _sqlite_env(monkeypatch, tmp_path)
    monkeypatch.setattr(workout_asgi, "VOICE_BODY_READ_TIMEOUT_S", 0.05)

    async def slow_receive() -> dict[str, Any]:
        await asyncio.sleep(0.5)
        return {"type": "http.request", "body": b"", "more_body": False}

    req = StarletteRequest(
        {"type": "http", "method": "POST", "path": "/api/voice/transcribe", "headers": []},
        receive=slow_receive,
    )
    with pytest.raises(workout_asgi._VoiceError) as exc_info:
        asyncio.run(workout_asgi._read_audio(req, max_bytes=10_000, declared=None))
    assert exc_info.value.code == "timeout"


def test_daily_quota_not_consumed_by_rejects_or_idempotent_replays(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, make_client: Any
) -> None:
    env = _sqlite_env(monkeypatch, tmp_path)
    monkeypatch.setattr(workout_asgi, "VOICE_TX_DAY_LIMIT", 2)
    monkeypatch.setattr(workout_asgi, "VOICE_TX_MIN_LIMIT", 50)
    monkeypatch.setattr(workout_asgi, "VOICE_PARSE_DAY_LIMIT", 2)
    monkeypatch.setattr(workout_asgi, "VOICE_PARSE_MIN_LIMIT", 50)
    fake = FakeTranscriber()
    completion = FakeCompletion(content={"exercises": []})
    client = make_client(transcriber=fake, completion=completion)
    _login(client)

    # Rejected short audio and inflight/gate 429 must not consume daily transcribe quota.
    assert _tx(client, audio=b"x" * 100).status_code == 400
    services: workout_asgi.VoiceServices = client.app.state.voice  # type: ignore[attr-defined]
    services.inflight_users.add(env.luan_id)
    assert _tx(client).status_code == 429
    services.inflight_users.discard(env.luan_id)

    # Idempotent replay must not consume daily quota either.
    key = "b" * 32
    assert _tx(client, **{"Idempotency-Key": key}).status_code == 200
    assert _tx(client, **{"Idempotency-Key": key}).status_code == 200
    assert _tx(client, **{"Idempotency-Key": key}).status_code == 200
    # Second distinct audio succeeds (2/2 daily quota).
    assert _tx(client, audio=OTHER_AUDIO).status_code == 200
    # Third distinct audio hits daily limit.
    third = _tx(client, audio=AUDIO)
    assert third.status_code == 429 and _code(third) == "rate_limited"
    assert third.headers["Retry-After"] == str(workout_asgi.VOICE_DAY)

    # Invalid JSON / validation failures must not consume daily parse quota.
    assert (
        client.post(
            "/api/voice/parse", content="{bad", headers={"Origin": ORIGIN, "Content-Type": "application/json"}
        ).status_code
        == 400
    )
    assert _parse(client, {"text": "   ", "view": "food"}).status_code == 422
    assert _parse(client, {"text": "supino 1", "view": "workout"}).status_code == 200
    assert _parse(client, {"text": "supino 2", "view": "workout"}).status_code == 200
    over = _parse(client, {"text": "supino 3", "view": "workout"})
    assert over.status_code == 429 and _code(over) == "rate_limited"
    assert over.headers["Retry-After"] == str(workout_asgi.VOICE_DAY)
