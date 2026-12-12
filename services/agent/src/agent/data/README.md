# Dados empacotados

## `exercises.shape-br.csv` / `exercises.shape-br.json`

Catálogo curado de exercícios ("Shape BR"). O CSV é a fonte editável; o JSON é gerado por
`scripts/build_exercise_catalog.py` (só stdlib) e verificado pelos testes de `tests/test_exercise_catalog.py`.

- Nomes canônicos, apelidos em português e gírias: curadoria própria, revisada por Luan e por um treinador.
- Referência para nome em inglês, músculos e equipamento: [free-exercise-db](https://github.com/yuhonas/free-exercise-db)
  (licença **The Unlicense**, domínio público; commit `1932bd844ae839ec2d9bcdc95be43f49636ee0d4`). A coluna `ref`
  guarda o id da entrada usada como referência. Nada foi copiado em lote.
- **Não usamos** dados do wger (CC-BY-SA por item) nem as listas do Hevy, Strong ou FitFolio (proprietárias).

## `foods.taco.json` / `foods.taco.names.json`

Tabela TACO usada pela nutrição.
