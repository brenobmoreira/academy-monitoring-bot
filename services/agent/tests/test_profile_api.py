"""Tests for /api/profile and /api/profile/onboarding-dismiss in workout_asgi."""

from __future__ import annotations

import asyncio
import sqlite3
from typing import Any

import pytest
from starlette.testclient import TestClient

from agent import workout_asgi

ORIGIN = "https://shape.example.test"
ACCESS_CODE = "a-long-fixture-code-never-used-in-production"

EMPTY_PROFILE = {
    "today": "2026-10-20",
    "profile": {
        "name": None,
        "heightCm": None,
        "startWeightKg": None,
        "weightKg": None,
        "weightDate": None,
        "measures": None,
    },
    "objective": None,
    "routine": {"strengthPerWeek": None, "cardioPerWeek": None},
    "goals": {
        "id": None,
        "start": None,
        "kcal": None,
        "protein": None,
        "carbs": None,
        "fat": None,
        "waterL": None,
    },
}

CONFIGURED_PROFILE = {
    "today": "2026-10-20",
    "profile": {
        "name": "Luan",
        "heightCm": 178,
        "startWeightKg": 82.0,
        "weightKg": 80.5,
        "weightDate": "2026-10-19",
        "measures": {
            "date": "2026-10-15",
            "waistCm": 83,
            "hipCm": 98,
            "chestCm": 102,
            "armCm": 36,
            "thighCm": 58,
        },
    },
    "objective": {
        "id": "O001",
        "name": "Recomposição corporal",
        "analysisType": "recomposicao",
        "label": "Recomposição",
        "start": "2026-09-15",
        "status": "Vigente",
    },
    "routine": {"strengthPerWeek": 4, "cardioPerWeek": 2},
    "goals": {
        "id": "M001",
        "start": "2026-09-15",
        "kcal": 2400,
        "protein": 150,
        "carbs": 303.75,
        "fat": 65,
        "waterL": 3.0,
    },
}


@pytest.fixture
def setup(monkeypatch, tmp_path):
    for name, value in {
        "SHAPE_PILOT_ORIGIN": ORIGIN,
        "SHAPE_PILOT_ACCESS_CODE": ACCESS_CODE,
        "SHAPE_PILOT_DB": str(tmp_path / "pilot.sqlite3"),
        "SHEET_API_URL": "https://sheet.example.test/exec",
        "SHEET_API_KEY": "sheet-fixture-secret",
    }.items():
        monkeypatch.setenv(name, value)


class ProfileSheet:
    def __init__(self, profile_response: dict[str, Any] | None = None) -> None:
        self.profile_response: dict[str, Any] = (
            profile_response if profile_response is not None else {"ok": True, "result": CONFIGURED_PROFILE}
        )
        self.upsert_response: dict[str, Any] = {
            "ok": True,
            "result": {**CONFIGURED_PROFILE, "changed": {"config": [], "objective": None, "goal": None}},
        }
        self.catalog_response: dict[str, Any] = {
            "ok": True,
            "result": {
                "today": "2026-10-20",
                "client": {"name": "Luan"},
                "todayDiary": {"weightKg": 80.5},
                "weeklySessions": [0, 1, 2, 3],
                "sessions": ["Upper"],
            },
        }
        self.phase_response: dict[str, Any] = {
            "ok": True,
            "result": {
                "date": "2026-10-20",
                "objective": {
                    "id": "O001",
                    "name": "Recomposição corporal",
                    "analysisType": "recomposicao",
                    "label": "Recomposição",
                    "start": "2026-09-15",
                    "status": "Vigente",
                    "startWeightKg": 82.0,
                },
                "goal": {
                    "id": "M001",
                    "start": "2026-09-15",
                    "kcal": 2400,
                    "protein": 150,
                    "carbs": 303.75,
                    "fat": 65,
                    "strengthPerWeek": 4,
                    "cardioPerWeek": 2,
                },
            },
        }
        self.upserts: list[tuple[dict[str, Any], str | None]] = []
        self.phase_calls: list[str] = []

    async def catalog(self) -> dict[str, Any]:
        return self.catalog_response

    async def phase(self, day: str) -> dict[str, Any]:
        self.phase_calls.append(day)
        return self.phase_response

    async def profile_get(self) -> dict[str, Any]:
        return self.profile_response

    async def profile_upsert(
        self, payload: dict[str, Any], *, request_id: str | None = None
    ) -> dict[str, Any]:
        self.upserts.append((payload, request_id))
        return self.upsert_response


