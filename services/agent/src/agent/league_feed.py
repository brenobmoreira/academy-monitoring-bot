"""League milestones feed (spec bloco 3, section 6): events computed on read, nothing materialized.

Privacy contract: an event carries a kind, a local date and a label made only of the person's
display name plus fixed words, a global-catalog exercise name or a canonical muscle group.
No free text, load, weight, calories, measure, note or session name ever reaches a label.
"""

from __future__ import annotations

import re
import sqlite3
from collections.abc import Callable
from datetime import date, timedelta
from typing import Any

FEED_WINDOW_DAYS = 14
FEED_MAX_EVENTS = 50
STREAK_MILESTONES = (7, 14, 30)
# A run only matters up to its longest milestone: looking this far back before the window makes a
# run that touches the lookback edge longer than 30 days, which can never equal a milestone.
_STREAK_LOOKBACK_DAYS = max(STREAK_MILESTONES) + 1

EVENT_KEY_RE = re.compile(r"(workout|pr|streak7|streak14|streak30):(\d{4}-\d{2}-\d{2})")
_KIND_ORDER = {"streak": 0, "pr": 1, "workout": 2}


def window_start(today: date) -> date:
    return today - timedelta(days=FEED_WINDOW_DAYS - 1)


def _in_clause(values: list[str]) -> str:
    return ",".join("?" for _ in values)


def member_events(
    db: sqlite3.Connection,
    user_id: str,
    today: date,
    feed_since: str,
    *,
    normalize_group: Callable[[Any], str | None],
) -> list[dict[str, Any]]:
    """Visible events of one person: `{key, kind, date, label}`, unsorted.

    Only dates inside the window and on/after `feed_since` count. `label` is the text that follows
    the person's name ("treinou", "bateu recorde em Supino Reto (+1)", "completou 7 dias seguidos").
    """
    start = max(window_start(today), date.fromisoformat(feed_since))
    start_s, today_s = start.isoformat(), today.isoformat()
    events: list[dict[str, Any]] = []

    # ---- workout: one per day, undone and imported sessions never count -------------------------
    workout_days = {
        str(r["workout_date"])
        for r in db.execute(
            """
            SELECT DISTINCT workout_date FROM workout_logs
            WHERE user_id = ? AND undone_at IS NULL AND source NOT LIKE 'import%'
              AND workout_date >= ? AND workout_date <= ?
            """,
            (user_id, start_s, today_s),
        )
    }
    for day in workout_days:
        events.append({"key": f"workout:{day}", "kind": "workout", "date": day, "label": "treinou"})

    events.extend(_pr_events(db, user_id, start_s, today_s, normalize_group))
    events.extend(_streak_events(db, user_id, today, start, workout_days))
    return events


