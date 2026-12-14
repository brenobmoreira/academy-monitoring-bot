"""CLI local independente para avaliar o piloto de 4 semanas do Shape.

Usa apenas a biblioteca padrao do Python, nao faz conexoes de rede e nao altera arquivos.
Exibe apenas metricas agregadas, sem IDs de participantes, IDs de treino ou linhas brutas.
"""

from __future__ import annotations

import argparse
import csv
import json
import re
import sys
from collections import Counter
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any

TARGET_COHORT_SIZE = 12
WEEK1_SUCCESS_TARGET = 9
WEEK4_SUCCESS_TARGET = 6
WEEK4_MIN_DISTINCT_WORKOUTS = 2
PILOT_WEEKS = 4
PILOT_DURATION_DAYS = PILOT_WEEKS * 7

PARTICIPANT_COLUMNS = ("id_participante", "data_inicio")
WORKOUT_COLUMNS = (
    "id_participante",
    "id_treino",
    "data_treino",
    "status",
    "origem",
    "houve_ajuda",
    "espontaneo",
)
EVALUATION_COLUMNS = (
    "id_participante",
    "data_avaliacao",
    "abandonou_app_anterior",
    "intencao_assinar",
)

VALID_STATUSES = frozenset({"salvo", "rascunho", "desfeito"})
VALID_ORIGINS = frozenset({"manual", "voz", "importacao"})
VALID_BOOLEANS = frozenset({"sim", "nao"})
VALID_ABANDONMENT = frozenset({"sim", "nao", "parcial", "nao_usava_app"})
VALID_SUBSCRIBE_INTENT = frozenset({"sim", "talvez", "nao"})

ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
OPAQUE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{3,63}$")
DIGITS_ONLY_RE = re.compile(r"^\d{8,}$")


class PilotValidationError(Exception):
    """Erro de validacao estrita sem expor valores brutos, IDs ou dados sensiveis."""

    def __init__(
        self,
        source: str,
        code: str,
        message: str,
        *,
        line: int | None = None,
        column: str | None = None,
    ) -> None:
        self.source = source
        self.code = code
        self.message = message
        self.line = line
        self.column = column
        location_parts = [source]
        if line is not None:
            location_parts.append(f"linha {line}")
        if column is not None:
            location_parts.append(f"coluna {column}")
        location = ", ".join(location_parts)
        super().__init__(f"Erro de validacao [{location}] ({code}): {message}")


@dataclass(frozen=True)
class Participant:
    participant_id: str
    start_date: date


@dataclass(frozen=True)
class WorkoutEvent:
    participant_id: str
    workout_id: str
    workout_date: date
    status: str
    origin: str
    assisted: bool
    spontaneous: bool


@dataclass(frozen=True)
class EvaluationRecord:
    participant_id: str
    evaluation_date: date
    abandoned_previous_app: str
    subscribe_intent: str


def _parse_iso_date(raw: str, *, source: str, line: int | None, column: str) -> date:
    if not ISO_DATE_RE.fullmatch(raw):
        raise PilotValidationError(
            source,
            "data_invalida",
            "data deve seguir exatamente o formato ISO YYYY-MM-DD",
            line=line,
            column=column,
        )
    try:
        return date.fromisoformat(raw)
    except ValueError as exc:
        raise PilotValidationError(
            source,
            "data_invalida",
            "data de calendario inexistente",
            line=line,
            column=column,
        ) from exc


def _validate_opaque_id(raw: str, *, source: str, line: int, column: str) -> str:
    if not OPAQUE_ID_RE.fullmatch(raw) or DIGITS_ONLY_RE.fullmatch(raw):
        raise PilotValidationError(
            source,
            "id_invalido",
            "identificador deve ser pseudonimo opaco alfanumerico (4 a 64 caracteres, sem PII)",
            line=line,
            column=column,
        )
    return raw