def auth_headers(client: TestClient, sheet: ProfileSheet) -> dict[str, str]:
    client.app.state.sheet = sheet
    res = client.post("/api/session", json={"code": ACCESS_CODE}, headers={"Origin": ORIGIN})
    assert res.status_code == 200
    account = client.get("/api/catalog").json()["account"]
    return {"Origin": ORIGIN, "X-Shape-Account": account}


def test_get_profile_auth_and_configured_vs_new_user(setup):
    sheet = ProfileSheet({"ok": True, "result": CONFIGURED_PROFILE})
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert client.get("/api/profile").status_code == 401
        headers = auth_headers(client, sheet)
        assert client.get("/api/profile").status_code == 409
        assert client.get("/api/profile", headers={"X-Shape-Account": "wrong"}).status_code == 409

        configured = client.get("/api/profile", headers=headers)
        assert configured.status_code == 200
        assert configured.headers["Cache-Control"] == "no-store"
        body = configured.json()
        assert body["profile"]["name"] == "Luan"
        assert body["goals"]["waterL"] == 3.0
        assert body["supportsProfileWrite"] is True
        assert body["sheetApiVersion"] == "v13"
        assert body["onboarding"]["needsOnboarding"] is False
        assert body["onboarding"]["missingFields"] == []

        # Empty/new sheet needs onboarding
        sheet.profile_response = {"ok": True, "result": EMPTY_PROFILE}
        fresh = client.get("/api/profile", headers=headers).json()
        assert fresh["onboarding"]["needsOnboarding"] is True
        assert fresh["onboarding"]["missingFields"] == ["objective", "goals.kcal", "goals.protein"]


def test_get_profile_graceful_fallback_for_legacy_sheet_v12(setup):
    sheet = ProfileSheet(
        {
            "ok": False,
            "writeState": "none",
            "errors": [
                {"path": "op", "code": "unknown_op", "message": 'operação desconhecida "profile.get"'}
            ],
        }
    )
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = auth_headers(client, sheet)
        res = client.get("/api/profile", headers=headers)
        assert res.status_code == 200
        body = res.json()
        assert body["supportsProfileWrite"] is False
        assert body["sheetApiVersion"] == "legacy"
        assert body["profile"]["name"] == "Luan"
        assert body["profile"]["weightKg"] == 80.5
        assert body["objective"]["analysisType"] == "recomposicao"
        assert body["goals"]["kcal"] == 2400
        assert body["goals"]["protein"] == 150
        assert body["onboarding"]["needsOnboarding"] is False
        assert sheet.phase_calls == ["2026-10-20"]

        # Upstream catalog failure during fallback -> 502
        sheet.catalog_response = {"ok": False, "errors": [{"code": "unavailable", "message": "down"}]}
        assert client.get("/api/profile", headers=headers).status_code == 502


