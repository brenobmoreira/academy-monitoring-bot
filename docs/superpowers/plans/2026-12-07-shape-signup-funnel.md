# Shape Signup Funnel by Invite — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Know, per beta invite code, how many people signed up, how many activated in their first week and how many are still active in week 3, without exposing any personal data.

**Architecture:** Each user created through an invite remembers which invite it used (new nullable column, schema v6). The store computes per-invite aggregates in Python (local dates in the user's timezone). `shape_admin.py funnel` prints or writes them as JSON, and a daily systemd timer drops the JSON in a world-readable metrics folder on the VPS.

**Tech Stack:** Python 3.12, SQLite (`SqliteShapeStore`), argparse CLI, pytest, systemd.

**Spec:** private operations design (owner's OpenBot workspace), section 6.4.1 and 11.5. Requirements extracted below; nothing else from it is needed here.

## Global Constraints

- Output carries **aggregates only**: never slug, display name, user id, email, weights, measures or code hashes.
- Users created without an invite (e.g. `create-user`, the demo account) are **excluded** from the funnel.
- "Activated" = at least **3 distinct local dates** with a workout log or meal log within the user's first **7 days** (signup local date + 0..6).
- "Active in week 3" = at least **1** workout or meal log on signup local date + **14..20**.
- A cohort only counts toward a rate once it is old enough: `eligible_7d` = signups with ≥7 full days elapsed; `eligible_week3` = signups with ≥21 days elapsed.
- Migration must be atomic and preserve all existing rows (same pattern as v4→v5).
- No new dependencies.

## Review Focus

1. Invite revoked or expired after people used it → it must still appear in the funnel with its historical signups.
2. A user who logs 3 times on the **same** day → not activated (distinct dates).
3. Logs right after midnight UTC for a `America/Sao_Paulo` user → counted on the user's local date, not the UTC date.
4. Deactivated users (`is_active = 0`) → still counted in signups (they came from that channel); activity counts as recorded.
5. `--output` to a path whose parent doesn't exist → clear error, non-zero exit, no partial file.

---

### Task 1: Remember the invite used at signup (schema v6)

**Files:**
- Modify: `services/agent/src/agent/storage/sqlite_store.py` (`SCHEMA_VERSION` at line 35; migration block ~lines 895–919; `redeem_beta_invite_and_create_user` ~line 1474, the `INSERT INTO users` ~line 1558)
- Test: `services/agent/tests/test_level1_beta_signup.py`

**Interfaces:**
- Produces: column `users.signup_invite_id TEXT NULL` (references `beta_invites.id`, no FK enforcement needed); index `idx_users_signup_invite ON users(signup_invite_id)`; `SCHEMA_VERSION = 6`.

- [ ] **Step 1: Write the failing tests**

```python
def test_migration_v5_to_v6_adds_signup_invite_id_and_preserves_rows(tmp_path):
    # build a v5 db with one user + one invite (reuse the v4->v5 test helper style), reopen with SqliteShapeStore
    # assert PRAGMA user_version == 6
    # assert "signup_invite_id" in columns of users
    # assert existing user row still there with signup_invite_id IS NULL

def test_signup_records_invite_id(tmp_path):
    # create invite via store.create_beta_invite(max_uses=5, ...); redeem it
    # assert SELECT signup_invite_id FROM users WHERE slug = <new slug> == invite info["id"]
    # create_user(...) without invite -> signup_invite_id IS NULL
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd services/agent && uv run pytest tests/test_level1_beta_signup.py -k "v6 or records_invite" -v`
Expected: FAIL (user_version is 5 / column missing).

- [ ] **Step 3: Implement**

Add `if version < 6:` block: `ALTER TABLE users ADD COLUMN signup_invite_id TEXT` + the index; bump `SCHEMA_VERSION = 6`; pass `invite["id"]` into the `INSERT INTO users` inside `redeem_beta_invite_and_create_user`. Update any test that asserts `schema_version == 5` (search `user_version` / `schema_version` in tests).

- [ ] **Step 4: Run the whole agent suite**

Run: `cd services/agent && uv run pytest -q && uv run ruff check . && uv run ty check`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add services/agent/src/agent/storage/sqlite_store.py services/agent/tests/
git commit -m "feat(shape): remember which beta invite each signup used (schema v6)"
```

---

### Task 2: Funnel aggregates in the store + `shape_admin.py funnel`

**Files:**
- Modify: `services/agent/src/agent/storage/sqlite_store.py` (new method next to `list_beta_invites`, ~line 1429)
- Modify: `scripts/shape_admin.py` (new `cmd_funnel`, parser next to `list-invites` ~line 261)
- Test: `services/agent/tests/test_level1_beta_signup.py` (store) and `scripts/test_shape_admin_and_import.py` (CLI)

**Interfaces:**
- Consumes: `users.signup_invite_id` (Task 1).
- Produces:
  - `SqliteShapeStore.beta_funnel(self, *, now: int | None = None) -> list[dict[str, object]]` — one dict per invite that has ≥1 signup **or** is still active, ordered by `created_at` desc, keys exactly: `invite_id, code_prefix, note, signups, eligible_7d, activated_7d, eligible_week3, active_week3`.
  - CLI: `python3 scripts/shape_admin.py funnel --db PATH [--output PATH]` → JSON `{"generated_at": "<ISO-8601 UTC>", "invites": [...]}`. Without `--output` prints to stdout; with `--output` writes atomically (temp file in same dir + `os.replace`) with mode `0o644`.

- [ ] **Step 1: Write the failing store tests**

```python
def test_beta_funnel_counts_signups_activation_and_week3(tmp_path):
    # invite A: 3 signups. user1 logs workout on local days 0,2,5 -> activated; also meal on day 15 -> active_week3
    # user2 logs 3 meals on day 1 only -> NOT activated (same date)
    # user3 signed up 2 days before `now` -> not eligible_7d
    # demo user via create_user with logs -> excluded everywhere
    # now = signup + 25 days for user1/user2
    # assert row A == {"signups": 3, "eligible_7d": 2, "activated_7d": 1, "eligible_week3": 2, "active_week3": 1, ...}

def test_beta_funnel_uses_user_local_date(tmp_path):
    # Sao_Paulo user created 23:30 local; logs with workout_date = next local day count as day 1, not day 0 shifted
    # assert activation computed on local dates

def test_beta_funnel_keeps_revoked_invites_and_has_no_personal_fields(tmp_path):
    # revoke invite after 1 signup -> still listed with signups == 1
    # assert set(row.keys()) == {"invite_id","code_prefix","note","signups","eligible_7d","activated_7d","eligible_week3","active_week3"}
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd services/agent && uv run pytest tests/test_level1_beta_signup.py -k beta_funnel -v`
Expected: FAIL (`beta_funnel` not defined).

- [ ] **Step 3: Implement `beta_funnel`**

Read `users (id, created_at, timezone, signup_invite_id)` where `signup_invite_id IS NOT NULL`, and the distinct `(user_id, workout_date)` / `(user_id, meal_date)` sets for those users; compute each user's signup local date with `zoneinfo.ZoneInfo(timezone)`; `workout_date`/`meal_date` are already local `YYYY-MM-DD` strings. Eligibility uses elapsed seconds `now - created_at >= 7*86400` / `21*86400`.

- [ ] **Step 4: Write the failing CLI tests**

```python
def test_cli_funnel_prints_json(...):     # stdout parses; has "generated_at" and "invites" list
def test_cli_funnel_output_file_mode_and_atomic(...):  # file exists, stat mode & 0o777 == 0o644 (skip mode check on Windows)
def test_cli_funnel_missing_output_dir_fails_cleanly(...):  # exit code != 0, JSON error on stderr, no file created
```

- [ ] **Step 5: Implement `cmd_funnel` and register the `funnel` subcommand; run**

Run: `uv run pytest scripts/test_shape_admin_and_import.py -k funnel -v` (from the repo's usual test root) then the full agent suite + ruff + ty.
Expected: all pass.

- [ ] **Step 6: Document + commit**

Add a short "Funil por convite" subsection to `docs/shape-standalone.md` under the beta section (command, fields, definition of activated/week 3).

```bash
git add services/agent/src/agent/storage/sqlite_store.py scripts/shape_admin.py services/agent/tests/ scripts/test_shape_admin_and_import.py docs/shape-standalone.md
git commit -m "feat(shape): per-invite signup funnel (store + shape_admin funnel)"
```

---

### Task 3: Daily funnel export on the VPS (systemd timer)

**Files:**
- Create: `scripts/systemd/shape-funnel-export.service`, `scripts/systemd/shape-funnel-export.timer` (mirror `shape-pilot-backup.*`)
- Modify: `docs/shape-standalone.md` (install steps)

**Interfaces:**
- Consumes: `shape_admin.py funnel --output` (Task 2).
- Produces: `/srv/shape/metrics/funnel.json` (0644, aggregates only), refreshed daily at **23:30 America/Sao_Paulo**, read by the operations agents.

- [ ] **Step 1: Write the units**

Service: `Type=oneshot`, `User=shape`, `Group=shape`, `EnvironmentFile=/etc/shape/pilot.env`, `ExecStart=/srv/shape/app/.venv/bin/python /srv/shape/app/scripts/shape_admin.py funnel --db /var/lib/shape-pilot/shape.sqlite3 --output /srv/shape/metrics/funnel.json`, `UMask=0022`. Timer: `OnCalendar=*-*-* 23:30:00 America/Sao_Paulo`, `Persistent=true`.

- [ ] **Step 2: Verify unit syntax locally**

Run: `systemd-analyze verify scripts/systemd/shape-funnel-export.service scripts/systemd/shape-funnel-export.timer` (on any Linux box/WSL; skip on Windows and note it in the PR).
Expected: no errors.

- [ ] **Step 3: Document install + commit**

Docs: `install -d -o shape -g shape -m 0755 /srv/shape/metrics`, copy units, `systemctl enable --now shape-funnel-export.timer`, check with `systemctl start shape-funnel-export.service && cat /srv/shape/metrics/funnel.json`. **Deploy needs Luan's explicit OK.**

```bash
git add scripts/systemd/shape-funnel-export.* docs/shape-standalone.md
git commit -m "ops(shape): daily per-invite funnel export timer"
```

---

After the three tasks: open the PR from the working branch, request the Codex review, and wait for Luan's OK before merge and before the VPS deploy (migration v6 runs on the production database at service restart; backup timer already exists — take a manual backup first).
