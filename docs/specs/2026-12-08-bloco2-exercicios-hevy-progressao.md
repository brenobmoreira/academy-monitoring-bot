# Bloco 2 — Treino & Migração: catálogo de exercícios, importação Hevy/Strong e sugestão de carga

Status: **rascunho para aprovação do Luan** (08/12/2026). Nada implementado ainda.
Escopo: PWA `/shape/` (`apps/miniapp`) + backend `shape-pilot` (`services/agent`, `SHAPE_BACKEND=sqlite`).
Telegram Mini App: continua funcionando como hoje. Migração deste bloco: **v7** (a v6 fica com o PR de nutrição em andamento).

## 0. O que já existe (inventário de 08/12, `main` bc785c3)

| Peça | Onde | Observação |
|---|---|---|
| Catálogo de exercícios | `exercises_catalog` (`storage/sqlite_store.py:260`): `user_id` (NULL = global), `name`, `name_norm`, `muscle_group` | **Sem apelidos, sem músculo secundário, sem equipamento, sem id estável.** Nenhum seed no código: os globais vêm do importador da planilha (`scripts/import_from_sheet.py:438`) via `upsert_exercise` (`sqlite_store.py:4388`); os do plano entram pelo `save_plan` (`:3122`). |
| Grupos musculares | `MUSCLE_GROUPS` (14 grupos, `sqlite_store.py:90`) + apelidos `_MUSCLE_GROUP_ALIASES` (`:107`) | Lista fechada; boa base para o campo primário/secundário. |
| Normalização | `exercise_norm` (`sqlite_store.py:547`): sem acento, minúsculas, espaços únicos | Histórico e PRs são agrupados por `exercise_norm` do **nome digitado**. Renomear um exercício global quebra o histórico. |
| Exercício próprio | `POST /api/exercises` → `create_custom_exercise` (`workout_asgi.py:2339`, `sqlite_store.py:3156`) | Só `name` + `muscleGroup`. |
| Modelos de plano | `GET /api/plan/templates` (`workout_asgi.py:2485`), `storage/plan_templates.py` | 5 modelos (`ppl_6x`, `upper_lower_4x`, `full_body_3x`, `abc_3x`, `lower_focus_4x`), **43 nomes únicos** já em estilo BR ("Supino Reto Barra", "Puxada Alta Pronada", "Tríceps Pulley Corda"), com `repsMin/repsMax/rirTarget/setsTarget`. |
| Plano | `plan_exercises` (`sqlite_store.py:288`): `work_sets`, `reps_min`, `reps_max`, `rir_max`, `rest_s` | A faixa de reps e o RIR-alvo já existem: são a base da sugestão de carga. |
| Treino gravado | `workout_logs` (`:306`, `UNIQUE(user_id, submission_id)`) + `workout_exercises` (`:320`): `warmup_json`, `feeder_json`, `work_json`, `best_kg`, `best_e1rm`, `work_sets_count`, `pain`, `note`, `equipment` | Série = `{kg, reps, rir?}`. **Sem RPE, sem tipo de série, sem origem (app/voz/importado).** |
| Limites do payload | `miniapp.py:158-176`: `work` 1–2 séries, **um** `warmup`, `kg` 0–1000, `reps` 1–100, `rir` 0–10, `pain` 0–10, até 15 exercícios; body ≤ 4 KB (`miniapp.py:61`) | O método do app é "top set + back-off" (`core.js:16` `MAX_WORK_SETS: 2`). Hevy/Strong exportam 3–6 séries por exercício. |
| Mapa muscular 7 dias | `recentGroups` (`sqlite_store.py:1756-1781`) soma `work_sets_count` por `muscle_group` → chave `wk` (`miniapp.py:962`) → `Body.levels(C.muscleEntries(...))` (`app.js:1326`, `core.js:372`) | Só grupo primário. |
| "Última" e "Repetir" | `lastWork` por exercício (`sqlite_store.py:1641-1690`), caixa "Última" + botão Repetir (`app.js:1937-1950`) | A sugestão de carga entra ao lado do Repetir. |
| Voz | `voice_parser.load_workout_context` (`voice_parser.py:197`): até 80 nomes (plano + catálogo); `official_exercise` casa só por nome normalizado exato (`:153`) | Sem apelidos: "puxador", "pulley frente" não casam com "Puxada Alta Pronada". |
| Ligas | `_compute_member_season_score` (`sqlite_store.py:3792`): dia de treino +30, PR +25 (`LEAGUE_SEASON_RULES`, `:76`) | Conta qualquer `workout_logs` não desfeito no mês. **Um CSV importado hoje poderia inflar pontos.** |
| PRs / progresso | `get_progress` (`sqlite_store.py:3199`, PRs em `:3377`), e1RM de Epley (`compute_work_metrics`, `:629`) | |
| Importação de CSV | Não existe. | |

