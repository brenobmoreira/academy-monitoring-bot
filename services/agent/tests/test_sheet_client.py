import json

import httpx
import pytest

from agent.sheet_client import SheetClient, request_id_scope

pytestmark = pytest.mark.unit

URL = "https://script.google.com/macros/s/x/exec"


def client(handler):
    return SheetClient(URL, "k", httpx.AsyncClient(transport=httpx.MockTransport(handler)))


async def test_posts_the_envelope_and_returns_the_body():
    seen = {}

    def handler(request):
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"ok": True, "result": {"row": 6}})

    res = await client(handler).upsert_diary("2026-09-21", {"weightKg": 82.4})
    assert seen["body"] == {
        "key": "k",
        "op": "diary.upsert",
        "args": {"date": "2026-09-21", "fields": {"weightKg": 82.4}},
    }
    assert res == {"ok": True, "result": {"row": 6}}


async def test_follows_the_apps_script_redirect():
    def handler(request):
        if request.url.host == "script.google.com":
            return httpx.Response(302, headers={"Location": "https://script.googleusercontent.com/echo?x=1"})
        return httpx.Response(200, json={"ok": True, "result": {}})

    assert (await client(handler).catalog())["ok"] is True


async def test_validation_errors_come_back_untouched():
    body = {"ok": False, "errors": [{"path": "args.date", "code": "invalid_date", "message": "m"}]}
    res = await client(lambda r: httpx.Response(200, json=body)).upsert_workout("x", "Upper", [])
    assert res == body


async def test_optional_arguments_are_omitted():
    seen = []

    def handler(request):
        seen.append(json.loads(request.content)["args"])
        return httpx.Response(200, json={"ok": True, "result": {}})

    c = client(handler)
    await c.upsert_workout("2026-09-21", "Upper", [{"name": "Leg press"}])
    await c.upsert_workout("2026-09-21", "Upper", [], complete=True)
    await c.exercise_history("Leg press")
    await c.exercise_history("Leg press", limit=3)
    assert seen == [
        {"date": "2026-09-21", "session": "Upper", "exercises": [{"name": "Leg press"}]},
        {"date": "2026-09-21", "session": "Upper", "exercises": [], "complete": True},
        {"name": "Leg press"},
        {"name": "Leg press", "limit": 3},
    ]


async def test_food_phase_and_week_ops():
    seen = []

    def handler(request):
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"ok": True, "result": {}})

    c = client(handler)
    await c.add_food("2026-09-21", "Almoço", [{"food": "Arroz", "qty": 100}])
    await c.phase("2026-08-01")
    await c.week("2026-09-21")
    await c.profile_get()
    await c.profile_upsert({"goals": {"waterL": 3.0}}, request_id="prof-1")
    assert [(b["op"], b["args"], b.get("requestId")) for b in seen] == [
        (
            "food.add",
            {"date": "2026-09-21", "meal": "Almoço", "items": [{"food": "Arroz", "qty": 100}]},
            None,
        ),
        ("phase.get", {"date": "2026-08-01"}, None),
        ("week.get", {"date": "2026-09-21"}, None),
        ("profile.get", {}, None),
        ("profile.upsert", {"goals": {"waterL": 3.0}}, "prof-1"),
    ]


async def test_range_ops_send_from_and_to():
    seen = []

    def handler(request):
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"ok": True, "result": {}})

    c = client(handler)
    await c.diary_range("2026-09-08", "2026-09-21")
    await c.workout_range("2026-09-14", "2026-09-20")
    assert [(b["op"], b["args"]) for b in seen] == [
        ("diary.range", {"from": "2026-09-08", "to": "2026-09-21"}),
        ("workout.range", {"from": "2026-09-14", "to": "2026-09-20"}),
    ]


@pytest.mark.parametrize(
    ("response", "hint"),
    [
        (httpx.Response(500, text="boom"), "HTTP 500"),
        (httpx.Response(200, text="<html>Sign in</html>"), "não é JSON"),
    ],
)
async def test_bad_responses_become_unavailable_errors(response, hint):
    res = await client(lambda r: response).catalog()
    assert res["ok"] is False
    assert res["errors"][0]["code"] == "unavailable"
    assert hint in res["errors"][0]["message"]


async def test_transport_failures_become_unavailable_errors():
    def handler(request):
        raise httpx.ConnectError("down")

    res = await client(handler).catalog()
    assert res["errors"][0]["code"] == "unavailable"


async def test_undo_sends_the_write_id_only_when_given():
    seen = []

    def handler(request):
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"ok": True, "result": {}})

    c = client(handler)
    await c.undo()
    await c.undo("mfu3k2x09ab1")
    assert [(b["op"], b["args"]) for b in seen] == [
        ("write.undo", {}),
        ("write.undo", {"writeId": "mfu3k2x09ab1"}),
    ]


async def test_day_reads_one_date():
    seen = {}

    def handler(request):
        seen["body"] = json.loads(request.content)
        return httpx.Response(
            200, json={"ok": True, "result": {"date": "2026-09-21", "diary": {}, "workout": []}}
        )

    res = await client(handler).day("2026-09-21")
    assert seen["body"] == {"key": "k", "op": "day.get", "args": {"date": "2026-09-21"}}
    assert res["result"]["workout"] == []


async def test_sends_request_id_from_argument_or_scope():
    seen = []

    def handler(request):
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"ok": True, "result": {}})

    c = client(handler)
    await c.upsert_diary("2026-09-21", {"weightKg": 82.0}, request_id="explicit-1")
    with request_id_scope("scoped-2"):
        await c.add_food("2026-09-21", "Almoço", [{"food": "Arroz", "qty": 100}])
    await c.catalog()
    assert seen[0]["requestId"] == "explicit-1"
    assert seen[1]["requestId"] == "scoped-2"
    assert "requestId" not in seen[2]


async def test_retries_without_request_id_when_older_sheet_rejects_envelope_field():
    seen = []

    def handler(request):
        body = json.loads(request.content)
        seen.append(body)
        if "requestId" in body:
            err = {"path": "requestId", "code": "unknown_field", "message": "campo desconhecido"}
            return httpx.Response(200, json={"ok": False, "errors": [err]})
        return httpx.Response(200, json={"ok": True, "result": {"row": 6}})

    res = await client(handler).upsert_diary("2026-09-21", {"weightKg": 82.0}, request_id="req-legacy")
    assert res == {"ok": True, "result": {"row": 6}}
    assert len(seen) == 2
    assert seen[0]["requestId"] == "req-legacy"
    assert "requestId" not in seen[1]


async def test_prevent_write_redirect_replay_follows_chained_get_redirects():
    methods = []

    def handler(request):
        methods.append((request.method, str(request.url)))
        if request.url.host == "script.google.com":
            return httpx.Response(302, headers={"Location": "https://script.googleusercontent.com/hop1"})
        if request.url.path == "/hop1":
            return httpx.Response(302, headers={"Location": "https://script.googleusercontent.com/hop2"})
        return httpx.Response(200, json={"ok": True, "result": {"row": 7}})

    c = SheetClient(
        URL,
        "k",
        httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        prevent_write_redirect_replay=True,
    )
    res = await c.upsert_workout("2026-09-21", "Upper", [{"name": "Leg press"}])
    assert res == {"ok": True, "result": {"row": 7}}
    assert [m for m, _ in methods] == ["POST", "GET", "GET"]
