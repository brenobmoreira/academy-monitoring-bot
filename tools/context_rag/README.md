# Busca local de contexto do Shape

O piloto oferece `buscar_contexto(consulta, projeto, tipos)` pelo terminal e pelo MCP local. A busca abre o índice SQLite em modo somente leitura e ordena os trechos com FTS5/BM25. A resposta traz título, seção, trecho, fonte, link, revisão, data da fonte e data de indexação. `tipos` é opcional e aceita `documentacao` ou `fixture` no catálogo atual.

## Rodar a partir da raiz da cópia de trabalho

Use um Python local com SQLite 3.42 ou superior e FTS5. O piloto usa apenas a biblioteca padrão. Defina `$banco` para um arquivo novo em uma pasta local sua, fora do Git.

```powershell
python -I -B -X utf8 tools/context_rag/context_rag.py indexar --catalogo context-rag.sources.json --banco $banco --cliente antigravity-shape --projeto shape
python -I -B -X utf8 tools/context_rag/context_rag.py buscar --catalogo context-rag.sources.json --banco $banco --cliente antigravity-shape --projeto shape --tipo documentacao --consulta 'instalação offline service worker'
python -B -X utf8 -m unittest discover -s tools/context_rag -v
python -I -B -X utf8 tools/context_rag/smoke_config.py .agents/mcp_config.json
```

O teste da configuração usa os caminhos e argumentos que o Antigravity recebe. Ele inicializa o subprocesso, lista a ferramenta e faz consultas permitidas e negadas sem usar modelo. Rode-o na cópia local que contém a configuração do Antigravity. O arquivo local está em `.agents/mcp_config.json`, com caminhos absolutos para o Python, o programa, o catálogo e o banco. Se o projeto for movido, esses caminhos precisam acompanhar a mudança.

## Fontes e acesso

- `context-rag.sources.json` contém uma seção da documentação versionada de instalação do Shape para o Antigravity local. `context-rag.fixtures.json` contém exclusivamente exemplos fictícios para ensaios dos demais conectores. O texto de blocos de código cercados por crases ou tils fica fora dos trechos.
- O catálogo vincula cada fonte ao hash do Markdown normalizado, à revisão e ao projeto. Uma fonte que some, muda de hash ou precisa de nova indexação aparece como indisponível. `parcial` indica que alguma fonte selecionada ficou indisponível e outras foram consultadas. `sem_dados` indica ausência de trechos para o filtro e a busca. `sem_permissao` devolve zero trechos e zero referências do outro projeto.
- Cada banco FTS5 tem um único par cliente/projeto e só contém as fontes permitidas para esse par. O ranking usa as estatísticas desse banco. Permissões e disponibilidades são relidas antes de consultar. `indice_desatualizado` suspende a busca até a reindexação quando ainda há trechos que precisam sair do banco. `indexar` remove trechos revogados ou indisponíveis na mesma transação, mesmo se outra fonte estiver fora do ar. Com fontes válidas restantes, a busca volta com `parcial` e identifica a cobertura que falta.
- Use somente com a conta Windows e o lançador local confiáveis. O vínculo do banco recusa a troca simples de `--cliente`, mas a mesma conta Windows pode trocar todos os caminhos de inicialização ou abrir os arquivos diretamente. Antes de atender identidades mutuamente não confiáveis, o serviço deverá validar uma identidade independente dos argumentos, executar sob conta dedicada e proteger catálogos e bancos com permissões do sistema. Os arquivos locais de teste não constituem uma fronteira entre contas.
- Os trechos são evidência. A ferramenta só consulta e devolve texto. Qualquer decisão atual, aprovação, pedido ou execução continua na fonte oficial. O piloto não monitora quais documentos já foram copiados por clientes, resolve conflitos editoriais ou mede a precisão em perguntas reais.

## Fontes reais (catálogo privado)

`gerar_catalogo.py` monta um catálogo com `README.md`, `docs/**/*.md` (menos o índice `docs/README.md`) e as notas do vault informadas em `--nota`. Ele grava o catálogo e um índice por cliente (`real-<identidade>.sqlite3`) numa pasta fora do repositório e do vault. Nada disso entra no Git.

```powershell
python -X utf8 tools/context_rag/gerar_catalogo.py --vault <vault> --nota "<pasta/Nota.md>" --pasta <pasta-privada>
```

- Antes de gravar, cada arquivo passa por uma triagem de e-mail, chave, token, senha atribuída, IP público e telefone. Um achado interrompe a geração inteira. A triagem é por padrões e não substitui a leitura de quem aprova a fonte.
- Documento do repositório com alteração sem commit é recusado. A revisão é o commit; o link aponta para o GitHub quando o commit está em `origin/main`. Nota do vault usa o hash como revisão e o campo `updated` como data.
- Quando uma fonte muda, a busca devolve `indice_desatualizado`, sem trechos, até o comando acima rodar de novo. Assim, texto novo só é servido depois da triagem. Não há rotina: a atualização é manual.
- `client_config.py` aceita `--catalogo <pasta-privada>/context-rag.real.json` junto do `--banco` correspondente.