## 1. Fatiamento (4 PRs pequenos, em ordem)

1. **PR 2A — Catálogo curado + apelidos (backend + busca + voz).** Sem IA. Vai para produção sozinho.
2. **PR 2B — Sugestão de progressão de carga.** Independente de 2A (usa o plano e o histórico). Pode correr em paralelo.
3. **PR 2C — Importação Hevy/Strong (backend: prévia, confirmação, desfazer).** Depende de 2A (casamento por apelidos).
4. **PR 2D — Tela de importação no PWA (upload, revisão dos nomes não casados).** Depende de 2C.

## 2. PR 2A — Catálogo de exercícios (~350 itens)

### 2.1 Fontes e licenças

| Fonte | Licença | Uso |
|---|---|---|
| **free-exercise-db** (yuhonas, ~870 exercícios em JSON) | Declarada **domínio público** ("Open Public Domain") | Referência para nome em inglês, músculos primário/secundário e equipamento. Selecionar ~350, traduzir e adaptar. Conferir o arquivo LICENSE no PR e citar a fonte no README dos dados. |
| wger | Código AGPL-3.0; **dados de exercícios em Creative Commons por item** (na prática CC-BY-SA, com autor por entrada) | **Não importar em lote**: o share-alike contaminaria o nosso arquivo derivado e exigiria atribuição por item. Usar só para conferência manual. |
| Hevy, FitFolio, Strong | Proprietárias | **Não copiar listas.** Os nomes em inglês do CSV do usuário casam por regra genérica (2.4), não por cópia da lista deles. |
| Lista própria "Shape BR" | Nossa | Nome canônico como se fala na academia brasileira + gírias. |

### 2.2 Curadoria e validação

- Fonte editável por humanos: `services/agent/src/agent/data/exercises.shape-br.csv` (colunas `slug, nome, apelidos_pt, apelidos_en, primario, secundarios, equipamento, ref`). O script offline `scripts/build_exercise_catalog.py` (só stdlib) gera `data/exercises.shape-br.json`, que vai empacotado.
- Rascunho inicial pode ser montado com ajuda de LLM (tradução e gírias). **Validação humana obrigatória**: Luan + um treinador (Breno) revisam o CSV antes do merge (decisão D2).
- Regras verificadas por teste (`test_exercise_catalog.py`):
  - `primario` ∈ `MUSCLE_GROUPS`; `secundarios` ⊂ `MUSCLE_GROUPS`, sem repetir o primário, no máximo 3;
  - `equipamento` ∈ {`barra`, `halter`, `maquina`, `polia`, `smith`, `peso_corporal`, `kettlebell`, `elastico`, `anilha`, `outro`};
  - nenhum apelido normalizado aparece em dois exercícios nem coincide com o nome canônico de outro;
  - **os 43 nomes dos modelos de plano existem como nomes canônicos, sem mudança de grafia** (o histórico depende do `name_norm`);
  - `slug` único em kebab-case; ≤ 400 itens; JSON ≤ 60 KB gzip.
- Exemplos: "Puxada Alta Pronada" (apelidos `puxada frontal|puxador|pulley frente|lat pulldown|pulldown`), "Agachamento Búlgaro" (`bulgaro|split squat bulgaro|bulgarian split squat`), "Elevação Pélvica" (`hip thrust|elevacao de quadril`, primário Glúteos, secundário Posteriores), "Tríceps Pulley Corda" (`triceps corda|rope pushdown|triceps pushdown corda`).

### 2.3 Modelo de dados (migração v7, parte 1)

