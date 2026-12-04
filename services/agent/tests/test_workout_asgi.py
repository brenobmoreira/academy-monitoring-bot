import asyncio
import json
import logging
import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import httpx
import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.sheet_client import SheetClient

ORIGIN = "https://shape.example.test"
ACCESS_CODE = "a-long-fixture-code-never-used-in-production"
SUBMISSION = "0123456789abcdef" * 2
WORKOUT: dict[str, Any] = {
    "v": 1,
    "t": "workout",
    "id": SUBMISSION,
    "args": {
        "date": "2026-01-02",
        "session": "A",
        "exercises": [{"name": "Agachamento", "work": [{"kg": 10, "reps": 8, "rir": None}]}],
    },
}


@pytest.fixture
def setup(monkeypatch, tmp_path):
    for name, value in {
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_PILOT_ACCESS_CODE": ACCESS_CODE,
        "SHAPE_PILOT_DB": str(tmp_path / "pilot.sqlite3"),
        "SHEET_API_URL": "https://sheet.example.test/exec",
        "SHEET_API_KEY": "sheet-fixture-secret",
    }.items():
        monkeypatch.setenv(name, value)


def sign_in(client, code=ACCESS_CODE, origin=ORIGIN):
    return client.post("/api/session", json={"code": code}, headers={"Origin": origin})


class Sheet:
    def __init__(self):
        self.writes = []
        self.outcome: dict[str, Any] = {"ok": True, "result": {}}

    async def catalog(self):
        return {"ok": True, "result": {"weeklySessions": [0, 1, 2, 3], "sessions": ["A"]}}

    async def upsert_workout(self, *args, request_id):
        self.writes.append((args, request_id))
        return self.outcome


def authenticated(client, sheet):
    client.app.state.sheet = sheet
    assert sign_in(client).status_code == 200
    catalog = client.get("/api/catalog").json()
    assert catalog["catalog"]["ws"] == [0, 1, 2, 3]
    return {"Origin": ORIGIN, "X-Shape-Account": catalog["account"]}


def test_exercise_history_is_authenticated_bounded_and_scoped(setup, monkeypatch):
    path = "/api/exercises/history"
    sheet = Sheet()
    calls = []
    entry = {"date": "2026-12-01", "work": [{"kg": 20, "reps": 8}], "note": "private"}
    result = {"name": "Supino", "sessions": [entry] * 6}

    async def history(name, limit):
        calls.append((name, limit))
        return {"ok": True, "result": result}

    monkeypatch.setattr(sheet, "exercise_history", history, raising=False)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert client.get(path, params={"name": "Supino"}).status_code == 401
        assert logging.getLogger("uvicorn.access").disabled
        headers = authenticated(client, sheet)
        client.headers.update({"X-Shape-Account": headers["X-Shape-Account"]})
        assert (
            client.get(path, params={"name": "Supino"}, headers={"X-Shape-Account": "other"}).status_code
            == 409
        )
        del client.headers["X-Shape-Account"]
        assert client.get(path, params={"name": "Supino"}).status_code == 409
        client.headers.update({"X-Shape-Account": headers["X-Shape-Account"]})
        for query in ("", "name=", "name=A&name=B", "name=A&limit=11", "name=A&limit=-2"):
            assert client.get(path + "?" + query).status_code == 400
        assert calls == []
        response = client.get(path, params={"name": "Supino"})
        assert response.status_code == 200
        assert response.headers["Cache-Control"] == "no-store"
        assert calls == [("Supino", 5)]
        assert (
            response.json()["sessions"]
            == [{"date": "2026-12-01", "work": [{"kg": 20, "reps": 8, "rir": None}]}] * 5
        )
        result["name"] = "Outro"
        assert client.get(path, params={"name": "Supino"}).status_code == 502
        result["name"] = "Extensão lateral"
        assert client.get(path, params={"name": "EXTENSAO  LATERAL"}).status_code == 200
        assert client.get(path, params={"name": "Extensão\u00a0lateral"}).status_code == 200
        entry["work"] = [{"reps": {"unexpected": "data"}}]
        assert client.get(path, params={"name": "Extensão lateral"}).status_code == 502

        async def missing(name, limit):
            return {"ok": False, "errors": [{"path": "args.name", "code": "not_in_catalog"}]}

        monkeypatch.setattr(sheet, "exercise_history", missing)
        assert client.get(path, params={"name": "Outro"}).status_code == 404


