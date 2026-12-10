"""League feed, fire reaction and member removal (spec bloco 3, section 6): opt-in, privacy sweep,
events computed on read, authorization between accounts and an unchanged scoreboard.
Every name and number is synthetic."""

from __future__ import annotations

import itertools
import json
import sqlite3
import time
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.storage.sqlite_store import SCHEMA_VERSION, SqliteShapeStore

ORIGIN = "https://shape.example.test"
PEPPER = "league-social-session-pepper-very-secret-1234"
CODES = {
    "luan": "luan-access-code-for-tests-0001",
    "breno": "breno-access-code-for-tests-0002",
    "zoio": "zoio-access-code-for-tests-0003",
    "ana": "ana-access-code-for-tests-0004",
}
TODAY = date(2026, 12, 10)
_SUBMISSIONS = itertools.count()
FORBIDDEN_TEXT = (
    "kg",
    "kcal",
    "82.5",
    "nota-privada",
    "Treino-Secreto",
    "Crucifixo",
    "Cabo Pessoal",
    "peso",
    "cm",
)
EVENT_KEYS = {"key", "slug", "displayName", "kind", "date", "label", "fires", "mine"}


@pytest.fixture
def env(monkeypatch, tmp_path):
    path = tmp_path / "shape.sqlite3"
    store = SqliteShapeStore(path, PEPPER)
    ids = {slug: store.create_user(slug, slug.capitalize(), code).id for slug, code in CODES.items()}
    for var in ("SHEET_API_URL", "SHEET_API_KEY", "SHAPE_PILOT_ACCESS_CODE", "SHAPE_DEFAULT_USER"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("SHAPE_BACKEND", "sqlite")
    monkeypatch.setenv("SHAPE_PILOT_ORIGIN", ORIGIN)
    monkeypatch.setenv("SHAPE_SQLITE_DB", str(path))
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    status, league = store.create_league(ids["luan"], "Liga dos Amigos", now=1)
    assert status == "created" and league is not None
    league_id = league["id"]
    for slug in ("breno", "zoio"):
        assert store.join_league(ids[slug], league["inviteCode"], now=2)[0] == "joined"
    return {"store": store, "path": path, "ids": ids, "league": league_id, "code": league["inviteCode"]}


def _client() -> TestClient:
    return TestClient(workout_asgi.app, base_url=ORIGIN)


def _sign_in(client: TestClient, user_id: str, slug: str) -> dict[str, str]:
    res = client.post("/api/session", json={"slug": slug, "code": CODES[slug]}, headers={"Origin": ORIGIN})
    assert res.status_code == 200
    return {"Origin": ORIGIN, "X-Shape-Account": user_id}


def _local_today() -> date:
    return datetime.now(ZoneInfo("America/Sao_Paulo")).date()


def _workout(
    path,
    user_id: str,
    day: date,
    exercises: tuple[tuple[str, float], ...] = (("agachamento livre", 100.0),),
    *,
    source: str = "app",
    undone: bool = False,
    session: str = "Treino-Secreto A",
    group: str = "Pernas",
) -> None:
    with sqlite3.connect(path) as db:
        cur = db.execute(
            "INSERT INTO workout_logs (user_id, submission_id, workout_date, session_name, complete, "
            "undone_at, created_at, source) VALUES (?, ?, ?, ?, 1, ?, 1, ?)",
            (
                user_id,
                f"s{next(_SUBMISSIONS)}",
                day.isoformat(),
                session,
                1 if undone else None,
                source,
            ),
        )
        for pos, (norm, e1rm) in enumerate(exercises):
            db.execute(
                "INSERT INTO workout_exercises (workout_log_id, position, exercise_name, exercise_norm, "
                "muscle_group, work_json, best_kg, best_e1rm, note) VALUES (?, ?, ?, ?, ?, '[]', 82.5, ?, "
                "'nota-privada')",
                (cur.lastrowid, pos, norm.title(), norm, group, e1rm),
            )


def _share(store: SqliteShapeStore, env, slug: str, since: date = TODAY - timedelta(days=13)) -> None:
    result = store.set_feed_sharing(env["ids"][slug], env["league"], True, today=since)
    assert result == {"sharing": True}


def _feed(store: SqliteShapeStore, env, slug: str = "luan", today: date = TODAY) -> dict[str, Any]:
    feed = store.get_league_feed(env["ids"][slug], env["league"], today=today)
    assert feed is not None
    return feed


def _keys(feed: dict[str, Any], slug: str | None = None) -> set[str]:
    return {e["key"] for e in feed["events"] if slug is None or e["slug"] == slug}


def _rows(path, sql: str, params: tuple = ()) -> list[tuple]:
    with sqlite3.connect(path) as db:
        return db.execute(sql, params).fetchall()


# ---- opt-in and events ----------------------------------------------------------------------------


def test_nobody_appears_without_opt_in_and_the_default_is_off(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    _workout(path, ids["breno"], TODAY)
    feed = _feed(store, env)
    assert feed == {"sharing": False, "events": []}
    assert _rows(path, "SELECT COUNT(*) FROM league_members WHERE feed_since IS NOT NULL") == [(0,)]


def test_nothing_before_feed_since_and_turning_off_hides_at_once(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    _workout(path, ids["breno"], TODAY - timedelta(days=3))
    _workout(path, ids["breno"], TODAY - timedelta(days=1))
    _workout(path, ids["breno"], TODAY)
    _share(store, env, "breno", since=TODAY - timedelta(days=1))
    feed = _feed(store, env)
    assert _keys(feed) == {f"workout:{TODAY - timedelta(days=1)}", f"workout:{TODAY}"}
    store.set_feed_sharing(ids["breno"], env["league"], False)
    assert _feed(store, env)["events"] == []
    # Turning it back on starts from the new day: the past never comes back.
    store.set_feed_sharing(ids["breno"], env["league"], True, today=TODAY)
    assert _keys(_feed(store, env)) == {f"workout:{TODAY}"}


def test_workout_event_rules_undone_imported_and_one_per_day(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    _workout(path, ids["breno"], TODAY)
    _workout(path, ids["breno"], TODAY)  # a second session the same day is still one event
    _workout(path, ids["breno"], TODAY - timedelta(days=1), source="import_hevy")
    _workout(path, ids["breno"], TODAY - timedelta(days=2), undone=True)
    _share(store, env, "breno")
    feed = _feed(store, env)
    assert _keys(feed) == {f"workout:{TODAY}"}
    assert feed["events"][0]["label"] == "treinou" and feed["events"][0]["kind"] == "workout"
    # Undoing the only workout removes the event by itself: nothing was materialized.
    with sqlite3.connect(path) as db:
        db.execute("UPDATE workout_logs SET undone_at = 5 WHERE user_id = ?", (ids["breno"],))
    assert _feed(store, env)["events"] == []


def test_window_is_14_days_and_capped_at_50_newest_first(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    for back in (0, 13, 14, 20):
        _workout(path, ids["breno"], TODAY - timedelta(days=back))
    _share(store, env, "breno", since=TODAY - timedelta(days=30))
    feed = _feed(store, env)
    assert [e["date"] for e in feed["events"]] == [str(TODAY), str(TODAY - timedelta(days=13))]
    # 3 members x 14 days of workouts + PRs would pass 50: the cap keeps the newest.
    for slug in ("luan", "zoio"):
        _share(store, env, slug, since=TODAY - timedelta(days=30))
    for slug in ("luan", "breno", "zoio"):
        for back in range(14):
            _workout(path, ids[slug], TODAY - timedelta(days=back), (("agachamento livre", 200 - back),))
    feed = _feed(store, env)
    assert len(feed["events"]) == 50
    dates = [e["date"] for e in feed["events"]]
    assert dates == sorted(dates, reverse=True)


def test_pr_event_uses_the_season_rule_and_imports_only_raise_the_bar(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    _share(store, env, "breno", since=TODAY - timedelta(days=13))
    day0, day1, day2 = TODAY - timedelta(days=9), TODAY - timedelta(days=5), TODAY - timedelta(days=1)
    _workout(path, ids["breno"], day0, (("agachamento livre", 100.0),))
    assert not any(e["kind"] == "pr" for e in _feed(store, env)["events"])  # a first day is a baseline
    _workout(path, ids["breno"], day1, (("agachamento livre", 110.0),))
    _workout(path, ids["breno"], TODAY - timedelta(days=3), (("agachamento livre", 90.0),))
    # A heavy import raises the bar: 115 does not beat 120 from the file.
    _workout(
        path, ids["breno"], TODAY - timedelta(days=30), (("agachamento livre", 120.0),), source="import_hevy"
    )
    _workout(path, ids["breno"], day2, (("agachamento livre", 115.0),))
    prs = [e for e in _feed(store, env)["events"] if e["kind"] == "pr"]
    assert prs == []
    # An import with tiny loads cannot make a first app workout a record.
    _workout(path, ids["breno"], TODAY, (("agachamento livre", 125.0),))
    prs = [e for e in _feed(store, env)["events"] if e["kind"] == "pr"]
    assert [(e["key"], e["label"]) for e in prs] == [(f"pr:{TODAY}", "bateu recorde em Agachamento Livre")]


def test_pr_without_app_history_is_never_an_event_even_with_imports(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    _share(store, env, "breno")
    _workout(
        path, ids["breno"], TODAY - timedelta(days=60), (("agachamento livre", 50.0),), source="import_strong"
    )
    _workout(path, ids["breno"], TODAY, (("agachamento livre", 100.0),))
    assert not any(e["kind"] == "pr" for e in _feed(store, env)["events"])


def test_pr_label_names_only_global_exercises_otherwise_the_group(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    _share(store, env, "breno")
    own = "crucifixo cabo pessoal 40kg"
    _workout(path, ids["breno"], TODAY - timedelta(days=5), ((own, 40.0), ("agachamento livre", 100.0)))
    _workout(path, ids["breno"], TODAY, ((own, 60.0), ("agachamento livre", 110.0)))
    feed = _feed(store, env)
    pr = next(e for e in feed["events"] if e["kind"] == "pr")
    assert pr["label"] == "bateu recorde em Agachamento Livre (+1)"
    # Only the own exercise: the label falls to the muscle group, never to what the person typed.
    _workout(path, ids["zoio"], TODAY - timedelta(days=5), ((own, 40.0),), group="Peito")
    _workout(path, ids["zoio"], TODAY, ((own, 60.0),), group="Peito")
    _share(store, env, "zoio")
    zoio_pr = next(e for e in _feed(store, env)["events"] if e["kind"] == "pr" and e["slug"] == "zoio")
    assert zoio_pr["label"] == "bateu recorde em Peito"
    # A group that is free text is not a canonical group: it becomes "treino".
    with sqlite3.connect(path) as db:
        db.execute("UPDATE workout_exercises SET muscle_group = 'ombro dolorido 40 kg'")
    labels = {e["label"] for e in _feed(store, env)["events"] if e["kind"] == "pr" and e["slug"] == "zoio"}
    assert labels == {"bateu recorde em treino"}


@pytest.mark.parametrize("run", [7, 14, 30])
def test_streak_event_on_the_day_the_run_reaches_the_milestone(env, run: int) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    start = TODAY - timedelta(days=run - 1)
    for i in range(run):
        _workout(path, ids["breno"], start + timedelta(days=i))
    _share(store, env, "breno", since=TODAY - timedelta(days=30))
    streaks = [e for e in _feed(store, env)["events"] if e["kind"] == "streak"]
    # Earlier milestones of the same run show too while their day is still inside the 14-day window.
    expected = [
        (f"streak{m}:{start + timedelta(days=m - 1)}", f"completou {m} dias seguidos")
        for m in (30, 14, 7)
        if m <= run and (run - m) < 14
    ]
    assert [(e["key"], e["label"]) for e in streaks] == expected


def test_streak_counts_meals_and_water_but_not_imports_or_a_broken_run(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    breno = ids["breno"]
    with sqlite3.connect(path) as db:
        for i in range(3):  # meals
            day = (TODAY - timedelta(days=6 - i)).isoformat()
            db.execute(
                "INSERT INTO meal_logs (user_id, submission_id, meal_date, meal_name, items_json, "
                "created_at) VALUES (?, ?, ?, 'Almoco', '[]', 1)",
                (breno, f"m{i}", day),
            )
        for i in range(2):  # water
            day = (TODAY - timedelta(days=3 - i)).isoformat()
            db.execute(
                "INSERT INTO water_logs (user_id, submission_id, log_date, mode, amount_l, created_at) "
                "VALUES (?, ?, ?, 'delta', 0.5, 1)",
                (breno, f"w{i}", day),
            )
    _workout(path, breno, TODAY - timedelta(days=1))
    _workout(path, breno, TODAY)
    _share(store, env, "breno", since=TODAY - timedelta(days=13))
    assert _keys(_feed(store, env), "breno") >= {f"streak7:{TODAY}"}
    # Take one meal day out: the run breaks and the 7th day is not reached.
    with sqlite3.connect(path) as db:
        db.execute("DELETE FROM meal_logs WHERE submission_id = 'm1'")
    assert not any(e["kind"] == "streak" for e in _feed(store, env)["events"])


def test_imported_history_never_makes_a_streak(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    for i in range(8):
        _workout(path, ids["breno"], TODAY - timedelta(days=i), source="import_hevy")
    _share(store, env, "breno")
    assert _feed(store, env)["events"] == []


def test_a_run_longer_than_the_lookback_does_not_fake_a_milestone(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    for i in range(70):
        _workout(path, ids["breno"], TODAY - timedelta(days=i))
    _share(store, env, "breno", since=TODAY - timedelta(days=13))
    # 70 days straight: the 7/14/30 milestones were crossed long ago, none today.
    assert not any(e["kind"] == "streak" for e in _feed(store, env)["events"])


def test_ex_member_and_deactivated_account_disappear(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    for slug in ("breno", "zoio"):
        _workout(path, ids[slug], TODAY)
        _share(store, env, slug)
    assert {e["slug"] for e in _feed(store, env)["events"]} == {"breno", "zoio"}
    store.set_user_active("zoio", False)
    assert {e["slug"] for e in _feed(store, env)["events"]} == {"breno"}
    assert store.leave_league(ids["breno"], env["league"], now=9)[0] == "left"
    assert _feed(store, env)["events"] == []


# ---- privacy sweep --------------------------------------------------------------------------------


def test_feed_json_carries_no_load_weight_calories_note_or_free_text(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    own = "crucifixo cabo pessoal 40kg"
    with sqlite3.connect(path) as db:
        db.execute("UPDATE users SET display_name = 'Breno' WHERE slug = 'breno'")
        db.execute(
            "INSERT INTO meal_logs (user_id, submission_id, meal_date, meal_name, items_json, kcal, "
            "created_at) VALUES (?, 'mk', ?, 'Almoco', '[]', 777, 1)",
            (ids["breno"], TODAY.isoformat()),
        )
    store.upsert_body_checkin(ids["breno"], TODAY.isoformat(), weight_kg=82.5)
    for i in range(8):
        _workout(
            path, ids["breno"], TODAY - timedelta(days=i), ((own, 60.0 - i), ("agachamento livre", 120.0 - i))
        )
    _share(store, env, "breno")
    feed = _feed(store, env)
    assert feed["events"] and {e["kind"] for e in feed["events"]} == {"workout", "pr", "streak"}
    for ev in feed["events"]:
        assert set(ev) == EVENT_KEYS
        assert isinstance(ev["fires"], int) and isinstance(ev["mine"], bool)
    text = json.dumps(feed, ensure_ascii=False)
    for secret in FORBIDDEN_TEXT:
        assert secret not in text, secret


def test_reactions_expose_only_a_count_never_who_reacted(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    _workout(path, ids["breno"], TODAY)
    _share(store, env, "breno")
    key = f"workout:{TODAY}"
    for slug in ("luan", "zoio"):
        assert store.set_league_reaction(ids[slug], env["league"], "breno", key, True, today=TODAY) == "ok"
    luan_view = _feed(store, env, "luan")["events"][0]
    zoio_view = _feed(store, env, "zoio")["events"][0]
    assert (luan_view["fires"], luan_view["mine"]) == (2, True)
    assert (zoio_view["fires"], zoio_view["mine"]) == (2, True)
    assert "Zoio" not in json.dumps(luan_view) and "zoio" not in {luan_view["slug"]}
    assert set(luan_view) == EVENT_KEYS
    assert _feed(store, env, "breno")["events"][0]["mine"] is False


# ---- reactions ------------------------------------------------------------------------------------


def test_reaction_rules_idempotent_visible_only_and_never_to_oneself(env) -> None:
    store, path, ids, league = env["store"], env["path"], env["ids"], env["league"]
    _workout(path, ids["breno"], TODAY)
    _share(store, env, "breno")
    key = f"workout:{TODAY}"
    react = lambda slug, k, on=True, user="luan": store.set_league_reaction(  # noqa: E731
        ids[user], league, slug, k, on, today=TODAY
    )
    assert react("breno", key) == "ok" and react("breno", key) == "ok"
    assert _rows(path, "SELECT COUNT(*) FROM league_reactions") == [(1,)]
    assert react("breno", f"workout:{TODAY - timedelta(days=1)}") == "not_found"  # no such event
    assert react("breno", f"pr:{TODAY}") == "not_found"
    assert react("breno", "junk") == "not_found"
    assert react("breno", f"pr:{TODAY}", on=False) == "not_found"  # same rule when taking one back
    assert react("zoio", f"workout:{TODAY}") == "not_found"  # zoio does not share
    assert react("nobody", key) == "not_found"
    assert react("breno", key, user="breno") == "self"
    assert react("breno", key, on=False) == "ok" and react("breno", key, on=False) == "ok"
    assert _rows(path, "SELECT COUNT(*) FROM league_reactions") == [(0,)]
    # A person outside the league cannot react at all.
    assert store.set_league_reaction(ids["ana"], league, "breno", key, True, today=TODAY) == "not_found"


def test_fires_are_deleted_with_sharing_off_leaving_and_removal(env) -> None:
    store, path, ids, league = env["store"], env["path"], env["ids"], env["league"]
    for slug in ("breno", "zoio"):
        _workout(path, ids[slug], TODAY)
        _share(store, env, slug)
    key = f"workout:{TODAY}"
    count = lambda: _rows(path, "SELECT COUNT(*) FROM league_reactions")[0][0]  # noqa: E731

    def fire_all() -> None:
        for reactor, subject in (("luan", "breno"), ("zoio", "breno"), ("breno", "zoio"), ("luan", "zoio")):
            assert store.set_league_reaction(ids[reactor], league, subject, key, True, today=TODAY) == "ok"

    fire_all()
    assert count() == 4
    store.set_feed_sharing(ids["breno"], league, False)  # received fires go with the sharing
    assert count() == 2
    store.set_feed_sharing(ids["breno"], league, True, today=TODAY)
    # Leaving erases fires given and received in this league.
    assert store.leave_league(ids["zoio"], league, now=9)[0] == "left"
    assert _rows(path, "SELECT subject_user_id, reactor_user_id FROM league_reactions") == []
    store.join_league(ids["zoio"], env["code"], now=10)
    _share(store, env, "zoio")
    fire_all()
    assert count() == 4
    assert store.remove_league_member(ids["luan"], league, "breno") == "removed"
    assert _rows(
        path,
        "SELECT COUNT(*) FROM league_reactions WHERE subject_user_id = ? OR reactor_user_id = ?",
        (ids["breno"], ids["breno"]),
    ) == [(0,)]


def test_fires_in_other_leagues_are_untouched_by_leaving_one(env) -> None:
    store, path, ids = env["store"], env["path"], env["ids"]
    status, other = store.create_league(ids["luan"], "Outra", now=3)
    assert status == "created" and other is not None
    store.join_league(ids["breno"], other["inviteCode"], now=4)
    _workout(path, ids["breno"], TODAY)
    key = f"workout:{TODAY}"
    for league in (env["league"], other["id"]):
        store.set_feed_sharing(ids["breno"], league, True, today=TODAY)
        assert store.set_league_reaction(ids["luan"], league, "breno", key, True, today=TODAY) == "ok"
    store.leave_league(ids["breno"], env["league"], now=9)
    assert _rows(path, "SELECT league_id FROM league_reactions") == [(other["id"],)]


# ---- scoreboard unchanged -------------------------------------------------------------------------


def test_scoreboard_and_points_are_identical_with_the_feed_in_use(env) -> None:
    store, path, ids, league = env["store"], env["path"], env["ids"], env["league"]
    for i in range(9):
        _workout(path, ids["breno"], TODAY - timedelta(days=i), (("agachamento livre", 100.0 + i),))
    _workout(path, ids["zoio"], TODAY, source="import_hevy")
    _workout(path, ids["zoio"], TODAY - timedelta(days=1))
    before = store.get_league_detail(ids["luan"], league, today=TODAY)
    for slug in ("breno", "zoio"):
        _share(store, env, slug)
    store.set_league_reaction(ids["luan"], league, "breno", f"workout:{TODAY}", True, today=TODAY)
    _feed(store, env)
    after = store.get_league_detail(ids["luan"], league, today=TODAY)
    assert after == before
    assert before is not None and before["leaderboard"][0]["slug"] == "breno"
    assert "feed" not in json.dumps(after).lower()


# ---- removing a member ----------------------------------------------------------------------------


def test_only_the_owner_removes_a_member_and_never_themselves(env) -> None:
    store, ids, league = env["store"], env["ids"], env["league"]
    assert store.remove_league_member(ids["breno"], league, "zoio") == "forbidden"
    assert store.remove_league_member(ids["ana"], league, "zoio") == "not_found"  # not even a member
    assert store.remove_league_member(ids["luan"], league, "luan") == "self"
    assert store.remove_league_member(ids["luan"], league, "ana") == "not_found"
    assert store.remove_league_member(ids["luan"], league, "zoio") == "removed"
    assert store.get_league_detail(ids["zoio"], league) is None
    assert {m["slug"] for m in store.get_league_detail(ids["luan"], league)["leaderboard"]} == {
        "luan",
        "breno",
    }  # type: ignore[index]
    # The removed person can rejoin only with a code; rotating makes the old one useless.
    assert store.join_league(ids["zoio"], env["code"], now=20)[0] == "joined"
    store.remove_league_member(ids["luan"], league, "zoio")
    status, new_code = store.rotate_league_code(ids["luan"], league, now=21)
    assert status == "rotated" and new_code != env["code"]
    assert store.join_league(ids["zoio"], env["code"], now=22)[0] == "not_found"


# ---- migration ------------------------------------------------------------------------------------


@pytest.mark.parametrize("keep_objects", [False, True])
def test_migration_v10_to_v11_keeps_members_and_is_idempotent(env, keep_objects: bool) -> None:
    path, ids, league = env["path"], env["ids"], env["league"]
    with sqlite3.connect(path) as db:
        db.execute("PRAGMA user_version = 10")
        if not keep_objects:
            db.execute("DROP TABLE league_reactions")
            db.execute("ALTER TABLE league_members DROP COLUMN feed_since")
    store = SqliteShapeStore(path, PEPPER)
    assert _rows(path, "PRAGMA user_version") == [(SCHEMA_VERSION,)] == [(12,)]
    columns = [r[1] for r in _rows(path, "PRAGMA table_info(league_members)")]
    assert columns[-1] == "feed_since" and columns.count("feed_since") == 1
    reactions = [r[1] for r in _rows(path, "PRAGMA table_info(league_reactions)")]
    assert reactions == ["league_id", "subject_user_id", "event_key", "reactor_user_id", "created_at"]
    assert _rows(path, "SELECT COUNT(*) FROM league_members WHERE feed_since IS NULL") == [(3,)]
    assert store.get_league_feed(ids["luan"], league, today=TODAY) == {"sharing": False, "events": []}
    SqliteShapeStore(path, PEPPER)  # a second open does nothing and does not fail
    fks = _rows(path, "PRAGMA foreign_key_list(league_reactions)")
    assert {(r[2], r[6]) for r in fks} == {("leagues", "CASCADE"), ("users", "CASCADE")}


def test_deleting_a_league_or_a_user_cascades_to_reactions(env) -> None:
    store, path, ids, league = env["store"], env["path"], env["ids"], env["league"]
    _workout(path, ids["breno"], TODAY)
    _share(store, env, "breno")
    store.set_league_reaction(ids["luan"], league, "breno", f"workout:{TODAY}", True, today=TODAY)
    assert store.delete_league(ids["luan"], league) == "deleted"
    assert _rows(path, "SELECT COUNT(*) FROM league_reactions") == [(0,)]


# ---- performance ----------------------------------------------------------------------------------


def test_feed_with_30_members_and_a_year_of_history_stays_under_500_ms(env) -> None:
    store, path, ids, league = env["store"], env["path"], env["ids"], env["league"]
    members = [ids["luan"], ids["breno"], ids["zoio"]]
    # Synthetic members go straight into SQL: scrypt for 27 passwords would dominate the run.
    with sqlite3.connect(path) as db:
        for n in range(27):
            uid = f"bench-user-{n:02d}"
            db.execute(
                "INSERT INTO users (id, slug, display_name, secret_hash, timezone, is_active, created_at, "
                "updated_at) VALUES (?, ?, ?, 'dummy', 'America/Sao_Paulo', 1, 1, 1)",
                (uid, f"bench{n:02d}", f"Bench {n:02d}"),
            )
            db.execute(
                "INSERT INTO league_members (league_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)",
                (league, uid, 3 + n),
            )
            members.append(uid)
    assert len(members) == 30
    exercises = ("agachamento livre", "supino reto", "remada curvada", "desenvolvimento", "rosca direta")
    with sqlite3.connect(path) as db:
        for uid in members:
            for back in range(365):
                if back % 3 == 2:
                    continue
                day = (TODAY - timedelta(days=back)).isoformat()
                cur = db.execute(
                    "INSERT INTO workout_logs (user_id, submission_id, workout_date, session_name, complete, "
                    "created_at, source) VALUES (?, ?, ?, 'T', 1, 1, 'app')",
                    (uid, f"b{back}", day),
                )
                db.executemany(
                    "INSERT INTO workout_exercises (workout_log_id, position, exercise_name, exercise_norm, "
                    "muscle_group, work_json, best_kg, best_e1rm) VALUES (?, ?, ?, ?, 'Peito', '[]', 50, ?)",
                    [
                        (cur.lastrowid, i, n.title(), n, 60.0 + (365 - back) * 0.1 + i)
                        for i, n in enumerate(exercises)
                    ],
                )
    for uid in members:
        store.set_feed_sharing(uid, league, True, today=TODAY - timedelta(days=30))
    store.get_league_feed(ids["luan"], league, today=TODAY)  # warm up the page cache
    timings = []
    for _ in range(3):
        started = time.perf_counter()
        feed = store.get_league_feed(ids["luan"], league, today=TODAY)
        timings.append(time.perf_counter() - started)
    assert feed is not None and len(feed["events"]) == 50
    print(f"league feed, 30 members x 1 year: best {min(timings) * 1000:.0f} ms")
    assert min(timings) < 0.5


# ---- HTTP layer -----------------------------------------------------------------------------------


def _routes(league: str) -> list[tuple[str, str, dict[str, Any] | None]]:
    base = f"/api/leagues/{league}"
    react = {"slug": "breno", "key": f"workout:{_local_today()}"}
    return [
        ("GET", f"{base}/feed", None),
        ("PUT", f"{base}/feed/sharing", {"enabled": True}),
        ("PUT", f"{base}/feed/reactions", react),
        ("DELETE", f"{base}/feed/reactions", react),
        ("DELETE", f"{base}/members/zoio", None),
    ]


def test_routes_refuse_tokens_foreign_origins_and_anonymous_calls(env) -> None:
    store, ids = env["store"], env["ids"]
    token, _ = store.create_api_token(ids["luan"], "Claude", "read_write")
    with _client() as client:
        for method, url, body in _routes(env["league"]):
            pat = {"Authorization": f"Bearer {token}", "Origin": ORIGIN, "X-Shape-Account": ids["luan"]}
            res = client.request(method, url, json=body, headers=pat)
            assert (res.status_code, res.json()["code"]) == (403, "pat_forbidden"), url
            assert res.headers["cache-control"] == "no-store"
            assert client.request(method, url, json=body, headers={"Origin": ORIGIN}).status_code == 401, url
        headers = _sign_in(client, ids["luan"], "luan")
        for method, url, body in _routes(env["league"]):
            if method != "GET":
                res = client.request(
                    method, url, json=body, headers={**headers, "Origin": "https://evil.test"}
                )
                assert (res.status_code, res.json()["code"]) == (403, "origin"), url
            assert client.request(method, url, json=body, headers={"Origin": ORIGIN}).status_code == 409, url
        res = client.get(f"/api/leagues/{env['league']}/feed", headers=headers)
        assert res.status_code == 200 and res.headers["cache-control"] == "no-store"


def test_non_members_get_404_everywhere_and_bad_ids_too(env) -> None:
    ids = env["ids"]
    with _client() as client:
        headers = _sign_in(client, ids["ana"], "ana")
        for method, url, body in _routes(env["league"]):
            res = client.request(method, url, json=body, headers=headers)
            assert (res.status_code, res.json()["code"]) == (404, "not_found"), url
            assert res.headers["cache-control"] == "no-store"
        for method, url, body in _routes("not-a-league"):
            assert client.request(method, url, json=body, headers=headers).status_code == 404, url
        for method, url, body in _routes("f" * 32):
            assert client.request(method, url, json=body, headers=headers).status_code == 404, url


def test_the_sheet_backend_answers_501(env, monkeypatch, tmp_path) -> None:
    with _client() as client:
        assert client.get("/api/capabilities").json()["features"]["leagueFeed"] is True
    monkeypatch.setenv("SHAPE_BACKEND", "sheet")
    monkeypatch.setenv("SHEET_API_URL", "https://sheet.example.test/exec")
    monkeypatch.setenv("SHEET_API_KEY", "sheet-key-for-tests")
    monkeypatch.setenv("SHAPE_PILOT_ACCESS_CODE", CODES["luan"] * 2)
    monkeypatch.setenv("SHAPE_PILOT_DB", str(tmp_path / "journal.sqlite3"))
    with _client() as client:
        assert client.get("/api/capabilities").json()["features"]["leagueFeed"] is False
        for method, url, body in _routes(env["league"]):
            res = client.request(method, url, json=body, headers={"Origin": ORIGIN})
            assert res.status_code == 501, url
            assert res.headers["cache-control"] == "no-store"


def test_http_flow_opt_in_feed_fire_and_remove(env) -> None:
    store, path, ids, league = env["store"], env["path"], env["ids"], env["league"]
    today = _local_today()
    _workout(path, ids["breno"], today)
    base = f"/api/leagues/{league}"
    with _client() as client:
        luan = _sign_in(client, ids["luan"], "luan")
        res = client.get(f"{base}/feed", headers=luan)
        assert res.status_code == 200 and res.json() == {"sharing": False, "events": []}
        client2 = _client()
        breno = _sign_in(client2, ids["breno"], "breno")
        assert client2.put(f"{base}/feed/sharing", json={"enabled": True}, headers=breno).json() == {
            "sharing": True
        }
        feed = client.get(f"{base}/feed", headers=luan).json()
        assert [e["key"] for e in feed["events"]] == [f"workout:{today}"]
        assert feed["events"][0]["slug"] == "breno" and feed["events"][0]["displayName"] == "Breno"
        react = {"slug": "breno", "key": f"workout:{today}"}
        for _ in range(2):  # idempotent
            res = client.put(f"{base}/feed/reactions", json=react, headers=luan)
            assert res.status_code == 200
        event = client.get(f"{base}/feed", headers=luan).json()["events"][0]
        assert (event["fires"], event["mine"]) == (1, True)
        assert client.request("DELETE", f"{base}/feed/reactions", json=react, headers=luan).status_code == 200
        assert client.get(f"{base}/feed", headers=luan).json()["events"][0]["fires"] == 0
        # Self reaction, unknown event, malformed body.
        own = client2.put(f"{base}/feed/reactions", json=react, headers=breno)
        assert (own.status_code, own.json()["code"]) == (400, "cannot_react_to_self")
        missing = {"slug": "breno", "key": f"workout:{today - timedelta(days=2)}"}
        assert client.put(f"{base}/feed/reactions", json=missing, headers=luan).status_code == 404
        for body in (
            {},
            {"slug": "breno"},
            {**react, "x": 1},
            {"slug": "breno", "key": "../x"},
            {"slug": 3, "key": "a"},
        ):
            assert client.put(f"{base}/feed/reactions", json=body, headers=luan).status_code == 422, body
        assert client.put(f"{base}/feed/sharing", json={"enabled": "yes"}, headers=luan).status_code == 422
        # Removal: a member gets 403, the owner cannot remove themself, the owner can remove another.
        assert client2.delete(f"{base}/members/zoio", headers=breno).status_code == 403
        gone = client.delete(f"{base}/members/luan", headers=luan)
        assert (gone.status_code, gone.json()["code"]) == (400, "cannot_remove_self")
        assert client.delete(f"{base}/members/nobody", headers=luan).status_code == 404
        assert client.delete(f"{base}/members/breno", headers=luan).json() == {"ok": True, "removed": "breno"}
        assert client2.get(f"{base}/feed", headers=breno).status_code == 404
    assert store.get_league_detail(ids["breno"], league) is None


def test_reactions_are_rate_limited_to_60_per_minute(env) -> None:
    store, path, ids, league = env["store"], env["path"], env["ids"], env["league"]
    today = _local_today()
    _workout(path, ids["breno"], today)
    store.set_feed_sharing(ids["breno"], league, True)
    react = {"slug": "breno", "key": f"workout:{today}"}
    with _client() as client:
        luan = _sign_in(client, ids["luan"], "luan")
        codes = [
            client.put(f"/api/leagues/{league}/feed/reactions", json=react, headers=luan).status_code
            for _ in range(61)
        ]
    assert codes[:60] == [200] * 60 and codes[60] == 429