- `exercises_catalog` ganha (com `ALTER` protegido por `PRAGMA table_info`, como em `sqlite_store.py:842`):
  `slug TEXT` (índice único parcial onde `user_id IS NULL`), `aliases TEXT NOT NULL DEFAULT ''` (normalizados, separados por `|`), `muscle_secondary TEXT NOT NULL DEFAULT ''` (`|`), `equipment TEXT NOT NULL DEFAULT ''`, `source TEXT NOT NULL DEFAULT 'legacy'` (`legacy` | `shape` | `user`).
- Nova tabela `user_exercise_aliases (user_id, alias_norm, exercise_id, created_at, PRIMARY KEY(user_id, alias_norm))`: o mapeamento que o usuário confirma na importação vale para as próximas importações e para a voz.
- Carga idempotente na abertura do banco (como a TACO em `:920`): upsert por `slug`; se já existir um global com o mesmo `name_norm` (vindo da planilha), **só completa** apelidos/secundários/equipamento, nunca renomeia.
- `PRAGMA user_version = 7`, exigindo v6 aplicada antes. Backup antes do deploy.

### 2.4 Casamento de nomes (uma função só: `match_exercise(user_id, raw)`)

Ordem: (1) apelido do usuário → (2) nome canônico → (3) apelido global → (4) forma "Nome (Equipamento)" do Hevy/Strong: separa o parêntese (`Barbell`→`barra`, `Dumbbell`→`halter`, `Cable`→`polia`, `Machine`→`maquina`, `Smith Machine`→`smith`, `Bodyweight`→`peso_corporal`) e casa o nome-base + equipamento pelos apelidos em inglês → (5) sugestões por similaridade de tokens (Jaccard, top 3), **nunca casamento automático**. Sem dependência nova.

### 2.5 API, voz e PWA

- `GET /api/exercises/catalog` (novo, `ETag` + `Cache-Control: private, max-age=86400`): globais + próprios com `id, slug, name, group, secondary, equipment, aliases`. O `ex` do `catalog_v1` **não cresce**: fica com plano + próprios + exercícios com histórico (≤ 80), para não estourar a URL do Telegram (`MINIAPP_URL_MAX`).
- `POST /api/exercises` aceita `equipment` e `secondary` opcionais.
- Voz: depois da resposta do LLM, o nome falado passa por `match_exercise` (passos 1–4) antes de `official_exercise`. O prompt não muda de tamanho.
- Mapa muscular: grupo secundário conta **0,5 série** (decisão D3). `recentGroups` passa a devolver `sets` decimal; `weekList` (`core.js:383`) já aceita número.
- PWA: o seletor "Adicionar exercício" busca no catálogo completo (nome + apelidos, mesma busca sem acento do `core.js`), mostra grupo e equipamento. Precache do JSON pelo `sw.js`.

### 2.6 Pronto quando

Migração v6 → v7 testada com cópia local dos bancos reais (luan/breno/vitor), sem perda e idempotente; históricos antigos continuam agrupados igual; testes de casamento (apelido, "Bench Press (Barbell)", gíria, empate → sem casamento); `ruff`, `ty`, `pytest`, `npm run check && npm test` verdes.

## 3. PR 2B — Sugestão de progressão de carga (sem LLM)

Módulo puro `agent/progression.py`, função `suggest(history, prescription, equipment) -> Suggestion | None`. O resultado vai em `plan[].lastWork.next` no catálogo do backend standalone (flag `features.progression`); o Telegram não recebe a chave.

**Entradas.** Sessões não desfeitas do exercício nos últimos 35 dias, mais recente primeiro (S1, S2). Em cada uma, `T` = **série de topo** (primeira série de trabalho no app; nas importadas, a mais pesada, empate → a primeira). Aquecimento e drop-set ficam de fora. Faixa `[rmin, rmax]` e `rir_alvo` vêm de `plan_exercises` (`rir_max`; se nulo, 2). `confortável(S) = S.T.rir é nulo ou S.T.rir ≥ rir_alvo`.

**Quando NÃO sugerir** (devolve `None`, e o card mostra só "Repetir"):
exercício sem faixa de reps no plano (D4) · nenhuma sessão · S1 com `pain > 0` · S1 há mais de 21 dias · última série de topo abaixo de `rmin` · S1 não confortável (RIR abaixo do alvo) · carga de S1 diferente de S2 e S1 sem `rmax` atingido (acabou de mudar de carga) · exercício na mesma data de hoje já registrado.

