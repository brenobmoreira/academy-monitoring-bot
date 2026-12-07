"""Official ready-to-use training plan templates for Shape Pilot (Phase 6)."""

from __future__ import annotations

from copy import deepcopy
from typing import Any


def _ex(
    name: str,
    muscle_group: str,
    sets: int,
    reps_min: int,
    reps_max: int,
    rir: int,
    rest_s: int,
) -> dict[str, Any]:
    return {
        "name": name,
        "muscleGroup": muscle_group,
        "setsTarget": sets,
        "repsMin": reps_min,
        "repsMax": reps_max,
        "rirTarget": rir,
        "restSeconds": rest_s,
    }


_PLAN_TEMPLATES: tuple[dict[str, Any], ...] = (
    {
        "id": "ppl_6x",
        "name": "Push / Pull / Legs (6x/sem)",
        "level": "Intermediário",
        "daysPerWeek": 6,
        "description": "Alta frequência dividindo empurrar, puxar e pernas duas vezes na semana.",
        "sessions": [
            {
                "name": "Push A",
                "exercises": [
                    _ex("Supino Reto Barra", "Peito", 4, 6, 8, 1, 150),
                    _ex("Supino Inclinado Halter", "Peito", 3, 8, 12, 1, 120),
                    _ex("Desenvolvimento Halter", "Ombros", 3, 8, 10, 1, 120),
                    _ex("Elevação Lateral Halter", "Ombros", 3, 12, 15, 1, 60),
                    _ex("Tríceps Pulley Corda", "Tríceps", 3, 10, 12, 1, 75),
                ],
            },
            {
                "name": "Pull A",
                "exercises": [
                    _ex("Puxada Alta Pronada", "Costas", 4, 8, 10, 1, 120),
                    _ex("Remada Curvada Barra", "Costas", 4, 6, 10, 1, 150),
                    _ex("Remada Baixa Triângulo", "Costas", 3, 10, 12, 1, 90),
                    _ex("Crucifixo Invertido Máquina", "Ombros", 3, 12, 15, 1, 60),
                    _ex("Rosca Direta Barra W", "Bíceps", 3, 8, 12, 1, 75),
                ],
            },
            {
                "name": "Legs A",
                "exercises": [
                    _ex("Agachamento Livre", "Quadríceps", 4, 6, 8, 2, 180),
                    _ex("Leg Press 45", "Quadríceps", 3, 10, 12, 1, 120),
                    _ex("Mesa Flexora", "Posteriores", 3, 10, 12, 1, 90),
                    _ex("Cadeira Extensora", "Quadríceps", 3, 12, 15, 1, 75),
                    _ex("Panturrilha em Pé", "Panturrilhas", 4, 10, 15, 1, 60),
                ],
            },
            {
                "name": "Push B",
                "exercises": [
                    _ex("Desenvolvimento Máquina", "Ombros", 4, 8, 10, 1, 120),
                    _ex("Supino Reto Halter", "Peito", 3, 8, 12, 1, 120),
                    _ex("Crucifixo Máquina", "Peito", 3, 12, 15, 1, 75),
                    _ex("Elevação Lateral Polia", "Ombros", 3, 12, 15, 1, 60),
                    _ex("Tríceps Francês Halter", "Tríceps", 3, 10, 12, 1, 75),
                ],
            },
            {
                "name": "Pull B",
                "exercises": [
                    _ex("Barra Fixa", "Costas", 4, 6, 10, 1, 150),
                    _ex("Remada Unilateral Halter", "Costas", 3, 8, 12, 1, 90),
                    _ex("Pulldown Braço Estendido", "Costas", 3, 12, 15, 1, 75),
                    _ex("Encolhimento Halter", "Trapézio", 3, 10, 15, 1, 75),
                    _ex("Rosca Martelo Halter", "Bíceps", 3, 10, 12, 1, 75),
                ],
            },
            {
                "name": "Legs B",
                "exercises": [
                    _ex("Stiff Barra", "Posteriores", 4, 6, 10, 2, 150),
                    _ex("Agachamento Búlgaro", "Quadríceps", 3, 8, 12, 1, 120),
                    _ex("Cadeira Flexora", "Posteriores", 3, 10, 15, 1, 90),
                    _ex("Elevação Pélvica", "Glúteos", 3, 8, 12, 1, 120),
                    _ex("Panturrilha Sentado", "Panturrilhas", 4, 12, 15, 1, 60),
                ],
            },
        ],
    },
    {
        "id": "upper_lower_4x",
        "name": "Upper / Lower (4x/sem)",
        "level": "Intermediário",
        "daysPerWeek": 4,
        "description": "Equilíbrio entre força e hipertrofia dividindo superiores e inferiores.",
        "sessions": [
            {
                "name": "Upper A",
                "exercises": [
                    _ex("Supino Reto Barra", "Peito", 4, 6, 8, 1, 150),
                    _ex("Remada Curvada Barra", "Costas", 4, 6, 10, 1, 150),
                    _ex("Desenvolvimento Halter", "Ombros", 3, 8, 12, 1, 120),
                    _ex("Puxada Alta Pronada", "Costas", 3, 8, 12, 1, 90),
                    _ex("Rosca Direta Halter", "Bíceps", 3, 10, 12, 1, 75),
                    _ex("Tríceps Pulley Corda", "Tríceps", 3, 10, 12, 1, 75),
                ],
            },
            {
                "name": "Lower A",
                "exercises": [
                    _ex("Agachamento Livre", "Quadríceps", 4, 6, 8, 2, 180),
                    _ex("Mesa Flexora", "Posteriores", 3, 10, 12, 1, 90),
                    _ex("Leg Press 45", "Quadríceps", 3, 10, 12, 1, 120),
                    _ex("Panturrilha em Pé", "Panturrilhas", 4, 10, 15, 1, 60),
                    _ex("Abdominal Infra", "Abdômen", 3, 12, 15, 1, 60),
                ],
            },
            {
                "name": "Upper B",
                "exercises": [
                    _ex("Supino Inclinado Halter", "Peito", 4, 8, 12, 1, 120),
                    _ex("Puxada Neutra", "Costas", 4, 8, 12, 1, 120),
                    _ex("Elevação Lateral Halter", "Ombros", 3, 12, 15, 1, 60),
                    _ex("Remada Máquina", "Costas", 3, 10, 12, 1, 90),
                    _ex("Tríceps Testa Barra W", "Tríceps", 3, 10, 12, 1, 75),
                    _ex("Rosca Martelo Halter", "Bíceps", 3, 10, 12, 1, 75),
                ],
            },
            {
                "name": "Lower B",
                "exercises": [
                    _ex("Stiff Barra", "Posteriores", 4, 6, 10, 2, 150),
                    _ex("Agachamento Hack", "Quadríceps", 3, 8, 12, 1, 120),
                    _ex("Cadeira Extensora", "Quadríceps", 3, 12, 15, 1, 75),
                    _ex("Cadeira Flexora", "Posteriores", 3, 10, 15, 1, 90),
                    _ex("Panturrilha Sentado", "Panturrilhas", 4, 12, 15, 1, 60),
                ],
            },
        ],
    },
    {
        "id": "full_body_3x",
        "name": "Full Body (3x/sem)",
        "level": "Iniciante",
        "daysPerWeek": 3,
        "description": "Corpo inteiro três vezes na semana com foco em consistência e movimentos base.",
        "sessions": [
            {
                "name": "Full Body A",
                "exercises": [
                    _ex("Agachamento Livre", "Quadríceps", 3, 8, 10, 2, 150),
                    _ex("Supino Reto Halter", "Peito", 3, 8, 12, 1, 120),
                    _ex("Puxada Alta Pronada", "Costas", 3, 8, 12, 1, 90),
                    _ex("Elevação Lateral Halter", "Ombros", 3, 12, 15, 1, 60),
                    _ex("Abdominal Prancha", "Abdômen", 3, 30, 60, 1, 60),
                ],
            },
            {
                "name": "Full Body B",
                "exercises": [
                    _ex("Stiff Halter", "Posteriores", 3, 8, 12, 2, 120),
                    _ex("Desenvolvimento Halter", "Ombros", 3, 8, 12, 1, 120),
                    _ex("Remada Baixa Triângulo", "Costas", 3, 10, 12, 1, 90),
                    _ex("Leg Press 45", "Quadríceps", 3, 10, 12, 1, 120),
                    _ex("Rosca Direta Halter", "Bíceps", 2, 10, 15, 1, 60),
                ],
            },
            {
                "name": "Full Body C",
                "exercises": [
                    _ex("Agachamento Goblet", "Quadríceps", 3, 10, 12, 2, 120),
                    _ex("Supino Inclinado Máquina", "Peito", 3, 10, 12, 1, 90),
                    _ex("Remada Unilateral Halter", "Costas", 3, 10, 12, 1, 90),
                    _ex("Mesa Flexora", "Posteriores", 3, 10, 15, 1, 75),
                    _ex("Tríceps Pulley Corda", "Tríceps", 2, 10, 15, 1, 60),
                ],
            },
        ],
    },
    {
        "id": "abc_3x",
        "name": "ABC Clássico (3x/sem)",
        "level": "Iniciante",
        "daysPerWeek": 3,
        "description": "Divisão tradicional em três treinos objetivos para toda a semana.",
        "sessions": [
            {
                "name": "A — Peito/Ombro/Tríceps",
                "exercises": [
                    _ex("Supino Reto Barra", "Peito", 4, 8, 10, 1, 120),
                    _ex("Supino Inclinado Halter", "Peito", 3, 8, 12, 1, 120),
                    _ex("Crucifixo Máquina", "Peito", 3, 12, 15, 1, 75),
                    _ex("Desenvolvimento Halter", "Ombros", 3, 8, 12, 1, 120),
                    _ex("Elevação Lateral Halter", "Ombros", 3, 12, 15, 1, 60),
                    _ex("Tríceps Pulley Corda", "Tríceps", 3, 10, 12, 1, 75),
                ],
            },
            {
                "name": "B — Costas/Bíceps",
                "exercises": [
                    _ex("Puxada Alta Pronada", "Costas", 4, 8, 12, 1, 120),
                    _ex("Remada Curvada Barra", "Costas", 3, 8, 10, 1, 120),
                    _ex("Remada Baixa Triângulo", "Costas", 3, 10, 12, 1, 90),
                    _ex("Crucifixo Invertido Máquina", "Ombros", 3, 12, 15, 1, 60),
                    _ex("Rosca Direta Barra W", "Bíceps", 3, 8, 12, 1, 75),
                    _ex("Rosca Martelo Halter", "Bíceps", 3, 10, 12, 1, 75),
                ],
            },
            {
                "name": "C — Pernas/Abdômen",
                "exercises": [
                    _ex("Agachamento Livre", "Quadríceps", 4, 6, 10, 2, 150),
                    _ex("Leg Press 45", "Quadríceps", 3, 10, 12, 1, 120),
                    _ex("Mesa Flexora", "Posteriores", 3, 10, 12, 1, 90),
                    _ex("Cadeira Extensora", "Quadríceps", 3, 12, 15, 1, 75),
                    _ex("Panturrilha em Pé", "Panturrilhas", 4, 12, 15, 1, 60),
                    _ex("Abdominal Crunch Polia", "Abdômen", 3, 12, 15, 1, 60),
                ],
            },
        ],
    },
    {
        "id": "lower_focus_4x",
        "name": "Foco Inferiores (4x/sem)",
        "level": "Intermediário",
        "daysPerWeek": 4,
        "description": "Ênfase em glúteos, quadríceps e posteriores mantendo superiores equilibrados.",
        "sessions": [
            {
                "name": "Inferiores A",
                "exercises": [
                    _ex("Agachamento Livre", "Quadríceps", 4, 6, 10, 2, 150),
                    _ex("Elevação Pélvica", "Glúteos", 4, 8, 12, 1, 120),
                    _ex("Leg Press 45", "Quadríceps", 3, 10, 12, 1, 120),
                    _ex("Cadeira Extensora", "Quadríceps", 3, 12, 15, 1, 75),
                    _ex("Cadeira Adutora", "Adutores", 3, 12, 15, 1, 60),
                    _ex("Panturrilha em Pé", "Panturrilhas", 4, 12, 15, 1, 60),
                ],
            },
            {
                "name": "Superiores A",
                "exercises": [
                    _ex("Puxada Alta Pronada", "Costas", 4, 8, 12, 1, 120),
                    _ex("Supino Inclinado Halter", "Peito", 3, 8, 12, 1, 120),
                    _ex("Remada Baixa Triângulo", "Costas", 3, 10, 12, 1, 90),
                    _ex("Elevação Lateral Halter", "Ombros", 3, 12, 15, 1, 60),
                    _ex("Tríceps Pulley Corda", "Tríceps", 2, 10, 15, 1, 60),
                ],
            },
            {
                "name": "Inferiores B",
                "exercises": [
                    _ex("Stiff Barra", "Posteriores", 4, 6, 10, 2, 150),
                    _ex("Agachamento Búlgaro", "Glúteos", 3, 8, 12, 1, 120),
                    _ex("Mesa Flexora", "Posteriores", 3, 10, 12, 1, 90),
                    _ex("Cadeira Flexora", "Posteriores", 3, 12, 15, 1, 75),
                    _ex("Panturrilha Sentado", "Panturrilhas", 4, 12, 15, 1, 60),
                    _ex("Abdominal Infra", "Abdômen", 3, 12, 15, 1, 60),
                ],
            },
            {
                "name": "Superiores B",
                "exercises": [
                    _ex("Remada Máquina", "Costas", 4, 8, 12, 1, 90),
                    _ex("Desenvolvimento Halter", "Ombros", 3, 8, 12, 1, 120),
                    _ex("Supino Máquina", "Peito", 3, 10, 12, 1, 90),
                    _ex("Crucifixo Invertido Máquina", "Ombros", 3, 12, 15, 1, 60),
                    _ex("Rosca Direta Halter", "Bíceps", 2, 10, 15, 1, 60),
                ],
            },
        ],
    },
)


def list_plan_templates() -> list[dict[str, Any]]:
    """Return deep copies of the official plan templates catalog."""
    return [deepcopy(template) for template in _PLAN_TEMPLATES]
