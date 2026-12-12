"""Build the packaged exercise catalog JSON from the human-edited CSV (stdlib only).

Source of truth: ``src/agent/data/exercises.shape-br.csv`` (one row per exercise, reviewed by a
person and a coach). This script validates the rows and writes ``exercises.shape-br.json``, which the
backend loads. Run it after every CSV edit and commit both files:

    uv run python scripts/build_exercise_catalog.py          # validate + write JSON
    uv run python scripts/build_exercise_catalog.py --check  # validate + fail if JSON is stale

CSV columns: ``slug, nome, apelidos_pt, apelidos_en, primario, secundarios, equipamento, ref``.
List fields use ``|``. ``ref`` is the id of the closest entry in free-exercise-db (The Unlicense,
public domain), used only as a reference for English name, muscles and equipment.
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any

DATA_DIR = Path(__file__).resolve().parents[1] / "src" / "agent" / "data"
CSV_PATH = DATA_DIR / "exercises.shape-br.csv"
JSON_PATH = DATA_DIR / "exercises.shape-br.json"

COLUMNS = ("slug", "nome", "apelidos_pt", "apelidos_en", "primario", "secundarios", "equipamento", "ref")

# Must equal agent.storage.sqlite_store.MUSCLE_GROUPS (checked by tests). Kept here so the script
# stays stdlib-only and runnable without importing the app.
MUSCLE_GROUPS = (
    "Peito",
    "Costas",
    "Ombros",
    "Bíceps",
    "Tríceps",
    "Antebraços",
    "Abdômen",
    "Trapézio",
    "Lombar",
    "Quadríceps",
    "Posteriores",
    "Glúteos",
    "Adutores",
    "Panturrilhas",
)
EQUIPMENT = (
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
MAX_EXERCISES = 400
MAX_SECONDARY = 3
REFERENCE = {
    "name": "free-exercise-db",
    "url": "https://github.com/yuhonas/free-exercise-db",
    "license": "Unlicense",
    "commit": "1932bd844ae839ec2d9bcdc95be43f49636ee0d4",
}

_SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_REF_RE = re.compile(r"^[A-Za-z0-9_\-]+$")


def norm(text: str) -> str:
    """Same rule as agent.storage.sqlite_store.exercise_norm: no accents, lowercase, single spaces."""
    plain = re.sub(r"[̀-ͯ]", "", unicodedata.normalize("NFD", text))
    return " ".join(plain.lower().split())


def split_list(value: str) -> list[str]:
    return [item.strip() for item in value.split("|")] if value.strip() else []


def read_rows(path: Path = CSV_PATH) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        if tuple(reader.fieldnames or ()) != COLUMNS:
            raise ValueError(f"CSV header must be {','.join(COLUMNS)}; got {reader.fieldnames}")
        rows: list[dict[str, str]] = []
        for row in reader:
            if None in row:
                raise ValueError(f"line {reader.line_num}: more columns than the header (check stray commas)")
            rows.append({key: (row.get(key) or "") for key in COLUMNS})
        return rows


def validate(rows: list[dict[str, str]]) -> list[str]:
    """Return a list of human-readable problems (empty when the catalog is valid)."""
    errors: list[str] = []
    if len(rows) > MAX_EXERCISES:
        errors.append(f"{len(rows)} exercises; limit is {MAX_EXERCISES}")
    slugs: dict[str, int] = {}
    names: dict[str, str] = {}
    for line, row in enumerate(rows, start=2):
        where = f"line {line} ({row['slug'] or row['nome']})"
        slug, name = row["slug"], row["nome"]
        if not _SLUG_RE.fullmatch(slug):
            errors.append(f"{where}: slug must be kebab-case ascii")
        if slug in slugs:
            errors.append(f"{where}: slug repeated from line {slugs[slug]}")
        slugs.setdefault(slug, line)
        if not name or name != name.strip() or "  " in name:
            errors.append(f"{where}: name is empty or has stray spaces")
        key = norm(name)
        if key in names:
            errors.append(f"{where}: name collides with {names[key]!r} after normalization")
        names.setdefault(key, slug)
        primary = row["primario"]
        if primary not in MUSCLE_GROUPS:
            errors.append(f"{where}: primary muscle {primary!r} not in MUSCLE_GROUPS")
        secondary = split_list(row["secundarios"])
        for muscle in secondary:
            if muscle not in MUSCLE_GROUPS:
                errors.append(f"{where}: secondary muscle {muscle!r} not in MUSCLE_GROUPS")
        if primary in secondary:
            errors.append(f"{where}: secondary repeats the primary muscle")
        if len(set(secondary)) != len(secondary):
            errors.append(f"{where}: secondary muscles repeated")
        if len(secondary) > MAX_SECONDARY:
            errors.append(f"{where}: more than {MAX_SECONDARY} secondary muscles")
        if row["equipamento"] not in EQUIPMENT:
            errors.append(f"{where}: equipment {row['equipamento']!r} not allowed")
        if row["ref"] and not _REF_RE.fullmatch(row["ref"]):
            errors.append(f"{where}: ref must be a free-exercise-db id")
        aliases = split_list(row["apelidos_pt"]) + split_list(row["apelidos_en"])
        seen: set[str] = set()
        for alias in aliases:
            alias_key = norm(alias)
            if not alias_key:
                errors.append(f"{where}: empty alias")
            elif alias_key == key:
                errors.append(f"{where}: alias {alias!r} repeats the canonical name")
            elif alias_key in seen:
                errors.append(f"{where}: alias {alias!r} listed twice")
            seen.add(alias_key)
    owners: dict[str, str] = {}
    for row in rows:
        for alias in split_list(row["apelidos_pt"]) + split_list(row["apelidos_en"]):
            alias_key = norm(alias)
            if alias_key in names and names[alias_key] != row["slug"]:
                errors.append(f"{row['slug']}: alias {alias!r} is the name of {names[alias_key]}")
            other = owners.setdefault(alias_key, row["slug"])
            if other != row["slug"]:
                errors.append(f"{row['slug']}: alias {alias!r} also belongs to {other}")
    return errors


def build(rows: list[dict[str, str]]) -> dict[str, Any]:
    exercises = [
        {
            "slug": row["slug"],
            "name": row["nome"],
            "group": row["primario"],
            "secondary": split_list(row["secundarios"]),
            "equipment": row["equipamento"],
            "aliasesPt": split_list(row["apelidos_pt"]),
            "aliasesEn": split_list(row["apelidos_en"]),
            "ref": row["ref"] or None,
        }
        for row in rows
    ]
    return {"version": 1, "reference": REFERENCE, "count": len(exercises), "exercises": exercises}


def render(catalog: dict[str, Any]) -> str:
    """Deterministic JSON: header keys, then one exercise per line (small, reviewable diffs)."""
    head = {key: value for key, value in catalog.items() if key != "exercises"}
    lines = [json.dumps(item, ensure_ascii=False, separators=(",", ":")) for item in catalog["exercises"]]
    body = json.dumps(head, ensure_ascii=False, separators=(",", ":"))[:-1]
    return body + ',"exercises":[\n' + ",\n".join(lines) + "\n]}\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", help="fail if the JSON is out of date")
    args = parser.parse_args(argv)
    rows = read_rows()
    errors = validate(rows)
    if errors:
        for error in errors:
            print(error, file=sys.stderr)
        return 1
    text = render(build(rows))
    if args.check:
        current = JSON_PATH.read_text(encoding="utf-8") if JSON_PATH.exists() else ""
        if current.replace("\r\n", "\n") != text:
            print(f"{JSON_PATH.name} is stale: run scripts/build_exercise_catalog.py", file=sys.stderr)
            return 1
        print(f"ok: {len(rows)} exercises")
        return 0
    JSON_PATH.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {JSON_PATH.name}: {len(rows)} exercises")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