def test_startup_requires_explicit_config(setup, monkeypatch):
    monkeypatch.delenv("SHAPE_PILOT_ACCESS_CODE")
    with (
        pytest.raises(RuntimeError, match="requires explicit"),
        TestClient(workout_asgi.app, base_url=ORIGIN),
    ):
        pass


def test_sessions_expire_and_logout_revokes_cookie(setup, monkeypatch):
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        client.app.state.sheet = Sheet()
        assert client.get("/api/catalog").status_code == 401
        assert sign_in(client, origin="https://other.example.test").status_code == 403
        assert (
            client.post("/api/session", data={"code": ACCESS_CODE}, headers={"Origin": ORIGIN}).status_code
            == 415
        )
        response = sign_in(client)
        for flag in ("httponly", "secure", "samesite=strict", "path=/api"):
            assert flag in response.headers["Set-Cookie"].lower()
        assert response.headers["Cache-Control"] == "no-store"
        token = client.cookies[workout_asgi.COOKIE_NAME]
        assert client.delete("/api/session", headers={"Origin": ORIGIN}).status_code == 200
        assert (
            client.get("/api/catalog", headers={"Cookie": f"{workout_asgi.COOKIE_NAME}={token}"}).status_code
            == 401
        )
        sign_in(client)
        now = workout_asgi.time.time()
        monkeypatch.setattr(workout_asgi.time, "time", lambda: now + workout_asgi.SESSION_SECONDS)
        assert client.get("/api/catalog").status_code == 401


def test_bad_logins_are_limited_across_restarts(setup):
    with TestClient(workout_asgi.app, base_url=ORIGIN) as first:
        for _ in range(workout_asgi.LOGIN_LIMIT):
            assert sign_in(first, "bad code").status_code == 401
    with TestClient(workout_asgi.app, base_url=ORIGIN) as second:
        response = sign_in(second)
        assert response.status_code == 429
        assert "Retry-After" in response.headers


def test_submission_requires_account_and_replays_saved_receipt_after_restart(setup):
    sheet = Sheet()
    with TestClient(workout_asgi.app, base_url=ORIGIN) as first:
        headers = authenticated(first, sheet)
        status_path = f"/api/workouts/{SUBMISSION}"
        assert first.get(status_path, headers=headers).json() == {"status": "missing"}
        assert first.post("/api/workouts", json=WORKOUT, headers={"Origin": ORIGIN}).status_code == 409
        assert first.post("/api/workouts", json=WORKOUT, headers=headers).json() == {"status": "saved"}
        assert first.get(status_path, headers=headers).json() == {"status": "saved"}
        token = first.cookies[workout_asgi.COOKIE_NAME]
    with TestClient(workout_asgi.app, base_url=ORIGIN) as second:
        second.app.state.sheet = sheet
        second.cookies.set(workout_asgi.COOKIE_NAME, token)
        assert second.get("/api/catalog").json()["account"] == headers["X-Shape-Account"]
        same = {**WORKOUT, "args": {**WORKOUT["args"], "complete": False}}
        assert second.post("/api/workouts", json=same, headers=headers).json() == {"status": "saved"}
        changed = {**WORKOUT, "args": {**WORKOUT["args"], "complete": True}}
        conflict = second.post("/api/workouts", json=changed, headers=headers)
        assert conflict.status_code == 409
        assert conflict.json()["status"] == "uncertain"
        assert len(sheet.writes) == 1