def _parse_enum(
    raw: str,
    allowed: frozenset[str],
    *,
    source: str,
    line: int,
    column: str,
) -> str:
    if raw not in allowed:
        allowed_list = ", ".join(sorted(allowed))
        raise PilotValidationError(
            source,
            "valor_invalido",
            f"valor fora do conjunto permitido ({allowed_list})",
            line=line,
            column=column,
        )
    return raw


def _parse_bool(raw: str, *, source: str, line: int, column: str) -> bool:
    val = _parse_enum(raw, VALID_BOOLEANS, source=source, line=line, column=column)
    return val == "sim"


def _read_strict_csv(
    path: Path,
    expected_columns: tuple[str, ...],
    *,
    source: str,
) -> list[tuple[int, dict[str, str]]]:
    if not path.is_file():
        raise PilotValidationError(source, "arquivo_nao_encontrado", "arquivo CSV nao encontrado")

    try:
        raw_bytes = path.read_bytes()
    except OSError as exc:
        raise PilotValidationError(source, "erro_leitura", "nao foi possivel ler o arquivo CSV") from exc

    if b"\x00" in raw_bytes:
        raise PilotValidationError(source, "arquivo_malformado", "arquivo contem bytes nulos")

    try:
        text = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise PilotValidationError(
            source,
            "codificacao_invalida",
            "arquivo deve estar codificado em UTF-8",
        ) from exc

    lines = text.splitlines()
    if not lines:
        raise PilotValidationError(source, "arquivo_vazio", "arquivo CSV esta vazio")

    try:
        reader = csv.reader(lines)
        header = next(reader)
    except (csv.Error, StopIteration) as exc:
        raise PilotValidationError(
            source,
            "csv_malformado",
            "falha ao interpretar o cabecalho do CSV",
            line=1,
        ) from exc

    if tuple(header) != expected_columns:
        expected_str = ", ".join(expected_columns)
        raise PilotValidationError(
            source,
            "cabecalho_invalido",
            f"cabecalho deve conter exatamente as colunas: {expected_str}",
            line=1,
        )

    rows: list[tuple[int, dict[str, str]]] = []
    expected_len = len(expected_columns)
    try:
        for line_num, values in enumerate(reader, start=2):
            if len(values) != expected_len:
                raise PilotValidationError(
                    source,
                    "colunas_inconsistentes",
                    f"quantidade de colunas diferente do esperado ({expected_len})",
                    line=line_num,
                )
            row = dict(zip(expected_columns, values, strict=True))
            rows.append((line_num, row))
    except csv.Error as exc:
        raise PilotValidationError(
            source,
            "csv_malformado",
            "estrutura CSV invalida",
        ) from exc

    return rows


def load_participants(path: Path) -> dict[str, Participant]:
    rows = _read_strict_csv(path, PARTICIPANT_COLUMNS, source="participantes")
    participants: dict[str, Participant] = {}
    for line_num, row in rows:
        pid = _validate_opaque_id(
            row["id_participante"],
            source="participantes",
            line=line_num,
            column="id_participante",
        )
        start_date = _parse_iso_date(
            row["data_inicio"],
            source="participantes",
            line=line_num,
            column="data_inicio",
        )
        if pid in participants:
            raise PilotValidationError(
                "participantes",
                "participante_duplicado",
                "participante repetido na lista de participantes",
                line=line_num,
                column="id_participante",
            )
        participants[pid] = Participant(participant_id=pid, start_date=start_date)
    return participants


