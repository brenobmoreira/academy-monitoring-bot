# Instalação do Shape individual

Prepare o pacote com Node 22 a partir da raiz do repositório:

```sh
node scripts/stage-shape.mjs /srv/shape/releases/piloto-01
```

O diretório pai precisa existir. O comando exige um diretório de destino novo e monta o HTML, os scripts públicos, o CSS, os ícones, o manifest e o service worker. Publique o diretório preparado como uma unidade e aponte `/srv/shape/current` para ele. A cada atualização, prepare outro diretório e troque o apontador atomicamente.

No bloco HTTPS do **mesmo hostname da API**, adicione os handlers a seguir antes do handler genérico:

```caddyfile
redir /shape /shape/ 308

handle /api/* {
    header {
        X-Content-Type-Options "nosniff"
        X-Frame-Options "DENY"
        Content-Security-Policy "frame-ancestors 'none'"
    }
    reverse_proxy 127.0.0.1:8080
}

handle_path /shape/* {
    root * /srv/shape/current
    header {
        Cache-Control "no-cache"
        X-Content-Type-Options "nosniff"
        X-Frame-Options "DENY"
        Content-Security-Policy "frame-ancestors 'none'"
    }
    header /manifest.webmanifest Content-Type "application/manifest+json"
    file_server
}
```

Abra `https://<hostname-da-api>/shape/` (ou `/shape/?mode=standalone`) para instalar pelo menu do navegador. No iPhone, abra no Safari e use **Compartilhar → Adicionar à Tela de Início**. O primeiro carregamento e o acesso à API exigem conexão. Depois da instalação do service worker, o navegador guarda os arquivos públicos da interface. Abra o app de novo após o primeiro carregamento para conferir o shell offline. O cache do service worker contém somente arquivos públicos verificados do mesmo pacote. Requisições da API e dados da sessão seguem o fluxo normal da aplicação.

Uma atualização aguarda o fechamento de todas as abas e janelas controladas pelo service worker anterior para ativar. Feche essas janelas do Shape e abra o app novamente para usar a nova versão.

## Operação do serviço piloto

### Serviço `systemd` (`agent.workout_asgi:app`)

```ini
[Unit]
Description=Shape Standalone Pilot API
After=network.target

[Service]
Type=simple
User=shape
Group=shape
WorkingDirectory=/srv/shape/app/services/agent
EnvironmentFile=/etc/shape/pilot.env
ExecStart=/srv/shape/app/.venv/bin/uvicorn agent.workout_asgi:app --host 127.0.0.1 --port 8080 --no-proxy-headers
Restart=on-failure
RestartSec=3
UMask=0077

[Install]
WantedBy=multi-user.target
```

### Código de acesso (`SHAPE_PILOT_ACCESS_CODE`)

Gere um segredo com 32 a 256 caracteres (por exemplo, 48 caracteres URL-safe) e salve em `/etc/shape/pilot.env` com permissão `0600`:

```sh
python3 -c "import secrets; print(secrets.token_urlsafe(36))"
```

Para rotacionar: atualize `SHAPE_PILOT_ACCESS_CODE` em `/etc/shape/pilot.env`, execute `systemctl reload-or-restart shape-pilot.service` e distribua o novo código aos participantes.

### Backup diário do piloto

O script `scripts/backup-shape-pilot.py` usa a API de backup online do SQLite e verifica a integridade da cópia antes de publicar o arquivo. Ele conserva os sete snapshots mais recentes no mesmo servidor. Para recuperação após perda do servidor, é necessária uma cópia externa.

Antes de instalar, confira o usuário de `shape-pilot.service` e o caminho de `SHAPE_PILOT_DB`. Ajuste `User=`, o caminho da origem em `ExecStart=` e o diretório correspondente em `ReadWritePaths=`. A conexão de backup abre o banco para leitura. O SQLite precisa conseguir recriar os arquivos auxiliares WAL e SHM no diretório de origem após o fechamento da última conexão. O systemd cria o diretório privado de destino.

Após aprovação da instalação, a partir da raiz da versão revisada:

