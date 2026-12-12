"""Hevy and Strong CSV export → Shape workouts (spec bloco 2, sections 4.1–4.3). Pure, no I/O.

Nothing here stores the file or logs its contents. Errors and warnings carry counts and line
numbers only, never names or notes. Times have no time zone: the device's clock is the local date.
"""

from __future__ import annotations

import csv
import hashlib
import io
import math
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Literal, NotRequired, TypedDict

from agent.progression import rpe_to_rir

MAX_BYTES = 5 * 1024 * 1024
MAX_ROWS = 60_000
MAX_WORKOUTS = 3_000
MAX_EXERCISES_PER_WORKOUT = 40
MAX_IMPORT_DISTINCT_EXERCISES = 500  # each one is fuzzy-matched
MAX_NAME_CHARS = 120
MAX_KG = 1000.0
MAX_REPS = 100
KG_PER_LB = 0.45359237
_MAX_WARNING_LINES = 5
_FUTURE_DATE = "data no futuro"

SetType = Literal["normal", "warmup", "dropset", "failure"]
Format = Literal["hevy", "strong"]

_WORK_TYPES = frozenset({"normal", "failure"})  # candidates for `work`, the top set and e1RM
_COUNTED_TYPES = _WORK_TYPES | {"dropset"}  # Hevy counts drop sets in weekly sets per muscle
# Some Hevy versions export 1–4, taken in the order the documentation lists the names.
_HEVY_TYPES: dict[str, SetType] = {
    "": "normal",
    "normal": "normal",
    "1": "normal",
    "warmup": "warmup",
    "2": "warmup",
    "dropset": "dropset",
    "3": "dropset",
    "failure": "failure",
    "4": "failure",
}
_STRONG_TYPES: dict[str, SetType] = {"w": "warmup", "d": "dropset", "f": "failure"}
_STRONG_NON_SETS = frozenset({"rest timer", "note"})
_REQUIRED: dict[Format, frozenset[str]] = {
    "hevy": frozenset({"title", "start_time", "exercise_title", "reps"}),
    "strong": frozenset({"date", "workout name", "exercise name", "set order", "reps"}),
}
# (column, unit it states); None means the unit comes from "weight unit" or the caller.
_WEIGHT_COLUMNS: dict[Format, tuple[tuple[str, str | None], ...]] = {
    "hevy": (("weight_kg", "kg"), ("weight_lbs", "lb")),
    "strong": (
        ("weight (kg)", "kg"),
        ("weight (lbs)", "lb"),
        ("weight (lb)", "lb"),
        ("weight", None),
    ),
}
_CARDIO_COLUMNS: dict[Format, tuple[str, ...]] = {
    "hevy": ("distance_km", "distance_miles", "duration_seconds"),
    "strong": ("distance", "distance (km)", "distance (miles)", "distance (meters)", "seconds"),
}
_UNITS = {"kg": "kg", "kgs": "kg", "lb": "lb", "lbs": "lb"}
# English and Portuguese: the first three letters are enough, full names included.
_MONTHS = {
    name: month
    for month, names in enumerate(
        (
            ("jan",),
            ("feb", "fev"),
            ("mar",),
            ("apr", "abr"),
            ("may", "mai"),
            ("jun",),
            ("jul",),
            ("aug", "ago"),
            ("sep", "set"),
            ("oct", "out"),
            ("nov",),
            ("dec", "dez"),
        ),
        start=1,
    )
    for name in names
}
_TEXT_DATE = re.compile(
    r"(\d{1,2})\s+(?:de\s+)?([^\W\d_]{3,})\.?\s+(?:de\s+)?(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?"
)


class SetEntry(TypedDict):
    kg: float
    reps: int
    rir: float | None
    rpe: float | None
    type: SetType


class WorkEntry(TypedDict):
    kg: float
    reps: int
    rir: float | None


class WarmupEntry(TypedDict):
    kg: float
    reps: int