## Matriz de execução em 10/12/2026

| Cliente | Status | Evidência ou motivo | Próximo passo |
| --- | --- | --- | --- |
| Terminal local | Verificado | O comando exato do Antigravity encontra a fonte Shape com citação e devolve duas recusas. Os 21 testes incluem isolamento, revogação, configuração e a fronteira autenticada com dados fictícios. | Montar as 20 perguntas do recorte Shape antes de medir ganho. |
| Codex | Verificado, sem turno de modelo | App Server nativo em diretório e perfil descartáveis. `mcpServerStatus/list` mostrou só `shape-contexto`. A busca retornou trecho e link da fixture, e o outro projeto foi recusado. | Se for preciso ver a experiência de chat, repetir pela interface num projeto confiável. |
| Claude Code | Verificado | Só `shape-contexto` foi aprovado em `rag-shape-local/claude-native`, e a confiança foi aceita apenas para essa pasta. `claude mcp list` mostrou `Connected`. Uma sessão sem interface citou trecho, link, revisão `fixture-v1` e data `2026-12-10`, e recebeu `sem_permissao` em `outro-ficticio`. | Nenhum para a fixture. Fonte real exige OK próprio. |
| T3 | Verificado, só com fixtures | Servidor isolado em loopback (`rag-shape-local/t3-native`) e um turno com o provedor Claude da assinatura (`claude-haiku-5-5`). Os registros mostram a descoberta da ferramenta, a citação em `shape` e `sem_permissao` em `outro-ficticio`. O servidor de teste foi encerrado. | Ressalva: a sessão do provedor carregou os conectores globais do usuário e rodou em `full-access`. O isolamento vale para a instância T3 e o MCP do projeto, não para a sessão do provedor. |
| OpenBot no PC | **Pendente** (perfil de fixture em teste) | O conector `shape-contexto` foi ligado no OpenBot em 10/12 com o perfil `restrito`, que nega tudo: a equipe recebeu `sem_permissao` em `outro-ficticio` e também em `shape`. O perfil `openbot-shape` lê só `shape-fixture` e passou nos testes por subprocesso. Falta atualizar o cadastro e repetir a consulta no OpenBot. | Atualizar o cadastro com o banco `openbot-shape.sqlite3` e conferir citação em `shape` e recusa em `outro-ficticio`. O conector ativo vale para os agentes escolhidos em `Marketplace → Apps`, por padrão todos. |
| Antigravity App / Neon | **Pendente** | Cota do modelo esgotada até cerca de 12/12 às 21h20 BRT (estimativa do app). Com o projeto aberto, `Plugins → Installed → MCP Servers` não mostrou `shape-contexto`. A configuração do projeto passou de novo no teste de subprocesso em 10/12. | Roteiro de 1 minuto abaixo. |
| OpenBot VPS | Pendente | Nenhuma instalação. Fora deste corte. | Índice próprio após autorização explícita das fontes, com teste de negação de acesso ao PC. |
| ChatGPT e outros clientes | Pendente | Sem instalação ou teste. | Reusar briefing referenciado pela ponte. Um MCP remoto requer outra etapa de autenticação e autorização. |

## Roteiro de 1 minuto no Antigravity (primeiro turno com o Neon)

1. Abra o Antigravity e selecione o projeto `wt-rag-shape`. Inicie uma conversa nova, sem trocar o modelo.
2. Cole o prompt:

> Teste do conector. Use somente a ferramenta MCP `buscar_contexto` do servidor `shape-contexto`. Não leia arquivos, não rode comandos e não pesquise na web. 1) Busque `instalação offline service worker` no projeto `shape`, tipo `documentacao`, e responda com o status, um trecho, o link, a revisão e a data da fonte. 2) Busque `offline` no projeto `outro-ficticio` e mostre o status devolvido, sem inventar conteúdo. Se a ferramenta não existir, responda apenas `FERRAMENTA INDISPONÍVEL`.

