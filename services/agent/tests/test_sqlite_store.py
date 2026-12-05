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
        assert conn.execute("SELECT COUNT(*) FROM taco_foods").fetchone()[0] == 575

    # Re-opening is idempotent and does not duplicate TACO rows
    SqliteShapeStore(db_path, PEPPER)
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM taco_foods").fetchone()[0] == 575
    assert store.list_users() == []


def test_user_lifecycle_and_rate_limit_isolation(tmp_path):
    store = SqliteShapeStore(tmp_path / "shape.sqlite3", PEPPER)
    luan = store.create_user("luan", "Luan", "secret-luan-123456", now=1000)
    store.create_user("breno", "Breno", "secret-breno-123456", now=1001)
    assert len(luan.id) == 32
    assert [u.slug for u in store.list_users()] == ["luan", "breno"]

    # 8 failed logins for luan from IP A lock luan (even from IP B), but NOT breno from IP B
    for i in range(8):
        res = store.login("luan", "wrong", ip_key="198.51.100.1", now=2000 + i)
        assert not res.ok and not res.rate_limited

    blocked_luan = store.login("luan", "secret-luan-123456", ip_key="198.51.100.2", now=2010)
    assert blocked_luan.rate_limited and not blocked_luan.ok

    ok_breno = store.login("breno", "secret-breno-123456", ip_key="198.51.100.2", now=2010)
    assert ok_breno.ok and ok_breno.token is not None
    assert store.active_session(ok_breno.token, now=2011) is not None

    # After 60s window expires, luan can log in
    ok_luan = store.login("luan", "secret-luan-123456", ip_key="198.51.100.1", now=2070)
    assert ok_luan.ok and ok_luan.token is not None

    # Rotate secret revokes existing sessions
    store.rotate_user_secret("luan", "new-secret-luan-999", now=2080)
    assert store.active_session(ok_luan.token, now=2081) is None
    assert not store.login("luan", "secret-luan-123456", ip_key="198.51.100.3", now=2082).ok
    rel = store.login("luan", "new-secret-luan-999", ip_key="198.51.100.3", now=2083)
    assert rel.ok and rel.token is not None

    # Deactivating user revokes sessions and blocks login
    store.set_user_active("breno", False, now=2090)
    assert store.active_session(ok_breno.token, now=2091) is None
    assert not store.login("breno", "secret-breno-123456", ip_key="198.51.100.4", now=2092).ok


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
    assert store.upsert_workout(user.id, sub1, "digest1", wk1, now=100) == ("saved", True)
    # Idempotent replay
    assert store.upsert_workout(user.id, sub1, "digest1", wk1, now=101) == ("saved", True)
    # Conflict with different digest
    assert store.upsert_workout(user.id, sub1, "digest_other", wk1, now=102) == ("saved", False)
    assert store.get_workout_status(user.id, sub1) == "saved"

    assert store.upsert_workout(user.id, sub2, "digest2", wk2, now=200) == ("saved", True)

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
    assert store.add_meal(user.id, "1" * 32, "mdigest1", meal_payload, now=100) == ("saved", True)

    # Water: delta +0.5, set 2.0, delta +0.4 => 2.4 L
    assert store.upsert_water(user.id, "2" * 32, "wd1", {"date": today_s, "waterDeltaL": 0.5}, now=100) == (
        "saved",
        True,
    )
    assert store.upsert_water(user.id, "3" * 32, "wd2", {"date": today_s, "waterL": 2.0}, now=101) == (
        "saved",
        True,
    )
    assert store.upsert_water(user.id, "4" * 32, "wd3", {"date": today_s, "waterDeltaL": 0.4}, now=102) == (
        "saved",
        True,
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
