# Shape · piloto de quatro semanas com 12 pessoas

**O piloto ainda não começou.** Ninguém foi convidado e não houve coleta ou cobrança. O objetivo é saber se as pessoas conseguem registrar o primeiro treino sem ajuda e se voltam a usar o Shape por iniciativa própria. O [relatório local](../services/agent/scripts/shape_pilot_report.py) mede os dois resultados separadamente.

## 1. Consentimento e privacidade

Antes de iniciar, informe quem é responsável pelo piloto, como pedir a retirada dos dados e quais registros serão usados. Um texto possível para apresentar a proposta após autorização é o seguinte.

> Durante quatro semanas, queremos entender se você consegue registrar seus treinos sozinho e se o Shape cabe na sua rotina. A participação é voluntária e gratuita. Para a avaliação, vamos anotar as datas, a forma de registro, se o treino foi salvo ou desfeito, se houve ajuda e se você voltou por iniciativa própria. A avaliação final é opcional. Você pode sair e pedir a exclusão dos seus dados do piloto a qualquer momento. O acompanhamento profissional e a pesquisa de preço têm escolhas separadas.

Use um código aleatório por pessoa e por treino. Mantenha os CSVs e a tabela que liga os códigos às pessoas fora do repositório, separados entre si. O relatório só recebe arquivos com códigos. Não inclua nomes, contatos, pesos, cargas, fotos ou texto livre. A saída e as mensagens de erro omitem os identificadores e as linhas originais.

Se alguém retirar o consentimento, remova os registros correspondentes do piloto. Descarte a tabela de correspondência e os CSVs brutos em até 30 dias após o fechamento da quarta semana do último participante e a consolidação dos resultados. Guarde somente o resumo agregado.

## 2. Como medir o uso

Cada pessoa começa no dia zero da própria `data_inicio` local. As semanas vão dos dias 0 a 6, 7 a 13, 14 a 20 e 21 a 27, inclusive. A data de corte `--as-of` inclui o dia informado. Uma semana fica aberta do primeiro ao penúltimo dia e fecha no último. O relatório separa as semanas ainda não iniciadas e conta à parte os treinos posteriores ao corte ou fora desses 28 dias.

| Critério | Meta proposta | Como contar |
|---|---|---|
| Primeiro treino sem ajuda, semana 1 | 9 de 12 | O primeiro treino salvo deve ter `houve_ajuda=nao`. Se houve ajuda no primeiro dia com treino, outro registro sem ajuda no mesmo dia ou depois não muda o resultado. |
| Retorno espontâneo, semana 4 | 6 de 12 | A pessoa salvou ao menos dois treinos distintos com `espontaneo=sim`. |

Combine um critério único com os observadores antes do piloto. Por exemplo, marque ajuda quando alguém orientar o preenchimento ou operar a tela pelo participante. Marque retorno espontâneo quando a pessoa iniciar o registro sem um lembrete da equipe.

Conte apenas treinos salvos manualmente ou por voz. Exclua importações, rascunhos e registros desfeitos. Cada `id_treino` conta uma vez. Linhas idênticas são deduplicadas e um conflito entre versões do mesmo treino interrompe o relatório.

Inclua no denominador quem participou e não treinou. O resultado geral só pode ser `sucesso` com exatamente 12 participantes e as semanas dos dois critérios encerradas para todos.

## 3. Avaliação opcional ao fim da quarta semana

**Durante essas quatro semanas, como ficou o uso da ferramenta que você usava antes para registrar treinos?**

Registre em `abandonou_app_anterior` uma das opções `sim` (parou de usar), `parcial` (usou as duas), `nao` (manteve a anterior como principal) ou `nao_usava_app` (não usava ferramenta antes).

**Se o registro básico continuasse gratuito, você consideraria pagar por análises adicionais?**

Em `intencao_assinar`, use `sim`, `talvez` ou `nao`. A resposta expressa intenção. Para medir pagamentos e renovações seria preciso um teste comercial autorizado.

## 4. Arquivos de entrada