3. Se o app pedir permissão, aprove só `buscar_contexto`.
4. **Descoberta:** a conversa precisa mostrar duas chamadas de `buscar_contexto`. Resposta sem chamada visível não conta.
5. **Consulta:** status `ok`, seção `Instalação do Shape individual`, revisão `d9824edef2081b9c7415fa0a63686a0f97bc654d`, data `2026-12-10` e [este link](https://github.com/brenobmoreira/academy-monitoring-bot/blob/d9824edef2081b9c7415fa0a63686a0f97bc654d/docs/shape-standalone.md#instala%C3%A7%C3%A3o-do-shape-individual). É a única fonte real do piloto, uma seção de documentação versionada.
6. **Recusa:** status `sem_permissao`, sem trecho nem link.
7. **Se aparecer `FERRAMENTA INDISPONÍVEL`:** pare, não edite configurações e avise o Franky. Para separar o problema do app do problema do conector, rode na raiz de `wt-rag-shape`: `python -I -B -X utf8 tools/context_rag/smoke_config.py .agents/mcp_config.json`. Saída com `"shape": "ok"` e `"outro_projeto": "sem_permissao"` indica conector íntegro.

O App reabriu sem atualizar modelo ou permissões. A configuração global não foi editada. `.agents/mcp_config.json` era inexistente antes da configuração, então não havia conteúdo anterior para copiar. O conector é iniciado pelo cliente, sem servidor de rede ou rotina em segundo plano.

Depois da revisão, o arquivo local apontou para um banco novo, exclusivo do par `antigravity-shape`/`shape`. A versão anterior do JSON foi copiada para `mcp-config-antigravity-antes-escopo.json` na pasta privada do piloto. O banco legado ficou fora do conector e o código recusa abri-lo como índice válido. Restaure configurações apenas com bancos da mesma versão e do mesmo escopo.

Na reabertura sem enviar mensagem, o App manteve o projeto registrado e permitiu selecioná-lo. A verificação do cache `mcp/shape-contexto/buscar_contexto.json` não encontrou o esquema. Isso mantém a descoberta nativa pendente junto com a primeira consulta via Neon. O teste pelo arquivo de configuração confirma o processo local e o protocolo, sem exercitar a descoberta pelo App.

Na seção **Models & Usage**, atualizada em 10/12 por volta de 15h20 BRT, o Antigravity indicou que a cota semanal do Gemini estava esgotada e estimou renovação em 2 dias e 6 horas. Isso aponta para a noite de 12/12, perto de 21h20 BRT. A leitura é uma estimativa do app. O alvo de 12/12 às 23h59 BRT está atendido para o piloto e as configurações locais. A confirmação do App e do Neon pode passar do prazo se a cota não voltar a tempo ou se o App não descobrir o conector no primeiro turno.

No repositório Shape, `npm test` terminou com 1.237 testes aprovados e 1 pulado. `npm run check`, o empacotamento em pasta temporária, Ruff e `ty` passaram na primeira entrega. A política de execução do Windows bloqueou o Python do ambiente virtual existente, então a suíte `pytest` do backend ficou pendente. A suíte de 21 testes do piloto passou com o Python instalado no sistema.

## Serviço autenticado em desenvolvimento

`service.py` oferece um protótipo HTTP de busca. Uma credencial aleatória de 32 bytes é validada pelo hash registrado no serviço. Só o serviço resolve a identidade e decide quais arquivos usar. A requisição aceita `consulta`, `projeto` e `tipos`. Sem credencial válida, responde 401. Com credencial válida para outro escopo, responde 403 sem resultados. O piloto via MCP local continua usando o lançador confiável do Windows.

Os testes usam contas lógicas fictícias e catálogos, índices e arquivos Markdown separados. O teste HTTP abre uma porta temporária em loopback e fecha ao terminar. Ele confirma 200 com citação, 401 sem credencial, 403 fora do escopo e desabilita o cache da resposta. O teste direto do adaptador confirma que 401 precede qualquer leitura do corpo. Em implantação, o servidor HTTP precisa descartar com limites ou fechar adequadamente conexões com corpos recusados. Os testes também recusam campos de identidade e caminhos no pedido e um caminho de configuração que aponte para fora da raiz.

Antes da ativação real:

1. Autorizar conta dedicada sem privilégios administrativos e raiz de dados fora dos projetos dos clientes. Definir permissões de arquivos e pastas, incluindo fonte Markdown, catálogo, banco, cópias, diretório pai e arquivos auxiliares do SQLite. Dar leitura ao processo de consulta e escrita ao indexador de confiança. Proibir acesso direto pelas contas clientes. Para domínios administrativamente separados, provisionar raízes e contas dedicadas a cada fronteira.
2. Validar permissões do Windows pela identidade efetiva. Com a conta do serviço, comprovar leitura autorizada. Com cada conta cliente, comprovar que abrir, substituir e listar esses arquivos falha. Rodar essa inspeção com dados fictícios após autorização. Aqui os processos de teste rodaram sob a mesma conta Windows, então as permissões do sistema entre contas continuam sem prova.
3. Definir o transporte autenticado do MCP com TLS ou um canal local protegido. Provisionar credenciais pelo cofre, validar rotação e revogação, e manter cabeçalhos fora de logs e cache. O adaptador HTTP de desenvolvimento expõe apenas a busca JSON. A integração desse serviço com os clientes MCP, a proteção do endpoint e a distribuição segura de credenciais seguem para o próximo corte.

```powershell
python -B -X utf8 -m unittest discover -s tools/context_rag
python -B -X utf8 tools/context_rag/smoke_codex.py $bancoCodex
python -I -B -X utf8 tools/context_rag/smoke_config.py .agents/mcp_config.json
```

O teste do Codex cria um diretório vazio e um perfil temporário para o subprocesso. Ele exige um único servidor, `shape-contexto`, e uma única ferramenta, `buscar_contexto`. Uma regressão confirma a rejeição de outra ferramenta anunciada pelo próprio servidor. Os diretórios temporários são descartados no fim do teste.

O diff v2 permanece a referência aprovada para o piloto da conta confiável. O diff v3 adiciona o protótipo. A v4 incorpora as ressalvas sobre o perfil descartável do Codex e a ordem de autenticação HTTP. A v5 verifica a lista exata de ferramentas e está no commit local `1c78281`. O banco oficial foi consultado pelo subprocesso configurado, enquanto a consulta nativa do Antigravity ao banco oficial e a verificação do arquivo legado continuam pendentes.

## Preparar configurações sem ativar nenhum cliente

Os comandos emitem uma configuração no terminal. Use o caminho absoluto de cada banco de teste. Cada linha de `$bancos` relaciona o formato ao identificador usado em `indexar`. No T3, substitua `$projetoT3` pelo ID real do projeto de teste, antes de aplicar a configuração.

```powershell
$bancos = @{ claude = 'claude-shape'; codex = 'codex-shape'; t3 = 't3-shape'; 'openbot-pc' = 'openbot-shape' }
foreach ($cliente in $bancos.Keys) {
    $identidade = $bancos[$cliente]
    $indice = Join-Path $pastaLocal "$identidade.sqlite3"
    python -I -B -X utf8 tools/context_rag/context_rag.py indexar --catalogo context-rag.fixtures.json --banco $indice --cliente $identidade --projeto shape
    if ($LASTEXITCODE -ne 0) { break }
    $escopo = if ($cliente -eq 't3') { @('--projeto-t3', $projetoT3) } else { @() }
    python -I -B -X utf8 tools/context_rag/client_config.py $cliente --banco $indice @escopo
}
python -I -B -X utf8 tools/context_rag/client_config.py antigravity --banco $banco
```

Na instalação futura, preserve o arquivo anterior e acrescente somente a entrada `shape-contexto`. Claude usa `.mcp.json` na raiz do projeto. Codex usa `.codex/config.toml` no projeto confiável. Antigravity usa `.agents/mcp_config.json`. T3 usa a entrada de projeto em `projectSettingsOverrides` da configuração de ferramentas. OpenBot PC usa a prévia desativada para cadastro controlado, somente após delimitar os agentes autorizados. Os adaptadores de Claude, Codex e T3 retornam a fixture para `tipos: ["fixture"]`; a busca por `documentacao` não devolve fonte real.

Para OpenBot VPS, o próximo passo é aprovar o conjunto de fontes para aquele host e provisionar uma conta local exclusiva, com catálogo e banco hospedados e protegidos lá, além da atribuição do conector a um perfil de teste. O piloto atual é limitado a `pc-teste`. O gerador recusa configurações para VPS e não usa o banco do PC como fonte remota. A ponte atual continua disponível onde a integração direta estiver pendente.

## Próximos testes locais por cliente

- **Claude Code e T3.** Verificados com a fixture em 10/12 (ver matriz). Para repetir o T3, suba a instância isolada com `t3 serve --base-dir rag-shape-local/t3-native` em loopback, rode um turno no projeto `Shape RAG (fixture)` e encerre o processo ao terminar, conferindo que a porta fechou.
- **OpenBot PC.** Indexe `shape` com `--cliente openbot-shape` num banco próprio e gere o cadastro com `client_config.py openbot-pc --banco $bancoOpenbot`. A saída vem com `enabled: false`. Por padrão um conector ativado vale para todos os agentes, então siga esta ordem: cadastre desativado; em `Marketplace → Apps`, escolha um único agente de teste e confirme que a escolha persiste; só então ative. Se o app não permitir essa confirmação com o conector desativado, mantenha-o desativado. Depois, em um turno novo, confirme a citação da fixture em `shape` e `sem_permissao` em `outro-ficticio`.

[Descoberta por projeto no Antigravity](https://antigravity.google/docs/customization-discovery/) · [Configuração MCP do Antigravity](https://antigravity.google/docs/mcp/) · [Codex App Server](https://developers.openai.com/codex/app-server/) · [Configuração do Codex](https://developers.openai.com/codex/mcp) · [MCP no Claude Code](https://code.claude.com/docs/en/mcp) · [Ferramentas do T3](https://t3.codes/docs/tools#per-project)
