"""Unit tests for the multi-user SQLite storage backend (SqliteShapeStore & auth)."""

from __future__ import annotations

import json
import os
import sqlite3
from datetime import date
from pathlib import Path

import pytest

from agent.miniapp import catalog_v1
from agent.storage.auth import (
    hash_secret,
    hash_session_token,
    normalize_slug,
    validate_slug,
    verify_secret,
)
from agent.storage.sqlite_store import (
    SCHEMA_VERSION,
    SqliteShapeStore,
    WriteReceipt,
    compute_work_metrics,
    format_prescription,
)

PEPPER = "unit-test-session-pepper-at-least-16-chars"


def test_packaged_taco_json_matches_miniapp():
    repo_root = Path(__file__).resolve().parents[3]
    miniapp_taco = repo_root / "apps" / "miniapp" / "data" / "foods.taco.json"
    agent_taco = repo_root / "services" / "agent" / "src" / "agent" / "data" / "foods.taco.json"
    assert agent_taco.is_file()
    assert agent_taco.read_bytes() == miniapp_taco.read_bytes()
    data = json.loads(agent_taco.read_text("utf-8"))
    assert len(data["foods"]) == 575


def test_auth_slug_and_scrypt_hashing():
    assert validate_slug("Luan_01")
    assert normalize_slug("  Luan-01 ") == "luan-01"
    for bad in ("", "a", "-abc", "_abc", "a" * 33, "bad slug", "luan@1"):
        assert not validate_slug(bad)
        with pytest.raises(ValueError):
            normalize_slug(bad)

    h1 = hash_secret("my-super-secret-code")
    h2 = hash_secret("my-super-secret-code")
    assert h1.startswith("scrypt$")
    assert h1 != h2  # random 16-byte salt per hash
    assert verify_secret("my-super-secret-code", h1)
    assert verify_secret("my-super-secret-code", h2)
    assert not verify_secret("wrong-code", h1)
    assert not verify_secret("my-super-secret-code", "scrypt$bad$format")

    t1 = hash_session_token("tok123", PEPPER)
    t2 = hash_session_token("tok123", PEPPER + "x")
    assert len(t1) == 64
    assert t1 != t2


def test_schema_wal_version_and_taco_seed(tmp_path):
    db_path = tmp_path / "shape.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    if os.name == "posix":
        assert db_path.stat().st_mode & 0o777 == 0o600
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        assert conn.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"
        assert conn.execute("SELECT COUNT(*) FROM taco_foods WHERE source = 'taco'").fetchone()[0] == 575
        total = conn.execute("SELECT COUNT(*) FROM taco_foods").fetchone()[0]
        assert total > 575  # plus the Shape BR rows (test_shape_br_foods.py)

    # Re-opening is idempotent and does not duplicate TACO rows
    SqliteShapeStore(db_path, PEPPER)
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM taco_foods").fetchone()[0] == total
    assert store.list_users() == []


def test_user_lifecycle_and_rate_limit_isolation(tmp_path):
    store = SqliteShapeStore(tmp_path / "shape.sqlite3", PEPPER)
    luan = store.create_user("luan", "Luan", "secret-luan-123456", now=1000)
    store.create_user("breno", "Breno", "secret-breno-123456", now=1001)
    assert len(luan.id) == 32
    assert [u.slug for u in store.list_users()] == ["luan", "breno"]

    # 8 failed logins for breno from IP A lock breno on IP A, but ALLOW luan from the SAME IP A (NAT-safe)
    for i in range(8):
        res = store.login("breno", "wrong", ip_key="198.51.100.1", now=2000 + i)
        assert not res.ok and not res.rate_limited

    blocked_breno_same_ip = store.login("breno", "secret-breno-123456", ip_key="198.51.100.1", now=2010)
    assert blocked_breno_same_ip.rate_limited and not blocked_breno_same_ip.ok

    ok_luan_same_ip = store.login("luan", "secret-luan-123456", ip_key="198.51.100.1", now=2010)
    assert ok_luan_same_ip.ok and ok_luan_same_ip.token is not None
    assert store.active_session(ok_luan_same_ip.token, now=2011) is not None

    # 8 more failed logins for breno from IP B hit the per-slug limit (16), locking breno even on IP C
    for i in range(8):
        res = store.login("breno", "wrong", ip_key="198.51.100.2", now=2011 + i)
        assert not res.ok and not res.rate_limited

    blocked_breno_ip_c = store.login("breno", "secret-breno-123456", ip_key="198.51.100.3", now=2020)
    assert blocked_breno_ip_c.rate_limited and not blocked_breno_ip_c.ok
    # Luan is still unaffected on IP C
    assert store.login("luan", "secret-luan-123456", ip_key="198.51.100.3", now=2020).ok

    # After 60s window expires, breno can log in again
    ok_breno = store.login("breno", "secret-breno-123456", ip_key="198.51.100.1", now=2080)
    assert ok_breno.ok and ok_breno.token is not None

    # Rotate secret revokes existing sessions
    store.rotate_user_secret("luan", "new-secret-luan-999", now=2090)
    assert store.active_session(ok_luan_same_ip.token, now=2091) is None
    assert not store.login("luan", "secret-luan-123456", ip_key="198.51.100.3", now=2092).ok
    rel = store.login("luan", "new-secret-luan-999", ip_key="198.51.100.3", now=2093)
    assert rel.ok and rel.token is not None

    # Deactivating user revokes sessions and blocks login
    store.set_user_active("breno", False, now=2100)
    assert store.active_session(ok_breno.token, now=2101) is None
    assert not store.login("breno", "secret-breno-123456", ip_key="198.51.100.4", now=2102).ok


