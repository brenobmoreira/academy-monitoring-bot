# Shape para Android

Projeto independente em Kotlin e Views. Não exige cadastro, chave ou serviço pago para compilar. O acesso à conta da PWA continua no próprio site.

## Build

Abra `apps/android` no Android Studio com JDK 17, Android SDK 36 e uma instalação local do Gradle 8.13. Aponte o Studio para essa distribuição em **Settings → Build Tools → Gradle**. Não há wrapper no repositório. O primeiro build baixa as dependências. No PowerShell, a partir desta pasta, use:

```powershell
gradle --no-daemon :app:testDebugUnitTest :app:assembleDebug
gradle --no-daemon :app:assembleDebug -PshapeOrigin=https://homologacao.example.test
```

O APK fica em `app/build/outputs/apk/debug/app-debug.apk`. O domínio de homologação é ilustrativo. Substitua-o pelo seu host HTTPS de teste. O padrão abre `https://vps-be20beb4.vps.ovh.net/shape/?mode=standalone`. Só a origem é configurável, na porta 443.

## No aparelho

- Android 9 ou superior, WebView atualizado e bloqueio de tela configurado. No Android 9 a 13, instale ou atualize o Health Connect. A partir do 14 ele faz parte do sistema.
- Em **Atividade**, escolha passos ou distância, toque em **Consultar** e conceda a leitura desejada. Toque de novo e confirme o bloqueio. O total vai da meia-noite local à consulta. Teste também negação, permissão parcial, falta de registros, troca de aba e saída do app. Revogue em **Health Connect → Permissões do app → Shape**.
- Os totais não saem da tela nativa e somem ao perder foco, sair ou após 60 segundos. Quem conhece o bloqueio pode consultar o perfil Android independentemente da conta web. Em aparelho compartilhado, use perfis separados. A sessão e o armazenamento da PWA continuam no WebView.
- Em homologação, use dados fictícios para escolher uma foto de refeição ou de progresso, importar CSV e exercitar um campo JSON. Teste também voltar sem selecionar, trocar de aba, navegar durante a seleção e girar o aparelho. Uma seleção cancelada ou antiga não pode preencher outro campo.
- Teste a gravação de voz e o leitor de código separadamente. Negue o diálogo do Shape, negue a permissão do Android e tente novamente por um novo toque. Se o WebView não fornecer `BarcodeDetector` compatível ou a leitura falhar, a PWA tenta o leitor EAN local. A digitação manual continua disponível.
- O canal **Fim do descanso** requer confirmação e, no Android 13+, permissão de notificações. Confira que a PWA avisa sozinha durante o treino em foco. Repita com a tela apagada, na aba **Atividade**, em segundo plano e após substituir, cancelar ou desativar o aviso.

## Integração e limites

A navegação aceita apenas `/shape/`. As requisições internas também podem usar `/api/` na mesma origem. O WebView não informa todos os saltos de redirecionamento de subrecursos. O servidor deve controlar esses redirecionamentos e manter CSP restritiva, inclusive `frame-src 'none'` e `object-src 'none'`.

### Arquivos, microfone e câmera

`onShowFileChooser` não identifica o quadro solicitante nem sua origem. `PermissionRequest` informa a origem, mas também não identifica o quadro. Por isso, o app exige a página HTTPS confiável já carregada, em foco e desbloqueada. Um script instalado no início do documento principal correlaciona um clique confiável e ativação do navegador com um toque ou tecla nativa recente, de uso único (até 2,5 s). Para arquivos, o clique precisa alcançar o próprio campo ou acionar seu `.click()` de modo síncrono, como fazem os botões de foto. O app confere o campo e o `accept` novamente na entrega.

Sem `DOCUMENT_START_SCRIPT` ou com quadros detectados, o acesso é recusado. O script monitora a inclusão de quadros e verifica novamente a página antes da entrega ou concessão. Isso reduz o risco de atribuir um pedido de iframe ao documento principal. A proteção depende da integridade da página e dos scripts da origem confiável. O WebView não fornece uma prova de qual quadro fez o pedido. Em homologação, verifique a recusa de solicitações automáticas, iframes da mesma origem e de outra origem.

