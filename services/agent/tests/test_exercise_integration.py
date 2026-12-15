"""PR 2A, part 2: v7 migration, name matching, catalog API, voice and the weekly muscle map."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.storage.exercise_match import EQUIPMENT, ExerciseEntry, match_name
from agent.storage.sqlite_store import SCHEMA_VERSION, SqliteShapeStore, _load_exercise_catalog
from agent.voice_parser import build_messages, load_workout_context, sanitize_workout

PEPPER = "unit-test-session-pepper-0123456789"
ORIGIN = "https://shape.example.test"
CODE = "luan-secret-code-0123456789"
TODAY = date(2026, 12, 8)
V7_COLUMNS = ("slug", "aliases", "muscle_secondary", "equipment", "source")
CATALOG_SIZE = len(_load_exercise_catalog())


def _store(path: Path) -> tuple[SqliteShapeStore, str]:
    store = SqliteShapeStore(path, PEPPER)
    return store, store.create_user("luan", "Luan", CODE).id


def _workout(store: SqliteShapeStore, user_id: str, n: int, name: str, sets: int = 2) -> None:
    payload = {
        "date": TODAY.isoformat(),
        "session": "Treino A",
        "complete": True,
        "exercises": [{"name": name, "work": [{"kg": 80, "reps": 8}] * sets}],
    }
    assert store.upsert_workout(user_id, f"{n:032x}", f"d{n}", payload, now=1000 + n).status == "saved"


def _downgrade_to_v6(path: Path) -> None:
    """Turn a fresh database back into the v6 shape, without any packaged exercise."""
    with sqlite3.connect(path) as db:
        db.execute("DELETE FROM exercises_catalog WHERE source = 'shape'")
        db.execute("DROP INDEX idx_exercises_global_slug")
        db.execute("DROP TABLE user_exercise_aliases")
        for column in V7_COLUMNS:
            db.execute(f"ALTER TABLE exercises_catalog DROP COLUMN {column}")
        db.execute("PRAGMA user_version = 6")
    db.close()


def _rows(store: SqliteShapeStore, sql: str, *args: Any) -> list[tuple]:
    with store.connect() as db:
        return [tuple(r) for r in db.execute(sql, args).fetchall()]


def test_v6_to_v7_keeps_legacy_rows_and_history_and_is_idempotent(tmp_path: Path) -> None:
    path = tmp_path / "shape.sqlite3"
    store, user_id = _store(path)
    _downgrade_to_v6(path)
    with sqlite3.connect(path) as db:
        db.execute("DELETE FROM exercises_catalog")
        insert = "INSERT INTO exercises_catalog (user_id, name, name_norm, muscle_group) VALUES (?, ?, ?, ?)"
        # Sheet import: same name as a packaged one, different spelling and group.
        db.execute(insert, (None, "SUPINO reto barra", "supino reto barra", "Ombros"))
        db.execute(insert, (None, "Remada do Zé", "remada do ze", "Costas"))
        db.execute(insert, (user_id, "Supino da casa", "supino da casa", "Peito"))
    db.close()
    legacy = "SELECT id, user_id, name, name_norm, muscle_group FROM exercises_catalog ORDER BY id LIMIT 3"
    with sqlite3.connect(path) as db:
        before = [tuple(r) for r in db.execute(legacy).fetchall()]
    db.close()

    store = SqliteShapeStore(path, PEPPER)
    _workout(store, user_id, 1, "SUPINO reto barra")
    history = store.exercise_history(user_id, "Supino reto barra", 5)
    assert history is not None and len(history["sessions"]) == 1

    everything = "SELECT * FROM exercises_catalog ORDER BY id"
    first = _rows(store, everything)
    reopened = SqliteShapeStore(path, PEPPER)
    assert _rows(reopened, everything) == first
    assert _rows(reopened, "PRAGMA user_version") == [(SCHEMA_VERSION,)] == [(15,)]
    assert _rows(reopened, legacy) == before
    assert reopened.exercise_history(user_id, "supino reto barra", 5) == history

    completed = _rows(
        reopened,
        "SELECT slug, muscle_secondary, equipment, source, aliases FROM exercises_catalog "
        "WHERE name_norm = 'supino reto barra'",
    )
    assert len(completed) == 1
    slug, secondary, equipment, source, aliases = completed[0]
    # The legacy primary (Ombros) is not repeated among the secondaries.
    assert (slug, secondary, equipment, source) == ("supino-reto-barra", "Tríceps", "barra", "legacy")
    assert "bench press" in aliases.split("|")
    # Two legacy globals stay legacy; one of them is a packaged name.
    globals_count = _rows(reopened, "SELECT COUNT(*) FROM exercises_catalog WHERE user_id IS NULL")
    assert globals_count == [(CATALOG_SIZE + 1,)]


def test_equipment_variants_seed_on_reopen_without_moving_saved_history(tmp_path: Path) -> None:
    path = tmp_path / "variants.sqlite3"
    store, user_id = _store(path)
    other = store.create_user("segundo", "Segundo", "another-test-code-0123456789").id
    dumbbell = "Agachamento Búlgaro"
    barbell = "Agachamento Búlgaro com Barra"
    old_id = store.match_exercise(user_id, dumbbell).exercise_id
    assert old_id is not None
    # Simulate the previous public catalog, with one new variant still missing.
    with sqlite3.connect(path) as db:
        db.execute(
            "DELETE FROM exercises_catalog WHERE user_id IS NULL AND slug = 'agachamento-bulgaro-barra'"
        )
        db.execute("UPDATE exercises_catalog SET aliases = 'bulgaro' WHERE slug = 'agachamento-bulgaro'")
    db.close()
    _workout(store, user_id, 1, dumbbell, sets=1)
    saved = store.exercise_history(user_id, dumbbell, 5)
    assert saved is not None and len(saved["sessions"]) == 1

    store = SqliteShapeStore(path, PEPPER)
    assert store.match_exercise(user_id, "búlgaro com halteres").exercise_id == old_id
    new_id = store.match_exercise(user_id, "búlgaro com barra").exercise_id
    assert new_id is not None and new_id != old_id
    payload = {
        "date": TODAY.isoformat(),
        "session": "Treino B",
        "complete": True,
        "exercises": [{"name": barbell, "work": [{"kg": 40, "reps": 8}]}],
    }
    assert store.upsert_workout(user_id, "a" * 32, "d2", payload, now=1002).status == "saved"
    reopened = SqliteShapeStore(path, PEPPER)
    assert reopened.match_exercise(user_id, barbell).exercise_id == new_id
    assert reopened.exercise_history(user_id, dumbbell, 5) == saved
    history = reopened.exercise_history(user_id, barbell, 5)
    assert history is not None and len(history["sessions"]) == 1
    assert history["sessions"][0]["work"][0]["kg"] == 40
    for name in (barbell, dumbbell):
        private = reopened.exercise_history(other, name, 5)
        assert private is None or private["sessions"] == []


@pytest.mark.parametrize(
    ("saved_name", "old_slug", "new_slug"),
    [
        ("Passada com barra", "afundo-barra", "passada-barra"),
        ("military press", "desenvolvimento-barra", "desenvolvimento-em-pe-barra"),
        ("Smith Machine RDL", "stiff-smith", "terra-romeno-smith"),
        ("Rosca Scott Barra W", "rosca-scott-barra", "rosca-scott-barra-w"),
    ],
)
def test_moved_alias_keeps_history_by_saved_name(
    tmp_path: Path, saved_name: str, old_slug: str, new_slug: str
) -> None:
    path = tmp_path / "aliases.sqlite3"
    store, user_id = _store(path)
    other = store.create_user("segundo", "Segundo", "another-test-code-0123456789").id
    # Before the equipment split the alias referred to an older public exercise.
    with store.connect(write=True) as db:
        db.execute("DELETE FROM exercises_catalog WHERE user_id IS NULL AND slug = ?", (new_slug,))
        db.execute("UPDATE exercises_catalog SET aliases = ? WHERE slug = ?", (saved_name.lower(), old_slug))
        old_name = db.execute("SELECT name FROM exercises_catalog WHERE slug = ?", (old_slug,)).fetchone()[0]
    assert store.match_exercise(user_id, saved_name).name == old_name
    _workout(store, user_id, 1, saved_name, sets=1)
    history = store.exercise_history(user_id, saved_name, 5)
    assert history is not None and len(history["sessions"]) == 1

    reopened = SqliteShapeStore(path, PEPPER)
    new_name = _rows(reopened, "SELECT name FROM exercises_catalog WHERE slug = ?", new_slug)[0][0]
    # The user-specific spelling wins over catalog aliases, even after the
    # public alias moved. A different account can use its new destination.
    personal = reopened.match_exercise(user_id, saved_name)
    assert (personal.name, personal.method) == (saved_name, "name")
    public = reopened.match_exercise(other, saved_name)
    assert (public.name, public.method) == (new_name, "alias")
    private = reopened.exercise_history(other, saved_name, 5)
    assert private is None or private["sessions"] == []
    assert reopened.exercise_history(user_id, saved_name, 5) == history
    for canonical in (old_name, new_name):
        other = reopened.exercise_history(user_id, canonical, 5)
        assert other is None or other["sessions"] == []


def test_global_slug_is_unique(tmp_path: Path) -> None:
    store, _ = _store(tmp_path / "shape.sqlite3")
    with pytest.raises(sqlite3.IntegrityError), store.connect(write=True) as db:
        db.execute(
            "INSERT INTO exercises_catalog (user_id, name, name_norm, slug) "
            "VALUES (NULL, 'X', 'x', 'supino-reto-barra')"
        )


@pytest.mark.parametrize(
    ("raw", "expected", "method"),
    [
        ("Supino Reto Barra", "Supino Reto Barra", "name"),
        ("  supino  RETO barra ", "Supino Reto Barra", "name"),
        ("puxador", "Puxada Alta Pronada", "alias"),
        ("Pulley Frente", "Puxada Alta Pronada", "alias"),
        ("Bench Press (Barbell)", "Supino Reto Barra", "alias"),
        ("Bench Press (Dumbbell)", "Supino Reto Halter", "alias"),
        ("passada com barra", "Passada Andando com Barra", "alias"),
        ("afundo parado com barra", "Afundo Barra", "alias"),
        ("military press", "Desenvolvimento em Pé com Barra", "alias"),
        ("desenvolvimento sentado barra", "Desenvolvimento Barra", "alias"),
        ("floor press (dumbbell)", "Supino no Chão com Halteres", "alias"),
        ("floor press (barbell)", "Supino no Chão com Barra", "alias"),
    ],
)
def test_match_exercise_order(tmp_path: Path, raw: str, expected: str, method: str) -> None:
    store, user_id = _store(tmp_path / "shape.sqlite3")
    found = store.match_exercise(user_id, raw)
    assert (found.name, found.method) == (expected, method)
    assert found.exercise_id is not None


def test_global_upsert_over_a_seeded_exercise_turns_it_legacy(tmp_path: Path) -> None:
    """A sheet import after the seed: the row joins the page's list and keeps its group."""
    store, user_id = _store(tmp_path / "shape.sqlite3")
    row = "SELECT source, muscle_group, slug FROM exercises_catalog WHERE id = ?"
    seeded = store.match_exercise(user_id, "Agachamento Livre").exercise_id
    assert _rows(store, row, seeded) == [("shape", "Quadríceps", "agachamento-livre")]

    assert store.upsert_exercise(None, "Agachamento Livre", "") == seeded
    assert _rows(store, row, seeded) == [("legacy", "Quadríceps", "agachamento-livre")]
    listed = store.get_catalog(user_id, include_nutrition=False, today=TODAY)["ex"]
    assert listed == [["Agachamento Livre", "Quadríceps"]]

    store.upsert_exercise(None, "Agachamento Livre", "Glúteos")
    assert _rows(store, row, seeded) == [("legacy", "Glúteos", "agachamento-livre")]