def load_workouts(path: Path, participant_ids: set[str]) -> tuple[list[WorkoutEvent], int]:
    rows = _read_strict_csv(path, WORKOUT_COLUMNS, source="treinos")
    by_workout_id: dict[str, WorkoutEvent] = {}
    exact_duplicates = 0

    for line_num, row in rows:
        pid = _validate_opaque_id(
            row["id_participante"],
            source="treinos",
            line=line_num,
            column="id_participante",
        )
        if pid not in participant_ids:
            raise PilotValidationError(
                "treinos",
                "participante_desconhecido",
                "evento referencia participante ausente da lista oficial do piloto",
                line=line_num,
                column="id_participante",
            )
        wid = _validate_opaque_id(
            row["id_treino"],
            source="treinos",
            line=line_num,
            column="id_treino",
        )
        wdate = _parse_iso_date(
            row["data_treino"],
            source="treinos",
            line=line_num,
            column="data_treino",
        )
        status = _parse_enum(
            row["status"],
            VALID_STATUSES,
            source="treinos",
            line=line_num,
            column="status",
        )
        origin = _parse_enum(
            row["origem"],
            VALID_ORIGINS,
            source="treinos",
            line=line_num,
            column="origem",
        )
        assisted = _parse_bool(
            row["houve_ajuda"],
            source="treinos",
            line=line_num,
            column="houve_ajuda",
        )
        spontaneous = _parse_bool(
            row["espontaneo"],
            source="treinos",
            line=line_num,
            column="espontaneo",
        )
        event = WorkoutEvent(
            participant_id=pid,
            workout_id=wid,
            workout_date=wdate,
            status=status,
            origin=origin,
            assisted=assisted,
            spontaneous=spontaneous,
        )

        existing = by_workout_id.get(wid)
        if existing is not None:
            if existing == event:
                exact_duplicates += 1
                continue
            raise PilotValidationError(
                "treinos",
                "treino_duplicado_conflitante",
                "mesmo identificador de treino aparece com dados conflitantes",
                line=line_num,
                column="id_treino",
            )
        by_workout_id[wid] = event

    return list(by_workout_id.values()), exact_duplicates


def load_evaluations(path: Path, participant_ids: set[str]) -> list[EvaluationRecord]:
    rows = _read_strict_csv(path, EVALUATION_COLUMNS, source="avaliacao")
    seen_participants: set[str] = set()
    records: list[EvaluationRecord] = []

    for line_num, row in rows:
        pid = _validate_opaque_id(
            row["id_participante"],
            source="avaliacao",
            line=line_num,
            column="id_participante",
        )
        if pid not in participant_ids:
            raise PilotValidationError(
                "avaliacao",
                "participante_desconhecido",
                "avaliacao referencia participante ausente da lista oficial do piloto",
                line=line_num,
                column="id_participante",
            )
        if pid in seen_participants:
            raise PilotValidationError(
                "avaliacao",
                "avaliacao_duplicada",
                "mais de uma avaliacao final registrada para o mesmo participante",
                line=line_num,
                column="id_participante",
            )
        seen_participants.add(pid)

        eval_date = _parse_iso_date(
            row["data_avaliacao"],
            source="avaliacao",
            line=line_num,
            column="data_avaliacao",
        )
        abandoned = _parse_enum(
            row["abandonou_app_anterior"],
            VALID_ABANDONMENT,
            source="avaliacao",
            line=line_num,
            column="abandonou_app_anterior",
        )
        intent = _parse_enum(
            row["intencao_assinar"],
            VALID_SUBSCRIBE_INTENT,
            source="avaliacao",
            line=line_num,
            column="intencao_assinar",
        )
        records.append(
            EvaluationRecord(
                participant_id=pid,
                evaluation_date=eval_date,
                abandoned_previous_app=abandoned,
                subscribe_intent=intent,
            )
        )

    return records


def _week_window_status(start_date: date, as_of: date, week_number: int) -> str:
    window_start = start_date + timedelta(days=(week_number - 1) * 7)
    window_end = start_date + timedelta(days=week_number * 7 - 1)
    if as_of < window_start:
        return "nao_iniciada"
    if as_of < window_end:
        return "aberta"
    return "fechada"


def _rate(numerator: int, denominator: int) -> float | None:
    if denominator <= 0:
        return None
    return round(numerator / denominator, 4)