def test_login_nat_no_cross_slug_lockout_after_45_failures(tmp_path):
    """45 failed logins across multiple slugs from the same NAT IP must never lock out another valid slug."""
    store = SqliteShapeStore(tmp_path / "nat.sqlite3", PEPPER)
    store.create_user("luan", "Luan", "secret-luan-123456", now=1000)

    shared_nat_ip = "203.0.113.55"
    # 9 other slugs × 5 failures each = 45 failures from the exact same IP within 60s
    for s_idx in range(9):
        other_slug = f"other{s_idx:02d}"
        for attempt in range(5):
            res = store.login(
                other_slug, "wrong-secret", ip_key=shared_nat_ip, now=3000 + s_idx * 5 + attempt
            )
            assert not res.ok and not res.rate_limited

    # Valid login for a different slug from the same NAT IP must succeed
    ok_luan = store.login("luan", "secret-luan-123456", ip_key=shared_nat_ip, now=3050)
    assert ok_luan.ok and not ok_luan.rate_limited and ok_luan.token is not None


def test_refuses_legacy_journal_database(tmp_path):
    from agent.workout_asgi import Journal

    legacy_path = tmp_path / "legacy-journal.sqlite3"
    Journal(legacy_path, "https://script.google.com/macros/s/legacy/exec")
    with pytest.raises(RuntimeError, match="legacy Journal"):
        SqliteShapeStore(legacy_path, PEPPER)

    # Also refuses any DB whose sessions table lacks user_id
    other_legacy = tmp_path / "legacy-sessions.sqlite3"
    with sqlite3.connect(other_legacy) as conn:
        conn.execute("CREATE TABLE sessions (token TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)")
    with pytest.raises(RuntimeError, match="user_id"):
        SqliteShapeStore(other_legacy, PEPPER)