def test_match_exercise_user_alias_wins_and_is_private(tmp_path: Path) -> None:
    store, user_id = _store(tmp_path / "shape.sqlite3")
    other = store.create_user("breno", "Breno", "breno-secret-code-0123456789").id
    target = store.match_exercise(user_id, "Supino Reto Halter").exercise_id
    assert target is not None
    assert store.set_user_exercise_alias(user_id, "Puxador", target)
    assert store.match_exercise(user_id, "puxador").method == "user_alias"
    assert store.match_exercise(user_id, "puxador").name == "Supino Reto Halter"
    assert store.match_exercise(other, "puxador").name == "Puxada Alta Pronada"

    _, mine = store.create_custom_exercise(other, "Supino secreto", "Peito")
    assert not store.set_user_exercise_alias(user_id, "x", mine["id"])
    assert store.match_exercise(user_id, "Supino secreto").name is None
    assert store.export_user_data(user_id)["exercise_aliases"][0]["exercise"] == "Supino Reto Halter"


def test_match_by_equipment_suffix_and_ties() -> None:
    entries = [
        ExerciseEntry("Supino Barra", "supino barra", "barra", frozenset({"chest press", "press"}), (1,)),
        ExerciseEntry("Supino Halter", "supino halter", "halter", frozenset({"chest press"}), (2,)),
        ExerciseEntry("Chest Press A", "chest press a", "maquina", frozenset({"seated press"}), (3,)),
        ExerciseEntry("Chest Press B", "chest press b", "maquina", frozenset({"seated press"}), (4,)),
        ExerciseEntry("Remada Smith", "remada smith", "smith", frozenset({"smith machine row"}), (5,)),
    ]
    assert match_name("chest press (dumbbell)", entries).name == "Supino Halter"
    assert match_name("chest press (barbell)", entries).method == "equipment"
    assert match_name("row (smith machine)", entries).name == "Remada Smith"
    for ambiguous in ("seated press", "seated press (machine)", "chest press"):
        tie = match_name(ambiguous, entries)
        assert tie.name is None and tie.method is None and tie.suggestions
    assert match_name("press (cable)", entries).name is None
    assert match_name("", entries).suggestions == ()


