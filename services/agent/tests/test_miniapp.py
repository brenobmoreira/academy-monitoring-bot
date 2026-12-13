import base64
import copy
import hashlib
import json
import runpy
import zlib
from datetime import date
from pathlib import Path
from typing import Any

import pytest

from agent import miniapp
from agent.bot import WRITE_UNCERTAIN
from agent.commands import COMMANDS, Context, Reply
from agent.handler import Handler
from agent.miniapp import (
    EXPIRED,
    NOTHING_SAVED,
    UNAVAILABLE,
    CatalogTooLarge,
    PendingStore,
    catalog_v1,
    handle,
    keyboard_markup,
    parse_payload,
    request_id,
)
from agent.poll import poll_once

from .fakes import FakeSheet
from .test_handler import FakeBot, FakeTelegram

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def no_backoff(monkeypatch):
    monkeypatch.setattr(miniapp, "RETRY_DELAYS", (0, 0))


TODAY = date(2026, 11, 9)
URL = "https://example.github.io/app/"
SID = "0123456789abcdef0123456789abcdef"  # the page's submission id (random per draft)


def markup(reply: Reply) -> dict[str, Any]:
    assert reply.reply_markup is not None
    return reply.reply_markup


WORKOUT: dict[str, Any] = {
    "v": 1,
    "t": "workout",
    "id": SID,
    "args": {
        "date": "2026-11-09",
        "session": "Push A",
        "complete": False,
        "exercises": [
            {
                "name": "Supino reto",
                "work": [{"kg": 80, "reps": 8, "rir": 1}, {"kg": 82.5, "reps": 6}],
                "warmup": {"kg": 40, "reps": 10},
                "pain": 0,
                "note": "ombro ok",
            }
        ],
    },
}
FOOD: dict[str, Any] = {
    "v": 1,
    "t": "food",
    "id": SID,
    "args": {
        "date": "2026-11-09",
        "meal": "Almoço",
        "items": [
            {"food": "Arroz branco cozido", "qty": 150, "unit": "g", "measure": "Pesada"},
            {"favorite": "Café da manhã padrão", "portions": 1},
            {"description": "pastel de feira", "qty": 1, "unit": "un"},
        ],
    },
}


def raw(payload):
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"))


def errors_of(payload, today=TODAY):
    parsed, errors = parse_payload(raw(payload) if not isinstance(payload, str) else payload, today)
    assert parsed is None
    return errors


def mutated(base, path, value):
    out = copy.deepcopy(base)
    node = out
    for key in path[:-1]:
        node = node[key]
    node[path[-1]] = value
    return out


# ---- payload validation ---------------------------------------------------------------------


def test_valid_workout_and_food_payloads_parse():
    for payload in (WORKOUT, FOOD):
        parsed, errors = parse_payload(raw(payload), TODAY)
        assert errors == []
        assert parsed is not None
        assert parsed.t == payload["t"]


def test_an_unknown_field_is_refused_with_its_path():
    errors = errors_of(mutated(WORKOUT, ["args", "exercises", 0, "extra"], 1))
    assert errors == ["args.exercises[0].extra: campo desconhecido"]
    assert errors_of({**WORKOUT, "x": 1}) == ["x: campo desconhecido"]


def test_numbers_must_be_json_numbers():
    errors = errors_of(mutated(WORKOUT, ["args", "exercises", 0, "work", 0, "kg"], "82,5"))
    assert len(errors) == 1
    assert errors[0].startswith("args.exercises[0].work[0].kg: esperado número")
    assert errors_of(mutated(WORKOUT, ["args", "exercises", 0, "work", 0, "reps"], True))
    assert errors_of(mutated(FOOD, ["args", "items", 0, "qty"], "150"))


def test_integers_must_be_whole_numbers_but_rir_may_be_fractional():
    assert errors_of(mutated(WORKOUT, ["args", "exercises", 0, "work", 0, "reps"], 8.5))
    assert errors_of(mutated(WORKOUT, ["args", "exercises", 0, "pain"], 2.5))
    ok = mutated(WORKOUT, ["args", "exercises", 0, "work", 0, "rir"], 1.5)  # the validator: number
    assert parse_payload(raw(ok), TODAY)[1] == []
    whole_float = (
        '{"v":1,"t":"workout","id":"' + SID + '","args":{"date":"2026-11-09","session":"A",'
        '"exercises":[{"name":"X","work":[{"kg":80,"reps":8.0}]}]}}'
    )
    assert parse_payload(whole_float, TODAY)[1] == []  # JSON has one number type (Number.isInteger)


def test_sheet_rejects_standalone_techniques():
    assert errors_of(
        mutated(
            WORKOUT, ["args", "exercises", 0, "work"], [{"kg": 60, "reps": 8, "type": "failure", "rir": 0}]
        )
    )
    assert errors_of(
        mutated(
            WORKOUT,
            ["args", "exercises"],
            [
                {"name": "A", "supersetWith": "B", "work": [{"kg": 10, "reps": 10}]},
                {"name": "B", "supersetWith": "A", "work": [{"kg": 10, "reps": 10}]},
            ],
        )
    )


def test_a_third_work_set_is_refused():
    sets = [{"kg": 80, "reps": 8}] * 3
    errors = errors_of(mutated(WORKOUT, ["args", "exercises", 0, "work"], sets))
    assert errors[0].startswith("args.exercises[0].work: quantidade de itens")


def test_ranges_and_exercise_count():
    assert errors_of(mutated(WORKOUT, ["args", "exercises", 0, "work", 0, "kg"], 1001))
    assert errors_of(mutated(WORKOUT, ["args", "exercises", 0, "pain"], 11))
    assert errors_of(mutated(WORKOUT, ["args", "exercises"], []))  # none unless complete
    done = mutated(mutated(WORKOUT, ["args", "exercises"], []), ["args", "complete"], True)
    assert parse_payload(raw(done), TODAY)[1] == []
    many = [{"name": f"Ex {i}", "work": [{"kg": 1, "reps": 1}]} for i in range(16)]
    assert errors_of(mutated(WORKOUT, ["args", "exercises"], many))


def test_a_repeated_exercise_is_refused_ignoring_case_and_accents():
    twin = copy.deepcopy(WORKOUT["args"]["exercises"][0])
    twin["name"] = "SUPINO  Reto"
    errors = errors_of(mutated(WORKOUT, ["args", "exercises"], [WORKOUT["args"]["exercises"][0], twin]))
    assert "repetido" in errors[0]


def test_future_and_malformed_dates_are_refused():
    assert "depois de hoje" in errors_of(mutated(WORKOUT, ["args", "date"], "2026-11-10"))[0]
    assert errors_of(mutated(WORKOUT, ["args", "date"], "2026-02-30"))
    assert errors_of(mutated(WORKOUT, ["args", "date"], "09/11/2026"))
    assert errors_of(mutated(WORKOUT, ["args", "date"], "1999-12-31"))
    assert parse_payload(raw(mutated(WORKOUT, ["args", "date"], "2026-11-09")), TODAY)[1] == []


def test_a_food_item_has_exactly_one_of_food_favorite_description():
    both = {"food": "Arroz", "qty": 1, "description": "x"}
    errors = errors_of(mutated(FOOD, ["args", "items"], [both]))
    assert errors == ["args.items[0]: cada item tem exatamente um de: food (+ qty), favorite ou description"]
    assert errors_of(mutated(FOOD, ["args", "items"], [{"qty": 1}]))
    assert errors_of(mutated(FOOD, ["args", "items"], [{"food": "Arroz"}])) == [
        "args.items[0].qty: campo obrigatório"
    ]
    assert errors_of(mutated(FOOD, ["args", "items"], [{"favorite": "F", "qty": 1}])) == [
        "args.items[0].qty: campo desconhecido"
    ]


