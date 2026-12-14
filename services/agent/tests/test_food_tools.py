"""SQLite-only food tools. All accounts and labels are synthetic."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.storage.sqlite_store import FoodValidationError, SqliteShapeStore

ORIGIN = "https://shape.example.test"
PEPPER = "synthetic-food-test-pepper-2026"
SECRET = "synthetic-food-login-2026"
CUSTOM = "/api/foods/custom"
FAVORITES = "/api/foods/favorites"
NUTRITION = "/api/catalog?include=nutrition"
FOOD = {
    "name": "Mix de teste",
    "baseUnit": "g",
    "baseQty": 100,
    "kcal": 240,
    "protein": 12,
    "carbs": 36,
    "fat": 5,
    "fiber": 8,
    "altUnit": "scoop",
    "altUnitQty": 25,
}
ITEMS = [{"food": FOOD["name"], "qty": 150, "unit": "g"}, {"food": FOOD["name"], "qty": 2, "unit": "scoop"}]
RECIPE = {"name": "Massa de teste", "items": ITEMS, "servings": 4}
UPC = "036000291452"
GTIN = "00036000291452"


def _login(client: TestClient, slug: str) -> str:
    client.headers.pop("X-Shape-Account", None)
    assert client.post("/api/session", json={"user": slug, "code": SECRET}).status_code == 200
    account = client.get("/api/catalog").json()["account"]
    client.headers["X-Shape-Account"] = account
    return account


@pytest.fixture
def api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[tuple[TestClient, SqliteShapeStore]]:
    store = SqliteShapeStore(tmp_path / "foods.sqlite3", PEPPER)
    store.create_user("alfa", "Alfa", SECRET)
    monkeypatch.setenv("SHAPE_BACKEND", "sqlite")
    monkeypatch.setenv("SHAPE_PILOT_ORIGIN", ORIGIN)
    monkeypatch.setenv("SHAPE_SQLITE_DB", str(store.path))
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    monkeypatch.delenv("SHAPE_VAPID_PRIVATE_KEY", raising=False)
    with TestClient(workout_asgi.app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        _login(client, "alfa")
        yield client, store


def _reject(client: TestClient, url: str, body: dict[str, Any], path: str) -> None:
    response = client.post(url, json=body)
    assert response.status_code == 422, response.text
    assert response.json()["code"] == ("invalid_food" if url == CUSTOM else "invalid_favorite")
    assert any(error["path"] == path and error["message"] for error in response.json()["errors"])


def _meal(client: TestClient, sid: str, item: dict[str, Any]) -> None:
    day = datetime.now(ZoneInfo("America/Sao_Paulo")).date().isoformat()
    args = {"date": day, "meal": "Almoço", "items": [item]}
    result = client.post("/api/meals", json={"v": 1, "t": "food", "id": sid * 32, "args": args})
    assert result.json()["status"] == "saved"


def test_barcode_formats_and_removal(api) -> None:
    client, store = api
    assert client.get("/api/capabilities").json()["features"]["foodTools"] is True
    assert "foodBarcodes" not in client.get(NUTRITION).json()["catalog"]
    for value in [
        True,
        36000291452,
        123.0,
        [],
        {},
        "00000000",
        "1234567",
        "96385075",
        "９６３８５０７４",
        "03600029145X",
        "1234567890",
        "------",
        "036000291452000",
    ]:
        _reject(client, CUSTOM, {**FOOD, "barcode": value}, "barcode")
    assert client.get(CUSTOM).json()["foods"] == []
    for value, canonical, clear in [
        ("9638-5074", "00000096385074", ""),
        (" 036 000-291452 ", GTIN, None),
        ("4006381333931", "04006381333931", ""),
        ("10012345000017", "10012345000017", None),
    ]:
        result = client.post(CUSTOM, json={**FOOD, "barcode": value})
        assert result.status_code in (200, 201), result.text
        assert result.json()["food"]["barcode"] == canonical
        legacy = client.post(CUSTOM, json={**FOOD, "kcal": 88})
        assert legacy.json()["food"]["barcode"] == canonical
        assert client.get(CUSTOM).json()["foods"] == [legacy.json()["food"]]
        assert client.get(NUTRITION).json()["catalog"]["foodBarcodes"] == {canonical: FOOD["name"]}
        assert "foodBarcodes" not in client.get("/api/catalog").json()["catalog"]
        removed = client.post(CUSTOM, json={**FOOD, "barcode": clear})
        assert "barcode" not in removed.json()["food"]
        assert "foodBarcodes" not in client.get(NUTRITION).json()["catalog"]
    with store.connect() as db:
        assert db.execute("SELECT barcode FROM user_foods").fetchone()[0] is None


def test_collisions_and_account_switch(api) -> None:
    client, store = api
    first = client.headers["X-Shape-Account"]
    created = client.post(CUSTOM, json={**FOOD, "barcode": UPC})
    assert created.status_code == 201
    _reject(client, CUSTOM, {**FOOD, "barcode": GTIN, "name": "Outro"}, "barcode")
    _reject(client, CUSTOM, {**FOOD, "barcode": "96385074", "name": "MIX  de teste"}, "barcode")
    _reject(client, CUSTOM, {**FOOD, "barcode": "96385074", "name": "Arroz, tipo 1, cozido"}, "name")
    assert client.get(CUSTOM).json()["foods"] == [created.json()["food"]]
    assert client.post(FAVORITES, json=RECIPE).status_code == 201

    store.create_user("beta", "Beta", SECRET)
    _login(client, "beta")
    assert client.get(NUTRITION, headers={"X-Shape-Account": first}).status_code == 409
    assert "foodBarcodes" not in client.get(NUTRITION).json()["catalog"]
    assert "recipeMacros" not in client.get(NUTRITION).json()["catalog"]
    assert client.get(CUSTOM).json() == {"foods": [], "favorites": []}
    _reject(client, FAVORITES, RECIPE, "items[0].food")
    assert client.post(CUSTOM, json={**FOOD, "name": "Beta", "barcode": GTIN}).status_code == 201
    response = client.get(NUTRITION)
    assert response.headers["cache-control"] == "no-store"
    assert response.json()["catalog"]["foodBarcodes"] == {GTIN: "Beta"}
    _login(client, "alfa")
    assert client.get(NUTRITION).json()["catalog"]["foodBarcodes"] == {GTIN: FOOD["name"]}
    assert client.delete(f"{CUSTOM}/{created.json()['food']['id']}").status_code == 200
    assert "foodBarcodes" not in client.get(NUTRITION).json()["catalog"]


def test_recipe_preview_consumption_and_legacy_writers(api) -> None:
    client, store = api
    user = client.headers["X-Shape-Account"]
    assert client.post(CUSTOM, json={**FOOD, "barcode": UPC}).status_code == 201
    for value in (0, -1, 101, 1.5, 2.0, "2", True, None):
        _reject(client, FAVORITES, {**RECIPE, "servings": value}, "servings")
    for name in (FOOD["name"], "Arroz, tipo 1, cozido"):
        _reject(client, FAVORITES, {**RECIPE, "name": name}, "name")
    saved = client.post(FAVORITES, json=RECIPE)
    assert saved.status_code == 201
    recipe = saved.json()["favorite"]
    assert recipe == {
        **RECIPE,
        "id": recipe["id"],
        "perServing": {"kcal": 120, "protein": 6, "carbs": 18, "fat": 2.5, "fiber": 4},
    }
    _reject(client, CUSTOM, {**FOOD, "name": recipe["name"]}, "name")
    _reject(client, FAVORITES, {"name": recipe["name"], "items": ITEMS[:1]}, "servings")
    assert store.upsert_food_favorite(user, recipe["name"], [], kcal=88) == recipe["id"]
    with pytest.raises(FoodValidationError):
        store.upsert_user_food(user, recipe["name"], "g", 100, 10, 0, 0, 0)
    store.upsert_user_food(user, str(FOOD["name"]), "g", 100, 123, 0, 0, 0)
    listing = client.get(CUSTOM).json()
    assert listing["foods"][0]["barcode"] == GTIN
    assert listing["favorites"] == [recipe]
    export = store.export_user_data(user)
    assert export["user_foods"][0]["barcode"] == GTIN
    assert export["food_favorites"][0]["servings"] == recipe["servings"]
    assert export["food_favorites"][0]["fiber_g"] == recipe["perServing"]["fiber"] * recipe["servings"]
    assert client.get(NUTRITION).json()["catalog"]["recipeMacros"] == {recipe["name"]: recipe["perServing"]}
    assert "recipeMacros" not in client.get("/api/catalog").json()["catalog"]
    _meal(client, "a", {"favorite": "MASSA  de teste", "portions": 0.5})
    _meal(client, "b", {"food": recipe["name"], "qty": 1.5})
    with store.connect() as db:
        rows = db.execute("SELECT * FROM meal_logs ORDER BY id").fetchall()
    keys = ("kcal", "protein_g", "carbs_g", "fat_g", "fiber_g")
    for row, expected in zip(rows, [(60, 3, 9, 1.25, 2), (180, 9, 27, 3.75, 6)], strict=True):
        item = json.loads(row["items_json"])[0]
        assert tuple(row[key] for key in keys) == tuple(item[key] for key in keys) == expected


def test_zero_kcal_and_fractional_yield(api) -> None:
    client, store = api
    zero = {**FOOD, "kcal": 0, "protein": 0, "carbs": 0, "fat": 0, "fiber": 0}
    assert client.post(CUSTOM, json=zero).status_code == 201
    created = client.post(FAVORITES, json={**RECIPE, "servings": 1})
    assert created.status_code == 201
    assert set(created.json()["favorite"]["perServing"].values()) == {0}
    assert client.post(CUSTOM, json={**zero, "fiber": 1}).status_code == 200
    _meal(client, "a", {"favorite": RECIPE["name"]})
    updated = client.post(FAVORITES, json={**RECIPE, "servings": 100})
    assert updated.status_code == 200
    assert updated.json()["favorite"]["perServing"]["fiber"] == 0.02
    updated = client.post(FAVORITES, json={**RECIPE, "servings": 3})
    assert updated.json()["favorite"]["perServing"]["fiber"] == pytest.approx(2 / 3)
    _meal(client, "b", {"favorite": RECIPE["name"], "portions": 3})
    combo = {"name": "Combo", "items": ITEMS}
    favorite = client.post(FAVORITES, json=combo).json()["favorite"]
    assert favorite == {"id": favorite["id"], **combo}
    _meal(client, "c", {"favorite": "Combo", "portions": 0.5})
    with store.connect() as db:
        rows = db.execute("SELECT kcal, fiber_g FROM meal_logs ORDER BY id").fetchall()
    assert [tuple(r) for r in rows] == [(0, 0), (0, 2), (0, 1)]


def test_explicit_food_intent_does_not_overwrite_or_duplicate(api) -> None:
    client, _ = api
    for path, key, original in ((CUSTOM, "food", FOOD), (FAVORITES, "favorite", RECIPE)):
        new = {**original, "expectedId": 0}
        created = client.post(path, json=new)
        assert created.status_code == 201
        identifier = created.json()[key]["id"]
        name = original["name"]
        assert isinstance(name, str)
        _reject(client, path, {**new, "name": "  " + name.upper()}, "expectedId")
        for wrong in (None, -1, "0", True, 0.0, identifier + 7):
            _reject(client, path, {**new, "expectedId": wrong}, "expectedId")
        edit = {**original, "expectedId": identifier}
        _reject(client, path, {**edit, "name": "Outro nome"}, "expectedId")
        response = client.post(path, json=edit)
        assert response.status_code == 200
        assert response.json()[key]["id"] == identifier


def test_v13_migration_and_reopen(tmp_path: Path) -> None:
    path = tmp_path / "migration.sqlite3"
    store = SqliteShapeStore(path, PEPPER)
    user = store.create_user("alfa", "Alfa", SECRET).id
    store.upsert_user_food(user, "Antigo", "g", 100, 44, 1, 2, 3)
    items = [{"food": "Antigo", "qty": 50}]
    fav_id = store.upsert_food_favorite(user, "Combo", items)
    store.add_meal(user, "a" * 32, "digest", {"date": "2026-01-01", "meal": "Ceia", "items": items})
    # Restore the actual v13 layout, including the absence of the new unique index.
    with store.connect(write=True) as db:
        db.execute("DROP INDEX idx_user_foods_barcode")
        db.execute("ALTER TABLE user_foods DROP COLUMN barcode")
        db.execute("ALTER TABLE food_favorites DROP COLUMN servings")
        db.execute("ALTER TABLE food_favorites DROP COLUMN fiber_g")
        db.execute("PRAGMA user_version = 13")
        tables = set(db.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall())
        before = [
            dict(db.execute(f"SELECT * FROM {t}").fetchone())
            for t in ("user_foods", "food_favorites", "meal_logs")
        ]
    store = SqliteShapeStore(path, PEPPER)
    assert store.list_custom_foods_and_favorites(user)["favorites"] == [
        {"name": "Combo", "id": fav_id, "items": items}
    ]
    store.save_custom_food(user, {**FOOD, "barcode": UPC})
    _, recipe = store.save_food_favorite(user, RECIPE)
    reopened = SqliteShapeStore(path, PEPPER)
    listing = reopened.list_custom_foods_and_favorites(user)
    assert listing["favorites"][1] == recipe
    assert listing["foods"][1]["barcode"] == GTIN
    assert "barcode" not in listing["foods"][0]
    with reopened.connect() as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == 15
        assert tables == set(db.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall())
        for table, old in zip(("user_foods", "food_favorites", "meal_logs"), before, strict=True):
            row = db.execute(f"SELECT * FROM {table} WHERE id = ?", (old["id"],)).fetchone()
            assert {k: row[k] for k in old} == old
        assert reopened._resolve_favorite_macros(db, user, "Combo", 0.5) == (11, 0.25, 0.5, 0.75, 0)
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