def test_match_suggestions_never_match(tmp_path: Path) -> None:
    store, user_id = _store(tmp_path / "shape.sqlite3")
    found = store.match_exercise(user_id, "supino inclinado diferente")
    assert found.name is None
    assert 1 <= len(found.suggestions) <= 3
    assert all("Supino" in name for name in found.suggestions)
    assert store.match_exercise(user_id, "zzzz").suggestions == ()


def test_catalog_equipment_vocabulary_matches_the_build_script() -> None:
    assert {item["equipment"] for item in _load_exercise_catalog()} <= set(EQUIPMENT)


def test_page_catalog_does_not_grow_with_the_packaged_list(tmp_path: Path) -> None:
    store, user_id = _store(tmp_path / "shape.sqlite3")
    assert "ex" not in store.get_catalog(user_id, include_nutrition=False, today=TODAY)
    assert store.get_plan(user_id)["exercisesCatalog"] == []

    store.upsert_exercise(None, "Legado global", "Peito")
    store.create_custom_exercise(user_id, "Meu exercício", "Costas")
    store.replace_training_plan(
        user_id, "Ficha", ["Treino A"], [{"session": "Treino A", "exercise": "Agachamento Búlgaro"}]
    )
    _workout(store, user_id, 1, "Elevação Pélvica")
    names = {row[0] for row in store.get_catalog(user_id, include_nutrition=False, today=TODAY)["ex"]}
    assert names == {"Legado global", "Meu exercício", "Agachamento Búlgaro", "Elevação Pélvica"}

    for i in range(100):
        store.upsert_exercise(None, f"Legado {i:03d}", "Peito")
    listed = store.get_catalog(user_id, include_nutrition=False, today=TODAY)["ex"]
    assert len(listed) == 80
    assert {"Meu exercício", "Agachamento Búlgaro", "Elevação Pélvica"} <= {row[0] for row in listed}