def test_food_limits():
    assert errors_of(mutated(FOOD, ["args", "meal"], "x" * 61))
    assert errors_of(mutated(FOOD, ["args", "meal"], "  "))
    assert errors_of(mutated(FOOD, ["args", "items"], []))
    assert errors_of(mutated(FOOD, ["args", "items", 0, "measure"], "Chute"))
    assert errors_of(mutated(FOOD, ["args", "items", 1, "portions"], 51))
    assert errors_of(mutated(FOOD, ["args", "items", 0, "qty"], 0))
    too_many = [{"description": f"d{i}"} for i in range(21)]
    assert errors_of(mutated(FOOD, ["args", "items"], too_many))


def test_version_and_type_are_checked():
    assert errors_of({**WORKOUT, "v": 2})
    assert errors_of({**WORKOUT, "v": True})
    assert errors_of({**WORKOUT, "t": "diary"})
    assert errors_of("não é json")
    assert errors_of("[1]")


def test_oversize_payload_is_refused_before_parsing():
    big = raw(mutated(WORKOUT, ["args", "exercises", 0, "note"], "é" * 2100))
    assert len(big.encode()) > 4096
    assert errors_of(big) == ["dados passam de 4096 bytes"]


def test_request_id_depends_on_chat_draft_and_op_and_not_on_the_args():
    a = request_id(7, SID, "food.add")
    assert a == f"tg:7:miniapp:food.add:{SID}"
    assert a != request_id(8, SID, "food.add")
    assert a != request_id(7, "f" * 32, "food.add")
    assert a != request_id(7, SID, "workout.upsert")
    long = request_id(-1001234567890, SID, "workout.upsert")
    assert long is not None and len(long) <= 120  # the sheet's MAX_REQUEST_ID
    assert request_id(None, SID, "food.add") is None


async def test_an_edited_resend_of_a_saved_draft_keeps_the_request_id_and_the_conflict_is_explained():
    """Restore, change a quantity, resend: the same request id reaches the sheet, which refuses
    it as a conflict; the reply says so instead of a second row going in."""
    conflict = {"ok": False, "errors": [{"path": "requestId", "code": "conflict", "message": "já utilizado"}]}
    sheet = FakeSheet(food_add=[FOOD_OK, conflict])
    tg = FakeTelegram()
    handler = Handler({42}, FakeBot(), tg, sheet=sheet, clock=clock())
    await handler.handle_update(web_app_update(FOOD, update_id=50))
    edited = mutated(FOOD, ["args", "items", 0, "qty"], 999)
    await handler.handle_update(web_app_update(edited, update_id=51))
    assert len(sheet.request_ids) == 2 and len(set(sheet.request_ids)) == 1
    assert tg.sent[-1][1] == miniapp.ALREADY_SAVED


@pytest.mark.parametrize(
    "bad",
    [None, 7, "", "0123456789ABCDEF0123456789ABCDEF", SID[:-1], SID + "0", SID[:-1] + "g", " " + SID[1:]],
)
def test_the_submission_id_is_required_and_strict(bad):
    payload = {k: v for k, v in FOOD.items() if k != "id"}
    assert errors_of(payload) == ["id: campo obrigatório"]
    assert errors_of({**FOOD, "id": bad})


async def test_a_resend_after_a_restart_reuses_the_request_id_so_the_sheet_cannot_write_twice():
    """The page restores the last send with its id; a new update (new update_id, no pending
    retry in memory) still reaches the sheet with the request id of the first attempt."""
    sheet = FakeSheet(food_add=[DOWN, DOWN, DOWN, FOOD_OK])
    tg = FakeTelegram()
    first = Handler({42}, FakeBot(), tg, sheet=sheet, clock=clock())
    await first.handle_update(web_app_update(FOOD, update_id=50))
    restarted = Handler({42}, FakeBot(), tg, sheet=sheet, clock=clock())  # the pending store is gone
    await restarted.handle_update(web_app_update(FOOD, update_id=93))
    assert len(sheet.calls) == 4 and len(set(sheet.request_ids)) == 1
    other_draft = {**FOOD, "id": "f" * 32}  # the same meal on purpose, from a fresh draft
    await restarted.handle_update(web_app_update(other_draft, update_id=94))
    assert sheet.request_ids[-1] != sheet.request_ids[0]


def test_the_expired_retry_message_points_to_a_safe_resend():
    assert "Restaurar último envio" in EXPIRED and "não grava duas vezes" in EXPIRED


# ---- handle ---------------------------------------------------------------------------------


WORKOUT_OK: dict[str, Any] = {
    "ok": True,
    "result": {
        "writeId": "w1",
        "date": "2026-11-09",
        "session": "Push A",
        "exercises": [{"name": "Supino reto", "work": [{"kg": 80, "reps": 8, "rir": 1}]}],
    },
}


async def test_handle_writes_a_workout_with_a_request_id_and_confirms_from_the_response():
    sheet = FakeSheet(workout_upsert=[WORKOUT_OK])
    reply = await handle(sheet, raw(WORKOUT), 5, TODAY)
    [(op, args)] = sheet.calls
    assert op == "workout.upsert"
    assert args["exercises"] == WORKOUT["args"]["exercises"] and args["complete"] is False
    assert sheet.request_ids[0] == request_id(5, SID, "workout.upsert")
    assert reply.html and not reply.transient and not reply.failed
    assert "Push A" in reply.text and "80×8" in reply.text and "82,5" not in reply.text  # sheet's data only
    assert [b["callback_data"] for b in markup(reply)["inline_keyboard"][0]] == ["ok", "undo:w1", "fix"]


async def test_handle_writes_food():
    ok = {
        "ok": True,
        "result": {"writeId": "w2", "date": "2026-11-09", "meal": "Almoço", "items": []},
    }
    sheet = FakeSheet(food_add=[ok])
    reply = await handle(sheet, raw(FOOD), 6, TODAY)
    assert sheet.calls[0][0] == "food.add" and sheet.calls[0][1]["items"] == FOOD["args"]["items"]
    assert markup(reply)["inline_keyboard"][0][1]["callback_data"] == "undo:w2"


async def test_a_confirmation_without_write_id_has_no_buttons():
    ok = {"ok": True, "result": {**WORKOUT_OK["result"], "writeId": None}}
    reply = await handle(FakeSheet(workout_upsert=[ok]), raw(WORKOUT), 5, TODAY)
    assert reply.reply_markup is None


async def test_an_invalid_payload_never_reaches_the_sheet():
    sheet = FakeSheet()
    reply = await handle(sheet, raw(mutated(WORKOUT, ["args", "date"], "2026-12-01")), 5, TODAY)
    assert sheet.calls == []
    assert reply.text.startswith(NOTHING_SAVED) and "depois de hoje" in reply.text
    assert not reply.transient and not reply.html


async def test_sheet_refusal_lists_errors_and_suggestions():
    refusal = {
        "ok": False,
        "errors": [
            {
                "path": "args.exercises[0].name",
                "code": "not_in_catalog",
                "message": '"Supino" não existe',
                "suggestions": ["Supino reto", "Supino inclinado"],
            }
        ],
    }
    reply = await handle(FakeSheet(workout_upsert=[refusal]), raw(WORKOUT), 5, TODAY)
    assert reply.text.startswith(NOTHING_SAVED)
    assert "args.exercises[0].name" in reply.text
    assert "Você quis dizer: Supino reto, Supino inclinado" in reply.text
    assert not reply.transient and reply.reply_markup is None


