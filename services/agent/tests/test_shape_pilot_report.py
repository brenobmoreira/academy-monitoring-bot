"""Testes unitarios e de CLI para scripts/shape_pilot_report.py (dados 100% sinteticos)."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from collections.abc import Sequence
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest

SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "shape_pilot_report.py"
_SPEC = importlib.util.spec_from_file_location("shape_pilot_report", SCRIPT_PATH)
assert _SPEC is not None and _SPEC.loader is not None
spr = importlib.util.module_from_spec(_SPEC)
sys.modules["shape_pilot_report"] = spr
_SPEC.loader.exec_module(spr)


def _write_csv(path: Path, header: tuple[str, ...], rows: Sequence[tuple[str, ...]]) -> Path:
    lines = [",".join(header), *(",".join(row) for row in rows)]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def _make_participants(
    tmp_path: Path,
    count: int = 12,
    start_dates: list[date] | None = None,
    prefix: str = "part_sint_",
) -> tuple[Path, list[tuple[str, date]]]:
    base = date(2027, 1, 4)
    entries: list[tuple[str, date]] = []
    for idx in range(1, count + 1):
        pid = f"{prefix}{idx:02d}a"
        sdate = start_dates[idx - 1] if start_dates is not None else base
        entries.append((pid, sdate))
    path = _write_csv(
        tmp_path / "participantes.csv",
        spr.PARTICIPANT_COLUMNS,
        [(pid, sdate.isoformat()) for pid, sdate in entries],
    )
    return path, entries


def _run_cli_json(
    capsys: pytest.CaptureFixture[str],
    participants: Path,
    workouts: Path,
    as_of: str,
    evaluation: Path | None = None,
) -> tuple[int, dict[str, Any] | None, str]:
    argv = [
        "--participantes",
        str(participants),
        "--treinos",
        str(workouts),
        "--as-of",
        as_of,
        "--formato",
        "json",
    ]
    if evaluation is not None:
        argv.extend(["--avaliacao", str(evaluation)])
    code = spr.main(argv)
    captured = capsys.readouterr()
    payload = json.loads(captured.out) if captured.out.strip() else None
    return code, payload, captured.err


def test_mature_12_person_pilot_success_with_evaluation(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    p_path, entries = _make_participants(tmp_path, count=12)
    workout_rows: list[tuple[str, ...]] = []
    eval_rows: list[tuple[str, ...]] = []

    # 9/12 fazem o primeiro treino sem ajuda na Semana 1; 6/12 fazem >=2 treinos espontaneos na Semana 4.
    # Participantes 11 e 12 nao treinam nenhuma vez (devem entrar no denominador).
    for idx, (pid, sdate) in enumerate(entries, start=1):
        d1 = (sdate + timedelta(days=1)).isoformat()
        d21 = (sdate + timedelta(days=21)).isoformat()
        d27 = (sdate + timedelta(days=27)).isoformat()
        if idx <= 9:
            workout_rows.append((pid, f"trn_w1_{idx:02d}", d1, "salvo", "manual", "nao", "sim"))
        elif idx == 10:
            workout_rows.append((pid, f"trn_w1_{idx:02d}", d1, "salvo", "voz", "sim", "sim"))
        if idx <= 6:
            workout_rows.append((pid, f"trn_w4a_{idx:02d}", d21, "salvo", "manual", "nao", "sim"))
            workout_rows.append((pid, f"trn_w4b_{idx:02d}", d27, "salvo", "voz", "nao", "sim"))

    eval_rows.extend(
        [
            (entries[0][0], "2027-02-01", "sim", "sim"),
            (entries[1][0], "2027-02-01", "parcial", "talvez"),
            (entries[2][0], "2027-02-01", "nao", "nao"),
            (entries[3][0], "2027-02-01", "nao_usava_app", "talvez"),
            # Avaliacao apos a data de corte deve ser ignorada.
            (entries[4][0], "2027-02-05", "sim", "sim"),
        ]
    )

    w_path = _write_csv(tmp_path / "treinos.csv", spr.WORKOUT_COLUMNS, workout_rows)
    e_path = _write_csv(tmp_path / "avaliacao.csv", spr.EVALUATION_COLUMNS, eval_rows)

    # Dia 27 inclusivo para start=2027-01-04 e 2027-01-31.
    code, report, err = _run_cli_json(capsys, p_path, w_path, as_of="2027-02-01", evaluation=e_path)
    assert code == 0
    assert err == ""
    assert report is not None
    assert report["veredito_geral"] == "sucesso"
    assert report["coorte"]["participantes_total"] == 12
    assert report["coorte"]["participantes_sem_treino_valido"] == 2

    c1 = report["criterios"]["semana_1_primeiro_treino_sem_ajuda"]
    assert c1["atingiram"] == 9
    assert c1["primeiro_treino_com_ajuda"] == 1
    assert c1["sem_treino_semana_1"] == 2
    assert c1["maduro"] is True
    assert c1["status"] == "atingido"

    c2 = report["criterios"]["semana_4_dois_treinos_espontaneos"]
    assert c2["atingiram"] == 6
    assert c2["maduro"] is True
    assert c2["status"] == "atingido"

    ev = report["avaliacao_final"]
    assert ev["fornecida"] is True
    assert ev["respostas_validas"] == 4
    assert ev["sem_resposta"] == 8
    assert ev["respostas_apos_data_de_corte_ignoradas"] == 1
    assert ev["abandonou_app_anterior"] == {"sim": 1, "parcial": 1, "nao": 1, "nao_usava_app": 1}
    assert ev["intencao_assinar"] == {"sim": 1, "talvez": 2, "nao": 1}


def test_eval_counts_only_since_each_individual_start() -> None:
    day = date(2026, 5, 10)
    participants = {
        key: spr.Participant(key, day + timedelta(days=offset))
        for key, offset in (("a", 0), ("b", 1), ("c", 2))
    }
    data = [
        spr.EvaluationRecord("a", day, "sim", "talvez"),
        spr.EvaluationRecord("b", day, "nao", "sim"),
        spr.EvaluationRecord("c", day + timedelta(days=8), "nao", "sim"),
    ]
    ev = spr.evaluate_pilot(participants, [], day + timedelta(days=7), evaluations=data)["avaliacao_final"]
    assert ev["respostas_validas"] == 1
    assert ev["sem_resposta"] == 2
    assert ev["respostas_antes_do_inicio_ignoradas"] == 1
    assert ev["respostas_apos_data_de_corte_ignoradas"] == 1
    assert ev["intencao_assinar"] == {"sim": 0, "talvez": 1, "nao": 0}


def test_never_concludes_success_with_fewer_than_12_participants(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    p_path, entries = _make_participants(tmp_path, count=11)
    workout_rows: list[tuple[str, ...]] = []
    for idx, (pid, sdate) in enumerate(entries, start=1):
        d0 = sdate.isoformat()
        d22 = (sdate + timedelta(days=22)).isoformat()
        d25 = (sdate + timedelta(days=25)).isoformat()
        workout_rows.append((pid, f"trn_a_{idx:02d}", d0, "salvo", "manual", "nao", "sim"))
        workout_rows.append((pid, f"trn_b_{idx:02d}", d22, "salvo", "manual", "nao", "sim"))
        workout_rows.append((pid, f"trn_c_{idx:02d}", d25, "salvo", "voz", "nao", "sim"))
    w_path = _write_csv(tmp_path / "treinos.csv", spr.WORKOUT_COLUMNS, workout_rows)

    code, report, _ = _run_cli_json(capsys, p_path, w_path, as_of="2027-02-10")
    assert code == 0
    assert report is not None
    assert report["veredito_geral"] == "inconclusivo_coorte_incompleta"
    assert report["criterios"]["semana_1_primeiro_treino_sem_ajuda"]["atingiram"] == 11
    assert report["criterios"]["semana_1_primeiro_treino_sem_ajuda"]["maduro"] is False
    assert report["criterios"]["semana_4_dois_treinos_espontaneos"]["atingiram"] == 11
    assert report["criterios"]["semana_4_dois_treinos_espontaneos"]["maduro"] is False


def test_never_concludes_success_when_any_week_is_still_open(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # 11 participantes iniciam em 2027-01-04 (semana 4 fecha em 2027-01-31).
    # O 12o inicia em 2027-01-05 (em 2027-01-31 esta no dia 26 -> semana 4 ainda aberta!).
    starts = [date(2027, 1, 4)] * 11 + [date(2027, 1, 5)]
    p_path, entries = _make_participants(tmp_path, count=12, start_dates=starts)
    workout_rows: list[tuple[str, ...]] = []
    for idx, (pid, sdate) in enumerate(entries, start=1):
        d21 = (sdate + timedelta(days=21)).isoformat()
        d23 = (sdate + timedelta(days=23)).isoformat()
        workout_rows.append((pid, f"trn_s1_{idx:02d}", sdate.isoformat(), "salvo", "manual", "nao", "sim"))
        workout_rows.append((pid, f"trn_s4a_{idx:02d}", d21, "salvo", "manual", "nao", "sim"))
        workout_rows.append((pid, f"trn_s4b_{idx:02d}", d23, "salvo", "manual", "nao", "sim"))
    w_path = _write_csv(tmp_path / "treinos.csv", spr.WORKOUT_COLUMNS, workout_rows)

    code, report, _ = _run_cli_json(capsys, p_path, w_path, as_of="2027-01-31")
    assert code == 0
    assert report is not None
    assert report["veredito_geral"] == "inconclusivo_aguardando_maturidade"
    assert report["criterios"]["semana_1_primeiro_treino_sem_ajuda"]["maduro"] is True
    assert report["criterios"]["semana_1_primeiro_treino_sem_ajuda"]["status"] == "atingido"

    c2 = report["criterios"]["semana_4_dois_treinos_espontaneos"]
    assert c2["atingiram"] == 12
    assert c2["semanas_fechadas"] == 11
    assert c2["semanas_abertas"] == 1
    assert c2["maduro"] is False
    assert c2["status"] == "inconclusivo_semana_aberta"

    # No dia seguinte (2027-02-01), a semana 4 do 12o participante fecha -> sucesso.
    code2, report2, _ = _run_cli_json(capsys, p_path, w_path, as_of="2027-02-01")
    assert code2 == 0
    assert report2 is not None
    assert report2["veredito_geral"] == "sucesso"


def test_first_workout_with_help_cannot_be_masked_later_or_same_day(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    p_path, entries = _make_participants(tmp_path, count=4)
    p1, s1 = entries[0]
    p2, s2 = entries[1]
    p3, s3 = entries[2]
    p4, s4 = entries[3]

    workout_rows = [
        # p1: dia 1 com ajuda, dia 2 sem ajuda -> NAO pode ser mascarado.
        (p1, "trn_p1_d1", (s1 + timedelta(days=1)).isoformat(), "salvo", "manual", "sim", "sim"),
        (p1, "trn_p1_d2", (s1 + timedelta(days=2)).isoformat(), "salvo", "manual", "nao", "sim"),
        # p2: dois treinos no mesmo dia mais antigo (dia 0), um com ajuda -> conservador: com ajuda.
        (p2, "trn_p2_d0a", s2.isoformat(), "salvo", "manual", "nao", "sim"),
        (p2, "trn_p2_d0b", s2.isoformat(), "salvo", "voz", "sim", "sim"),
        # p3: dia 0 foi rascunho/desfeito/importacao; dia 2 salvo sem ajuda -> primeiro concluido sem ajuda.
        (p3, "trn_p3_imp", s3.isoformat(), "salvo", "importacao", "sim", "sim"),
        (p3, "trn_p3_rasc", s3.isoformat(), "rascunho", "manual", "sim", "sim"),
        (p3, "trn_p3_desf", s3.isoformat(), "desfeito", "manual", "sim", "sim"),
        (p3, "trn_p3_ok", (s3 + timedelta(days=2)).isoformat(), "salvo", "manual", "nao", "nao"),
        # p4: treino antes do inicio (dia -1) com ajuda e ignorado; dia 0 conta sem ajuda.
        (p4, "trn_p4_pre", (s4 - timedelta(days=1)).isoformat(), "salvo", "manual", "sim", "sim"),
        (p4, "trn_p4_ok", s4.isoformat(), "salvo", "voz", "nao", "sim"),
    ]
    w_path = _write_csv(tmp_path / "treinos.csv", spr.WORKOUT_COLUMNS, workout_rows)

    code, report, _ = _run_cli_json(capsys, p_path, w_path, as_of="2027-02-10")
    assert code == 0
    assert report is not None
    c1 = report["criterios"]["semana_1_primeiro_treino_sem_ajuda"]
    assert c1["atingiram"] == 2
    assert c1["primeiro_treino_com_ajuda"] == 2
    assert c1["sem_treino_semana_1"] == 0


def test_exclusions_exact_duplicates_and_week4_boundaries(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    p_path, entries = _make_participants(tmp_path, count=2)
    p1, s1 = entries[0]
    p2, s2 = entries[1]

    workout_rows = [
        # p1: dia 20 (fora da semana 4), dia 21 (dentro), dia 21 duplicata exata (nao pode contar 2!),
        # dia 22 nao espontaneo, dia 23 importacao, dia 24 rascunho, dia 25 desfeito, dia 28 (fora da janela).
        # Resultado para p1: apenas 1 treino espontaneo valido na semana 4.
        (p1, "trn_d20", (s1 + timedelta(days=20)).isoformat(), "salvo", "manual", "nao", "sim"),
        (p1, "trn_d21", (s1 + timedelta(days=21)).isoformat(), "salvo", "manual", "nao", "sim"),
        (p1, "trn_d21", (s1 + timedelta(days=21)).isoformat(), "salvo", "manual", "nao", "sim"),
        (p1, "trn_d22", (s1 + timedelta(days=22)).isoformat(), "salvo", "manual", "nao", "nao"),
        (p1, "trn_d23", (s1 + timedelta(days=23)).isoformat(), "salvo", "importacao", "nao", "sim"),
        (p1, "trn_d24", (s1 + timedelta(days=24)).isoformat(), "rascunho", "manual", "nao", "sim"),
        (p1, "trn_d25", (s1 + timedelta(days=25)).isoformat(), "desfeito", "manual", "nao", "sim"),
        (p1, "trn_d28", (s1 + timedelta(days=28)).isoformat(), "salvo", "manual", "nao", "sim"),
        # p2: dia 21 e dia 27 (limites inclusivos da semana 4) -> 2 treinos espontaneos distintos!
        (p2, "trn_p2_21", (s2 + timedelta(days=21)).isoformat(), "salvo", "manual", "nao", "sim"),
        (p2, "trn_p2_27", (s2 + timedelta(days=27)).isoformat(), "salvo", "voz", "nao", "sim"),
    ]
    w_path = _write_csv(tmp_path / "treinos.csv", spr.WORKOUT_COLUMNS, workout_rows)

    code, report, _ = _run_cli_json(capsys, p_path, w_path, as_of="2027-02-10")
    assert code == 0
    assert report is not None
    c2 = report["criterios"]["semana_4_dois_treinos_espontaneos"]
    assert c2["atingiram"] == 1
    assert c2["com_um_treino_espontaneo"] == 1
    assert c2["sem_treino_espontaneo_semana_4"] == 0

    q = report["qualidade_dados"]
    assert q["duplicatas_exatas_ignoradas"] == 1
    assert q["eventos_importacao_excluidos"] == 1
    assert q["eventos_rascunho_excluidos"] == 1
    assert q["eventos_desfeito_excluidos"] == 1
    assert q["eventos_fora_da_janela_piloto_ignorados"] == 1


def test_conflicting_duplicate_workout_rejected_without_leaking_ids(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    p_path, entries = _make_participants(tmp_path, count=2, prefix="sentinela_p_")
    p1, s1 = entries[0]
    w_path = _write_csv(
        tmp_path / "treinos.csv",
        spr.WORKOUT_COLUMNS,
        [
            (p1, "sentinela_trn_01", s1.isoformat(), "salvo", "manual", "nao", "sim"),
            (p1, "sentinela_trn_01", s1.isoformat(), "desfeito", "manual", "nao", "sim"),
        ],
    )

    code, report, err = _run_cli_json(capsys, p_path, w_path, as_of="2027-02-10")
    assert code == 2
    assert report is None
    assert "treino_duplicado_conflitante" in err
    assert "linha 3" in err
    assert "sentinela_p_" not in err
    assert "sentinela_trn_01" not in err


def test_privacy_no_ids_or_sensitive_values_in_outputs_or_errors(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    p_path, entries = _make_participants(tmp_path, count=12, prefix="segredo_part_")
    w_path = _write_csv(
        tmp_path / "treinos.csv",
        spr.WORKOUT_COLUMNS,
        [
            (
                entries[0][0],
                "segredo_trn_999",
                entries[0][1].isoformat(),
                "salvo",
                "manual",
                "nao",
                "sim",
            )
        ],
    )

    for fmt in ("texto", "json"):
        code = spr.main(
            [
                "--participantes",
                str(p_path),
                "--treinos",
                str(w_path),
                "--as-of",
                "2027-02-10",
                "--formato",
                fmt,
            ]
        )
        captured = capsys.readouterr()
        assert code == 0
        assert "segredo_part_" not in captured.out
        assert "segredo_trn_999" not in captured.out
        assert captured.err == ""

    # Erro com dado sensivel (email / nome) nao pode vazar a linha bruta nem o valor.
    bad_p = _write_csv(
        tmp_path / "bad_participantes.csv",
        spr.PARTICIPANT_COLUMNS,
        [("maria.confidencial@exemplo.com", "2027-01-04")],
    )
    code_err, _, err_msg = _run_cli_json(capsys, bad_p, w_path, as_of="2027-02-10")
    assert code_err == 2
    assert "id_invalido" in err_msg
    assert "maria.confidencial@exemplo.com" not in err_msg

    # Erro de coluna extra potencialmente com PII tambem nao vaza cabecalho bruto.
    pii_col_p = _write_csv(
        tmp_path / "pii_col.csv",
        ("id_participante", "data_inicio", "cpf_secreto_123"),
        [("part_ok_01", "2027-01-04", "00011122233")],
    )
    code_col, _, err_col = _run_cli_json(capsys, pii_col_p, w_path, as_of="2027-02-10")
    assert code_col == 2
    assert "cabecalho_invalido" in err_col
    assert "cpf_secreto_123" not in err_col
    assert "00011122233" not in err_col


@pytest.mark.parametrize(
    ("bad_id", "expected_code"),
    [
        ("11999998888", "id_invalido"),
        ("Joao Silva", "id_invalido"),
        ("a@b.com", "id_invalido"),
        ("ab", "id_invalido"),
    ],
)
def test_rejects_malformed_or_pii_like_ids(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], bad_id: str, expected_code: str
) -> None:
    p_path = _write_csv(
        tmp_path / "participantes.csv",
        spr.PARTICIPANT_COLUMNS,
        [(bad_id, "2027-01-04")],
    )
    w_path = _write_csv(tmp_path / "treinos.csv", spr.WORKOUT_COLUMNS, [])

    code, _, err = _run_cli_json(capsys, p_path, w_path, as_of="2027-02-10")
    assert code == 2
    assert expected_code in err
    assert bad_id not in err


def test_mature_12_person_pilot_failure_and_no_evaluation(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    p_path, entries = _make_participants(tmp_path, count=12)
    # Apenas 8/12 na semana 1 (abaixo de 9/12) e 6/12 na semana 4 -> nao_atingiu_criterios.
    workout_rows: list[tuple[str, ...]] = []
    for idx, (pid, sdate) in enumerate(entries, start=1):
        if idx <= 8:
            workout_rows.append(
                (pid, f"trn_w1_{idx:02d}", sdate.isoformat(), "salvo", "manual", "nao", "sim")
            )
        if idx <= 6:
            d21 = (sdate + timedelta(days=21)).isoformat()
            d24 = (sdate + timedelta(days=24)).isoformat()
            workout_rows.append((pid, f"trn_w4a_{idx:02d}", d21, "salvo", "manual", "nao", "sim"))
            workout_rows.append((pid, f"trn_w4b_{idx:02d}", d24, "salvo", "manual", "nao", "sim"))
    w_path = _write_csv(tmp_path / "treinos.csv", spr.WORKOUT_COLUMNS, workout_rows)

    code, report, _ = _run_cli_json(capsys, p_path, w_path, as_of="2027-02-10")
    assert code == 0
    assert report is not None
    assert report["veredito_geral"] == "nao_atingiu_criterios"
    assert report["criterios"]["semana_1_primeiro_treino_sem_ajuda"]["status"] == "nao_atingido"
    assert report["criterios"]["semana_4_dois_treinos_espontaneos"]["status"] == "atingido"
    assert report["avaliacao_final"] == {"fornecida": False}


def test_subprocess_cli_execution_with_empty_workouts(tmp_path: Path) -> None:
    p_path, _ = _make_participants(tmp_path, count=12)
    w_path = _write_csv(tmp_path / "treinos.csv", spr.WORKOUT_COLUMNS, [])

    proc = subprocess.run(
        [
            sys.executable,
            str(SCRIPT_PATH),
            "--participantes",
            str(p_path),
            "--treinos",
            str(w_path),
            "--as-of",
            "2027-01-10",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0
    assert "Veredito geral: inconclusivo_aguardando_maturidade" in proc.stdout
    assert "Participantes sem nenhum treino valido: 12" in proc.stdout
    assert "Avaliacao final:\n  Nao fornecida." in proc.stdout
    assert "part_sint_" not in proc.stdout


def test_as_of_cutoff_ignores_future_events_and_handles_week_states(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    p_path, entries = _make_participants(tmp_path, count=1)
    pid, sdate = entries[0]
    w_path = _write_csv(
        tmp_path / "treinos.csv",
        spr.WORKOUT_COLUMNS,
        [
            (pid, "trn_w4_a", (sdate + timedelta(days=21)).isoformat(), "salvo", "manual", "nao", "sim"),
            (pid, "trn_w4_b", (sdate + timedelta(days=25)).isoformat(), "salvo", "manual", "nao", "sim"),
        ],
    )

    # Dia 20: semana 4 ainda nao iniciada; ambos eventos futuros sao ignorados.
    code, report, _ = _run_cli_json(capsys, p_path, w_path, as_of=(sdate + timedelta(days=20)).isoformat())
    assert code == 0
    assert report is not None
    assert report["semanas"][3]["nao_iniciadas"] == 1
    assert report["semanas"][3]["abertas"] == 0
    assert report["semanas"][3]["fechadas"] == 0
    assert report["qualidade_dados"]["eventos_apos_data_de_corte_ignorados"] == 2
    assert report["criterios"]["semana_4_dois_treinos_espontaneos"]["atingiram"] == 0

    # Dia 24: semana 4 aberta; apenas o evento do dia 21 entra.
    code2, report2, _ = _run_cli_json(capsys, p_path, w_path, as_of=(sdate + timedelta(days=24)).isoformat())
    assert code2 == 0
    assert report2 is not None
    assert report2["semanas"][3]["abertas"] == 1
    assert report2["qualidade_dados"]["eventos_apos_data_de_corte_ignorados"] == 1
    assert report2["criterios"]["semana_4_dois_treinos_espontaneos"]["com_um_treino_espontaneo"] == 1


def test_malformed_csvs_duplicates_and_unknown_participants(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Participante duplicado
    dup_p = _write_csv(
        tmp_path / "dup_p.csv",
        spr.PARTICIPANT_COLUMNS,
        [("part_dup_01", "2027-01-04"), ("part_dup_01", "2027-01-04")],
    )
    empty_w = _write_csv(tmp_path / "empty_w.csv", spr.WORKOUT_COLUMNS, [])
    code, _, err = _run_cli_json(capsys, dup_p, empty_w, as_of="2027-02-01")
    assert code == 2
    assert "participante_duplicado" in err
    assert "part_dup_01" not in err

    # Participante desconhecido em treinos
    ok_p, entries = _make_participants(tmp_path, count=1)
    unk_w = _write_csv(
        tmp_path / "unk_w.csv",
        spr.WORKOUT_COLUMNS,
        [("part_ghost_99", "trn_001", "2027-01-04", "salvo", "manual", "nao", "sim")],
    )
    code, _, err = _run_cli_json(capsys, ok_p, unk_w, as_of="2027-02-01")
    assert code == 2
    assert "participante_desconhecido" in err
    assert "part_ghost_99" not in err

    # Avaliacao duplicada
    dup_e = _write_csv(
        tmp_path / "dup_e.csv",
        spr.EVALUATION_COLUMNS,
        [
            (entries[0][0], "2027-02-01", "sim", "sim"),
            (entries[0][0], "2027-02-01", "nao", "nao"),
        ],
    )
    code, _, err = _run_cli_json(capsys, ok_p, empty_w, as_of="2027-02-01", evaluation=dup_e)
    assert code == 2
    assert "avaliacao_duplicada" in err
    assert entries[0][0] not in err

    # Data inexistente e --as-of invalido
    code, _, err = _run_cli_json(capsys, ok_p, empty_w, as_of="2027-02-30")
    assert code == 2
    assert "data_invalida" in err

    # Linha com colunas faltando
    ragged_w = tmp_path / "ragged_w.csv"
    ragged_w.write_text(
        ",".join(spr.WORKOUT_COLUMNS) + "\npart_sint_01a,trn_001,2027-01-04\n",
        encoding="utf-8",
    )
    code, _, err = _run_cli_json(capsys, ok_p, ragged_w, as_of="2027-02-01")
    assert code == 2
    assert "colunas_inconsistentes" in err
    assert "part_sint_01a" not in err


def test_empty_cohort_and_oversized_cohort_never_succeed(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    empty_p = _write_csv(tmp_path / "empty_p.csv", spr.PARTICIPANT_COLUMNS, [])
    empty_w = _write_csv(tmp_path / "empty_w.csv", spr.WORKOUT_COLUMNS, [])
    code, report, _ = _run_cli_json(capsys, empty_p, empty_w, as_of="2027-02-01")
    assert code == 0
    assert report is not None
    assert report["veredito_geral"] == "inconclusivo_coorte_incompleta"
    assert report["criterios"]["semana_1_primeiro_treino_sem_ajuda"]["taxa_sobre_coorte_atual"] is None

    p13, _ = _make_participants(tmp_path, count=13)
    code13, report13, _ = _run_cli_json(capsys, p13, empty_w, as_of="2027-02-01")
    assert code13 == 0
    assert report13 is not None
    assert report13["veredito_geral"] == "inconclusivo_coorte_acima_do_previsto"
