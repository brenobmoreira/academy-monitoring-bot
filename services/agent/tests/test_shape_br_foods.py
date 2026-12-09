"""PR 1A (Bloco 1 Dieta): Shape BR catalog, migration v5 -> v6, meal fiber/snapshot/source."""

from __future__ import annotations

import gzip
import json
import sqlite3
import unicodedata
from datetime import date, datetime
from importlib.resources import files
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.storage.sqlite_store import (
    SCHEMA_VERSION,
    FoodValidationError,
    SqliteShapeStore,
    WriteReceipt,
    food_norm,
)

PEPPER = "shape-br-foods-test-pepper-0123456789"
ORIGIN = "https://shape.example.test"
LUAN_CODE = "luan-secret-code-1234567890"
TODAY = date(2026, 12, 8)
DAY = TODAY.isoformat()


def _data(name: str) -> dict:
    return json.loads(files("agent").joinpath(f"data/{name}").read_text("utf-8"))


def _fold(text: str) -> str:
    plain = "".join(c for c in unicodedata.normalize("NFD", text) if not unicodedata.combining(c))
    return " ".join(plain.lower().split())


TACO = _data("foods.taco.json")
SHAPE = _data("foods.shape-br.json")
TACO_NORMS = {food_norm(row[0]) for row in TACO["foods"]}


def _snapshot(db: sqlite3.Connection) -> list[tuple]:
    return db.execute(
        "SELECT id, name, name_norm, kcal, protein_g, carbs_g, fat_g, fiber_g, "
        "source, aliases, portions_json FROM taco_foods ORDER BY id"
    ).fetchall()


# ---- data file ----------------------------------------------------------------------------------


def test_shape_br_file_is_well_formed_and_never_shadows_taco() -> None:
    assert SHAPE["columns"] == [
        "name",
        "kcal",
        "protein",
        "carbs",
        "fat",
        "fiber",
        "source",
        "aliases",
        "portions",
    ]
    norms = [food_norm(row[0]) for row in SHAPE["foods"]]
    assert len(norms) == len(set(norms))
    assert not set(norms) & TACO_NORMS  # new rows only; TACO rows are extended, not duplicated
    for row in SHAPE["foods"]:
        assert row[6] in {"taco", "usda", "shape"}
        assert all(isinstance(v, (int, float)) and v >= 0 for v in row[1:6]), row[0]
    extend_norms = [food_norm(row[0]) for row in SHAPE["extend"]["foods"]]
    assert len(extend_norms) == len(set(extend_norms))
    assert set(extend_norms) <= TACO_NORMS
    for row in SHAPE["foods"] + [[r[0], 0, 0, 0, 0, 0, "taco", r[1], r[2]] for r in SHAPE["extend"]["foods"]]:
        for alias in row[7].split("|") if row[7] else []:
            assert alias == _fold(alias), (row[0], alias)  # stored already folded
        for label, grams in row[8]:
            assert isinstance(label, str) and 0 < len(label) <= 40
            assert 0 < grams <= 2000


def test_shape_br_usda_items_are_listed_in_sources() -> None:
    sources = files("agent").joinpath("data/foods.shape-br.SOURCES.md").read_text("utf-8")
    for row in SHAPE["foods"]:
        assert f"| {row[0]} | `{row[6]}` |" in sources, row[0]
    whey = next(r for r in SHAPE["foods"] if r[0].startswith("Whey protein"))
    assert ["1 scoop", 30] in whey[8]
    creatine = next(r for r in SHAPE["foods"] if r[0].startswith("Creatina"))
    assert creatine[1:6] == [0, 0, 0, 0, 0]


# ---- loader -------------------------------------------------------------------------------------