**Regras, em ordem:**
1. **Subir carga** se `S1.T.kg == S2.T.kg == W`, `S1.T.reps ≥ rmax` e `S2.T.reps ≥ rmax`, ambas confortáveis. Atalho com uma sessão só: `S1.T.reps ≥ rmax + 2` e confortável. → `kg = W + passo`, `reps = rmin`.
   - Se `passo / W > 10%` (isoladores leves, por exemplo elevação lateral de 6 kg), sugere **+1 rep** até `rmax + 2`; só depois a carga.
2. **Subir rep** se `rmin ≤ S1.T.reps < rmax` e confortável → `kg = W`, `reps = S1.T.reps + 1`.
3. Peso corporal (`equipment = peso_corporal` ou `W = 0`): só regra 2, sem teto de `rmax` (até 30 reps).

**Passo por equipamento** (kg): barra 2,5 (1,25 por lado) · smith 2,5 · halter 2 (1 se `W < 10`) · máquina 5 · polia 5 · kettlebell 4 · anilha 2,5 · elástico/peso corporal: só reps · desconhecido 2,5. O equipamento vem do catálogo (2A); sem 2A, usa 2,5. Passo editável por exercício fica para depois.

**RPE → RIR** (importados): `rir = 10 − rpe` para `rpe` entre 5 e 10; fora disso, nulo.

**Saída:** `{"kg": 62.5, "reps": 8, "kind": "load"|"reps", "why": "10 reps com RIR 2 nas duas últimas sessões"}`.

**PWA:** chip "Sugestão: 62,5 kg × 8" ao lado de "Repetir" (`app.js:1940`), com o `why` em texto pequeno. Um toque preenche a primeira série de trabalho, como os valores "fantasma" do stepper (`core.js:119`). **Nunca grava sozinho.** "×" esconde até o próximo treino. Tom calmo: sem "você precisa", sem vermelho.

**Testes:** tabela de casos (cada regra, cada bloqueio, RIR nulo, peso corporal, isolador leve, arredondamento de float) e um teste do card no miniapp.

## 4. PR 2C — Importação Hevy / Strong (backend)

### 4.1 Formatos (conferidos em documentação pública de importadores e em issues no GitHub)

- **Hevy** (vírgula, aspas): `title, start_time, end_time, description, exercise_title, superset_id, exercise_notes, set_index, set_type, weight_kg|weight_lbs, reps, distance_km|distance_miles, duration_seconds, rpe`. O cabeçalho que se presumia está **confirmado**, mas o arquivo traz **ou** `weight_kg` **ou** `weight_lbs` (o mesmo vale para distância), conforme a unidade do usuário. Data em `"10 Jun 2024, 08:15"` (mês abreviado) ou ISO, sem fuso. `set_type`: `normal`, `warmup`, `dropset`, `failure` (algumas versões usam 1–4).
- **Strong**: `Date, Workout Name, Duration, Exercise Name, Set Order, Weight, Reps, Distance, Seconds, Notes, Workout Notes, RPE`. Algumas versões trazem `Weight Unit`/`Distance Unit` ou `Weight (kg)`. Exportações europeias usam **`;` e vírgula decimal**. Data `2025-01-15 18:00:00`. `Set Order` numérico, ou `W` (aquecimento), `D` (drop) e `F` (falha).
- Detecção pelo cabeçalho; delimitador pelo que mais aparece na primeira linha. Parser com o `csv` da stdlib. Meses em inglês **e** português.

### 4.2 Conversão para o modelo do Shape