```sh
sudo install -D -m 0644 scripts/backup-shape-pilot.py /usr/local/lib/shape/backup-shape-pilot.py
sudo install -m 0644 scripts/systemd/shape-pilot-backup.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start shape-pilot-backup.service
sudo journalctl -u shape-pilot-backup.service -n 10
sudo systemctl enable --now shape-pilot-backup.timer
sudo systemctl list-timers shape-pilot-backup.timer
```

### Banco SQLite (`SHAPE_PILOT_DB`): permissões e backup

Mantenha o diretório do banco acessível apenas ao usuário do serviço (diretório `0700`, banco `0600`). Para copiar manualmente o journal do piloto, confira a origem em `SHAPE_PILOT_DB` e use um destino privado:

```sh
sqlite3 /var/lib/shape-pilot/journal.sqlite3 ".backup '/var/backups/shape/pilot-$(date +%F-%H%M).db'"
```

### Rollback atômico de `/srv/shape/current`

Para ativar uma release nova ou voltar para a anterior sem janela sem arquivos, troque o symlink via `ln -sfn` + `mv -Tf`:

```sh
ln -sfn /srv/shape/releases/piloto-01 /srv/shape/.current.next
mv -Tf /srv/shape/.current.next /srv/shape/current
```

## Virada segura para o modo multi-usuário SQLite (OVH)

O modo `SHAPE_BACKEND=sqlite` elimina a dependência operacional da planilha Google Sheets, isola os dados por conta (`user_id`) em SQLite WAL e habilita login multi-usuário (`Usuário` + `Código`) e as APIs de produto (`/api/capabilities`, `/api/plan`, `/api/exercises`, `/api/progress`, `/api/checkins`, `/api/foods/custom`, `/api/foods/favorites`).

### 1. Preparar banco e criar usuários

Use um caminho dedicado para `SHAPE_SQLITE_DB` (nunca reutilize o arquivo `journal.sqlite3` do modo legado `sheet`):

```sh
sudo install -d -o shape -g shape -m 0700 /var/lib/shape-pilot
sudo -u shape /srv/shape/app/.venv/bin/python /srv/shape/app/scripts/shape_admin.py \
  --db /var/lib/shape-pilot/shape.sqlite3 \
  create-user --slug luan --name "Luan" --timezone America/Sao_Paulo \
  --code-file /var/lib/shape-pilot/luan.code
```

Repita `create-user` para cada conta adicional (ex.: `breno`). Entregue o código gerado por canal seguro e remova o arquivo `.code` temporário após a entrega.

### 2. Janela sem gravações, validação e importação final da planilha (opcional e idempotente)

Sempre valide primeiro com `--dry-run` antes de gravar no banco. Para garantir que nenhum registro seja gravado na planilha entre a leitura do `import_from_sheet.py` e a ativação do modo SQLite, abra uma **janela sem gravações** antes da importação final:

1. Pare o serviço legado (`shape-pilot.service`) e pause quaisquer escritas manuais ou do bot na planilha Google Sheets durante a janela.
2. Execute a validação `--dry-run` e, em seguida, a importação real (idempotente):

```sh
# 0) Abrir janela sem gravações (parar serviço legado e pausar escritas na planilha)
sudo systemctl stop shape-pilot.service

# 1) Validação somente leitura (não altera o banco)
sudo -u shape SHEET_API_KEY="$SHEET_API_KEY" \
  /srv/shape/app/.venv/bin/python /srv/shape/app/scripts/import_from_sheet.py \
  --db /var/lib/shape-pilot/shape.sqlite3 \
  --slug luan \
  --sheet-url "$SHEET_API_URL" \
  --days 365 \
  --dry-run

# 2) Importação real (idempotente; retorna exit 1 se houver conflito)
sudo -u shape SHEET_API_KEY="$SHEET_API_KEY" \
  /srv/shape/app/.venv/bin/python /srv/shape/app/scripts/import_from_sheet.py \
  --db /var/lib/shape-pilot/shape.sqlite3 \
  --slug luan \
  --sheet-url "$SHEET_API_URL" \
  --days 365
```

