"""Load progression suggestion for one exercise (spec bloco 2, section 3). Pure, no I/O, no LLM.

`history` is a list of sessions, one dict per session, in any order:
    {"date": "YYYY-MM-DD", "work": [{"kg", "reps", "rir"?, "rpe"?, "type"?}], "pain"?, "source"?}
`prescription` is {"reps_min", "reps_max", "rir_max"} from the training plan.
The caller passes only sessions that were not undone.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any, Literal, TypedDict

HISTORY_DAYS = 35
STALE_AFTER_DAYS = 21
DEFAULT_RIR_TARGET = 2
BODYWEIGHT_MAX_REPS = 30
LIGHT_STEP_RATIO = 0.10
LIGHT_EXTRA_REPS = 2
SHORTCUT_EXTRA_REPS = 2
MAX_KG = 1000.0
MAX_REPS = 100

_REPS_ONLY_EQUIPMENT = frozenset({"peso_corporal", "elastico"})
_STEP_KG = {
    "barra": 2.5,
    "smith": 2.5,
    "halter": 2.0,
    "maquina": 5.0,
    "polia": 5.0,
    "kettlebell": 4.0,
    "anilha": 2.5,
}
_DEFAULT_STEP_KG = 2.5
_SKIPPED_SET_TYPES = frozenset({"warmup", "dropset"})


class Suggestion(TypedDict):
    kg: float
    reps: int
    kind: Literal["load", "reps"]
    why: str


@dataclass(frozen=True)
class _Session:
    day: date
    kg: float
    reps: int
    rir: float | None
    pain: float


def rpe_to_rir(rpe: float | None) -> float | None:
    """RIR from an imported RPE; None outside the 5..10 range."""
    value = _number(rpe)
    if value is None or not 5 <= value <= 10:
        return None
    return _clean(10 - value)


def step_kg(equipment: str | None, kg: float) -> float:
    if equipment == "halter" and kg < 10:
        return 1.0
    return _STEP_KG.get(equipment or "", _DEFAULT_STEP_KG)


def suggest(
    history: Sequence[Mapping[str, Any]],
    prescription: Mapping[str, Any] | None,
    equipment: str | None = None,
    today: date | None = None,
) -> Suggestion | None:
    """The next top set to try, or None when the data does not support a suggestion."""
    prescription = prescription or {}
    rmin = _number(prescription.get("reps_min"))
    rmax = _number(prescription.get("reps_max"))
    if rmin is None or rmax is None or not 1 <= rmin <= rmax:
        return None
    rmin, rmax = int(rmin), int(rmax)
    target = _number(prescription.get("rir_max"))
    if target is None:
        target = float(DEFAULT_RIR_TARGET)

    today = today or date.today()
    sessions = _recent_sessions(history, today)
    if not sessions or sessions[0].day == today:
        return None
    s1 = sessions[0]
    s2 = sessions[1] if len(sessions) > 1 else None

    def comfortable(session: _Session) -> bool:
        return session.rir is None or session.rir >= target

    if (
        s1.pain > 0
        or (today - s1.day).days > STALE_AFTER_DAYS
        or s1.reps < rmin
        or not comfortable(s1)
        or (s2 is not None and s2.kg != s1.kg and s1.reps < rmax)
    ):
        return None

    weight = s1.kg
    if weight == 0 or equipment in _REPS_ONLY_EQUIPMENT:
        if s1.reps >= BODYWEIGHT_MAX_REPS:
            return None
        return _more_reps(s1, f"{s1.reps} reps na última sessão; tente mais uma")

    # A day with pain isn't evidence for a two-session increase. It still counts as
    # the previous day when checking whether the load has just changed.
    two_full = (
        s2 is not None
        and not s2.pain
        and s2.kg == weight
        and s1.reps >= rmax
        and s2.reps >= rmax
        and comfortable(s2)
    )
    if two_full or s1.reps >= rmax + SHORTCUT_EXTRA_REPS:
        step = step_kg(equipment, weight)
        if step / weight > LIGHT_STEP_RATIO and s1.reps < rmax + LIGHT_EXTRA_REPS:
            return _more_reps(s1, "Carga leve: mais uma rep antes de subir o peso")
        heavier = round(weight + step, 2)
        if heavier > MAX_KG:
            return None
        if two_full and s2 is not None:
            why = _two_sessions_why(s1, s2, rmax)
        else:
            why = f"{s1.reps} reps na última sessão, acima da faixa de {rmin}–{rmax}"
        return {"kg": _clean(heavier), "reps": rmin, "kind": "load", "why": why}

    if s1.reps < rmax:
        return _more_reps(s1, f"{s1.reps} reps na última sessão; a faixa vai até {rmax}")
    return None


def _more_reps(session: _Session, why: str) -> Suggestion | None:
    if session.reps >= MAX_REPS:
        return None
    return {"kg": _clean(session.kg), "reps": session.reps + 1, "kind": "reps", "why": why}


def _two_sessions_why(s1: _Session, s2: _Session, rmax: int) -> str:
    if s1.reps == s2.reps and s1.rir is not None and s1.rir == s2.rir:
        rir = f"{_clean(s1.rir):g}".replace(".", ",")
        return f"{s1.reps} reps com RIR {rir} nas duas últimas sessões"
    return f"Chegou a {rmax} reps nas duas últimas sessões"


def _recent_sessions(history: Sequence[Mapping[str, Any]], today: date) -> list[_Session]:
    """Sessions of the last 35 days, newest first; ties keep the order given."""
    oldest = today - timedelta(days=HISTORY_DAYS)
    out: list[_Session] = []
    for entry in history:
        try:
            day = date.fromisoformat(str(entry.get("date")))
        except ValueError:
            continue
        if not oldest <= day <= today:
            continue
        top = _top_set(entry)
        if top is None:
            continue
        kg, reps, rir = top
        out.append(_Session(day, kg, reps, rir, _number(entry.get("pain")) or 0.0))
    out.sort(key=lambda s: s.day, reverse=True)
    return out


def _top_set(entry: Mapping[str, Any]) -> tuple[float, int, float | None] | None:
    """App: the first work set. Imported: the heaviest, the first one on a tie."""
    sets: list[tuple[float, int, float | None]] = []
    for item in entry.get("work") or []:
        if not isinstance(item, Mapping) or item.get("type") in _SKIPPED_SET_TYPES:
            continue
        kg = _number(item.get("kg"))
        reps = _number(item.get("reps"))
        if kg is None or reps is None or kg < 0 or reps < 1:
            continue
        # Older imports can express failure through the set type alone.
        rir = 0.0 if item.get("type") == "failure" else _number(item.get("rir"))
        if rir is None:
            rir = rpe_to_rir(item.get("rpe"))
        sets.append((round(kg, 2), int(reps), rir))
    if not sets:
        return None
    if str(entry.get("source") or "").startswith("import"):
        return max(sets, key=lambda s: s[0])
    return sets[0]


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _clean(value: float) -> float:
    """Two decimals, and an int when whole, so JSON and text show no float noise."""
    rounded = round(value, 2)
    return int(rounded) if rounded == int(rounded) else rounded