async def test_a_sheet_proven_down_is_transient():
    down = {"ok": False, "errors": [{"path": "", "code": "unavailable", "message": "x"}]}
    sheet = FakeSheet(food_add=[down] * 3)
    reply = await handle(sheet, raw(FOOD), 5, TODAY)
    assert reply.text == UNAVAILABLE and reply.transient and reply.reply_markup is None
    assert reply.write_outcome == "not_committed" and len(sheet.calls) == 3


async def test_an_internal_error_on_a_write_is_uncertain_and_not_tried_again():
    # `internal` can follow a write (a listener that throws after the commit): never retried.
    boom = {"ok": False, "errors": [{"path": "", "code": "internal", "message": "x"}]}
    sheet, store = FakeSheet(food_add=[boom, FOOD_OK]), PendingStore()
    reply = await handle(sheet, raw(FOOD), 5, TODAY, store)
    assert reply.text == WRITE_UNCERTAIN and reply.write_outcome == "uncertain"
    assert not reply.transient and reply.reply_markup is None
    assert len(sheet.calls) == 1 and len(store) == 0


async def test_replies_carry_the_outcome_of_the_form_write():
    assert (await handle(FakeSheet(food_add=[FOOD_OK]), raw(FOOD), 5, TODAY)).write_outcome == "committed"
    refusal = {"ok": False, "errors": [{"path": "args.meal", "code": "too_long", "message": "m"}]}
    refused = await handle(FakeSheet(food_add=[refusal]), raw(FOOD), 5, TODAY)
    assert refused.write_outcome == "not_committed" and not refused.transient
    assert (await handle(FakeSheet(), "{not json", 5, TODAY)).write_outcome is None


# ---- handler --------------------------------------------------------------------------------


def web_app_update(payload, chat_id=42, update_id=11):
    data = payload if isinstance(payload, str) else raw(payload)
    message = {"chat": {"id": chat_id}, "web_app_data": {"data": data, "button_text": "🏋️ Treino"}}
    return {"update_id": update_id, "message": message}


def clock():
    from datetime import datetime

    return lambda: datetime(2026, 11, 9, 12, 0)


async def test_web_app_data_is_handled_without_the_model_or_typing():
    bot, tg, sheet = FakeBot(), FakeTelegram(), FakeSheet(workout_upsert=[WORKOUT_OK])
    await Handler({42}, bot, tg, sheet=sheet, clock=clock()).handle_update(web_app_update(WORKOUT))
    assert bot.texts == [] and tg.actions == [] and tg.fetched == []
    assert sheet.request_ids == [request_id(42, SID, "workout.upsert")]
    [(chat, text)] = tg.sent
    assert chat == 42 and "Push A" in text
    assert tg.options[0]["html"] and tg.options[0]["reply_markup"]["inline_keyboard"]


async def test_web_app_data_from_a_disallowed_chat_is_ignored():
    bot, tg, sheet = FakeBot(), FakeTelegram(), FakeSheet()
    await Handler({42}, bot, tg, sheet=sheet, clock=clock()).handle_update(web_app_update(WORKOUT, chat_id=7))
    assert sheet.calls == [] and tg.sent == [] and bot.texts == []


async def test_web_app_data_validation_errors_are_replied():
    bot, tg, sheet = FakeBot(), FakeTelegram(), FakeSheet()
    await Handler({42}, bot, tg, sheet=sheet, clock=clock()).handle_update(web_app_update("{}"))
    assert sheet.calls == []
    assert tg.sent[0][1].startswith(NOTHING_SAVED)


async def test_a_handler_without_sheet_answers_the_failure():
    tg = FakeTelegram()
    await Handler({42}, FakeBot(), tg, clock=clock()).handle_update(web_app_update(WORKOUT))
    assert "Não consegui processar" in tg.sent[0][1]


# ---- catalog -> keyboard --------------------------------------------------------------------

CATALOG = {
    "today": "2026-11-09",
    "timezone": "America/Sao_Paulo",
    "client": {"name": "Luan"},
    "nextSession": "Push A",
    "sessions": ["Push A", "Pull A"],
    "exercises": [{"name": "Supino reto", "group": "Peito"}, {"name": "Remada", "group": None}],
    "recentGroups": [
        {"group": "Peito", "sets": 6},
        {"group": "Costas", "sets": 0},
        {"group": "", "sets": 2},
        {"group": "Ombros", "sets": True},
        {"group": "Tríceps", "sets": "3"},
        "junk",
        {"group": "Bíceps", "sets": 2},
    ],
    "plan": [
        {
            "session": "Push A",
            "exercise": "Supino reto",
            "group": "Peito",
            "prescription": "2×6–8 · RIR 0–1",
            "lastWork": {"date": "2026-11-02", "text": "80×8, 80×7", "work": []},
        },
        {"session": "Pull A", "exercise": "Remada", "group": "", "prescription": "", "lastWork": None},
    ],
    "foods": ["Arroz branco cozido", "Frango grelhado"],
    "favorites": [],
    "meals": ["Café da manhã", "Almoço"],
    "units": ["g", "ml", "un"],
}


def decode(url):
    blob = url.split("&c=", 1)[1]
    packed = base64.urlsafe_b64decode(blob + "=" * (-len(blob) % 4))
    return json.loads(zlib.decompress(packed, -15).decode("utf-8"))


def test_catalog_v1_uses_short_keys_and_omits_empty_fields():
    assert catalog_v1(CATALOG) == {
        "v": 1,
        "today": "2026-11-09",
        "tz": "America/Sao_Paulo",
        "client": "Luan",
        "next": "Push A",
        "sessions": ["Push A", "Pull A"],
        "plan": [
            {"s": "Push A", "e": "Supino reto", "g": "Peito", "p": "2×6–8 · RIR 0–1", "l": "80×8, 80×7"},
            {"s": "Pull A", "e": "Remada"},
        ],
        "ex": [["Supino reto", "Peito"], ["Remada", ""]],
        "wk": [["Peito", 6], ["Bíceps", 2]],  # only well-formed rows with sets > 0
        "foods": ["Arroz branco cozido", "Frango grelhado"],
        "meals": ["Café da manhã", "Almoço"],
        "units": ["g", "ml", "un"],
    }


def test_keyboard_markup_round_trips_the_catalog():
    markup, dropped = keyboard_markup(URL, CATALOG)
    assert dropped == []
    assert markup["is_persistent"] is True and markup["resize_keyboard"] is True
    [row] = markup["keyboard"]
    assert [b["text"] for b in row] == ["🏋️ Treino", "🍽️ Refeição"]
    workout, food = (b["web_app"]["url"] for b in row)
    assert workout.startswith(URL + "#v=workout&c=") and food.startswith(URL + "#v=food&c=")
    assert "=" not in workout.split("&c=", 1)[1]  # base64url without padding
    w, f = decode(workout), decode(food)
    assert w["view"] == "workout" and f["view"] == "food"
    assert "foods" not in w and "plan" not in f
    for key in ("v", "today", "tz", "client"):
        assert w[key] == f[key] == catalog_v1(CATALOG)[key]
    assert w["plan"] == catalog_v1(CATALOG)["plan"]
    assert f["foods"] == CATALOG["foods"]


