"""Short league challenges (spec bloco 3, section 7): rules, anti-backfill window, time zones,
privacy of the water goal, authorization and the v10 -> v11 migration. All data is synthetic."""

from __future__ import annotations

import json
import sqlite3
import time
import uuid
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.storage.sqlite_store import (
    LEAGUE_CHALLENGE_MAX_ACTIVE,
    SCHEMA_VERSION,
    SqliteShapeStore,
    _challenge_cutoff_ts,
)

ORIGIN = "https://shape.example.test"
PEPPER = "league-challenges-pepper-very-secret-1234"
CODES = {
    "luan": "luan-access-code-for-tests-0001",
    "breno": "breno-access-code-for-tests-0002",
    "ana": "ana-access-code-for-tests-00003",
    "lia": "lia-access-code-for-tests-00004",
    "out": "out-access-code-for-tests-00005",
}
ZONES = {
    "luan": "America/Sao_Paulo",
    "breno": "America/Sao_Paulo",
    "ana": "Pacific/Auckland",
    "lia": "America/Los_Angeles",
    "out": "America/Sao_Paulo",
}
DAY0 = date(2026, 12, 1)  # the day the store-level challenges start
LITERS = ("2.35", "3.14")  # a day's total and the goal: must never leave
HOUR = 3600