def test_rejection_and_unconfirmed_write_are_durable(setup):
    sheet = Sheet()
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = authenticated(client, sheet)
        invalid = {**WORKOUT, "args": {**WORKOUT["args"], "exercises": []}}
        assert client.post("/api/workouts", json=invalid, headers=headers).status_code == 422
        assert not sheet.writes
        sheet.outcome = {"ok": False, "writeState": "none", "errors": []}
        assert client.post("/api/workouts", json=WORKOUT, headers=headers).status_code == 422
        sheet.outcome = {"ok": False, "writeState": "unknown"}
        another = {**WORKOUT, "id": "a" * 32}
        assert client.post("/api/workouts", json=another, headers=headers).status_code == 503
    with TestClient(workout_asgi.app, base_url=ORIGIN) as restarted:
        headers = authenticated(restarted, sheet)
        assert restarted.get(f"/api/workouts/{SUBMISSION}", headers=headers).json() == {"status": "rejected"}
        assert restarted.get("/api/workouts/" + "a" * 32, headers=headers).json() == {"status": "uncertain"}
        assert restarted.post("/api/workouts", json=another, headers=headers).status_code == 503
        assert len(sheet.writes) == 2


def test_undo_migrates_old_receipts_without_assigning_write_ids(tmp_path):
    path = tmp_path / "legacy.sqlite3"
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE workouts(id TEXT PRIMARY KEY, digest TEXT NOT NULL, status TEXT NOT NULL)")
    db.execute("INSERT INTO workouts VALUES ('old', 'hash', 'saved')")
    db.commit()
    db.close()
    journal = workout_asgi.Journal(path, "https://example.test/sheet")
    assert journal.status("old") == "saved"
    assert journal.claim_undo("old") == ("unavailable", None)


@pytest.mark.parametrize("uncertain", [True, False])
def test_undo_is_scoped_and_repeat_safe(setup, monkeypatch, uncertain):
    sheet = Sheet()
    sheet.outcome = {"ok": True, "result": {"writeId": "sheet-action-11"}}
    calls = []

    async def undo(write_id):
        calls.append(write_id)
        return {"ok": False, "writeState": "unknown"} if uncertain else {"ok": True}

    monkeypatch.setattr(sheet, "undo", undo, raising=False)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        path = f"/api/workouts/{SUBMISSION}/undo"
        headers = authenticated(client, sheet)
        assert client.post("/api/workouts", json=WORKOUT, headers=headers).status_code == 200
        assert (
            client.post(path, json={}, headers={**headers, "Origin": "https://wrong.test"}).status_code == 403
        )
        assert client.post(path, json={}, headers={**headers, "X-Shape-Account": "other"}).status_code == 409
        other = "/api/workouts/" + "b" * 32 + "/undo"
        assert client.post(other, json={}, headers=headers).status_code == 409
        for _ in range(2):
            result = client.post(path, json={}, headers=headers)
            assert result.status_code == (503 if uncertain else 200)
            assert result.json()["status"] == ("uncertain" if uncertain else "undone")
        assert calls == ["sheet-action-11"]


def test_undo_targets_latest_write_and_handles_external_undo(setup, monkeypatch):
    sheet = Sheet()
    calls = []
    code = "not_latest"

    async def undo(write_id):
        calls.append(write_id)
        return {"ok": False, "writeState": "none", "errors": [{"code": code}]}

    monkeypatch.setattr(sheet, "undo", undo, raising=False)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = authenticated(client, sheet)
        latest = "d" * 32
        for submission in (SUBMISSION, latest):
            sheet.outcome = {"ok": True, "result": {"writeId": submission + "-sheet"}}
            assert client.post(
                "/api/workouts", json={**WORKOUT, "id": submission}, headers=headers
            ).is_success
        older = client.post(f"/api/workouts/{SUBMISSION}/undo", json={}, headers=headers)
        assert older.status_code == 409
        assert older.json() == {"status": "rejected", "code": "not_latest"}
        path = f"/api/workouts/{latest}/undo"
        assert client.post(path, json={}, headers=headers).status_code == 409
        code = "already_undone"
        assert client.post(path, json={}, headers=headers).json() == {"status": "undone"}
        assert client.post(path, json={}, headers=headers).json() == {"status": "undone"}
        assert calls == [SUBMISSION + "-sheet", latest + "-sheet", latest + "-sheet"]


