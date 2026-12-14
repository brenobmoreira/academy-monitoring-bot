"""Shape catalog comparison only reads a local, authorized input."""

import importlib.util
import json
import sys
from io import StringIO
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/compare_exercise_catalog.py"
spec = importlib.util.spec_from_file_location("compare_exercise_catalog", SCRIPT)
assert spec is not None and spec.loader is not None
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
catalog = json.loads(tool.CATALOG.read_text(encoding="utf-8"))["exercises"]


def test_history_uses_exercise_not_workout_title_and_never_exports_workout_fields():
    history = StringIO(
        "\ufefftitle;exercise_title;notes;weight_kg\n"
        'privado;"Supino Reto Barra";"algumas\nanotações";50\n'
        "privado;SUPINO RETO BARRA;nota;80\n"
        "privado;bench press (barbell);nota;60\n"
    )
    result = tool.compare(tool.csv_records(history), catalog, details=True)
    assert result["unique"] == result["counts"]["matched"] == 2
    assert result["shape_distinct_matches"] == result["duplicates"] == 1
    assert "privado" not in str(result) and "nota" not in str(result)
    assert result["details"][1]["slugs"] == ["supino-reto-barra"]


def test_only_authorized_titles_enter_the_aggregate():
    entries = [
        {"title": "Elevação lateral halter", "equipment": "dumbbell"},
        {"title": "Elevacao lateral halter", "equipment": "cable"},
        {"title": "Movimento exclusivo 1"},
        {"title": "Movimento exclusivo 2", "is_custom": True},
    ]
    result = tool.compare(entries, catalog)
    assert result["counts"] == {"matched": 1, "equipment_review": 1, "unmatched": 1, "ambiguous": 0}
    assert result["custom_excluded"] == 1
    assert "details" not in result and "exclusivo" not in str(result)


def test_alias_collision_requires_review_unless_equipment_resolves_it():
    collision = [
        {**catalog[0], "aliasesEn": ["ambiguous"], "equipment": "halter"},
        {**catalog[1], "aliasesEn": ["ambiguous"], "equipment": "barra"},
    ]
    result = tool.compare([{"name": "ambiguous"}, {"name": "ambiguous", "equipment": "barbell"}], collision)
    assert result["counts"]["matched"] == result["counts"]["ambiguous"] == 1


def test_complete_paginated_catalog_required(tmp_path):
    def put(page, count=2):
        data = {"page": page, "page_count": count, "exercise_templates": [{"title": "Flexão"}]}
        (tmp_path / f"{page}.json").write_text(json.dumps(data), encoding="utf-8-sig")

    put(2)
    with pytest.raises(ValueError, match="incomplete"):
        list(tool.records(str(tmp_path), None))
    put(1)
    assert len(list(tool.records(str(tmp_path), None))) == 2
    put(1, 3)
    with pytest.raises(ValueError, match="incomplete"):
        list(tool.records(str(tmp_path), None))


@pytest.mark.parametrize(
    "bad", ["", "notes\nprivate", "name,name\nA,B", "name\nA,B", "title,exercise_title\nA,"]
)
def test_malformed_csv_aborts_without_printing_rows(bad, monkeypatch, capsys):
    monkeypatch.setattr(sys, "stdin", StringIO(bad))
    monkeypatch.setattr(sys, "argv", ["compare", "-"])
    assert tool.main() == 2
    captured = capsys.readouterr()
    assert captured.out == "" and "private" not in captured.err


def test_cli_json_array_aggregates_by_default(monkeypatch, capsys):
    monkeypatch.setattr(sys, "stdin", StringIO('[{"title": "Barra fixa","is_custom": null}]'))
    monkeypatch.setattr(sys, "argv", ["compare", "-", "--format", "json"])
    assert tool.main() == 0
    result = json.loads(capsys.readouterr().out)
    assert "details" not in result
    assert result["counts"]["matched"] == 1
