"""Exercise name matching (spec bloco 2, section 2.4). Pure: no database, no network.

Order: the user's own alias, the canonical name, a global alias, the Hevy/Strong "Name (Equipment)"
form, and finally suggestions by token similarity. A suggestion or a tie is never a match.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

EQUIPMENT: tuple[str, ...] = (
    "barra",
    "halter",
    "maquina",
    "polia",
    "smith",
    "peso_corporal",
    "kettlebell",
    "elastico",
    "anilha",
    "outro",
)

# Hevy/Strong parenthetical (already normalized) -> catalog equipment.
_EXPORT_EQUIPMENT: dict[str, str] = {
    "barbell": "barra",
    "dumbbell": "halter",
    "cable": "polia",
    "machine": "maquina",
    "smith machine": "smith",
    "bodyweight": "peso_corporal",
    "kettlebell": "kettlebell",
    "band": "elastico",
}

MAX_SECONDARY_MUSCLES = 3
MAX_SUGGESTIONS = 3
_PARENTHESIS = re.compile(r"^(.+?)\s*\(([^()]+)\)$")
_TOKEN = re.compile(r"[a-z0-9]+")


@dataclass(frozen=True)
class ExerciseEntry:
    """One exercise the user can see. `norm` and `aliases` are already normalized; `ids` holds every
    catalog row it stands for (a custom row shadows the global one with the same name)."""

    name: str
    norm: str
    equipment: str = ""
    aliases: frozenset[str] = frozenset()
    ids: tuple[int, ...] = ()


@dataclass(frozen=True)
class ExerciseMatch:
    name: str | None = None
    exercise_id: int | None = None
    method: str | None = None  # "user_alias" | "name" | "alias" | "equipment"
    suggestions: tuple[str, ...] = ()


def _found(entry: ExerciseEntry, method: str) -> ExerciseMatch:
    return ExerciseMatch(entry.name, entry.ids[0] if entry.ids else None, method)


def _suggest(query: str, entries: Iterable[ExerciseEntry]) -> tuple[str, ...]:
    words = set(_TOKEN.findall(query))
    scored: list[tuple[float, str]] = []
    for entry in entries:
        best = 0.0
        for text in (entry.norm, *entry.aliases):
            other = set(_TOKEN.findall(text))
            if words & other:
                best = max(best, len(words & other) / len(words | other))
        if best:
            scored.append((-best, entry.name))
    return tuple(name for _, name in sorted(scored)[:MAX_SUGGESTIONS])


def match_name(
    query: str, entries: list[ExerciseEntry], user_aliases: Mapping[str, int] | None = None
) -> ExerciseMatch:
    """Match an already normalized `query` against `entries`."""
    if not query:
        return ExerciseMatch()
    wanted = (user_aliases or {}).get(query)
    if wanted is not None:
        for entry in entries:
            if wanted in entry.ids:
                return _found(entry, "user_alias")
    for entry in entries:
        if entry.norm == query:
            return _found(entry, "name")
    hits = [entry for entry in entries if query in entry.aliases]
    if len(hits) == 1:
        return _found(hits[0], "alias")
    if not hits:
        parts = _PARENTHESIS.match(query)
        if parts:
            base, word = parts.group(1), parts.group(2).strip()
            equipment = _EXPORT_EQUIPMENT.get(word)
            if equipment:
                forms = {base, f"{word} {base}", f"{base} {word}"}
                hits = [
                    entry
                    for entry in entries
                    if entry.equipment == equipment and (entry.norm in forms or entry.aliases & forms)
                ]
                if len(hits) == 1:
                    return _found(hits[0], "equipment")
    return ExerciseMatch(suggestions=_suggest(query, hits or entries))