def big_catalog():
    cat = copy.deepcopy(CATALOG)
    del cat["recentGroups"]
    cat["foods"] = [f"Alimento número {i} com nome longo {i * 7919}" for i in range(400)]
    cat["plan"] = [
        {
            "session": "S",
            "exercise": f"Exercício {i}-{i * 104729}",
            "group": "G",
            "prescription": f"{i}×{i * 31 % 97} RIR {i * 17 % 5}",
            "lastWork": {"text": f"{i * 13 % 120}×{i * 7 % 30}, {i * 11 % 120}×{i * 3 % 30}"},
        }
        for i in range(60)
    ]
    return cat


def url_len(cat, **kw):
    markup, dropped = keyboard_markup(URL, cat, **kw)
    return max(len(b["web_app"]["url"]) for b in markup["keyboard"][0]), dropped, markup


@pytest.mark.parametrize(
    "weekly",
    [
        None,
        "1234",
        (1, 2, 3, 4),
        [1, 2, 3],
        [1, 2, 3, 4, 5],
        [1, 2, 3, True],
        [1, 2, 3, -1],
        [1, 2, 3, 4.0],
        [1, 2, 3, 2**53],
    ],
)
def test_keyboard_ignores_invalid_weekly_sessions(weekly):
    assert keyboard_markup(URL, {**CATALOG, "weeklySessions": weekly}) == keyboard_markup(URL, CATALOG)


def test_workout_drops_weekly_sessions_before_existing_fields_at_the_url_limit():
    catalog = {**CATALOG, "weeklySessions": [0, 2, 4, 2**53 - 1]}
    legacy_len, _, legacy_markup = url_len(CATALOG)
    full_len, _, full_markup = url_len(catalog)
    assert full_len > legacy_len
    assert decode(full_markup["keyboard"][0][0]["web_app"]["url"])["ws"] == catalog["weeklySessions"]
    assert url_len(catalog, max_len=full_len) == (full_len, [], full_markup)
    assert url_len(catalog, max_len=full_len - 1) == (legacy_len, [], legacy_markup)
    assert url_len(catalog, max_len=legacy_len) == (legacy_len, [], legacy_markup)


def test_workout_preserves_weekly_sessions_when_legacy_trimming_leaves_room():
    legacy = {**big_catalog(), "foods": CATALOG["foods"]}
    weekly = [1, 2, 0, 4]
    budget = url_len(legacy, max_len=10**6)[0] - 1
    _, legacy_dropped, baseline = url_len(legacy, max_len=budget)
    _, dropped, markup = url_len({**legacy, "weeklySessions": weekly}, max_len=budget)
    assert dropped == legacy_dropped == ["l"]
    workout, food = (b["web_app"]["url"] for b in markup["keyboard"][0])
    baseline_workout, baseline_food = (b["web_app"]["url"] for b in baseline["keyboard"][0])
    assert decode(workout) == {**decode(baseline_workout), "ws": weekly}
    assert food == baseline_food


def test_trimming_drops_last_work_first_then_prescriptions_then_foods():
    cat = big_catalog()
    cat["foods"] = CATALOG["foods"]  # workout budget is now independent from meal names
    full, dropped, _ = url_len(cat, max_len=10**6)
    assert dropped == []
    without_l = url_len(
        {**cat, "plan": [{k: v for k, v in r.items() if k != "lastWork"} for r in cat["plan"]]}
    )[0]
    assert without_l < full

    size, dropped, markup = url_len(cat, max_len=full - 1)
    assert dropped == ["l"] and size <= full - 1
    assert "l" not in decode(markup["keyboard"][0][0]["web_app"]["url"])["plan"][0]

    size_l, _, _ = url_len(cat, max_len=full - 1)
    size, dropped, markup = url_len(cat, max_len=size_l - 1)
    assert dropped == ["l", "p"]
    page = decode(markup["keyboard"][0][0]["web_app"]["url"])
    assert "p" not in page["plan"][0]
    assert "foods" in decode(markup["keyboard"][0][1]["web_app"]["url"])

    cat = big_catalog()
    cat["plan"] = CATALOG["plan"]
    bare = {**cat, "foods": []}
    floor = url_len(bare, max_len=10**6)[0]
    size, dropped, markup = url_len(cat, max_len=floor)
    assert dropped == ["foods"]
    assert "foods" not in decode(markup["keyboard"][0][1]["web_app"]["url"])


def test_the_weeks_map_is_dropped_before_anything_the_form_needs():
    cat = big_catalog()
    cat["foods"] = CATALOG["foods"]
    cat["recentGroups"] = [{"group": f"Grupo muscular {i}", "sets": i + 1} for i in range(14)]
    full, dropped, markup = url_len(cat, max_len=10**6)
    assert dropped == [] and len(decode(markup["keyboard"][0][0]["web_app"]["url"])["wk"]) == 14

    size, dropped, markup = url_len(cat, max_len=full - 1)
    page = decode(markup["keyboard"][0][0]["web_app"]["url"])
    assert dropped == ["wk"] and size <= full - 1
    assert "wk" not in page and "l" in page["plan"][0]
    assert "foods" in decode(markup["keyboard"][0][1]["web_app"]["url"])


def realistic_catalog(shared=True):
    module = runpy.run_path(str(Path(__file__).resolve().parents[3] / "tools/taco/catalog_fixture.py"))
    return module["catalog_fixture"](shared)


def test_shared_table_activation_uses_sheet_normalization_and_requires_every_name():
    cat = realistic_catalog()
    compact = catalog_v1(cat)
    assert compact["ft"] == "taco4" and len(compact["fh"]) == 64
    # the digest the page computes from its own file: names bound to values, in file order
    path = Path(__file__).resolve().parents[3] / "apps/miniapp/data/foods.taco.json"
    rows = [
        [miniapp._food_key(r[0]), "g", 100, *(int(v) if v == int(v) else v for v in r[1:5]), None, None]
        for r in json.loads(path.read_text("utf-8"))["foods"]
    ]
    canonical = json.dumps(rows, ensure_ascii=False, separators=(",", ":"))
    assert compact["fh"] == hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    assert len(miniapp.TACO_NAMES) == 575
    assert len(compact["foods"]) == 110
    assert all(len(row) == 9 for row in compact["fv"])
    assert len(compact["fu"]) == len(set(compact["fu"]))
    assert all(type(row[1]) is int and type(row[7]) in (int, type(None)) for row in compact["fv"])
    cat["foods"] = ["  " + n.upper().replace(" ", "  ") + "  " for n in cat["foods"]]
    assert catalog_v1(cat)["ft"] == "taco4"
    cat["foods"].pop()
    assert "ft" not in catalog_v1(cat)
    cat = realistic_catalog()
    accented = next(n for n in miniapp.TACO_NAMES if miniapp._normalize(n) != miniapp._food_key(n))
    cat["foods"][cat["foods"].index(accented)] = miniapp._normalize(accented)
    assert "ft" not in catalog_v1(cat), "accents are significant to Foods.key_"


def test_realistic_110_own_food_values_fit_and_are_trimmed_before_names():
    cat = realistic_catalog()
    markup, dropped = keyboard_markup(URL, cat)
    assert dropped == []
    assert all(len(b["web_app"]["url"]) <= 4096 for b in markup["keyboard"][0])
    meal = decode(markup["keyboard"][0][1]["web_app"]["url"])
    assert len(meal["foods"]) == len(meal["fv"]) == 110
    full = len(markup["keyboard"][0][1]["web_app"]["url"])
    markup, dropped = keyboard_markup(URL, cat, full - 1)
    trimmed = decode(markup["keyboard"][0][1]["web_app"]["url"])
    assert dropped == ["fv"]
    assert "fv" not in trimmed and "fu" not in trimmed and trimmed["foods"] == meal["foods"]
    assert trimmed["ft"] == "taco4" and trimmed["fh"] == meal["fh"]