def test_shape_br_load_adds_rows_without_duplicating_taco_and_is_idempotent(tmp_path: Path) -> None:
    path = tmp_path / "shape.sqlite3"
    store = SqliteShapeStore(path, PEPPER)
    with store.connect() as db:
        first = _snapshot(db)
        count = db.execute("SELECT COUNT(*) FROM taco_foods").fetchone()[0]
        assert count == len(TACO["foods"]) + len(SHAPE["foods"])
        assert db.execute("SELECT COUNT(*) FROM taco_foods WHERE source = 'taco'").fetchone()[0] == len(
            TACO["foods"]
        )
        pao = db.execute(
            "SELECT kcal, protein_g, aliases, portions_json, source FROM taco_foods WHERE name = ?",
            ("Pão, trigo, francês",),
        ).fetchone()
    taco_pao = next(r for r in TACO["foods"] if r[0] == "Pão, trigo, francês")
    assert (pao["kcal"], pao["protein_g"]) == (taco_pao[1], taco_pao[2])  # macros untouched
    assert pao["source"] == "taco"
    assert "pao frances" in pao["aliases"].split("|")
    assert json.loads(pao["portions_json"]) == [{"label": "1 unidade", "g": 50}]

    # Re-opening (and a stale alias on a TACO row) converges to the same rows.
    with store.connect(write=True) as db:
        db.execute("UPDATE taco_foods SET aliases = '' WHERE name = ?", ("Pão, trigo, francês",))
    SqliteShapeStore(path, PEPPER)
    SqliteShapeStore(path, PEPPER)
    with store.connect() as db:
        assert _snapshot(db) == first


# ---- migration v5 -> v6 ---------------------------------------------------------------------------


def _downgrade_to_v5(path: Path) -> None:
    """Turns a fresh v6 database back into the v5 layout (no Shape BR rows, no new columns)."""
    conn = sqlite3.connect(path)
    conn.execute("DELETE FROM taco_foods WHERE source != 'taco'")
    for col in ("source", "aliases", "portions_json"):
        conn.execute(f"ALTER TABLE taco_foods DROP COLUMN {col}")
    for col in ("fiber_g", "source"):
        conn.execute(f"ALTER TABLE meal_logs DROP COLUMN {col}")
    conn.execute("PRAGMA user_version = 5")
    conn.commit()
    conn.close()


def test_migration_from_v5_keeps_meals_and_totals(tmp_path: Path) -> None:
    path = tmp_path / "v5.sqlite3"
    store = SqliteShapeStore(path, PEPPER)
    user = store.create_user("luan", "Luan", LUAN_CODE)
    _downgrade_to_v5(path)

    # Meals exactly as a v5 server stored them: no snapshot, no fiber, no source.
    conn = sqlite3.connect(path)
    legacy_items = [{"food": "Arroz, tipo 1, cozido", "qty": 150, "unit": "g"}, {"description": "pastel"}]
    for i, (meal, kcal) in enumerate((("Almoço", 192.0), ("Jantar", 410.5))):
        conn.execute(
            "INSERT INTO meal_logs (user_id, submission_id, meal_date, meal_name, items_json, "
            "kcal, protein_g, carbs_g, fat_g, created_at) VALUES (?, ?, ?, ?, ?, ?, 10, 20, 5, ?)",
            (user.id, f"{i:032x}", DAY, meal, json.dumps(legacy_items, ensure_ascii=False), kcal, 100 + i),
        )
    conn.commit()
    before = conn.execute("SELECT * FROM meal_logs ORDER BY id").fetchall()
    taco_before = conn.execute(
        "SELECT id, name, kcal, protein_g, carbs_g, fat_g, fiber_g FROM taco_foods ORDER BY id"
    ).fetchall()
    conn.close()

    migrated = SqliteShapeStore(path, PEPPER)
    with migrated.connect() as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 10
        rows = db.execute(
            "SELECT id, user_id, submission_id, meal_date, meal_name, items_json, kcal, protein_g, carbs_g, "
            "fat_g, created_at, fiber_g, source FROM meal_logs ORDER BY id"
        ).fetchall()
        assert [tuple(r)[:11] for r in rows] == [tuple(r) for r in before]
        assert {(r["fiber_g"], r["source"]) for r in rows} == {(0, "manual")}
        taco_after = db.execute(
            "SELECT id, name, kcal, protein_g, carbs_g, fat_g, fiber_g FROM taco_foods "
            "WHERE source = 'taco' ORDER BY id"
        ).fetchall()
        assert [tuple(r) for r in taco_after] == [tuple(r) for r in taco_before]
        assert db.execute("SELECT COUNT(*) FROM taco_foods WHERE source != 'taco'").fetchone()[0] == len(
            SHAPE["foods"]
        )

    summary = migrated.get_day_summary(user.id, DAY, today=TODAY)
    assert summary["meals"]["totals"]["kcal"] == 602.5
    assert [m["kcal"] for m in summary["meals"]["entries"]] == [192, 410.5]
    assert summary["meals"]["entries"][0]["items"] == legacy_items  # old rows read back unchanged
    catalog = migrated.get_catalog(user.id, include_nutrition=True, today=TODAY)
    assert catalog["day"]["k"] == 602.5
    assert catalog["day"]["p"] == 20

    # Opening again is a no-op.
    SqliteShapeStore(path, PEPPER)
    with migrated.connect() as db:
        assert db.execute("SELECT COUNT(*) FROM meal_logs").fetchone()[0] == 2


