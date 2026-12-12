"""Plan links (spec bloco 3, section 5): privacy of the snapshot, the code, expiry and revocation,
rate limit, idempotent import, undo and cross-account isolation. Every name and number is synthetic."""

from __future__ import annotations

import json
import sqlite3
import time
from typing import Any

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi
from agent.plan_share import has_private_metric_text, normalize_code
from agent.storage.sqlite_store import (
    LEAGUE_INVITE_ALPHABET,
    PLAN_SHARE_MAX_ACTIVE,
    PLAN_SHARE_TTL_SECONDS,
    SCHEMA_VERSION,
    SqliteShapeStore,
)

ORIGIN = "https://shape.example.test"
PEPPER = "plan-share-session-pepper-very-secret-1234"
LUAN_CODE = "luan-access-code-for-tests-0001"
BRENO_CODE = "breno-access-code-for-tests-0002"
SECRETS = (
    "40 kg",
    "ombro",
    "30kg",
    "70kg",
    "82.5",
    "nota-privada",
    "meta-privada",
    "INATIVO-SECRETO",
    "luan",
    "Luan",
)
ALLOWED_PLAN_KEYS = {"name", "sessions"}
ALLOWED_SESSION_KEYS = {"name", "exercises"}
ALLOWED_EXERCISE_KEYS = {
    "name",
    "muscleGroup",
    "setsTarget",
    "repsMin",
    "repsMax",
    "rirTarget",
    "restSeconds",
}