def test_food_values_without_taco_and_invalid_or_ambiguous_rows_degrade_safely():
    cat = realistic_catalog(False)
    assert "ft" not in catalog_v1(cat)
    assert len(catalog_v1(cat)["fv"]) == 110
    cat["foodTable"][0][3] = float("nan")
    cat["foods"].append(cat["foods"][1])
    values = catalog_v1(cat)["fv"]
    assert 0 not in [r[0] for r in values] and 1 not in [r[0] for r in values]


def test_a_url_that_still_does_not_fit_after_all_trims_raises():
    cat = big_catalog()
    with pytest.raises(CatalogTooLarge) as err:
        keyboard_markup(URL, cat, max_len=200)
    assert err.value.max_len == 200 and err.value.length > 200


async def test_app_explains_a_catalog_that_cannot_fit():
    sheet = FakeSheet(catalog=[{"ok": True, "result": big_catalog()}])
    ctx = Context(sheet=sheet, today=TODAY, miniapp_url="https://example.com/" + "x" * 4090)
    reply = await COMMANDS["app"].run(ctx, "")
    assert reply.reply_markup is None and "grande demais" in reply.text and "caracteres" in reply.text


# ---- /app -----------------------------------------------------------------------------------


async def test_app_without_miniapp_url_says_it_is_not_configured():
    sheet = FakeSheet()
    reply = await COMMANDS["app"].run(Context(sheet=sheet, today=TODAY), "")
    assert "não está configurado" in reply.text
    assert reply.reply_markup is None and sheet.calls == []


@pytest.mark.parametrize("weekly", [[0, 0, 0, 0], [1, 3, 0, 2]])
async def test_app_sends_the_reply_keyboard(weekly):
    sheet = FakeSheet(catalog=[{"ok": True, "result": {**CATALOG, "weeklySessions": weekly}}])
    reply = await COMMANDS["app"].run(Context(sheet=sheet, today=TODAY, miniapp_url=URL), "")
    assert markup(reply)["is_persistent"] is True
    workout, food = (decode(b["web_app"]["url"]) for b in markup(reply)["keyboard"][0])
    assert workout["ws"] == weekly
    assert "ws" not in food
    assert "deixei de fora" not in reply.text


@pytest.mark.parametrize("extra", [0, 1])
async def test_app_weekly_sessions_at_telegram_url_limit(extra):
    weekly = [3, 0, 5, 1]
    catalog = {**CATALOG, "weeklySessions": weekly}
    full_len, _, _ = url_len(catalog)
    app_url = URL + "x" * (miniapp.MINIAPP_URL_MAX - full_len + extra)
    sheet = FakeSheet(catalog=[{"ok": True, "result": catalog}])
    reply = await COMMANDS["app"].run(Context(sheet=sheet, today=TODAY, miniapp_url=app_url), "")
    legacy_markup, _ = keyboard_markup(app_url, CATALOG)
    if extra:
        assert markup(reply) == legacy_markup
    else:
        workout = markup(reply)["keyboard"][0][0]["web_app"]["url"]
        assert len(workout) == miniapp.MINIAPP_URL_MAX
        assert decode(workout) == {**decode(legacy_markup["keyboard"][0][0]["web_app"]["url"]), "ws": weekly}
    assert "deixei de fora" not in reply.text


async def test_app_says_what_was_dropped():
    sheet = FakeSheet(catalog=[{"ok": True, "result": big_catalog()}])
    ctx = Context(sheet=sheet, today=TODAY, miniapp_url="https://example.github.io/" + "x" * 3000)
    reply = await COMMANDS["app"].run(ctx, "")
    assert "deixei de fora: últimas cargas" in reply.text


async def test_app_reports_a_sheet_outage():
    down = {"ok": False, "errors": [{"path": "", "code": "unavailable", "message": "x"}]}
    reply = await COMMANDS["app"].run(
        Context(sheet=FakeSheet(catalog=[down]), today=TODAY, miniapp_url=URL), ""
    )
    assert reply.transient


# ---- formula injection ----------------------------------------------------------------------

FREE_TEXT = [
    (["args", "exercises", 0, "note"], "=HYPERLINK(1)"),
    (["args", "exercises", 0, "equipment"], "+1"),
    (["args", "items", 2, "description"], "@SUM(A1)"),
    (["args", "items", 2, "note"], "-2+3"),
    (["args", "items", 2, "unit"], "  =x"),
    (["args", "meal"], "=1"),
]


@pytest.mark.parametrize(("path", "text"), FREE_TEXT)
def test_free_text_cannot_start_with_a_formula_character(path, text):
    base = FOOD if path[1] in ("items", "meal") else WORKOUT
    errors = errors_of(mutated(base, path, text))
    assert len(errors) == 1 and "texto não pode começar com =, +, - ou @" in errors[0]


@pytest.mark.parametrize("lead", ["=", "+", "@", "\t="])
def test_names_cannot_start_with_a_formula_character_either(lead):
    for base, path in (
        (WORKOUT, ["args", "session"]),
        (WORKOUT, ["args", "exercises", 0, "name"]),
        (FOOD, ["args", "items", 0, "food"]),
        (FOOD, ["args", "items", 1, "favorite"]),
    ):
        errors = errors_of(mutated(base, path, lead + "Supino"))
        assert "texto não pode começar com =, + ou @" in errors[0]


def test_a_dash_inside_text_and_a_leading_dash_in_a_name_are_left_to_the_sheet():
    ok = mutated(FOOD, ["args", "items", 2, "description"], "pastel - feira")
    assert parse_payload(raw(ok), TODAY)[1] == []
    ok = mutated(WORKOUT, ["args", "session"], "-Push")
    assert parse_payload(raw(ok), TODAY)[1] == []


# ---- null policy (api_validator.js: absent is not null; only work[].rir may be null) --------

NULLABLE_FOOD = [["args", "items", 0, k] for k in ("unit", "measure", "note")] + [
    ["args", "items", 1, "portions"],
    ["args", "items", 2, "qty"],
    ["args", "items", 2, "unit"],
    ["args", "items", 2, "note"],
]
NULLABLE_WORKOUT = [
    ["args", "complete"],
    ["args", "exercises", 0, "warmup"],
    ["args", "exercises", 0, "feeder"],
    ["args", "exercises", 0, "pain"],
    ["args", "exercises", 0, "note"],
    ["args", "exercises", 0, "equipment"],
    ["args", "exercises", 0, "work", 0, "kg"],
    ["args", "exercises", 0, "work", 0, "reps"],
    ["args", "exercises", 0, "warmup", "kg"],
]


@pytest.mark.parametrize("path", NULLABLE_WORKOUT)
def test_explicit_null_is_refused_in_workouts(path):
    assert errors_of(mutated(WORKOUT, path, None))


@pytest.mark.parametrize("path", NULLABLE_FOOD)
def test_explicit_null_is_refused_in_food(path):
    assert errors_of(mutated(FOOD, path, None))


def test_rir_may_be_null_exactly_as_in_the_validator():
    ok = mutated(WORKOUT, ["args", "exercises", 0, "work", 0, "rir"], None)
    assert parse_payload(raw(ok), TODAY)[1] == []


def test_null_required_fields_are_refused():
    for path in (["args", "date"], ["args", "session"], ["args", "exercises"], ["v"], ["args"]):
        assert errors_of(mutated(WORKOUT, path, None))
    assert errors_of(mutated(FOOD, ["args", "meal"], None))


# ---- retry of a sheet outage ----------------------------------------------------------------

