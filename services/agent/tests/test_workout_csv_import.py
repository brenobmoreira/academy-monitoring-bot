"""Hevy / Strong CSV parser (spec bloco 2, sections 4 and 6). Every fixture is synthetic."""

from __future__ import annotations

import hashlib
from typing import Any

import pytest

from agent import workout_csv_import as csv_import
from agent.storage.sqlite_store import exercise_norm
from agent.workout_csv_import import WorkoutCsvError, parse_workout_csv

USER = "user-synthetic-1"

HEVY_COLUMNS = (
    "title,start_time,end_time,description,exercise_title,superset_id,exercise_notes,"
    "set_index,set_type,weight_kg,reps,distance_km,duration_seconds,rpe"
)
STRONG_COLUMNS = (
    "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE"
)


def hevy_row(
    kg: Any = 60,
    reps: Any = 8,
    *,
    set_type: str = "normal",
    exercise: str = "Bench Press (Barbell)",
    start: str = "10 Jun 2024, 08:15",
    title: str = "Push",
    distance: Any = "",
    seconds: Any = "",
    rpe: Any = "",
    notes: str = "",
) -> str:
    return (
        f'"{title}","{start}","{start}","","{exercise}",,"{notes}",0,{set_type},'
        f"{kg},{reps},{distance},{seconds},{rpe}"
    )


def hevy(*rows: str, header: str = HEVY_COLUMNS) -> bytes:
    return "\n".join([header, *rows]).encode()


def parse(data: bytes | str, **kwargs: Any):
    return parse_workout_csv(data, USER, **kwargs)


def only_exercise(result) -> Any:
    assert len(result["workouts"]) == 1
    assert len(result["workouts"][0]["exercises"]) == 1
    return result["workouts"][0]["exercises"][0]


def test_hevy_kg_converts_the_whole_workout():
    result = parse(
        hevy(
            hevy_row(20, 12, set_type="warmup"),
            hevy_row(40, 6, set_type="warmup"),
            hevy_row(60, 8, rpe=8),
            hevy_row(62.5, 8),
            hevy_row(55, 10, set_type="failure", rpe=9),
            hevy_row(40, 12, set_type="dropset"),
        )
    )
    assert result["format"] == "hevy"
    assert result["sets"] == 6
    assert result["skipped"] == {"cardio": 0, "invalid": 0}
    assert result["warnings"] == []
    workout = result["workouts"][0]
    assert workout["date"] == "2024-06-10"
    assert workout["session_name"] == "Push"
    assert workout["source"] == "import_hevy"
    exercise = only_exercise(result)
    assert exercise["name"] == "Bench Press (Barbell)"
    # e1RM: 76.0, 79.17, 73.33 → the two best, in the order done.
    assert exercise["work"] == [
        {"kg": 60, "reps": 8, "rir": 2},
        {"kg": 62.5, "reps": 8, "rir": None},
    ]
    assert exercise["warmup"] == {"kg": 40, "reps": 6}
    assert exercise["work_sets_count"] == 4  # drop set counted, as in Hevy
    assert exercise["volume_kg"] == 60 * 8 + 62.5 * 8 + 55 * 10 + 40 * 12
    assert [s["type"] for s in exercise["sets"]] == [
        "warmup",
        "warmup",
        "normal",
        "normal",
        "failure",
        "dropset",
    ]
    assert exercise["sets"][4] == {"kg": 55, "reps": 10, "rir": 0, "rpe": 9, "type": "failure"}


def test_best_two_work_sets_keep_the_original_order_and_ignore_drop_sets():
    result = parse(
        hevy(
            hevy_row(50, 8),
            hevy_row(80, 8),
            hevy_row(60, 8),
            hevy_row(70, 8),
            hevy_row(200, 8, set_type="dropset"),
        )
    )
    exercise = only_exercise(result)
    assert [s["kg"] for s in exercise["work"]] == [80, 70]
    assert exercise["work_sets_count"] == 5  # the drop set counts as a set, not as a top set