def test_put_profile_validation_auth_and_origin(setup):
    sheet = ProfileSheet()
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert (
            client.put(
                "/api/profile", json={"goals": {"waterL": 3.0}}, headers={"Origin": ORIGIN}
            ).status_code
            == 401
        )
        headers = auth_headers(client, sheet)
        assert (
            client.put(
                "/api/profile",
                json={"goals": {"waterL": 3.0}},
                headers={**headers, "Origin": "https://evil.test"},
            ).status_code
            == 403
        )
        assert (
            client.put(
                "/api/profile", json={"goals": {"waterL": 3.0}}, headers={"Origin": ORIGIN}
            ).status_code
            == 409
        )

        invalid_payloads: list[dict[str, Any]] = [
            {},
            {"unknown": 1},
            {"profile": {"weightKg": 20}},
            {"profile": {"heightCm": 99}},
            {"profile": {"heightCm": 10**400}},
            {"profile": {"weightKg": True}},
            {"profile": {"measures": {"waistCm": 0}}},
            {"objective": {"analysisType": "invalido"}},
            {"routine": {"strengthPerWeek": 15}},
            {"routine": {"cardioPerWeek": 2.5}},
            {"goals": {"kcal": 400}},
            {"goals": {"protein": 10}},
            {"goals": {"waterL": 0.2}},
            {"goals": {"carbs": -5}},
            {"goals": {"fat": -1}},
            {"date": "2099-01-01", "goals": {"waterL": 3.0}},
            {"id": "bad id!", "goals": {"waterL": 3.0}},
        ]
        for bad in invalid_payloads:
            r = client.put("/api/profile", json=bad, headers=headers)
            assert r.status_code == 400, f"expected 400 for {bad}, got {r.status_code}"
            assert r.json()["code"] == "invalid_profile"
        assert sheet.upserts == []


def test_put_profile_full_partial_idempotency_and_restart(setup):
    sheet = ProfileSheet({"ok": True, "result": EMPTY_PROFILE})
    payload = {
        "id": "profile-save-uuid-001",
        "completeOnboarding": True,
        "profile": {"name": "Luan", "heightCm": 178, "weightKg": 80.5, "measures": {"waistCm": 83}},
        "objective": {"analysisType": "recomposicao"},
        "routine": {"strengthPerWeek": 4, "cardioPerWeek": 2},
        "goals": {"kcal": 2400, "protein": 150, "waterL": 3.0},
    }
    with TestClient(workout_asgi.app, base_url=ORIGIN) as first:
        headers = auth_headers(first, sheet)
        r1 = first.put("/api/profile", json=payload, headers=headers)
        assert r1.status_code == 200
        body = r1.json()
        assert body["ok"] is True
        assert body["status"] == "saved"
        assert body["onboarding"]["completed"] is True
        assert body["onboarding"]["dismissed"] is False
        assert body["onboarding"]["needsOnboarding"] is False
        assert len(sheet.upserts) == 1
        assert sheet.upserts[0][1] == f"shape:{headers['X-Shape-Account']}:profile:profile-save-uuid-001"
        token = first.cookies[workout_asgi.COOKIE_NAME]

    # Restart app: same id replays saved receipt without calling sheet again; different payload -> 409
    with TestClient(workout_asgi.app, base_url=ORIGIN) as second:
        second.app.state.sheet = sheet
        second.cookies.set(workout_asgi.COOKIE_NAME, token)
        r2 = second.put("/api/profile", json=payload, headers=headers)
        assert r2.status_code == 200
        assert r2.json() == body
        assert len(sheet.upserts) == 1

        conflict = second.put(
            "/api/profile",
            json={"id": "profile-save-uuid-001", "goals": {"waterL": 4.0}},
            headers=headers,
        )
        assert conflict.status_code == 409
        assert conflict.json()["code"] == "submission_conflict"

        # Partial edit without id works cleanly
        r3 = second.put("/api/profile", json={"goals": {"waterL": 3.5}}, headers=headers)
        assert r3.status_code == 200
        assert len(sheet.upserts) == 2
        assert sheet.upserts[1][0] == {"goals": {"waterL": 3.5}}