DOWN = {"ok": False, "errors": [{"path": "", "code": "unavailable", "message": "x"}]}
FOOD_OK = {"ok": True, "result": {"writeId": "w9", "date": "2026-11-09", "meal": "Almoço", "items": []}}


async def test_handle_retries_up_to_three_times_with_the_same_request_id():
    sheet = FakeSheet(food_add=[DOWN, DOWN, FOOD_OK])
    reply = await handle(sheet, raw(FOOD), 5, TODAY, PendingStore())
    assert len(sheet.calls) == 3 and len(set(sheet.request_ids)) == 1
    assert sheet.request_ids[0] == request_id(5, SID, "food.add")
    assert markup(reply)["inline_keyboard"][0][1]["callback_data"] == "undo:w9"


async def test_a_validation_refusal_is_not_retried():
    refusal = {"ok": False, "errors": [{"path": "args.meal", "code": "too_long", "message": "m"}]}
    sheet = FakeSheet(food_add=[refusal])
    await handle(sheet, raw(FOOD), 5, TODAY, PendingStore())
    assert len(sheet.calls) == 1


async def test_a_persistent_outage_keeps_the_write_and_offers_the_retry_button():
    store, sheet = PendingStore(), FakeSheet(food_add=[DOWN, DOWN, DOWN])
    reply = await handle(sheet, raw(FOOD), 5, TODAY, store)
    assert len(sheet.calls) == 3 and reply.transient
    assert reply.text.startswith("⚠ Planilha indisponível, nada confirmado")
    [[button]] = markup(reply)["inline_keyboard"]
    assert button["text"] == "🔁 Tentar de novo"
    assert button["callback_data"].startswith("retry:") and len(button["callback_data"].encode()) <= 64


class OnePoll:
    """A Telegram that hands the poller each batch of updates once."""

    def __init__(self, *batches):
        self.batches = list(batches)

    async def get_updates(self, offset=None, wait=50):
        return self.batches.pop(0) if self.batches else []


def tap_retry(data, chat_id=42, update_id=21):
    message = {"message_id": 9, "chat": {"id": chat_id}, "text": UNAVAILABLE}
    return {"update_id": update_id, "callback_query": {"id": "cb", "data": data, "message": message}}


async def test_the_retry_button_replays_the_write_with_the_original_request_id_through_the_poller():
    sheet = FakeSheet(food_add=[DOWN, DOWN, DOWN, FOOD_OK])
    tg = FakeTelegram()
    handler = Handler({42}, FakeBot(), tg, sheet=sheet, clock=clock())
    offset = await poll_once(OnePoll([web_app_update(FOOD, update_id=20)]), handler, None)
    assert offset == 21 and len(sheet.calls) == 3
    data = tg.options[0]["reply_markup"]["inline_keyboard"][0][0]["callback_data"]

    await poll_once(OnePoll([tap_retry(data)]), handler, offset)
    assert len(sheet.calls) == 4
    assert len(set(sheet.request_ids)) == 1  # replay = same key, so the sheet cannot write it twice
    assert "Almoço" in tg.sent[-1][1] and tg.edited  # confirmation sent, retry button removed
    assert tg.answered == [("cb", None)]

    await handler.handle_update(tap_retry(data, update_id=22))  # a second tap
    assert len(sheet.calls) == 4 and tg.sent[-1][1] == EXPIRED


async def test_a_retry_that_fails_again_keeps_the_button():
    sheet = FakeSheet(food_add=[DOWN] * 9)
    tg = FakeTelegram()
    handler = Handler({42}, FakeBot(), tg, sheet=sheet, clock=clock())
    await handler.handle_update(web_app_update(FOOD, update_id=30))
    data = tg.options[0]["reply_markup"]["inline_keyboard"][0][0]["callback_data"]
    await handler.handle_update(tap_retry(data, update_id=31))
    assert tg.sent[-1][1].startswith("⚠ Planilha indisponível") and not tg.edited
    await handler.handle_update(tap_retry(data, update_id=32))
    assert len(sheet.calls) == 9


async def test_an_unknown_retry_id_gets_a_friendly_answer_and_a_disallowed_chat_nothing():
    sheet, tg = FakeSheet(), FakeTelegram()
    handler = Handler({42}, FakeBot(), tg, sheet=sheet, clock=clock())
    await handler.handle_update(tap_retry("retry:nope"))
    assert tg.sent == [(42, EXPIRED)] and sheet.calls == []
    await handler.handle_update(tap_retry("retry:nope", chat_id=7, update_id=22))
    assert len(tg.sent) == 1


async def test_a_retry_token_works_only_in_the_chat_that_created_it():
    sheet = FakeSheet(food_add=[DOWN, DOWN, DOWN, FOOD_OK])
    tg = FakeTelegram()
    handler = Handler({42, 43}, FakeBot(), tg, sheet=sheet, clock=clock())
    await handler.handle_update(web_app_update(FOOD, chat_id=42, update_id=60))
    data = tg.options[0]["reply_markup"]["inline_keyboard"][0][0]["callback_data"]
    await handler.handle_update(tap_retry(data, chat_id=43, update_id=61))
    assert len(sheet.calls) == 3, "chat 43 cannot run chat 42's write"
    assert tg.sent[-1] == (43, EXPIRED) and "Almoço" not in tg.sent[-1][1]
    await handler.handle_update(tap_retry(data, chat_id=42, update_id=62))
    assert len(sheet.calls) == 4 and tg.sent[-1][0] == 42 and "Almoço" in tg.sent[-1][1]


def test_the_pending_store_is_bounded_and_expires():
    now = [0.0]
    store = PendingStore(max_size=20, ttl_s=100, clock=lambda: now[0])
    keys = [store.put(miniapp.Pending("food.add", {"n": i}, f"r{i}", 42)) for i in range(25)]
    assert store.get(keys[0], 42) is None and store.get(keys[4], 42) is None
    fifth, last = store.get(keys[5], 42), store.get(keys[24], 42)
    assert fifth is not None and fifth.args == {"n": 5}
    assert last is not None and last.request_id == "r24"
    assert store.get(keys[24], 43) is None  # another chat never gets it
    now[0] = 101
    assert store.get(keys[24], 42) is None
    store.discard("missing")


# ---- voice text payload and catalog voice keys (voice spec §4.2, §7.1, §13 C7) --------------

TEXT_VOICE: dict[str, Any] = {
    "v": 1,
    "t": "text",
    "id": SID,
    "src": "voice",
    "text": "almoço 150 g de arroz e 120 g de frango",
}

VOICE_KEYS: dict[str, Any] = {
    "vu": "https://voice.example.com",
    "vc": "c1." + "A" * 84 + "." + "B" * 43,
    "vx": 1_800_000_900,
}


def test_valid_voice_text_payload_parses_and_trims_without_formula_restriction():
    parsed, errors = parse_payload(raw({**TEXT_VOICE, "text": "  +2k passos\ndormi 7h30  "}), TODAY)
    assert errors == []
    assert isinstance(parsed, miniapp.TextPayload)
    assert parsed.t == "text"
    assert parsed.src == "voice"
    assert parsed.id == SID
    assert parsed.text == "+2k passos\ndormi 7h30"

    # Exactly 2000 Unicode code points fits:
    exact, errors = parse_payload(raw({**TEXT_VOICE, "text": "a" * 2000}), TODAY)
    assert errors == [] and isinstance(exact, miniapp.TextPayload) and len(exact.text) == 2000