def test_bodyweight_keeps_the_sets_with_most_reps():
    exercise = only_exercise(parse(hevy(hevy_row("", 6), hevy_row("", 12), hevy_row("", 9))))
    assert [(s["kg"], s["reps"]) for s in exercise["work"]] == [(0, 12), (0, 9)]


def test_hevy_pounds():
    header = HEVY_COLUMNS.replace("weight_kg", "weight_lbs").replace("distance_km", "distance_miles")
    result = parse(hevy(hevy_row(135, 5), header=header), unit="kg")
    assert only_exercise(result)["work"][0]["kg"] == 61.23


def test_hevy_numeric_set_types():
    result = parse(hevy(*(hevy_row(set_type=str(n)) for n in (1, 2, 3, 4))))
    assert [s["type"] for s in only_exercise(result)["sets"]] == [
        "normal",
        "warmup",
        "dropset",
        "failure",
    ]


@pytest.mark.parametrize(
    ("start", "day"),
    [
        ("10 Jun 2024, 08:15", "2024-06-10"),
        ("2024-06-10 23:55:00", "2024-06-10"),
        ("2024-06-10T23:55:00Z", "2024-06-10"),
        ("3 Feb 2025, 7:05", "2025-02-03"),
        ("3 fev 2025, 07:05", "2025-02-03"),
        ("3 de abr. de 2025, 07:05", "2025-04-03"),
        ("12 May 2025, 07:05", "2025-05-12"),
        ("12 mai 2025, 07:05", "2025-05-12"),
        ("12 ago 2025, 07:05", "2025-08-12"),
        ("12 set 2025, 07:05", "2025-09-12"),
        ("12 Sept 2025, 07:05", "2025-09-12"),
        ("12 out 2025, 07:05", "2025-10-12"),
        ("12 dez 2025, 07:05", "2025-12-12"),
        ("12 março 2025, 07:05", "2025-03-12"),
    ],
)
def test_dates_iso_and_text_with_english_and_portuguese_months(start, day):
    assert parse(hevy(hevy_row(start=start)))["workouts"][0]["date"] == day


def test_unreadable_date_is_invalid():
    result = parse(hevy(hevy_row(start="31 Feb 2025, 07:05"), hevy_row(start="ontem")))
    assert result["workouts"] == []
    assert result["skipped"]["invalid"] == 2


def strong(*rows: str, header: str = STRONG_COLUMNS) -> bytes:
    return "\r\n".join([header, *rows]).encode()


def test_strong_comma_delimited_with_w_d_f():
    row = '2025-01-15 18:00:00,"Legs",1h,"Squat (Barbell)",{},{},{},0,0,,,{}'
    result = parse(
        strong(
            row.format("W", 60, 5, ""),
            row.format(1, 100, 5, 8.5),
            row.format("F", 100, 6, ""),
            row.format("D", 80, 8, ""),
            '2025-01-15 18:00:00,"Legs",1h,"Squat (Barbell)",Rest Timer,0,0,0,90,,,',
        )
    )
    assert result["format"] == "strong"
    assert result["skipped"] == {"cardio": 0, "invalid": 0}
    workout = result["workouts"][0]
    assert (workout["date"], workout["session_name"]) == ("2025-01-15", "Legs")
    exercise = only_exercise(result)
    assert [(s["type"], s["rir"]) for s in exercise["sets"]] == [
        ("warmup", None),
        ("normal", 1.5),
        ("failure", 0),
        ("dropset", None),
    ]
    assert exercise["work_sets_count"] == 3


def test_strong_semicolon_with_decimal_comma():
    header = STRONG_COLUMNS.replace(",", ";")
    result = parse(strong('2025-01-15 18:00:00;"Peito";1h;"Supino";1;62,5;8;0;0;;;7,5', header=header))
    assert only_exercise(result)["sets"] == [
        {"kg": 62.5, "reps": 8, "rir": 2.5, "rpe": 7.5, "type": "normal"}
    ]


