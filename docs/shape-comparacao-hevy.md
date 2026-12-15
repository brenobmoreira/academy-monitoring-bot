# Shape e Hevy · catálogo de exercícios

Em 13/12/2026, o Shape tinha **284 movimentos curados**, incluindo busca por nomes e apelidos. O [Hevy divulga mais de 400 exercícios](https://www.hevyapp.com/features/exercise-library/). A diferença de tamanho dá uma ordem de grandeza. Os produtos separam equipamentos e variantes de maneiras diferentes.

## O que encontrei nas páginas públicas

Li os cartões de exercício com nome, músculo e equipamento que estavam visíveis no índice público de busca. A amostra tem 160 aparições em 31 páginas do Hevy, 66 repetições e **94 combinações distintas de nome e equipamento**. O índice pode omitir cartões e conter versões de datas diferentes. A amostra não é aleatória e o resultado não mede a porcentagem do Hevy coberta pelo Shape.

| Classificação | Nomes | Interpretação |
|---|---:|---|
| D · correspondência direta | 34 | Nome, identificador ou apelido normalizado e equipamento compatível |
| E · conferir equipamento | 14 | Mesmo nome ou apelido, classificação de equipamento divergente |
| P · provável equivalência | 13 | Nome diferente, movimento plausivelmente presente pela leitura manual |
| V · variante ou dúvida | 21 | Diferenças de execução, material ou descrição insuficiente |
| L · lacuna encontrada | 12 | Nenhum equivalente específico identificado na curadoria atual |

**Prioridade de produto.** Melhorar os apelidos de busca e distinguir implementos antes de criar novos exercícios. Por exemplo, o Shape separa polia de máquina e distingue extensão de tríceps com barra reta e barra W. A mesma classificação genérica pode apontar para movimentos diferentes. No grupo P identifiquei os seguintes registros locais, em ordem de aparecimento.

`supino-pegada-fechada`, `rosca-punho-atras`, `remada-apoiada-halter`, `gluteo-quatro-apoios`, `flexao-inclinada`, `triceps-testa-barra-reta`, `crucifixo-invertido-halter`, `triceps-testa-halter`, `flexora-em-pe`, `panturrilha-unilateral-halter`, `levantamento-turco`, `rosca-zottman`, `rosca-martelo-cruzada`.

**Lacunas para validação de conteúdo.** Em 13/12 as prioridades eram o supino no chão com barra, a prancha invertida, a tração escapular na barra e o salto de sapo. As outras lacunas da amostra são arremesso olímpico, elevação em alavanca frontal, puxada de clean, arranco em suspensão, mergulho nas argolas, agachamento com barra acima da cabeça, flexão de joelhos em banco GHD e agachamento Zercher. A prioridade sugerida considera a facilidade de demonstrar o movimento no app. A amostra não revela demanda. As variações incluem diferenças relevantes de carga, pegada, apoio e execução unilateral. Uma solução de busca não deve juntar seus históricos ou recordes automaticamente.

## Ampliação de 14/12/2026

A biblioteca local passou de 284 para **345 exercícios**. Há 61 novas entradas com guia, incluindo [supino no chão com barra](https://www.hevyapp.com/exercises/floor-press-barbell/) e com halteres, [terra com halteres](https://www.hevyapp.com/exercises/dumbbell-deadlift/), variações de agachamento e rosca Scott com barra reta ou W. O supino no chão com barra era uma das 12 lacunas registradas em 13/12. A tabela acima preserva a amostra e a classificação daquele dia.

Em 74 famílias de movimentos, a pessoa pode conferir uma variação no guia antes de voltar à busca. Barra, halter, Smith e polia só aparecem quando há uma variação cadastrada. A escolha da grafia salva no guia também define o destino de “Mostrar na busca”. Isso preserva históricos diferentes sob nomes semelhantes.

Em 71 [consultas de regressão](../apps/miniapp/test/exercise_variants.test.js) escolhidas para testar grafias e equipamentos, o primeiro resultado correspondeu ao esperado em 22 casos na base `460003c`, 62 com os dados novos e o algoritmo antigo e 71 com o algoritmo e os dados novos. É uma amostra dirigida. Esses números medem a busca local, sem estimar a cobertura do Hevy ou a taxa de sucesso de usuários reais. A verificação do catálogo completo continua dependendo de um arquivo autorizado.

## O que vale trazer para a experiência do Shape

No [guia oficial da biblioteca do Hevy](https://www.hevyapp.com/features/exercise-library/) e nas [telas de busca](https://help.hevyapp.com/hc/en-us/articles/35688251991575-Hevy-Exercise-Library-400-Exercises-and-Custom-Exercises), a pessoa reconhece cada opção pela miniatura, pelo nome e pelo músculo. Pode filtrar por equipamento e grupo. O [detalhe do exercício](https://www.hevyapp.com/features/exercise-performance/) reúne demonstração, histórico e evolução. Essa organização permite consultar uma dúvida sem interromper o registro da série.

No Shape, a busca agora separa escolher o exercício e abrir seu guia. Nomes salvos continuam acessíveis individualmente, inclusive quando são apelidos da mesma entrada do dicionário. Durante o treino, o guia abre pela ficha ou pelo foco. Há três áreas.

- **Execução** mostra o gesto e as instruções em português. As demonstrações com movimento têm alternativa estática e respeitam redução de movimento.
- **Músculos** apresenta a região principal por texto e cor. O modelo anatômico giratório é uma ajuda opcional para localizar o grupo, com fallback em duas vistas. Há uma ilustração própria em maior detalhe para o supino inclinado com barra. Os desenhos não substituem avaliação de técnica.
- **Histórico** só consulta a própria conta quando a pessoa escolhe essa área. A série em andamento, a busca e os filtros devem continuar como estavam ao fechar.

A hierarquia e os controles valeram a adaptação. A tabela completa do treino em tela estreita e a rotação automática aumentariam a quantidade de informação na hora da série. Não foram usados os arquivos visuais do Hevy. A comparação de interface é uma avaliação de projeto. Para verificar a compreensão, pedir a cinco pessoas que identifiquem o alvo e o sentido do movimento no supino inclinado, na rosca de punho e na prancha Copenhagen sem instrução prévia. Critério proposto de quatro acertos em dez segundos por exercício.

## Como comparar um arquivo autorizado

O [histórico exportado pelo Hevy](https://help.hevyapp.com/hc/en-us/articles/43708290987415-Exporting-Your-Data-from-Hevy) indica apenas o que foi registrado. Para medir a biblioteca inteira, é preciso uma lista de modelos obtida com permissão. O comparador não acessa a conta, não requer chaves e não faz requisições.

```sh
python services/agent/scripts/compare_exercise_catalog.py caminho/lista.csv
python services/agent/scripts/compare_exercise_catalog.py caminho/lista.json --details
python services/agent/scripts/compare_exercise_catalog.py caminho/paginas
```

- Use UTF-8. O CSV pode usar vírgula, ponto e vírgula ou tabulação. Prefira `exercise_title,equipment,is_custom`. Também aceita `title`, `name` ou `nome`. A coluna do exercício tem precedência sobre o título do treino.
- O JSON aceita uma lista de objetos ou uma propriedade `exercise_templates` ou `exercises`. Um diretório deve conter apenas as páginas JSON da mesma extração. Quando houver `page` e `page_count`, use numeração a partir de 1 e inclua todas as páginas. A ferramenta pode validar a sequência declarada. A origem e a completude sem metadados dependem de quem forneceu o arquivo.
- A ferramenta exclui linhas marcadas como personalizadas, remove acentos e pontuação, agrupa por nome e equipamento normalizados e compara com nomes, identificadores e apelidos em português e inglês. A ausência de equipamento reduz a precisão. Colisões de apelidos ficam como `ambiguous`. Na amostra, foram zero.
- O resultado padrão contém apenas totais. `--details` revela os nomes e candidatos para triagem local. As categorias P, V e L foram atribuídas manualmente entre os 46 casos `unmatched` da amostra. Não se devem transferir essas conclusões automaticamente para outro arquivo. Guarde entradas e saídas detalhadas fora do repositório.

## Rastreabilidade da amostra

Cada linha aponta para a fonte pública. A última coluna registra a decisão dos cartões inéditos na ordem em que apareceram no recorte. Um traço indica apenas repetições. As páginas podem mudar de ordem. Nenhuma lista proprietária, ilustração, descrição ou conta do Hevy foi incorporada ao produto.

| Página do Hevy | Cartões lidos | Primeiras aparições |
|---|---:|---|
| [exercises](https://www.hevyapp.com/exercises/) | 10 | P D D D L D L V V V |
| [exercises/page/2](https://www.hevyapp.com/exercises/page/2/) | 10 | P P V V E V D D E V |
| [exercises/page/3](https://www.hevyapp.com/exercises/page/3/) | 9 | P V V V P P L L D |
| [exercise-type/strength](https://www.hevyapp.com/exercise-type/strength/) | 10 | — |
| [exercise-type/strength/page/2](https://www.hevyapp.com/exercise-type/strength/page/2/) | 10 | — |
| [exercise-type/strength/page/5](https://www.hevyapp.com/exercise-type/strength/page/5/) | 10 | L D V V V D V P L L |
| [exercises/page/4](https://www.hevyapp.com/exercises/page/4/) | 10 | L L D P D D E D V E |
| [exercise-type/olympic](https://www.hevyapp.com/exercise-type/olympic/) | 4 | — |
| [exercises/page/5](https://www.hevyapp.com/exercises/page/5/) | 10 | — |
| [exercises/page/10](https://www.hevyapp.com/exercises/page/10/) | 10 | P D D E P E D D V D |
| [equipment/barbell/page/4](https://www.hevyapp.com/equipment/barbell/page/4/) | 2 | D D |
| [equipment/machine/page/2](https://www.hevyapp.com/equipment/machine/page/2/) | 6 | E L E E E |
| [equipment/kettlebell](https://www.hevyapp.com/equipment/kettlebell/) | 3 | P V |
| [equipment/dumbbell/page/3](https://www.hevyapp.com/equipment/dumbbell/page/3/) | 5 | D D D D D |
| [muscle/traps](https://www.hevyapp.com/muscle/traps/) | 3 | D |
| [exercise-type/duration](https://www.hevyapp.com/exercise-type/duration/) | 2 | L E |
| [muscle/full-body/page/2](https://www.hevyapp.com/muscle/full-body/page/2/) | 1 | V |
| [equipment/resistance-band](https://www.hevyapp.com/equipment/resistance-band/) | 2 | V |
| [equipment/suspension-band](https://www.hevyapp.com/equipment/suspension-band/) | 1 | V |
| [muscle/calves](https://www.hevyapp.com/muscle/calves/) | 3 | D |
| [muscle/biceps](https://www.hevyapp.com/muscle/biceps/) | 9 | D P P D D |
| [muscle/lats](https://www.hevyapp.com/muscle/lats/) | 7 | — |
| [muscle/chest/page/2](https://www.hevyapp.com/muscle/chest/page/2/) | 4 | D |
| [muscle/triceps/page/2](https://www.hevyapp.com/muscle/triceps/page/2/) | 1 | — |
| [equipment/other](https://www.hevyapp.com/equipment/other/) | 2 | E |
| [muscle/forearms](https://www.hevyapp.com/muscle/forearms/) | 1 | — |
| [equipment/none/page/4](https://www.hevyapp.com/equipment/none/page/4/) | 1 | D |
| [muscle/glutes](https://www.hevyapp.com/muscle/glutes/) | 6 | E D D |
| [muscle/quadriceps/page/2](https://www.hevyapp.com/muscle/quadriceps/page/2/) | 5 | L E V |
| [equipment/bodyweight/page/2](https://www.hevyapp.com/equipment/bodyweight/page/2/) | 1 | — |
| [muscle/lower-back](https://www.hevyapp.com/muscle/lower-back/) | 2 | — |