@pytest.fixture
def env(monkeypatch, tmp_path):
    path = tmp_path / "shape.sqlite3"
    store = SqliteShapeStore(path, PEPPER)
    ids = {
        slug: store.create_user(slug, slug.title(), CODES[slug], timezone=ZONES[slug]).id for slug in CODES
    }
    status, league = store.create_league(ids["luan"], "Liga Teste")
    assert status == "created" and league is not None
    for slug in ("breno", "ana", "lia"):
        assert store.join_league(ids[slug], league["inviteCode"])[0] == "joined"
    for var in ("SHEET_API_URL", "SHEET_API_KEY", "SHAPE_PILOT_ACCESS_CODE", "SHAPE_DEFAULT_USER"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("SHAPE_BACKEND", "sqlite")
    monkeypatch.setenv("SHAPE_PILOT_ORIGIN", ORIGIN)
    monkeypatch.setenv("SHAPE_SQLITE_DB", str(path))
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    return {"store": store, "path": path, "league": league["id"], "ids": ids}


def _client() -> TestClient:
    return TestClient(workout_asgi.app, base_url=ORIGIN)


def _sign_in(client: TestClient, env: dict[str, Any], slug: str) -> dict[str, str]:
    res = client.post("/api/session", json={"slug": slug, "code": CODES[slug]}, headers={"Origin": ORIGIN})
    assert res.status_code == 200
    return {"Origin": ORIGIN, "X-Shape-Account": env["ids"][slug]}


def _sql(path, query: str, params: tuple = ()) -> None:
    with sqlite3.connect(path) as db:
        db.execute(query, params)


def _workout(env, slug: str, day: date, created_at: int, source: str = "app", undone: int | None = None):
    _sql(
        env["path"],
        "INSERT INTO workout_logs (user_id, submission_id, workout_date, session_name, complete, "
        "undone_at, created_at, source) VALUES (?, ?, ?, 'Treino A', 1, ?, ?, ?)",
        (env["ids"][slug], f"w-{uuid.uuid4().hex}", day.isoformat(), undone, created_at, source),
    )


def _water(env, slug: str, day: date, mode: str, liters: float, created_at: int) -> None:
    _sql(
        env["path"],
        "INSERT INTO water_logs (user_id, submission_id, log_date, mode, amount_l, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (env["ids"][slug], f"a-{uuid.uuid4().hex}", day.isoformat(), mode, liters, created_at),
    )


def _goal(env, slug: str, liters: float | None, start: str = "2026-01-01") -> None:
    _sql(
        env["path"],
        "INSERT INTO user_goals (user_id, start_date, water_l, created_at) VALUES (?, ?, ?, ?)",
        (env["ids"][slug], start, liters, 1),
    )


def _noon(slug: str, day: date) -> int:
    """A moment during *day* in the user's own zone: always inside the 48 h window."""
    return int(datetime(day.year, day.month, day.day, 12, tzinfo=ZoneInfo(ZONES[slug])).timestamp())


def _create(env, slug: str = "luan", **over: Any):
    args: dict[str, Any] = {
        "kind": "workout_days",
        "duration_days": 7,
        "target": 3,
        "start_date": DAY0,
        "today": DAY0,
    }
    args.update(over)
    return env["store"].create_league_challenge(env["ids"][slug], env["league"], **args)


def _join(env, slug: str, cid: str, today: date = DAY0, join: bool = True):
    return env["store"].set_league_challenge_participation(
        env["ids"][slug], env["league"], cid, join=join, today=today
    )


def _view(env, slug: str, today: date) -> dict[str, Any]:
    result = env["store"].list_league_challenges(env["ids"][slug], env["league"], today=today)
    assert result is not None
    return result


def _progress(env, slug: str, today: date, cid: str, who: str | None = None) -> int | None:
    challenge = next(c for c in _view(env, slug, today)["challenges"] if c["id"] == cid)
    mine = [p for p in challenge["participants"] if p["displayName"] == (who or slug).title()]
    return mine[0]["done"] if mine else None


# ---- rules --------------------------------------------------------------------------------------


def test_workout_days_count_distinct_days_and_skip_undone_and_imported(env) -> None:
    status, challenge = _create(env, target=5)
    assert status == "created" and challenge is not None
    cid = challenge["id"]
    assert challenge["endDate"] == "2026-12-07" and challenge["joined"] is True
    for offset in (0, 1, 1):  # a second workout on the same day is still one day
        day = DAY0 + timedelta(days=offset)
        _workout(env, "luan", day, _noon("luan", day))
    _workout(env, "luan", DAY0 + timedelta(days=2), _noon("luan", DAY0 + timedelta(days=2)), undone=9)
    _workout(
        env, "luan", DAY0 + timedelta(days=3), _noon("luan", DAY0 + timedelta(days=3)), source="import_hevy"
    )
    _workout(
        env, "luan", DAY0 + timedelta(days=4), _noon("luan", DAY0 + timedelta(days=4)), source="import_strong"
    )
    _workout(env, "luan", DAY0 + timedelta(days=9), _noon("luan", DAY0 + timedelta(days=9)))  # out of period
    assert _progress(env, "luan", DAY0 + timedelta(days=6), cid) == 2


def test_days_after_today_do_not_count(env) -> None:
    _, challenge = _create(env, target=3)
    assert challenge is not None
    _workout(env, "luan", DAY0 + timedelta(days=2), _noon("luan", DAY0))  # dated in the future
    assert _progress(env, "luan", DAY0, challenge["id"]) == 0


def test_done_is_capped_at_the_target_and_marks_completion(env) -> None:
    _, challenge = _create(env, target=2)
    assert challenge is not None
    for offset in range(4):
        day = DAY0 + timedelta(days=offset)
        _workout(env, "luan", day, _noon("luan", day))
    view = _view(env, "luan", DAY0 + timedelta(days=5))["challenges"][0]
    assert view["participants"] == [{"displayName": "Luan", "isMe": True, "done": 2, "completed": True}]


def test_water_days_use_the_participants_own_goal(env) -> None:
    _goal(env, "luan", 3.0)
    _goal(env, "breno", 2.0)
    status, challenge = _create(env, kind="water_days", target=3)
    assert status == "created" and challenge is not None
    cid = challenge["id"]
    assert _join(env, "breno", cid)[0] == "joined"
    for slug in ("luan", "breno"):
        _water(env, slug, DAY0, "delta", 1.0, _noon(slug, DAY0))
        _water(env, slug, DAY0, "delta", 1.5, _noon(slug, DAY0) + 60)  # 2.5 L
        _water(env, slug, DAY0 + timedelta(days=1), "set", 3.0, _noon(slug, DAY0 + timedelta(days=1)))
    today = DAY0 + timedelta(days=2)
    assert _progress(env, "luan", today, cid) == 1  # 3.0 L on day 2 only; 2.5 L missed her goal
    assert _progress(env, "breno", today, cid) == 2  # 2.0 L goal: both days


def _lower_goal_in_the_past(env, slug: str, liters: float) -> None:
    """What the profile screen allows: save a water goal dated on an earlier day."""
    env["store"].upsert_profile(
        env["ids"][slug],
        None,
        None,
        {"date": DAY0.isoformat(), "goals": {"waterL": liters}},
        today=DAY0 + timedelta(days=6),
    )


def _seven_days_of_water(env, slug: str, liters: float) -> None:
    for offset in range(7):
        day = DAY0 + timedelta(days=offset)
        _water(env, slug, day, "set", liters, _noon(slug, day))


def test_lowering_the_goal_with_a_past_date_does_not_change_done(env) -> None:
    _goal(env, "luan", 3.0)
    _, challenge = _create(env, kind="water_days", target=7)
    assert challenge is not None
    _seven_days_of_water(env, "luan", 2.5)
    last = DAY0 + timedelta(days=6)
    assert _progress(env, "luan", last, challenge["id"]) == 0
    _lower_goal_in_the_past(env, "luan", 1.0)
    assert _progress(env, "luan", last, challenge["id"]) == 0


def test_leaving_lowering_the_goal_and_rejoining_does_not_change_done(env) -> None:
    _goal(env, "luan", 2.0)
    _goal(env, "breno", 3.0)
    _, challenge = _create(env, kind="water_days", target=7)
    assert challenge is not None
    cid = challenge["id"]
    assert _join(env, "breno", cid)[0] == "joined"
    _seven_days_of_water(env, "breno", 2.5)
    last = DAY0 + timedelta(days=6)
    assert _join(env, "breno", cid, today=last, join=False)[0] == "left"
    assert _progress(env, "breno", last, cid) is None
    _lower_goal_in_the_past(env, "breno", 1.0)
    assert _join(env, "breno", cid, today=last)[0] == "joined"
    assert _progress(env, "breno", last, cid) == 0


def test_rejoining_with_a_higher_goal_takes_the_higher_one(env) -> None:
    _goal(env, "luan", 2.0)
    _, challenge = _create(env, kind="water_days", target=7)
    assert challenge is not None
    cid = challenge["id"]
    _seven_days_of_water(env, "luan", 2.5)
    last = DAY0 + timedelta(days=6)
    assert _progress(env, "luan", last, cid) == 7
    assert _join(env, "luan", cid, today=last, join=False)[0] == "left"
    _goal(env, "luan", 3.0, start=last.isoformat())
    assert _join(env, "luan", cid, today=last)[0] == "joined"
    assert _progress(env, "luan", last, cid) == 0


def test_creator_name_is_hidden_once_they_left_or_were_deactivated(env) -> None:
    store, ids, league = env["store"], env["ids"], env["league"]
    _create(env, "breno")
    _create(env, "ana")
    names = [c["createdByName"] for c in _view(env, "luan", DAY0)["challenges"]]
    assert names == ["Breno", "Ana"]
    assert store.leave_league(ids["breno"], league)[0] == "left"
    store.set_user_active("ana", False)
    views = _view(env, "luan", DAY0)["challenges"]
    assert [c["createdByName"] for c in views] == [None, None]
    assert "Breno" not in json.dumps(views) and "Ana" not in json.dumps(views)


def test_the_active_limit_is_the_same_from_every_time_zone(env) -> None:
    store, ids, league = env["store"], env["ids"], env["league"]
    for _ in range(LEAGUE_CHALLENGE_MAX_ACTIVE):
        _create(env)  # all end on 2026-12-07

    def create_at(moment: datetime) -> str:
        return store.create_league_challenge(
            ids["ana"],
            league,
            kind="workout_days",
            duration_days=7,
            target=2,
            now=int(moment.timestamp()),
        )[0]

    # Already the 8th in Auckland, still the 7th at UTC-12.
    assert create_at(datetime(2026, 12, 8, 0, 30, tzinfo=ZoneInfo(ZONES["ana"]))) == "challenge_limit"
    assert create_at(datetime(2026, 12, 8, 13, 0, tzinfo=ZoneInfo("UTC"))) == "created"


def test_water_challenge_needs_a_defined_goal_to_create_and_to_join(env) -> None:
    assert _create(env, kind="water_days") == ("water_goal_required", None)
    _goal(env, "luan", 0)  # zero is not a goal
    assert _create(env, kind="water_days") == ("water_goal_required", None)
    _goal(env, "luan", 2.5)
    status, challenge = _create(env, kind="water_days")
    assert status == "created" and challenge is not None
    assert _join(env, "breno", challenge["id"]) == ("water_goal_required", None)
    assert _progress(env, "breno", DAY0, challenge["id"]) is None


def test_target_and_duration_limits(env) -> None:
    assert _create(env, duration_days=7, target=7)[0] == "created"
    assert _create(env, duration_days=7, target=8)[0] == "invalid_target"
    assert _create(env, duration_days=7, target=0)[0] == "invalid_target"
    assert _create(env, duration_days=10, target=3)[0] == "invalid_duration"
    assert _create(env, duration_days=14, target=14)[0] == "created"
    status, thirty = _create(env, duration_days=30, target=30)
    assert status == "created" and thirty is not None and thirty["endDate"] == "2026-12-30"
    assert _create(env, kind="steps")[0] == "invalid_kind"


def test_the_start_is_today_or_tomorrow_in_the_creators_zone(env) -> None:
    assert _create(env, start_date=None, start_offset="tomorrow")[1]["startDate"] == "2026-12-02"
    assert _create(env, start_date=None, start_offset="today")[1]["startDate"] == "2026-12-01"
    assert _create(env, start_date=DAY0 - timedelta(days=1))[0] == "invalid_start"
    assert _create(env, start_date=DAY0 + timedelta(days=2))[0] == "invalid_start"


# ---- anti-backfill window and time zones --------------------------------------------------------


def test_a_record_only_counts_within_48h_of_the_end_of_its_day(env) -> None:
    _goal(env, "luan", 2.0)
    _, workout = _create(env, target=3)
    _, water = _create(env, kind="water_days", target=3)
    assert workout is not None and water is not None
    tz = ZoneInfo(ZONES["luan"])
    for offset, delta in ((0, 0), (1, 1), (2, 2)):  # created inside / exactly at / after the cutoff
        day = DAY0 + timedelta(days=offset)
        cutoff = _challenge_cutoff_ts(day.isoformat(), tz)
        created = (cutoff - 1, cutoff, cutoff + 1)[delta]
        _workout(env, "luan", day, created)
        _water(env, "luan", day, "set", 2.5, created)
    today = DAY0 + timedelta(days=6)
    assert _progress(env, "luan", today, workout["id"]) == 2
    assert _progress(env, "luan", today, water["id"]) == 2


def test_a_late_correction_does_not_rewrite_a_day(env) -> None:
    _goal(env, "luan", 2.0)
    _, water = _create(env, kind="water_days", target=1)
    assert water is not None
    cutoff = _challenge_cutoff_ts(DAY0.isoformat(), ZoneInfo(ZONES["luan"]))
    _water(env, "luan", DAY0, "set", 2.5, _noon("luan", DAY0))
    _water(env, "luan", DAY0, "set", 0.5, cutoff + 5 * HOUR)  # a late edit is ignored
    assert _progress(env, "luan", DAY0 + timedelta(days=3), water["id"]) == 1
    _water(env, "luan", DAY0, "set", 0.5, _noon("luan", DAY0) + 60)  # an in-window edit counts
    assert _progress(env, "luan", DAY0 + timedelta(days=3), water["id"]) == 0


def test_the_day_boundary_follows_each_participants_zone(env) -> None:
    _, challenge = _create(env, target=1)
    assert challenge is not None
    cid = challenge["id"]
    for slug in ("ana", "lia"):
        assert _join(env, slug, cid)[0] == "joined"
    cutoff_la = _challenge_cutoff_ts(DAY0.isoformat(), ZoneInfo(ZONES["lia"]))
    cutoff_nz = _challenge_cutoff_ts(DAY0.isoformat(), ZoneInfo(ZONES["ana"]))
    assert cutoff_nz < cutoff_la  # Auckland's day ends hours before Los Angeles'
    created = cutoff_la - 1  # an instant that is still in time for Los Angeles, too late for Auckland
    for slug in ("ana", "lia"):
        _workout(env, slug, DAY0, created)
    today = DAY0 + timedelta(days=4)
    assert _progress(env, "lia", today, cid) == 1
    assert _progress(env, "ana", today, cid, who="ana") == 0


# ---- visibility and membership ------------------------------------------------------------------


def test_only_participants_appear_and_leaving_removes_the_progress(env) -> None:
    _, challenge = _create(env, target=2)
    assert challenge is not None
    cid = challenge["id"]
    _workout(env, "breno", DAY0, _noon("breno", DAY0))
    shown = _view(env, "breno", DAY0)["challenges"][0]
    assert [p["displayName"] for p in shown["participants"]] == ["Luan"] and shown["joined"] is False
    assert _join(env, "breno", cid)[0] == "joined"
    assert _join(env, "breno", cid)[0] == "joined"  # idempotent
    shown = _view(env, "luan", DAY0)["challenges"][0]
    assert [(p["displayName"], p["done"]) for p in shown["participants"]] == [("Luan", 0), ("Breno", 1)]
    status, after = _join(env, "breno", cid, join=False)
    assert status == "left" and after is not None and after["joined"] is False
    assert [p["displayName"] for p in _view(env, "luan", DAY0)["challenges"][0]["participants"]] == ["Luan"]


def test_leaving_the_league_drops_the_participation(env) -> None:
    store, ids, league = env["store"], env["ids"], env["league"]
    _, challenge = _create(env)
    assert challenge is not None
    assert _join(env, "breno", challenge["id"])[0] == "joined"
    assert store.leave_league(ids["breno"], league)[0] == "left"
    with sqlite3.connect(env["path"]) as db:
        rows = db.execute(
            "SELECT user_id FROM league_challenge_participants WHERE challenge_id = ?", (challenge["id"],)
        ).fetchall()
    assert rows == [(ids["luan"],)]
    assert store.list_league_challenges(ids["breno"], league) is None  # no longer a member


def test_non_members_see_nothing_and_cannot_act(env) -> None:
    store, ids, league = env["store"], env["ids"], env["league"]
    _, challenge = _create(env)
    assert challenge is not None
    assert store.list_league_challenges(ids["out"], league) is None
    assert _join(env, "out", challenge["id"]) == ("not_found", None)
    assert store.cancel_league_challenge(ids["out"], league, challenge["id"]) == "not_found"
    created = store.create_league_challenge(
        ids["out"], league, kind="workout_days", duration_days=7, target=3, today=DAY0
    )
    assert created == ("not_found", None)


def test_active_limit_counts_only_open_challenges(env) -> None:
    store, ids, league = env["store"], env["ids"], env["league"]
    made = [_create(env)[1] for _ in range(LEAGUE_CHALLENGE_MAX_ACTIVE)]
    assert _create(env) == ("challenge_limit", None)
    assert store.cancel_league_challenge(ids["luan"], league, made[0]["id"]) == "cancelled"
    assert _create(env)[0] == "created"
    assert _create(env) == ("challenge_limit", None)
    # Once a challenge is over (a later day) it stops counting toward the limit.
    later = DAY0 + timedelta(days=8)
    again = store.create_league_challenge(
        ids["breno"], league, kind="workout_days", duration_days=7, target=2, today=later
    )
    assert again[0] == "created"


def test_cancel_is_for_the_creator_or_the_owner(env) -> None:
    store, ids, league = env["store"], env["ids"], env["league"]
    _, by_member = _create(env, "breno")
    _, by_owner = _create(env, "luan")
    assert by_member is not None and by_owner is not None
    assert by_member["canCancel"] is True and by_owner["canCancel"] is True
    seen = {c["id"]: c for c in _view(env, "ana", DAY0)["challenges"]}
    assert seen[by_member["id"]]["canCancel"] is False
    assert store.cancel_league_challenge(ids["ana"], league, by_member["id"]) == "forbidden"
    assert store.cancel_league_challenge(ids["breno"], league, by_owner["id"]) == "forbidden"
    assert store.cancel_league_challenge(ids["luan"], league, by_member["id"]) == "cancelled"  # owner
    assert store.cancel_league_challenge(ids["luan"], league, by_owner["id"]) == "cancelled"
    assert _view(env, "ana", DAY0)["challenges"] == []
    assert _join(env, "ana", by_member["id"]) == ("not_found", None)


def test_ended_challenges_are_listed_for_a_while_and_cannot_be_joined(env) -> None:
    _, challenge = _create(env)
    assert challenge is not None
    after = DAY0 + timedelta(days=8)
    ended = _view(env, "breno", after)["challenges"][0]
    assert ended["status"] == "ended"
    assert _join(env, "breno", challenge["id"], today=after) == ("challenge_closed", None)
    assert _view(env, "breno", DAY0 + timedelta(days=60))["challenges"] == []


def test_an_upcoming_challenge_is_marked_as_such(env) -> None:
    _, challenge = _create(env, start_date=DAY0 + timedelta(days=1))
    assert challenge is not None and challenge["status"] == "upcoming"
    assert _view(env, "luan", DAY0 + timedelta(days=1))["challenges"][0]["status"] == "active"


# ---- privacy, season score and migration --------------------------------------------------------


def _all_text_and_keys(obj: Any) -> tuple[str, set[str]]:
    keys: set[str] = set()

    def walk(value: Any) -> None:
        if isinstance(value, dict):
            for key, inner in value.items():
                keys.add(str(key))
                walk(inner)
        elif isinstance(value, list):
            for inner in value:
                walk(inner)

    walk(obj)
    return json.dumps(obj, sort_keys=True), keys


def test_no_water_amount_or_goal_ever_reaches_the_json(env, monkeypatch) -> None:
    _goal(env, "luan", 3.14)
    _goal(env, "breno", 3.14)
    _, challenge = _create(env, kind="water_days", target=2)
    assert challenge is not None
    assert _join(env, "breno", challenge["id"])[0] == "joined"
    for slug in ("luan", "breno"):
        _water(env, slug, DAY0, "set", 2.35, _noon(slug, DAY0))
    seen = [_view(env, slug, DAY0 + timedelta(days=1)) for slug in ("luan", "breno", "ana")]
    seen.append({"created": challenge})
    for payload in seen:
        text, keys = _all_text_and_keys(payload)
        for liters in LITERS:
            assert liters not in text
        assert not {
            k
            for k in keys
            if "liter" in k.lower() or k in {"waterL", "goalL", "totalL", "totalMl", "water_goal_l"}
        }
    with _client() as client:  # the same through the API, on the real calendar
        headers = _sign_in(client, env, "luan")
        today = datetime.now(ZoneInfo(ZONES["luan"])).date()
        _water(env, "luan", today, "set", 2.35, int(time.time()))
        res = client.get(f"/api/leagues/{env['league']}/challenges", headers=headers)
        assert res.status_code == 200
        for liters in LITERS:
            assert liters not in res.text


def test_the_season_score_is_untouched_by_challenges(env) -> None:
    store, ids, league = env["store"], env["ids"], env["league"]
    for slug in ("luan", "breno"):
        for offset in range(3):
            day = DAY0 + timedelta(days=offset)
            _workout(env, slug, day, _noon(slug, day))
    before = store.get_league_detail(ids["luan"], league, month="2026-12", today=DAY0)
    _, challenge = _create(env, target=3)
    assert challenge is not None
    assert _join(env, "breno", challenge["id"])[0] == "joined"
    assert _progress(env, "luan", DAY0 + timedelta(days=3), challenge["id"]) == 3
    after = store.get_league_detail(ids["luan"], league, month="2026-12", today=DAY0)
    assert after == before
    assert after is not None and "challenge" not in json.dumps(after).lower()


def test_migration_adds_the_challenge_tables_to_a_v10_database(env) -> None:
    path = env["path"]
    with sqlite3.connect(path) as db:
        db.execute("DROP TABLE league_challenge_participants")
        db.execute("DROP TABLE league_challenges")
        db.execute("PRAGMA user_version = 10")
    SqliteShapeStore(path, PEPPER)
    with sqlite3.connect(path) as db:
        assert db.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 12
        assert [r[1] for r in db.execute("PRAGMA table_info(league_challenges)")] == [
            "id",
            "league_id",
            "created_by",
            "kind",
            "target",
            "duration_days",
            "start_date",
            "end_date",
            "created_at",
            "cancelled_at",
        ]
        assert [r[1] for r in db.execute("PRAGMA table_info(league_challenge_participants)")] == [
            "challenge_id",
            "user_id",
            "joined_at",
            "water_goal_l",
            "left_at",
        ]
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(
                "INSERT INTO league_challenges (id, league_id, created_by, kind, target, duration_days, "
                "start_date, end_date, created_at) VALUES ('x', 'l', 'u', 'workout_days', 3, 10, 'a', 'b', 1)"
            )


def test_deleting_the_league_cascades_to_challenges(env) -> None:
    store, ids, league = env["store"], env["ids"], env["league"]
    _, challenge = _create(env)
    assert challenge is not None
    assert store.delete_league(ids["luan"], league) == "deleted"
    with sqlite3.connect(env["path"]) as db:
        assert db.execute("SELECT COUNT(*) FROM league_challenges").fetchone()[0] == 0
        assert db.execute("SELECT COUNT(*) FROM league_challenge_participants").fetchone()[0] == 0


# ---- HTTP surface -------------------------------------------------------------------------------


def _url(env, suffix: str = "") -> str:
    return f"/api/leagues/{env['league']}/challenges{suffix}"


def _make_via_api(client, env, headers, **over: Any) -> dict[str, Any]:
    body = {"kind": "workout_days", "durationDays": 7, "target": 3, "startOffset": "today", **over}
    res = client.post(_url(env), json=body, headers=headers)
    assert res.status_code == 201, res.text
    return res.json()["challenge"]


def test_the_full_flow_over_http(env) -> None:
    with _client() as client, _client() as other:  # one cookie jar per person
        luan = _sign_in(client, env, "luan")
        challenge = _make_via_api(client, env, luan, startOffset="tomorrow", target=4)
        cid = challenge["id"]
        assert challenge["status"] == "upcoming" and challenge["joined"] is True
        assert client.get(_url(env), headers=luan).json()["challenges"][0]["id"] == cid
        assert client.get(_url(env), headers=luan).headers["cache-control"] == "no-store"
        breno = _sign_in(other, env, "breno")
        res = other.put(_url(env, f"/{cid}/participation"), headers=breno)
        assert res.status_code == 200 and res.json()["challenge"]["joined"] is True
        assert client.get(_url(env), headers=luan).json()["challenges"][0]["participants"][1][
            "displayName"
        ] == ("Breno")
        res = other.delete(_url(env, f"/{cid}/participation"), headers=breno)
        assert res.status_code == 200 and res.json()["challenge"]["joined"] is False
        assert other.delete(_url(env, f"/{cid}"), headers=breno).status_code == 403
        res = client.delete(_url(env, f"/{cid}"), headers=luan)
        assert (res.status_code, res.json()) == (200, {"ok": True, "cancelled": True})
        assert client.get(_url(env), headers=luan).json()["challenges"] == []
        assert other.put(_url(env, f"/{cid}/participation"), headers=breno).status_code == 404


def test_http_validation_of_the_creation_body(env) -> None:
    good = {"kind": "workout_days", "durationDays": 7, "target": 3, "startOffset": "today"}
    bad_bodies = [
        {**good, "kind": "steps"},
        {**good, "durationDays": 10},
        {**good, "durationDays": "7"},
        {**good, "durationDays": True},
        {**good, "target": 0},
        {**good, "target": 8},
        {**good, "target": 2.5},
        {**good, "target": None},
        {**good, "startOffset": "yesterday"},
        {**good, "startOffset": []},
        {**good, "startOffset": {}},
        {**good, "startDate": "2026-12-01"},  # both a date and an offset
        {**{k: v for k, v in good.items() if k != "startOffset"}, "startDate": "12/01/2026"},
        {**{k: v for k, v in good.items() if k != "startOffset"}, "startDate": "2026-13-45"},
        {**good, "extra": 1},
        {},
    ]
    with _client() as client:
        luan = _sign_in(client, env, "luan")
        for body in bad_bodies:
            res = client.post(_url(env), json=body, headers=luan)
            assert (res.status_code, res.json()["code"]) == (422, "invalid_challenge"), body
        past = {**{k: v for k, v in good.items() if k != "startOffset"}, "startDate": "2020-01-01"}
        assert client.post(_url(env), json=past, headers=luan).status_code == 422
        today = datetime.now(ZoneInfo(ZONES["luan"])).date().isoformat()
        dated = {**{k: v for k, v in good.items() if k != "startOffset"}, "startDate": today}
        assert client.post(_url(env), json=dated, headers=luan).status_code == 201


def test_http_water_goal_required_and_the_active_limit(env) -> None:
    with _client() as client:
        luan = _sign_in(client, env, "luan")
        res = client.post(
            _url(env),
            json={"kind": "water_days", "durationDays": 7, "target": 3, "startOffset": "today"},
            headers=luan,
        )
        assert (res.status_code, res.json()["code"]) == (422, "water_goal_required")
        for _ in range(LEAGUE_CHALLENGE_MAX_ACTIVE):
            _make_via_api(client, env, luan)
        res = client.post(
            _url(env),
            json={"kind": "workout_days", "durationDays": 7, "target": 3, "startOffset": "today"},
            headers=luan,
        )
        assert (res.status_code, res.json()["code"]) == (409, "challenge_limit")


def test_http_non_members_get_404_and_malformed_ids_too(env) -> None:
    with _client() as client, _client() as stranger:
        out = _sign_in(stranger, env, "out")
        luan = _sign_in(client, env, "luan")
        cid = _make_via_api(client, env, luan)["id"]
        body = {"kind": "workout_days", "durationDays": 7, "target": 3, "startOffset": "today"}
        calls = [
            ("GET", _url(env), None),
            ("POST", _url(env), body),
            ("PUT", _url(env, f"/{cid}/participation"), None),
            ("DELETE", _url(env, f"/{cid}/participation"), None),
            ("DELETE", _url(env, f"/{cid}"), None),
        ]
        for method, url, payload in calls:
            res = stranger.request(method, url, json=payload, headers=out)
            assert (res.status_code, res.json()["code"]) == (404, "not_found"), (method, url)
            assert res.headers["cache-control"] == "no-store"
        assert client.get("/api/leagues/zzz/challenges", headers=luan).status_code == 404
        assert client.put(_url(env, "/nothex/participation"), headers=luan).status_code == 404
        assert client.delete(_url(env, f"/{'0' * 32}"), headers=luan).status_code == 404


def test_http_routes_refuse_tokens_foreign_origins_and_anonymous_calls(env) -> None:
    store, luan_id = env["store"], env["ids"]["luan"]
    token, _ = store.create_api_token(luan_id, "Claude", "read_write")
    cid = "a" * 32
    body = {"kind": "workout_days", "durationDays": 7, "target": 3, "startOffset": "today"}
    calls = [
        ("GET", _url(env), None),
        ("POST", _url(env), body),
        ("PUT", _url(env, f"/{cid}/participation"), None),
        ("DELETE", _url(env, f"/{cid}/participation"), None),
        ("DELETE", _url(env, f"/{cid}"), None),
    ]
    with _client() as client:
        for method, url, payload in calls:
            pat = {"Authorization": f"Bearer {token}", "Origin": ORIGIN, "X-Shape-Account": luan_id}
            res = client.request(method, url, json=payload, headers=pat)
            assert (res.status_code, res.json()["code"]) == (403, "pat_forbidden"), url
            assert res.headers["cache-control"] == "no-store"
            assert client.request(method, url, json=payload, headers={"Origin": ORIGIN}).status_code == 401
        headers = _sign_in(client, env, "luan")
        for method, url, payload in calls:
            if method != "GET":
                res = client.request(
                    method, url, json=payload, headers={**headers, "Origin": "https://evil.test"}
                )
                assert (res.status_code, res.json()["code"]) == (403, "origin"), url
            wrong = {"Origin": ORIGIN, "X-Shape-Account": env["ids"]["breno"]}
            assert client.request(method, url, json=payload, headers=wrong).status_code == 409, url
            assert client.request(method, url, json=payload, headers={"Origin": ORIGIN}).status_code == 409


def test_capabilities_and_the_sheet_backend(env, monkeypatch, tmp_path) -> None:
    with _client() as client:
        assert client.get("/api/capabilities").json()["features"]["leagueChallenges"] is True
    monkeypatch.setenv("SHAPE_BACKEND", "sheet")
    monkeypatch.setenv("SHEET_API_URL", "https://sheet.example.test/exec")
    monkeypatch.setenv("SHEET_API_KEY", "sheet-key-for-tests")
    monkeypatch.setenv("SHAPE_PILOT_ACCESS_CODE", CODES["luan"] * 2)
    monkeypatch.setenv("SHAPE_PILOT_DB", str(tmp_path / "journal.sqlite3"))
    with _client() as client:
        assert client.get("/api/capabilities").json()["features"]["leagueChallenges"] is False
        cid = "a" * 32
        for method, url in (
            ("GET", _url(env)),
            ("POST", _url(env)),
            ("PUT", _url(env, f"/{cid}/participation")),
            ("DELETE", _url(env, f"/{cid}/participation")),
            ("DELETE", _url(env, f"/{cid}")),
        ):
            res = client.request(method, url, json={}, headers={"Origin": ORIGIN})
            assert res.status_code == 501, url
            assert res.headers["cache-control"] == "no-store"