def test_put_profile_upstream_errors(setup):
    sheet = ProfileSheet()
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        headers = auth_headers(client, sheet)

        # Legacy @12 sheet refuses profile.upsert with unknown_op -> 503, and does NOT lock the id
        sheet.upsert_response = {
            "ok": False,
            "writeState": "none",
            "errors": [{"path": "op", "code": "unknown_op", "message": "unknown"}],
        }
        r = client.put(
            "/api/profile",
            json={"id": "retry-after-v12", "goals": {"waterL": 3.0}},
            headers=headers,
        )
        assert r.status_code == 503
        assert r.json()["code"] == "profile_write_unsupported"

        # Once Apps Script upgrades to @13, retrying the same id succeeds (200 saved)
        sheet.upsert_response = {
            "ok": True,
            "result": {**CONFIGURED_PROFILE, "changed": {"config": ["routine.waterGoalL"]}},
        }
        r_after_upgrade = client.put(
            "/api/profile",
            json={"id": "retry-after-v12", "goals": {"waterL": 3.0}},
            headers=headers,
        )
        assert r_after_upgrade.status_code == 200
        assert r_after_upgrade.json()["status"] == "saved"

        # Transient unauthorized / unavailable (not_committed) -> 502 and does NOT lock the id
        for transient_code in ("unauthorized", "unavailable"):
            sheet.upsert_response = {
                "ok": False,
                "writeState": "none",
                "errors": [{"path": "", "code": transient_code, "message": "transient"}],
            }
            sub_id = f"retry-{transient_code}"
            r_err = client.put(
                "/api/profile",
                json={"id": sub_id, "goals": {"waterL": 3.0}},
                headers=headers,
            )
            assert r_err.status_code == 502
            assert r_err.json()["code"] == "profile_unavailable"

            sheet.upsert_response = {
                "ok": True,
                "result": {**CONFIGURED_PROFILE, "changed": {"config": ["routine.waterGoalL"]}},
            }
            r_ok = client.put(
                "/api/profile",
                json={"id": sub_id, "goals": {"waterL": 3.0}},
                headers=headers,
            )
            assert r_ok.status_code == 200
            assert r_ok.json()["status"] == "saved"

        # Uncertain outcome -> 503; retry with same id + payload resends same requestId and reconciles
        sheet.upsert_response = {
            "ok": False,
            "writeState": "unknown",
            "errors": [{"code": "write_uncertain"}],
        }
        r = client.put(
            "/api/profile",
            json={"id": "uncertain-id-1234", "goals": {"waterL": 3.0}},
            headers=headers,
        )
        assert r.status_code == 503
        assert r.json()["status"] == "uncertain"
        first_req_id = sheet.upserts[-1][1]

        # Conflicting payload with same id while uncertain -> 409 submission_conflict
        r_conflict = client.put(
            "/api/profile",
            json={"id": "uncertain-id-1234", "goals": {"waterL": 4.0}},
            headers=headers,
        )
        assert r_conflict.status_code == 409
        assert r_conflict.json()["code"] == "submission_conflict"

        # Retry with same id + same payload reconciles with the sheet using the exact same requestId
        sheet.upsert_response = {
            "ok": True,
            "result": {**CONFIGURED_PROFILE, "deduplicated": True, "changed": {"config": []}},
        }
        r_reconciled = client.put(
            "/api/profile",
            json={"id": "uncertain-id-1234", "goals": {"waterL": 3.0}},
            headers=headers,
        )
        assert r_reconciled.status_code == 200
        assert r_reconciled.json()["status"] == "saved"
        assert sheet.upserts[-1][1] == first_req_id