3. Antes de religar o serviço em `SHAPE_BACKEND=sqlite`, confira no banco os últimos registros importados (data e total de treinos, refeições/diário e água) contra a planilha:

```sh
sudo -u shape sqlite3 /var/lib/shape-pilot/shape.sqlite3 "
  SELECT 'workouts', COUNT(*), MAX(workout_date) FROM workout_logs WHERE undone_at IS NULL
  UNION ALL
  SELECT 'meals',    COUNT(*), MAX(meal_date)    FROM meal_logs
  UNION ALL
  SELECT 'water',    COUNT(*), MAX(log_date)     FROM water_logs
  UNION ALL
  SELECT 'checkins', COUNT(*), MAX(checkin_date) FROM body_checkins;
"
```

Só prossiga para o passo 3 após confirmar que as contagens e datas mais recentes batem com a planilha.

### 3. Configurar `/etc/shape/pilot.env` e reiniciar o serviço

Gere um `SHAPE_SESSION_PEPPER` forte (`>= 16` caracteres, recomendado 48+) e mantenha `/etc/shape/pilot.env` com permissão `0600`:

```sh
python3 -c "import secrets; print(secrets.token_urlsafe(36))"
```

Variáveis em `/etc/shape/pilot.env`:

```dotenv
SHAPE_BACKEND=sqlite
SHAPE_PILOT_ORIGIN=https://<hostname-da-api>
SHAPE_PILOT_TIMEZONE=America/Sao_Paulo
SHAPE_SQLITE_DB=/var/lib/shape-pilot/shape.sqlite3
SHAPE_SESSION_PEPPER=<segredo-gerado>
SHAPE_TRUST_PROXY_HEADERS=1
```

Mantenha `--no-proxy-headers` no `ExecStart` do `uvicorn` (o app só confia em `X-Forwarded-For` / `X-Real-IP` vindos de `127.0.0.1` / `::1` quando `SHAPE_TRUST_PROXY_HEADERS=1`). Religue o serviço e verifique a saúde e as capabilities:

```sh
sudo systemctl start shape-pilot.service
curl -sf https://<hostname-da-api>/api/healthz
curl -sf https://<hostname-da-api>/api/capabilities
```

O endpoint `/api/capabilities` deve responder `{"authMode":"multi","features":{"plan":true,"progress":true,"checkins":true,"customFoods":true,"planTemplates":true,"leagues":true,"aiConnect":true}}`.

### 4. Validar backup WAL do novo banco (em diretório separado)

Use um diretório de destino **separado** do backup do journal legado (por exemplo, `/var/lib/shape-sqlite-backup` em vez de reutilizar `/var/lib/shape-pilot-backup`), preservando intactas as 7 gerações do `journal.sqlite3` legado:

```sh
sudo install -d -o shape -g shape -m 0700 /var/lib/shape-sqlite-backup
```

Atualize no `shape-pilot-backup.service` (ou em uma unidade dedicada) o `StateDirectory=shape-sqlite-backup` e os argumentos posicionais de origem e destino do `ExecStart=` (`/usr/bin/python3 /usr/local/lib/shape/backup-shape-pilot.py /var/lib/shape-pilot/shape.sqlite3 /var/lib/shape-sqlite-backup`), execute uma rodada manual e valide integridade + schema esperado no snapshot gerado:

```sh
sudo systemctl daemon-reload
sudo systemctl start shape-pilot-backup.service
sudo journalctl -u shape-pilot-backup.service -n 20

# Conferir integridade e schema esperado (user_version e tabelas principais) no snapshot mais recente
sudo -u shape sh -eu -c '
  LATEST_SNAP=$(find /var/lib/shape-sqlite-backup -maxdepth 1 -type f -name "*.sqlite3" -printf "%T@ %p\n" | sort -nr | head -n 1 | cut -d" " -f2-)
  test -f "$LATEST_SNAP" || exit 1
  sqlite3 "$LATEST_SNAP" "
    PRAGMA integrity_check;
    PRAGMA user_version;
    SELECT name FROM sqlite_master WHERE type='\''table'\'' AND name IN ('\''users'\'','\''training_plans'\'','\''workout_logs'\'','\''meal_logs'\'','\''water_logs'\'','\''body_checkins'\'') ORDER BY name;
  "
'
```