def test_login_aborts_on_concurrent_secret_rotation_or_deactivation(tmp_path, monkeypatch):
    from agent.storage import sqlite_store as store_mod

    store = SqliteShapeStore(tmp_path / "race.sqlite3", PEPPER)
    luan = store.create_user("luan", "Luan", "secret-luan-initial", now=1000)
    breno = store.create_user("breno", "Breno", "secret-breno-initial", now=1001)
    real_verify = store_mod.verify_secret

    # Case 1: secret rotated concurrently right after scrypt verification succeeds
    def verify_then_rotate(secret: str, stored_hash: str) -> bool:
        ok = real_verify(secret, stored_hash)
        if ok:
            store.rotate_user_secret("luan", "secret-luan-rotated", now=2001)
        return ok

    monkeypatch.setattr(store_mod, "verify_secret", verify_then_rotate)
    res_rot = store.login("luan", "secret-luan-initial", ip_key="198.51.100.5", now=2000)
    assert not res_rot.ok and not res_rot.rate_limited and res_rot.token is None and res_rot.user is None
    with sqlite3.connect(store.path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM sessions WHERE user_id = ?", (luan.id,)).fetchone()[0] == 0

    # Case 2: user deactivated concurrently right after scrypt verification succeeds
    def verify_then_deactivate(secret: str, stored_hash: str) -> bool:
        ok = real_verify(secret, stored_hash)
        if ok:
            store.set_user_active("breno", False, now=2002)
        return ok

    monkeypatch.setattr(store_mod, "verify_secret", verify_then_deactivate)
    res_deact = store.login("breno", "secret-breno-initial", ip_key="198.51.100.5", now=2000)
    assert not res_deact.ok and not res_deact.rate_limited and res_deact.token is None
    with sqlite3.connect(store.path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM sessions WHERE user_id = ?", (breno.id,)).fetchone()[0] == 0


def test_add_meal_unit_conversions_all_base_units_and_household(tmp_path):
    store = SqliteShapeStore(tmp_path / "units.sqlite3", PEPPER)
    user = store.create_user("luan", "Luan", "secret-luan-123456")
    today = date(2026, 10, 20)
    today_s = today.isoformat()

    # base_unit = 'l' (1 l = 600 kcal, 30p, 48c, 32f)
    store.upsert_user_food(user.id, "Leite Integral Litro", "l", 1.0, 600, 30, 48, 32, "copo", 0.25)
    # base_unit = 'kg' (1 kg = 1200 kcal, 200p, 0c, 40f)
    store.upsert_user_food(user.id, "Frango Peito Quilo", "kg", 1.0, 1200, 200, 0, 40)
    # base_unit = 'ml' (200 ml = 100 kcal, 6p, 10c, 4f)
    store.upsert_user_food(user.id, "Iogurte Liquido", "ml", 200.0, 100, 6, 10, 4)
    # base_unit = 'g' with household measure (30g = 120 kcal, 24p, 3c, 1.5f; 1 scoop = 30g)
    store.upsert_user_food(user.id, "Whey Scoop", "g", 30.0, 120, 24, 3, 1.5, "scoop", 30.0)

    # 1 l of Leite (base 1 l) => factor 1.0 (600 kcal, NOT 600000!)
    # 500 ml of Leite (base 1 l) => factor 0.5 (300 kcal)
    # 1 copo of Leite (0.25 l) => factor 0.25 (150 kcal)
    # 1 kg of Frango (base 1 kg) => factor 1.0 (1200 kcal, NOT 1200000!)
    # 250 g of Frango (base 1 kg) => factor 0.25 (300 kcal)
    # 1 l of Iogurte (base 200 ml) => factor 5.0 (500 kcal)
    # 2 scoop of Whey (base 30 g, per_household 30) => factor 2.0 (240 kcal)
    # Incompatible family: 100 ml of Frango (base kg) => ignored (0 kcal)
    payload = {
        "date": today_s,
        "meal": "Almoço",
        "items": [
            {"food": "Leite Integral Litro", "qty": 1, "unit": "l"},
            {"food": "Leite Integral Litro", "qty": 500, "unit": "ml"},
            {"food": "Leite Integral Litro", "qty": 1, "unit": "copo"},
            {"food": "Frango Peito Quilo", "qty": 1, "unit": "kg"},
            {"food": "Frango Peito Quilo", "qty": 250, "unit": "g"},
            {"food": "Iogurte Liquido", "qty": 1, "unit": "l"},
            {"food": "Whey Scoop", "qty": 2, "unit": "scoop"},
            {"food": "Frango Peito Quilo", "qty": 100, "unit": "ml"},
        ],
    }
    assert store.add_meal(user.id, "9" * 32, "u-digest-1", payload, now=100) == WriteReceipt(
        "saved", True, replayed=False
    )
    cat = store.get_catalog(user.id, include_nutrition=True, today=today)
    # Total kcal = 600 + 300 + 150 + 1200 + 300 + 500 + 240 + 0 = 3290
    assert cat["day"]["k"] == 3290
    # Total protein = 30 + 15 + 7.5 + 200 + 50 + 30 + 48 + 0 = 380.5
    assert cat["day"]["p"] == 380.5


def test_add_meal_incompatible_unit_does_not_fallback_to_same_named_favorite(tmp_path):
    """When a food exists in user_foods or taco_foods with base_unit='g', an incompatible unit ('ml')
    must NOT fall back to a same-named food_favorites entry."""
    store = SqliteShapeStore(tmp_path / "no-fav-fallback.sqlite3", PEPPER)
    user = store.create_user("luan", "Luan", "secret-luan-123456")
    today = date(2026, 10, 20)
    today_s = today.isoformat()

    # Custom food in grams + same-named favorite with non-zero macros
    store.upsert_user_food(user.id, "Aveia Especial", "g", 100.0, 380, 14, 66, 7)
    store.upsert_food_favorite(
        user.id,
        "Aveia Especial",
        [],
        kcal=500,
        protein_g=30,
        carbs_g=60,
        fat_g=10,
    )
    # Also a favorite with the exact name of a TACO food (base_unit='g')
    store.upsert_food_favorite(
        user.id,
        "Arroz, tipo 1, cozido",
        [],
        kcal=999,
        protein_g=50,
        carbs_g=100,
        fat_g=20,
    )

    payload = {
        "date": today_s,
        "meal": "Café da manhã",
        "items": [
            {"food": "Aveia Especial", "qty": 100, "unit": "ml"},
            {"food": "Arroz, tipo 1, cozido", "qty": 100, "unit": "ml"},
        ],
    }
    receipt = store.add_meal(user.id, "e" * 32, "incompat-digest", payload, now=100)
    assert receipt == WriteReceipt("saved", True, replayed=False)

    dump = store.export_user_data(user.id)
    assert len(dump["meals"]) == 1
    assert dump["meals"][0]["kcal"] == 0.0
    assert dump["meals"][0]["protein_g"] == 0.0
    assert dump["meals"][0]["carbs_g"] == 0.0
    assert dump["meals"][0]["fat_g"] == 0.0


def test_prescription_and_work_metrics():
    assert format_prescription(2, 6, 10, 1, 120) == "2×6–10 RIR 1 · 120s"
    assert format_prescription(3, 8, 8, 0, 90, "Halter") == "3×8 RIR 0 · 90s · alt.: Halter"

    best_kg, best_e1rm, count = compute_work_metrics(
        [{"kg": 100, "reps": 6, "rir": 1}, {"kg": 90, "reps": 10, "rir": 0}]
    )
    assert count == 2
    assert best_kg == 100.0
    assert best_e1rm == 120.0  # max(100*(1+6/30)=120, 90*(1+10/30)=120)


def test_workouts_undo_idempotency_and_catalog(tmp_path):
    store = SqliteShapeStore(tmp_path / "shape.sqlite3", PEPPER)
    user = store.create_user("luan", "Luan", "secret-luan-123456")
    store.upsert_exercise(None, "Supino reto", "Peito")
    store.upsert_exercise(user.id, "Remada curvada", "Costas")
    store.replace_training_plan(
        user.id,
        "Upper/Lower",
        ["Upper", "Lower"],
        [
            {
                "session": "Upper",
                "exercise": "Supino reto",
                "group": "Peito",
                "work_sets": 2,
                "reps_min": 6,
                "reps_max": 10,
                "rir_max": 1,
                "rest_s": 120,
            }
        ],
    )

    sub1 = "a" * 32
    sub2 = "b" * 32
    wk1 = {
        "date": "2026-10-18",
        "session": "Upper",
        "complete": True,
        "exercises": [
            {
                "name": "Supino reto",
                "work": [{"kg": 80, "reps": 8, "rir": 1}, {"kg": 80, "reps": 7, "rir": 0}],
            }
        ],
    }
    wk2 = {
        "date": "2026-10-19",
        "session": "Lower",
        "complete": True,
        "exercises": [{"name": "Agachamento", "work": [{"kg": 100, "reps": 6, "rir": 1}]}],
    }

    assert store.get_workout_status(user.id, sub1) == "missing"
    assert store.upsert_workout(user.id, sub1, "digest1", wk1, now=100) == WriteReceipt(
        "saved", True, replayed=False
    )
    # Idempotent replay reports replayed=True atomically from transaction
    assert store.upsert_workout(user.id, sub1, "digest1", wk1, now=101) == WriteReceipt(
        "saved", True, replayed=True
    )
    # Conflict with different digest
    assert store.upsert_workout(user.id, sub1, "digest_other", wk1, now=102) == WriteReceipt(
        "saved", False, replayed=False
    )
    assert store.get_workout_status(user.id, sub1) == "saved"

    assert store.upsert_workout(user.id, sub2, "digest2", wk2, now=200) == WriteReceipt(
        "saved", True, replayed=False
    )

    # Cannot undo non-latest workout
    assert store.undo_workout(user.id, sub1, now=210) == "not_latest"
    # Can undo latest
    assert store.undo_workout(user.id, sub2, now=220) == "undone"
    assert store.get_workout_status(user.id, sub2) == "undone"
    # Idempotent undo
    assert store.undo_workout(user.id, sub2, now=221) == "undone"
    # Unknown submission
    assert store.undo_workout(user.id, "f" * 32, now=222) == "unavailable"

    cat = store.get_catalog(user.id, include_nutrition=False, today=date(2026, 10, 20))
    assert cat["next"] == "Lower"
    assert cat["plan"][0]["p"] == "2×6–10 RIR 1 · 120s"
    assert "80 kg × 8 (RIR 1)" in cat["plan"][0]["l"]
    assert cat["wk"] == [["Peito", 2]]
    assert cat["ws"] == [0, 0, 1, 0]

    hist = store.exercise_history(user.id, "supino reto", 5)
    assert hist is not None
    assert hist["name"] == "Supino reto"
    assert len(hist["sessions"]) == 1
    assert store.exercise_history(user.id, "Exercicio Inexistente", 5) is None


def test_nutrition_macros_water_set_delta_and_export(tmp_path):
    store = SqliteShapeStore(tmp_path / "shape.sqlite3", PEPPER)
    user = store.create_user("luan", "Luan", "secret-luan-123456")
    today = date(2026, 10, 20)
    today_s = today.isoformat()

    # Custom food + favorite
    store.upsert_user_food(
        user.id,
        "Whey Concentrado",
        "g",
        30,
        120,
        24,
        3,
        1.5,
        household_unit="scoop",
        per_household=30,
    )
    store.upsert_food_favorite(
        user.id,
        "Shake Padrão",
        [{"food": "Whey Concentrado", "qty": 1, "unit": "scoop"}],
        kcal=120,
        protein_g=24,
        carbs_g=3,
        fat_g=1.5,
    )

    # Meal combining TACO (Arroz, tipo 1, cozido: 128 kcal, 2.5p, 28.1c, 0.2f per 100g),
    # user_food (1 scoop = 30g -> 120 kcal, 24p, 3c, 1.5f), favorite (0.5 portion), and descriptive item
    meal_payload = {
        "date": today_s,
        "meal": "Almoço",
        "items": [
            {"food": "Arroz, tipo 1, cozido", "qty": 200, "unit": "g"},
            {"food": "Whey Concentrado", "qty": 1, "unit": "scoop"},
            {"favorite": "Shake Padrão", "portions": 0.5},
            {"description": "Salada verde"},
        ],
    }
    assert store.add_meal(user.id, "1" * 32, "mdigest1", meal_payload, now=100) == WriteReceipt(
        "saved", True, replayed=False
    )
    assert store.add_meal(user.id, "1" * 32, "mdigest1", meal_payload, now=101) == WriteReceipt(
        "saved", True, replayed=True
    )

    # Water: delta +0.5, set 2.0, delta +0.4 => 2.4 L
    assert store.upsert_water(user.id, "2" * 32, "wd1", {"date": today_s, "waterDeltaL": 0.5}, now=100) == (
        WriteReceipt("saved", True, replayed=False)
    )
    assert store.upsert_water(user.id, "2" * 32, "wd1", {"date": today_s, "waterDeltaL": 0.5}, now=100) == (
        WriteReceipt("saved", True, replayed=True)
    )
    assert store.upsert_water(user.id, "3" * 32, "wd2", {"date": today_s, "waterL": 2.0}, now=101) == (
        WriteReceipt("saved", True, replayed=False)
    )
    assert store.upsert_water(user.id, "4" * 32, "wd3", {"date": today_s, "waterDeltaL": 0.4}, now=102) == (
        WriteReceipt("saved", True, replayed=False)
    )

    cat = store.get_catalog(user.id, include_nutrition=True, today=today)
    # Expected kcal: 256 + 120 + 60 = 436; protein: 5 + 24 + 12 = 41
    assert cat["day"]["k"] == 436
    assert cat["day"]["p"] == 41
    assert cat["day"]["w"] == 2.4
    assert "fh" in cat and len(cat["fh"]) == 64
    assert "Whey Concentrado" in cat["foods"]
    assert "Shake Padrão" in cat["fav"]

    # Verify fh matches miniapp.catalog_v1 computed directly on TACO rows
    repo_root = Path(__file__).resolve().parents[3]
    taco = json.loads((repo_root / "apps" / "miniapp" / "data" / "foods.taco.json").read_text("utf-8"))
    ref_cat = catalog_v1(
        {
            "foods": [r[0] for r in taco["foods"]],
            "foodTable": [[r[0], "g", 100, r[1], r[2], r[3], r[4], None, None] for r in taco["foods"]],
        },
        inline_foods=True,
    )
    assert cat["fh"] == ref_cat["fh"]

    # Export excludes secret_hash and includes meals/water/foods
    dump = store.export_user_data(user.id)
    assert "secret_hash" not in json.dumps(dump)
    assert len(dump["meals"]) == 1
    assert len(dump["water_logs"]) == 3
    assert len(dump["user_foods"]) == 1
    assert len(dump["food_favorites"]) == 1
