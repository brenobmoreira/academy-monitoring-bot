# agent — Telegram fitness-log agent

Python 3.12 + [Google ADK](https://google.github.io/adk-docs/) + [LiteLLM](https://docs.litellm.ai/).
Receives Telegram messages, understands them with any LLM LiteLLM supports, and writes through
the Apps Script sheet API of the sheet 4.0 product ([`apps/sheet4/src/api.js`](../../apps/sheet4/src/api.js),
spec §12 of `docs/specs/2026-09-29-longitudinal-tracking-product-design.md`). It never touches the
spreadsheet directly.

```
Telegram ─webhook─▶ main.telegram_webhook (Functions Framework)  ┐
                    asgi.app (uvicorn)                            ├─▶ webhook.process ─▶ Handler ─▶ Bot
                                                                  ┘      (secret check)             │
                     ADK LlmAgent ─▶ LiteLlm ─▶ LLM_MODEL (gemini/…, anthropic/…, openai/…, ollama/…)
                        │ get_catalog / save_diary / save_workout / save_food /
                        │ get_exercise_history / get_diary_history / get_phase / get_week
                        └──▶ SheetClient ─POST JSON─▶ Apps Script
```

| Module | Role |
|--------|------|
| `settings.py` | `Settings`: every external value (env, `.env`, `settings.yaml`) |
| `llm.py` | `build_model`: the LiteLLM model from `LLM_MODEL`, `LLM_API_KEY`, `LLM_API_BASE` |
| `sheet_client.py` | Calls the sheet API; network failures become `{ok:false, errors:[{code:"unavailable"}]}` |
| `tools.py` | ADK tools; return the API body as-is so the model fixes rejected payloads; `Journal` of writes and error codes. `save_workout` sends work sets (1–2, each with its own RIR) apart from warm-up and feeder, and `complete` to conclude the session; `save_food` logs catalogue foods, favourites or items without calculation; `save_diary` takes the 4.0 Diário fields and `clear` (explicit erase; an omitted field never changes). Reads: `get_diary_history` (`diary.range`), `get_exercise_history` (work sets only), `get_phase` (`phase.get`: objective, goal and plan in force on a date) and `get_week` (`week.get`) |
| `format.py` | Telegram HTML: `escape`, `bold`, `split` (≤ 4096 chars, cut on line boundaries) |
| `summary.py` | Confirmation text built from what the sheet reports it wrote (HTML; bold date/session and exercise names): work sets with their RIR, warm-up/feeder apart, each exercise compared with its previous session on work sets only; food lines with the computed macros and Cálculo/Fonte when estimated or sem cálculo, then the day totals |
| `bot.py` | Instruction (with the "Contexto recente" rules and the replied-to message), one ADK run per message, `MAX_LLM_CALLS` budget, failure replies; the model's text is escaped. `reply` returns an `Answer`: the HTML text, whether it wrote, and the undo ids of its writes |
| `telegram.py` | `sendMessage` (optional `parse_mode=HTML`, `reply_markup`, reply-to; returns the sent Message), `sendChatAction`, `getUpdates` (messages and button taps), `setMyCommands`, `answerCallbackQuery`, `editMessageReplyMarkup`, `getFile` + file download (errors never carry the token-bearing URL) |
| `commands.py` | `COMMANDS` registry: `/hoje`, `/ficha`, `/exercicios`, `/semana`, `/fase`, `/desfazer`, `/help`, `/start`, answered from the sheet without the model; `uv run agent-commands` publishes the menu |
| `handler.py` | Allowlist, dispatch registered commands, otherwise run the bot (with the text of the bot message being replied to, if any) while showing "typing…" (re-sent every 4 s), reply as HTML in as many messages as needed, with the buttons under a reply that wrote; acts on button taps; downloads voice, audio and photos for the bot (see below); never raises |
| `weekly.py` | `/semana` text: Mon–Sun bounds and the sheet's weekly analysis (`week.get`: situação, recomendação, peso, cintura, alimentação, treinos, recuperação) formatted (pure, no model) |
| `buttons.py` | The inline keyboard under a confirmation and its `callback_data` (`ok`, `undo:<ids>`, `fix`); the ✏️ prompt |
| `undo.py` | `write.undo`: the latest write (`/desfazer`) or a message's writes (↩️ button); reply built from what the sheet undid |
| `webhook.py` | What every HTTP entry does: `X-Telegram-Bot-Api-Secret-Token` check, hand the update over |
| `reminder.py` | `POST /remind` (Cloud Scheduler): `X-Reminder-Token` check, daily "Faltou registrar hoje: …" and the weekly summary to every allowed chat |
| `main.py` (+ root `main.py` shim) | Functions Framework entry — Cloud Run functions; `/remind` goes to `reminder.py`, any other path is the webhook |
| `asgi.py` | ASGI app — uvicorn in any container; `POST /remind`, `GET /healthz` (`make serve`) |
| `poll.py` | Local long polling (`uv run agent-poll`, `make poll`) |
| `transcribe.py` / `budget.py` | Audio-to-text through Gemini (`Transcriber`, `MeteredClient`, `implied_audio_tokens`) and per-principal / per-process daily token budgets (`MemoryBudget`) |
| `auth.py` | Sign-in providers (`LinkCodes`, `TelegramInitData`), opaque subject refs, `TelegramDirectory`, `AllowedChats`, `ConfigRevocations` and `Sessions` |
| `voice_limits.py` | Sliding-window `RateLimiter`, `ExchangeLimiter`, `ConcurrencyGate` and digest-first `IdempotencyCache` |
| `voice_settings.py` | `AuthSettings` mixin and `VoiceSettings` (standalone voice service loader, independent of sheet and bot settings) |
| `voice_api.py` / `voice_asgi.py` | Standalone ASGI voice service (`uvicorn agent.voice_asgi:app`, `build_voice_service`): `POST /v1/auth/sessions`, `POST /v1/voice/transcriptions`, `GET /healthz` |
| `workout_asgi.py` | Standalone single-account Shape workout pilot (`uvicorn agent.workout_asgi:app`): `/api/healthz`, `/api/session`, `/api/catalog`, `/api/workouts`, `/api/workouts/{submission}` |

## Context between messages

Each message is a fresh agent run; nothing is kept in the agent. Two things link a message to
earlier ones, both placed in the instruction's "Contexto recente" rules:

- **The replied-to message.** When the user replies (swipe-reply) to a message the bot sent,
  the handler passes `reply_to_message.text` as `Bot.reply(..., context=...)`; the instruction
  quotes it (capped at 2000 chars) as data. Replies to the user's own messages carry nothing.
- **`catalog.recent`.** The sheet's writes of the last 30 minutes (from the undo log). For a
  continuation ("e mais 3x10 de rosca") or a correction ("na verdade foi 62 no supino") that
  names neither date nor session, the model takes the date and session of the most recent
  matching write; a correction rewrites the same date/session/exercise, which the upsert
  replaces. When that is ambiguous it saves nothing it would have to guess and says so.

## When something fails

The reply always starts with the confirmation of what was written before the failure. Then:

| Cause | Reply |
|-------|-------|
| Model call failed (LiteLLM/provider error, timeout; caught by the agent's `on_model_error_callback`) | "⚠ O modelo não respondeu agora. Nada novo foi gravado além do que aparece acima." — or "… Nada foi gravado." when nothing was |
| A tool response of the run had code `unavailable` or `internal`, and nothing was written | "⚠ A planilha não respondeu. Tente de novo em alguns minutos." (with writes: the confirmation and the model's text) |
| `MAX_LLM_CALLS` reached | the confirmation and "Parei no limite de tentativas; …" |
| Anything else | `handler.FAILURE`: "⚠ Não consegui processar agora. Confira a planilha antes de reenviar." |

Each case is logged, model failures and unexpected errors with the traceback.

## Voice and photo messages

A voice note, an audio file or a photo (caption optional) from an allowed chat is downloaded
(`getFile`, then `https://api.telegram.org/file/bot<token>/<file_path>`) and sent to the model
as inline data next to the caption: voice as `audio/ogg` (Opus), audio with the MIME type
Telegram reports, photos as `image/jpeg`, using the largest size Telegram offers that fits
`MEDIA_MAX_BYTES`. The text part names the attachment (`[Anexo: áudio]`) so a model that never
received it says so instead of answering the caption alone. The instruction asks the model to
transcribe the audio / read the scale or app screen and apply the same rules, and never to
guess an unreadable digit. Documents, stickers and video notes get no reply.

ADK's LiteLLM adapter turns images into `image_url` data URIs and audio into `input_audio`
blocks (`format` from the MIME subtype, so `ogg`). Gemini (`gemini/`, `vertex_ai/`) accepts
both. What other providers do with them, as of LiteLLM 1.102:

| Provider | Photo | Voice (`audio/ogg`) |
|----------|-------|---------------------|
| Gemini, Vertex AI | yes | yes |
| Anthropic | yes | no: LiteLLM drops `input_audio` without an error; the `[Anexo: áudio]` line makes the model answer that it could not read it |
| OpenAI | yes (vision models) | no: the API takes only wav/mp3, on audio models; its 400 is expected to give the "envie em texto" reply (not tried against the live API) |

| Case | Reply |
|------|-------|
| `MEDIA_ENABLED: false` | "Não consegui ler o áudio/foto com o modelo configurado; envie em texto." — nothing is downloaded |
| File over `MEDIA_MAX_BYTES` (announced by Telegram or measured after download) | "O arquivo passa de 5 MB, o máximo que eu leio; envie em texto ou um arquivo menor." — not downloaded when Telegram announced the size |
| Download failed | "⚠ Não consegui baixar o arquivo do Telegram. Tente de novo ou envie em texto." |
| The model call fails with ADK's conversion `ValueError` or a provider 400/422 (LiteLLM `BadRequestError`, `UnprocessableEntityError`) on a message with media | "Não consegui ler o áudio/foto com o modelo configurado; envie em texto." after any confirmation; timeouts and 5xx stay "O modelo não respondeu agora" |

## Commands

Deterministic replies read from the sheet API; they never call the model. The handler
dispatches a message whose first word (without `@botname`) is in `agent.commands.COMMANDS`;
any other text, including an unknown `/word`, goes to the agent.

| Command | Reply |
|---------|-------|
| `/hoje [data]` | what the sheet has for the day (`day.get`: diary fields, meals with totals, sessions with their state), in the confirmation format, plus Estado do dia; `data` is `ontem`, `dd/mm` (the latest such day, so `30/12` in January is last year's) or `yyyy-mm-dd`; "Nada registrado em dd/mm." when empty |
| `/ficha [sessão]` | the rows of a session of the plan in force (`catalog.plan`) with the sheet's prescription text (work sets × reps · RIR · rest, for the training phase Adaptação/Regular); without a name, the next session of the rotation (`catalog.nextSession`, Config `routine.sessionRotation` / `rotationMode`) |
| `/exercicios [grupo]` | exact catalogue names by muscle group; the group matches ignoring case and accents |
| `/semana [n]` | the weekly analysis of the Mon–Sun week containing today, or `n` (0–12) weeks back (`week.get`: the stored `Semanas` row of a closed week, computed for the running one): ids of that week, situação, recomendação with reason and next review, transition, weight (7-day average, change, %/week vs the target range), waist, food (complete days, averages, adherence), sessions vs goal, work volume, progressions, recovery and data sufficiency; a line without data is left out |
| `/fase [data]` | the objective in force (`phase.get`), since when and for how many weeks, its baseline, the goal's targets (kcal, protein range, fat, carbs, fibre, sessions/week), the plan and the last weekly analysis (status, recommendation, next review); with a date, what was in force then |
| `/desfazer` | undoes the latest sheet write not yet undone, from the bot or the sheet menu (`write.undo`); replies with what was undone |
| `/help`, `/start` | examples and the command list (`/start` stays out of the menu) |

A new command is an `@command(name, description)` function in `commands.py` plus the same
entry in `scripts/set-webhook.sh`.

## Buttons under the confirmation

A reply that wrote something carries one row of inline buttons. Nothing is stored between
requests: each button carries what it needs in `callback_data` (≤ 64 bytes).

| Button | `callback_data` | Tap |
|--------|-----------------|-----|
| ✅ Ok | `ok` | removes the buttons |
| ↩️ Desfazer | `undo:<id1>,<id2>,…` (the message's writes) | `write.undo` for each id, newest first; removes the buttons and replies to the confirmation with one line per write ("↩️ Desfeito: …", "Já estava desfeito.", "⚠ Não desfiz: …"). Left out when the sheet sent no write ids or they do not fit 64 bytes. A sheet outage stops the run and keeps the button for another tap |
| ✏️ Corrigir | `fix` | replies with a `force_reply` prompt "✏️ Envie a correção para esta mensagem:" followed by the confirmation text, so the answer reaches the agent with that text as its `reply_to_message` |

Taps go through the same chat allowlist and are always answered (`answerCallbackQuery`), a
failure as the `handler.FAILURE` toast. The webhook and polling both ask Telegram for
`message` and `callback_query` updates: after upgrading, run `scripts/set-webhook.sh set` again.

## Configuration

All settings are fields of `Settings` in `src/agent/settings.py`, named after their environment
variables, as in the other Harbor services. Sources, highest precedence first:
**environment variables → `.env` (working directory) → `settings.yaml` → code defaults.**
Everything is read once when the process starts.

`settings.yaml` (committed) holds what is safe to publish and worth tuning:

| Key | Default | |
|-----|---------|-|
| `LLM_MODEL` | `gemini/gemini-3.8-flash` | LiteLLM `<provider>/<model>`; switching provider is only this plus the key |
| `MAX_LLM_CALLS` | `8` | model calls per message, corrections included |
| `TIMEZONE` | `America/Sao_Paulo` | resolves "hoje" and "ontem", in messages and in `/hoje` |
| `MEDIA_ENABLED` | `true` | voice, audio and photos go to the model; `false` answers them with "envie em texto" without downloading |
| `MEDIA_MAX_BYTES` | `5000000` | largest file downloaded (1 to 20000000, the Bot API's `getFile` limit) |

Environment only (account-specific or secret; a YAML file containing a secret is refused):

| Variable | Required | Notes |
|----------|----------|-------|
| `LLM_API_KEY` | per provider | secret; key of the provider in `LLM_MODEL` (not needed for `vertex_ai/`, `ollama/`) |
| `LLM_API_BASE` | no | LiteLLM proxy or self-hosted endpoint |
| `TELEGRAM_BOT_TOKEN` | yes | secret |
| `ALLOWED_CHAT_IDS` | yes | comma-separated; other chats are ignored |
| `SHEET_API_URL` | yes | Apps Script Web App URL, ends with `/exec` |
| `SHEET_API_KEY` | yes | secret; same value as the Script Property |
| `TELEGRAM_WEBHOOK_SECRET` | webhook only | secret; without it every webhook call gets 403 |
| `REMINDER_TOKEN` | reminders only | secret; the `X-Reminder-Token` of `POST /remind`; unset → `/remind` answers 404 |
| `SETTINGS_FILE` | no | path of the YAML to load; default `settings.yaml` here |

Model examples (`LLM_MODEL` → what else it needs):

| `LLM_MODEL` | Needs |
|-------------|-------|
| `gemini/gemini-3.8-flash` | `LLM_API_KEY` from [AI Studio](https://aistudio.google.com/apikey) |
| `vertex_ai/gemini-3.8-flash` | no key; `VERTEXAI_PROJECT`, `VERTEXAI_LOCATION` in the env and Google credentials (the Cloud Run service account, or `gcloud auth application-default login`) |
| `anthropic/claude-sonnet-5` | `LLM_API_KEY` from Anthropic |
| `openai/gpt-5.6` | `LLM_API_KEY` from OpenAI |
| `ollama/llama3` | `LLM_API_BASE=http://localhost:11434` |

### Changing settings without rebuilding

The image carries a default `settings.yaml`; a restart with a different file or variable is
enough. Two ways on Cloud Run, neither rebuilds the image:

```bash
# quick: one value as an env var (new revision, same image)
gcloud run services update fitness-agent --region $REGION --update-env-vars LLM_MODEL=gemini/gemini-3.1-flash-lite

# whole file: keep settings.yaml in Secret Manager, mounted as a file
gcloud secrets create agent-settings --data-file=settings.yaml          # first time
gcloud secrets add-iam-policy-binding agent-settings --member=serviceAccount:$SA --role=roles/secretmanager.secretAccessor
gcloud run services update fitness-agent --region $REGION \
  --set-secrets /config/settings.yaml=agent-settings:latest --update-env-vars SETTINGS_FILE=/config/settings.yaml
# later changes: new version, then restart
gcloud secrets versions add agent-settings --data-file=settings.yaml
gcloud run services update fitness-agent --region $REGION --update-labels restarted=$(date +%s)
```

Any other container runtime works the same way: mount the file and set `SETTINGS_FILE`.

## Serving the webhook: two entry points, same behaviour

Both go through `webhook.process` (secret check → handler), so the choice is only about where
it runs.

| Mode | Entry | Run locally | Where |
|------|-------|-------------|-------|
| Functions Framework | `agent.main:telegram_webhook` (root `main.py` re-exports it) | `uv run functions-framework --source main.py --target telegram_webhook --port 8080` | Cloud Run **functions** (`gcloud run deploy --function telegram_webhook`) |
| ASGI | `agent.asgi:app` | `uv run uvicorn agent.asgi:app --port 8080` (or `make serve PORT=8080` from the repo root) | any container: Cloud Run **service**, docker compose, a VM |

Local check of either one (a wrong secret must give 403):

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST localhost:8080/ \
  -H 'X-Telegram-Bot-Api-Secret-Token: wrong' -H 'Content-Type: application/json' -d '{}'
```

## Reminders (`POST /remind`)

Two pushes the bot sends without being asked, each triggered by a Cloud Scheduler job calling
the agent's URL at `/remind` (same function or service as the webhook, no extra deploy):

| Body | Sends to every chat in `ALLOWED_CHAT_IDS` |
|------|-------------------------------------------|
| `{"kind":"daily"}` | when today (`TIMEZONE`) lacks weight, sleep or steps in `Diário` (`day.get`): "Faltou registrar hoje: peso, sono." with an example of how to send them, only the missing ones; nothing when all three are there |
| `{"kind":"weekly"}` | the `/semana` analysis of the week containing today (run it on Sunday evening) |

The request must carry `X-Reminder-Token: <REMINDER_TOKEN>`. Answers: 404 when
`REMINDER_TOKEN` is unset (the endpoint is off), 403 for a wrong or missing token, 400 for any
other body, 200 with `sent N`, `sent N of M` (a chat failed; the others still got it) or
`nothing to send`, and 502 `sent 0 of M` when no chat could be reached. If the sheet does not
answer, nothing is sent and the answer is `nothing to send` (logged as a warning): an
unattended job should not message an error every night.

Try it locally with `make serve` (the `.env` needs `REMINDER_TOKEN`) and, in another terminal,
`make remind KIND=daily` (it reads `REMINDER_TOKEN` from the environment or
`services/agent/.env`), or:

```bash
curl -s -X POST localhost:8080/remind -H "X-Reminder-Token: $REMINDER_TOKEN" \
  -H 'Content-Type: application/json' -d '{"kind":"daily"}'
```

## Local development

```bash
cd services/agent
uv sync
cp .env.example .env                    # fill in; .env is gitignored
../../scripts/set-webhook.sh delete     # Telegram refuses polling while a webhook is set
uv run agent-poll
```

From the repo root the same is `make install`, `make webhook-delete`, `make poll`.

Checks (from the repo root: `make lint`, `make test-agent`; `make fmt` applies ruff's fixes):

```bash
uv run ruff check . && uv run ruff format --check .
uv run ty check
uv run pytest            # unit tests, no network: fake sheet API, scripted model
```

End to end without Telegram or Google: [`e2e/`](../../e2e).

## Deploy (Cloud Run functions)

Each client has a dedicated Cloud Run service (`SERVICE=fitness-agent-<client>`, e.g.
`fitness-agent-breno`, `fitness-agent-zoio`) bound to that client's spreadsheet URL, API key,
chat id, and Telegram bot token. When a release updates the Sheet API contract, run
`clasp push` + `clasp deploy -i <deploymentId>` on each client spreadsheet before deploying or
merging the agent changes to `main` (if an older Web App rejects `requestId`, `SheetClient` logs a
warning and retries once without `requestId`).

One-time project setup (plus per-client secrets):

```bash
PROJECT=<project-id>; REGION=us-central1
CLIENT=<client-slug>                      # e.g. breno or zoio (one service per client)
SERVICE=fitness-agent-${CLIENT}
gcloud config set project $PROJECT
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com

# service account the function runs as, allowed to read the secrets
gcloud iam service-accounts create fitness-agent
SA=fitness-agent@$PROJECT.iam.gserviceaccount.com

for s in TELEGRAM_BOT_TOKEN_${CLIENT} TELEGRAM_WEBHOOK_SECRET_${CLIENT} SHEET_API_KEY_${CLIENT} LLM_API_KEY; do
  read -rsp "$s: " v; echo; printf %s "$v" | gcloud secrets create $s --data-file=-
  gcloud secrets add-iam-policy-binding $s --member=serviceAccount:$SA --role=roles/secretmanager.secretAccessor
done
```

With `vertex_ai/...` instead of an API key: enable `aiplatform.googleapis.com`, grant the
service account `roles/aiplatform.user`, skip the `LLM_API_KEY` secret and set
`VERTEXAI_PROJECT=$PROJECT,VERTEXAI_LOCATION=$REGION` in the env vars below.

First deploy from this folder (`openssl rand -hex 24` makes a good webhook secret). Note that
`UpdateDeduplicator` is in-memory per container instance (`--max-instances 1` keeps all webhook
deliveries for a client on the same warm instance; across instances or restarts, `catalog.recent`
and deterministic `requestId`s guard writes in the sheet):

```bash
gcloud run deploy "$SERVICE" --source . --function telegram_webhook \
  --base-image python312 --region $REGION --service-account $SA \
  --allow-unauthenticated --timeout 120 --max-instances 1 \
  --set-env-vars ALLOWED_CHAT_IDS=<your chat id>,SHEET_API_URL=<apps script /exec url> \
  --set-secrets TELEGRAM_BOT_TOKEN=TELEGRAM_BOT_TOKEN_${CLIENT}:latest,TELEGRAM_WEBHOOK_SECRET=TELEGRAM_WEBHOOK_SECRET_${CLIENT}:latest,SHEET_API_KEY=SHEET_API_KEY_${CLIENT}:latest,LLM_API_KEY=LLM_API_KEY:latest
```

`--allow-unauthenticated` is required because Telegram cannot send Google credentials; the
webhook secret header is what authenticates Telegram.

Then register the webhook:

```bash
export TELEGRAM_BOT_TOKEN=... TELEGRAM_WEBHOOK_SECRET=...
export AGENT_URL=$(gcloud run services describe "$SERVICE" --region $REGION --format 'value(status.url)')
../../scripts/set-webhook.sh set          # webhook (messages, button taps), command menu; or, from the repo root: make webhook-set
../../scripts/set-webhook.sh info         #                                                        make webhook-info
```

`set` also sends the command menu (`setMyCommands`). To refresh only the menu, e.g. after a
command is added: `uv run agent-commands` (reads the same settings as the agent). The script
keeps its own copy of the list; `tests/test_commands.py` fails when it drifts from the registry.

### Reminder jobs (optional)

Create the secret, give it to the function, then one Cloud Scheduler job per kind:

```bash
openssl rand -hex 24 | tr -d '\n' | gcloud secrets create REMINDER_TOKEN_${CLIENT} --data-file=-
gcloud secrets add-iam-policy-binding REMINDER_TOKEN_${CLIENT} --member=serviceAccount:$SA --role=roles/secretmanager.secretAccessor
gcloud run services update "$SERVICE" --region $REGION --update-secrets REMINDER_TOKEN=REMINDER_TOKEN_${CLIENT}:latest

gcloud services enable cloudscheduler.googleapis.com
AGENT_URL=$(gcloud run services describe "$SERVICE" --region $REGION --format 'value(status.url)')
TOKEN=$(gcloud secrets versions access latest --secret REMINDER_TOKEN_${CLIENT})

gcloud scheduler jobs create http "${SERVICE}-remind-daily" --location $REGION \
  --schedule "0 21 * * *" --time-zone America/Sao_Paulo \
  --uri "$AGENT_URL/remind" --http-method POST \
  --headers X-Reminder-Token=$TOKEN,Content-Type=application/json \
  --message-body '{"kind":"daily"}'

gcloud scheduler jobs create http "${SERVICE}-remind-weekly" --location $REGION \
  --schedule "0 20 * * 0" --time-zone America/Sao_Paulo \
  --uri "$AGENT_URL/remind" --http-method POST \
  --headers X-Reminder-Token=$TOKEN,Content-Type=application/json \
  --message-body '{"kind":"weekly"}'

gcloud scheduler jobs run "${SERVICE}-remind-daily" --location $REGION   # try it now
```

Daily at 21:00 and Sundays at 20:00, São Paulo time; change `--schedule` to taste. The token
also lives in the jobs' headers, so a new token means `gcloud scheduler jobs update http <job>
--location $REGION --update-headers X-Reminder-Token=<new>` on both jobs. Without the secret the
endpoint answers 404 and the jobs fail harmlessly. Secrets set on the service are kept by the
continuous deployment below, like the others.

### Continuous deployment from GitHub

Cloud Run console → service `fitness-agent-<client>` → **Connect repo** (continuous deployment) →
GitHub → this repository → branch `^main$`, build type **Go, Node.js, Python, Java, .NET Core,
Ruby or PHP via Google Cloud's buildpacks**, build context directory `/services/agent`, entry
point `telegram_webhook`. In the created Cloud Build trigger, set **Included files filter** to
`services/agent/**` so only agent changes deploy. Env vars and secrets set above are kept.

Refresh `requirements.txt` whenever dependencies change (the buildpack installs from it):

```bash
uv export --no-dev --no-emit-project --no-hashes --format requirements-txt -o requirements.txt
```

## Voice service (`agent.voice_asgi:app`)

A standalone ASGI service for Mini App speech-to-text (`docs/specs/2026-11-14-voice-input-design.md`,
§5 and §6), separate from `agent.asgi:app`. It never imports the bot, handler, Telegram client or
Sheet client, and requires no `SHEET_API_*` or `LLM_*` configuration.

Routes:
- `POST /v1/auth/sessions` — exchanges a one-time link code (`tg_link`) or Telegram Mini App
  `initData` (`tg_init_data`, enabled only when `TELEGRAM_BOT_TOKEN` is set) for a bearer session
- `POST /v1/voice/transcriptions` — streams raw audio bytes in, returns `{"v": 1, "id": "...", "text": "..."}`
- `OPTIONS` on both — CORS preflight restricted to `VOICE_ALLOWED_ORIGINS`
- `GET /healthz` — liveness (`200 ok`)

Run locally from `services/agent`:

```bash
export APP_AUTH_SECRET="$(openssl rand -hex 32)"
export TRANSCRIBE_API_KEY="<gemini-api-key>"
export ALLOWED_CHAT_IDS="<comma-separated-chat-ids>"
export VOICE_ALLOWED_ORIGINS="https://example.github.io"
# Optional: enables kind="tg_init_data" on POST /v1/auth/sessions
# export TELEGRAM_BOT_TOKEN="<bot-token>"

uv run uvicorn agent.voice_asgi:app --host 0.0.0.0 --port 8080
```

`VoiceSettings` reads the same sources and precedence as `Settings` (environment → `.env` →
`settings.yaml` → defaults), rejects secrets in YAML, registers all secrets for log masking and
installs `logs.install()`:

| Variable | Default / Required | Notes |
|----------|--------------------|-------|
| `VOICE_API_ENABLED` | `true` | `false` answers `503 disabled` on `/v1/*` without requiring keys or origins |
| `APP_AUTH_SECRET` | required (≥ 32 bytes) | secret; shared with the bot that issues `/app` link codes |
| `TRANSCRIBE_MODEL` | `gemini/gemini-3.8-flash` | `gemini/<model>` or `vertex_ai/<model>` only |
| `TRANSCRIBE_API_KEY` | required for `gemini/*` | secret (unless `GEMINI_API_KEY` / `GOOGLE_API_KEY` is set) |
| `ALLOWED_CHAT_IDS` | required | comma-separated integers checked at exchange and on every request |
| `VOICE_ALLOWED_ORIGINS` | required | comma-separated `https://host[:port]` origins (no path, query or `*`) |
| `TELEGRAM_BOT_TOKEN` | optional | secret; when omitted, `tg_init_data` is disabled and only `tg_link` is registered |
| `APP_SESSION_NOT_BEFORE` | empty | optional `<chat_id>:<unix seconds>,...` per-person revocation |
| `TIMEZONE` | `America/Sao_Paulo` | day boundary for token budgets and `Retry-After` on `budget_exhausted` |
| `VOICE_MAX_BYTES` / `VOICE_MAX_SECONDS` | `1500000` / `90` | request body cap and duration cap (header + post-transcription audio tokens) |
| `VOICE_RATE_PER_MIN` / `VOICE_RATE_PER_DAY` | `6` / `60` | per-principal transcription request sliding windows |
| `VOICE_MAX_CONCURRENT` | `4` | per-process concurrent transcriptions (`429`, `Retry-After: 2` above it) |
| `VOICE_IDEMPOTENCY_TTL_S` | `300` | seconds finished `200` and `no_speech` outcomes stay in `IdempotencyCache` |
| `EXCHANGE_RATE_PER_MIN` / `EXCHANGE_RATE_PER_DAY` | `30` / `20` | exchange limit per process per minute and per principal per day |
| `VOICE_DAILY_TOKENS` / `VOICE_GLOBAL_DAILY_TOKENS` | `120000` / `500000` | approximate in-memory token budgets per day in `TIMEZONE` |

### Owner deploy checklist (Cloud Run service, spec §5.1)

Deploying the voice service is the owner's action; none of the items below is a hard single-instance
or zero-overshoot guarantee:

1. **`max-instances=1`.** Rate limits, token budgets, single-use credential sets (`UsedSet`) and the
   idempotency cache live in process memory. Cloud Run treats `max-instances=1` as a target and
   **can briefly run more instances during traffic spikes**; each extra instance starts with empty
   counters and sets.
2. **Project spend cap** on the transcription key's Gemini project (AI Studio billing). It takes
   **about 10 minutes** to take effect after it is reached, so spending continues during that
   window.
3. **Billing budget with an e-mail alert** on the same project, set below the spend cap, for early
   warning.
4. **Secrets from Secret Manager:** `APP_AUTH_SECRET`, `TRANSCRIBE_API_KEY` and (when `tg_init_data`
   is used) `TELEGRAM_BOT_TOKEN`.
5. **Scale to zero is allowed.** Each cold start and each midnight in `TIMEZONE` resets in-memory
   rate windows, daily token counters, single-use sets (within their 15 min / 300 s expiry windows)
   and the 5-minute idempotency cache.

### What actually limits spending (overshoot windows, spec §5.1)

| Layer | Acts | Overshoot |
| --- | --- | --- |
| Per-principal rate limits and concurrency gate (§5.6) | per request, per instance | none within one warm instance; multiplied by the number of instances actually running |
| In-process token budgets (§5.6) | per attempt, per instance, per day | none above the budget within one counter life, since each attempt reserves the most it can cost (`E`); renewed at every midnight and every cold start; multiplied by the instances running |
| Project spend cap | at the provider | whatever is spent in the ~10 minutes after the cap is reached |

Budgets hold per day (in `TIMEZONE`), per instance and per counter life (cold start or midnight to
the next of either): `≤ 120 k` counted tokens per principal and `≤ 500 k` across all principals per
counter life (`exposure(day) ≤ 500 k × Σ over instances (1 + cold starts that day)`). A ~10-minute
spend-cap window that crosses midnight covers two days and can spend up to `2 × 500 k` per warm
instance (`2 × 120 k` per principal), plus `500 k` for any cold start or extra instance inside that
window.

## Shape workout pilot (`agent.workout_asgi:app`)

A standalone single-account ASGI service for the Shape workout pilot, separate from `agent.asgi:app`
and `agent.voice_asgi:app`. It persists sessions, login rate limits and idempotent workout receipts
in a local SQLite WAL journal bound to `SHEET_API_URL`.

Routes:
- `GET /api/healthz` — liveness (`{"ok": true}`)
- `POST /api/session` / `DELETE /api/session` — sign in with `SHAPE_PILOT_ACCESS_CODE` (sets `__Secure-shape_pilot_session`) and sign out
- `GET /api/catalog` — workout-only catalog fields (`v`, `today`, `tz`, `next`, `sessions`, `plan`, `ex`, `wk`, `ws`) and account id
- `POST /api/workouts` / `GET /api/workouts/{submission}` — submit a workout with durable idempotency and query its receipt status

| Variable | Required | Notes |
|----------|----------|-------|
| `SHAPE_PILOT_ORIGIN` | yes | Exact `https://host[:port]` origin allowed for mutating requests (no path, no `:443`) |
| `SHAPE_PILOT_ACCESS_CODE` | yes | Secret (32–256 bytes, no leading/trailing whitespace); registered for log masking |
| `SHAPE_PILOT_DB` | yes | Path to the SQLite WAL journal file (`0600` when supported by the OS) |
| `SHAPE_PILOT_TIMEZONE` | no | IANA timezone for date validation; default `America/Sao_Paulo` |
| `SHEET_API_URL` | yes | HTTPS Apps Script Web App URL (`/exec`); bound to the journal's account row |
| `SHEET_API_KEY` | yes | Secret; registered for log masking |

## Smoke test

Send `peso 82,4 dormi 7h30` to the bot → `21/09 · Peso kg 82,4 · Sono h 7,5` (date in bold) and today's row in
`Diário`. Send `upper: supino inclinado 60x8 rir 2, 62x8 rir 1` → a row in `Registro de treino`
(Work 1/Work 2 with their RIR, Estado sessão Parcial). Send `almoço: arroz 150 g` → a row in
`Alimentação` and the day's kcal in `Diário`. `/fase` shows the objective in force.
Send `/desfazer` → `↩️ Desfeito: 21/09 · Upper (Supino inclinado)` and the row is empty again.
Under a confirmation, ↩️ Desfazer does the same for that message's writes, ✅ Ok hides the buttons
and ✏️ Corrigir asks for the correction as a reply.
`/hoje` then shows both, and typing `/` lists the commands.
Nothing back? Cloud Run → Logs for the function, and Apps Script → Executions for `doPost`.
With the reminder jobs: `gcloud scheduler jobs run "${SERVICE}-remind-daily" --location $REGION` on a
day without steps → "Faltou registrar hoje: passos." in the chat.
