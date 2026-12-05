"""Idempotent read-only importer from Google Sheet API (or offline JSON snapshot) into SqliteShapeStore."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import os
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
from agent.storage.sqlite_store import SqliteShapeStore, food_norm  # noqa: E402

_IMPORT_FALLBACK_PEPPER = "shape-import-cli-non-session-pepper"
_TACO_NORM_SET = frozenset(food_norm(name) for name in TACO_NAMES)


def _deterministic_id(kind: str, user_id: str, key: str) -> str:
    return hashlib.sha256(f"sheet-import:{kind}:{user_id}:{key}".encode()).hexdigest()[:32]


def _canonical_digest(obj: Any) -> str:
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


async def fetch_sheet_snapshot(sheet_url: str, sheet_key: str, *, days: int = 365) -> dict[str, Any]:
    """Read-only fetch of catalog, profile, phase, workout_range and diary_range from SheetClient."""
    async with httpx.AsyncClient() as http:
        client = SheetClient(sheet_url, sheet_key, http)
        cat_resp = await client.catalog()
        catalog = cat_resp.get("result") if cat_resp.get("ok") is True else {}
        today_str = (
            catalog.get("today")
            if isinstance(catalog, dict) and isinstance(catalog.get("today"), str)
            else date.today().isoformat()
        )
        today_dt = date.fromisoformat(today_str)
        start_str = (today_dt - timedelta(days=max(1, days))).isoformat()

        prof_resp = await client.profile_get()
        profile = prof_resp.get("result") if prof_resp.get("ok") is True else {}
        phase_resp = await client.phase(today_str)
        phase = phase_resp.get("result") if phase_resp.get("ok") is True else {}
        wk_resp = await client.workout_range(start_str, today_str)
        workouts = wk_resp.get("result") if wk_resp.get("ok") is True else {}
        diary_resp = await client.diary_range(start_str, today_str)
        diary = diary_resp.get("result") if diary_resp.get("ok") is True else {}

    return {
        "catalog": catalog if isinstance(catalog, dict) else {},
        "profile": profile if isinstance(profile, dict) else {},
        "phase": phase if isinstance(phase, dict) else {},
        "workouts": workouts if isinstance(workouts, dict) else {},
        "diary": diary if isinstance(diary, dict) else {},
    }


def _extract_workout_sessions(snapshot: dict[str, Any]) -> list[dict[str, Any]]:
    raw = snapshot.get("workouts")
    if isinstance(raw, list):
        return [w for w in raw if isinstance(w, dict)]
    if isinstance(raw, dict):
        for key in ("sessions", "workouts", "rows", "items"):
            val = raw.get(key)
            if isinstance(val, list):
                return [w for w in val if isinstance(w, dict)]
    return []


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


def import_snapshot(
    store: SqliteShapeStore,
    slug: str,
    snapshot: dict[str, Any],
    *,
    dry_run: bool = False,
) -> dict[str, int]:
    """Import *snapshot* into *store* for user *slug* idempotently. Returns summary counts."""
    user = store.get_user_by_slug(slug)
    if user is None:
        raise KeyError(f"user not found: {slug} (create the user first with shape_admin.py)")
    user_id = user.id

    counts: dict[str, int] = {
        "profile": 0,
        "objectives": 0,
        "goals": 0,
        "sessions": 0,
        "plan_exercises": 0,
        "exercises": 0,
        "workouts": 0,
        "meals": 0,
        "water_days": 0,
        "body_checkins": 0,
        "user_foods": 0,
        "food_favorites": 0,
    }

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
        counts["profile"] = 1
        eff_date = (
            (obj_section or {}).get("start")
            or goals_section.get("start")
            or profile_doc.get("today")
            or catalog.get("today")
        )
        if isinstance(eff_date, str):
            profile_payload["date"] = eff_date
        if not dry_run:
            sub_id = _deterministic_id("profile", user_id, _canonical_digest(profile_payload))
            store.upsert_profile(
                user_id,
                sub_id,
                _canonical_digest(profile_payload),
                profile_payload,
                complete_onboarding=bool(obj_section and goals_out.get("kcal") and goals_out.get("protein")),
            )

    # 2. Exercises catalog
    for ex in catalog.get("exercises") or []:
        if isinstance(ex, dict) and isinstance(ex.get("name"), str) and ex["name"].strip():
            counts["exercises"] += 1
            if not dry_run:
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
                store.upsert_food_favorite(user_id, fav.strip(), [])
        elif isinstance(fav, dict) and isinstance(fav.get("name"), str) and fav["name"].strip():
            counts["food_favorites"] += 1
            if not dry_run:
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
        counts["workouts"] += 1
        if not dry_run:
            store.upsert_workout(user_id, sub_id, _canonical_digest(payload), payload)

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
            counts["water_days"] += 1
            if not dry_run:
                w_payload = {"date": dstr, "waterL": float(water_l)}
                sub_id = _deterministic_id("water", user_id, dstr)
                store.upsert_water(user_id, sub_id, _canonical_digest(w_payload), w_payload, now=ts)

        # Meals
        for idx, meal in enumerate(day.get("meals") or []):
            if not isinstance(meal, dict):
                continue
            mname = meal.get("meal") or meal.get("name") or "Outro"
            mitems = meal.get("items")
            if not isinstance(mitems, list) or not mitems:
                continue
            counts["meals"] += 1
            if not dry_run:
                m_payload = {"date": dstr, "meal": str(mname), "items": mitems}
                sub_id = _deterministic_id("meal", user_id, f"{dstr}:{idx}:{mname}")
                store.add_meal(user_id, sub_id, _canonical_digest(m_payload), m_payload, now=ts)

    return counts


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
    parser.add_argument("--dry-run", action="store_true", help="Inspect and report counts without writing")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    pepper = os.getenv(args.pepper_env, "").strip()
    if len(pepper) < 16:
        pepper = _IMPORT_FALLBACK_PEPPER

    if args.from_json:
        snapshot = json.loads(args.from_json.read_text(encoding="utf-8"))
    else:
        sheet_key = os.getenv(args.sheet_key_env, "").strip()
        if not sheet_key:
            print(
                json.dumps({"error": f"missing env var {args.sheet_key_env}"}, ensure_ascii=False),
                file=sys.stderr,
            )
            return 1
        snapshot = asyncio.run(fetch_sheet_snapshot(args.sheet_url, sheet_key, days=args.days))

    store = SqliteShapeStore(args.db, pepper)
    try:
        counts = import_snapshot(store, args.slug, snapshot, dry_run=args.dry_run)
    except (ValueError, KeyError) as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1

    print(
        json.dumps(
            {
                "slug": args.slug,
                "dry_run": bool(args.dry_run),
                "counts": counts,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