class ExerciseEntry(TypedDict):
    name: str
    work: list[WorkEntry]  # the 2 best work sets by e1RM, in the order done
    warmup: WarmupEntry | None  # the heaviest warm-up
    sets: list[SetEntry]  # every set kept
    work_sets_count: int  # normal, failure and drop sets
    volume_kg: float  # kg × reps of work sets and drop sets


class Workout(TypedDict):
    submission_id: str
    source: str
    start_time: str
    date: str
    session_name: str
    exercises: list[ExerciseEntry]


class Skipped(TypedDict):
    cardio: int
    invalid: int
    future: NotRequired[int]  # sets dated after tomorrow; only when there are any


class ParsedImport(TypedDict):
    format: Format
    workouts: list[Workout]
    sets: int
    skipped: Skipped
    warnings: list[str]


class WorkoutCsvError(ValueError):
    """A file that cannot be imported; `status` is the HTTP status the API should answer."""

    def __init__(self, code: str, message: str, status: int = 422) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


@dataclass
class _Group:
    start_time: str
    title: str
    started: datetime
    # Both keyed by _name_key; `names` keeps the spelling seen first.
    exercises: dict[str, list[SetEntry]] = field(default_factory=dict)
    names: dict[str, str] = field(default_factory=dict)


@dataclass
class _Problems:
    lines: dict[str, list[int]] = field(default_factory=dict)

    def add(self, reason: str, line: int) -> None:
        self.lines.setdefault(reason, []).append(line)

    def warnings(self) -> list[str]:
        out = []
        for reason, lines in self.lines.items():
            shown = ", ".join(str(n) for n in lines[:_MAX_WARNING_LINES])
            more = ", …" if len(lines) > _MAX_WARNING_LINES else ""
            out.append(f"{len(lines)} × {reason} (linha {shown}{more})")
        return out


def parse_workout_csv(
    data: bytes | str,
    user_id: str,
    fmt: Literal["auto", "hevy", "strong"] = "auto",
    unit: Literal["kg", "lb"] = "kg",
    *,
    today: date | None = None,
) -> ParsedImport:
    """Parse an export. `unit` is used only by a Strong file that does not state one.

    Raises WorkoutCsvError: status 413 for a size limit, 422 for a file that cannot be read.
    """
    if fmt not in ("auto", "hevy", "strong"):
        raise WorkoutCsvError("invalid_format", "format must be auto, hevy or strong")
    if unit not in ("kg", "lb"):
        raise WorkoutCsvError("invalid_unit", "unit must be kg or lb")
    text = _decode(data)
    # One day of slack: the file has no time zone.
    latest = (today or datetime.now(UTC).date()) + timedelta(days=1)
    first_line = text.split("\n", 1)[0]
    delimiter = ";" if first_line.count(";") > first_line.count(",") else ","
    reader = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)

    try:
        header = [column.strip().lower() for column in next(reader, [])]
        source = _detect(header, fmt)
        groups: dict[tuple[str, str], _Group] = {}
        problems = _Problems()
        cardio = invalid = future = 0
        for count, cells in enumerate(reader, start=1):
            if count > MAX_ROWS:
                raise WorkoutCsvError("too_many_rows", f"more than {MAX_ROWS} rows", 413)
            if not any(cell.strip() for cell in cells):
                continue
            row = {column: cell.strip() for column, cell in zip(header, cells, strict=False)}
            outcome = _add_row(groups, row, source, unit, latest)
            if outcome == "cardio":
                cardio += 1
            elif outcome is not None:
                if outcome == _FUTURE_DATE:
                    future += 1
                else:
                    invalid += 1
                problems.add(outcome, reader.line_num)
    except csv.Error:
        raise WorkoutCsvError("invalid_csv", f"unreadable CSV near line {reader.line_num}") from None

    if len({key for group in groups.values() for key in group.exercises}) > MAX_IMPORT_DISTINCT_EXERCISES:
        raise WorkoutCsvError(
            "too_many_exercises",
            f"O arquivo tem mais de {MAX_IMPORT_DISTINCT_EXERCISES} nomes de exercício diferentes. "
            "Exporte um período menor.",
            413,
        )

    workouts: list[Workout] = []
    total_sets = over_cap = 0
    for group in sorted(groups.values(), key=lambda g: g.started):
        for name in list(group.exercises)[MAX_EXERCISES_PER_WORKOUT:]:
            over_cap += len(group.exercises.pop(name))
        total_sets += sum(len(sets) for sets in group.exercises.values())
        workouts.append(_workout(group, source, user_id))

    warnings = problems.warnings()
    if over_cap:
        warnings.append(f"{over_cap} × série além de {MAX_EXERCISES_PER_WORKOUT} exercícios no mesmo treino")
    skipped: Skipped = {"cardio": cardio, "invalid": invalid + over_cap}
    if future:
        skipped["future"] = future
    return {
        "format": source,
        "workouts": workouts,
        "sets": total_sets,
        "skipped": skipped,
        "warnings": warnings,
    }


