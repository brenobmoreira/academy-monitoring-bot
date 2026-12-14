# Shape · integração dos seis ciclos · 13/12/2026

O [PR #132](https://github.com/brenobmoreira/academy-monitoring-bot/pull/132) contém a consolidação já publicada. As mudanças de produto desta rodada dependem de aprovação separada para publicar. O [guia de operação](../shape-standalone.md) descreve as verificações e a reversão.

| Frente | O que entrou no código | O que validar em uso real |
|---|---|---|
| 1. Consolidação | Preservação de séries flexíveis, histórico, contas e fila offline | Fazer um treino completo, fechar, reabrir e sincronizar uma só vez |
| 2. Musculação | 284 guias com execução e mapa, opção de girar, histórico, filtros, avisos de descanso e [comparação com o Hevy](../shape-comparacao-hevy.md) | No supino inclinado, identificar peito e trajetória. Testar pausa e retomada, som e tela bloqueada |
| 3. Alimentação | Câmera e digitação de código, rótulos pessoais, receitas, rendimento e frações de porção | Ler uma embalagem conhecida e uma nova. Comparar meia porção e duas porções com o rótulo |
| 4. Shaping | Resumo contextual dos últimos 7 e dos 7 dias anteriores, foco opcional por conta e referências aos rascunhos | Entender as contagens, retomar um registro e apagar a preferência |
| 5. Ecossistema | [Android](../../apps/android/README.md) e [iOS](../../apps/ios/README.md) com atividade local sob permissão, desafios com prévia do próprio progresso | Compilar com Xcode, testar a integração de saúde e os avisos em aparelhos, validar compartilhamento e cancelamento |
| 6. Expansão | Acesso profissional restrito e revogável, pesquisa opcional, relatórios locais e [roteiro de distribuição](../shape-piloto.md) | Conduzir um piloto autorizado de quatro semanas sem cobranças |

O código de barras procura rótulos da própria conta. A biblioteca pública do Hevy foi amostrada. O catálogo completo depende de um arquivo autorizado. A pesquisa mede intenção de compra. O piloto deve medir quantas pessoas terminam o primeiro treino sem ajuda na semana 1 e quantas registram dois treinos espontâneos distintos na semana 4. Metas iniciais de 9 e 6 entre 12 participantes. Ainda não há resultados de uso real ou de conversão.

Revisar alterações em contas e dados com alguém que não participou da implementação da frente. Usar somente contas fictícias nas verificações técnicas. Manter Web Push, acesso profissional e pesquisa desativados até a configuração expressa. Antes de liberar, conferir backup, migração SQLite v13 → v15, uso com cliente anterior, acesso à revogação, ambos os catálogos e preservação da fila.
