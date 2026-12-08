"""Data checks for the curated exercise catalog (PR 2A, data only: no schema or endpoint yet)."""

from __future__ import annotations

import gzip
import importlib.util
import json
import sys
from importlib.resources import files
from pathlib import Path

import pytest

from agent.storage.plan_templates import list_plan_templates
from agent.storage.sqlite_store import MUSCLE_GROUPS, exercise_norm, normalize_muscle_group

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "build_exercise_catalog.py"
spec = importlib.util.spec_from_file_location("build_exercise_catalog", SCRIPT)
assert spec is not None and spec.loader is not None
catalog_script = importlib.util.module_from_spec(spec)
sys.modules["build_exercise_catalog"] = catalog_script
spec.loader.exec_module(catalog_script)

EQUIPMENT = {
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
}

# Slugs are the stable ids the v7 migration will upsert by. Every template exercise keeps its slug.
PINNED_SLUGS = {
    "Supino Reto Barra": "supino-reto-barra",
    "Supino Inclinado Halter": "supino-inclinado-halter",
    "Desenvolvimento Halter": "desenvolvimento-halter",
    "Elevação Lateral Halter": "elevacao-lateral-halter",
    "Tríceps Pulley Corda": "triceps-pulley-corda",
    "Puxada Alta Pronada": "puxada-alta-pronada",
    "Remada Curvada Barra": "remada-curvada-barra",
    "Remada Baixa Triângulo": "remada-baixa-triangulo",
    "Crucifixo Invertido Máquina": "crucifixo-invertido-maquina",
    "Rosca Direta Barra W": "rosca-direta-barra-w",
    "Agachamento Livre": "agachamento-livre",
    "Leg Press 45": "leg-press-45",
    "Mesa Flexora": "mesa-flexora",
    "Cadeira Extensora": "cadeira-extensora",
    "Panturrilha em Pé": "panturrilha-em-pe",
    "Desenvolvimento Máquina": "desenvolvimento-maquina",
    "Supino Reto Halter": "supino-reto-halter",
    "Crucifixo Máquina": "crucifixo-maquina",
    "Elevação Lateral Polia": "elevacao-lateral-polia",
    "Tríceps Francês Halter": "triceps-frances-halter",
    "Barra Fixa": "barra-fixa",
    "Remada Unilateral Halter": "remada-unilateral-halter",
    "Pulldown Braço Estendido": "pulldown-braco-estendido",
    "Encolhimento Halter": "encolhimento-halter",
    "Rosca Martelo Halter": "rosca-martelo-halter",
    "Stiff Barra": "stiff-barra",
    "Agachamento Búlgaro": "agachamento-bulgaro",
    "Cadeira Flexora": "cadeira-flexora",
    "Elevação Pélvica": "elevacao-pelvica",
    "Panturrilha Sentado": "panturrilha-sentado",
    "Rosca Direta Halter": "rosca-direta-halter",
    "Abdominal Infra": "abdominal-infra",
    "Puxada Neutra": "puxada-neutra",
    "Remada Máquina": "remada-maquina",
    "Tríceps Testa Barra W": "triceps-testa-barra-w",
    "Agachamento Hack": "agachamento-hack",
    "Abdominal Prancha": "abdominal-prancha",
    "Stiff Halter": "stiff-halter",
    "Agachamento Goblet": "agachamento-goblet",
    "Supino Inclinado Máquina": "supino-inclinado-maquina",
    "Abdominal Crunch Polia": "abdominal-crunch-polia",
    "Cadeira Adutora": "cadeira-adutora",
    "Supino Máquina": "supino-maquina",
}


@pytest.fixture(scope="module")
def rows() -> list[dict[str, str]]:
    return catalog_script.read_rows()


def _aliases(row: dict[str, str]) -> list[str]:
    return catalog_script.split_list(row["apelidos_pt"]) + catalog_script.split_list(row["apelidos_en"])


def _template_exercises() -> dict[str, str]:
    found: dict[str, str] = {}
    for template in list_plan_templates():
        for session in template["sessions"]:
            for exercise in session["exercises"]:
                found[exercise["name"]] = exercise["muscleGroup"]
    return found


def test_script_vocabulary_matches_the_app() -> None:
    assert catalog_script.MUSCLE_GROUPS == MUSCLE_GROUPS
    assert set(catalog_script.EQUIPMENT) == EQUIPMENT


def test_script_normalization_matches_exercise_norm(rows: list[dict[str, str]]) -> None:
    samples = [row["nome"] for row in rows] + [alias for row in rows for alias in _aliases(row)]
    samples += ["  Elevação   Pélvica ", "TRÍCEPS francês", "Farmer's Walk"]
    for text in samples:
        assert catalog_script.norm(text) == exercise_norm(text), text


def test_catalog_validates_cleanly(rows: list[dict[str, str]]) -> None:
    assert catalog_script.validate(rows) == []
    assert 250 <= len(rows) <= 400