@pytest.fixture
def env(monkeypatch, tmp_path):
    path = tmp_path / "shape.sqlite3"
    store = SqliteShapeStore(path, PEPPER)
    luan = store.create_user("luan", "Luan", LUAN_CODE)
    breno = store.create_user("breno", "Breno", BRENO_CODE)
    for var in ("SHEET_API_URL", "SHEET_API_KEY", "SHAPE_PILOT_ACCESS_CODE", "SHAPE_DEFAULT_USER"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("SHAPE_BACKEND", "sqlite")
    monkeypatch.setenv("SHAPE_PILOT_ORIGIN", ORIGIN)
    monkeypatch.setenv("SHAPE_SQLITE_DB", str(path))
    monkeypatch.setenv("SHAPE_SESSION_PEPPER", PEPPER)
    return {"store": store, "path": path, "luan": luan.id, "breno": breno.id}


def _client() -> TestClient:
    return TestClient(workout_asgi.app, base_url=ORIGIN)


def _sign_in(client: TestClient, user_id: str, slug: str = "luan", code: str = LUAN_CODE) -> dict[str, str]:
    res = client.post("/api/session", json={"slug": slug, "code": code}, headers={"Origin": ORIGIN})
    assert res.status_code == 200
    return {"Origin": ORIGIN, "X-Shape-Account": user_id}


def _exercise(name: str, group: str = "Peito", **extra: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "name": name,
        "muscleGroup": group,
        "setsTarget": 3,
        "repsMin": 8,
        "repsMax": 12,
        "rirTarget": 1,
        "restSeconds": 90,
    }
    return {**base, **extra}


def _rich_plan() -> dict[str, Any]:
    """A plan whose free-text and neighbouring data are full of things that must never leave."""
    return {
        "name": "Upper Lower",
        "sessions": [
            {
                "name": "Treino A",
                "exercises": [
                    _exercise(
                        "Supino Reto",
                        prescription="4x8 com 40 kg, cuidado com o ombro",
                        alternative="Supino halter 30kg",
                    ),
                    _exercise("Crucifixo Cabo Pessoal"),
                    {
                        "name": "Remada Livre",
                        "muscleGroup": "Costas",
                        "setsTarget": None,
                        "repsMin": None,
                        "repsMax": None,
                        "prescription": "3x8 com 70kg",
                    },
                    _exercise("Exercicio INATIVO-SECRETO", active=False),
                ],
            },
            {"name": "Treino B", "exercises": [_exercise("Agachamento Livre", "Quadríceps")]},
        ],
    }


def _seed_author(store: SqliteShapeStore, path, user_id: str, plan: dict[str, Any] | None = None) -> None:
    receipt = store.put_plan(user_id, None, None, plan or _rich_plan())
    assert receipt.status == "saved"
    store.upsert_body_checkin(user_id, "2026-12-01", weight_kg=82.5)
    with sqlite3.connect(path) as db:
        db.execute(
            "INSERT INTO workout_logs (user_id, submission_id, workout_date, session_name, complete, "
            "created_at) VALUES (?, 's1', '2026-12-01', 'Treino A', 1, 1)",
            (user_id,),
        )
        db.execute(
            "INSERT INTO workout_exercises (workout_log_id, position, exercise_name, exercise_norm, "
            "work_json, best_kg, pain, note) VALUES (1, 0, 'Supino Reto', 'supino reto', '[]', 82.5, 3, "
            "'nota-privada meta-privada')"
        )


def _create(client: TestClient, headers: dict[str, str], **body: Any) -> Any:
    return client.post("/api/plan-shares", json=body, headers=headers)


def _share(client: TestClient, headers: dict[str, str]) -> dict[str, Any]:
    res = _create(client, headers)
    assert res.status_code == 201, res.text
    return res.json()


def _preview(client: TestClient, headers: dict[str, str], code: str) -> Any:
    return client.post("/api/plan-shares/preview", json={"code": code}, headers=headers)


def _import(client: TestClient, headers: dict[str, str], code: str, request_id: str = "a" * 32) -> Any:
    return client.post("/api/plan-shares/import", json={"code": code, "id": request_id}, headers=headers)


def _rows(path, sql: str, params: tuple = ()) -> list[tuple]:
    with sqlite3.connect(path) as db:
        return db.execute(sql, params).fetchall()


def _walk(value: Any):
    if isinstance(value, dict):
        for key, item in value.items():
            yield key
            yield from _walk(item)
    elif isinstance(value, list):
        for item in value:
            yield from _walk(item)
    else:
        yield value


# ---- privacy of the snapshot --------------------------------------------------------------------


def test_snapshot_carries_only_the_allowed_fields(env) -> None:
    store, path, luan = env["store"], env["path"], env["luan"]
    _seed_author(store, path, luan)
    with _client() as client:
        headers = _sign_in(client, luan)
        draft = client.post("/api/plan-shares/draft", json={}, headers=headers)
        assert draft.status_code == 200
        created = _share(client, headers)
        shown = _preview(client, headers, created["code"]).json()
        listed = client.get("/api/plan-shares", headers=headers).json()
    for snapshot in (draft.json()["snapshot"], created["snapshot"], shown["snapshot"]):
        assert set(snapshot) == ALLOWED_PLAN_KEYS
        for session in snapshot["sessions"]:
            assert set(session) == ALLOWED_SESSION_KEYS
            for exercise in session["exercises"]:
                assert set(exercise) == ALLOWED_EXERCISE_KEYS
        everything = json.dumps(snapshot, ensure_ascii=False)
        for secret in SECRETS:
            assert secret not in everything, secret
        names = [e["name"] for s in snapshot["sessions"] for e in s["exercises"]]
        assert "Exercicio INATIVO-SECRETO" not in names and len(names) == 4
    # The stored copy, the list and the draft hold no secret either.
    stored = _rows(env["path"], "SELECT snapshot_json FROM plan_shares")[0][0]
    for text in (stored, json.dumps(listed), json.dumps(draft.json())):
        for secret in SECRETS:
            assert secret not in text, secret
    assert all(not isinstance(v, str) or v for v in _walk(draft.json()["snapshot"]))


def test_exercise_with_only_a_prescription_goes_without_range_and_says_so(env) -> None:
    store, path, luan, breno = env["store"], env["path"], env["luan"], env["breno"]
    _seed_author(store, path, luan)
    with _client() as client:
        headers = _sign_in(client, luan)
        draft = client.post("/api/plan-shares/draft", json={}, headers=headers).json()
        remada = next(
            e for s in draft["snapshot"]["sessions"] for e in s["exercises"] if e["name"] == "Remada Livre"
        )
        assert (remada["setsTarget"], remada["repsMin"], remada["repsMax"]) == (None, None, None)
        assert [w["code"] for w in draft["warnings"]] == ["no_range"]
        assert draft["warnings"][0]["exercise"] == "Remada Livre"
        assert "faixa" in draft["warnings"][0]["message"]
        code = _share(client, headers)["code"]
    with _client() as client:
        headers = _sign_in(client, breno, "breno", BRENO_CODE)
        assert [w["code"] for w in _preview(client, headers, code).json()["warnings"]] == ["no_range"]
        plan = _import(client, headers, code).json()["plan"]
        # The imported plan is valid for the plan editor: our own text stands in for the range.
        remada = next(e for s in plan["sessions"] for e in s["exercises"] if e["name"] == "Remada Livre")
        assert remada["prescription"] == "Sem faixa definida"
        editor = {  # what the plan editor sends back: no ids or sort orders
            "name": plan["name"],
            "sessions": [
                {
                    "name": s["name"],
                    "exercises": [
                        {k: v for k, v in e.items() if k not in ("id", "sortOrder")} for e in s["exercises"]
                    ],
                }
                for s in plan["sessions"]
            ],
        }
        saved = client.put("/api/plan", json=editor, headers=headers)
        assert saved.status_code == 200, saved.text


@pytest.mark.parametrize(
    "text",
    [
        "Supino 80kg",
        "Supino 100kilos",
        "Gordura 15%",
        "Cintura 80cm",
        "Dieta 2000 kcal",
        "Supino 80x5",
        "Supino 5x80",
        "Supino (80k)",
        "Supino cem kilos",
        "Peso Morto 140",
        "Peso 8",
        "８０ｋｇ",
    ],
)
def test_guard_flags_loads_and_measures(text: str) -> None:
    assert has_private_metric_text(text), text


@pytest.mark.parametrize(
    "text",
    ["Peso Morto", "Peso Morto Romeno", "Treino 5x5", "Leg Press 45°", "Supino Reto", "Abdominal na polia"],
)
def test_guard_lets_legitimate_names_through(text: str) -> None:
    assert not has_private_metric_text(text), text


def test_draft_flags_own_names_that_look_like_a_load_or_a_measure(env) -> None:
    store, path, luan = env["store"], env["path"], env["luan"]
    plan = {
        "name": "Ficha 80kg",
        "sessions": [
            {
                "name": "Treino 5x5",
                "exercises": [
                    _exercise("Supino 100kg Meu"),
                    _exercise("Peso Morto Meu", "Costas"),
                    _exercise("Supino Reto Barra"),
                ],
            },
            {"name": "Cintura 80cm", "exercises": [_exercise("Rosca Direta Barra", "Bíceps")]},
        ],
    }
    _seed_author(store, path, luan, plan)
    with _client() as client:
        headers = _sign_in(client, luan)
        draft = client.post("/api/plan-shares/draft", json={}, headers=headers).json()
    flagged = {(w["field"], w["text"]) for w in draft["privacyWarnings"]}
    assert flagged == {("plan", "Ficha 80kg"), ("exercise", "Supino 100kg Meu"), ("session", "Cintura 80cm")}


def test_the_link_is_a_snapshot_of_the_moment(env) -> None:
    store, path, luan = env["store"], env["path"], env["luan"]
    _seed_author(store, path, luan)
    with _client() as client:
        headers = _sign_in(client, luan)
        created = _share(client, headers)
        store.put_plan(
            luan,
            None,
            None,
            {"name": "Outra", "sessions": [{"name": "X", "exercises": [_exercise("Rosca")]}]},
        )
        shown = _preview(client, headers, created["code"]).json()["snapshot"]
    assert shown["name"] == "Upper Lower" and len(shown["sessions"]) == 2


def test_create_refuses_what_changed_since_the_preview_and_empty_plans(env) -> None:
    store, path, luan = env["store"], env["path"], env["luan"]
    with _client() as client:
        headers = _sign_in(client, luan)
        res = client.post("/api/plan-shares/draft", json={}, headers=headers)
        assert (res.status_code, res.json()["code"]) == (422, "empty_plan")
        assert _create(client, headers).status_code == 422
        _seed_author(store, path, luan)
        digest = client.post("/api/plan-shares/draft", json={}, headers=headers).json()["digest"]
        store.put_plan(
            luan,
            None,
            None,
            {"name": "Outra", "sessions": [{"name": "X", "exercises": [_exercise("Rosca")]}]},
        )
        res = _create(client, headers, digest=digest)
        assert (res.status_code, res.json()["code"]) == (409, "plan_changed")
        assert _create(client, headers, digest="not-a-digest").status_code == 422
        assert _create(client, headers, extra=1).status_code == 422


# ---- the code -----------------------------------------------------------------------------------


def test_code_is_twelve_characters_shown_once_and_stored_only_as_a_hash(env) -> None:
    store, path, luan = env["store"], env["path"], env["luan"]
    _seed_author(store, path, luan)
    before = int(time.time())
    with _client() as client:
        headers = _sign_in(client, luan)
        created = _share(client, headers)
        listed = client.get("/api/plan-shares", headers=headers)
    code = created["code"]
    assert len(code) == 12 and set(code) <= set(LEAGUE_INVITE_ALPHABET)
    assert before + PLAN_SHARE_TTL_SECONDS <= created["expiresAt"] <= before + PLAN_SHARE_TTL_SECONDS + 5
    (row,) = _rows(path, "SELECT code_hash, snapshot_json FROM plan_shares")
    assert code not in row[0] and code not in row[1] and len(row[0]) == 64
    assert code not in json.dumps(listed.json()) and "code" not in listed.json()["shares"][0]
    assert listed.json()["shares"][0]["importCount"] == 0
    assert normalize_code(f" {code[:4].lower()}-{code[4:8]} {code[8:]} ") == code
    assert normalize_code("SHORT") is None


def test_five_active_links_per_person_and_revoking_frees_a_slot(env) -> None:
    store, path, luan, breno = env["store"], env["path"], env["luan"], env["breno"]
    _seed_author(store, path, luan)
    with _client() as client:
        headers = _sign_in(client, luan)
        made = [_share(client, headers) for _ in range(PLAN_SHARE_MAX_ACTIVE)]
        res = _create(client, headers)
        assert (res.status_code, res.json()["code"]) == (409, "share_limit")
        assert client.delete(f"/api/plan-shares/{made[0]['id']}", headers=headers).status_code == 200
        assert _create(client, headers).status_code == 201
        assert len(client.get("/api/plan-shares", headers=headers).json()["shares"]) == PLAN_SHARE_MAX_ACTIVE
    with _client() as client:  # another person cannot revoke or see them
        other = _sign_in(client, breno, "breno", BRENO_CODE)
        res = client.delete(f"/api/plan-shares/{made[1]['id']}", headers=other)
        assert (res.status_code, res.json()["code"]) == (404, "share_not_found")
        assert client.delete(f"/api/plan-shares/{'0' * 32}", headers=other).status_code == 404
        assert client.delete("/api/plan-shares/not-an-id", headers=other).status_code == 404
        assert client.get("/api/plan-shares", headers=other).json() == {"shares": []}
    assert _rows(path, "SELECT COUNT(*) FROM plan_shares WHERE revoked_at IS NULL") == [
        (PLAN_SHARE_MAX_ACTIVE,)
    ]


def test_invalid_expired_revoked_and_deactivated_author_look_the_same(env) -> None:
    store, path, luan, breno = env["store"], env["path"], env["luan"], env["breno"]
    _seed_author(store, path, luan)
    snapshot, _, _ = store.plan_share_draft(luan)
    expired = store.create_plan_share(luan, snapshot, now=int(time.time()) - PLAN_SHARE_TTL_SECONDS - 10)
    assert expired is not None
    with _client() as client:
        headers = _sign_in(client, luan)
        revoked = _share(client, headers)
        assert client.delete(f"/api/plan-shares/{revoked['id']}", headers=headers).status_code == 200
        live = _share(client, headers)
    with _client() as client:
        other = _sign_in(client, breno, "breno", BRENO_CODE)
        assert _preview(client, other, live["code"]).status_code == 200
        store.set_user_active("luan", False)
        answers = []
        for code in (expired["code"], revoked["code"], live["code"], "ABCDEFGHJKLM", "curto", "!!!"):
            for call in (_preview, _import):
                with sqlite3.connect(path) as db:  # each answer is judged on its own, not on the limit
                    db.execute("DELETE FROM login_attempts WHERE scope_key LIKE 'plan_share:%'")
                res = call(client, other, code)
                answers.append((res.status_code, res.json(), res.headers["cache-control"]))
        assert set(map(json.dumps, [(s, b, c) for s, b, c in answers])) == {
            json.dumps((404, {"status": "rejected", "code": "share_not_found"}, "no-store"))
        }
        store.set_user_active("luan", True)
        assert _preview(client, other, live["code"]).status_code == 200
    assert _rows(path, "SELECT COUNT(*) FROM training_plans WHERE user_id = ?", (breno,)) == [(0,)]


def test_preview_and_import_share_a_limit_of_ten_a_minute(env) -> None:
    store, path, luan, breno = env["store"], env["path"], env["luan"], env["breno"]
    _seed_author(store, path, luan)
    with _client() as client:
        author = _sign_in(client, luan)
        code = _share(client, author)["code"]
    with _client() as client:
        headers = _sign_in(client, breno, "breno", BRENO_CODE)
        for _ in range(5):
            assert _preview(client, headers, "ABCDEFGHJKLM").status_code == 404
        for index in range(5):
            assert _import(client, headers, "ABCDEFGHJKLM", f"{index:032x}").status_code == 404
        res = _preview(client, headers, code)
        assert (res.status_code, res.json()["code"]) == (429, "rate_limited")
        assert res.headers["retry-after"] == "60"
        assert _import(client, headers, code).status_code == 429
    assert _rows(path, "SELECT COUNT(*) FROM training_plans WHERE user_id = ?", (breno,)) == [(0,)]


# ---- importing ----------------------------------------------------------------------------------


def _history(path, user_id: str) -> list[tuple]:
    logs = _rows(path, "SELECT * FROM workout_logs WHERE user_id = ?", (user_id,))
    sets = _rows(
        path,
        "SELECT * FROM workout_exercises "
        "WHERE workout_log_id IN (SELECT id FROM workout_logs WHERE user_id = ?)",
        (user_id,),
    )
    return logs + sets


def _own_plan(store: SqliteShapeStore, path, user_id: str) -> str:
    store.put_plan(
        user_id,
        None,
        None,
        {
            "name": "Minha Antiga",
            "sessions": [{"name": "Dia 1", "exercises": [_exercise("Rosca Direta Barra", "Bíceps")]}],
        },
    )
    with sqlite3.connect(path) as db:
        db.execute(
            "INSERT INTO workout_logs (user_id, submission_id, workout_date, session_name, complete, "
            "created_at) VALUES (?, 'b1', '2026-11-01', 'Dia 1', 1, 1)",
            (user_id,),
        )
        db.execute(
            "INSERT INTO workout_exercises (workout_log_id, position, exercise_name, exercise_norm, "
            "work_json, best_kg, best_e1rm) VALUES ((SELECT MAX(id) FROM workout_logs), 0, "
            "'Rosca Direta Barra', 'rosca direta barra', '[]', 30, 35)"
        )
    return str(_rows(path, "SELECT id FROM training_plans WHERE user_id = ?", (user_id,))[0][0])


def test_import_creates_a_new_active_plan_keeps_the_old_one_and_is_idempotent(env) -> None:
    store, path, luan, breno = env["store"], env["path"], env["luan"], env["breno"]
    _seed_author(store, path, luan)
    old_id = _own_plan(store, path, breno)
    history = _history(path, breno)
    with _client() as client:
        author = _sign_in(client, luan)
        code = _share(client, author)["code"]
    with _client() as client:
        headers = _sign_in(client, breno, "breno", BRENO_CODE)
        first = _import(client, headers, code)
        assert first.status_code == 200, first.text
        body = first.json()
        assert body["previousPlanId"] == old_id and body["plan"]["id"] != old_id
        assert body["plan"]["name"] == "Upper Lower"
        retry = _import(client, headers, code)
        assert retry.status_code == 200 and retry.json() == body
        for secret in SECRETS:
            assert secret not in json.dumps(body, ensure_ascii=False), secret
        assert client.get("/api/plan", headers=headers).json()["plan"]["id"] == body["plan"]["id"]
        # The same id for another code is a different request.
        with_other = _share_for(store, luan)
        clash = _import(client, headers, with_other)
        assert (clash.status_code, clash.json()["code"]) == (409, "submission_conflict")
    plans = _rows(
        path, "SELECT id, is_active, name FROM training_plans WHERE user_id = ? ORDER BY created_at", (breno,)
    )
    assert len(plans) == 2 and (old_id, 0, "Minha Antiga") in plans
    assert sum(active for _, active, _ in plans) == 1
    assert _rows(path, "SELECT SUM(import_count) FROM plan_shares") == [(1,)]
    # Old plan rows are intact, and the history, PRs and logs of the importer did not change.
    assert _rows(path, "SELECT COUNT(*) FROM plan_exercises WHERE plan_id = ?", (old_id,)) == [(1,)]
    assert history == _history(path, breno)
    assert _rows(path, "SELECT COUNT(*) FROM idempotency_receipts WHERE kind = 'plan_import'") == [(1,)]


def _share_for(store: SqliteShapeStore, user_id: str) -> str:
    snapshot, _, _ = store.plan_share_draft(user_id)
    created = store.create_plan_share(user_id, snapshot)
    assert created is not None
    return str(created["code"])


def test_a_second_import_with_a_new_id_makes_another_plan_and_the_replay_survives_revocation(env) -> None:
    store, path, luan, breno = env["store"], env["path"], env["luan"], env["breno"]
    _seed_author(store, path, luan)
    with _client() as client:
        author = _sign_in(client, luan)
        created = _share(client, author)
    with _client() as client:
        headers = _sign_in(client, breno, "breno", BRENO_CODE)
        first = _import(client, headers, created["code"], "1" * 32).json()
        second = _import(client, headers, created["code"], "2" * 32).json()
        assert second["plan"]["id"] != first["plan"]["id"] and second["previousPlanId"] == first["plan"]["id"]
    with _client() as client:
        author = _sign_in(client, luan)
        assert client.delete(f"/api/plan-shares/{created['id']}", headers=author).status_code == 200
    with _client() as client:
        headers = _sign_in(client, breno, "breno", BRENO_CODE)
        assert _import(client, headers, created["code"], "1" * 32).json() == first  # already done
        assert _import(client, headers, created["code"], "3" * 32).status_code == 404
    assert _rows(path, "SELECT COUNT(*) FROM training_plans WHERE user_id = ?", (breno,)) == [(2,)]


def test_import_matches_names_and_creates_own_exercises_without_touching_the_catalog(env) -> None:
    store, path, luan, breno = env["store"], env["path"], env["luan"], env["breno"]
    plan = {
        "name": "Ficha Amiga",
        "sessions": [
            {
                "name": "Dia 1",
                "exercises": [
                    _exercise("Supino Reto"),  # an alias of the catalog's "Supino Reto Barra"
                    _exercise("Crucifixo Cabo Pessoal"),
                    _exercise("Cadeira Extensora Do Ze", "Quadríceps"),
                ],
            }
        ],
    }
    _seed_author(store, path, luan, plan)
    globals_before = _rows(path, "SELECT * FROM exercises_catalog WHERE user_id IS NULL ORDER BY id")
    store.upsert_exercise(breno, "Cadeira Extensora Do Ze", "Posteriores")  # theirs, with their own group
    with _client() as client:
        author = _sign_in(client, luan)
        code = _share(client, author)["code"]
    with _client() as client:
        headers = _sign_in(client, breno, "breno", BRENO_CODE)
        imported = _import(client, headers, code).json()["plan"]
    names = [e["name"] for e in imported["sessions"][0]["exercises"]]
    assert names == ["Supino Reto Barra", "Crucifixo Cabo Pessoal", "Cadeira Extensora Do Ze"]
    assert _rows(path, "SELECT * FROM exercises_catalog WHERE user_id IS NULL ORDER BY id") == globals_before
    own = dict(_rows(path, "SELECT name, muscle_group FROM exercises_catalog WHERE user_id = ?", (breno,)))
    assert own == {"Crucifixo Cabo Pessoal": "Peito", "Cadeira Extensora Do Ze": "Posteriores"}
    assert "Supino Reto" not in own  # a match never becomes a duplicate


def test_activate_goes_back_to_the_old_plan_and_only_to_your_own(env) -> None:
    store, path, luan, breno = env["store"], env["path"], env["luan"], env["breno"]
    _seed_author(store, path, luan)
    old_id = _own_plan(store, path, breno)
    luan_plan = str(_rows(path, "SELECT id FROM training_plans WHERE user_id = ?", (luan,))[0][0])
    with _client() as client:
        author = _sign_in(client, luan)
        code = _share(client, author)["code"]
    with _client() as client:
        headers = _sign_in(client, breno, "breno", BRENO_CODE)
        imported = _import(client, headers, code).json()
        back = client.post("/api/plan/activate", json={"planId": imported["previousPlanId"]}, headers=headers)
        assert back.status_code == 200 and back.json()["plan"]["id"] == old_id
        assert client.get("/api/plan", headers=headers).json()["plan"]["name"] == "Minha Antiga"
        for plan_id in (luan_plan, "P00000000", "x" * 65):
            res = client.post("/api/plan/activate", json={"planId": plan_id}, headers=headers)
            assert res.status_code in (404, 422), plan_id
        assert (
            client.post("/api/plan/activate", json={"planId": luan_plan}, headers=headers).status_code == 404
        )
        assert client.post("/api/plan/activate", json={"planId": 7}, headers=headers).status_code == 422
        assert client.post("/api/plan/activate", json={}, headers=headers).status_code == 422
    assert _rows(path, "SELECT is_active FROM training_plans WHERE id = ?", (luan_plan,)) == [(1,)]
    assert _rows(
        path, "SELECT COUNT(*) FROM training_plans WHERE user_id = ? AND is_active = 1", (breno,)
    ) == [(1,)]


# ---- guards -------------------------------------------------------------------------------------

ROUTES = (
    ("POST", "/api/plan-shares/draft", {}),
    ("POST", "/api/plan-shares", {}),
    ("GET", "/api/plan-shares", None),
    ("DELETE", f"/api/plan-shares/{'0' * 32}", None),
    ("POST", "/api/plan-shares/preview", {"code": "ABCDEFGHJKLM"}),
    ("POST", "/api/plan-shares/import", {"code": "ABCDEFGHJKLM", "id": "a" * 32}),
    ("POST", "/api/plan/activate", {"planId": "P00000000"}),
)


def test_routes_refuse_tokens_foreign_origins_and_anonymous_calls(env) -> None:
    store, luan = env["store"], env["luan"]
    token, _ = store.create_api_token(luan, "Claude", "read_write")
    with _client() as client:
        for method, url, body in ROUTES:
            pat = {"Authorization": f"Bearer {token}", "Origin": ORIGIN, "X-Shape-Account": luan}
            res = client.request(method, url, json=body, headers=pat)
            assert (res.status_code, res.json()["code"]) == (403, "pat_forbidden"), url
            assert res.headers["cache-control"] == "no-store"
            assert client.request(method, url, json=body, headers={"Origin": ORIGIN}).status_code == 401, url
        headers = _sign_in(client, luan)
        for method, url, body in ROUTES:
            if method == "GET":
                continue
            res = client.request(method, url, json=body, headers={**headers, "Origin": "https://evil.test"})
            assert (res.status_code, res.json()["code"]) == (403, "origin"), url
            assert client.request(method, url, json=body, headers={"Origin": ORIGIN}).status_code == 409, url
            assert res.headers["cache-control"] == "no-store"
        assert client.get("/api/plan-shares", headers={"Origin": ORIGIN}).status_code == 409


def test_bodies_are_small_json_objects_with_known_fields(env) -> None:
    luan = env["luan"]
    with _client() as client:
        headers = _sign_in(client, luan)
        big = {"code": "ABCDEFGHJKLM", "pad": "x" * 5000}
        assert client.post("/api/plan-shares/preview", json=big, headers=headers).status_code == 413
        assert (
            client.post(
                "/api/plan-shares/preview", content=b"{}", headers={**headers, "Content-Type": "text/plain"}
            ).status_code
            == 415
        )
        for url, body in (
            ("/api/plan-shares/preview", {}),
            ("/api/plan-shares/preview", {"code": 5}),
            ("/api/plan-shares/preview", {"code": "ABCDEFGHJKLM", "x": 1}),
            ("/api/plan-shares/import", {"code": "ABCDEFGHJKLM"}),
            ("/api/plan-shares/import", {"code": "ABCDEFGHJKLM", "id": "short"}),
            ("/api/plan-shares/draft", {"a": 1}),
        ):
            res = client.post(url, json=body, headers=headers)
            assert (res.status_code, res.json()["code"]) == (422, "invalid_request"), (url, body)


def test_the_code_never_reaches_the_logs(env, caplog) -> None:
    store, path, luan = env["store"], env["path"], env["luan"]
    _seed_author(store, path, luan)
    with caplog.at_level("DEBUG"), _client() as client:
        headers = _sign_in(client, luan)
        code = _share(client, headers)["code"]
        _preview(client, headers, code)
        _import(client, headers, code)
    assert code not in caplog.text


def test_capabilities_and_the_sheet_backend(env, monkeypatch, tmp_path) -> None:
    with _client() as client:
        assert client.get("/api/capabilities").json()["features"]["planShare"] is True
    monkeypatch.setenv("SHAPE_BACKEND", "sheet")
    monkeypatch.setenv("SHEET_API_URL", "https://sheet.example.test/exec")
    monkeypatch.setenv("SHEET_API_KEY", "sheet-key-for-tests")
    monkeypatch.setenv("SHAPE_PILOT_ACCESS_CODE", LUAN_CODE * 2)
    monkeypatch.setenv("SHAPE_PILOT_DB", str(tmp_path / "journal.sqlite3"))
    with _client() as client:
        assert client.get("/api/capabilities").json()["features"]["planShare"] is False
        for method, url, body in ROUTES:
            res = client.request(method, url, json=body, headers={"Origin": ORIGIN})
            assert res.status_code == 501, url
            assert res.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("from_version", [8, 9])
def test_migration_adds_plan_shares_to_an_older_database(env, from_version: int) -> None:
    path = env["path"]
    with sqlite3.connect(path) as db:
        db.execute("DROP TABLE plan_shares")
        if from_version == 8:
            db.execute("DROP TABLE progress_photos")
        db.execute(f"PRAGMA user_version = {from_version}")
    SqliteShapeStore(path, PEPPER)
    columns = [r[1] for r in _rows(path, "PRAGMA table_info(plan_shares)")]
    assert columns == [
        "id",
        "user_id",
        "code_hash",
        "snapshot_json",
        "created_at",
        "expires_at",
        "revoked_at",
        "import_count",
    ]
    assert _rows(path, "PRAGMA user_version") == [(SCHEMA_VERSION,)] == [(12,)]
    assert _rows(path, "SELECT name FROM sqlite_master WHERE name = 'idx_plan_shares_user'")
