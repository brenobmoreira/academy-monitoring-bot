# Bloco 3 — Retenção & Social Privado: fotos de progresso, card com foto e ligas

Status: **aprovado pelo Luan (08/12/2026, D1–D12)**. O PR 3B já está na `main` (#116); o PR 3A-1 está implementado em `claude/fotos-progresso-api` (seção 2.7); o restante segue em rascunho de implementação.
Escopo: PWA `/shape/` (`apps/miniapp`) + backend `shape-pilot` (`services/agent`, `SHAPE_BACKEND=sqlite`).
Telegram Mini App: continua funcionando como hoje; nenhuma tela ou botão deste bloco aparece nele.
Migrações deste bloco: **v9 em diante** (a v7 e a v8 são do Bloco 2: #114 e #118). Numeração: **v9 (3A-1), v10 (3C-1), v11 (3C-2), v12 (3C-3)**; se a ordem de merge mudar, renumerar antes do merge.

## 0. O que já existe (inventário de 08/12 em `main` 5ff7c62, com `SCHEMA_VERSION = 6`; hoje a `main` está em `e728ea3`, `SCHEMA_VERSION = 8`)

| Peça | Onde | Observação |
|---|---|---|
| Schema | `SCHEMA_VERSION = 6` (`storage/sqlite_store.py:36`), migrações `if version < N` em uma transação `BEGIN IMMEDIATE` (`:983-1082`) | A v6 (nutrição, #112) **já está na `main`**. |
| Sessão web | Cookie `__Secure-shape_pilot_session`, `Path=/api`, `HttpOnly`, `SameSite=Strict`; `_authorize_sqlite` (`workout_asgi.py:718`) com `X-Shape-Account`; sessão de 8 h | Mesma origem do PWA (Caddy), então o cookie vai em `fetch` para `/api/*`. |
| Bloqueio de PAT | `_has_pat_authorization` (`workout_asgi.py:2662`) → `403 pat_forbidden` | Padrão a reaproveitar. |
| Origem e corpo | `_mutation` (`:634`), `_body` só JSON, 4 KB por padrão (`:639`); leitura binária com limite e timeout em `_read_audio` (`:2972`) | O upload de foto segue o `_read_audio`. |
| Cabeçalhos | `_json` já manda `Cache-Control: no-store` (`:626`); `server_error` aplica os cabeçalhos de segurança em `/api/*` (`:3192`) | Resposta binária precisa definir o `Cache-Control` explicitamente. |
| Service worker | `standalone/sw.js` só atende URLs públicas verificadas; **nunca grava resposta em runtime** | `/api/*` não entra em cache. Manter assim. |
| Publicação do front | `scripts/stage-shape.mjs` (lista `sourcePaths`) e `.github/workflows/pages.yml:49-61` (lista de `cp`) | **Todo módulo JS novo precisa entrar nas duas listas** e no `index.html`. O precache do PWA é gerado de `sourcePaths`; `sw.js` não é editado à mão. |
| Check-in de peso | `body_checkins` (`sqlite_store.py:419`, `UNIQUE(user_id, checkin_date)`), `upsert_checkin` (`:3644`) | Base da associação foto ↔ peso. |
| Aba Progresso | Aba criada por `syncStandaloneNavTabs` (`app.js:5708`); tela em `phase5-ui.js` (cabeçalho ~`:1186`, composição final `:1368`) | A tela é refeita com `replaceChildren` a cada mudança de estado: a galeria precisa manter o próprio cache. |
| Share card | `apps/miniapp/src/share-card.js`: temas Ember/Stone (`~:15-50`), guarda de privacidade que bloqueia kg/%/kcal/medidas (`:90-108`), `buildWorkoutCardModel` (`:174`), `buildStreakCardModel` (`:273`), `renderCardToCanvas` (`:636`), `shareOrDownloadPng` (`:869`, **PNG fixo**), modal (`:1059`) | Formatos Stories 9:16 e Feed 4:5. Sem foto. |
| Backup | `scripts/backup-shape-pilot.py`: snapshot online do SQLite, 7 gerações, **na própria VPS**. A unidade versionada (`scripts/systemd/shape-pilot-backup.service`) aponta para `journal.sqlite3`; `docs/shape-standalone.md:205-216` manda repontar para `shape.sqlite3` | **Não cobre arquivos** e não há cópia fora da VPS no repositório. Conferir na VPS para onde a unidade aponta hoje. |
| Conta | Só desativação (`set_user_active`, `sqlite_store.py:1193`; `scripts/shape_admin.py`). Não há exclusão de conta | `ON DELETE CASCADE` não apaga arquivo em disco: a limpeza precisa ser própria. |
| Export | `export_user_data` (`sqlite_store.py:4818`) | Vai ganhar os metadados das fotos. |
| Ligas | `leagues` + `league_members` (`:996-1017`); limites 10 ligas por pessoa e 30 membros (`:76-77`); rotas em `workout_asgi.py:3248-3254`; placar calculado na leitura (`_compute_member_season_score` `:3980`, `_build_league_leaderboard` `:4159`) | Hoje os membros veem: nome, slug, posição, pontos por categoria, treinos, dias ativos e nº de PRs. **Não há como o dono remover um membro.** Não há feed, reação nem desafio. |
| Convite da liga | Código de 8 caracteres, `rotate_league_code` (`:4537`); entrada limitada por `login_attempts` (`join_league` `:4322`) | |
| Link com fragmento | `#invite=` lido e removido da URL em `consumeInviteFromUrl` (`app.js:7811`) | Modelo para `#ficha=`. |
| Streak | Dias ativos = treino, refeição ou água (`get_progress`, `sqlite_store.py:3455-3480`) | O feed usa a mesma definição. |
| Ficha | `training_plans` / `plan_sessions` / `plan_exercises` (`:272-305`); `put_plan` **sobrescreve a ficha ativa** (`:3191`); `replace_training_plan` cria outra e desativa a anterior (`:4617`); validação em `_validate_plan_put` (`workout_asgi.py:1907`) | Importar ficha **não pode** usar `put_plan`. Não há tela para voltar a uma ficha antiga. |
| Visual | Regra 90/8/2 (`styles.css:1313`, `:2743`); acento `#c9410c` claro / `#ff6a2b` escuro | |

## 1. Fatiamento (6 PRs pequenos)

| Ordem | PR | Conteúdo | Migração | Depende de |
|---|---|---|---|---|
| 1 | **3B** | Card com foto de fundo (só front) | — | nada |
| 2 | **3A-1** | Fotos de progresso: armazenamento, API, backup | v9 | v8 |
| 3 | **3A-2** | Galeria privada, modo discrição, comparador | — | 3A-1 |
| 4 | **3C-1** | Compartilhar e importar ficha por link | v10 | v8 (casamento de exercícios do 2A) |
| 5 | **3C-2** | Feed de marcos na liga + 🔥 + remover membro | v11 | v8 (`workout_logs.source`) |
| 6 | **3C-3** | Desafios de 7/14/30 dias | v12 | 3C-2 |

O 3B vai primeiro porque não toca servidor nem banco e pode ir para produção sozinho.
O 3A-1 só vai para produção **junto com o backup ativado e testado** (2.5).

## 2. PR 3A-1 — Fotos de progresso: armazenamento e API

### 2.1 Armazenamento em disco

- Diretório: `SHAPE_PHOTOS_DIR` (padrão na VPS: `/var/lib/shape-pilot/progress-photos`), `0700`, dono `shape`, arquivos `0600`.
- **Nunca** dentro de `/srv/shape/` (o Caddy serve `/srv/shape/current` publicamente). Na abertura, o backend resolve o caminho real e **recusa ligar a feature** se ele estiver sob `/srv/shape` ou sob a raiz do repositório.
- Layout: `<dir>/<user_id>/<photo_id>.jpg|webp`. Os dois ids são `uuid4().hex` gerados no servidor ou validados com `[0-9a-f]{32}`. Nenhum nome de arquivo vem do cliente.
- Arquivos são imutáveis (não há edição; trocar = apagar e enviar de novo).
- Escrita atômica: arquivo temporário no mesmo diretório → `fsync` → `rename` → `INSERT`. Se o `INSERT` falhar, apaga o arquivo.
- `features.progressPhotos = true` só com `SHAPE_BACKEND=sqlite` **e** diretório configurado e gravável.
- **Sem criptografia em repouso no MVP** (decisão D2): quem administra a VPS consegue tecnicamente abrir os arquivos. O consentimento diz isso.

### 2.2 Modelo (migração v8 → v9)

```sql
CREATE TABLE IF NOT EXISTS progress_photos (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    angle TEXT NOT NULL CHECK (angle IN ('frente','lado','costas')),
    taken_date TEXT NOT NULL,
    mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/webp')),
    bytes INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_progress_photos_user_date
    ON progress_photos(user_id, taken_date DESC, created_at DESC);
```

`bytes` e `sha256` descrevem o arquivo **guardado** (já sanitizado). O `sha256` torna a idempotência determinística (2.3) e deixa o backup conferir o conteúdo, não só o tamanho.

**Peso associado não é gravado.** É calculado na leitura: o `body_checkins.weight_kg` não nulo mais próximo de `taken_date`, até ±14 dias; empate → o anterior. Assim, um check-in lançado depois atualiza a foto. Sem peso na janela → `weight: null`.

### 2.3 API

Todas as rotas: só sessão web; **PAT → `403 pat_forbidden`**; mutações exigem `Origin` correto; `X-Shape-Account` obrigatório; backend `sheet` → `501`. O MCP (`mcp_server.py`) **não ganha nenhuma ferramenta de foto**.

| Rota | Comportamento |
|---|---|
| `POST /api/progress/photos?id=<32hex>&angle=frente&date=YYYY-MM-DD` | Corpo = bytes `image/jpeg` ou `image/webp` (sem multipart). Limite **700 KB** (`413`), leitura com timeout de 15 s. Idempotente pelo `id` (mesmo id e mesmos bytes → `200` repetido; bytes diferentes → `409`). Data: não futura, até 5 anos atrás. |
| `GET /api/progress/photos` | `{photos:[{id, angle, date, width, height, weight:{kg, date}|null}], quota:{count, bytes, maxCount, maxBytes}}`. `no-store`. |
| `GET /api/progress/photos/{id}` | Bytes, com `WHERE id = ? AND user_id = ?`. Foto de outra pessoa e id inexistente respondem **o mesmo `404`**. Cabeçalhos: `Cache-Control: private, no-store`, `Content-Type` do banco, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`. |
| `DELETE /api/progress/photos/{id}` | **Apaga o arquivo primeiro**, depois a linha. Se o `unlink` falhar (que não seja "já não existe") → `503` e a linha fica, para tentar de novo. |
| `DELETE /api/progress/photos` | Apaga todas as fotos do usuário; corpo `{"confirm": "APAGAR"}`. |

Validação no servidor (só stdlib, sem Pillow):

- bytes mágicos batendo com o `Content-Type`; qualquer outra coisa → `415`;
- dimensões lidas do cabeçalho (JPEG `SOF`, WebP `VP8/VP8L/VP8X`), lado maior ≤ 1600 px;
- **sanitização de metadados como segunda barreira**: no JPEG, remove os segmentos `APP1`–`APP15` e `COM`; no WebP, remove os chunks `EXIF` e `XMP ` e corrige o tamanho RIFF. Estrutura malformada → `400`.

Limites: cota de **300 fotos ou 150 MB por usuário** (`409 quota`); **30 uploads por dia** (`check_rate_limit`, escopo `photo_up:<user>`); recusa global (`507`) se o disco tiver menos de 2 GB livres.

Logs: só código, tamanho e duração. Nunca bytes, data, ângulo ou id da foto.

### 2.4 Ciclo de vida

- **Órfãos:** na subida do serviço, remove temporários e arquivos sem linha no banco com mais de 1 h; registra a contagem. Linha sem arquivo → `GET` devolve `404` e a UI oferece apagar.
- **Conta desativada:** as fotos ficam (a desativação é reversível). Novo comando `shape_admin.py purge-photos --slug <x> --confirm` apaga de verdade.
- **Export:** `export_user_data` inclui só os metadados. Baixar os arquivos é feito pela própria galeria ("Salvar no aparelho").
- **Rollback para `SHAPE_BACKEND=sheet`:** a flag desliga, os arquivos permanecem intactos.

### 2.5 Backup

O backup atual copia só o SQLite. Mudança em `scripts/backup-shape-pilot.py`:

- argumento opcional `--files <SHAPE_PHOTOS_DIR>`;
- **pool incremental** em `<destino>/photos-pool/<user_id>/<photo_id>`: como os arquivos são imutáveis, cada um é copiado uma única vez;
- cada snapshot do banco é o manifesto daquela geração; depois de podar os snapshots, o script remove do pool o que **nenhum dos 7 restantes** referencia;
- falha se um snapshot referenciar um arquivo que não está nem na origem nem no pool;
- conferência de tamanho (`bytes` da tabela) após a cópia;
- testes em `scripts/test_backup_shape_pilot.py` (o job `backup` do CI já cobre `scripts/*backup*shape*`).

Consequência a declarar ao usuário: **uma foto apagada some do app e do disco na hora, mas fica nos backups por até 7 dias.**
Restauração: documentar em `docs/shape-standalone.md` (parar o serviço, restaurar banco + pool, rodar a varredura de órfãos) e **ensaiar uma vez** antes de ligar a flag.
Risco que continua: tudo está na mesma VPS. Cópia externa cifrada é a decisão D3.

### 2.6 Pronto quando

- Migração v8 → v9 testada em cópia local dos bancos reais, idempotente.
- Testes: PAT `403`; sem sessão `401`; `Origin` errado `403`; usuário B não lê, não apaga e não distingue a foto do usuário A; `413`, `415`, cota, limite diário; EXIF com GPS removido (fixture sintética); idempotência e conflito; `DELETE` remove o arquivo do disco; peso mais próximo (empate, fora da janela); caminho sob `/srv/shape` desliga a feature; nada de bytes ou ids em log; backup e restauração com pool.
- `ruff`, `ruff format --check`, `ty`, `pytest` e `python3 scripts/test_backup_shape_pilot.py` verdes.
- Em produção (com aprovação): `curl` sem cookie em uma foto → `401`; nenhum arquivo acessível por `/shape/…`; backup manual gera o pool.

### 2.7 Notas de implementação (PR 3A-1, `claude/fotos-progresso-api`)

Código: `services/agent/src/agent/progress_photos.py` (stdlib), rotas em `workout_asgi.py`, migração em `sqlite_store.py`, `scripts/shape_admin.py purge-photos` e `scripts/backup-shape-pilot.py --files`.

- **Rotas e códigos.** Ordem de checagem: backend (`501 sqlite_only`) → feature configurada (`503 disabled`) → PAT (`403 pat_forbidden`) → `Origin` nas mutações (`403 origin`) → sessão (`401 session`) → conta (`409 account`). Erros: `422 invalid_query` (id, ângulo, parâmetros sobrando ou repetidos), `422 invalid_date` (formato, futura ou com mais de 5 anos), `415 unsupported_format`, `413 too_large`, `408 timeout`, `400 invalid_image` / `400 dimensions`, `409 id_conflict`, `409 quota`, `429 rate_limited` (com `Retry-After: 86400`), `507 storage_full`, `503 storage_unavailable`, `404 not_found`, `422 confirm_required`. Sucesso do `POST`: `200 {"status":"saved","photo":{id, angle, date, width, height, weight}}`, igual na repetição idempotente.
- **Idempotência.** Compara o `sha256` do arquivo já sanitizado. Mesmo id e mesmos bytes → `200` sem consumir o limite diário (e, se o arquivo sumiu do disco, a repetição o recoloca); outros bytes, outro usuário ou outro tipo → `409 id_conflict`. Repetir o mesmo id com ângulo ou data diferentes devolve a foto já guardada (a resposta mostra o que está gravado).
- **Atomicidade.** Arquivo temporário (0600) no diretório do usuário → `fsync` → sob `BEGIN IMMEDIATE`: confere id e cota → `os.replace` → `INSERT` → `COMMIT`. Falha em qualquer ponto remove o arquivo antes de soltar o lock; assim dois uploads do mesmo id não se desfazem. `DELETE` apaga o arquivo e depois a linha, na mesma transação.
- **Sanitização.** JPEG: reconstruído só com `APP0` (JFIF, sem miniatura), `DQT`, `DHT`, `DAC`, `DRI`, `SOF*`, `SOS` e o bitstream; `APP1`–`APP15`, `COM`, marcadores desconhecidos e tudo depois do `EOI` saem (marcador desconhecido, e não só estrutura quebrada, vira `400`). WebP: só imagem estática; ficam `VP8X`, `ICCP`, `ALPH`, `VP8`, `VP8L`; saem `EXIF`, `XMP ` e chunks desconhecidos; as flags EXIF/XMP do `VP8X` e o tamanho RIFF são recalculados; animação vira `400`.
- **Diretório.** Caminho absoluto, resolvido (symlinks) e recusado se estiver dentro **ou ao redor** de `/srv/shape` ou da raiz do repositório (ancestral também, porque o módulo faz `chmod 0700`). Motivo (código fechado) vai para o log; a feature fica desligada.
- **Varredura de órfãos.** Só arquivos com os nomes que este módulo cria (`<32hex>.jpg|webp`, `.partial-*`), só dentro da pasta de uma conta que existe no banco, e só com mais de 1 h. Um banco vazio ou errado não apaga as fotos de ninguém.
- **Peso.** Calculado na leitura, no `GET` da lista.
- **Não há botão nem ferramenta MCP para fotos.** O `GET` de bytes responde o mesmo `404` para id de outra conta, id inexistente e linha sem arquivo.
- **Logs.** `progress photo <op>: status= code= bytes= latency_ms=`. Nunca bytes, data, ângulo, id da foto ou caminho (mensagens de `OSError` não são lidas).
- **Limite conhecido.** Se o Caddy tiver log de acesso ligado para `/api/progress/photos*`, ele registra a URL (id, ângulo e data na query do `POST`). Manter esse log desligado para a rota.
- **Backup.** Ver `docs/shape-standalone.md` (seção Fotos de progresso).

## 3. PR 3A-2 — Galeria privada e comparador (PWA)

Módulo novo `apps/miniapp/src/progress-photos.js` (global `ShapeProgressPhotos`), montado como um cartão na tela de Progresso. Zero dependência e zero `innerHTML` com dados.

### 3.1 Envio

1. Consentimento no primeiro uso: "Suas fotos ficam no servidor do Shape, visíveis só na sua conta. Quem administra o servidor tem acesso técnico aos arquivos. Ao apagar, a cópia some do backup em até 7 dias."
2. `<input type="file" accept="image/*">` **sem** `capture`, para o celular oferecer câmera e galeria.
3. `createImageBitmap(file, {imageOrientation: 'from-image'})` → canvas com lado maior **1280 px** → JPEG qualidade 0,82 (WebP quando o navegador exportar). Se passar de 700 KB, reduz a qualidade até 0,6; se ainda passar, 1024 px. O redesenho no canvas **remove o EXIF**.
4. Escolher ângulo (Frente / Lado / Costas) e data (padrão: hoje). Mostrar a prévia e só então enviar.
5. Formato que o navegador não decodifica → "Não consegui abrir essa imagem. Tente salvar como JPEG."
6. Offline: botão desativado. A fila offline **não** guarda fotos.

### 3.2 Galeria e modo discrição

- Imagens carregadas por `fetch` (com `X-Shape-Account`) → `blob:` URL. Nada vai para `localStorage`, IndexedDB ou Cache API. `URL.revokeObjectURL` no logout, na troca de conta (mesmos pontos do `ShareCard.reset`, `app.js:8160` e `:8952`) e ao sair da aba.
- Grade agrupada por mês, filtro por ângulo, carregamento sob demanda (`IntersectionObserver`).
- **Discrição ligada por padrão** (D4): fotos e pesos aparecem borrados (`filter: blur(28px)`). Um botão "Mostrar / Ocultar" no topo do cartão alterna tudo; tocar e segurar revela uma só.
- **Re-oculta sozinho** em `visibilitychange` (protege a miniatura do alternador de apps) e ao trocar de aba.
- A preferência "começar oculto" fica em `localStorage` (com `try/catch`); sem armazenamento, começa oculto.
- O borrão é proteção contra olhar de quem está do lado, não é controle de acesso.
- Ações por foto: salvar no aparelho, apagar (com confirmação). **Não há botão de compartilhar.**

### 3.3 Comparador antes/depois

- "Comparar": escolhe o ângulo e duas fotos; padrão = a mais antiga e a mais recente daquele ângulo.
- **Lado a lado** (padrão) e **Deslizar**: duas imagens sobrepostas em um quadro 3:4 (`object-fit: cover`), a de cima recortada com `clip-path: inset()` controlado por um `<input type="range">` (funciona com teclado e leitor de tela) e arraste no próprio quadro.
- Legenda: datas, intervalo em dias e variação de peso quando as duas tiverem peso. Texto neutro, sem verde/vermelho e sem julgamento.
- O comparador respeita o modo discrição.
- Fora do MVP: alinhamento automático, silhueta-guia na câmera, exportar a comparação.

### 3.4 Visual e Pronto quando

90/8/2: grade e controles neutros; o acento Ember só no botão primário e no filtro ativo. Shaping calmo, sem comentar o corpo.

- Testes do miniapp: compressão (mock de canvas), ordem de redução, flag desligada esconde o cartão, Telegram não monta o módulo, começa borrado, re-oculta no `visibilitychange`, revoga blobs no logout, slider por teclado, offline.
- `stage-shape.mjs` e `pages.yml` com o módulo novo; `stage_shape.test.js` atualizado; `npm run check && npm test` verdes.
- Teste manual no iPhone (PWA) e Android: câmera, galeria, foto em retrato sem girar errado, HEIC.

## 4. PR 3B — Ember Share Card 2.0 (foto no fundo)

### 4.1 Regra principal

A foto **nunca sai do aparelho**: sem upload, sem IA, sem armazenamento. É uma escolha local feita dentro do modal, independente das fotos de progresso do 3A.

### 4.2 Fluxo

- No modal atual: "Adicionar foto" / "Trocar" / "Remover". `<input type="file" accept="image/*">`.
- Decodificação com `createImageBitmap` (orientação corrigida), reduzida a no máximo 2160 px no lado maior (memória do iOS). `bitmap.close()` ao trocar ou fechar.
- Enquadramento: `cover` + arraste para reposicionar, com um slider equivalente para teclado. Sem zoom no MVP.
- Disponível nos cards de treino e de constância/liga. Sem foto, o card fica **igual ao de hoje** (teste de não regressão).
- Variante "PR batido" do card de treino: "Novo recorde · Supino Reto" **sem carga**. A guarda de privacidade (`share-card.js:90-108`) continua valendo para todo texto desenhado.

### 4.3 Desenho e contraste

Ordem das camadas: foto → escurecimento editorial → textos → Shaping → rodapé (marca d'água discreta do Shape).

- Escurecimento com `#0B0A09`, **alfa mínimo 0,72 em toda faixa que tenha texto** (topo e base); o miolo sem texto pode abrir até 0,25.
- Paleta própria para foto, calculada contra o pior caso (foto toda branca, alfa 0,72):

| Uso | Cor | Contraste |
|---|---|---|
| Título e números | `#FAF7F5` | 7,72:1 |
| Secundário | `#E7E0DA` | 6,30:1 |
| Acento (rótulos) | `#FDBA74` | 4,88:1 |

  As cores atuais `#F97316` (2,94:1) e `#A39A93` (2,98:1) **não passam** sobre foto e não são usadas nesse modo.
- Com foto, o tema claro fica desativado.
- `renderCardToCanvas` recebe a foto em `opts.photo`; o modelo de dados continua puro e serializável.

### 4.4 Exportação

- Com foto: **JPEG qualidade 0,9** (um PNG de foto passa fácil de vários MB). Sem foto: PNG como hoje. Generalizar `canvasToPngBlob`, `canNativeShareFile` e `shareOrDownloadPng` para o tipo do arquivo, mantendo o saneamento do nome.
- Gerar o blob antes do toque em "Compartilhar", para não perder o gesto do usuário no iOS.

Achado de passagem: o rodapé desenha `shape.app` (`share-card.js:265`, `:335`, `:426`, `:480`). Confirmar se o domínio é nosso; se não for, trocar por "Shape" (D6).

### 4.5 Pronto quando

- Testes (`share_card.test.js`): sem foto, mesma sequência de desenho de hoje; com foto, ordem das camadas; **teste de contraste calculado** para cada cor no alfa mínimo; nenhum `fetch`/XHR chamado; texto com carga continua bloqueado; blob JPEG com foto; limpeza do bitmap.
- Manual: iPhone e Android, Stories de verdade, com uma foto muito clara e uma muito escura.

### 4.6 Extensão futura (PRO), fora do MVP grátis

Recorte do sujeito em camadas via Nano Banana 3 (texto atrás da silhueta). Fica só mapeado: o ponto de encaixe é `opts.photo` virar `{background, subject}`, com os textos desenhados entre as duas. Exigiria **enviar a foto para um provedor externo**, o que quebra a promessa do MVP: pede consentimento próprio, limite de uso, medição de custo por imagem e conferência de modelo, preço e termos na época. Avaliar antes a segmentação no próprio aparelho.

## 5. PR 3C-1 — Compartilhar ficha por link

### 5.1 O que vai e o que não vai

Vai: nome da ficha, sessões (nome e ordem), exercícios ativos (nome, grupo muscular, `setsTarget`, `repsMin`, `repsMax`, `rirTarget`, `restSeconds`).

**Nunca vai:** cargas, histórico, PRs, peso, metas, dor, notas, autor, e os campos de texto livre `prescription` e `alternative` (é onde mora "40 kg", "cuidado com o ombro"). Exercício que só tem `prescription`, sem séries e reps estruturadas, é compartilhado sem faixa, e a prévia avisa.

Nomes de ficha, sessão e exercício próprio também são texto livre: antes de criar o link, o autor **vê exatamente o que será enviado**, e o app destaca textos que pareçam ter carga ou medida (mesma regra do `hasPrivateMetricText`, portada para o servidor).

### 5.2 Modelo (v10)

`plan_shares (id TEXT PK, user_id TEXT REFERENCES users ON DELETE CASCADE, code_hash TEXT UNIQUE, snapshot_json TEXT, created_at, expires_at, revoked_at, import_count INTEGER DEFAULT 0)`

- **Foto do momento:** editar a ficha depois não muda o link.
- Código de 12 caracteres do `LEAGUE_INVITE_ALPHABET`, guardado só como HMAC (como os convites beta), mostrado uma vez.
- Validade de 30 dias; até 5 links ativos por pessoa; revogável.
- `workout_logs` e `plan_exercises` não mudam. Se o autor desativar a conta, o link para de funcionar.

### 5.3 API (só sessão web; PAT `403`)

| Rota | Comportamento |
|---|---|
| `POST /api/plan-shares/draft` | Devolve o snapshot que seria enviado, sem gravar. |
| `POST /api/plan-shares` | Cria e devolve o código uma vez. |
| `GET /api/plan-shares` · `DELETE /api/plan-shares/{id}` | Lista os meus e revoga. |
| `POST /api/plan-shares/preview` `{code}` | Mostra a ficha. `POST` para o código não ir em URL. Inválido, vencido e revogado → o mesmo `404`. |
| `POST /api/plan-shares/import` `{code, id}` | Idempotente por `id`. Cria **uma ficha nova ativa**; a anterior fica guardada. Devolve `previousPlanId`. |
| `POST /api/plan/activate` `{planId}` | Volta para uma ficha minha ("Desfazer importação"). |

Limite de tentativas em `preview` + `import`: 10 por minuto por usuário (como `join_league`). Corpo ≤ 4 KB. O snapshot passa pelo `_validate_plan_put` na criação **e** na importação.

Exercícios: casados pelo `match_exercise` do Bloco 2; sem casamento, viram exercício próprio do importador com o grupo do snapshot, sem sobrescrever globais nem exercícios já existentes.

### 5.4 PWA

- Na ficha: "Compartilhar ficha" → prévia → link `/shape/#ficha=CODE` (`navigator.share` ou copiar). O fragmento não chega a log de servidor e é removido da URL, como o `#invite=`.
- Quem recebe precisa ter conta (a beta continua por convite; **o link de ficha não dá acesso ao app**). O código fica pendente até o login.
- Também há "Importar ficha por código".
- Tela de confirmação: lista completa + "Sua ficha atual fica guardada. Você pode desfazer."
- Nada é importado sem toque explícito.

### 5.5 Pronto quando

Testes: o snapshot não contém nenhum campo proibido (teste que varre as chaves e valores de uma ficha cheia de dados sensíveis sintéticos); expirado, revogado e inválido iguais; limite de tentativas; importar duas vezes não duplica; ficha anterior intacta e reativável; `planId` de outra pessoa → `404`; histórico e PRs do importador não mudam; fragmento removido da URL.

## 6. PR 3C-2 — Feed de marcos e 🔥 na liga

### 6.1 Princípios

Sem texto livre, sem comentário, sem foto, sem curtida fora da liga, sem notificação push. **Peso corporal, calorias, cargas, medidas e notas nunca saem.** Sem nome de sessão (é texto livre).

### 6.2 Opt-in

Quem já está numa liga entrou sabendo que só os pontos apareciam. Por isso o compartilhamento de marcos começa **desligado** (D7), por liga, com um convite claro ao abrir a liga. Só aparecem eventos a partir do dia em que a pessoa ligou. Desligar some com os eventos na hora.

### 6.3 Eventos (calculados na leitura, nada materializado)

| Tipo | Regra | Texto |
|---|---|---|
| `workout` | Um por pessoa por dia com treino não desfeito e não importado | "Ana treinou" |
| `pr` | Um por pessoa por dia; mesma regra de PR da temporada (`:3980`), com importados só como linha de base | "Ana bateu recorde em Supino Reto" (+N) |
| `streak` | No dia em que a sequência de dias ativos chega a 7, 14 ou 30 | "Ana completou 14 dias seguidos" |

- No `pr`, o nome do exercício só aparece se for do **catálogo global**; exercício próprio vira o grupo muscular (D8).
- Janela de 14 dias, até 50 itens, do mais novo para o mais antigo. A data é a local de quem fez, sem hora.
- Calcular na leitura evita gancho nos caminhos de escrita: desfazer um treino remove o evento sozinho.

### 6.4 Modelo (v11)

- `league_members` ganha `feed_since TEXT` (nulo = não compartilha).
- `league_reactions (league_id, subject_user_id, event_key, reactor_user_id, created_at, PRIMARY KEY (league_id, subject_user_id, event_key, reactor_user_id))`, com FKs `ON DELETE CASCADE` para liga e usuários. `event_key` = `workout:2026-12-08`, `pr:2026-12-08`, `streak14:2026-12-08`.
- `leave_league` (`:4490`) e a remoção de membro apagam explicitamente as reações dadas e recebidas naquela liga.

### 6.5 API (só sessão web; PAT `403`; não-membro `404`)

| Rota | Comportamento |
|---|---|
| `GET /api/leagues/{id}/feed` | `{sharing, events:[{key, slug, displayName, kind, date, label, fires, mine}]}` |
| `PUT /api/leagues/{id}/feed/sharing` `{enabled}` | Liga ou desliga o meu compartilhamento. |
| `PUT` · `DELETE /api/leagues/{id}/feed/reactions` `{slug, key}` | Só em evento **atualmente visível** (o servidor recalcula). Uma 🔥 por pessoa por evento, idempotente. Não reage ao próprio. Limite de 60/min. |
| `DELETE /api/leagues/{id}/members/{slug}` | **Novo:** o dono remove um membro. Em seguida a UI sugere trocar o código. |

A reação mostra só a contagem, sem lista de quem reagiu (D9).

### 6.6 PWA e visual

Em `phase6-ui.js` (ou módulo `league-social.js`, listado no `stage-shape.mjs` e no `pages.yml`): abas "Placar | Marcos" no detalhe da liga. Lista plana, sem cartões coloridos. O 🔥 fica em escala de cinza quando não reagido e colorido quando é meu (2% de acento). `aria-pressed` e rótulo "Reagir com fogo". Estado vazio: "Os marcos aparecem aqui quando alguém compartilhar."

### 6.7 Pronto quando

Testes: ninguém aparece sem opt-in; nada anterior ao `feed_since`; **varredura do JSON do feed sem kg, kcal, medidas, notas ou nomes de texto livre**; importado não gera evento; desfazer treino remove evento; ex-membro e conta desativada somem; reação em evento inexistente `404`; só o dono remove; placar e pontos **idênticos aos de antes**. Tempo do feed com 30 membros e 1 ano de histórico sintético < 500 ms.

### 6.8 Notas de implementação (PR 3C-2, `claude/liga-feed-marcos-fogo`)

- Eventos em `agent/league_feed.py`; UI em `src/league-social.js`.
- Sequência: dia ativo = treino não importado, refeição ou água > 0 (como na temporada). Histórico importado não gera marco.
- Recorde: precisa de um dia anterior do próprio app naquele exercício; importados anteriores só sobem a régua.
- Quem não compartilha também vê os marcos dos outros.
- Desligar o compartilhamento apaga os 🔥 recebidos naquela liga. `PUT` e `DELETE` de reação exigem evento visível (`404`).
- O convite de opt-in fica na aba **Marcos** (não no Placar), para não poluir o placar; decisão aceita na revisão R1.
- As reações são chaveadas por dia (`workout:D`, `pr:D`): desfazer o treino esconde o evento, e registrar de novo no mesmo dia faz o 🔥 voltar. Aceito para não pôr gancho na escrita do treino.
- A sequência é contada pelo histórico inteiro do app: quem liga o compartilhamento no 30º dia seguido publica "30 dias seguidos" no dia do opt-in (cumpre D7, pois o evento é do dia do opt-in).

## 7. PR 3C-3 — Desafios curtos na liga

### 7.1 Regras

| Tipo | Meta | Conta |
|---|---|---|
| `workout_days` | N dias de treino no período (a tela mostra "≈ X por semana") | Dia com treino não desfeito e não importado |
| `water_days` | N dias batendo a **própria** meta de água | Total do dia ≥ meta congelada na entrada no desafio (sair e voltar não baixa a meta); a meta e os litros não aparecem |

- Duração: 7, 14 ou 30 dias, começando hoje ou amanhã. `1 ≤ N ≤ duração`.
- Participação **voluntária**; entrar no desafio já é o consentimento para mostrar o próprio progresso nele (`feitos/N`), mesmo sem o feed ligado. Pode sair a qualquer momento.
- **Contra preenchimento retroativo:** só conta o registro criado até 48 h depois do dia a que se refere (`created_at`).
- `water_days` exige meta de água definida para entrar.
- Qualquer membro cria; quem criou ou o dono cancela. Máximo de 3 desafios ativos por liga.
- **Não somam pontos** na temporada (D10). Sem perdedor: a lista mostra quem concluiu e o progresso de cada um, sem destacar quem ficou para trás.

### 7.2 Modelo (v12) e API

- `league_challenges (id, league_id REFERENCES leagues ON DELETE CASCADE, created_by, kind CHECK, target, duration_days CHECK IN (7,14,30), start_date, end_date, created_at, cancelled_at)`
- `league_challenge_participants (challenge_id, user_id, joined_at, water_goal_l, left_at, PRIMARY KEY(challenge_id, user_id))`, com cascade. `water_goal_l` é privada; `left_at` marca a saída do desafio. Sair da liga ou ser removido pelo dono também só marca `left_at` (a linha e a meta congelada ficam).
- `GET`/`POST /api/leagues/{id}/challenges`; `PUT`/`DELETE /api/leagues/{id}/challenges/{cid}/participation`; `DELETE /api/leagues/{id}/challenges/{cid}` (cancelar).
- Progresso calculado na leitura, no fuso de cada participante. Sair da liga ou ser removido tira a pessoa da lista de cada desafio; quem volta pelo convite precisa entrar de novo no desafio, e a meta vale a **maior** entre a congelada antes e a atual (a mesma regra de sair e voltar ao desafio).
- Migração v11 → v12 só acrescenta as duas tabelas; roda de banco novo, da v10 e da v11 do 3C-2. Ela também refaz, sem efeito se já feito, o passo da v11 e as colunas `water_goal_l`/`left_at`, para um banco de desenvolvimento que chegou à v11 pelo ramo antigo do 3C-3.
- **Caso aceito:** na **primeira** entrada num desafio já começado, a meta congelada é a vigente no dia da entrada e vale também para os dias anteriores do desafio. Quem baixa a meta antes de entrar pela primeira vez é avaliado nos dias passados com a meta baixa. Não fechado agora: o perfil atualiza a meta no lugar quando a data efetiva é a mesma da meta mais recente, então não há histórico confiável para recuperar a meta antiga sem uma tabela de auditoria. O alcance é pequeno (só os próprios dias da pessoa, sem pontos na temporada, e os registros continuam presos à janela de 48 h).

### 7.3 PWA e Pronto quando

Bloco "Desafios" acima dos marcos: barra fina neutra, acento só quando concluído; criação em 3 toques (tipo → duração → meta).
Testes: cada tipo; limites de meta e duração; 48 h; fuso na virada do dia; importado não conta; quem não entrou não aparece; saída da liga; limite de 3; nenhum litro ou meta no JSON; pontos da temporada inalterados.

## 8. Custos e riscos

- **IA:** zero em todo o bloco. **Serviço pago e dependência nova:** nenhum no MVP.
- **Disco:** foto de 1280 px fica em torno de 150–350 KB. 20 usuários × 12 fotos/mês ≈ 70 MB/mês; a cota limita o pior caso a 150 MB por pessoa, mais o mesmo tamanho no pool de backup.
- **Privacidade (o maior risco do bloco):** foto do corpo é o dado mais sensível do Shape. Vazamento teria impacto real em outras pessoas da beta. Por isso: sem URL pública, `404` uniforme, PAT e MCP fora, sem log, e **revisão de segurança dedicada do 3A-1 antes do deploy**.
- **Perda de dados:** backup só na própria VPS (D3).
- **Backup versionado desatualizado:** a unidade systemd do repositório aponta para o banco legado; conferir na VPS antes de qualquer migração deste bloco.
- **Rollback de código:** as migrações só acrescentam tabelas e colunas; o código antigo abre o banco novo.
- **Numeração:** v9–v12 assumem a v8 do Bloco 2 (#118) já aplicada e esta ordem de merge. Se mudar, renumerar antes do merge.
- **Custo do feed:** calculado na leitura como o placar. Se a beta crescer, materializar depois.
- **Pressão social:** feed e desafios podem desmotivar. Mitigação: opt-in, sem ranking de quem falhou, sem comentários.

## 9. Delegação proposta

| Etapa | Quem | Saída |
|---|---|---|
| PR 3B | Gemini 4 Neon (`medium`), worktree `gemini/share-card-foto` a partir de `origin/main` | Commit local, sem push |
| PR 3A-1 | Opus (`high`): é o ponto de segurança e backup | Commit local |
| PR 3A-2 | Gemini 4 Neon (`medium`), depois do 3A-1 | Commit local |
| PR 3C-1, 3C-2 | Opus (`high`): privacidade e autorização entre contas | Commit local |
| PR 3C-3 | Gemini 4 Neon (`medium`) | Commit local |
| Revisões | Codex, uma por vez (orçamento de 5 h): 3A-1 sozinho; 3B+3A-2; 3C-1+3C-2; 3C-3 | Lista de achados |

Push, PR, merge, deploy, mudança na VPS (diretório, unidade de backup) e remoção de worktree: só com aprovação explícita do Luan, em cada etapa.

## 10. Decisões para o Luan

- **D1 — Ordem:** 3B → 3A → 3C? (Recomendado: sim; o 3B é só front e já dá retorno.)
- **D2 — Criptografar as fotos em disco?** (Recomendado: não no MVP. Sem dependência nova; permissões `0700` e aviso honesto no consentimento. Com a chave na mesma VPS, a proteção extra seria pequena.)
- **D3 — Cópia do backup fora da VPS?** (Recomendado: aceitar backup local para ligar a feature à beta fechada e abrir em seguida uma tarefa própria de cópia externa cifrada, antes de ampliar a beta.)
- **D4 — Galeria começa oculta?** (Recomendado: sim.)
- **D5 — Limites das fotos:** 700 KB por foto, 300 fotos / 150 MB por pessoa? (Recomendado: sim.)
- **D6 — Rodapé do card `shape.app`:** o domínio é nosso? (Recomendado: se não for, mostrar só "Shape".)
- **D7 — Feed da liga opt-in por liga, desligado por padrão?** (Recomendado: sim.)
- **D8 — PR no feed com nome do exercício (só do catálogo global), sem carga?** (Recomendado: sim.)
- **D9 — 🔥 mostra só a contagem, sem nomes?** (Recomendado: sim.)
- **D10 — Desafios fora da pontuação da temporada?** (Recomendado: sim.)
- **D11 — Link de ficha:** 30 dias, exige conta, sem `prescription`/`alternative`? (Recomendado: sim.)
- **D12 — Dono da liga pode remover membro (entra no 3C-2)?** (Recomendado: sim; com feed, vira necessário.)