def submission_id(source: str, start_time: str, title: str, user_id: str) -> str:
    """Deterministic, so importing the same workout again does not duplicate it."""
    key = f"{source}|{start_time}|{title}|{user_id}"
    return "imp-" + hashlib.sha256(key.encode()).hexdigest()[:32]


def _decode(data: bytes | str) -> str:
    too_large = WorkoutCsvError("too_large", "file is larger than 5 MB", 413)
    if isinstance(data, str):
        if len(data) > MAX_BYTES or len(data.encode("utf-8", "replace")) > MAX_BYTES:
            raise too_large
        return data.removeprefix("﻿")
    if len(data) > MAX_BYTES:
        raise too_large
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise WorkoutCsvError("invalid_encoding", "file is not UTF-8") from None


def _detect(header: list[str], fmt: str) -> Format:
    columns = set(header)
    candidates: tuple[Format, ...] = ("hevy", "strong")
    for source in candidates:
        if fmt not in ("auto", source):
            continue
        weights = {column for column, _ in _WEIGHT_COLUMNS[source]}
        if _REQUIRED[source] <= columns and weights & columns:
            return source
    raise WorkoutCsvError("unknown_format", "the header is not a Hevy or Strong export")


def _add_row(
    groups: dict[tuple[str, str], _Group], row: dict[str, str], source: Format, unit: str, latest: date
) -> str | None:
    """Add one set. Returns None when kept (or not a set), "cardio", or why it is invalid."""
    hevy = source == "hevy"
    order = row.get("set_type" if hevy else "set order", "").lower()
    if not hevy and order in _STRONG_NON_SETS:
        return None

    reps = _number(row.get("reps", ""), comma=not hevy)
    if reps is None or reps == 0:
        if any((_number(row.get(c, ""), comma=not hevy) or 0) > 0 for c in _CARDIO_COLUMNS[source]):
            return "cardio"
        return "série sem repetições"
    if not (1 <= reps <= MAX_REPS and reps == int(reps)):
        return "repetições fora de 1 a 100"

    kg = _weight_kg(row, source, unit)
    if kg is None or not 0 <= kg <= MAX_KG:
        return "carga ilegível ou fora de 0 a 1000 kg"

    if hevy:
        set_type = _HEVY_TYPES.get(order)
    else:
        set_type = _STRONG_TYPES.get(order) or ("normal" if order.isdecimal() else None)
    if set_type is None:
        return "tipo de série desconhecido"

    start_time = row.get("start_time" if hevy else "date", "")
    started = _parse_time(start_time)
    if started is None:
        return "data ilegível"
    if started.date() > latest:
        return _FUTURE_DATE
    title = row.get("title" if hevy else "workout name", "")
    name = _clean_name(row.get("exercise_title" if hevy else "exercise name", ""))
    if not name:
        return "exercício sem nome"

    rpe = _number(row.get("rpe", ""), comma=not hevy)
    if rpe is not None and not 1 <= rpe <= 10:
        rpe = None

    group = groups.get((start_time, title))
    if group is None:
        if len(groups) >= MAX_WORKOUTS:
            raise WorkoutCsvError("too_many_workouts", f"more than {MAX_WORKOUTS} workouts", 413)
        group = groups[(start_time, title)] = _Group(start_time, title, started)
    key = _name_key(name)
    group.names.setdefault(key, name)
    group.exercises.setdefault(key, []).append(
        {
            "kg": kg,
            "reps": int(reps),
            "rir": 0 if set_type == "failure" else rpe_to_rir(rpe),
            "rpe": rpe,
            "type": set_type,
        }
    )
    return None