def _pr_events(
    db: sqlite3.Connection,
    user_id: str,
    start_s: str,
    today_s: str,
    normalize_group: Callable[[Any], str | None],
) -> list[dict[str, Any]]:
    """Same bar as the season: only the app's own earlier days set it, imports can only raise it."""
    # CROSS JOIN pins the order (this person's logs first): left to itself SQLite may walk the
    # exercise-name index, which spans every account.
    window_rows = db.execute(
        """
        SELECT we.exercise_norm, wl.workout_date, (wl.source LIKE 'import%') AS is_import,
               MAX(we.best_e1rm) AS day_e1rm, MAX(we.muscle_group) AS muscle_group
        FROM workout_logs wl CROSS JOIN workout_exercises we ON we.workout_log_id = wl.id
        WHERE wl.user_id = ? AND wl.undone_at IS NULL AND wl.workout_date >= ? AND wl.workout_date <= ?
          AND we.best_e1rm IS NOT NULL AND we.best_e1rm > 0
        GROUP BY we.exercise_norm, wl.workout_date, is_import
        ORDER BY wl.workout_date ASC, is_import DESC
        """,
        (user_id, start_s, today_s),
    ).fetchall()
    norms = sorted({str(r["exercise_norm"]) for r in window_rows if not r["is_import"]})
    if not norms:
        return []
    marks = _in_clause(norms)
    # The bar before the window: best of the app's own days and best imported load, per exercise.
    app_best: dict[str, float] = {}
    import_best: dict[str, float] = {}
    for r in db.execute(
        f"""
        SELECT we.exercise_norm,
               MAX(CASE WHEN wl.source NOT LIKE 'import%' THEN we.best_e1rm END) AS app_max,
               MAX(CASE WHEN wl.source LIKE 'import%' THEN we.best_e1rm END) AS import_max
        FROM workout_logs wl CROSS JOIN workout_exercises we ON we.workout_log_id = wl.id
        WHERE wl.user_id = ? AND wl.undone_at IS NULL AND wl.workout_date < ?
          AND we.best_e1rm IS NOT NULL AND we.best_e1rm > 0
          AND +we.exercise_norm IN ({marks})
        GROUP BY we.exercise_norm
        """,  # noqa: S608 - only placeholders are interpolated
        (user_id, start_s, *norms),
    ):
        if r["app_max"] is not None:
            app_best[str(r["exercise_norm"])] = float(r["app_max"])
        if r["import_max"] is not None:
            import_best[str(r["exercise_norm"])] = float(r["import_max"])

    # Walk the window in date order (imports of a day before the app's), raising the bar as we go.
    by_day: dict[str, list[tuple[str, Any]]] = {}
    for r in window_rows:
        norm, day, e1rm = str(r["exercise_norm"]), str(r["workout_date"]), float(r["day_e1rm"])
        if r["is_import"]:
            import_best[norm] = max(e1rm, import_best.get(norm, 0.0))
            continue
        prior = app_best.get(norm)
        # Nothing of the app's own to beat: a first day is a baseline, never a record.
        if prior is not None and e1rm > max(prior, import_best.get(norm, 0.0)):
            by_day.setdefault(day, []).append((norm, r["muscle_group"]))
        app_best[norm] = e1rm if prior is None else max(prior, e1rm)
    if not by_day:
        return []

    catalog = {
        str(r["name_norm"]): str(r["name"])
        for r in db.execute(
            f"SELECT name_norm, name FROM exercises_catalog WHERE user_id IS NULL AND name_norm IN ({marks})",  # noqa: S608
            norms,
        )
    }
    own_group = {
        str(r["name_norm"]): str(r["muscle_group"])
        for r in db.execute(
            f"""
            SELECT name_norm, muscle_group FROM exercises_catalog
            WHERE user_id = ? AND muscle_group <> '' AND name_norm IN ({marks})
            """,  # noqa: S608
            (user_id, *norms),
        )
    }

    events: list[dict[str, Any]] = []
    for day, items in by_day.items():
        items.sort(key=lambda it: (it[0] not in catalog, it[0]))
        norm, stored_group = items[0]
        if norm in catalog:
            subject = catalog[norm]  # a global-catalog name, never what the person typed
        else:
            subject = normalize_group(own_group.get(norm)) or normalize_group(stored_group) or "treino"
        extra = f" (+{len(items) - 1})" if len(items) > 1 else ""
        events.append(
            {"key": f"pr:{day}", "kind": "pr", "date": day, "label": f"bateu recorde em {subject}{extra}"}
        )
    return events


def _streak_events(
    db: sqlite3.Connection, user_id: str, today: date, start: date, workout_days: set[str]
) -> list[dict[str, Any]]:
    lookback = (start - timedelta(days=_STREAK_LOOKBACK_DAYS)).isoformat()
    today_s = today.isoformat()
    active: set[str] = set()
    # Same notion of an active day as the season: own workout, a meal or some water.
    active.update(
        str(r["workout_date"])
        for r in db.execute(
            """
            SELECT DISTINCT workout_date FROM workout_logs
            WHERE user_id = ? AND undone_at IS NULL AND source NOT LIKE 'import%'
              AND workout_date >= ? AND workout_date <= ?
            """,
            (user_id, lookback, today_s),
        )
    )
    active.update(
        str(r["meal_date"])
        for r in db.execute(
            "SELECT DISTINCT meal_date FROM meal_logs "
            "WHERE user_id = ? AND meal_date >= ? AND meal_date <= ?",
            (user_id, lookback, today_s),
        )
    )
    water: dict[str, float] = {}
    for r in db.execute(
        """
        SELECT log_date, mode, amount_l FROM water_logs
        WHERE user_id = ? AND log_date >= ? AND log_date <= ?
        ORDER BY log_date ASC, created_at ASC, rowid ASC
        """,
        (user_id, lookback, today_s),
    ):
        day = str(r["log_date"])
        water[day] = (
            float(r["amount_l"]) if r["mode"] == "set" else water.get(day, 0.0) + float(r["amount_l"])
        )
    active.update(d for d, total in water.items() if total > 0)

    ordinals = {date.fromisoformat(d).toordinal() for d in active}
    events: list[dict[str, Any]] = []
    cursor = start
    while cursor <= today:
        if cursor.toordinal() in ordinals:
            run, back = 1, cursor.toordinal() - 1
            while back in ordinals and run <= max(STREAK_MILESTONES):
                run += 1
                back -= 1
            if run in STREAK_MILESTONES:
                day = cursor.isoformat()
                events.append(
                    {
                        "key": f"streak{run}:{day}",
                        "kind": "streak",
                        "date": day,
                        "label": f"completou {run} dias seguidos",
                    }
                )
        cursor += timedelta(days=1)
    return events


def sort_events(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(
        events,
        key=lambda e: (_neg_date(e["date"]), _KIND_ORDER[e["kind"]], e["slug"], e["key"]),
    )[:FEED_MAX_EVENTS]


def _neg_date(day: str) -> int:
    return -date.fromisoformat(day).toordinal()
