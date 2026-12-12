"""Share a training plan by link (spec bloco 3, section 5). Pure: no database, no network.

A shared snapshot is built from an allow-list: plan name, session names and, per active exercise,
name, muscle group, sets, reps, RIR and rest. Nothing else leaves the author's account.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable
from typing import Any

NO_RANGE_PRESCRIPTION = "Sem faixa definida"  # our own text, never the author's
TEXT_MAX_LEN = 80
_CODE_RE = re.compile(r"[A-HJ-NP-Z2-9]{12}")  # LEAGUE_INVITE_ALPHABET, 12 characters

# Port of hasPrivateMetricText / isSafeExerciseName (apps/miniapp/src/share-card.js).
_PRIVATE_UNIT_RE = re.compile(
    r"\d+(?:[.,]\d+)?\s*(?:%|kg|kgs|quilos?|kilos?|lb|lbs|libras?|cm|mm|kcal|cal|calorias?|gr?|gramas?"
    r"|mg|ml)(?=$|[^a-z])|\d+(?:[.,]\d+)?\s*%",
    re.IGNORECASE,
)
_PRIVATE_KEYWORD_RE = re.compile(
    r"(?:^|[^a-z])(?:bf|body\s*fat|gordura|imc|bmi|peso|massa\s*(?:magra|gorda|corporal|muscular)"
    r"|cintura|quadril|abdom(?:en|inal)?|torax|kcal|calorias?|proteinas?|carbos?|carboidratos?|macros?"
    r"|fibras?|kgs?|quilos?|kilos?|lbs?|libras?|gramas?)(?=$|[^a-z])",
    re.IGNORECASE,
)
_LARGE_NUMBER_RE = re.compile(r"(?:^|[^a-z0-9])\d{2,}(?:[.,]\d+)?(?=$|[^a-z0-9])", re.IGNORECASE)
# "80x5", "80k", "5x80": sets/load shorthands glued to letters, missed by the unit pattern
_LOAD_SHORTHAND_RE = re.compile(r"\d{2,}(?:[.,]\d+)?\s*[xk](?![a-z])|\d\s*x\s*\d{2,}", re.IGNORECASE)
_ANGLE_RE = re.compile(r"(^|\D)(30|45|90)\s*°")
# Training vocabulary ("Peso Morto", "Abdominal na polia"): without a number it is not a measure.
_TRAINING_WORDS_RE = re.compile(
    r"(^|[^a-z])(?:peso|abdom(?:en|inal)?|quadril|torax)(?=$|[^a-z])", re.IGNORECASE
)


def has_private_metric_text(raw: str) -> bool:
    """True when a free-text name looks like it carries a load, a body measure or a macro."""
    folded = unicodedata.normalize("NFD", unicodedata.normalize("NFKC", raw or ""))
    folded = re.sub(r"[̀-ͯ]", "", folded)
    folded = _ANGLE_RE.sub(r"\1", folded)
    if not any(char.isdigit() for char in folded):
        folded = _TRAINING_WORDS_RE.sub(r"\1", folded)
    return any(
        pattern.search(folded)
        for pattern in (_PRIVATE_UNIT_RE, _PRIVATE_KEYWORD_RE, _LARGE_NUMBER_RE, _LOAD_SHORTHAND_RE)
    )


def normalize_code(raw: Any) -> str | None:
    """The 12-character code, or None. Spaces, dashes and lower case are forgiven."""
    if not isinstance(raw, str) or len(raw) > 64:
        return None
    code = re.sub(r"[\s-]", "", raw).upper()
    return code if _CODE_RE.fullmatch(code) else None


def share_text(raw: Any) -> str:
    """A name as the plan validator accepts it: printable, single spaces, at most 80 characters."""
    kept = "".join(char for char in str(raw or "") if char.isprintable() or char.isspace())
    return " ".join(kept.split())[:TEXT_MAX_LEN].strip()


def _in_range(value: Any, low: float, high: float) -> bool:
    return isinstance(value, int | float) and low <= value <= high


def has_full_range(exercise: dict[str, Any]) -> bool:
    return all(exercise.get(key) is not None for key in ("setsTarget", "repsMin", "repsMax"))


def _warning(code: str, session: str, exercise: str, message: str) -> dict[str, str]:
    return {"code": code, "session": session, "exercise": exercise, "message": message}


def range_warnings(snapshot: dict[str, Any]) -> list[dict[str, str]]:
    return [
        _warning(
            "no_range",
            session["name"],
            exercise["name"],
            f"“{exercise['name']}” vai sem faixa de séries e repetições.",
        )
        for session in snapshot["sessions"]
        for exercise in session["exercises"]
        if not has_full_range(exercise)
    ]


def build_snapshot(
    plan: dict[str, Any], group_of: Callable[[str, str], str | None]
) -> tuple[dict[str, Any], list[dict[str, str]]]:
    """Turn the store's plan into what the link carries, plus warnings about what was left out.

    `group_of(name, stored_group)` returns the canonical muscle group, or None when unknown."""
    warnings: list[dict[str, str]] = []
    sessions: list[dict[str, Any]] = []
    for session in plan["sessions"]:
        session_name = share_text(session["name"])
        exercises: list[dict[str, Any]] = []
        for row in session["exercises"]:
            if not row.get("active", True):
                continue
            name = share_text(row["name"])
            if not name:
                continue
            group = group_of(name, row.get("muscleGroup") or "")
            if group is None:
                warnings.append(
                    _warning(
                        "no_group",
                        session_name,
                        name,
                        f"“{name}” fica de fora: defina o grupo muscular na ficha para enviar.",
                    )
                )
                continue
            sets, low, high = row.get("setsTarget"), row.get("repsMin"), row.get("repsMax")
            rir, rest = row.get("rirTarget"), row.get("restSeconds")
            item: dict[str, Any] = {
                "name": name,
                "muscleGroup": group,
                "setsTarget": sets if _in_range(sets, 1, 20) else None,
                "repsMin": low if _in_range(low, 1, 100) else None,
                "repsMax": high if _in_range(high, 1, 200) else None,
                "rirTarget": rir if _in_range(rir, 0, 10) else None,
                "restSeconds": rest if _in_range(rest, 15, 600) else None,
            }
            if (
                item["repsMin"] is not None
                and item["repsMax"] is not None
                and item["repsMax"] < item["repsMin"]
            ):
                item["repsMin"] = item["repsMax"] = None
            if any(
                row.get(key) is not None and item[key] is None
                for key in ("setsTarget", "repsMin", "repsMax", "rirTarget", "restSeconds")
            ):
                warnings.append(
                    _warning(
                        "value_omitted",
                        session_name,
                        name,
                        f"“{name}” tem um número fora do limite, que não será enviado.",
                    )
                )
            exercises.append(item)
        sessions.append({"name": session_name, "exercises": exercises})
    snapshot = {"name": share_text(plan["name"]) or "Minha Ficha", "sessions": sessions}
    return snapshot, warnings + range_warnings(snapshot)


def privacy_warnings(snapshot: dict[str, Any], is_own: Callable[[str], bool]) -> list[dict[str, str]]:
    """Free-text names that look like they carry a load or a measure. Catalog names are skipped."""
    found: dict[tuple[str, str], dict[str, str]] = {}

    def check(field: str, text: str) -> None:
        if has_private_metric_text(text):
            found.setdefault((field, text), {"field": field, "text": text})

    check("plan", snapshot["name"])
    for session in snapshot["sessions"]:
        check("session", session["name"])
        for exercise in session["exercises"]:
            if is_own(exercise["name"]):
                check("exercise", exercise["name"])
    return list(found.values())


def plan_payload(snapshot: Any) -> dict[str, Any]:
    """The snapshot in the shape of `PUT /api/plan`, so the same validator checks it.

    That validator wants a range or a prescription, so a rangeless exercise carries our own text.
    A snapshot of the wrong shape yields a payload the validator refuses."""
    if not isinstance(snapshot, dict) or not isinstance(snapshot.get("sessions"), list):
        return {"sessions": None}
    sessions: list[Any] = []
    for session in snapshot["sessions"]:
        if not isinstance(session, dict) or not isinstance(session.get("exercises"), list):
            return {"sessions": None}
        exercises: list[Any] = []
        for row in session["exercises"]:
            if not isinstance(row, dict):
                return {"sessions": None}
            item = {
                key: row.get(key)
                for key in (
                    "name",
                    "muscleGroup",
                    "setsTarget",
                    "repsMin",
                    "repsMax",
                    "rirTarget",
                    "restSeconds",
                )
            }
            if not has_full_range(item):
                item["prescription"] = NO_RANGE_PRESCRIPTION
            exercises.append(item)
        sessions.append({"name": session.get("name"), "exercises": exercises})
    return {"name": snapshot.get("name"), "sessions": sessions}
