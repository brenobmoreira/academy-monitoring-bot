# Bloco 1 — Dieta: base nutricional ampliada + foto do prato com IA

Status: **rascunho para aprovação do Luan** (08/12/2026). Nada implementado ainda.
Escopo: PWA `/shape/` (`apps/miniapp`) + backend `shape-pilot` (`services/agent`, `SHAPE_BACKEND=sqlite`).
Telegram Mini App: continua funcionando como hoje; nada aqui pode quebrá-lo.

## 0. O que já existe (inventário de 08/12)

| Peça | Onde | Observação |
|---|---|---|
| 575 alimentos TACO (4ª ed.), macros por 100 g | `services/agent/src/agent/data/foods.taco.json`, carregados em `taco_foods` (`storage/sqlite_store.py:340`, `:709`, `:920`) | Sem porções caseiras, sem apelidos. A TACO está praticamente completa (597 itens no total). |
| Alimentos próprios e favoritos | `user_foods` (`:353`, já tem `household_unit`/`per_household`), `food_favorites` (`:371`) | Endpoints `/api/foods/custom`, `/api/foods/favorites` (`workout_asgi.py:2403`, `:2451`). |
| Busca | Lado do cliente: `apps/miniapp/src/core.js:39-69` (ignora acento, todas as palavras como substring, ranking exato > prefixo > início de palavra) | Sem apelidos e sem tolerância a erro de digitação. |
| Gravar refeição | `POST /api/meals` → `submit_nutrition` (`workout_asgi.py:1234`) → `SqliteStore.add_meal` (`sqlite_store.py:2270`), com idempotência | Item = texto livre (`food`, `qty`, `unit`). Macros recalculados pelo nome no servidor. **Sem fibra gravada** (calculada em `:2326`, descartada no INSERT `:2343`). **Sem snapshot de macros por item.** |
| UI "Refeição / No prato" | `apps/miniapp/src/app.js` (`renderFood` `:2736`, "No prato" `:2796`, `applyVoiceFoodResult` `:4255`, `submitStandaloneNutrition` `:6779`) | O preenchimento por voz já monta um rascunho editável: a foto reaproveita esse caminho. |
| IA | LiteLLM (`voice_parser.py:30`, `transcribe.py:27`), modelos `gemini/...`, chaves `LLM_API_KEY` / `TRANSCRIBE_API_KEY` | O parser de voz já devolve `foodId` `t<id>`/`c<id>` validado no servidor (`voice_parser.py:169-176`, `:277-290`). |
| Foto do prato | **Só no bot do Telegram** (`bot.py:73,144`, `propose_food`, `inline_data` em `bot.py:279`) | O PWA não tem upload de imagem; o body JSON padrão tem limite de 4 KB (`miniapp.py:61`). |
| Migração SQLite | `SCHEMA_VERSION = 5` (`sqlite_store.py:35`) | A próxima é a v6. |
| Capabilities | `workout_asgi.py:981-999` | Não há flag de foto nem de catálogo estendido. |

Divergência a corrigir de passagem: o padrão de `TRANSCRIBE_MODEL` é `gemini-3.8-flash` em `settings.py:92` e `gemini-3.7-flash` em `workout_asgi.py:207`. Os limites de voz também aparecem duplicados (`workout_asgi.py:2789` e `voice_limits.py:22`). As duas coisas são fora do escopo, mas vão como achados no PR.

## 1. Fatiamento (3 PRs pequenos, em ordem)

1. **PR 1A — Base nutricional ampliada (backend + busca).** Não precisa de IA. Pode ir para produção sozinho.
2. **PR 1B — Foto do prato com IA (backend + PWA).** Depende de 1A (apelidos e porções melhoram o casamento com o catálogo).
3. **PR 1C — Código de barras (Open Food Facts).** Opcional e posterior. Só depois de 1B validado no celular.

## 2. PR 1A — Base nutricional ampliada

### 2.1 Fontes de dados