@pytest.mark.parametrize("bad_text", ["", "   ", "\n\n"])
def test_voice_text_payload_rejects_empty_text(bad_text):
    errors = errors_of({**TEXT_VOICE, "text": bad_text})
    assert errors == ["text: texto vazio"]


@pytest.mark.parametrize("ctrl", ["\x00", "\t", "\r", "\x1f", "\x7f", "\x85"])
def test_voice_text_payload_rejects_control_characters_even_at_edges(ctrl):
    errors = errors_of({**TEXT_VOICE, "text": f"{ctrl}almoço{ctrl}"})
    assert errors == ["text: texto contém caracteres de controle inválidos"]


def test_voice_text_payload_enforces_2000_char_and_4096_byte_limits():
    too_many_chars = {**TEXT_VOICE, "text": "a" * 2001}
    assert len(raw(too_many_chars).encode("utf-8")) <= 4096
    assert errors_of(too_many_chars) == ["text: máximo 2000 caracteres, recebido 2001"]

    too_many_bytes = raw({**TEXT_VOICE, "text": "🏋" * 1020})
    assert len(too_many_bytes.encode("utf-8")) > 4096
    assert errors_of(too_many_bytes) == ["dados passam de 4096 bytes"]


def test_voice_text_payload_validates_required_null_extra_and_src_fields():
    for field in ("v", "t", "id", "src", "text"):
        without = {k: v for k, v in TEXT_VOICE.items() if k != field}
        errors = errors_of(without)
        if field == "t":
            assert errors == ["(raiz): t deve ser workout, food, water ou text"]
        else:
            assert errors == [f"{field}: campo obrigatório"]
        assert errors_of({**TEXT_VOICE, field: None})

    assert errors_of({**TEXT_VOICE, "src": "keyboard"})
    assert errors_of({**TEXT_VOICE, "extra": 1}) == ["extra: campo desconhecido"]
    assert errors_of({**TEXT_VOICE, "args": {}}) == ["args: campo desconhecido"]
    assert errors_of({**TEXT_VOICE, "v": True})
    assert errors_of({**TEXT_VOICE, "v": 2})


async def test_miniapp_handle_refuses_text_payload_without_calling_sheet():
    sheet = FakeSheet()
    with pytest.raises(ValueError, match="text payloads"):
        await handle(sheet, raw(TEXT_VOICE), 42, TODAY)
    assert sheet.calls == []


def test_keyboard_markup_omits_voice_keys_by_default_and_includes_them_when_given():
    markup_plain, dropped_plain = keyboard_markup(URL, CATALOG)
    assert dropped_plain == []
    for btn in markup_plain["keyboard"][0]:
        page = decode(btn["web_app"]["url"])
        assert "vu" not in page and "vc" not in page and "vx" not in page

    markup_voice, dropped_voice = keyboard_markup(URL, CATALOG, voice_keys=VOICE_KEYS)
    assert dropped_voice == []
    for btn in markup_voice["keyboard"][0]:
        page = decode(btn["web_app"]["url"])
        assert page["vu"] == VOICE_KEYS["vu"]
        assert page["vc"] == VOICE_KEYS["vc"]
        assert page["vx"] == VOICE_KEYS["vx"]

    # Realistic catalog with 110 own food values + voice keys fits within 4096 chars:
    real_markup, real_dropped = keyboard_markup(URL, realistic_catalog(), voice_keys=VOICE_KEYS)
    assert real_dropped == []
    assert all(len(b["web_app"]["url"]) <= 4096 for b in real_markup["keyboard"][0])


def test_voice_keys_survive_all_catalog_trims_and_drop_only_as_last_resort():
    assert miniapp.DROPPED_LABELS["voice"] == "voz"

    cat = big_catalog()
    cat["recentGroups"] = [{"group": f"Grupo {i}", "sets": i + 1} for i in range(14)]
    bare_workout = {
        **cat,
        "recentGroups": [],
        "plan": [{k: v for k, v in r.items() if k not in ("lastWork", "prescription")} for r in cat["plan"]],
        "foods": [],
    }
    floor_with_voice = url_len(bare_workout, max_len=10**6, voice_keys=VOICE_KEYS)[0]
    floor_without_voice = url_len(bare_workout, max_len=10**6)[0]
    assert floor_without_voice < floor_with_voice

    # At floor_with_voice: wk, l, p, and foods are all trimmed BEFORE voice, and vu/vc/vx survive!
    size, dropped, markup_kept = url_len(cat, max_len=floor_with_voice, voice_keys=VOICE_KEYS)
    assert size <= floor_with_voice
    assert dropped == ["wk", "l", "p", "foods"]
    for btn in markup_kept["keyboard"][0]:
        page = decode(btn["web_app"]["url"])
        assert page["vu"] == VOICE_KEYS["vu"]
        assert page["vc"] == VOICE_KEYS["vc"]
        assert page["vx"] == VOICE_KEYS["vx"]

    # Below floor_with_voice (down to floor_without_voice): voice is dropped as the last resort!
    size2, dropped2, markup_dropped = url_len(cat, max_len=floor_without_voice, voice_keys=VOICE_KEYS)
    assert size2 <= floor_without_voice
    assert dropped2 == ["wk", "l", "p", "foods", "voice"]
    w_dropped = decode(markup_dropped["keyboard"][0][0]["web_app"]["url"])
    assert "vu" not in w_dropped and "vc" not in w_dropped and "vx" not in w_dropped

    # Below floor_without_voice: even dropping voice is not enough -> CatalogTooLarge!
    with pytest.raises(CatalogTooLarge):
        keyboard_markup(URL, cat, max_len=floor_without_voice - 1, voice_keys=VOICE_KEYS)


# ---- daily goal/intake in catalog and quick water payload -----------------------------------


WATER: dict[str, Any] = {
    "v": 1,
    "t": "water",
    "id": SID,
    "args": {"date": "2026-11-09", "waterL": 2.25},
}

WATER_DELTA: dict[str, Any] = {
    "v": 1,
    "t": "water",
    "id": SID,
    "args": {"date": "2026-11-09", "waterDeltaL": 0.5},
}