- O seletor local do sistema (`ACTION_OPEN_DOCUMENT`) abre um arquivo por vez, mesmo com `capture` no campo. Ele não abre a câmera nem pede acesso geral ao armazenamento. Só aceita URIs `content://` de documentos individuais de armazenamento, downloads ou mídia do sistema, com concessão de leitura verificada. Não mantém a concessão persistente. Arquivos de nuvem ou de outros provedores podem exigir uma cópia local em Downloads.
- O cliente confere extensão, MIME e conteúdo. Aceita JPEG, PNG e WebP estáticos de até 16 MiB e 64 megapixels. Importações aceitam UTF-8 até 5 MiB, CSV com cabeçalho Hevy ou Strong e JSON com objeto ou lista, conforme o campo. A PWA e o servidor continuam responsáveis pela validação dos dados.
- O WebView recebe apenas a cópia já validada, com nome aleatório, via provedor privado de cache. A origem externa não é reaberta. O cliente remove a cópia ao substituir, navegar, mudar para **Atividade** ou parar. Após morte do processo, a próxima abertura limpa sobras. A ida ao seletor preserva somente a solicitação em andamento. O app mantém desativado o acesso geral do WebView a `file://` e `content://`.
- Cada pedido de `getUserMedia` exige confirmação nativa e a permissão Android correspondente. O cliente permite somente áudio para voz ou somente vídeo para leitura de código. Rejeita pedidos combinados e recursos desconhecidos. `MODIFY_AUDIO_SETTINGS` permite ao Chromium selecionar a rota de comunicação para gravação com cancelamento de eco. A captura exige `RECORD_AUDIO`.

### Descanso

O alarme é inexato. O cliente guarda localmente a adesão e, enquanto há pendência, o ID opaco, a geração e o prazo de `elapsedRealtime()`. Entregas com mais de 40 segundos de atraso são descartadas. O cliente suprime o aviso nativo apenas quando o documento que agendou o treino continua visível, em foco e com tela desbloqueada. Sair do app mantém o alarme. Reiniciar o aparelho ou forçar parada pode descartá-lo. O aviso é genérico, oculto na tela bloqueada e expira em 40 segundos. O cancelamento por ID também retira o aviso já publicado e não afeta seu substituto com outro ID.

Na página principal, envie `window.ShapeRest.postMessage(JSON.stringify(comando))`. Use `{type:'enable'}` por gesto, `{type:'schedule',id,seconds}`, `{type:'cancel',id}` ou `{type:'disable'}`. O ID aceita 16 a 80 caracteres de `[A-Za-z0-9_-]` e a duração vai de 1 a 900 segundos inteiros. Só há um aviso pendente. O evento `shape-rest-native` traz `detail: {type,id,ok}`, com ID vazio em enable e disable. Mensagens inválidas são ignoradas. Sem suporte a `WEB_MESSAGE_LISTENER`, a ponte fica indisponível.

## Referências oficiais

[Seletor do WebView](https://developer.android.com/reference/android/webkit/WebChromeClient.FileChooserParams) · [Validação de URIs de provedores](https://developer.android.com/privacy-and-security/risks/content-resolver) · [Scripts no início do documento](https://developer.android.com/reference/androidx/webkit/WebViewCompat) · [Permissões do Android](https://developer.android.com/reference/android/Manifest.permission).

[AGP 8.13.2, Gradle e JDK](https://developer.android.com/build/releases/agp-8-13-0-release-notes) · [Kotlin 2.3.10](https://kotlinlang.org/docs/gradle-configure-project.html) · [AndroidX estável](https://developer.android.com/jetpack/androidx/versions/stable-channel) · [Health Connect 1.1.0](https://developer.android.com/jetpack/androidx/releases/health-connect) · [Configuração do Health Connect](https://developer.android.com/health-and-fitness/health-connect/get-started) · [Alarmes](https://developer.android.com/develop/background-work/services/alarms/schedule) · [WebViewClient](https://developer.android.com/reference/android/webkit/WebViewClient) · [Permissões de mídia](https://developer.android.com/reference/android/webkit/PermissionRequest) · [Coroutines 1.10.2](https://github.com/Kotlin/kotlinx.coroutines/releases/tag/1.10.2) · [JUnit 4.13.2](https://github.com/junit-team/junit4/releases/tag/r4.13.2).