- 1 treino = agrupamento por `start_time` + `title` (Hevy) ou `Date` + `Workout Name` (Strong). `workout_date` = data local do `start_time` (o CSV não traz fuso: vale o relógio do aparelho). `session_name` = título. `complete = 1`.
- Séries: `warmup`/`W` → aquecimento; `normal`, `failure`/`F` (com `rir = 0`) → trabalho; `dropset`/`D` → guardado e contado no volume, mas fora do topo, do e1RM e do PR. Série sem reps ou com reps 0 é descartada. Peso vazio vira 0 (peso corporal). `lb → kg = round(lb × 0,45359237, 2)`. Fora dos limites do app (`kg` 0–1000, `reps` 1–100) → descartada, com aviso.
- Linhas só de cardio (distância/tempo, sem reps) são **ignoradas e contadas** na prévia ("23 séries de cardio não importadas").
- **Armazenamento sem perder nada e sem mudar o app:** nova coluna `workout_exercises.sets_json` com todas as séries (`kg, reps, rir, rpe, type`). `work_json` recebe as **2 melhores séries de trabalho por e1RM, na ordem original**, e `warmup_json` recebe o aquecimento mais pesado. Assim o card "Última", o "Repetir", os PRs e o e1RM continuam iguais. `work_sets_count` = número real de séries de trabalho, e o mapa muscular mostra o volume verdadeiro.
- O limite de 15 exercícios por treino vale só para o app; na importação o teto é 40.

### 4.3 Idempotência e duplicados

- `submission_id = "imp-" + sha256(fonte | start_time | título | user_id)[:32]`. Isso reaproveita `UNIQUE(user_id, submission_id)` e `idempotency_receipts`: **reimportar o mesmo arquivo não duplica nada**, e uma reimportação de um export maior traz só os treinos novos.
- Possível duplicado: na mesma data já existe um treino **do app**, e pelo menos 50% dos exercícios coincidem → aparece na prévia como "parece repetido", e o padrão é **pular**.
- `workout_logs` ganha `source TEXT NOT NULL DEFAULT 'app'` (`app` | `voice` | `import_hevy` | `import_strong`) e `import_id TEXT`.

### 4.4 API

- `POST /api/import/workouts/preview`: body `text/csv` cru, **≤ 5 MB**, ≤ 60.000 linhas, ≤ 3.000 treinos; query `format=auto|hevy|strong`, `unit=kg|lb` (só para Strong sem unidade). Responde `{importId, format, workouts, dateRange, sets, skipped:{cardio, invalid}, duplicates, exercises:[{raw, count, match:{id,name,via}|null, suggestions:[…]}]}`. O resultado normalizado fica em `import_jobs (id, user_id, format, status, payload_json, created_at, expires_at)` por **24 h**. **O CSV cru nunca é gravado.**
- `POST /api/import/workouts/{importId}/commit` (JSON ≤ 32 KB): `{mapping: {"<raw>": {"exerciseId": 12} | {"create": {"name", "group", "equipment"}} | {"skip": true}}, remember: true}` → `{imported, skippedDuplicates, createdExercises}`. Grava em lotes de 200 treinos por transação. Só aceita depois que todos os nomes estiverem resolvidos (casados, criados ou pulados). Em seguida apaga o `payload_json` e mantém os metadados.
- `DELETE /api/import/{importId}`: **desfaz a importação inteira** (preenche `undone_at` nos logs dela, como o `undo_workout` em `:2129`).
- Autenticação **só por sessão web**; PAT → `403 pat_forbidden`. Limite de 5 prévias por dia por usuário. `Cache-Control: no-store`. Os logs registram só contagens, nunca nomes ou notas.

### 4.5 Ligas, PRs e histórico (regra contra trapaça)

- **Treino importado nunca pontua na liga**: o `_compute_member_season_score` filtra `source LIKE 'import%'` em dia de treino, sequência e PR.
- Os importados **entram como linha de base de PR** (`prior_max`): o primeiro treino no Shape depois da importação só vira PR se superar o histórico real. Isso é mais justo e não dá para inflar.
- No histórico e no progresso, os importados aparecem normalmente, com o selo discreto "Hevy" ou "Strong". Os PRs pessoais contam (são da pessoa); só a liga ignora.

## 5. PR 2D — Importação no PWA

- Em Ajustes → "Trazer treinos do Hevy ou Strong": passo a passo curto (onde exportar em cada app), depois `<input type="file" accept=".csv,text/csv">`. O arquivo é lido como texto e enviado cru. **Parse no servidor** (decisão D5): uma lógica só, testada em `pytest`, e reaproveitável pelo bot.
- Prévia: "142 treinos de mar/2024 a dez/2026 · 3.104 séries · 6 parecem repetidos". Lista de **nomes não reconhecidos**, cada um com 3 sugestões, "Buscar no catálogo", "Criar como meu exercício" (grupo obrigatório) e "Não importar". O Shaping acompanha calmo ("Quase lá — só 4 nomes para conferir").
- Confirmação → resumo, e "Desfazer importação" fica disponível em Ajustes.
- Offline: botão desativado. Zero `innerHTML` com dados do arquivo. Novo módulo `apps/miniapp/src/import.js` com precache no `sw.js`.