def evaluate_pilot(
    participants: dict[str, Participant],
    workouts: list[WorkoutEvent],
    as_of: date,
    *,
    evaluations: list[EvaluationRecord] | None = None,
    exact_duplicate_workout_rows: int = 0,
) -> dict[str, Any]:
    total_participants = len(participants)
    events_by_participant: dict[str, list[WorkoutEvent]] = {pid: [] for pid in participants}

    quality_counters = {
        "duplicatas_exatas_ignoradas": exact_duplicate_workout_rows,
        "eventos_apos_data_de_corte_ignorados": 0,
        "eventos_fora_da_janela_piloto_ignorados": 0,
        "eventos_importacao_excluidos": 0,
        "eventos_rascunho_excluidos": 0,
        "eventos_desfeito_excluidos": 0,
        "eventos_validos_na_janela": 0,
    }

    for event in workouts:
        participant = participants[event.participant_id]
        if event.workout_date > as_of:
            quality_counters["eventos_apos_data_de_corte_ignorados"] += 1
            continue
        day_offset = (event.workout_date - participant.start_date).days
        if day_offset < 0 or day_offset >= PILOT_DURATION_DAYS:
            quality_counters["eventos_fora_da_janela_piloto_ignorados"] += 1
            continue
        if event.origin == "importacao":
            quality_counters["eventos_importacao_excluidos"] += 1
            continue
        if event.status == "rascunho":
            quality_counters["eventos_rascunho_excluidos"] += 1
            continue
        if event.status == "desfeito":
            quality_counters["eventos_desfeito_excluidos"] += 1
            continue

        quality_counters["eventos_validos_na_janela"] += 1
        events_by_participant[event.participant_id].append(event)

    weekly_status: dict[int, Counter[str]] = {w: Counter() for w in range(1, PILOT_WEEKS + 1)}
    weekly_active_participants: dict[int, int] = {w: 0 for w in range(1, PILOT_WEEKS + 1)}

    week1_unassisted_first = 0
    week1_assisted_first = 0
    week1_no_workout = 0

    week4_spontaneous_target_met = 0
    week4_some_spontaneous_below_target = 0
    week4_no_spontaneous_workout = 0

    participants_without_any_valid_workout = 0

    for pid, participant in participants.items():
        valid_events = events_by_participant[pid]
        if not valid_events:
            participants_without_any_valid_workout += 1

        for week in range(1, PILOT_WEEKS + 1):
            status = _week_window_status(participant.start_date, as_of, week)
            weekly_status[week][status] += 1
            day_min = (week - 1) * 7
            day_max = week * 7 - 1
            has_week_event = any(
                day_min <= (ev.workout_date - participant.start_date).days <= day_max for ev in valid_events
            )
            if has_week_event:
                weekly_active_participants[week] += 1

        week1_events = [
            ev for ev in valid_events if 0 <= (ev.workout_date - participant.start_date).days <= 6
        ]
        if not week1_events:
            week1_no_workout += 1
        else:
            earliest_date = min(ev.workout_date for ev in week1_events)
            earliest_day_events = [ev for ev in week1_events if ev.workout_date == earliest_date]
            # Regra anti-mascaramento: se qualquer treino valido na data mais antiga da semana 1
            # teve ajuda, o primeiro treino conta como assistido e nao pode ser mascarado.
            if any(ev.assisted for ev in earliest_day_events):
                week1_assisted_first += 1
            else:
                week1_unassisted_first += 1

        week4_spontaneous_ids = {
            ev.workout_id
            for ev in valid_events
            if 21 <= (ev.workout_date - participant.start_date).days <= 27 and ev.spontaneous
        }
        if len(week4_spontaneous_ids) >= WEEK4_MIN_DISTINCT_WORKOUTS:
            week4_spontaneous_target_met += 1
        elif len(week4_spontaneous_ids) > 0:
            week4_some_spontaneous_below_target += 1
        else:
            week4_no_spontaneous_workout += 1

    cohort_complete = total_participants == TARGET_COHORT_SIZE
    week1_closed_count = weekly_status[1]["fechada"]
    week4_closed_count = weekly_status[4]["fechada"]

    criterion1_mature = cohort_complete and week1_closed_count == TARGET_COHORT_SIZE
    criterion2_mature = cohort_complete and week4_closed_count == TARGET_COHORT_SIZE

    criterion1_reached = criterion1_mature and week1_unassisted_first >= WEEK1_SUCCESS_TARGET
    criterion2_reached = criterion2_mature and week4_spontaneous_target_met >= WEEK4_SUCCESS_TARGET

    def _criterion_status(mature: bool, reached: bool) -> str:
        if not cohort_complete:
            return "inconclusivo_coorte_incompleta"
        if not mature:
            return "inconclusivo_semana_aberta"
        return "atingido" if reached else "nao_atingido"

    criterion1_status = _criterion_status(criterion1_mature, criterion1_reached)
    criterion2_status = _criterion_status(criterion2_mature, criterion2_reached)

    if not cohort_complete:
        overall_verdict = (
            "inconclusivo_coorte_acima_do_previsto"
            if total_participants > TARGET_COHORT_SIZE
            else "inconclusivo_coorte_incompleta"
        )
    elif not (criterion1_mature and criterion2_mature):
        overall_verdict = "inconclusivo_aguardando_maturidade"
    elif criterion1_reached and criterion2_reached:
        overall_verdict = "sucesso"
    else:
        overall_verdict = "nao_atingiu_criterios"

    evaluation_summary: dict[str, Any]
    if evaluations is None:
        evaluation_summary = {"fornecida": False}
    else:
        valid_evals = [
            rec
            for rec in evaluations
            if participants[rec.participant_id].start_date <= rec.evaluation_date <= as_of
        ]
        ignored_future_evals = sum(rec.evaluation_date > as_of for rec in evaluations)
        ignored_early_evals = len(evaluations) - len(valid_evals) - ignored_future_evals
        abandoned_counts = Counter(rec.abandoned_previous_app for rec in valid_evals)
        intent_counts = Counter(rec.subscribe_intent for rec in valid_evals)
        evaluation_summary = {
            "fornecida": True,
            "respostas_validas": len(valid_evals),
            "sem_resposta": max(0, total_participants - len(valid_evals)),
            "taxa_resposta": _rate(len(valid_evals), total_participants),
            "respostas_apos_data_de_corte_ignoradas": ignored_future_evals,
            "respostas_antes_do_inicio_ignoradas": ignored_early_evals,
            "abandonou_app_anterior": {
                key: abandoned_counts.get(key, 0) for key in ("sim", "parcial", "nao", "nao_usava_app")
            },
            "intencao_assinar": {key: intent_counts.get(key, 0) for key in ("sim", "talvez", "nao")},
        }

    weeks_summary = []
    for week in range(1, PILOT_WEEKS + 1):
        weeks_summary.append(
            {
                "semana": week,
                "dias_inclusivos": [((week - 1) * 7), (week * 7 - 1)],
                "fechadas": weekly_status[week]["fechada"],
                "abertas": weekly_status[week]["aberta"],
                "nao_iniciadas": weekly_status[week]["nao_iniciada"],
                "participantes_com_treino_valido": weekly_active_participants[week],
            }
        )

    return {
        "data_de_corte": as_of.isoformat(),
        "coorte": {
            "participantes_total": total_participants,
            "meta_participantes": TARGET_COHORT_SIZE,
            "coorte_completa": cohort_complete,
            "participantes_sem_treino_valido": participants_without_any_valid_workout,
        },
        "veredito_geral": overall_verdict,
        "criterios": {
            "semana_1_primeiro_treino_sem_ajuda": {
                "meta": WEEK1_SUCCESS_TARGET,
                "denominador_esperado": TARGET_COHORT_SIZE,
                "atingiram": week1_unassisted_first,
                "primeiro_treino_com_ajuda": week1_assisted_first,
                "sem_treino_semana_1": week1_no_workout,
                "taxa_sobre_coorte_atual": _rate(week1_unassisted_first, total_participants),
                "semanas_fechadas": week1_closed_count,
                "semanas_abertas": weekly_status[1]["aberta"],
                "semanas_nao_iniciadas": weekly_status[1]["nao_iniciada"],
                "maduro": criterion1_mature,
                "status": criterion1_status,
            },
            "semana_4_dois_treinos_espontaneos": {
                "meta": WEEK4_SUCCESS_TARGET,
                "denominador_esperado": TARGET_COHORT_SIZE,
                "minimo_treinos_distintos": WEEK4_MIN_DISTINCT_WORKOUTS,
                "atingiram": week4_spontaneous_target_met,
                "com_um_treino_espontaneo": week4_some_spontaneous_below_target,
                "sem_treino_espontaneo_semana_4": week4_no_spontaneous_workout,
                "taxa_sobre_coorte_atual": _rate(week4_spontaneous_target_met, total_participants),
                "semanas_fechadas": week4_closed_count,
                "semanas_abertas": weekly_status[4]["aberta"],
                "semanas_nao_iniciadas": weekly_status[4]["nao_iniciada"],
                "maduro": criterion2_mature,
                "status": criterion2_status,
            },
        },
        "semanas": weeks_summary,
        "qualidade_dados": quality_counters,
        "avaliacao_final": evaluation_summary,
    }