@pytest.mark.parametrize(
    ("columns", "cells", "unit", "kg"),
    [
        ("Weight", "100", "kg", 100),
        ("Weight", "100", "lb", 45.36),
        ("Weight (kg)", "100", "lb", 100),
        ("Weight (lbs)", "100", "kg", 45.36),
        ("Weight,Weight Unit", "100,lbs", "kg", 45.36),
        ("Weight,Weight Unit", "100,kg", "lb", 100),
        ("Weight,Weight Unit", ",kg", "kg", 0),
    ],
)
def test_strong_weight_columns_and_units(columns, cells, unit, kg):
    data = (
        f"Date,Workout Name,Exercise Name,Set Order,{columns},Reps\n"
        f"2025-01-15 18:00:00,A,Remada,1,{cells},8\n"
    )
    assert only_exercise(parse(data, unit=unit))["sets"][0]["kg"] == kg


def test_cardio_and_invalid_rows_are_skipped_and_counted():
    result = parse(
        hevy(
            hevy_row(),
            hevy_row("", "", distance=5, exercise="Treadmill"),
            hevy_row("", 0, seconds=1800, exercise="Bike"),
            hevy_row(60, ""),  # no reps, no cardio
            hevy_row(60, 0),
            hevy_row(1000.5, 8),
            hevy_row(-5, 8),
            hevy_row("abc", 8),
            hevy_row("nan", 8),
            hevy_row(60, 101),
            hevy_row(60, 8.5),
            hevy_row(60, 8, set_type="cluster"),
            hevy_row(60, 8, exercise=""),
        )
    )
    assert result["skipped"] == {"cardio": 2, "invalid": 10}
    assert result["sets"] == 1
    assert [e["name"] for e in result["workouts"][0]["exercises"]] == ["Bench Press (Barbell)"]
    assert result["warnings"]
    assert not any("Bench" in warning for warning in result["warnings"])


def test_limits_of_the_app_are_inclusive():
    result = parse(hevy(hevy_row(0, 1), hevy_row(1000, 100)))
    assert result["skipped"]["invalid"] == 0


def test_bom_quotes_and_newlines_inside_notes():
    data = b"\xef\xbb\xbf" + hevy(
        hevy_row(notes='dor no ""ombro"",\nparei; amanhã vejo', title='Push ""A"", pesado'),
        hevy_row(title='Push ""A"", pesado'),
    )
    result = parse(data)
    assert result["workouts"][0]["session_name"] == 'Push "A", pesado'
    assert only_exercise(result)["work_sets_count"] == 2
    assert result["skipped"]["invalid"] == 0
    assert "ombro" not in str(result)  # notes are not carried over


def test_workouts_are_grouped_and_sorted_and_interleaved_supersets_merge():
    result = parse(
        hevy(
            hevy_row(start="12 Jun 2024, 08:00"),
            hevy_row(exercise="Row", start="10 Jun 2024, 08:00"),
            hevy_row(start="10 Jun 2024, 08:00"),
            hevy_row(exercise="Row", start="10 Jun 2024, 08:00"),
            hevy_row(start="10 Jun 2024, 08:00", title="Pull"),
        )
    )
    assert [(w["date"], w["session_name"]) for w in result["workouts"]] == [
        ("2024-06-10", "Push"),
        ("2024-06-10", "Pull"),
        ("2024-06-12", "Push"),
    ]
    first = result["workouts"][0]["exercises"]
    assert [(e["name"], e["work_sets_count"]) for e in first] == [
        ("Row", 2),
        ("Bench Press (Barbell)", 1),
    ]


def test_submission_id_is_deterministic_per_source_start_title_and_user():
    data = hevy(hevy_row())
    expected = "imp-" + hashlib.sha256(f"hevy|10 Jun 2024, 08:15|Push|{USER}".encode()).hexdigest()[:32]
    assert parse(data)["workouts"][0]["submission_id"] == expected
    assert parse(data)["workouts"][0]["submission_id"] == expected
    assert parse_workout_csv(data, "other")["workouts"][0]["submission_id"] != expected
    # A bigger export keeps the old id and adds only the new one.
    bigger = parse(hevy(hevy_row(), hevy_row(start="11 Jun 2024, 08:15")))
    ids = [w["submission_id"] for w in bigger["workouts"]]
    assert ids[0] == expected and ids[1] != expected