### 5. Rollback seguro para `SHAPE_BACKEND=sheet` (com preservação e reconciliação)

Como o banco `shape.sqlite3` é separado do `journal.sqlite3` legado e a planilha não é modificada pela importação, o retorno ao backend legado é direto — mas **qualquer gravação feita no SQLite após a virada** precisa ser preservada, reconciliada e conferida na planilha **antes** de religar o serviço ou liberar outros escritores:

1. Pare o serviço para encerrar novas gravações no SQLite e mantenha pausados os demais escritores da planilha (bot do Telegram e edições manuais) até concluir a reconciliação:
   ```sh
   sudo systemctl stop shape-pilot.service
   ```
2. Gere um snapshot final do banco e exporte os dados de cada usuário com `shape_admin.py export-user` para preservar quaisquer treinos, refeições, água ou check-ins registrados após a virada:
   ```sh
   sudo systemctl start shape-pilot-backup.service
   sudo -u shape /srv/shape/app/.venv/bin/python /srv/shape/app/scripts/shape_admin.py \
     --db /var/lib/shape-pilot/shape.sqlite3 \
     export-user --slug luan \
     --output /var/lib/shape-sqlite-backup/export-luan-rollback.json
   ```
   (Repita `export-user` para cada conta ativa que tenha gravado dados após a virada.)
3. **Ainda com o serviço parado e demais escritores pausados**, reconcilie na planilha Google Sheets os registros posteriores à virada salvos em `export-<slug>-rollback.json` e **confira** que os últimos registros (datas/totais de treinos, refeições, água e peso/medidas) estão presentes na planilha antes de reabrir escritas.
4. Em `/etc/shape/pilot.env`, troque `SHAPE_BACKEND=sheet` (mantendo `SHAPE_PILOT_ACCESS_CODE`, `SHAPE_PILOT_DB`, `SHEET_API_URL` e `SHEET_API_KEY`).
5. Restaure **tanto a origem quanto o destino** no `shape-pilot-backup.service` de volta para o journal legado (`StateDirectory=shape-pilot-backup` e `ExecStart=/usr/bin/python3 /usr/local/lib/shape/backup-shape-pilot.py /var/lib/shape-pilot/journal.sqlite3 /var/lib/shape-pilot-backup`) e recarregue o systemd (`sudo systemctl daemon-reload`).
6. Somente após concluir e conferir a reconciliação do passo 3, execute `sudo systemctl start shape-pilot.service` e libere os demais escritores da planilha.
7. Confirme `GET /api/capabilities` retornando `{"authMode":"single",...}` — o PWA `/shape/` revalida `/api/capabilities` ao abrir o login e volta automaticamente ao fluxo legado de código único. Guarde os arquivos `export-<slug>-rollback.json` até confirmar a operação normal.

---

## Conectar minha IA — MCP Streamable HTTP (`/mcp`) e PATs (Fase 6 · PR 4)

No backend `SHAPE_BACKEND=sqlite`, cada usuário autenticado pode conectar sua própria IA (Claude, ChatGPT ou outro cliente compatível com **MCP Streamable HTTP**, protocolo `2025-03-26`) em **Meu perfil → Conectar minha IA (MCP)**. No backend legado `sheet`, as rotas `/api/tokens` e `/mcp` respondem `501` e a seção permanece oculta na UI.

### Personal Access Tokens (PATs)

- **Gerenciamento exclusivo via sessão web:** `GET /api/tokens`, `POST /api/tokens` e `DELETE /api/tokens/{token_id}` exigem cookie de sessão web válido e `Origin` confiável; um PAT (`shp_pat_...`) **nunca** pode gerenciar tokens (`401`/`403`).
- **Armazenamento seguro:** o segredo `shp_pat_<token>` é exibido **uma única vez** na criação e nunca é armazenado em texto puro nem gravado em logs — o SQLite persiste apenas `HMAC-SHA256(SHAPE_SESSION_PEPPER, raw_token)` e o prefixo visual (`shp_pat_xxxxxxxx`).
- **Escopos:**
  - `read` (padrão, recomendado): expõe apenas as 5 tools de leitura (`get_profile_and_goals`, `get_training_plan`, `get_progress_summary`, `get_day_summary`, `list_leagues`).
  - `read_write`: expõe todas as 7 tools, adicionando `log_water` (delta 50–5000 mL) e `log_checkin` (`weight_kg` e/ou `waist_cm`).
