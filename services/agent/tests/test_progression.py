"""Load progression rules (spec bloco 2, section 3) and their exposure in the standalone catalog."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.progression import rpe_to_rir, step_kg, suggest
from agent.storage.sqlite_store import SqliteShapeStore

TODAY = date(2026, 12, 8)
PLAN = {"reps_min": 8, "reps_max": 10, "rir_max": 2}


def session(
    days_ago: int,
    kg: float = 60,
    reps: int = 10,
    rir: float | None = 2,
    *,
    pain: int = 0,
    **extra: Any,
) -> dict[str, Any]:
    return {
        "date": (TODAY - timedelta(days=days_ago)).isoformat(),
        "work": [{"kg": kg, "reps": reps, "rir": rir}],
        "pain": pain,
        **extra,
    }


def run(*history: dict[str, Any], plan: Any = PLAN, equipment: str | None = None):
    result = suggest(list(history), plan, equipment, today=TODAY)
    return None if result is None else (result["kg"], result["reps"], result["kind"])


@pytest.mark.parametrize(
    ("history", "expected"),
    [
        # Rule 1: two full sessions at the same load, or the one-session shortcut.
        ([session(2), session(5)], (62.5, 8, "load")),
        ([session(2, rir=None), session(5, rir=None)], (62.5, 8, "load")),
        ([session(2, reps=12)], (62.5, 8, "load")),
        ([session(2, reps=12), session(5, kg=55)], (62.5, 8, "load")),
        # Rule 2: one more rep.
        ([session(2, reps=8), session(5, reps=8)], (60, 9, "reps")),
        ([session(2, reps=9)], (60, 10, "reps")),
        ([session(2, kg=60, reps=10), session(5, kg=55)], None),  # just changed load, one at rmax
        ([session(2), session(5, reps=9)], None),  # only one session reached rmax
        ([session(2), session(5, rir=1)], None),  # S2 was not comfortable
        ([session(2), session(5, pain=2)], None),  # a painful previous session isn't confirmation
        ([session(2, reps=9), session(5, pain=2)], (60, 10, "reps")),
    ],
)
def test_rules(history, expected):
    assert run(*history) == expected


@pytest.mark.parametrize(
    "history",
    [
        [],
        [session(2, pain=1), session(5)],
        [session(22), session(25)],
        [session(36)],
        [session(2, reps=7)],
        [session(2, rir=1), session(5)],
        [session(2, kg=62.5, reps=9), session(5, kg=60)],
        [session(0), session(3), session(6)],
        [session(-1)],
    ],
    ids=[
        "no-session",
        "pain",
        "older-than-21-days",
        "outside-35-days",
        "below-rmin",
        "not-comfortable",
        "just-changed-load",
        "already-logged-today",
        "future-only",
    ],
)
def test_blocks(history):
    assert run(*history) is None


@pytest.mark.parametrize(
    "plan",
    [None, {}, {"reps_min": 8}, {"reps_max": 10}, {"reps_min": 10, "reps_max": 8}],
)
def test_no_rep_range_in_the_plan_never_guesses(plan):
    assert run(session(2), session(5), plan=plan) is None


def test_default_rir_target_is_two():
    plan = {"reps_min": 8, "reps_max": 10, "rir_max": None}
    assert run(session(2, rir=1), plan=plan) is None
    assert run(session(2, reps=8, rir=2), plan=plan) == (60, 9, "reps")
    easy = {"reps_min": 8, "reps_max": 10, "rir_max": 0}
    assert run(session(2, reps=8, rir=0), plan=easy) == (60, 9, "reps")


def test_exactly_21_days_still_counts_and_history_order_does_not_matter():
    assert run(session(24), session(21)) == (62.5, 8, "load")


@pytest.mark.parametrize(
    ("equipment", "kg", "step"),
    [
        ("barra", 60, 2.5),
        ("smith", 60, 2.5),
        ("halter", 24, 2),
        ("halter", 8, 1),
        ("maquina", 60, 5),
        ("polia", 60, 5),
        ("kettlebell", 60, 4),
        ("anilha", 60, 2.5),
        ("outro", 60, 2.5),
        (None, 60, 2.5),
    ],
)
def test_step_by_equipment(equipment, kg, step):
    assert step_kg(equipment, kg) == step


def test_light_isolation_adds_reps_up_to_rmax_plus_two_before_load():
    plan = {"reps_min": 10, "reps_max": 15, "rir_max": 2}
    pair = [session(2, kg=6, reps=15), session(5, kg=6, reps=15)]
    assert run(*pair, plan=plan, equipment="halter") == (6, 16, "reps")
    pair = [session(2, kg=6, reps=16), session(5, kg=6, reps=15)]
    assert run(*pair, plan=plan, equipment="halter") == (6, 17, "reps")
    assert run(session(2, kg=6, reps=17), plan=plan, equipment="halter") == (7, 10, "load")


def test_step_of_exactly_ten_percent_is_not_light():
    assert run(session(2, kg=25), session(5, kg=25)) == (27.5, 8, "load")


@pytest.mark.parametrize(("kg", "equipment"), [(0, None), (10, "peso_corporal"), (15, "elastico")])
def test_bodyweight_only_adds_reps_past_the_range(kg, equipment):
    history = [session(2, kg=kg, reps=14), session(5, kg=kg, reps=14)]
    assert run(*history, equipment=equipment) == (kg, 15, "reps")
    assert run(session(2, kg=kg, reps=30), equipment=equipment) is None


def test_top_set_is_first_in_app_and_heaviest_when_imported():
    work = [
        {"kg": 40, "reps": 12, "type": "warmup"},
        {"kg": 60, "reps": 8, "rir": 2},
        {"kg": 70, "reps": 9, "rir": 2},
        {"kg": 70, "reps": 8, "rir": 2},
        {"kg": 90, "reps": 9, "type": "dropset"},
    ]
    entry = {"date": (TODAY - timedelta(days=2)).isoformat(), "work": work}
    assert run(entry) == (60, 9, "reps")
    assert run({**entry, "source": "import_hevy"}) == (70, 10, "reps")


@pytest.mark.parametrize(
    ("rpe", "rir"),
    [(10, 0), (8, 2), (7.5, 2.5), (5, 5), (4.5, None), (10.5, None), (None, None), (True, None)],
)
def test_rpe_to_rir(rpe, rir):
    assert rpe_to_rir(rpe) == rir


def test_imported_rpe_counts_as_rir():
    hard = {"date": session(2)["date"], "work": [{"kg": 60, "reps": 9, "rpe": 9.5}]}
    easy = {"date": session(2)["date"], "work": [{"kg": 60, "reps": 9, "rpe": 7}]}
    assert run(hard) is None
    assert run(easy) == (60, 10, "reps")


def test_imported_failure_without_rir_is_not_treated_as_unknown_effort():
    entry = session(2, reps=12, rir=None, source="import_hevy")
    entry["work"][0]["type"] = "failure"
    assert run(entry) is None
    assert run(session(1), entry) is None


def test_float_noise_is_rounded_away():
    result = suggest([session(2, kg=100.1, reps=12)], PLAN, today=TODAY)
    assert result is not None
    assert repr(result["kg"]) == "102.6"
    result = suggest([session(2, kg=60.0, reps=8)], PLAN, today=TODAY)
    assert result is not None
    assert repr(result["kg"]) == "60"


def test_why_is_calm_portuguese():
    result = suggest([session(2), session(5)], PLAN, today=TODAY)
    assert result == {
        "kg": 62.5,
        "reps": 8,
        "kind": "load",
        "why": "10 reps com RIR 2 nas duas últimas sessões",
    }


# ---- Standalone catalog ---------------------------------------------------------------------

ORIGIN = "https://shape.example.test"
PEPPER = "progression-session-pepper-very-secret-12345"
CODE = "progression-access-code-for-tests-01"


def test_standalone_catalog_carries_next_and_never_the_telegram_shape(monkeypatch, tmp_path):
    db_path = tmp_path / "progression.sqlite3"
    store = SqliteShapeStore(db_path, PEPPER)
    user = store.create_user("ana", "Ana", CODE)
    names = ["Supino Reto Barra", "Remada Curvada", "Rosca Direta", "Leg Press"]
    store.replace_training_plan(
        user.id,
        "Plano",
        ["Push"],
        [
            {"session": "Push", "exercise": name, "reps_min": 8, "reps_max": 10, "rir_max": 2}
            for name in names
        ],
    )
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()

    def log(sid: str, days_ago: int, *exercises: dict[str, Any]) -> None:
        payload = {
            "date": (today - timedelta(days=days_ago)).isoformat(),
            "session": "Push",
            "complete": True,
            "exercises": list(exercises),
        }
        store.upsert_workout(user.id, sid, sid, payload)

    full = [{"kg": 60, "reps": 10, "rir": 2}]
    log("a" * 32, 5, {"name": names[0], "work": full})
    log("b" * 32, 2, {"name": names[0], "work": full}, {"name": names[1], "work": full, "pain": 3})
    # An undone workout is not history.
    log("c" * 32, 1, {"name": names[2], "work": full})
    assert store.undo_workout(user.id, "c" * 32) == "undone"

    for var in ("SHEET_API_URL", "SHEET_API_KEY", "SHAPE_PILOT_ACCESS_CODE", "SHAPE_DEFAULT_USER"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("SHAPE_BACKEND", "sqlite")
    monkeypatch.setenv("SHAPE_PILOT_ORIGIN", ORIGIN)
    monkeypatch.setenv("SHAPE_SQLITE_DB", str(db_path))
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)

    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert client.get("/api/capabilities").json()["features"]["progression"] is True
        res = client.post("/api/session", json={"user": "ana", "code": CODE}, headers={"Origin": ORIGIN})
        assert res.status_code == 200
        plan = {row["e"]: row for row in client.get("/api/catalog").json()["catalog"]["plan"]}

    assert plan[names[0]]["lastWork"] == {
        "date": (today - timedelta(days=2)).isoformat(),
        "next": {
            "kg": 62.5,
            "reps": 8,
            "kind": "load",
            "why": "10 reps com RIR 2 nas duas últimas sessões",
        },
    }
    for name in names[1:]:  # pain, undone, never done
        assert "lastWork" not in plan[name]
    # The Telegram catalog is built by catalog_v1 alone, which does not emit the key.
    assert all("lastWork" not in row for row in store.get_catalog(user.id)["plan"])


def test_catalog_equipment_sets_the_step_and_bodyweight_only_adds_reps(tmp_path):
    store = SqliteShapeStore(tmp_path / "equipment.sqlite3", PEPPER)
    user = store.create_user("ana", "Ana", CODE)
    # name in the plan → (kg done, suggestion) after one session two reps above the range.
    cases = {
        "Supino Reto Halter": (24, (26, 8, "load")),
        "supino neutro": (30, (32, 8, "load")),  # catalog alias of a dumbbell exercise
        "Supino Máquina": (60, (65, 8, "load")),
        "Barra Fixa Assistida": (50, None),
        "Mergulho Assistido": (50, None),
        "Gravitron": (50, None),
        "Paralela com contra-peso": (50, None),
        "Assisted chin up": (50, None),
        "Crossover": (60, (65, 8, "load")),  # cable
        "Mergulho nas Paralelas": (10, (10, 13, "reps")),  # bodyweight, even with a belt
        "Exercício Inventado": (60, (62.5, 8, "load")),  # not in the catalog
    }
    store.replace_training_plan(
        user.id,
        "Plano",
        ["Push"],
        [{"session": "Push", "exercise": name, "reps_min": 8, "reps_max": 10} for name in cases],
    )
    today = datetime.now(ZoneInfo("America/Sao_Paulo")).date()
    store.upsert_workout(
        user.id,
        "a" * 32,
        "digest",
        {
            "date": (today - timedelta(days=2)).isoformat(),
            "session": "Push",
            "complete": True,
            "exercises": [
                {"name": name, "work": [{"kg": kg, "reps": 12, "rir": 2}]} for name, (kg, _) in cases.items()
            ],
        },
    )

    data = store.get_catalog(user.id)
    workout_asgi._attach_progression(store, user.id, data)
    got = {
        row["e"]: (
            row["lastWork"]["next"]["kg"],
            row["lastWork"]["next"]["reps"],
            row["lastWork"]["next"]["kind"],
        )
        if "lastWork" in row
        else None
        for row in data["plan"]
    }
    assert got == {name: expected for name, (_, expected) in cases.items()}