def test_onboarding_dismiss_persists_without_sheet_write_and_clears_on_complete(setup):
    sheet = ProfileSheet({"ok": True, "result": EMPTY_PROFILE})
    with TestClient(workout_asgi.app, base_url=ORIGIN) as client:
        assert client.post("/api/profile/onboarding-dismiss", headers={"Origin": ORIGIN}).status_code == 401
        headers = auth_headers(client, sheet)
        assert (
            client.post(
                "/api/profile/onboarding-dismiss", headers={**headers, "Origin": "https://other.test"}
            ).status_code
            == 403
        )
        assert client.post("/api/profile/onboarding-dismiss", headers={"Origin": ORIGIN}).status_code == 409

        # Before dismiss: needsOnboarding is True
        assert client.get("/api/profile", headers=headers).json()["onboarding"]["needsOnboarding"] is True

        # Dismiss without writing to sheet
        d = client.post("/api/profile/onboarding-dismiss", headers=headers)
        assert d.status_code == 200
        d_body = d.json()
        assert d_body["ok"] is True
        assert d_body["onboarding"]["dismissed"] is True
        assert d_body["onboarding"]["needsOnboarding"] is False
        assert sheet.upserts == []

        # Subsequent GET sees dismissed=True and needsOnboarding=False
        after = client.get("/api/profile", headers=headers).json()
        assert after["onboarding"]["dismissed"] is True
        assert after["onboarding"]["needsOnboarding"] is False

        # Completing onboarding via PUT clears dismissed and sets completed=True
        done = client.put(
            "/api/profile",
            json={"completeOnboarding": True, "goals": {"kcal": 2400, "protein": 150}},
            headers=headers,
        )
        assert done.status_code == 200
        assert done.json()["onboarding"]["completed"] is True
        assert done.json()["onboarding"]["dismissed"] is False


def test_orphaned_pending_and_cancelled_profile_write_recover_to_uncertain(setup, tmp_path):
    db_path = tmp_path / "pilot.sqlite3"
    sheet = ProfileSheet()
    payload = {"id": "orphan-pending-01", "goals": {"waterL": 3.0}}

    # (a) Simulate an orphaned 'pending' row left behind by a crashed process before restart
    with TestClient(workout_asgi.app, base_url=ORIGIN) as first:
        headers = auth_headers(first, sheet)
        digest = workout_asgi._canonical_digest(
            {"payload": {"goals": {"waterL": 3.0}}, "completeOnboarding": False}
        )
        with sqlite3.connect(db_path) as db:
            db.execute(
                "INSERT INTO profile_writes(id, digest, status, response_json) "
                "VALUES (?, ?, 'pending', NULL)",
                ("orphan-pending-01", digest),
            )
        token = first.cookies[workout_asgi.COOKIE_NAME]

    with TestClient(workout_asgi.app, base_url=ORIGIN) as restarted:
        restarted.app.state.sheet = sheet
        restarted.cookies.set(workout_asgi.COOKIE_NAME, token)
        with sqlite3.connect(db_path) as db:
            status = db.execute(
                "SELECT status FROM profile_writes WHERE id = ?", ("orphan-pending-01",)
            ).fetchone()[0]
        assert status == "uncertain"

        r_recovered = restarted.put("/api/profile", json=payload, headers=headers)
        assert r_recovered.status_code == 200
        assert r_recovered.json()["status"] == "saved"

        # (b) CancelledError during profile_upsert marks 'uncertain' instead of leaving 'pending'
        cancel_payload = {"id": "cancelled-write-01", "goals": {"waterL": 3.2}}
        orig_upsert = sheet.profile_upsert

        async def cancel_once(
            payload: dict[str, Any], *, request_id: str | None = None
        ) -> dict[str, Any]:
            sheet.upserts.append((payload, request_id))
            raise asyncio.CancelledError

        sheet.profile_upsert = cancel_once  # type: ignore[method-assign]
        r_cancelled = restarted.put("/api/profile", json=cancel_payload, headers=headers)
        assert r_cancelled.status_code == 503

        first_req_id = sheet.upserts[-1][1]
        with sqlite3.connect(db_path) as db:
            status = db.execute(
                "SELECT status FROM profile_writes WHERE id = ?", ("cancelled-write-01",)
            ).fetchone()[0]
        assert status == "uncertain"

        sheet.profile_upsert = orig_upsert  # type: ignore[method-assign]
        r_retry = restarted.put("/api/profile", json=cancel_payload, headers=headers)
        assert r_retry.status_code == 200
        assert r_retry.json()["status"] == "saved"
        assert sheet.upserts[-1][1] == first_req_id