- **Limites e segurança:**
  - Máximo de **10 tokens ativos** por conta (`409 limit_reached` ao exceder).
  - Rate limiting por conta nas rotas de criação/revogação (`429` com `Retry-After`).
  - Todas as respostas de `/api/tokens` e `/mcp` incluem `Cache-Control: no-store`.
  - No endpoint `POST /mcp`: exige `Authorization: Bearer shp_pat_...`, `Content-Type: application/json` (`415`), payload máximo de **64 KiB** (`413`), e `GET /mcp` responde `405 Method Not Allowed` com `Allow: POST` (Streamable HTTP stateless). Todas as datas padrão respeitam a timezone civil da conta.

### Diretiva Caddy na VPS OVH

Para expor `/mcp` no mesmo domínio HTTPS do `shape-pilot` (além de `/api/*`), adicione o bloco `handle /mcp` no `Caddyfile` encaminhando ao serviço local `shape-pilot` (ex.: `127.0.0.1:8010`):

```caddyfile
handle /mcp {
    reverse_proxy 127.0.0.1:8010
}
```

Após recarregar o Caddy (`sudo systemctl reload caddy`), valide que `GET https://<hostname-da-api>/mcp` responde `405` (com `Allow: POST`) e `POST` sem `Authorization` responde `401`.

---

## Beta Fechado: Convites de Auto-cadastro e Troca de Senha (Nível 1)

No backend `SHAPE_BACKEND=sqlite`, o Shape suporta auto-cadastro controlado por convite (`features.signup: true`) e troca de senha autenticada em **Meu perfil → Segurança** (`features.changePassword: true`). No backend legado `sheet`, ambas as flags ficam `false` e os endpoints respondem `501`.

### 1. Gerenciar convites via CLI (`scripts/shape_admin.py`)

Execute sempre com a mesma `SHAPE_SESSION_PEPPER` configurada no serviço `shape-pilot`, pois os códigos de convite são armazenados apenas como `HMAC-SHA256(SHAPE_SESSION_PEPPER, normalized_code)` (nunca em texto puro):

```bash
# Criar convite (imprime o código e o link /shape/#invite=<CODE> uma única vez)
python3 scripts/shape_admin.py create-invite --db /var/lib/shape/shape.sqlite3 \
  --max-uses 20 --days 30 --note "Turma Academia"

# Código customizado (opcional): 10 a 32 caracteres [A-Z0-9_-]
python3 scripts/shape_admin.py create-invite --db /var/lib/shape/shape.sqlite3 --code TURMA-ACADEMIA-2027

# Listar convites ativos (ou --all para incluir revogados/expirados/esgotados)
python3 scripts/shape_admin.py list-invites --db /var/lib/shape/shape.sqlite3

# Revogar um convite específico
python3 scripts/shape_admin.py revoke-invite --db /var/lib/shape/shape.sqlite3 --id <INVITE_UUID>
```

- O link usa **fragmento** (`/shape/#invite=<CODE>`): fragmentos não são enviados ao servidor, então o código não aparece em logs HTTP de proxy/Caddy.
- O banco guarda só um prefixo visual curto para identificar o convite em `list-invites`: códigos gerados guardam no máximo 8 caracteres (`SHAPE-AB`, só 2 aleatórios); códigos customizados guardam só os 3 primeiros.

#### Funil por convite

```bash
# Imprime o JSON; com --output grava o arquivo de forma atômica (0644). A pasta precisa existir.
python3 scripts/shape_admin.py funnel --db /var/lib/shape/shape.sqlite3 [--output funnel.json]
```