## 6. Testes e "pronto quando" (2C/2D)

Fixtures sintéticas (não usar export real de ninguém): Hevy kg, Hevy lb, data ISO e data "10 Jun 2024, 08:15", Strong com `,` e com `;` mais vírgula decimal, `W/D/F`, cardio, linhas inválidas, CSV com BOM, aspas e quebra de linha nas notas. Casos: reimportar não duplica; export maior importa só o que falta; desfazer remove tudo; liga não muda depois da importação; PR do app compara com a linha de base importada; tamanho > 5 MB → `413`; PAT → `403`; nome não resolvido bloqueia o commit. Teste manual: importar um export real do Luan **localmente**, contra a cópia do banco.

## 7. Custos e riscos

- **Custo:** zero de IA (nenhum LLM em 2A–2D). O CPU de um CSV de 5 MB é desprezível.
- **Curadoria é o gargalo:** cerca de 350 itens × apelidos dá algumas horas de revisão humana. Nome errado polui o mapa muscular.
- **Renomear quebra o histórico** (agrupamento por `exercise_norm`): por isso os nomes existentes são intocáveis e tudo novo entra como apelido.
- **Privacidade:** o CSV traz notas pessoais. Ele não é gravado, a prévia expira em 24 h e os logs só têm contagens.
- **Sugestão errada de carga:** regra conservadora, bloqueio com dor, nunca grava sozinha.
- **Migração v7 depende da v6:** se a nutrição atrasar, renumerar antes do merge (coordenar com o outro agente).

## 8. Delegação proposta

| Etapa | Quem | Saída |
|---|---|---|
| CSV do catálogo (rascunho) | Sonnet 5.5 (`medium`), só dados | `exercises.shape-br.csv` para revisão humana |
| PR 2A, 2B | Gemini 4 Neon (`medium`), worktrees `gemini/catalogo-exercicios` e `gemini/progressao-carga` a partir de `origin/main` | Commit local, sem push |
| PR 2C + 2D | Opus (`high`): parser, idempotência e regra da liga são o ponto delicado | Commit local |
| Revisões | Codex, uma por vez (orçamento de 5 h), agrupando 2A+2B | Lista de achados |

Push, PR, merge, deploy e remoção de worktree: só com aprovação explícita do Luan, em cada etapa.

## 9. Decisões para o Luan

- **D1 — Base do catálogo:** usar o free-exercise-db (domínio público) como referência + curadoria própria, e deixar wger (CC-BY-SA) e as listas proprietárias de fora? (Recomendado: sim.)
- **D2 — Quem valida o catálogo:** rascunho com LLM + revisão do Luan e de um treinador (Breno) antes do merge? (Recomendado: sim; cerca de 350 itens, não 1.000.)
- **D3 — Mapa muscular com secundário a 0,5 série?** Muda um pouco os números atuais do mapa. (Recomendado: sim.)
- **D4 — Sugestão sem faixa de reps no plano:** não sugerir (e convidar a definir a faixa) **ou** assumir 8–12? (Recomendado: não sugerir; o Shape não chuta.)
- **D5 — Parse do CSV no servidor (stdlib) ou no PWA?** (Recomendado: servidor; uma lógica só, testável, sem dependência.)
- **D6 — Séries importadas:** guardar tudo em `sets_json` e deixar só as 2 melhores em `work_json` (o app continua "top set + back-off")? A alternativa é liberar mais de 2 séries no app inteiro, o que é uma mudança de método. (Recomendado: `sets_json`.)
- **D7 — Liga:** importado nunca pontua, mas conta como linha de base de PR? (Recomendado: sim.)
- **D8 — Ordem:** 2A e 2B primeiro (vão para produção sem importação), depois 2C+2D juntos no celular? (Recomendado: sim.)
