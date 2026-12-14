"""Synthetic Shape pilot tests. No real participant, health record, price, notification or external call."""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.storage import product_pilot
from agent.storage.sqlite_store import SCHEMA_VERSION, SqliteShapeStore

ORIGIN = "https://shape.example.test"
HEADERS = {"Origin": ORIGIN}
PEPPER = "private-synthetic-product-pilot-123456789"
SECRET = "a-long-synthetic-user-code"
OFFER = "/api/pilot/interest"
COACH = "/api/coaching/"
CHOICE = {"choice": "consider", "priceCents": 1299, "channel": "community", "consent": True}


@pytest.fixture
def pilot(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    path = tmp_path / "pilot.sqlite"
    store = SqliteShapeStore(path, PEPPER)
    student = store.create_user("student", "Aluno", SECRET)
    pro = store.create_user("coach", "Equipe", SECRET)
    for key, value in {
        "SHAPE_BACKEND": "sqlite",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_SQLITE_DB": str(path),
        "SHAPE_SESSION_PEPPER": PEPPER,
        "SHAPE_COACH_PROFESSIONALS": json.dumps({pro.id: "training"}),
        "SHAPE_PILOT_PRICE_CENTS": "1299",
    }.items():
        monkeypatch.setenv(key, value)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        yield client, store, student.id, pro.id


def login(client, slug: str) -> dict[str, str]:
    response = client.post("/api/session", json={"user": slug, "code": SECRET}, headers=HEADERS)
    assert response.status_code == 200
    return {**HEADERS, "X-Shape-Account": client.get("/api/catalog").json()["account"]}


def test_coaching_consent_and_privacy_at_api_boundary(pilot) -> None:
    client, store, student, professional = pilot
    assert client.get("/api/capabilities").json()["features"]["coaching"] is True
    assert client.post(COACH + "overview", headers=HEADERS, json={}).status_code == 401
    headers = login(client, "coach")
    assert client.post(COACH + "invite", json={}).status_code == 403
    response = client.post(COACH + "invite", headers=headers, json={})
    assert response.headers["cache-control"] == "no-store"
    code = response.json()["code"]
    with store.connect() as db:
        assert code not in db.execute("SELECT code_hash FROM coaching_invites").fetchone()[0]
    own = login(client, "student")
    assert client.post(COACH + "preview", json={"code": code}, headers=headers).status_code == 409
    assert client.post(COACH + "invite", headers=own, json={}).status_code == 403
    preview = client.post(COACH + "preview", json={"code": code}, headers=own).json()
    assert preview["name"] == "Equipe"
    assert preview["scope"] == "training"
    assert client.post(COACH + "overview", headers=own, json={}).json()["links"] == []
    grant = {"name": "Equipe", "scope": "training", "code": code, "alias": "Verde", "consent": True}
    assert client.post(COACH + "grant", json={**grant, "consent": 1}, headers=own).status_code == 400
    assert client.post(COACH + "grant", json={**grant, "scope": "nutrition"}, headers=own).status_code == 409
    link = client.post(COACH + "grant", json=grant, headers=own).json()
    assert link["side"] == "student"
    assert client.post(COACH + "grant", json=grant, headers=own).status_code == 404
    body = {"id": link["id"]}
    report = client.post(COACH + "checkin", headers=own, json={**body, "obstacle": "schedule"}).json()
    headers = login(client, "coach")
    detail = client.post(COACH + "detail", json=body, headers=headers)
    assert detail.headers["cache-control"] == "no-store"
    assert detail.json()["link"]["name"] == "Verde"
    assert all(word not in detail.text for word in ("Aluno", student, professional, code, "kcal", "photo"))
    assert len(detail.json()["weeks"]) == 4
    response = client.post(
        COACH + "review", headers=headers, json={**body, "week": report["week"], "decision": "discuss"}
    )
    assert response.json()["decision"] == "discuss"
    client.app.state.professionals = {}
    assert client.post(COACH + "detail", json=body, headers=headers).status_code == 404
    own = login(client, "student")
    overview = client.post(COACH + "overview", json={}, headers=own).json()
    assert overview["paused"] == [{**body, "scope": "training"}]
    assert client.post(COACH + "revoke", json=body, headers=own).json() == {"ok": True}
    with store.connect() as db:
        assert db.execute("SELECT COUNT(*) FROM coaching_checkins").fetchone()[0] == 0


def test_pricing_is_only_an_opt_in_response_per_user_can_withdraw_even_when_paused(pilot) -> None:
    client, store, student, _ = pilot
    assert client.get(OFFER).status_code == 401
    own = login(client, "student")
    assert client.get(OFFER, headers=own).json() == {"priceCents": 1299, "response": None}
    assert client.put(OFFER, json=CHOICE).status_code == 403
    for bad in (
        {"consent": False},
        {"consent": 1},
        {"priceCents": 1299.0},
        {"priceCents": 990},
        {"choice": "buy"},
        {"channel": "someone@example.com"},
        {"choice": []},
        {"notes": "text"},
    ):
        assert client.put(OFFER, json={**CHOICE, **bad}, headers=own).status_code == 422
    omitted = {k: v for k, v in CHOICE.items() if k != "channel"}
    assert client.put(OFFER, json=omitted, headers=own).json()["response"]["channel"] == "skip"
    assert client.put(OFFER, json={**omitted, "channel": None}, headers=own).status_code == 422
    response = client.put(OFFER, json=CHOICE, headers=own)
    assert response.json()["response"]["choice"] == "consider"
    assert response.headers["cache-control"] == "no-store"
    assert student not in response.text
    assert client.put(OFFER, json={**CHOICE, "choice": "free"}, headers=own).status_code == 200
    with store.connect() as db:
        assert db.execute("SELECT count(*) FROM shape_pilot_interest").fetchone()[0] == 1
    other = login(client, "coach")
    assert client.get(OFFER, headers=other).json()["response"] is None
    assert client.delete(OFFER, headers=own).status_code == 409
    client.app.state.offer_price = None
    assert client.put(OFFER, headers=other, json=CHOICE).status_code == 404
    own = login(client, "student")
    assert client.get(OFFER, headers=own).json()["response"]["choice"] == "free"
    assert client.delete(OFFER, headers=own).status_code == 200
    assert client.get(OFFER, headers=own).json()["response"] is None


def test_continuous_service_prunes_at_expiry_even_after_pilot_pause(pilot, monkeypatch) -> None:
    client, store, _, _ = pilot
    headers = login(client, "coach")
    code = client.post(COACH + "invite", headers=headers, json={}).json()["code"]
    own = login(client, "student")
    grant = {"name": "Equipe", "scope": "training", "code": code, "alias": "Azul", "consent": True}
    link = client.post(COACH + "grant", json=grant, headers=own).json()
    checkin = {"id": link["id"], "obstacle": "routine"}
    assert client.post(COACH + "checkin", headers=own, json=checkin).status_code == 200
    assert client.put(OFFER, json=CHOICE, headers=own).status_code == 200
    headers = login(client, "coach")
    assert client.post(COACH + "invite", headers=headers, json={}).status_code == 200
    tables = ("coaching_checkins", "coaching_links", "coaching_invites", "shape_pilot_interest")
    cutoff = int(time.time()) + 120
    with store.connect(write=True) as db:
        for table in tables[1:]:
            db.execute(f"UPDATE {table} SET expires_at=?", (cutoff,))
    client.app.state.professionals = {}
    client.app.state.offer_price = None
    for offset, expected in ((-1, 1), (0, 0)):
        monkeypatch.setattr(time, "time", lambda stamp=cutoff + offset: stamp)
        assert client.get("/api/catalog").status_code == 200
        with store.connect() as db:
            for table in tables:
                assert db.execute("SELECT COUNT(*) FROM " + table).fetchone()[0] == expected
            assert db.execute("PRAGMA foreign_key_check").fetchall() == []


def test_v15_reopen_expiry_and_no_billing_or_coaching_by_default(tmp_path: Path) -> None:
    path = tmp_path / "v14.sqlite"
    store = SqliteShapeStore(path, PEPPER)
    user = store.create_user("example", "Example", SECRET)
    with store.connect(write=True) as db:
        for table in ("coaching_checkins", "coaching_links", "coaching_invites", "shape_pilot_interest"):
            db.execute("DROP TABLE " + table)
        db.execute("PRAGMA user_version=14")
    store = SqliteShapeStore(path, PEPPER)
    now = int(time.time())
    with store.connect(write=True) as db:
        result = product_pilot.interest(db, user.id, "PUT", CHOICE, price=1299, now=now)
        end = result["response"]["expiresAt"]
        assert end == now + 28 * 86400
        assert product_pilot.interest(db, user.id, "GET", {}, price=None, now=end)["response"] is None
        product_pilot.prune(db, end)
        assert db.execute("SELECT * FROM shape_pilot_interest").fetchall() == []
    with SqliteShapeStore(path, PEPPER).connect() as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 15
        assert db.execute("SELECT id FROM users").fetchone()[0] == user.id
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    uid = user.id
    for bad in (
        "",
        "oops",
        "[]",
        '{"a":"training"}',
        json.dumps({uid: "both"}),
        '{"' + uid + '":"training","' + uid + '":"nutrition"}',
    ):
        assert product_pilot.professionals(bad) == {}
    for bad in ("", "-1", "0", "01", "R$ 20", "1000000"):
        assert product_pilot.price_cents(bad) is None