A saída é `{"generated_at": "<ISO-8601 UTC>", "invites": [...]}` e traz **apenas agregados** (nenhum dado pessoal). Aparecem os convites com pelo menos um cadastro, mesmo revogados ou expirados, e os convites ainda ativos sem cadastro.

| Campo | Significado |
| --- | --- |
| `invite_id`, `code_prefix` | Identificação do convite (a mesma de `list-invites`). O `note` **não** é exportado, porque é texto livre e pode conter dado pessoal; quem precisa saber o canal de cada convite guarda essa relação fora do repositório |
| `signups` | Contas criadas com o convite, inclusive as desativadas depois |
| `eligible_7d` | Cadastros com 7 dias completos (7 × 24 h) |
| `activated_7d` | Dos elegíveis, quem registrou treino ou refeição em **3 datas locais distintas** entre o dia do cadastro e o 6º dia seguinte |
| `eligible_week3` | Cadastros com 21 dias completos |
| `active_week3` | Dos elegíveis, quem registrou ao menos um treino ou refeição entre o 14º e o 20º dia após o cadastro |

Datas são as do fuso do usuário. Treinos desfeitos não contam, nem contas criadas sem convite (`create-user`, demonstração).

O comando só lê: se o banco não existir ou não estiver no schema atual, ele sai com erro (código 1) e não cria nem migra nada.

#### Exportação diária na VPS (timer `systemd`)

O `shape-funnel-export.timer` atualiza `/srv/shape/metrics/funnel.json` (0644, somente agregados) todos os dias às **23:30 America/Sao_Paulo**, para leitura pelos agentes de operação.

> **A instalação na VPS exige o OK explícito do Luan.** Faça um backup manual do banco antes de reiniciar o app nesta versão: a migração para o schema v6 roda no primeiro start.

> **Voltar para a versão anterior (v5):** o app antigo continua funcionando com o banco v6, mas não registra o convite de quem se cadastrar. Antes do rollback, revogue os convites em uso (`shape_admin.py list-invites` e `revoke-invite`) para que nenhum link já divulgado aceite cadastro enquanto o v5 estiver no ar; ao voltar para o v6, crie convites novos para os canais. Os cadastros feitos durante o rollback ficam fora do funil.

O `ExecStart=` lê o caminho do banco de `SHAPE_SQLITE_DB` em `/etc/shape/pilot.env`. O serviço só pode escrever em `/var/lib/shape-pilot` (arquivos `-wal`/`-shm` do SQLite) e `/srv/shape/metrics`; se o banco estiver em outra pasta, acrescente essa pasta com `sudo systemctl edit shape-funnel-export.service` (`[Service]` + `ReadWritePaths=<pasta do banco>`). Confira que `/srv/shape/app` já está nesta versão e que o app já reiniciou (banco no v6). Depois:

```sh
sudo install -d -o shape -g shape -m 0755 /srv/shape/metrics
sudo install -m 0644 scripts/systemd/shape-funnel-export.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start shape-funnel-export.service && cat /srv/shape/metrics/funnel.json
sudo systemctl enable --now shape-funnel-export.timer
sudo systemctl list-timers shape-funnel-export.timer
```

### 2. Fluxo de Auto-cadastro (`/shape/#invite=<CODE>` e `POST /api/signup`)

- Ao abrir `/shape/#invite=<CODE>` (ou o formato antigo `/shape/?invite=<CODE>`, aceito por compatibilidade), o app entra direto no modo **Criar conta**, pré-preenche o código e remove `invite=...` da URL (fragmento e query) via `history.replaceState`, preservando o path, para não expor o código no histórico do navegador.
- A senha precisa ter 8 a 128 caracteres e **não pode começar nem terminar com espaços** (`422 password_whitespace`). No login, espaços nas pontas continuam sendo ignorados para códigos colados.
- `POST /api/signup` exige `Origin` válido, `Content-Type: application/json`, payload máximo de **4 KiB** e rate limit dedicado por IP (10 tentativas / 15 min → `429` com `Retry-After`).
- O resgate ocorre em transação atômica (`BEGIN IMMEDIATE`): valida o convite **antes** de verificar disponibilidade do `slug` (impedindo enumeração de usuários sem convite válido). Convite inválido, revogado, expirado ou esgotado retorna `403 invalid_invite` de forma uniforme; `slug` já existente retorna `409 slug_taken`.
- Em caso de sucesso (`201`, `Cache-Control: no-store`), emite cookie de sessão web (`HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api`) e entra diretamente no Onboarding guiado. Usuário, uso do convite e sessão são gravados na **mesma** transação (tudo ou nada).
- Se a conta foi criada mas a ficha não carregou em seguida (ex.: rede caiu), a UI não diz que o cadastro falhou: volta para **Entrar** com o usuário preenchido e a mensagem "Conta criada! Entre com seu usuário e senha."