def test_undo_validates_latest_against_sheet_when_confirmations_invert_journal_order(setup):
    sub_a = "1" * 32
    sub_b = "2" * 32
    a_reserved = threading.Event()
    b_confirmed_gate = asyncio.Event()
    loop_holder: list[asyncio.AbstractEventLoop] = []

    class InvertedSheet(Sheet):
        def __init__(self):
            super().__init__()
            self.pending: list[str] = []

        async def upsert_workout(self, *args, request_id):
            self.writes.append((args, request_id))
            if request_id.endswith(f":{sub_a}"):
                loop_holder.append(asyncio.get_running_loop())
                a_reserved.set()
                await asyncio.wait_for(b_confirmed_gate.wait(), timeout=5)
                write_id = "write-a"
            else:
                write_id = "write-b"
            self.pending.append(write_id)
            return {"ok": True, "result": {"writeId": write_id}}

        async def undo(self, write_id):
            if not self.pending or self.pending[-1] != write_id:
                return {"ok": False, "writeState": "none", "errors": [{"code": "not_latest"}]}
            self.pending.pop()
            return {"ok": True}

    sheet = InvertedSheet()
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = authenticated(client, sheet)

        def post_a():
            return client.post("/api/workouts", json={**WORKOUT, "id": sub_a}, headers=headers)

        with ThreadPoolExecutor(max_workers=1) as pool:
            future_a = pool.submit(post_a)
            assert a_reserved.wait(timeout=5)
            resp_b = client.post("/api/workouts", json={**WORKOUT, "id": sub_b}, headers=headers)
            assert resp_b.status_code == 200
            loop_holder[0].call_soon_threadsafe(b_confirmed_gate.set)
            resp_a = future_a.result(timeout=5)
            assert resp_a.status_code == 200

        # Journal rowid order is A then B, but Sheet confirmation order is B then A (A is latest).
        assert sheet.pending == ["write-b", "write-a"]
        undo_b = client.post(f"/api/workouts/{sub_b}/undo", json={}, headers=headers)
        assert undo_b.status_code == 409
        assert undo_b.json() == {"status": "rejected", "code": "not_latest"}

        undo_a = client.post(f"/api/workouts/{sub_a}/undo", json={}, headers=headers)
        assert undo_a.status_code == 200
        assert undo_a.json() == {"status": "undone"}
        assert sheet.pending == ["write-b"]


def test_confirmed_undo_updates_status_and_blocks_workout_replay(setup, monkeypatch):
    sheet = Sheet()
    sheet.outcome = {"ok": True, "result": {"writeId": "sheet-action-42"}}

    async def undo(_write_id):
        return {"ok": True}

    monkeypatch.setattr(sheet, "undo", undo, raising=False)
    status_path = f"/api/workouts/{SUBMISSION}"
    undo_path = f"/api/workouts/{SUBMISSION}/undo"

    with TestClient(workout_asgi.app, base_url=ORIGIN) as first:
        headers = authenticated(first, sheet)
        assert first.post("/api/workouts", json=WORKOUT, headers=headers).json() == {"status": "saved"}
        assert first.get(status_path, headers=headers).json() == {"status": "saved"}

        assert first.post(undo_path, json={}, headers=headers).json() == {"status": "undone"}
        assert first.get(status_path, headers=headers).json() == {"status": "undone"}

        replay = first.post("/api/workouts", json=WORKOUT, headers=headers)
        assert replay.status_code == 200
        assert replay.json() == {"status": "undone"}

        changed = {**WORKOUT, "args": {**WORKOUT["args"], "complete": True}}
        conflict = first.post("/api/workouts", json=changed, headers=headers)
        assert conflict.status_code == 409
        assert conflict.json() == {"status": "uncertain", "code": "submission_conflict"}
        assert len(sheet.writes) == 1

    with TestClient(workout_asgi.app, base_url=ORIGIN) as restarted:
        headers = authenticated(restarted, sheet)
        assert restarted.get(status_path, headers=headers).json() == {"status": "undone"}
        replay_after_restart = restarted.post("/api/workouts", json=WORKOUT, headers=headers)
        assert replay_after_restart.status_code == 200
        assert replay_after_restart.json() == {"status": "undone"}
        assert len(sheet.writes) == 1