# ---- add_meal -----------------------------------------------------------------------------------


def test_add_meal_persists_fiber_snapshot_and_source(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "meal.sqlite3", PEPPER)
    user = store.create_user("luan", "Luan", LUAN_CODE)
    store.upsert_user_food(user.id, "Whey da casa", "g", 30.0, 120, 24, 3, 1.5, "scoop", 30.0)
    with store.connect() as db:
        rice_id = db.execute("SELECT id FROM taco_foods WHERE name = 'Arroz, tipo 1, cozido'").fetchone()[0]
        whey_id = db.execute("SELECT id FROM user_foods WHERE name = 'Whey da casa'").fetchone()[0]
    payload = {
        "date": DAY,
        "meal": "Almoço",
        "source": "voice",
        "items": [
            {"food": "Arroz, tipo 1, cozido", "qty": 150, "unit": "g"},  # 128 kcal, 1.6 g fiber /100 g
            {"food": "Whey da casa", "qty": 1, "unit": "scoop"},
            {"description": "molho"},
        ],
    }
    assert store.add_meal(user.id, "a" * 32, "d1", payload, now=100) == WriteReceipt(
        "saved", True, replayed=False
    )
    with store.connect() as db:
        row = db.execute("SELECT items_json, kcal, fiber_g, source FROM meal_logs").fetchone()
    assert row["source"] == "voice"
    assert row["fiber_g"] == 2.4
    assert row["kcal"] == 312
    items = json.loads(row["items_json"])
    assert items[0] == {
        "food": "Arroz, tipo 1, cozido",
        "qty": 150,
        "unit": "g",
        "kcal": 192,
        "protein_g": 3.75,
        "carbs_g": 42.15,
        "fat_g": 0.3,
        "fiber_g": 2.4,
        "grams": 150,
        "foodId": f"t{rice_id}",
    }
    assert items[1]["foodId"] == f"c{whey_id}"
    assert items[1]["grams"] == 30
    assert items[1]["kcal"] == 120
    assert items[2] == {"description": "molho"}  # no calculation, no snapshot

    # Default source is manual; anything else is refused.
    store.add_meal(user.id, "b" * 32, "d2", {"date": DAY, "meal": "Jantar", "items": [{"description": "x"}]})
    with store.connect() as db:
        row = db.execute("SELECT source FROM meal_logs WHERE submission_id = ?", ("b" * 32,)).fetchone()
    assert row["source"] == "manual"
    with pytest.raises(FoodValidationError):
        store.add_meal(user.id, "c" * 32, "d3", {"date": DAY, "meal": "Ceia", "source": "fax", "items": []})


def test_snapshot_does_not_change_totals_of_new_meals(tmp_path: Path) -> None:
    """A meal saved now totals the same as the old (pre-snapshot) arithmetic: sum of the rows."""
    store = SqliteShapeStore(tmp_path / "tot.sqlite3", PEPPER)
    user = store.create_user("luan", "Luan", LUAN_CODE)
    items = [
        {"food": "Feijão, carioca, cozido", "qty": 85, "unit": "g"},
        {"food": "Whey protein, concentrado, pó", "qty": 30, "unit": "g"},
    ]
    store.add_meal(user.id, "d" * 32, "d", {"date": DAY, "meal": "Almoço", "items": items}, now=1)
    summary = store.get_day_summary(user.id, DAY, today=TODAY)
    meal = summary["meals"]["entries"][0]
    snap_kcal = sum(i["kcal"] for i in meal["items"])
    assert meal["kcal"] == pytest.approx(snap_kcal, abs=0.02)
    assert meal["items"][1]["foodId"].startswith("t")