| Fonte | Licença / termos | Uso |
|---|---|---|
| TACO 4ª ed. (NEPA/Unicamp) | Reprodução permitida desde que a fonte seja citada | Já está no app. Adicionar a citação na tela "Sobre / Privacidade". |
| **USDA FoodData Central** (SR Legacy / Foundation) | Domínio público (CC0) | Completa o que falta na TACO: whey isolado/concentrado genérico, creatina (0 kcal), pasta de amendoim, aveia em flocos finos, iogurte grego, frango desfiado etc. |
| **Lista curada "Shape BR"** (~150 itens) | Nossa, derivada de TACO + USDA | Comida de academia e do dia a dia brasileiro com nome canônico pt-BR, apelidos e porções: pão de queijo, tapioca, cuscuz, açaí na tigela, barra de proteína (valor médio), marmita "arroz + feijão + frango", whey "1 scoop = 30 g". |
| TBCA (USP/FoRC, v7.x) | **Não há download em lote oficial e os termos de reuso não estão claros** | **Não importar em lote** até os termos estarem confirmados por escrito (decisão D3). Até lá, usar só como referência manual para conferir valores. |

Itens de marca (uma barra X, um whey Y) **não** entram na base: viram "Meus alimentos" do usuário ou código de barras (1C).

### 2.2 Modelo de dados (migração v6)

- `taco_foods` vira o catálogo geral **sem renomear a tabela**, para não mexer nas consultas existentes. A migração acrescenta:
  - `source TEXT NOT NULL DEFAULT 'taco'` (`taco` | `usda` | `shape`),
  - `aliases TEXT NOT NULL DEFAULT ''` (sinônimos já normalizados, separados por `|`, por exemplo `pao frances|pao de sal|cacetinho`),
  - `portions_json TEXT NOT NULL DEFAULT '[]'` (`[{"label":"1 unidade média","g":50}]`).
- Novo arquivo `data/foods.shape-br.json`, no mesmo formato colunar do TACO mais `source`, `aliases` e `portions`. O carregamento é idempotente: `INSERT OR IGNORE` por `name_norm`, e os itens TACO já existentes só recebem `aliases`/`portions` por `UPDATE`.
- `meal_logs` ganha `fiber_g REAL NOT NULL DEFAULT 0` e `source TEXT NOT NULL DEFAULT 'manual'` (`manual` | `voice` | `photo` | `barcode`). Isso corrige a fibra que hoje se perde.
- `items_json`: cada item passa a guardar o **snapshot** dos macros calculados (`kcal`, `protein_g`, `carbs_g`, `fat_g`, `fiber_g`, `grams`) e, quando houver, o `foodId`. O histórico deixa de depender do catálogo atual. Leituras antigas sem snapshot continuam valendo.
- `PRAGMA user_version = 6`. Fazer backup antes do deploy, igual aos anteriores.

### 2.3 Busca

- `GET /api/catalog?include=nutrition` passa a devolver `aliases` e `portions`. Medir o tamanho: hoje são ~575 itens e o alvo é ≤ 900. O payload deve ficar **< 120 KB gzip**; se passar disso, paginar ou cortar campos.
- `core.js` (busca): casar também pelos apelidos. Adicionar tolerância a **1 erro de digitação** só para palavras com ≥ 5 letras (Damerau-Levenshtein ≤ 1), com ranking abaixo do casamento exato. Sem dependência nova.
- UI: ao escolher um alimento com porções, mostrar os chips de porção ("1 unid. 50 g", "1 colher 15 g") além do campo em gramas.

### 2.4 Pronto quando

- Migração v5 → v6 testada com banco cheio, com idempotência e sem perda (inclui os bancos de luan/breno/vitor copiados de um backup, **localmente**).
- `ruff`, `ruff format --check`, `ty`, `pytest` e `npm run check && npm test` verdes.
- Testes novos: carga do Shape BR sem duplicar TACO, busca por apelido e com erro de digitação, refeição grava fibra e snapshot, refeições antigas continuam lidas e totalizadas igual a antes.

## 3. PR 1B — Foto do prato com IA

### 3.1 Fluxo do usuário