### 3. Troca de Senha em Meu Perfil (`POST /api/account/password`)

- Disponível em **Meu perfil → Segurança → Alterar senha** apenas via sessão web autenticada (`PAT shp_pat_...` é explicitamente rejeitado com `403 pat_forbidden`).
- Exige `Origin` válido, rate limit por conta (8 tentativas / 15 min → `429`), validação da senha atual via `scrypt` (`401 invalid_credentials` sem derrubar a sessão atual) e nova senha de 8 a 128 caracteres não-espaços (`422 invalid_password`), sem espaços no início ou no fim (`422 password_whitespace`).
- A sessão que autorizou a troca é revalidada dentro da transação: se um "Sair" concorrente a revogou durante o `scrypt`, nada é alterado e a resposta é `401 session_revoked`. Na UI, "Sair" fica bloqueado e o reload automático do service worker é adiado enquanto a troca está em andamento.
- Em caso de sucesso (`200`, `Cache-Control: no-store`), atualiza o hash da senha, revoga todas as sessões antigas do usuário e emite um novo cookie de sessão rotacionado para o dispositivo atual.

## Voz na PWA — backend (`/api/voice/transcribe` e `/api/voice/parse`)

Só no modo `SHAPE_BACKEND=sqlite`. A voz é **opcional**: sem chave configurada ela fica desligada
(`features.voice: false` em `GET /api/capabilities`) e o restante do app funciona normalmente. No
modo `sheet` as duas rotas respondem `501 not_supported`.

### Variáveis em `/etc/shape/pilot.env` (todas opcionais)

```dotenv
# Liga a voz. Sem esta chave, só herda LLM_API_KEY se LLM_MODEL for do mesmo provedor;
# sem chave compatível, a voz fica desligada.
TRANSCRIBE_API_KEY=<chave-gemini>
# Desliga explicitamente mesmo com chave ("false" ou "0").
VOICE_API_ENABLED=true
TRANSCRIBE_MODEL=gemini/gemini-3.7-flash        # só gemini/ ou vertex_ai/ (modelos que aceitam áudio)
TRANSCRIBE_FALLBACK_MODEL=
TRANSCRIBE_FALLBACK_API_KEY=                    # obrigatório se fallback for de outro provedor
TRANSCRIBE_TIMEOUT_S=25
# Texto -> rascunho estruturado. Padrão: LLM_MODEL, senão TRANSCRIBE_MODEL.
VOICE_PARSE_MODEL=
VOICE_PARSE_FALLBACK_MODEL=                     # padrão: LLM_FALLBACK_MODEL (descartado se outro provedor sem chave)
VOICE_PARSE_API_KEY=                            # só herda LLM_API_KEY ou TRANSCRIBE_API_KEY do mesmo provedor
VOICE_PARSE_FALLBACK_API_KEY=                   # padrão: LLM_FALLBACK_API_KEY (mesmo provedor)
VOICE_PARSE_TIMEOUT_S=20
VOICE_MAX_BYTES=1500000                         # 1,5 MiB por áudio
VOICE_MAX_SECONDS=90
VOICE_DAILY_TOKEN_BUDGET=500000                 # orçamento diário do processo (em memória, aproximado)
VOICE_USER_DAILY_TOKENS=120000                  # orçamento diário por conta
```

Valores numéricos inválidos impedem o serviço de subir (erro de configuração explícito). Configuração
de transcrição inconsistente (ex.: modelo que não é `gemini/`/`vertex_ai/`) só desliga a voz, com um
aviso no log sem valores.

