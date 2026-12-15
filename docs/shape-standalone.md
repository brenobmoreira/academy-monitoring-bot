# Instalação do Shape individual

Prepare o pacote com Node 22 a partir da raiz do repositório:

```sh
node scripts/stage-shape.mjs /srv/shape/releases/piloto-01
```

O diretório pai precisa existir. O comando exige um diretório de destino novo e monta o HTML, os scripts públicos, o CSS, os ícones, o manifest e o service worker. Publique o diretório preparado como uma unidade e aponte `/srv/shape/current` para ele. A cada atualização, prepare outro diretório e troque o apontador atomicamente.

O empacotamento lê também `services/agent/src/agent/data/exercises.shape-br.json`. Mantenha esse arquivo na árvore de origem. O pacote individual inclui os nomes, apelidos, grupos musculares e equipamentos públicos em `exercise-guides.js`, com verificação de integridade pelo service worker. Os exercícios pessoais continuam na conta. Os guias usam o nome completo ou um apelido exato e não alteram o nome salvo no histórico.

Para testar os guias, use o pacote gerado. O HTML de desenvolvimento e o Telegram não carregam esse módulo. **Ver músculos** e **Ver execução** abrem o mapa de frente e costas. O laranja forte indica o grupo principal e o claro indica os auxiliares. A legenda identifica cada grupo por nome. Quando há ilustração, duas posições em tons neutros e três passos explicam a execução. As figuras são esquemas originais. As referências de movimento incluem a [coleção da Mayo Clinic](https://www.mayoclinic.org/healthy-lifestyle/fitness/in-depth/strength-training/art-20046031) e a [biblioteca da ACE](https://www.acefitness.org/resources/everyone/exercise-library/317/romanian-deadlift/).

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

## Acesso e avisos no aparelho

O login SQLite mantém o padrão de 8 horas. Em aparelho pessoal, marque **Manter conectado por 7 dias neste aparelho** para uma sessão de 7 dias corridos. O prazo vale para o cookie e o token no servidor, sem renovação automática. A senha não fica armazenada pelo Shape. Sair com internet revoga a sessão. Sair sem internet bloqueia o acesso local enquanto a sessão no servidor pode continuar válida. Trocar a senha revoga as sessões anteriores e inicia uma sessão de 8 horas.

A opção depende de `features.rememberLogin` em `GET /api/capabilities`. Apenas o login SQLite aceita o booleano opcional `remember` em `POST /api/session`. Atualize a API antes da PWA. Ocultar a opção em uma versão anterior não encurta tokens já emitidos.

### Avisos do sistema e Web Push

Durante o descanso, toque em **Avisos** para solicitar permissão. A preferência vale para a conta no aparelho. Na PWA do iPhone, use o Shape instalado na Tela de Início. O relógio e o alerta interno funcionam sem permissão. O aviso genérico omite conta, carga e exercício. A opção **Som no app** controla o som interno. O som externo também depende do aparelho.

- **PWA com a página viva** usa o service worker para o aviso local. O navegador pode suspender a página. O ajuste **Tela** ajuda a mantê-la ativa quando disponível.
- **Fora do app** é uma segunda escolha, opcional. Aparece com navegador compatível e servidor configurado. Só então o navegador encaminha o endereço da assinatura, a chave pública e o segredo de autenticação da assinatura, a duração e um identificador aleatório para `/api/rest/reminder`. O endereço e as chaves nunca devem ir para URLs da API do Shape nem para logs. O provedor do navegador entrega a mensagem cifrada. O servidor não persiste a assinatura.
- **Aplicativos nativos** usam a ponte local e a autorização do sistema em lugar do Web Push. Android usa alarmes inexatos, descarta atrasos acima de 40 segundos e evita duplicar o aviso com o treino visível. O iOS substitui o aviso pendente e solicita um banner discreto quando a aba Atividade está em primeiro plano. Confira os roteiros de [Android](../apps/android/README.md) e [iOS](../apps/ios/README.md).

O envio remoto vem desligado. Para uma futura homologação autorizada, configure somente no ambiente do serviço `SHAPE_VAPID_PUBLIC_KEY` (ponto P-256 não comprimido, 65 bytes), `SHAPE_VAPID_PRIVATE_KEY` (escalar de 32 bytes), ambos em base64url sem preenchimento, e `SHAPE_VAPID_SUBJECT` (contato mailto ou origem HTTPS). A chave privada fica fora do Git e da PWA. A API só anuncia a chave pública se a configuração for válida. O servidor aceita apenas os destinos previstos de Apple, Google e Mozilla. Teste a rotação com nova inscrição e revogação.

Use **um processo ASGI** para a entrega em memória. Um novo pedido substitui o anterior para a mesma sessão. A duração máxima é de 900 segundos. O limite de agendamentos é 12 por sessão e 240 por instância por minuto, com até 128 pendentes. A entrega tem validade curta, sem repetição após falha. Pular, desligar em outra aba ou sair tenta cancelar o pedido pelo identificador. Não há garantia de entrega ou de recolhimento de uma mensagem já transmitida. Perda de rede ou reinício do processo pode interromper a entrega. Um push obsoleto gera apenas uma atualização genérica e silenciosa, pois o [WebKit exige avisos visíveis](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers).

## Biblioteca, alimentação e acompanhamento

A biblioteca da PWA inclui **345 guias próprios**, com instruções em português, busca e filtros de equipamento e músculo. Em 74 famílias, o guia permite comparar variações sem trocar o exercício em andamento. A miniatura abre o guia. A ação de adicionar permanece separada. Ao voltar à busca, é possível conferir o equipamento antes de incluir a variação. Se houver duas grafias salvas para a mesma variação, escolha qual consultar. O histórico e os recordes continuam separados por conta e nome salvo.

O pacote mantém os guias, as demonstrações disponíveis e o mapa anatômico utilizáveis sem rede. O mapa giratório é opcional e há uma representação estática. O histórico pessoal é consultado sob demanda e fica fora do cache público. Veja [método e limites da comparação com o Hevy](shape-comparacao-hevy.md).

As funções a seguir exigem o backend SQLite e o recurso correspondente em `GET /api/capabilities`.

- `foodTools` permite digitar ou ler o código de um rótulo na conta. A câmera é opcional e a imagem fica no aparelho. O leitor local cobre EAN-8 e EAN-13, incluindo UPC-A com zero à esquerda. Para entrada manual use 8, 12, 13 ou 14 dígitos com dígito verificador válido. O servidor guarda o GTIN em 14 dígitos por conta. Um produto desconhecido precisa de cadastro. Não há consulta automática a uma base comercial. Desvincule o código anterior antes de substituí-lo.
- Receitas guardam as quantidades do lote, o rendimento de 1 a 100 porções inteiras e os cinco totais nutricionais. Pode-se consumir uma fração de porção. Alterar um rótulo não recalcula refeições passadas. A receita usa os valores guardados até nova confirmação do editor. Combos antigos sem rendimento continuam disponíveis. Trocar um nome durante a edição fica bloqueado. O campo opcional `expectedId` protege o cadastro com nome repetido e a edição por ID incorreto.
- `shapingWeek` oferece **Como foi minha semana?** no Shaping. A API `GET /api/shaping/week` retorna indicadores diários para os últimos 14 dias da conta. O app compara os dois períodos de sete dias, separa registros parciais e usa a semana civil para a meta. O foco só é salvo no aparelho se a pessoa escolher lembrar. Importações e treinos desfeitos ficam fora.
- Nos desafios, o participante pode conferir uma prévia e compartilhar apenas seu próprio progresso por um gesto separado. O texto gerado omite nomes, liga, datas exatas e convites.
- `pilotManagement` mantém disponível **Meu perfil → Permissões e pesquisa** inclusive para retirar consentimento. Novas inscrições e coleta de respostas ficam desligadas por padrão. `SHAPE_COACH_PROFESSIONALS` recebe um objeto JSON de identificadores internos de conta (32 dígitos hexadecimais minúsculos) para uma única área por conta, `training` ou `nutrition`. Uma configuração inválida fecha as inscrições. `SHAPE_PILOT_PRICE_CENTS` aceita preço inteiro de 1 a 999999 centavos para uma pergunta voluntária, sem assinatura nem cobrança. Consulte o [roteiro de consentimento e medição](shape-piloto.md). Os códigos de acompanhamento e os identificadores de vínculos vão no corpo das requisições autenticadas. Mantenha-os fora de logs, URLs e capturas.

### Ensaio e reversão do SQLite v15

1. Em cópia isolada e autorizada, conferir a origem e a integridade do backup, as chaves estrangeiras e a versão do esquema. Conferir também as fotos associadas quando ativas. Registrar o pacote, a API, o ambiente e o caminho de retorno. Nunca testar no banco ativo.
2. A API nova usa as dependências fixadas no lock. Instalar a API antes da PWA, em janela sem gravações e só após aprovação de publicação. A abertura do banco aplica v14 (código em alimento, fibra e rendimento em favorito, índice por conta) e v15 (convites, vínculos, relatos e pesquisa). A migração é aditiva. Conferir `PRAGMA user_version` igual a 15, `PRAGMA integrity_check` igual a `ok` e `PRAGMA foreign_key_check` vazio. Reabrir e comparar registros anteriores, incluindo favoritos sem rendimento.
3. Com contas fictícias, conferir login, ambos os catálogos, mudança de conta, rótulos, porções, resumo semanal e fila offline. Ensaiar autorização e revogação com configurações restritas ao ensaio. Sem configuração de VAPID, profissionais ou preço, confirmar que não há ativação. Verificar câmera e microfone nos cabeçalhos do servidor e nos clientes antes de liberar. Os testes de API e Chrome locais não validam esses cabeçalhos em produção.
4. Em caso de falha, pausar as opções novas e manter a API compatível com o banco v15 e com as filas. A troca do pacote web só é segura após conferir rascunhos, treinos e refeições pendentes, inclusive receitas desconhecidas do cliente anterior. Garantir acesso à revogação. Se faltar um pacote compatível, corrigir o cliente atual. Preservar o banco e as fotos posteriores à migração. Restaurar backup anterior exige parar escritas, guardar uma cópia do estado atual e reconciliar registros posteriores e retiradas de consentimento antes de reabrir. Não reduzir manualmente a versão do esquema.

## Séries flexíveis no treino individual

A API SQLite envia `workoutLimits` no catálogo inicial e no catálogo com nutrição. O app guarda esses limites junto com a ficha para poder reabrir o treino sem conexão. Cada sessão aceita até 30 exercícios, cada exercício aceita até 20 séries de trabalho e o envio do treino aceita até 64 KiB. O aquecimento e a série de preparação continuam separados. O Telegram e a planilha conservam os limites anteriores de 15 exercícios, duas séries de trabalho e 4 KiB.

A ficha mantém uma série em edição por vez. A marca de confirmação identifica o que já foi registrado. Ao abrir uma série futura, é possível digitar valores e voltar à primeira pendência sem confirmar nada. **Repetir última** pode preencher todas as séries. Nesse caso, confira os valores mostrados antes de tocar em **Concluir exercício**. Se completar uma repetição parcial com uma nova série manual, confirme cada uma separadamente.

Com a rede indisponível e uma cópia local válida e desbloqueada, a ficha abre sem esperar o pedido do catálogo. Na reconexão, o Shape atualiza os recursos disponíveis e confere mudanças no plano. Se o cursor estiver em um campo, a troca de um plano intocado espera o fim da interação. Uma sessão retirada do plano não é enviada como se fosse a nova. O rascunho com dados permanece separado no aparelho.

Apenas navegar, reabrir a ficha ou atualizar a grafia de alimentos não deve substituir o rascunho mais recente de outra aba. Faça as alterações do mesmo treino ou refeição em uma só aba. O Shape não combina duas edições concorrentes.

Quando o catálogo informa `workoutLimits.techniques: true`, a ficha oferece três opções durante o registro.

- Em **Supersérie, descanso e mais**, vincule dois exercícios. Cada um mantém carga e repetições próprias. O atalho **Editar carga** abre o parceiro. O modo foco alterna entre eles e inicia o descanso entre rodadas. A dupla fica no rascunho e no histórico daquela sessão. Para desfazer o vínculo, escolha **Sem dupla**.
- **Até a falha** fixa o RIR em zero. Voltar para **Normal** restaura o RIR que estava preenchido antes da escolha.
- Em **RIR e drops** ou no modo foco, escolha quantos drops fazer após a série. A redução pelo seletor preserva drops preenchidos. Cada drop continua a série anterior sem descanso e conta no volume e no limite de 20 séries, sem substituir uma série prescrita. A comparação de cargas, a progressão e os recordes de força desconsideram os drops.

A sugestão de progressão usa a primeira série de trabalho registrada no Shape. Nos treinos importados, usa a série de trabalho mais pesada do dia, com preferência pela primeira em caso de empate. Essa série pode ficar fora do resumo de duas séries por força estimada que aparece em **Repetir última**. Desfazer a importação retira as séries do cálculo. Se o treino mais recente registrou dor, o Shape não sugere progressão. Um treino anterior com dor também não conta como confirmação para subir a carga em duas sessões consecutivas.

Na ficha e no modo foco, tocar na sugestão preenche a primeira série se a carga e as repetições ainda estiverem em branco. A confirmação fica com quem treina. O toque preserva o RIR preenchido e não inicia o descanso.

Em **Progresso**, toque no exercício para ver os recordes de todo o histórico. Força estimada (e1RM), maior carga e mais repetições mostram a série e a data de cada marca, com indicação de Hevy ou Strong quando importada. Séries sem carga concorrem apenas em repetições. Aquecimentos, drops e treinos desfeitos ficam de fora. Em caso de empate na carga, vence a série com mais repetições. Se as repetições empatarem, vence a maior carga. Séries idênticas mostram a data mais recente.

Quando identifica assistência ou contrapeso no nome do exercício, o Shape omite sugestões de progressão e a celebração por aumento de carga. A PWA mostra repetições no gráfico e nos recordes. O peso informado continua no histórico. A versão antiga da API pode não informar o recorde de repetições. Nesse caso, a PWA oferece o histórico sem atribuir uma marca de força ao contrapeso.

A tendência compara as três sessões mais recentes, em dias distintos, sem pular sessões incompatíveis. A última deve ter ocorrido há no máximo 21 dias e a terceira há no máximo 35. A comparação usa séries comuns de até 500 kg e 30 repetições, com RIR de referência igual nas três sessões ou ausente em todas. RIR zero ou acima de cinco, falha, drop, supersérie, assistência ou importação impedem a comparação. O histórico continua disponível mesmo sem tendência. Esses critérios não limitam o registro do treino.

Antes de atualizar a API, confira um backup do banco. A migração v13 acrescentou a coluna opcional `workout_exercises.superset_with`. As técnicas de cada série ficam em `work_json`. Os treinos anteriores continuam sem vínculo de supersérie. A versão atual do esquema é v15.

Ao publicar esta alteração, atualize primeiro a API do piloto, incluindo o módulo `agent/workout_limits.py`. Verifique os limites e a opção `techniques` nos dois catálogos com uma conta de teste antes de publicar a PWA. Sem os novos limites, o app assume os valores anteriores. Após atualizar, abra a ficha com conexão uma vez para renovar o catálogo local.

**Reversão após liberar séries flexíveis.** Mantenha a API compatível e a versão já aplicada ao banco. Só troque o apontador da PWA para um pacote já validado com séries flexíveis, técnicas e demais formatos em uso. Se não houver um pacote compatível, corrija a versão atual. Feche as abas e janelas antigas e confira a versão ativa ao reabrir. Não limpe o armazenamento dos aparelhos.

A PWA anterior ao suporte a séries flexíveis pode enviar o JSON da fila intacto, mas deixar o treino salvo como rascunho com outro identificador. Confirmá-lo de novo pode duplicar o treino. Ela também pode perder técnicas durante a edição. Se houve retorno a essa versão, confira o histórico na interface compatível antes de editar ou confirmar qualquer rascunho.

Antes da troca, ensaie com dados fictícios. Coloque na fila offline um treino de quatro séries com falha, drop e supersérie. Reabra com o pacote de reversão, reconecte e confira um único envio com o mesmo identificador e as mesmas séries, fila vazia e remoção apenas do rascunho idêntico. Um rascunho editado depois do envio deve ser preservado.

O atalho **Repetir refeição** usa uma cópia local da última refeição confirmada. O app remove essa cópia ao sair da conta, inclusive offline, ou ao detectar uma sessão expirada. Ao reabrir, também remove a cópia da conta anterior se a conta mudou ou se o catálogo offline estiver corrompido e a sessão precisar ser bloqueada. Os rascunhos e o histórico salvo permanecem disponíveis para a conta.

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

### Árvores de código na VPS OVH (o que cada deploy atualiza)

O exemplo acima é genérico. Na VPS OVH há **duas árvores Python separadas**:

| Serviço | Código | Ambiente |
|---|---|---|
| `shape-pilot` (API + PWA, `127.0.0.1:18082`) | `/opt/shape-pilot/src/agent/` | venv do pilot |
| `shape-bot` e `shape-voice` (bot do Telegram e voz) | `/opt/shape-bot/src/` | `/opt/shape-bot/.venv` (`agent.pth` aponta para `/opt/shape-bot/src`) |

- O deploy do pilot (sincronizar `services/agent/src/agent/` → `/opt/shape-pilot/src/agent/`, backup `agent.pre-<sha>`, `systemctl restart shape-pilot`) **não** atualiza o bot nem a voz. Mudanças em módulos compartilhados (`miniapp.py`, `voice_parser.py`, `auth.py`…) só chegam a eles num deploy à parte para `/opt/shape-bot/src/`.
- O frontend é servido de `/srv/shape/current` → `/srv/shape/releases/<release>` (gerado por `scripts/stage-shape.mjs`).
- Deploys feitos a partir de um checkout Windows (`core.autocrlf=true`) levam arquivos com CRLF; o Python e o systemd toleram, mas compare SHAs normalizando fim de linha, e lembre que o hash do release do frontend muda conforme a máquina que gerou o pacote.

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

## Beta fechado por convite

No modo SQLite, `features.signup` controla o cadastro e `features.rememberSignup` habilita a opção de sete dias. A troca de senha fica em **Meu perfil → Segurança**. As três opções ficam desativadas na planilha.

### 1. Gerenciar convites pela CLI

Use a mesma `SHAPE_SESSION_PEPPER` do serviço e confirme o caminho de `SHAPE_SQLITE_DB` antes de operar. O banco guarda o HMAC do código. O padrão é um resgate em até sete dias por convite novo. Os limites de convites já emitidos continuam valendo. Só use `--max-uses` e `--days` para exceções deliberadas. Mantenha um convite individual por participante no [piloto](shape-piloto.md).

```bash
# Emitir só depois de autorizar a entrada do participante. O link aparece uma vez.
python3 scripts/shape_admin.py create-invite --db /var/lib/shape-pilot/shape.sqlite3

# Conferir usos e validade. Acrescente --all para incluir os encerrados.
python3 scripts/shape_admin.py list-invites --db /var/lib/shape-pilot/shape.sqlite3

# Revogar um convite específico pelo identificador mostrado na listagem
python3 scripts/shape_admin.py revoke-invite --db /var/lib/shape-pilot/shape.sqlite3 --id <INVITE_UUID>
```

- Compartilhe o link individual apenas pelo canal privado combinado, depois da autorização. Use o fragmento `/shape/#invite=<CODE>`. O navegador não transmite o fragmento no pedido HTTP. O formato antigo com `?invite=` continua aceito, mas pode deixar o código nos logs.
- A listagem mostra um prefixo curto, o identificador e o uso. Para substituir um link perdido, revogue o anterior e gere outro. Evite dados pessoais em `--note` e códigos previsíveis.

### 2. Criar conta

- A PWA remove o código da barra de endereço e o mantém em memória para o cadastro. Ao abrir um convite com uma sessão ativa, o visitante decide se sai para criar outra conta ou continua na atual. A tela de escolha vem antes da ficha e da retomada dos envios ao carregar o app.
- A sessão dura oito horas por padrão. A opção de sete dias em aparelho pessoal envia `remember: true` em `POST /api/signup` somente se o servidor anunciar suporte. Apenas booleanos são aceitos. O servidor e o cookie aplicam o mesmo prazo. Mudar a senha inicia uma nova sessão de oito horas.
- Na saída explícita, o Shape remove o usuário sugerido. Rascunhos e envios pendentes ficam separados por conta no armazenamento local. Oriente a usar um aparelho pessoal. Verifique a sincronização antes de apagar os dados do navegador. Para uma conta desativada, combine suporte pelo canal do piloto. A mensagem de login evita confirmar se o usuário existe.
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
    (nome oficial devolvido). O rascunho de voz aceita até 30 exercícios e 20 séries de trabalho por exercício,
    com 0–600 kg, 1–200 repetições e RIR 0–10. Para salvar o treino, cada série precisa ter de 1 a 100
    repetições. Confira e ajuste os valores acima de 100 antes de confirmar.
  - `food`: `{"view", "meal", "items": [{"name", "foodId", "source": "taco" | "custom", "grams",
    "matched"}], "waterMl", "warnings"}`. `meal` só entre as refeições do app (ou `null`). Todo `foodId`
    é conferido no servidor: TACO, ou alimento próprio **do mesmo usuário** — alimento de outra conta
    vira `matched: false` com aviso. grams 1–3000, água 50–5000 ml, até 25 itens.
- Falhas: `502 parse_failed` (JSON inválido ou erro do provedor), `504 timeout`, `429 budget_exhausted`.

## Foto do prato — backend (`POST /api/meals/photo-draft`)

Só no modo `SHAPE_BACKEND=sqlite`. Usa `LLM_MODEL` (Gemini Flash multimodal via LiteLLM) e
`LLM_API_KEY`; `PHOTO_MODEL` troca só o modelo da foto (mesmo provedor de `LLM_MODEL`), e
`LLM_FALLBACK_MODEL` é a reserva apenas quando é do mesmo provedor (a foto não vai para outro
provedor). Sem `LLM_MODEL` ou chave, `features.photoMeal` fica `false`.

- Só sessão web e `Origin` do app (PAT → `403 pat_forbidden`). Corpo `image/jpeg` ou `image/webp`,
  até 600 KB (`413`), conferido pelos bytes mágicos (`415`); `?hint=` opcional de até 200 caracteres.
- Limites por usuário: 5/min e 30/dia, dentro da concorrência global de 4 da voz. Modelo: 25 s → `504`;
  saída inválida é tentada mais uma vez e depois `502`.
- A resposta é um rascunho: o servidor confere cada `foodId` e calcula os macros pela tabela. Nada é
  gravado até o usuário salvar a refeição (`source: "photo"`).
- A foto fica só em memória: não vai para disco, backup nem log (o log registra tamanho, duração e
  número de itens).

## Fotos de progresso — armazenamento privado, API e backup (PR 3A-1)

Só no modo `SHAPE_BACKEND=sqlite`. Foto do corpo é o dado mais sensível do Shape: os arquivos ficam em disco
privado, os metadados no SQLite (schema v9, tabela `progress_photos`) e **nada é servido pelo Caddy**.

### `SHAPE_PHOTOS_DIR` e permissões

```dotenv
# /etc/shape/pilot.env — sem esta variável a feature fica desligada (features.progressPhotos: false)
SHAPE_PHOTOS_DIR=/var/lib/shape-pilot/progress-photos
```

```sh
sudo install -d -o shape -g shape -m 0700 /var/lib/shape-pilot/progress-photos
```

- Caminho **absoluto**, fora de `/srv/shape/` (o Caddy serve `/srv/shape/current`) e fora da raiz do repositório.
  Na subida o serviço resolve symlinks e **recusa ligar a feature** se o caminho estiver dentro ou ao redor desses
  lugares, ou se não for gravável; o motivo aparece no log (`progress photos disabled: reason=...`) e
  `features.progressPhotos` fica `false`. Confira com `curl -sf https://<hostname-da-api>/api/capabilities`.
- Layout `<SHAPE_PHOTOS_DIR>/<user_id>/<photo_id>.jpg|webp`; diretórios `0700`, arquivos `0600`, dono `shape`.
  Os arquivos são imutáveis. **Sem criptografia em repouso** (decisão D2): quem administra a VPS consegue abri-los.
- Com `ProtectSystem=strict`, o diretório precisa estar em `ReadWritePaths=` da unidade do serviço
  (`/var/lib/shape-pilot` já está).
- Limites: 700 KB por foto, lado maior de 1600 px, 300 fotos ou 150 MB por pessoa, 30 uploads por dia por pessoa,
  recusa global (`507`) com menos de 2 GB livres.
- Os metadados (EXIF, GPS, XMP, comentários) são removidos no servidor, mesmo que o app já redesenhe a foto.
- **Não ligue o log de acesso do Caddy para `/api/progress/photos*`:** a URL do upload leva id, ângulo e data.
- Na subida o serviço apaga temporários e arquivos sem linha no banco com mais de 1 h (só nomes que ele mesmo
  cria, só em pastas de contas que existem no banco) e registra apenas a contagem.
- Desativar uma conta **não** apaga as fotos. Para apagar de verdade (arquivos e linhas, incluindo órfãos e
  temporários da pessoa):

```sh
sudo -u shape /srv/shape/app/.venv/bin/python /srv/shape/app/scripts/shape_admin.py \
  --db /var/lib/shape-pilot/shape.sqlite3 \
  purge-photos --slug <slug> --photos-dir /var/lib/shape-pilot/progress-photos --confirm
```

  O comando recusa rodar sem `--confirm` e recusa um `--photos-dir` onde a pessoa tem linhas mas nenhuma pasta
  (caminho errado). Cada arquivo que não puder ser removido mantém a sua linha, e o código de saída é `1`.
  A cópia nos backups some quando o snapshot que a referencia sai da rotação (até 7 gerações).
- Voltar para `SHAPE_BACKEND=sheet` apenas desliga a flag; os arquivos permanecem.

### Backup com `--files` (pool incremental)

```sh
/usr/bin/python3 /usr/local/lib/shape/backup-shape-pilot.py \
  /var/lib/shape-pilot/shape.sqlite3 /var/lib/shape-sqlite-backup \
  --files /var/lib/shape-pilot/progress-photos
```

Na unidade systemd, acrescente `--files ...` ao `ExecStart=` do passo "Validar backup WAL do novo banco" (o diretório
das fotos precisa estar legível: `ReadWritePaths=` ou `ReadOnlyPaths=`). **A feature só deve ir para produção com este
backup ativado e uma restauração ensaiada.**

- O snapshot do banco segue sendo o manifesto de cada geração (7 gerações). Os arquivos vão para
  `<destino>/photos-pool/<user_id>/<photo_id>.<ext>` (`0700`/`0600`): como são imutáveis, cada um é copiado uma vez.
- Cada cópia é conferida contra `bytes` e `sha256` da tabela, e o pool inteiro é reconferido a cada rodada: uma cópia
  danificada no pool é refeita a partir da origem.
- Depois de podar os snapshots, sai do pool tudo que **nenhum** dos 7 snapshots restantes referencia.
- Se um snapshot referencia uma foto que não está íntegra nem na origem nem no pool, o script **grava o snapshot do
  banco mesmo assim**, termina com erro (`1`, só contagens na mensagem) e repete o erro nas rodadas seguintes até esse
  snapshot sair da rotação. Para limpar uma linha sem arquivo, apague a foto no app (apagar tolera arquivo ausente).
  Uma foto apagada entre o snapshot e a cópia não é falha: a linha sai do snapshot.
- **Uma foto apagada some do app e do disco na hora, mas fica nos backups por até 7 gerações.**
- Tudo continua na mesma VPS: a cópia externa cifrada é uma tarefa à parte (D3).

### Restauração (banco + pool)

Ensaie em uma cópia antes de depender disto.

```sh
sudo systemctl stop shape-pilot.service
SNAP=$(ls -1 /var/lib/shape-sqlite-backup/journal-*.sqlite3 | tail -n 1)
sudo -u shape sqlite3 -readonly "$SNAP" 'PRAGMA integrity_check; PRAGMA user_version; SELECT COUNT(*) FROM progress_photos;'

# banco: troque o arquivo e remova os auxiliares WAL antigos
sudo -u shape mv /var/lib/shape-pilot/shape.sqlite3 /var/lib/shape-pilot/shape.sqlite3.broken
sudo rm -f /var/lib/shape-pilot/shape.sqlite3-wal /var/lib/shape-pilot/shape.sqlite3-shm
sudo -u shape install -m 0600 "$SNAP" /var/lib/shape-pilot/shape.sqlite3

# fotos: traga o pool inteiro para o diretório de fotos
sudo -u shape mv /var/lib/shape-pilot/progress-photos /var/lib/shape-pilot/progress-photos.broken 2>/dev/null || true
sudo -u shape cp -a /var/lib/shape-sqlite-backup/photos-pool /var/lib/shape-pilot/progress-photos
sudo chmod 0700 /var/lib/shape-pilot/progress-photos

sudo systemctl start shape-pilot.service     # a subida roda a varredura de órfãos
sudo journalctl -u shape-pilot.service -n 20 | grep 'orphan sweep'
curl -sf https://<hostname-da-api>/api/capabilities
```

- O pool guarda o que qualquer um dos 7 snapshots referencia; o que o snapshot restaurado **não** referencia é órfão
  e a varredura remove (se tiver mais de 1 h). Fotos enviadas depois do snapshot restaurado se perdem; fotos que a
  pessoa apagou depois do snapshot **voltam** (e ela pode apagar de novo).
- Confira que cada linha de `progress_photos` tem arquivo: uma linha sem arquivo responde `404` na galeria (a UI
  oferece apagar). Depois de restaurar, rode o backup uma vez; ele aponta qualquer inconsistência.
- Guarde `*.broken` até confirmar a operação normal e apague-os depois (eles contêm fotos).
