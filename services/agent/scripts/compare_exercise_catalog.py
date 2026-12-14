"""Compare an authorized, local list with Shape. No network access or account needed."""

from __future__ import annotations

import argparse
import csv
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from collections.abc import Iterable, Iterator
from pathlib import Path
from typing import TextIO

CATALOG = Path(__file__).resolve().parents[1] / "src/agent/data/exercises.shape-br.json"
HEADERS = ("exercise_title", "exercise_name", "nome_do_exercicio", "exercicio", "title", "name", "nome")
EQUIPMENT = {
    "barbell": "barra",
    "dumbbell": "halter",
    "dumbbells": "halter",
    "machine": "maquina",
    "cable": "polia",
    "cables": "polia",
    "resistance band": "elastico",
    "band": "elastico",
    "smith machine": "smith",
    "plate": "anilha",
    "bodyweight": "peso corporal",
    "body weight": "peso corporal",
    "none": "peso corporal",
    "other": "outro",
}
CATEGORIES = ("matched", "equipment_review", "ambiguous", "unmatched")


def fold(value: str) -> str:
    text = unicodedata.normalize("NFKD", value.casefold())
    return " ".join(re.findall("[a-z0-9]+", text))


def csv_records(stream: TextIO) -> Iterator[dict]:
    first = stream.readline().lstrip("\ufeff")
    if not first:
        raise ValueError("missing CSV header")
    delimiter = max(",;\t", key=first.count)
    headers = [fold(h).replace(" ", "_") for h in next(csv.reader([first], delimiter=delimiter))]
    if not set(HEADERS).intersection(headers) or len(headers) != len(set(headers)):
        raise ValueError("missing or duplicate CSV headers")
    for row in csv.reader(stream, delimiter=delimiter, strict=True):
        if not row:
            continue
        if len(row) != len(headers):
            raise ValueError("invalid CSV row")
        yield dict(zip(headers, row, strict=True))


def json_records(data: object, pages: dict[int, int]) -> Iterator[dict]:
    if isinstance(data, dict):
        if "page" in data or "page_count" in data:
            number, total = data.get("page"), data.get("page_count")
            if (
                type(number) is not int
                or type(total) is not int
                or not 1 <= number <= total
                or number in pages
            ):
                raise ValueError("invalid or duplicate page")
            pages[number] = total
        data = data.get("exercise_templates", data.get("exercises"))
    if not isinstance(data, list):
        raise ValueError("invalid list")
    for row in data:
        if not isinstance(row, dict):
            raise ValueError("invalid entry")
        yield row


def records(source: str, fmt: str | None) -> Iterator[dict]:
    pages: dict[int, int] = {}
    if source == "-":
        if fmt == "json":
            yield from json_records(json.load(sys.stdin), pages)
        else:
            yield from csv_records(sys.stdin)
    else:
        path = Path(source)
        paths = sorted(path.glob("*.json")) if path.is_dir() else [path]
        for item in paths:
            kind = fmt or item.suffix.lstrip(".").lower()
            with item.open("r", encoding="utf-8-sig", newline="") as f:
                if kind == "csv":
                    yield from csv_records(f)
                elif kind == "json":
                    yield from json_records(json.load(f), pages)
                else:
                    raise ValueError("invalid format")
    # Never assume a partial API export contains the full library.
    if pages and set(pages.values()) != {len(pages)}:
        raise ValueError("incomplete or inconsistent pagination")


def compare(entries: Iterable[dict], catalog: list[dict], *, details: bool = False) -> dict:
    names: dict[str, set[str]] = defaultdict(set)
    equipment: dict[str, str] = {}
    for ex in catalog:
        slug = ex["slug"]
        equipment[slug] = fold(ex["equipment"])
        for label in [ex["name"], slug, *ex["aliasesPt"], *ex["aliasesEn"]]:
            names[fold(label)].add(slug)

    rows = custom = 0
    unique: dict[tuple[str, str], str] = {}
    for entry in entries:
        rows += 1
        flag = "" if entry.get("is_custom") is None else str(entry["is_custom"]).strip().lower()
        if flag in {"true", "1", "yes", "sim"}:
            custom += 1
            continue
        if flag not in {"false", "0", "no", "nao", "não", ""}:
            raise ValueError("invalid custom flag")
        # In a workout export 'title' is the private workout title, not the exercise.
        title = next((entry[h] for h in HEADERS if h in entry), None)
        tool = entry.get("equipment", entry.get("equipamento", ""))
        if tool is None:
            tool = ""
        if not isinstance(title, str) or not isinstance(tool, str) or not fold(title):
            raise ValueError("invalid name or equipment")
        key = fold(tool)
        unique.setdefault((fold(title), EQUIPMENT.get(key, key)), title.strip())
    if not rows:
        raise ValueError("empty source")

    counts: Counter[str] = Counter()
    matched: set[str] = set()
    matches = []
    for (key, tool), title in unique.items():
        candidates = names.get(key, set())
        compatible = {slug for slug in candidates if not tool or tool == equipment[slug]}
        if not candidates:
            status = "unmatched"
        elif not compatible:
            status = "equipment_review"
        elif len(compatible) > 1:
            status = "ambiguous"
        else:
            status = "matched"
            matched.update(compatible)
        counts[status] += 1
        if details:
            matches.append(
                {
                    "exercise": title,
                    "equipment": tool,
                    "status": status,
                    "slugs": sorted(compatible or candidates),
                }
            )
    result = {
        "shape_exercises": len(catalog),
        "input_rows": rows,
        "custom_excluded": custom,
        "duplicates": rows - custom - len(unique),
        "unique": len(unique),
        "counts": {category: counts[category] for category in CATEGORIES},
        "shape_distinct_matches": len(matched),
    }
    if details:
        result["details"] = matches
    return result


def main() -> int:
    cli = argparse.ArgumentParser(description="Compare um arquivo autorizado com o catálogo local do Shape.")
    cli.add_argument("source", help="arquivo UTF-8, diretório de páginas JSON ou - para a entrada padrão")
    cli.add_argument("--format", choices=("csv", "json"), help="para stdin o padrão é csv")
    cli.add_argument("--details", action="store_true", help="inclui nomes da lista de entrada no resultado")
    args = cli.parse_args()
    try:
        catalog = json.loads(CATALOG.read_text(encoding="utf-8"))["exercises"]
        result = compare(records(args.source, args.format), catalog, details=args.details)
    except (OSError, csv.Error, ValueError, RecursionError) as exc:
        message = str(exc) if type(exc) is ValueError else "verifique o formato e a codificação do arquivo"
        print(f"Comparação interrompida ({message}).", file=sys.stderr)
        return 2
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