def test_nutrition_receipts_are_authenticated_and_scoped_by_operation(setup, monkeypatch):
    sheet = Sheet()
    calls = []

    async def write(*args, request_id):
        calls.append((args, request_id))
        return {"ok": True}

    monkeypatch.setattr(sheet, "add_food", write, raising=False)
    monkeypatch.setattr(sheet, "upsert_diary", write, raising=False)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        water = {"v": 1, "t": "water", "id": SUBMISSION, "args": {"date": "2026-01-02", "waterDeltaL": 0.25}}
        food = {
            "v": 1,
            "t": "food",
            "id": SUBMISSION,
            "args": {"date": "2026-01-02", "meal": "Almoço", "items": [{"description": "Sanduíche"}]},
        }
        assert client.post("/api/water", headers={"Origin": ORIGIN}, json=water).status_code == 401
        headers = authenticated(client, sheet)
        assert (
            client.post(
                "/api/water", headers={**headers, "Origin": "https://wrong.test"}, json=water
            ).status_code
            == 403
        )
        assert client.post("/api/water", headers={"Origin": ORIGIN}, json=water).status_code == 409
        assert client.post("/api/meals", headers=headers, json=water).status_code == 422
        for path, payload in (("/api/water", water), ("/api/meals", food)):
            for _ in range(2):
                assert client.post(path, headers=headers, json=payload).json() == {"status": "saved"}
        changed = {**water, "args": {**water["args"], "waterDeltaL": 0.5}}
        assert client.post("/api/water", headers=headers, json=changed).status_code == 409
        assert len(calls) == 2 and calls[0][1] != calls[1][1]
        assert calls[0][0] == ("2026-01-02", {"waterDeltaL": 0.25})


def test_nutrition_replay_normalizes_equivalent_numbers(setup, monkeypatch):
    sheet = Sheet()
    calls = []

    async def write(*args, request_id):
        calls.append((args, request_id))
        return {"ok": True}

    monkeypatch.setattr(sheet, "upsert_diary", write, raising=False)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = authenticated(client, sheet)
        initial = {"v": 1, "t": "water", "id": SUBMISSION, "args": {"date": "2026-01-02", "waterDeltaL": 1}}
        replay = {**initial, "args": {**initial["args"], "waterDeltaL": 1.0}}
        conflict = {**initial, "args": {**initial["args"], "waterDeltaL": 1.5}}

        first = client.post("/api/water", headers=headers, json=initial)
        assert first.status_code == 200
        assert first.json() == {"status": "saved"}

        second = client.post("/api/water", headers=headers, json=replay)
        assert second.status_code == 200
        assert second.json() == {"status": "saved"}
        assert len(calls) == 1

        third = client.post("/api/water", headers=headers, json=conflict)
        assert third.status_code == 409
        assert third.json() == {"status": "uncertain", "code": "submission_conflict"}
        assert len(calls) == 1


def test_nutrition_catalog_requires_explicit_request(setup, monkeypatch):
    sheet = Sheet()

    async def catalog():
        return {
            "ok": True,
            "result": {
                "foods": ["Aveia"],
                "foodTable": [["Aveia", "g", 100, 400, 15, 60, 8, None, None]],
            },
        }

    monkeypatch.setattr(sheet, "catalog", catalog)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        client.app.state.sheet = sheet
        assert client.get("/api/catalog?include=nutrition").status_code == 401
        assert sign_in(client).is_success
        assert "foods" not in client.get("/api/catalog").json()["catalog"]
        response = client.get("/api/catalog?include=nutrition")
        assert response.headers["Cache-Control"] == "no-store"
        assert response.json()["catalog"]["foods"] == ["Aveia"]
        assert response.json()["catalog"]["fv"][0][2:7] == [100, 400, 15, 60, 8]


