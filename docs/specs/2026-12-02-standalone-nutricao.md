# Refeições e água no piloto standalone

O cliente autenticado pode solicitar `GET /api/catalog?include=nutrition`. O catálogo comum continua entregando os dados do treino. A resposta nutricional inclui os campos disponíveis de alimentos (`foods`), refeições, favoritos, unidades, metas e totais do dia. A tabela TACO cadastrada na planilha chega no próprio JSON. Os índices de `fv` apontam para `foods` e `fu`. A API omite valores ausentes ou inválidos. Quando disponível, `fh` identifica a versão dos valores TACO. A resposta usa `Cache-Control: no-store`.

| Operação | Envelope JSON |
| --- | --- |
| `POST /api/meals` | `{"v":1,"t":"food","id":"<32 hex>","args":{"date":"2026-12-02","meal":"Almoço","items":[{"description":"Sanduíche"}]}}` |
| `POST /api/water` | `{"v":1,"t":"water","id":"<32 hex>","args":{"date":"2026-12-02","waterDeltaL":0.25}}` |

As duas rotas exigem o cookie de sessão, a origem configurada, o identificador do catálogo em `X-Shape-Account` e `Content-Type: application/json`. Aplicam o limite de bytes do treino e os mesmos modelos de refeição e água do Mini App. Para água, escolha um incremento em litros (`waterDeltaL`) ou um total absoluto (`waterL`).

Guarde o ID gerado antes do envio. Repetir a operação com o mesmo ID e conteúdo consulta o recibo durável. Um corpo divergente com esse ID recebe HTTP 409. A confirmação devolve `{"status":"saved"}`. Uma rejeição comprovada da planilha devolve 422. Uma escrita sem confirmação devolve 503 e mantém o recibo incerto, inclusive após reinício. O cliente deve preservar o envio original para conferência. A interface de nutrição é uma etapa posterior.