def test_every_row_uses_known_muscles_and_equipment(rows: list[dict[str, str]]) -> None:
    for row in rows:
        assert row["primario"] in MUSCLE_GROUPS, row["slug"]
        assert normalize_muscle_group(row["primario"]) == row["primario"], row["slug"]
        secondary = catalog_script.split_list(row["secundarios"])
        assert set(secondary) <= set(MUSCLE_GROUPS), row["slug"]
        assert row["primario"] not in secondary, row["slug"]
        assert len(secondary) == len(set(secondary)) <= 3, row["slug"]
        assert row["equipamento"] in EQUIPMENT, row["slug"]


def test_no_alias_is_shared_or_shadows_another_name(rows: list[dict[str, str]]) -> None:
    names = {exercise_norm(row["nome"]): row["slug"] for row in rows}
    assert len(names) == len(rows), "two canonical names collide after normalization"
    owner: dict[str, str] = {}
    for row in rows:
        for alias in _aliases(row):
            key = exercise_norm(alias)
            assert key, row["slug"]
            assert names.get(key, row["slug"]) == row["slug"], f"{alias!r} is another exercise's name"
            assert owner.setdefault(key, row["slug"]) == row["slug"], f"{alias!r} in two exercises"


def test_all_plan_template_names_are_canonical_and_unchanged(rows: list[dict[str, str]]) -> None:
    by_name = {row["nome"]: row for row in rows}
    templates = _template_exercises()
    assert len(templates) == 43
    for name, group in templates.items():
        assert name in by_name, f"template exercise {name!r} missing (exact spelling required)"
        assert by_name[name]["primario"] == group, name


def test_slugs_are_unique_kebab_case_and_pinned(rows: list[dict[str, str]]) -> None:
    slugs = [row["slug"] for row in rows]
    assert len(slugs) == len(set(slugs))
    assert all(catalog_script._SLUG_RE.fullmatch(slug) for slug in slugs)
    by_name = {row["nome"]: row["slug"] for row in rows}
    assert set(PINNED_SLUGS) == set(_template_exercises())
    for name, slug in PINNED_SLUGS.items():
        assert by_name[name] == slug


def test_packaged_json_is_in_sync_with_csv(rows: list[dict[str, str]]) -> None:
    text = files("agent").joinpath("data/exercises.shape-br.json").read_text("utf-8")
    expected = catalog_script.build(rows)
    assert json.loads(text) == expected
    assert text.replace("\r\n", "\n") == catalog_script.render(expected)
    assert catalog_script.main(["--check"]) == 0


def test_packaged_json_is_small() -> None:
    raw = catalog_script.JSON_PATH.read_bytes()
    assert len(gzip.compress(raw)) <= 60 * 1024


def test_json_carries_the_reference_license() -> None:
    data = json.loads(catalog_script.JSON_PATH.read_text("utf-8"))
    assert data["reference"]["name"] == "free-exercise-db"
    assert data["reference"]["license"] == "Unlicense"
    assert data["count"] == len(data["exercises"])


def test_read_rows_rejects_rows_with_extra_columns(tmp_path: Path) -> None:
    header = ",".join(catalog_script.COLUMNS)
    path = tmp_path / "catalog.csv"
    path.write_text(f"{header}\na,A,x,y,Peito,,barra,,sobra\n", encoding="utf-8")
    with pytest.raises(ValueError, match="line 2"):
        catalog_script.read_rows(path)


def _row(slug: str, name: str, **extra: str) -> dict[str, str]:
    row = dict.fromkeys(catalog_script.COLUMNS, "")
    row.update(slug=slug, nome=name, primario="Peito", equipamento="barra")
    row.update(extra)
    return row


@pytest.mark.parametrize(
    ("bad_rows", "fragment"),
    [
        ([_row("a", "A", primario="Peitoral")], "primary muscle"),
        ([_row("a", "A", secundarios="Peito")], "repeats the primary"),
        ([_row("a", "A", secundarios="Ombros|Tríceps|Costas|Bíceps")], "more than 3"),
        ([_row("a", "A", equipamento="corda")], "equipment"),
        ([_row("A_1", "A")], "kebab-case"),
        ([_row("a", "A"), _row("a", "B")], "slug repeated"),
        ([_row("a", "Supino"), _row("b", "SUPÍNO")], "collides"),
        ([_row("a", "A", apelidos_pt="x"), _row("b", "B", apelidos_en="X")], "also belongs"),
        ([_row("a", "A", apelidos_pt="b"), _row("b", "B")], "is the name of"),
        ([_row("a", "Remada", apelidos_pt="remada")], "repeats the canonical"),
    ],
)
def test_validator_rejects_bad_rows(bad_rows: list[dict[str, str]], fragment: str) -> None:
    errors = catalog_script.validate(bad_rows)
    assert any(fragment in error for error in errors), errors