def _number(raw: str, *, comma: bool) -> float | None:
    """A finite number, or None when empty or unreadable. `comma` accepts "62,5"."""
    if comma and "." not in raw:
        raw = raw.replace(",", ".")
    try:
        value = float(raw)
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def _weight_kg(row: dict[str, str], source: Format, unit: str) -> float | None:
    """Weight in kg; 0 when empty (bodyweight), None when unreadable."""
    for column, stated in _WEIGHT_COLUMNS[source]:
        raw = row.get(column, "")
        if not raw:
            continue
        value = _number(raw, comma=source == "strong")
        resolved = stated or _UNITS.get((row.get("weight unit") or unit).lower())
        if value is None or resolved is None:
            return None
        return round(value * KG_PER_LB if resolved == "lb" else value, 2)
    return 0.0


def _parse_time(raw: str) -> datetime | None:
    match = _TEXT_DATE.fullmatch(raw)
    try:
        if match is None:
            # Only the wall clock matters; an offset would make workouts impossible to sort.
            return datetime.fromisoformat(raw).replace(tzinfo=None)
        day, month_name, year, hour, minute, second = match.groups()
        month = _MONTHS.get(month_name[:3].lower())
        if month is None:
            return None
        return datetime(int(year), month, int(day), int(hour), int(minute), int(second or 0))
    except ValueError:
        return None


def _clean_name(raw: str) -> str:
    printable = "".join(c if c.isprintable() else " " for c in raw)
    return " ".join(printable.split())[:MAX_NAME_CHARS].rstrip()


def _name_key(name: str) -> str:
    """Same result as the store's `exercise_norm`: no accents, lower case, single spaces."""
    plain = re.sub(r"[̀-ͯ]", "", unicodedata.normalize("NFD", name))
    return " ".join(plain.lower().split())


def _workout(group: _Group, source: Format, user_id: str) -> Workout:
    return {
        "submission_id": submission_id(source, group.start_time, group.title, user_id),
        "source": f"import_{source}",
        "start_time": group.start_time,
        "date": group.started.date().isoformat(),
        "session_name": _clean_name(group.title) or "Treino",
        "exercises": [build_exercise(group.names[key], sets) for key, sets in group.exercises.items()],
    }


def _e1rm(item: SetEntry) -> float:
    """Epley, as the app computes it."""
    return item["kg"] if item["reps"] <= 1 else item["kg"] * (1 + item["reps"] / 30)


def build_exercise(name: str, sets: list[SetEntry]) -> ExerciseEntry:
    """One exercise from all its sets; also used when two exported names are the same exercise."""
    work = [s for s in sets if s["type"] in _WORK_TYPES]
    # Reps break the tie between bodyweight sets (e1RM 0); then the earlier set wins.
    best = sorted(range(len(work)), key=lambda i: (-_e1rm(work[i]), -work[i]["reps"], i))[:2]
    warmups = [s for s in sets if s["type"] == "warmup"]
    warmup = max(warmups, key=lambda s: (s["kg"], s["reps"]), default=None)
    return {
        "name": name,
        "work": [{"kg": work[i]["kg"], "reps": work[i]["reps"], "rir": work[i]["rir"]} for i in sorted(best)],
        "warmup": None if warmup is None else {"kg": warmup["kg"], "reps": warmup["reps"]},
        "sets": sets,
        "work_sets_count": sum(s["type"] in _COUNTED_TYPES for s in sets),
        "volume_kg": round(sum(s["kg"] * s["reps"] for s in sets if s["type"] != "warmup"), 2),
    }