1. Na aba Refeição: botão **"Foto do prato"** ao lado do microfone (só aparece com `capabilities.features.photoMeal` e online).
2. `<input type="file" accept="image/*" capture="environment">`: abre a câmera no celular ou a galeria.
3. O cliente reduz a imagem (lado maior 1024 px, JPEG qualidade ~0,7, alvo ≤ 300 KB; recusa acima de 600 KB) e **remove o EXIF** ao redesenhar no canvas (some a localização).
4. Shaping em estado "pensando" com "Olhando seu prato…", e botão para cancelar (`AbortController`).
5. A resposta preenche **"No prato"** com cada item editável (nome, gramas, chips de porção) e o selo **"Estimado pela foto — confira as quantidades"**. Itens com confiança baixa aparecem destacados.
6. **Nunca grava sozinho.** O usuário revisa e toca em "Salvar", que usa o `POST /api/meals` de sempre com `source: "photo"`.

### 3.2 API

`POST /api/meals/photo-draft`
- Autenticação: **só sessão web** (cookie). PAT → `403 pat_forbidden`, igual à voz.
- Body: `image/jpeg` ou `image/webp` direto no corpo (sem multipart, sem dependência nova), com limite próprio de **600 KB** (`PHOTO_MAX_BYTES`), leitura com tempo limite de 15 s e verificação dos bytes mágicos (JPEG/WebP). Qualquer outra coisa → `415`.
- Campo opcional na query, `hint` (≤ 200 caracteres): texto do usuário, por exemplo "arroz integral".
- Limites: **5/min e 30/dia por usuário**, usando o mesmo limitador da voz (com bucket próprio `photo`) e entrando na concorrência global de 4.
- Tempo limite do modelo: 25 s → `504` com mensagem amigável.
- Resposta `200`:
  ```json
  {"items":[{"name":"Arroz branco cozido","foodId":"t12","grams":150,"confidence":"high"},
            {"name":"Feijão carioca cozido","foodId":"t34","grams":100,"confidence":"medium"},
            {"name":"Molho desconhecido","foodId":null,"grams":30,"confidence":"low"}],
   "totals":{"kcal":0,"protein_g":0,"carbs_g":0,"fat_g":0,"fiber_g":0},
   "note":"Não dá para ver o óleo usado no preparo."}
  ```
  - O servidor **valida cada `foodId`** contra o catálogo (`t`, `c`, `s`) e calcula macros e totais **ele mesmo** a partir da tabela. A IA não informa calorias.
  - Item sem `foodId` válido: o servidor tenta casar pelo nome (mesmo casamento por tokens de `voice_parser.load_food_context`); se não casar, o item volta com macros 0 e `confidence: "low"` para o usuário escolher.
  - Máximo de 12 itens; gramas entre 1 e 1500; o restante é descartado.
- `Cache-Control: no-store` em todas as respostas.

### 3.3 Prompt e modelo

- Modelo: **o mesmo `LLM_MODEL` Gemini Flash multimodal via LiteLLM** (`image_url` com data URI base64), com `LLM_FALLBACK_MODEL` como reserva. Nova variável opcional `PHOTO_MODEL` (padrão: `LLM_MODEL`). Não precisa de chave nova nem de serviço novo.
- Contexto enviado: a lista enxuta de candidatos do catálogo (id + nome), filtrada pelo `hint` e por uma lista fixa dos ~120 alimentos mais comuns. Isso reaproveita o padrão `t<id>` da voz.
- Saída em JSON estrito (schema validado com Pydantic). Se a saída for inválida, uma nova tentativa; depois disso, `502`.
- Reaproveitar as regras do prompt do bot (`bot.py:144`) e acrescentar: estimar gramas pelo tamanho relativo do prato/talher, nunca inventar alimento que não aparece e informar o que não dá para ver (óleo, açúcar, molho) em `note`.

### 3.4 Privacidade e armazenamento

- **A foto não é salva**: fica só em memória durante a requisição e não vai para log, backup ou disco. Os logs registram só o tamanho, a duração e o número de itens.
- O texto da tela de consentimento, no primeiro uso, diz isso, e diz que a imagem passa pelo provedor de IA (Google Gemini) para análise.
- A refeição gravada guarda só `source: "photo"` e os itens revisados.

### 3.5 PWA

