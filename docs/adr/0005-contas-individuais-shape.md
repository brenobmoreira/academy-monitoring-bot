# 0005 — Contas individuais no piloto Shape

**Proposta para decisão de Luan · 2 de dezembro de 2026**

Zoio e Breno precisam testar o aplicativo com seus próprios treinos. Hoje cada processo recebe um código de acesso, uma URL de planilha e um caminho SQLite. O journal contém uma conta vinculada ao hash da URL da planilha. Tentativas de login, sessões e recibos de treino compartilham esse banco. O navegador usa a origem para cookies e cache da PWA, e identifica a conta nos rascunhos e envios pendentes.

| Opção | Benefício | Custo |
| --- | --- | --- |
| Uma instância por pessoa | Reutiliza o vínculo atual entre processo, planilha e banco. Uma falha ou bloqueio por tentativas de login fica restrito à instância. | Cada participante exige provisionamento, backup, atualização e verificação próprios. |
| Várias contas no mesmo serviço | Uma instalação atende várias pessoas e simplifica futuras atualizações. | Exige resolução de identidade antes de acessar a planilha, isolamento de sessões e recibos por conta, migração do journal e testes cruzados para cada rota. |

**Decisão proposta.** Para o piloto com duas pessoas adicionais, provisionar um serviço e um hostname HTTPS por pessoa, mantendo os caminhos atuais da PWA e da API. O cookie de sessão deve continuar restrito ao hostname que o emitiu. As instâncias podem servir a mesma release estática. Cada backend precisa de usuário de sistema, arquivo de configuração privado, código, credencial de planilha, diretório de dados e backup próprios.

**Plano após aprovação**

1. Obter uma planilha dedicada de cada participante. Criar um journal vazio por pessoa. Clonar o journal de Luan copiaria também seus recibos e sessões.
2. Configurar o proxy de cada origem para seu backend, incluindo o valor exato de `SHAPE_PILOT_ORIGIN`. Manter o limite de tentativas por instância e testar se um bloqueio em uma delas permite login normal na outra.
3. Com dados fictícios, manter duas sessões abertas no mesmo navegador, uma em cada hostname. Encerrar a primeira e confirmar que a segunda continua autenticada. Validar catálogo, envio, consulta de recibo, filas offline e restauração de backup. Repetir trocando cookie, origem, conta e ID entre instâncias. Cada usuário só pode consultar seus próprios dados.
4. Entregar o código a cada participante por canal privado. Para rotacionar, alterar o código da instância conforme o runbook e testar o comportamento das sessões já abertas. Em caso de comprometimento, verificar a revogação das sessões e o acesso ao banco antes de reabrir o piloto.
5. Medir o custo de provisionar e atualizar as três instâncias. Reavaliar o serviço compartilhado antes de ampliar o grupo. Nessa alternativa, modelar a conta no journal, escopar chaves de idempotência e consultas por conta e combinar limites por conta com proteção contra tentativas distribuídas.

O provisionamento, a entrega de acessos e a migração de dados dependem de decisão específica do responsável pelo piloto.