### Regras comuns às duas rotas

- Exigem **sessão web** (cookie `__Secure-shape_pilot_session`) e `Origin` igual a `SHAPE_PILOT_ORIGIN`;
  PATs `shp_pat_...` são recusados com `403 pat_forbidden` (nunca via `/mcp` ou token de IA).
- Ordem de checagem: backend (`501`) → voz ligada (`503 disabled`) → PAT (`403`) → `Origin` (`403
  origin_forbidden`) → sessão (`401 unauthenticated`).
- Toda resposta leva `Cache-Control: no-store`. Erros têm o formato
  `{"status": "rejected", "code": "...", "error": {"code", "message", "retryable"}}` (lido por
  `ShapeCore.voiceError`), com `Retry-After` quando houver espera.
- Nada de áudio, transcrição, texto digitado, prompt, resposta do modelo ou chave vai para log, disco
  ou SQLite: o log registra só rota, status, código fechado e latência.

### `POST /api/voice/transcribe`

- Corpo: o áudio cru. `Content-Type` aceito: `audio/webm`, `audio/mp4`, `audio/ogg`, `audio/mpeg`,
  `audio/wav`, `audio/aac` e afins (`415 unsupported_format` antes de ler o corpo).
- `Content-Length` acima de `VOICE_MAX_BYTES` → `413 too_large` antes de ler; leitura em streaming com
  teto rígido (`413`); menos de 1 KiB → `400 bad_request`. `X-Audio-Duration-Ms` opcional (acima de
  `VOICE_MAX_SECONDS` → `413 too_long`).
- Limites por conta: 6/min e 30/dia (`429 rate_limited`), 1 transcrição simultânea por conta e 4 no
  processo (`429`).
- `Idempotency-Key` opcional (`[0-9a-f]{32}`): repetir com o mesmo áudio devolve a mesma resposta sem nova
  chamada ao modelo; com áudio diferente → `409 idempotency_conflict`. O cache (5 min, em memória) é
  separado por conta.
- Erros do modelo: `422 no_speech`, `413 too_long`, `429 budget_exhausted`, `504 timeout`, `503 disabled`,
  `502 transcription_failed`.
- Sucesso `200`: `{"text": "...", "durationMs": 4200 | null, "model": "gemini/..."}`.

### `POST /api/voice/parse`

- Corpo JSON (máx. 8 KiB, `413 too_large`): `{"text": "1..2000 caracteres", "view": "workout" | "food",
  "date"?: "YYYY-MM-DD"}`; fora disso → `422 invalid_request`. Limites por conta: 10/min e 50/dia.
- Contexto enviado ao modelo, sempre da própria conta: em `workout`, sessões e exercícios da ficha ativa
  mais nomes do catálogo relevantes (até 80); em `food`, até 40 alimentos pré-filtrados pelo texto entre
  TACO, alimentos próprios e itens dos favoritos (nunca o catálogo inteiro).
- Uma chamada LiteLLM em modo JSON, temperatura 0, com fallback e contabilizada no mesmo orçamento da
  transcrição. O prompt proíbe inventar números; o servidor revalida tudo:
  - `workout`: `{"view", "session", "exercises": [{"name", "matched", "work": [{"kg", "reps", "rir"}],
    "warmup": [{"kg", "reps"}]}], "warnings"}`. `matched` só quando o nome existe na ficha/catálogo
    (nome oficial devolvido). Faixas: kg 0–600, reps 1–200, RIR 0–10; até 20 exercícios e 15 séries.
  - `food`: `{"view", "meal", "items": [{"name", "foodId", "source": "taco" | "custom", "grams",
    "matched"}], "waterMl", "warnings"}`. `meal` só entre as refeições do app (ou `null`). Todo `foodId`
    é conferido no servidor: TACO, ou alimento próprio **do mesmo usuário** — alimento de outra conta
    vira `matched: false` com aviso. grams 1–3000, água 50–5000 ml, até 25 itens.
- Falhas: `502 parse_failed` (JSON inválido ou erro do provedor), `504 timeout`, `429 budget_exhausted`.