def test_at_most_40_exercises_per_workout():
    result = parse(hevy(*(hevy_row(exercise=f"Exercise {n}") for n in range(42))))
    assert len(result["workouts"][0]["exercises"]) == 40
    assert result["sets"] == 40
    assert result["skipped"]["invalid"] == 2
    assert len(result["warnings"]) == 1


def rejected(data: bytes | str, **kwargs: Any) -> tuple[str, int]:
    with pytest.raises(WorkoutCsvError) as error:
        parse(data, **kwargs)
    return error.value.code, error.value.status


def test_more_than_5_mb_is_413():
    padding = b"x" * (5 * 1024 * 1024)
    assert rejected(hevy(hevy_row()) + padding) == ("too_large", 413)
    assert rejected("é" * (3 * 1024 * 1024)) == ("too_large", 413)


def test_row_limit(monkeypatch):
    assert csv_import.MAX_ROWS == 60_000
    monkeypatch.setattr(csv_import, "MAX_ROWS", 3)
    assert parse(hevy(*[hevy_row()] * 3))["sets"] == 3
    assert rejected(hevy(*[hevy_row()] * 4)) == ("too_many_rows", 413)


def test_workout_limit():
    def rows(n: int) -> list[str]:
        return [f"A{i},2024-06-10 08:00:00,Squat,60,8" for i in range(n)]

    header = "title,start_time,exercise_title,weight_kg,reps"
    assert len(parse(hevy(*rows(3000), header=header))["workouts"]) == 3000
    assert rejected(hevy(*rows(3001), header=header)) == ("too_many_workouts", 413)


@pytest.mark.parametrize(
    ("data", "kwargs", "code"),
    [
        (b"", {}, "unknown_format"),
        (b"a,b,c\n1,2,3\n", {}, "unknown_format"),
        (hevy(hevy_row()), {"fmt": "strong"}, "unknown_format"),
        (hevy(hevy_row()), {"fmt": "fitnotes"}, "invalid_format"),
        (hevy(hevy_row()), {"unit": "stone"}, "invalid_unit"),
        (HEVY_COLUMNS.encode() + b"\n\xff\xfe", {}, "invalid_encoding"),
        (HEVY_COLUMNS.encode() + b'\n"unterminated', {}, "invalid_csv"),
    ],
)
def test_unreadable_files_are_422(data, kwargs, code):
    assert rejected(data, **kwargs) == (code, 422)


def test_header_only_and_blank_lines():
    result = parse(hevy("", ",,,,,,,,,,,,,"))
    assert (result["workouts"], result["sets"]) == ([], 0)
    assert result["skipped"] == {"cardio": 0, "invalid": 0}
    assert parse(hevy(hevy_row()), fmt="hevy")["sets"] == 1


def test_strong_distance_in_meters_is_cardio():
    data = (
        "Date,Workout Name,Exercise Name,Set Order,Weight,Reps,Distance (meters)\n"
        "2025-01-15 18:00:00,A,Remo Ergômetro,1,0,0,2000\n"
    )
    result = parse(data)
    assert result["skipped"] == {"cardio": 1, "invalid": 0}
    assert result["workouts"] == []


def test_same_exercise_in_another_case_or_accent_is_one_entry_with_the_first_name():
    result = parse(
        hevy(
            hevy_row(exercise="Elevação  Pélvica"),
            hevy_row(exercise="Bench"),
            hevy_row(exercise="elevacao pelvica"),
            hevy_row(exercise="BENCH "),
            hevy_row(exercise="bench", start="11 Jun 2024, 08:15"),
        )
    )
    first, second = result["workouts"]
    assert [(e["name"], e["work_sets_count"]) for e in first["exercises"]] == [
        ("Elevação Pélvica", 2),
        ("Bench", 2),
    ]
    assert [e["name"] for e in second["exercises"]] == ["bench"]


@pytest.mark.parametrize("name", ["Elevação  Pélvica", " SUPINO Inclinado ", "Tríceps\tCorda"])
def test_grouping_key_matches_the_store_normalisation(name):
    cleaned = csv_import._clean_name(name)
    assert csv_import._name_key(cleaned) == exercise_norm(name)