Use CSV em UTF-8 com estes cabeçalhos, sem colunas extras. As datas seguem o formato `YYYY-MM-DD`.

| Arquivo | Cabeçalho |
|---|---|
| `participantes.csv` | `id_participante,data_inicio` |
| `treinos.csv` | `id_participante,id_treino,data_treino,status,origem,houve_ajuda,espontaneo` |
| `avaliacao.csv` (opcional) | `id_participante,data_avaliacao,abandonou_app_anterior,intencao_assinar` |

Use `salvo`, `rascunho` ou `desfeito` em `status` e `manual`, `voz` ou `importacao` em `origem`. Preencha `houve_ajuda` e `espontaneo` com `sim` ou `nao`. A seção anterior descreve as opções da avaliação.

Os códigos de pessoa e treino seguem `[A-Za-z0-9][A-Za-z0-9_-]{3,63}`. O relatório recusa códigos formados só por oito ou mais algarismos. Esse filtro não substitui a conferência dos arquivos antes de usá-los.

## 5. Ensaio com dados fictícios

Salve os três blocos em uma pasta temporária fora do repositório. O exemplo tem duas pessoas. Só a primeira alcança as duas metas individuais. O resultado geral esperado é `inconclusivo_coorte_incompleta`.

### `participantes.csv`

```csv
id_participante,data_inicio
part_ex_01,2027-01-04
part_ex_02,2027-01-04
```

### `treinos.csv`

```csv
id_participante,id_treino,data_treino,status,origem,houve_ajuda,espontaneo
part_ex_01,trn_ex_01,2027-01-05,salvo,manual,nao,sim
part_ex_01,trn_ex_02,2027-01-25,salvo,manual,nao,sim
part_ex_01,trn_ex_03,2027-01-29,salvo,voz,nao,sim
part_ex_02,trn_ex_04,2027-01-04,salvo,manual,sim,sim
part_ex_02,trn_ex_05,2027-01-06,salvo,manual,nao,sim
```

### `avaliacao.csv` (opcional)

```csv
id_participante,data_avaliacao,abandonou_app_anterior,intencao_assinar
part_ex_01,2027-02-01,sim,talvez
part_ex_02,2027-02-01,nao,nao
```

### Executar na raiz do projeto

O comando lê os arquivos locais sem acessar a rede. Ajuste o caminho conforme a pasta usada no ensaio.

```powershell
$pasta = Join-Path $env:TEMP "tmp_piloto_sintetico"
services/agent/.venv/Scripts/python.exe services/agent/scripts/shape_pilot_report.py `
  --participantes (Join-Path $pasta "participantes.csv") `
  --treinos (Join-Path $pasta "treinos.csv") `
  --avaliacao (Join-Path $pasta "avaliacao.csv") `
  --as-of 2027-02-01
```

Para obter o mesmo resumo agregado em JSON, acrescente `--formato json`. Para medir apenas o uso, omita o argumento `--avaliacao` e seu caminho.

## 6. Acompanhamento voluntário

**Meu perfil → Permissões e pesquisa** continua acessível para consultar e apagar uma resposta e encerrar um vínculo caso o piloto pare. O atalho da conta aparece quando há inscrição ou pesquisa aberta. Esses recursos começam desligados. O operador deve verificar o profissional e sua área fora do aplicativo antes de habilitar a conta. Um convite do Shape para criar a conta e um convite de acompanhamento têm finalidades distintas.