def _fmt_pct(rate: float | None) -> str:
    if rate is None:
        return "N/A"
    return f"{rate * 100:.1f}%"


def render_text_report(report: dict[str, Any]) -> str:
    cohort = report["coorte"]
    c1 = report["criterios"]["semana_1_primeiro_treino_sem_ajuda"]
    c2 = report["criterios"]["semana_4_dois_treinos_espontaneos"]
    q = report["qualidade_dados"]
    ev = report["avaliacao_final"]

    lines = [
        "=== Relatorio Agregado do Piloto Shape (4 semanas / 12 pessoas) ===",
        f"Data de corte (--as-of, inclusiva): {report['data_de_corte']}",
        f"Veredito geral: {report['veredito_geral']}",
        "",
        "Coorte:",
        f"  Participantes na base: {cohort['participantes_total']}/{cohort['meta_participantes']}",
        f"  Participantes sem nenhum treino valido: {cohort['participantes_sem_treino_valido']}",
        "",
        "Criterio 1 - Primeiro treino concluido sem ajuda na Semana 1 (dias 0 a 6):",
        f"  Atingiram: {c1['atingiram']}/{cohort['participantes_total']} "
        f"(meta: {c1['meta']}/{c1['denominador_esperado']}, "
        f"taxa atual: {_fmt_pct(c1['taxa_sobre_coorte_atual'])})",
        f"  Primeiro treino com ajuda: {c1['primeiro_treino_com_ajuda']} | "
        f"Sem treino na Semana 1: {c1['sem_treino_semana_1']}",
        f"  Janelas Semana 1 -> fechadas: {c1['semanas_fechadas']}, "
        f"abertas: {c1['semanas_abertas']}, nao iniciadas: {c1['semanas_nao_iniciadas']}",
        f"  Status do criterio: {c1['status']} (maduro: {'sim' if c1['maduro'] else 'nao'})",
        "",
        "Criterio 2 - >=2 treinos distintos espontaneos na Semana 4 (dias 21 a 27):",
        f"  Atingiram: {c2['atingiram']}/{cohort['participantes_total']} "
        f"(meta: {c2['meta']}/{c2['denominador_esperado']}, "
        f"taxa atual: {_fmt_pct(c2['taxa_sobre_coorte_atual'])})",
        f"  Com 1 treino espontaneo: {c2['com_um_treino_espontaneo']} | "
        f"Sem treino espontaneo na Semana 4: {c2['sem_treino_espontaneo_semana_4']}",
        f"  Janelas Semana 4 -> fechadas: {c2['semanas_fechadas']}, "
        f"abertas: {c2['semanas_abertas']}, nao iniciadas: {c2['semanas_nao_iniciadas']}",
        f"  Status do criterio: {c2['status']} (maduro: {'sim' if c2['maduro'] else 'nao'})",
        "",
        "Visao por semana (fechadas / abertas / nao iniciadas / com treino valido):",
    ]

    for w in report["semanas"]:
        d_start, d_end = w["dias_inclusivos"]
        lines.append(
            f"  Semana {w['semana']} (dias {d_start}..{d_end}): "
            f"fechadas={w['fechadas']}, abertas={w['abertas']}, "
            f"nao_iniciadas={w['nao_iniciadas']}, "
            f"com_treino_valido={w['participantes_com_treino_valido']}"
        )

    lines.extend(
        [
            "",
            "Qualidade e exclusoes de eventos:",
            f"  Treinos validos na janela: {q['eventos_validos_na_janela']}",
            f"  Duplicatas exatas deduplicadas: {q['duplicatas_exatas_ignoradas']}",
            f"  Excluidos por importacao: {q['eventos_importacao_excluidos']} | "
            f"rascunho: {q['eventos_rascunho_excluidos']} | "
            f"desfeito: {q['eventos_desfeito_excluidos']}",
            f"  Ignorados apos --as-of: {q['eventos_apos_data_de_corte_ignorados']} | "
            f"fora da janela 0..27: {q['eventos_fora_da_janela_piloto_ignorados']}",
            "",
            "Avaliacao final:",
        ]
    )

    if not ev["fornecida"]:
        lines.append("  Nao fornecida.")
    else:
        ab = ev["abandonou_app_anterior"]
        intent = ev["intencao_assinar"]
        lines.extend(
            [
                f"  Respostas validas: {ev['respostas_validas']}/{cohort['participantes_total']} "
                f"(taxa: {_fmt_pct(ev['taxa_resposta'])}, sem resposta: {ev['sem_resposta']})",
                f"  Ignoradas apos --as-of: {ev['respostas_apos_data_de_corte_ignoradas']}",
                f"  Ignoradas antes da entrada no piloto: {ev['respostas_antes_do_inicio_ignoradas']}",
                f"  Abandono do app anterior -> sim={ab['sim']}, parcial={ab['parcial']}, "
                f"nao={ab['nao']}, nao_usava_app={ab['nao_usava_app']}",
                f"  Intencao de assinar -> sim={intent['sim']}, "
                f"talvez={intent['talvez']}, nao={intent['nao']}",
            ]
        )

    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=(
            "Avalia resultados agregados do piloto de 4 semanas do Shape (12 pessoas) "
            "a partir de CSVs pseudonimizados, sem conexoes externas e sem alterar dados."
        )
    )
    parser.add_argument(
        "--participantes",
        required=True,
        type=Path,
        help="CSV de participantes (colunas: id_participante, data_inicio)",
    )
    parser.add_argument(
        "--treinos",
        required=True,
        type=Path,
        help=(
            "CSV de eventos de treino (colunas: id_participante, id_treino, data_treino, "
            "status, origem, houve_ajuda, espontaneo)"
        ),
    )
    parser.add_argument(
        "--avaliacao",
        required=False,
        type=Path,
        default=None,
        help=(
            "CSV opcional de avaliacao final (colunas: id_participante, data_avaliacao, "
            "abandonou_app_anterior, intencao_assinar)"
        ),
    )
    parser.add_argument(
        "--as-of",
        required=True,
        dest="as_of",
        help="Data local de corte inclusiva no formato ISO YYYY-MM-DD",
    )
    parser.add_argument(
        "--formato",
        choices=("texto", "json"),
        default="texto",
        help="Formato de saida no stdout (padrao: texto)",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        as_of = _parse_iso_date(args.as_of, source="parametro", line=None, column="--as-of")
        participants = load_participants(args.participantes)
        participant_ids = set(participants.keys())
        workouts, exact_duplicates = load_workouts(args.treinos, participant_ids)
        evaluations = (
            load_evaluations(args.avaliacao, participant_ids) if args.avaliacao is not None else None
        )
    except PilotValidationError as exc:
        print(str(exc), file=sys.stderr)
        return 2

    report = evaluate_pilot(
        participants,
        workouts,
        as_of,
        evaluations=evaluations,
        exact_duplicate_workout_rows=exact_duplicates,
    )

    if args.formato == "json":
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(render_text_report(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