def test_recent_groups_count_secondary_muscles_as_half(tmp_path: Path) -> None:
    store, user_id = _store(tmp_path / "shape.sqlite3")
    # A custom row of the same name (saved before v7) inherits the secondaries.
    store.create_custom_exercise(user_id, "Supino Reto Barra", "Peito")
    _workout(store, user_id, 1, "Supino Reto Barra", sets=1)
    week = dict(store.get_catalog(user_id, include_nutrition=False, today=TODAY)["wk"])
    assert week == {"Peito": 1, "Ombros": 0.5, "Tríceps": 0.5}
    _workout(store, user_id, 2, "Supino Reto Barra", sets=1)
    week = dict(store.get_catalog(user_id, include_nutrition=False, today=TODAY)["wk"])
    assert week == {"Peito": 2, "Ombros": 1, "Tríceps": 1}
    assert all(type(value) is int for value in week.values())


def test_voice_matches_by_alias_without_growing_the_prompt(tmp_path: Path) -> None:
    store, user_id = _store(tmp_path / "shape.sqlite3")
    store.replace_training_plan(
        user_id, "Ficha", ["Treino A"], [{"session": "Treino A", "exercise": "Puxada Frontal"}]
    )
    context = load_workout_context(store, user_id, "supino reto barra e puxador")
    assert context.exercises == ["Puxada Frontal"]
    assert "Supino" not in build_messages("workout", "texto", context)[1]["content"]
    result = sanitize_workout(
        {"exercises": [{"name": "bulgaro"}, {"name": "puxada frontal"}, {"name": "inventado xyz"}]},
        context,
    )
    assert [(e["name"], e["matched"]) for e in result["exercises"]] == [
        ("Agachamento Búlgaro", True),
        # The name in the user's own plan beats the packaged alias of the same text.
        ("Puxada Frontal", True),
        ("inventado xyz", False),
    ]


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[TestClient]:
    path = tmp_path / "api.sqlite3"
    store, user_id = _store(path)
    for key, value in {
        "SHAPE_BACKEND": "sqlite",
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_SQLITE_DB": str(path),
        "SHAPE_SESSION_PEPPER": PEPPER,
    }.items():
        monkeypatch.setenv(key, value)
    with TestClient(workout_asgi.create_pilot_app(), base_url=ORIGIN) as test_client:
        login = test_client.post(
            "/api/session", json={"user": "luan", "code": CODE}, headers={"Origin": ORIGIN}
        )
        assert login.status_code == 200
        test_client.headers.update({"Origin": ORIGIN, "X-Shape-Account": user_id})
        yield test_client