def test_claim_is_atomic_across_journal_instances(tmp_path):
    path = tmp_path / "pilot.sqlite3"
    url = "https://sheet.example.test/exec"
    journals = [workout_asgi.Journal(path, url), workout_asgi.Journal(path, url)]
    barrier = threading.Barrier(2)

    def claim(journal):
        barrier.wait(timeout=5)
        return journal.claim(SUBMISSION, "digest")

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(claim, journals))
    assert results.count(None) == 1
    assert results.count(("uncertain", True)) == 1


def test_access_code_bounds_whitespace_and_secret_masking(setup, monkeypatch):
    from agent.logs import MASK, mask

    for bad in ("a" * 31, "a" * 257, f" {ACCESS_CODE}", f"{ACCESS_CODE}\n"):
        monkeypatch.setenv("SHAPE_PILOT_ACCESS_CODE", bad)
        with pytest.raises(RuntimeError, match="requires explicit"):
            workout_asgi.PilotConfig.from_env()
    monkeypatch.setenv("SHAPE_PILOT_ACCESS_CODE", ACCESS_CODE)
    workout_asgi.PilotConfig.from_env()
    assert mask(f"code={ACCESS_CODE} key=sheet-fixture-secret") == f"code={MASK} key={MASK}"


def test_catalog_filters_non_workout_fields_and_hardening(setup, monkeypatch):
    class FullSheet(Sheet):
        async def catalog(self):
            return {
                "ok": True,
                "result": {
                    "today": "2026-01-02",
                    "timezone": "America/Sao_Paulo",
                    "client": {"name": "Sensitive Name"},
                    "nextSession": "A",
                    "sessions": ["A"],
                    "weeklySessions": [0, 1, 2, 3],
                    "foods": [{"name": "Arroz"}],
                    "day": {"kcal": 2000},
                    "goal": {"kcal": 2200},
                },
            }

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        health = client.get("/api/healthz")
        assert health.status_code == 200
        assert health.json() == {"ok": True}
        assert health.headers["X-Content-Type-Options"] == "nosniff"
        assert health.headers["X-Frame-Options"] == "DENY"
        assert health.headers["Content-Security-Policy"] == "frame-ancestors 'none'"

        client.app.state.sheet = FullSheet()
        resp = sign_in(client)
        assert resp.status_code == 200
        assert "__Secure-shape_pilot_session=" in resp.headers["Set-Cookie"]

        cat = client.get("/api/catalog").json()["catalog"]
        assert cat["today"] == "2026-01-02"
        assert cat["ws"] == [0, 1, 2, 3]
        for forbidden in ("client", "foods", "day", "goal"):
            assert forbidden not in cat

    monkeypatch.setenv("SHEET_API_URL", "https://other-sheet.example.test/exec")
    with (
        pytest.raises(RuntimeError, match="different SHEET_API_URL"),
        TestClient(workout_asgi.app, base_url=ORIGIN),
    ):
        pass


@pytest.mark.parametrize("legacy", [True, False])
def test_no_repeat_when_sheet_lacks_dedupe_or_requests_post_redirect(setup, legacy):
    writes = []

    async def respond(request):
        if request.method == "GET":
            raise AssertionError("No GETs expected")
        data = json.loads(request.content)
        if data["op"] == "catalog":
            return httpx.Response(200, json={"ok": True, "result": {"weeklySessions": [0, 1, 2, 3]}})
        writes.append(data)
        if not legacy:
            return httpx.Response(307, headers={"Location": "/exec"})
        if "requestId" in data:
            return httpx.Response(
                200, json={"ok": False, "errors": [{"path": "requestId", "code": "unknown_field"}]}
            )
        raise httpx.ReadTimeout("No receipt received after the legacy write", request=request)

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        http = httpx.AsyncClient(transport=httpx.MockTransport(respond))
        sheet = SheetClient(
            "https://sheet.example.test/exec", "key", http, prevent_write_redirect_replay=True
        )
        headers = authenticated(client, sheet)
        for _ in range(2):
            response = client.post("/api/workouts", json=WORKOUT, headers=headers)
            assert response.json() == {"status": "uncertain"}
        assert len(writes) == (2 if legacy else 1)
        assert "requestId" in writes[0]
        if legacy:
            assert "requestId" not in writes[1]
        assert client.portal is not None
        client.portal.call(http.aclose)
