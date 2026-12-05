"""Idempotent read-only importer from Google Sheet API (or offline JSON snapshot) into SqliteShapeStore."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
import sqlite3
import sys
import time
from datetime import date, timedelta
from pathlib import Path
from typing import Any

_REPO_ROOT = Path(__file__).resolve().parents[1]
_AGENT_SRC = _REPO_ROOT / "services" / "agent" / "src"
if str(_AGENT_SRC) not in sys.path:
    sys.path.insert(0, str(_AGENT_SRC))

import httpx  # noqa: E402

from agent.miniapp import TACO_NAMES  # noqa: E402
from agent.sheet_client import SheetClient  # noqa: E402
from agent.storage.auth import normalize_slug  # noqa: E402
from agent.storage.sqlite_store import SqliteShapeStore, food_norm  # noqa: E402

_IMPORT_FALLBACK_PEPPER = "shape-import-cli-non-session-pepper"
_TACO_NORM_SET = frozenset(food_norm(name) for name in TACO_NAMES)
MAX_RANGE_DAYS = 92


def _deterministic_id(kind: str, user_id: str, key: str) -> str:
    return hashlib.sha256(f"sheet-import:{kind}:{user_id}:{key}".encode()).hexdigest()[:32]


def _canonical_digest(obj: Any) -> str:
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _date_range_chunks(start: date, end: date, *, max_days: int = MAX_RANGE_DAYS) -> list[tuple[str, str]]:
    """Split inclusive [start, end] into chunks of at most *max_days* inclusive days."""
    if max_days < 1:
        raise ValueError("max_days must be >= 1")
    if start > end:
        return []
    step = timedelta(days=max_days - 1)
    chunks: list[tuple[str, str]] = []
    cur = start
    while cur <= end:
        chunk_end = min(cur + step, end)
        chunks.append((cur.isoformat(), chunk_end.isoformat()))
        cur = chunk_end + timedelta(days=1)
    return chunks


def _require_ok_result(op: str, resp: Any) -> dict[str, Any]:
    if not isinstance(resp, dict) or resp.get("ok") is not True or not isinstance(resp.get("result"), dict):
        detail = resp.get("errors") or resp.get("error") if isinstance(resp, dict) else repr(resp)
        raise RuntimeError(f"Sheet API call '{op}' failed: {detail}")
    return resp["result"]


async def fetch_sheet_snapshot(
    sheet_url: str,
    sheet_key: str,
    *,
    days: int = 365,
    client: Any | None = None,
) -> dict[str, Any]:
    """Read-only fetch of catalog, profile, phase, workout_range and diary_range from SheetClient.

    Raises RuntimeError (or network error) on any failed API call so the caller aborts before
    writing anything to SQLite.
    """

    async def _run(api: Any) -> dict[str, Any]:
        catalog = _require_ok_result("catalog", await api.catalog())
        today_str = (
            catalog.get("today")
            if isinstance(catalog.get("today"), str) and catalog.get("today")
            else date.today().isoformat()
        )
        today_dt = date.fromisoformat(today_str)
        total_days = max(1, int(days))
        start_dt = today_dt - timedelta(days=total_days - 1)

        profile = _require_ok_result("profile.get", await api.profile_get())
        phase = _require_ok_result("phase.get", await api.phase(today_str))

        workout_rows: list[dict[str, Any]] = []
        diary_days: list[dict[str, Any]] = []
        for c_from, c_to in _date_range_chunks(start_dt, today_dt, max_days=MAX_RANGE_DAYS):
            wk_res = _require_ok_result(
                f"workout.range({c_from}..{c_to})",
                await api.workout_range(c_from, c_to),
            )
            for key in ("rows", "sessions", "workouts", "items"):
                val = wk_res.get(key)
                if isinstance(val, list):
                    workout_rows.extend(item for item in val if isinstance(item, dict))
                    break

            diary_res = _require_ok_result(
                f"diary.range({c_from}..{c_to})",
                await api.diary_range(c_from, c_to),
            )
            for key in ("days", "rows", "items"):
                val = diary_res.get(key)
                if isinstance(val, list):
                    diary_days.extend(item for item in val if isinstance(item, dict))
                    break

        return {
            "catalog": catalog,
            "profile": profile,
            "phase": phase,
            "workouts": {
                "from": start_dt.isoformat(),
                "to": today_str,
                "rows": workout_rows,
            },
            "diary": {
                "from": start_dt.isoformat(),
                "to": today_str,
                "days": diary_days,
            },
        }

    if client is not None:
        return await _run(client)
    async with httpx.AsyncClient() as http:
        return await _run(SheetClient(sheet_url, sheet_key, http))


def _row_to_exercise(row: dict[str, Any]) -> dict[str, Any]:
    ex: dict[str, Any] = {
        "name": str(row["name"]).strip(),
        "work": row.get("work") if isinstance(row.get("work"), list) else [],
    }
    for opt_key in ("warmup", "feeder", "pain", "note", "equipment"):
        if row.get(opt_key) is not None:
            ex[opt_key] = row[opt_key]
    return ex


def _extract_workout_sessions(snapshot: dict[str, Any]) -> list[dict[str, Any]]:
    raw = snapshot.get("workouts")
    items: list[dict[str, Any]] = []
    if isinstance(raw, list):
        items = [w for w in raw if isinstance(w, dict)]
    elif isinstance(raw, dict):
        for key in ("sessions", "workouts", "rows", "items"):
            val = raw.get(key)
            if isinstance(val, list):
                items = [w for w in val if isinstance(w, dict)]
                break

    sessions_out: list[dict[str, Any]] = []
    grouped: dict[tuple[str, str], dict[str, Any]] = {}

    for item in items:
        wdate = item.get("date")
        wsession = item.get("session")
        if not isinstance(wdate, str) or not isinstance(wsession, str):
            continue
        wdate = wdate.strip()
        wsession = wsession.strip()
        if not wdate or not wsession:
            continue

        # Already-grouped session format (e.g. offline JSON snapshot)
        if isinstance(item.get("exercises"), list):
            sessions_out.append(
                {
                    "date": wdate,
                    "session": wsession,
                    "complete": bool(item.get("complete", item.get("state") == "Concluído")),
                    "exercises": item["exercises"],
                }
            )
            continue

        # Real Sheet4 workout.range format: one row per exercise
        if not isinstance(item.get("name"), str) or not item["name"].strip():
            continue
        gkey = (wdate, wsession)
        is_complete = bool(item.get("complete", item.get("state") == "Concluído"))
        if gkey not in grouped:
            sess_obj: dict[str, Any] = {
                "date": wdate,
                "session": wsession,
                "complete": is_complete,
                "exercises": [],
            }
            grouped[gkey] = sess_obj
            sessions_out.append(sess_obj)
        else:
            if is_complete:
                grouped[gkey]["complete"] = True
        grouped[gkey]["exercises"].append(_row_to_exercise(item))

    return sessions_out


def _extract_diary_days(snapshot: dict[str, Any]) -> list[dict[str, Any]]:
    raw = snapshot.get("diary")
    if isinstance(raw, list):
        return [d for d in raw if isinstance(d, dict)]
    if isinstance(raw, dict):
        for key in ("days", "rows", "items"):
            val = raw.get(key)
            if isinstance(val, list):
                return [d for d in val if isinstance(d, dict)]
    return []


def _read_only_user_and_receipts(
    db_path: Path, slug: str
) -> tuple[str | None, dict[tuple[str, str], str], bool]:
    """Read user id and existing idempotency receipts strictly read-only without creating any file.

    Uses SQLite ``mode=ro&immutable=1`` so opening the database never creates ``-wal`` or ``-shm``
    sidecar files. Aborts with a clear diagnostic if an uncheckpointed non-empty ``-wal`` or a
    ``-shm`` sidecar already exists on disk.
    """
    norm = normalize_slug(slug)
    if not db_path.exists():
        return None, {}, False

    resolved = db_path.resolve()
    wal_path = Path(f"{resolved}-wal")
    shm_path = Path(f"{resolved}-shm")
    wal_non_empty = wal_path.exists() and wal_path.stat().st_size > 0
    shm_exists = shm_path.exists()
    if wal_non_empty or shm_exists:
        present: list[str] = []
        if wal_non_empty:
            present.append(f"{wal_path.name} ({wal_path.stat().st_size} bytes)")
        if shm_exists:
            present.append(shm_path.name)
        raise RuntimeError(
            f"Cannot run --dry-run safely in immutable read-only mode on {resolved}: "
            f"uncheckpointed WAL sidecar(s) detected ({', '.join(present)}). "
            "Run PRAGMA wal_checkpoint(TRUNCATE) after closing writers, "
            "or run --dry-run against a backup copy."
        )

    uri = f"{resolved.as_uri()}?mode=ro&immutable=1"
    conn = sqlite3.connect(uri, uri=True, timeout=5)
    conn.row_factory = sqlite3.Row
    try:
        tables = {
            r["name"] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        if "users" not in tables:
            raise KeyError(f"user not found: {slug} (create the user first with shape_admin.py)")
        row = conn.execute("SELECT id FROM users WHERE slug = ?", (norm,)).fetchone()
        if row is None:
            raise KeyError(f"user not found: {slug} (create the user first with shape_admin.py)")
        user_id = str(row["id"])
        receipts: dict[tuple[str, str], str] = {}
        if "idempotency_receipts" in tables:
            for rec in conn.execute(
                "SELECT kind, submission_id, digest FROM idempotency_receipts WHERE user_id = ?",
                (user_id,),
            ).fetchall():
                receipts[(str(rec["kind"]), str(rec["submission_id"]))] = str(rec["digest"])
        return user_id, receipts, True
    finally:
        conn.close()


def import_snapshot(
    store: SqliteShapeStore | None,
    slug: str,
    snapshot: dict[str, Any],
    *,
    dry_run: bool = False,
    db_path: Path | None = None,
) -> dict[str, Any]:
    """Import *snapshot* into *store* for user *slug* idempotently.

    When *dry_run* is True and *store* is None, performs a strictly read-only inspection
    (using *db_path* if provided and existing) without creating or mutating any SQLite file.
    """
    ro_receipts: dict[tuple[str, str], str] | None = None
    db_exists = True

    if store is not None:
        user = store.get_user_by_slug(slug)
        if user is None:
            raise KeyError(f"user not found: {slug} (create the user first with shape_admin.py)")
        user_id = user.id
    else:
        if not dry_run:
            raise ValueError("store is required when dry_run is False")
        if db_path is not None:
            ro_uid, ro_receipts, db_exists = _read_only_user_and_receipts(db_path, slug)
            user_id = ro_uid if ro_uid is not None else f"dry-run:{normalize_slug(slug)}"
        else:
            db_exists = False
            ro_receipts = {}
            user_id = f"dry-run:{normalize_slug(slug)}"

    def _existing_digest(kind: str, sub_id: str) -> str | None:
        if store is not None:
            return store.get_receipt_digest(user_id, kind, sub_id)
        return (ro_receipts or {}).get((kind, sub_id))

    counts: dict[str, int] = {
        "profile": 0,
        "objectives": 0,
        "goals": 0,
        "sessions": 0,
        "plan_exercises": 0,
        "exercises": 0,
        "workouts": 0,
        "meals": 0,
        "daily_meal_summaries": 0,
        "water_days": 0,
        "body_checkins": 0,
        "user_foods": 0,
        "food_favorites": 0,
    }
    inserted = 0
    skipped_identical = 0
    conflict_details: list[dict[str, str]] = []

    catalog = snapshot.get("catalog") if isinstance(snapshot.get("catalog"), dict) else {}
    profile_doc = snapshot.get("profile") if isinstance(snapshot.get("profile"), dict) else {}
    phase_doc = snapshot.get("phase") if isinstance(snapshot.get("phase"), dict) else {}

    # 1. Profile, Objective, Goals, Routine
    prof_section = profile_doc.get("profile") if isinstance(profile_doc.get("profile"), dict) else {}
    routine_section = profile_doc.get("routine") if isinstance(profile_doc.get("routine"), dict) else {}
    goals_section = profile_doc.get("goals") if isinstance(profile_doc.get("goals"), dict) else {}
    obj_section = profile_doc.get("objective") if isinstance(profile_doc.get("objective"), dict) else None

    if obj_section is None and isinstance(phase_doc.get("objective"), dict):
        obj_section = phase_doc["objective"]
    if not goals_section and isinstance(phase_doc.get("goal"), dict):
        goals_section = phase_doc["goal"]

    profile_payload: dict[str, Any] = {}
    prof_out: dict[str, Any] = {}
    if isinstance(prof_section.get("name"), str) and prof_section["name"].strip():
        prof_out["name"] = prof_section["name"].strip()
    if isinstance(prof_section.get("heightCm"), (int, float)):
        prof_out["heightCm"] = prof_section["heightCm"]
    if isinstance(prof_section.get("startWeightKg"), (int, float)):
        prof_out["startWeightKg"] = prof_section["startWeightKg"]
    if isinstance(prof_section.get("weightKg"), (int, float)):
        prof_out["weightKg"] = prof_section["weightKg"]
    if isinstance(prof_section.get("measures"), dict):
        m_clean = {
            k: prof_section["measures"][k]
            for k in ("waistCm", "hipCm", "chestCm", "armCm", "thighCm")
            if isinstance(prof_section["measures"].get(k), (int, float))
        }
        if m_clean:
            prof_out["measures"] = m_clean
    if prof_out:
        profile_payload["profile"] = prof_out

    routine_out: dict[str, Any] = {}
    if isinstance(routine_section.get("strengthPerWeek"), int):
        routine_out["strengthPerWeek"] = routine_section["strengthPerWeek"]
    if isinstance(routine_section.get("cardioPerWeek"), int):
        routine_out["cardioPerWeek"] = routine_section["cardioPerWeek"]
    if routine_out:
        profile_payload["routine"] = routine_out

    if obj_section and isinstance(obj_section.get("analysisType"), str):
        obj_out: dict[str, Any] = {"analysisType": obj_section["analysisType"]}
        if isinstance(obj_section.get("name"), str) and obj_section["name"].strip():
            obj_out["name"] = obj_section["name"].strip()
        if isinstance(obj_section.get("reason"), str) and obj_section["reason"].strip():
            obj_out["reason"] = obj_section["reason"].strip()
        profile_payload["objective"] = obj_out
        counts["objectives"] += 1

    goals_out: dict[str, Any] = {}
    for k in ("kcal", "protein", "carbs", "fat", "waterL"):
        if isinstance(goals_section.get(k), (int, float)):
            goals_out[k] = goals_section[k]
    if goals_out:
        profile_payload["goals"] = goals_out
        counts["goals"] += 1

    if profile_payload:
        eff_date = (
            (obj_section or {}).get("start")
            or goals_section.get("start")
            or profile_doc.get("today")
            or catalog.get("today")
        )
        if isinstance(eff_date, str):
            profile_payload["date"] = eff_date
        p_digest = _canonical_digest(profile_payload)
        sub_id = _deterministic_id("profile", user_id, p_digest)
        if dry_run:
            existing = _existing_digest("profile", sub_id)
            if existing is not None:
                if existing == p_digest:
                    skipped_identical += 1
                else:
                    conflict_details.append(
                        {
                            "kind": "profile",
                            "submission_id": sub_id,
                            "key": str(eff_date),
                        }
                    )
            else:
                counts["profile"] += 1
                inserted += 1
        else:
            assert store is not None
            complete_onb = bool(obj_section and goals_out.get("kcal") and goals_out.get("protein"))
            p_receipt = store.upsert_profile(
                user_id,
                sub_id,
                p_digest,
                profile_payload,
                complete_onboarding=complete_onb,
            )
            if p_receipt.status == "conflict":
                conflict_details.append({"kind": "profile", "submission_id": sub_id, "key": str(eff_date)})
            elif p_receipt.replayed:
                skipped_identical += 1
            else:
                counts["profile"] += 1
                inserted += 1

    # 2. Exercises catalog
    for ex in catalog.get("exercises") or []:
        if isinstance(ex, dict) and isinstance(ex.get("name"), str) and ex["name"].strip():
            counts["exercises"] += 1
            if not dry_run:
                assert store is not None
                store.upsert_exercise(user_id, ex["name"], str(ex.get("group") or ""))

    # 3. Training plan (sessions + plan exercises)
    sessions = [s.strip() for s in (catalog.get("sessions") or []) if isinstance(s, str) and s.strip()]
    plan_exercises: list[dict[str, Any]] = []
    for row in catalog.get("plan") or []:
        if not isinstance(row, dict) or not row.get("exercise"):
            continue
        plan_exercises.append(
            {
                "session": str(row.get("session") or (sessions[0] if sessions else "A")),
                "exercise": str(row["exercise"]),
                "group": str(row.get("group") or ""),
                "work_sets": row.get("sets"),
                "reps_min": row.get("repsMin"),
                "reps_max": row.get("repsMax"),
                "rir_max": row.get("rirMax"),
                "rest_s": row.get("restS"),
                "alternative": row.get("alternative"),
                "prescription": row.get("prescription"),
            }
        )
    if sessions or plan_exercises:
        counts["sessions"] = len(sessions)
        counts["plan_exercises"] = len(plan_exercises)
        if not dry_run:
            assert store is not None
            store.replace_training_plan(
                user_id,
                "Plano importado",
                sessions,
                plan_exercises,
                plan_id=f"IMP_{user_id[:12]}",
            )

    # 4. User custom foods (skip unmodified TACO entries)
    for row in catalog.get("foodTable") or []:
        if not isinstance(row, list) or len(row) < 7 or not isinstance(row[0], str):
            continue
        fname = row[0].strip()
        if not fname or food_norm(fname) in _TACO_NORM_SET:
            continue
        counts["user_foods"] += 1
        if not dry_run:
            assert store is not None
            store.upsert_user_food(
                user_id,
                fname,
                str(row[1]),
                float(row[2]),
                float(row[3]),
                float(row[4]),
                float(row[5]),
                float(row[6]),
                row[7] if len(row) > 7 and isinstance(row[7], str) else None,
                float(row[8]) if len(row) > 8 and isinstance(row[8], (int, float)) else None,
            )

    # 5. Food favorites
    for fav in catalog.get("favorites") or []:
        if isinstance(fav, str) and fav.strip():
            counts["food_favorites"] += 1
            if not dry_run:
                assert store is not None
                store.upsert_food_favorite(user_id, fav.strip(), [])
        elif isinstance(fav, dict) and isinstance(fav.get("name"), str) and fav["name"].strip():
            counts["food_favorites"] += 1
            if not dry_run:
                assert store is not None
                store.upsert_food_favorite(
                    user_id,
                    fav["name"].strip(),
                    fav.get("items") if isinstance(fav.get("items"), list) else [],
                    float(fav.get("kcal") or 0),
                    float(fav.get("protein") or fav.get("protein_g") or 0),
                    float(fav.get("carbs") or fav.get("carbs_g") or 0),
                    float(fav.get("fat") or fav.get("fat_g") or 0),
                )

    # 6. Workouts
    for wk in _extract_workout_sessions(snapshot):
        wdate = wk.get("date")
        wsession = wk.get("session")
        exercises = wk.get("exercises")
        if not isinstance(wdate, str) or not isinstance(wsession, str) or not isinstance(exercises, list):
            continue
        payload = {
            "date": wdate,
            "session": wsession,
            "complete": bool(wk.get("complete", wk.get("state") == "Concluído")),
            "exercises": exercises,
        }
        key = f"{wdate}:{wsession}"
        sub_id = _deterministic_id("workout", user_id, key)
        digest = _canonical_digest(payload)
        if dry_run:
            existing = _existing_digest("workout", sub_id)
            if existing is not None:
                if existing == digest:
                    skipped_identical += 1
                else:
                    conflict_details.append({"kind": "workout", "submission_id": sub_id, "key": key})
            else:
                counts["workouts"] += 1
                inserted += 1
        else:
            assert store is not None
            wk_receipt = store.upsert_workout(user_id, sub_id, digest, payload)
            if not wk_receipt.matches:
                conflict_details.append({"kind": "workout", "submission_id": sub_id, "key": key})
            elif wk_receipt.replayed:
                skipped_identical += 1
            else:
                counts["workouts"] += 1
                inserted += 1

    # 7. Diary days (meals, water, body check-ins)
    ts = int(time.time())
    for day in _extract_diary_days(snapshot):
        dstr = day.get("date")
        if not isinstance(dstr, str):
            continue
        # Body check-in (weight & measures)
        weight = day.get("weightKg") if isinstance(day.get("weightKg"), (int, float)) else None
        measures = day.get("measures") if isinstance(day.get("measures"), dict) else {}
        waist = (
            measures.get("waistCm")
            if isinstance(measures.get("waistCm"), (int, float))
            else day.get("waistCm")
        )
        hip = measures.get("hipCm") if isinstance(measures.get("hipCm"), (int, float)) else day.get("hipCm")
        chest = (
            measures.get("chestCm")
            if isinstance(measures.get("chestCm"), (int, float))
            else day.get("chestCm")
        )
        arm = measures.get("armCm") if isinstance(measures.get("armCm"), (int, float)) else day.get("armCm")
        thigh = (
            measures.get("thighCm")
            if isinstance(measures.get("thighCm"), (int, float))
            else day.get("thighCm")
        )
        if any(isinstance(v, (int, float)) for v in (weight, waist, hip, chest, arm, thigh)):
            counts["body_checkins"] += 1
            if not dry_run:
                assert store is not None
                store.upsert_body_checkin(
                    user_id,
                    dstr,
                    weight_kg=float(weight) if isinstance(weight, (int, float)) else None,
                    waist_cm=float(waist) if isinstance(waist, (int, float)) else None,
                    hip_cm=float(hip) if isinstance(hip, (int, float)) else None,
                    chest_cm=float(chest) if isinstance(chest, (int, float)) else None,
                    arm_cm=float(arm) if isinstance(arm, (int, float)) else None,
                    thigh_cm=float(thigh) if isinstance(thigh, (int, float)) else None,
                    now=ts,
                )

        # Water
        water_l = day.get("waterL")
        if isinstance(water_l, (int, float)) and water_l > 0:
            w_payload = {"date": dstr, "waterL": float(water_l)}
            sub_id = _deterministic_id("water", user_id, dstr)
            w_digest = _canonical_digest(w_payload)
            if dry_run:
                existing = _existing_digest("water", sub_id)
                if existing is not None:
                    if existing == w_digest:
                        skipped_identical += 1
                    else:
                        conflict_details.append({"kind": "water", "submission_id": sub_id, "key": dstr})
                else:
                    counts["water_days"] += 1
                    inserted += 1
            else:
                assert store is not None
                w_receipt = store.upsert_water(user_id, sub_id, w_digest, w_payload, now=ts)
                if not w_receipt.matches:
                    conflict_details.append({"kind": "water", "submission_id": sub_id, "key": dstr})
                elif w_receipt.replayed:
                    skipped_identical += 1
                else:
                    counts["water_days"] += 1
                    inserted += 1

        # Meals: detailed per-meal items when present (e.g. offline JSON), otherwise synthesize a
        # deterministic daily summary meal from Sheet4 diary.range totals (kcal/protein/carbs/fat).
        raw_meals = day.get("meals")
        detailed_meals = [
            (idx, meal)
            for idx, meal in enumerate(raw_meals if isinstance(raw_meals, list) else [])
            if isinstance(meal, dict) and isinstance(meal.get("items"), list) and meal["items"]
        ]
        if detailed_meals:
            for idx, meal in detailed_meals:
                mname = meal.get("meal") or meal.get("name") or "Outro"
                mitems = meal["items"]
                m_payload = {"date": dstr, "meal": str(mname), "items": mitems}
                mkey = f"{dstr}:{idx}:{mname}"
                sub_id = _deterministic_id("meal", user_id, mkey)
                m_digest = _canonical_digest(m_payload)
                if dry_run:
                    existing = _existing_digest("food", sub_id)
                    if existing is not None:
                        if existing == m_digest:
                            skipped_identical += 1
                        else:
                            conflict_details.append({"kind": "food", "submission_id": sub_id, "key": mkey})
                    else:
                        counts["meals"] += 1
                        inserted += 1
                else:
                    assert store is not None
                    m_receipt = store.add_meal(user_id, sub_id, m_digest, m_payload, now=ts)
                    if not m_receipt.matches:
                        conflict_details.append({"kind": "food", "submission_id": sub_id, "key": mkey})
                    elif m_receipt.replayed:
                        skipped_identical += 1
                    else:
                        counts["meals"] += 1
                        inserted += 1
        else:
            kcal = (
                float(day["kcal"]) if isinstance(day.get("kcal"), (int, float)) and day["kcal"] > 0 else 0.0
            )
            protein = (
                float(day["protein"])
                if isinstance(day.get("protein"), (int, float)) and day["protein"] > 0
                else 0.0
            )
            carbs = (
                float(day["carbs"])
                if isinstance(day.get("carbs"), (int, float)) and day["carbs"] > 0
                else 0.0
            )
            fat = float(day["fat"]) if isinstance(day.get("fat"), (int, float)) and day["fat"] > 0 else 0.0
            if any(v > 0 for v in (kcal, protein, carbs, fat)):
                summary_item: dict[str, Any] = {
                    "description": "Resumo diário importado da Sheet4",
                    "kcal": round(kcal, 2),
                    "protein": round(protein, 2),
                    "carbs": round(carbs, 2),
                    "fat": round(fat, 2),
                }
                if isinstance(day.get("fiber"), (int, float)) and day["fiber"] > 0:
                    summary_item["fiber"] = round(float(day["fiber"]), 2)
                m_payload = {
                    "date": dstr,
                    "meal": "Resumo importado",
                    "items": [summary_item],
                }
                mkey = f"{dstr}:daily-summary"
                sub_id = _deterministic_id("meal", user_id, mkey)
                m_digest = _canonical_digest(m_payload)
                if dry_run:
                    existing = _existing_digest("food", sub_id)
                    if existing is not None:
                        if existing == m_digest:
                            skipped_identical += 1
                        else:
                            conflict_details.append({"kind": "food", "submission_id": sub_id, "key": mkey})
                    else:
                        counts["meals"] += 1
                        counts["daily_meal_summaries"] += 1
                        inserted += 1
                else:
                    assert store is not None
                    m_receipt = store.add_meal(
                        user_id,
                        sub_id,
                        m_digest,
                        m_payload,
                        precomputed_macros=(kcal, protein, carbs, fat),
                        now=ts,
                    )
                    if not m_receipt.matches:
                        conflict_details.append({"kind": "food", "submission_id": sub_id, "key": mkey})
                    elif m_receipt.replayed:
                        skipped_identical += 1
                    else:
                        counts["meals"] += 1
                        counts["daily_meal_summaries"] += 1
                        inserted += 1

    return {
        "counts": counts,
        "inserted": inserted,
        "skipped_identical": skipped_identical,
        "conflicts": len(conflict_details),
        "conflict_details": conflict_details,
        "db_exists": db_exists,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, required=True, help="Path to SQLite database file")
    parser.add_argument("--slug", required=True, help="Target user slug (must already exist)")
    parser.add_argument(
        "--pepper-env",
        default="SHAPE_SESSION_PEPPER",
        help="Environment variable holding session pepper (default: SHAPE_SESSION_PEPPER)",
    )
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--from-json", type=Path, help="Offline JSON snapshot file")
    source.add_argument("--sheet-url", help="Apps Script Sheet Web App URL (read-only)")
    parser.add_argument(
        "--sheet-key-env",
        default="SHEET_API_KEY",
        help="Environment variable holding Sheet API key (used with --sheet-url)",
    )
    parser.add_argument(
        "--days",
        type=int,
        default=365,
        help="Number of days to fetch from sheet for workout/diary ranges (default: 365)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Inspect and report counts without writing",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    pepper = os.getenv(args.pepper_env, "").strip()
    if len(pepper) < 16:
        pepper = _IMPORT_FALLBACK_PEPPER

    try:
        if args.from_json:
            snapshot = json.loads(args.from_json.read_text(encoding="utf-8"))
        else:
            sheet_key = os.getenv(args.sheet_key_env, "").strip()
            if not sheet_key:
                print(
                    json.dumps(
                        {"error": f"missing env var {args.sheet_key_env}"},
                        ensure_ascii=False,
                    ),
                    file=sys.stderr,
                )
                return 1
            snapshot = asyncio.run(fetch_sheet_snapshot(args.sheet_url, sheet_key, days=args.days))
    except (RuntimeError, httpx.HTTPError, OSError, ValueError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1

    try:
        if args.dry_run:
            result = import_snapshot(None, args.slug, snapshot, dry_run=True, db_path=args.db)
        else:
            store = SqliteShapeStore(args.db, pepper)
            result = import_snapshot(store, args.slug, snapshot, dry_run=False)
    except (ValueError, KeyError, RuntimeError, sqlite3.Error) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1

    out_doc: dict[str, Any] = {
        "slug": args.slug,
        "dry_run": bool(args.dry_run),
        "db_exists": result["db_exists"],
        "counts": result["counts"],
        "inserted": result["inserted"],
        "skipped_identical": result["skipped_identical"],
        "conflicts": result["conflicts"],
    }
    if result["conflict_details"]:
        out_doc["conflict_details"] = result["conflict_details"]
    if args.dry_run and not result["db_exists"]:
        out_doc["note"] = "database file does not exist; validated snapshot in memory without creating file"

    print(json.dumps(out_doc, ensure_ascii=False, indent=2))
    return 1 if result["conflicts"] > 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