def test_get_exercise_catalog_with_etag(client: TestClient) -> None:
    first = client.get("/api/exercises/catalog")
    assert first.status_code == 200
    assert first.headers["cache-control"] == "private, max-age=86400"
    etag = first.headers["etag"]
    exercises = first.json()["exercises"]
    assert len(exercises) == CATALOG_SIZE
    bench = next(e for e in exercises if e["slug"] == "supino-reto-barra")
    assert set(bench) == {"id", "slug", "name", "group", "secondary", "equipment", "aliases"}
    assert (bench["group"], bench["equipment"]) == ("Peito", "barra")
    assert bench["secondary"] == ["Tríceps", "Ombros"]
    assert "bench press" in bench["aliases"]

    for header in (etag, f'W/{etag}, "other"'):
        cached = client.get("/api/exercises/catalog", headers={"If-None-Match": header})
        assert (cached.status_code, cached.content, cached.headers["etag"]) == (304, b"", etag)

    created = client.post("/api/exercises", json={"name": "Novo", "muscleGroup": "Peito"})
    assert created.status_code == 201
    changed = client.get("/api/exercises/catalog", headers={"If-None-Match": etag})
    assert changed.status_code == 200 and changed.headers["etag"] != etag
    assert len(changed.json()["exercises"]) == CATALOG_SIZE + 1


def test_get_exercise_catalog_requires_the_account(client: TestClient) -> None:
    assert client.get("/api/exercises/catalog", headers={"X-Shape-Account": "other"}).status_code == 409
    client.cookies.clear()
    assert client.get("/api/exercises/catalog").status_code == 401


def test_post_exercise_with_equipment_and_secondary(client: TestClient) -> None:
    body = {"name": "Remada nova", "muscleGroup": "Costas", "equipment": "polia", "secondary": ["biceps"]}
    created = client.post("/api/exercises", json=body)
    assert created.status_code == 201
    assert created.json()["exercise"]["equipment"] == "polia"
    assert created.json()["exercise"]["secondary"] == ["Bíceps"]
    assert client.post("/api/exercises", json=body).status_code == 200
    assert client.post("/api/exercises", json={**body, "equipment": "barra"}).status_code == 409
    listed = client.get("/api/exercises/catalog").json()["exercises"]
    mine = next(e for e in listed if e["name"] == "Remada nova")
    assert (mine["slug"], mine["equipment"], mine["secondary"]) == (None, "polia", ["Bíceps"])


@pytest.mark.parametrize(
    "extra",
    [
        {"equipment": "foguete"},
        {"equipment": ["barra"]},
        {"secondary": "Peito"},
        {"secondary": ["Asas"]},
        {"secondary": ["Costas"]},
        {"secondary": ["Peito", "peito"]},
        {"secondary": ["Peito", "Ombros", "Bíceps", "Tríceps"]},
    ],
)
def test_post_exercise_rejects_values_outside_the_vocabulary(client: TestClient, extra: dict) -> None:
    response = client.post("/api/exercises", json={"name": "X", "muscleGroup": "Costas", **extra})
    assert response.status_code == 422