1. O profissional gera um código individual, válido por 24 horas. O código novo substitui o anterior. A pessoa confere nome e área e confirma a identidade por um canal conhecido. Conferir o código ainda não compartilha dados.
2. A pessoa escolhe um apelido e autoriza a área por 28 dias. Cada área admite um profissional por vez. O profissional vê o apelido, as contagens da área em quatro intervalos móveis de sete dias (incluem dias anteriores à autorização) e os relatos estruturados do vínculo. Treino conta sessões concluídas pelo app, excluindo importações e registros desfeitos. Alimentação conta dias com refeições. O dia de referência usa o fuso do aluno.
3. Uma vez por semana civil, o aluno escolhe uma dificuldade. O profissional propõe manter o combinado, conversar ou ajustar em conjunto. O aluno registra se ajudou. O painel mostra a última consulta profissional ao detalhe. Não há edição da ficha, prescrições automáticas ou acesso a fotos, textos livres, pesos, alimentos ou leituras nativas.
4. Encerrar o acesso elimina o vínculo e os relatos associados, preservando os registros pessoais do aluno. O prazo impede novas leituras ao expirar. Uma autorização posterior começa sem os relatos anteriores. Remover o profissional da configuração suspende o acesso. Para encerramento definitivo, revogue o vínculo.

## 7. Pesquisa de preço e canal

Teste **uma hipótese de preço por vez** para análises avançadas do software. A pesquisa é opcional, separada do acompanhamento humano. Mostre o preço antes da resposta, mantenha a opção gratuita e permita omitir a origem. Nenhum dado de pagamento é solicitado. A resposta fica vinculada à conta por até 28 dias de validade e pode ser substituída ou apagada. O acesso expira pelo relógio do servidor. A primeira verificação de sessão SQLite ou inicialização do serviço após o vencimento elimina as linhas vencidas de convites, vínculos, relatos e respostas. Backups anteriores seguem sua política de retenção.

Para uma apuração pontual autorizada, gere uma cópia SQLite consistente e fechada fora do repositório. Nunca aponte para um banco em uso. Execute na raiz do projeto.

```sh
python services/agent/scripts/shape_interest_report.py --copia /caminho/privado/copia.sqlite3
```

A leitura é imutável e recusa arquivos auxiliares do banco. Usa o relógio atual, exclui contas inativas e respostas vencidas e mostra contagens por preço e separadamente por canal. Grupos com menos de cinco respostas são omitidos. Ausência de um grupo não significa zero. Guarde o relatório em ambiente restrito e não compare cortes muito próximos que permitam inferir uma resposta individual.

Registre o preço, o número de respostas válidas e quantas considerariam assinar, quantas estão indecisas e quantas ficariam no gratuito. A pesquisa mede intenção declarada. Só um teste comercial posterior, com preço, cobrança, cancelamento e suporte aprovados em separado, mede conversão paga. Para estimar o ponto de equilíbrio, divida os custos fixos mensais pela margem por assinante (preço líquido menos custo variável) e arredonde para cima. Se a margem for nula ou negativa, reveja a oferta.

## 8. Distribuição proposta

- **Antes de recrutar**, ensaiar instalação e atualização da PWA, entrada e saída, registro sem rede, reabertura, envio único e revogação em iPhone e Android. Validar o leitor com embalagens e conferir o aviso de descanso em primeiro e segundo plano.
- **No piloto autorizado**, escolher comunidades, convites individuais ou indicações de profissionais. Usar os mesmos critérios de entrada nos canais. Anotar só totais de convites autorizados e aceites por canal, separadamente dos CSVs de retenção. A origem declarada na pesquisa é opcional e pode divergir do canal do convite. Não usar os respondentes como denominador do piloto.
- **Antes de ampliar**, analisar as duas metas de uso, as razões de desistência e os sinais de interesse em conjunto. Sem quatro semanas completas ou com problemas de isolamento, repetição de treinos ou perda de registros, manter a rodada restrita e corrigir as causas.
- **Para distribuir os aplicativos**, conferir os roteiros de [Android](../apps/android/README.md) e [iOS](../apps/ios/README.md). Exigir validação de permissões, revisão de privacidade, acessibilidade, assinatura de distribuição, suporte e contas das lojas antes de uma distribuição autorizada. Uma compilação de depuração é destinada aos testes de engenharia. Não há listagem, campanha ou cobrança ativa nesta rodada.

## 9. Fora de escopo desta etapa

- Recrutamento, distribuição de convites e envio de mensagens a pessoas reais.
- Automações de coleta, disparo de lembretes ou integração com serviços externos.
- Cobrança, checkout ou processamento de pagamentos.