# ---- HTTP: catalog, meals, capabilities ---------------------------------------------------------


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    db_path = tmp_path / "http.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    store.create_user("luan", "Luan", LUAN_CODE, timezone="America/Sao_Paulo")
    for key, value in {
        "SHAPE_BACKEND": "sqlite",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_SQLITE_DB": str(db_path),
        "SHAPE_SESSION_PEPPER": PEPPER,
    }.items():
        monkeypatch.setenv(key, value)
    with TestClient(workout_asgi.app, base_url=ORIGIN) as c:
        resp = c.post("/api/session", json={"user": "luan", "code": LUAN_CODE}, headers={"Origin": ORIGIN})
        assert resp.status_code == 200
        account = c.get("/api/catalog").json()["account"]
        c.headers.update({"Origin": ORIGIN, "X-Shape-Account": account})
        yield c, store


def test_catalog_includes_aliases_and_portions_under_size_budget(client) -> None:
    c, _store = client
    resp = c.get("/api/catalog?include=nutrition")
    assert resp.status_code == 200
    catalog = resp.json()["catalog"]
    foods = catalog["foods"]
    fx = {foods[i]: (aliases, portions) for i, aliases, portions in catalog["fx"]}
    assert "cacetinho" in fx["Pão, trigo, francês"][0].split("|")
    assert fx["Pão, trigo, francês"][1] == [["1 unidade", 50]]
    assert fx["Whey protein, concentrado, pó"][1][0] == ["1 scoop", 30]
    assert "Creatina monoidratada" in foods
    # Workout-only catalog stays without nutrition extras.
    assert "fx" not in c.get("/api/catalog").json()["catalog"]
    body = json.dumps(resp.json(), ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    gz = len(gzip.compress(body, compresslevel=6))
    print(f"catalog include=nutrition: {len(body)} B raw, {gz} B gzip")
    assert gz < 120 * 1024


def test_meal_source_is_validated_and_passed_through(client) -> None:
    c, store = client

    # Dates are validated against the user's real today.
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date().isoformat()

    def post(sid: str, **extra):
        item = {"food": "Arroz, tipo 1, cozido", "qty": 100, "unit": "g"}
        args = {"date": today, "meal": "Almoço", "items": [item], **extra}
        return c.post("/api/meals", json={"v": 1, "t": "food", "id": sid, "args": args})

    assert post("1" * 32, source="voice").json()["status"] == "saved"
    assert post("2" * 32).json()["status"] == "saved"
    bad = post("3" * 32, source="telepathy")
    assert bad.status_code == 422
    with store.connect() as db:
        got = dict(db.execute("SELECT submission_id, source FROM meal_logs").fetchall())
    assert got == {"1" * 32: "voice", "2" * 32: "manual"}


def test_capabilities_flags_food_portions_on_sqlite(client) -> None:
    c, _store = client
    assert c.get("/api/capabilities").json()["features"]["foodPortions"] is True


def test_export_includes_meal_fiber_and_source(tmp_path: Path) -> None:
    store = SqliteShapeStore(tmp_path / "export.sqlite3", PEPPER)
    user = store.create_user("luan", "Luan", LUAN_CODE)
    rice = [{"food": "Arroz, tipo 1, cozido", "qty": 150, "unit": "g"}]
    store.add_meal(
        user.id, "a" * 32, "d1", {"date": DAY, "meal": "Almoço", "source": "voice", "items": rice}, now=1
    )
    store.add_meal(
        user.id, "b" * 32, "d2", {"date": DAY, "meal": "Jantar", "items": [{"description": "x"}]}, now=2
    )
    meals = {m["submission_id"]: m for m in store.export_user_data(user.id)["meals"]}
    assert (meals["a" * 32]["fiber_g"], meals["a" * 32]["source"]) == (2.4, "voice")
    assert (meals["b" * 32]["fiber_g"], meals["b" * 32]["source"]) == (0, "manual")