def test_water_payload_validation_is_strict_and_bounded():
    # Legacy absolute waterL stays accepted for open links
    parsed, errors = parse_payload(raw(WATER), TODAY)
    assert errors == []
    assert isinstance(parsed, miniapp.WaterPayload)
    assert parsed.t == "water"
    assert parsed.args.waterL == 2.25
    assert parsed.args.waterDeltaL is None

    # Incremental waterDeltaL
    parsed_delta, errors_delta = parse_payload(raw(WATER_DELTA), TODAY)
    assert errors_delta == []
    assert isinstance(parsed_delta, miniapp.WaterPayload)
    assert parsed_delta.t == "water"
    assert parsed_delta.args.waterDeltaL == 0.5
    assert parsed_delta.args.waterL is None

    # Boundary values for waterDeltaL and waterL (0.05..20, including past dates like Ontem)
    assert parse_payload(raw(mutated(WATER_DELTA, ["args", "waterDeltaL"], 0.05)), TODAY)[1] == []
    assert parse_payload(raw(mutated(WATER_DELTA, ["args", "waterDeltaL"], 20)), TODAY)[1] == []
    assert parse_payload(raw(mutated(WATER, ["args", "waterL"], 0.05)), TODAY)[1] == []
    assert parse_payload(raw(mutated(WATER, ["args", "waterL"], 20)), TODAY)[1] == []
    assert parse_payload(raw(mutated(WATER_DELTA, ["args", "date"], "2026-11-08")), TODAY)[1] == []

    # Invalid waterL and waterDeltaL values (including 0.04 below the 0.05 L minimum)
    for key in ("waterL", "waterDeltaL"):
        base = WATER if key == "waterL" else WATER_DELTA
        assert errors_of(mutated(base, ["args", key], 0))
        assert errors_of(mutated(base, ["args", key], -0.25))
        assert errors_of(mutated(base, ["args", key], 0.01))
        assert errors_of(mutated(base, ["args", key], 0.04))
        assert errors_of(mutated(base, ["args", key], 20.5))
        assert errors_of(mutated(base, ["args", key], "0,5"))
        assert errors_of(mutated(base, ["args", key], None))
        assert errors_of(mutated(base, ["args", key], True))

    # NaN / Infinity / -Infinity in raw JSON are rejected
    for non_finite in ("NaN", "Infinity", "-Infinity"):
        bad_raw = (
            f'{{"v":1,"t":"water","id":"{SID}","args":{{"date":"2026-11-09","waterDeltaL":{non_finite}}}}}'
        )
        assert errors_of(bad_raw) == ["args.waterDeltaL: esperado número finito"]

    # Conflict: both waterL and waterDeltaL, or neither
    both = {**WATER, "args": {"date": "2026-11-09", "waterL": 2.0, "waterDeltaL": 0.5}}
    assert "informe exatamente um de: waterDeltaL ou waterL" in errors_of(both)[0]
    neither = {**WATER, "args": {"date": "2026-11-09"}}
    assert "informe exatamente um de: waterDeltaL ou waterL" in errors_of(neither)[0]

    assert errors_of(mutated(WATER_DELTA, ["args", "date"], "2026-11-10"))
    assert errors_of(mutated(WATER_DELTA, ["args", "extra"], 1))


async def test_handle_water_writes_diary_with_request_id_and_retry():
    # Incremental waterDeltaL: forwards waterDeltaL, retries idempotently, shows delta + total + undo
    ok_delta = {
        "ok": True,
        "result": {
            "writeId": "w3",
            "date": "2026-11-09",
            "fields": {"waterL": 2.25},
            "waterDeltaL": 0.5,
        },
    }
    sheet = FakeSheet(diary_upsert=[DOWN, DOWN, ok_delta])
    store = PendingStore()
    reply = await handle(sheet, raw(WATER_DELTA), 5, TODAY, store)
    assert sheet.calls == [("diary.upsert", {"date": "2026-11-09", "fields": {"waterDeltaL": 0.5}})] * 3
    assert len(set(sheet.request_ids)) == 1
    assert sheet.request_ids[0] == request_id(5, SID, "diary.upsert")
    assert reply.text == "<b>09/11</b> · Água L 2,25 (+0,5 L)"
    assert reply.write_outcome == "committed"
    kb = markup(reply)["inline_keyboard"][0]
    assert kb[1] == {"text": "↩️ Desfazer", "callback_data": "undo:w3"}

    # Handler end-to-end with legacy waterL backward compatibility
    ok_legacy = {
        "ok": True,
        "result": {"writeId": "w4", "date": "2026-11-09", "fields": {"waterL": 2.25}},
    }
    tg = FakeTelegram()
    legacy_sheet = FakeSheet(diary_upsert=[ok_legacy])
    await Handler({42}, FakeBot(), tg, sheet=legacy_sheet, clock=clock()).handle_update(
        web_app_update(WATER, update_id=77)
    )
    assert legacy_sheet.calls == [("diary.upsert", {"date": "2026-11-09", "fields": {"waterL": 2.25}})]
    assert legacy_sheet.request_ids == [request_id(42, SID, "diary.upsert")]
    assert tg.sent[-1][1] == "<b>09/11</b> · Água L 2,25"

    # Deduplicated replay informs clearly that nothing was written again while keeping undo for active writes
    dedup_active = {
        "ok": True,
        "result": {
            "writeId": "w3",
            "date": "2026-11-09",
            "fields": {"waterL": 0.25},
            "waterDeltaL": 0.25,
            "deduplicated": True,
        },
    }
    dedup_reply = await handle(
        FakeSheet(diary_upsert=[dedup_active]),
        raw(mutated(WATER_DELTA, ["args", "waterDeltaL"], 0.25)),
        5,
        TODAY,
        PendingStore(),
    )
    assert "<b>09/11</b> · Água L 0,25 (+0,25 L)" in dedup_reply.text
    assert "Já estava registrado" in dedup_reply.text
    assert dedup_reply.write_outcome == "committed"
    assert markup(dedup_reply)["inline_keyboard"][0][1] == {"text": "↩️ Desfazer", "callback_data": "undo:w3"}

    # Deduplicated replay of an already-undone write states it was undone and NEVER offers ↩️ Desfazer
    dedup_undone = {
        "ok": True,
        "result": {
            "writeId": "w3",
            "date": "2026-11-09",
            "fields": {"waterL": 0.25},
            "waterDeltaL": 0.25,
            "deduplicated": True,
            "undone": True,
        },
    }
    undone_reply = await handle(
        FakeSheet(diary_upsert=[dedup_undone]),
        raw(mutated(WATER_DELTA, ["args", "waterDeltaL"], 0.25)),
        5,
        TODAY,
        PendingStore(),
    )
    assert "já havia sido desfeito" in undone_reply.text
    assert "não foi gravado de novo" in undone_reply.text
    assert undone_reply.reply_markup is None
    assert undone_reply.write_outcome == "committed"


def test_catalog_v1_encodes_daily_goal_and_intake_in_food_button_only_and_trims_under_budget():
    cat = {
        **CATALOG,
        "phase": {
            "goal": {"kcal": 2400.0, "protein": 160, "carbs": 260, "fat": 70, "fiber": 30},
        },
        "todayTotals": {
            "kcal": 920.5,
            "protein": 72,
            "carbs": 95,
            "fat": 26,
            "fiber": 12,
            "noCalcItems": 0,
            "estimatedItems": 0,
        },
        "todayDiary": {"weightKg": 82.4, "waterL": 1.25},
    }
    compact = catalog_v1(cat)
    assert compact["goal"] == {"k": 2400, "p": 160, "c": 260, "g": 70}
    assert compact["day"] == {"k": 920.5, "p": 72, "c": 95, "g": 26, "w": 1.25}

    mk, dropped = keyboard_markup(URL, cat)
    assert dropped == []
    w = decode(mk["keyboard"][0][0]["web_app"]["url"])
    f = decode(mk["keyboard"][0][1]["web_app"]["url"])
    assert "goal" not in w and "day" not in w
    assert f["goal"] == {"k": 2400, "p": 160, "c": 260, "g": 70}
    assert f["day"] == {"k": 920.5, "p": 72, "c": 95, "g": 26, "w": 1.25}

    # Under tight budget, "day" (plus "goal") is dropped from the food URL before "foods"
    assert miniapp.DROPPED_LABELS["day"] == "saldo do dia"
    cat_food = {
        **big_catalog(),
        "plan": CATALOG["plan"],
        "exercises": CATALOG["exercises"],
        "phase": cat["phase"],
        "todayTotals": cat["todayTotals"],
        "todayDiary": cat["todayDiary"],
    }
    full_food = len(keyboard_markup(URL, cat_food, max_len=10**6)[0]["keyboard"][0][1]["web_app"]["url"])
    size, dropped_tight, mk_tight = url_len(cat_food, max_len=full_food - 1)
    assert size <= full_food - 1 and dropped_tight == ["day"]
    f_tight = decode(mk_tight["keyboard"][0][1]["web_app"]["url"])
    assert "day" not in f_tight and "goal" not in f_tight
    assert len(f_tight["foods"]) == len(cat_food["foods"])