- Código novo em `apps/miniapp/src/photo-meal.js` (módulo isolado, como `voice.js`): compressão, envio, cancelamento e aplicação do rascunho por meio de uma função irmã de `applyVoiceFoodResult` (`app.js:4255`).
- Zero `innerHTML` com dados externos (mesma regra das fases 5 e 6).
- Precache do módulo no `sw.js` e incremento da versão do cache.
- Offline: botão desativado com a dica "Precisa de internet". A fila offline (#85) **não** guarda fotos.
- Telegram Mini App: sem o botão (a flag vem só do backend standalone); o bot continua com o fluxo próprio.

### 3.6 Capabilities

`features.photoMeal = true` só quando `SHAPE_BACKEND=sqlite` **e** o modelo estiver configurado. `features.foodPortions = true` vem do PR 1A.

### 3.7 Pronto quando

- Testes de backend com o modelo **simulado** (nenhuma chamada real no CI): limites de tamanho e tipo, PAT bloqueado, limite por minuto e por dia, tempo limite, JSON inválido, `foodId` falso ou de outro usuário rejeitado, totais calculados pelo servidor, nenhum byte da imagem em log.
- Testes do miniapp: compressão (mock de canvas), cancelamento, rascunho aplicado sem apagar itens já digitados, flag desligada esconde o botão, offline desativa.
- Teste manual no celular (iOS Safari PWA e Android Chrome PWA) com 5 pratos reais. A meta de aceitação é a soma estimada de kcal ficar a ±25% de uma pesagem feita na balança em pelo menos 3 dos 5 pratos. Esse critério vai ser medido, não garantido.

## 4. PR 1C — Código de barras (depois)

- `BarcodeDetector` nativo onde houver (Chrome Android). No iOS, digitar o número. Sem biblioteca nova no primeiro momento.
- Consulta pelo servidor ao Open Food Facts (ODbL, com `User-Agent` genérico obrigatório e cache local por código de barras, respeitando o limite deles).
- O resultado vira "Meu alimento" do usuário (`user_foods`), com o rótulo como fonte.

## 5. Custos e riscos

- **Custo de IA:** uma foto de 1024 px fica na casa de centenas de tokens de entrada no Gemini Flash, ou seja, frações de centavo por foto. Com o limite de 30/dia por usuário, o pior caso é pequeno, mas **usa a mesma cota paga do `LLM_API_KEY`** (decisão D1).
- **Precisão:** estimar gramas pela foto é o ponto fraco de qualquer app. Por isso o fluxo é sempre "rascunho revisável" e a IA nunca calcula calorias.
- **Tamanho do catálogo:** monitorar o payload do `/api/catalog` (o limite está no item 2.3).
- **Licença:** TBCA fica de fora até os termos estarem confirmados.

## 6. Delegação proposta

| Etapa | Quem | Saída |
|---|---|---|
| PR 1A | Gemini 4 Neon (`medium`), worktree `gemini/dieta-base-ampliada` a partir de `origin/main` | Commit local, sem push |
| Revisão 1A | Claude Sonnet 5.5 (`low`), só leitura, sobre o diff | Lista de achados; correções feitas no mesmo filho |
| PR 1B | Gemini 4 Neon (`medium`), worktree `gemini/foto-do-prato`, depois do merge de 1A | Commit local, sem push |
| Revisão 1B | Claude Sonnet 5.5 (`low`) | Idem |

Push, PR, merge, deploy e remoção de worktree: só com aprovação explícita do Luan, em cada etapa.

## 7. Decisões para o Luan

- **D1 — Modelo da foto:** usar o mesmo Gemini Flash e a mesma chave `LLM_API_KEY` da voz? (Recomendado: sim, sem serviço novo.)
- **D2 — Guardar a foto?** Recomendado: **não guardar** (privacidade e zero armazenamento). As fotos de progresso (Bloco 3) terão armazenamento próprio, separado.
- **D3 — TBCA:** ficar com TACO + USDA (CC0) + lista Shape BR agora e pedir autorização à TBCA/FoRC por e-mail antes de qualquer importação em lote? (Recomendado: sim.)
- **D4 — Ordem:** 1A sozinho primeiro (vai para produção sem IA), depois 1B? (Recomendado: sim.)
