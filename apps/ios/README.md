# Shape para iOS 17+

## Build local

No macOS com Xcode 16+ e XcodeGen 2.42+, execute a partir de `apps/ios` para gerar o projeto e compilar para o simulador sem conta ou assinatura.

```sh
xcodegen generate
xcodebuild -project Shape.xcodeproj -scheme Shape -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build-for-testing
```

Abra `Shape.xcodeproj`, escolha o esquema Shape e um simulador iOS 17+ e use ⌘U. O alvo ShapeTests compila os arquivos de Core sem hospedar o app. Cobre origem, frame, comandos, consentimento, cancelamento, horário local e descarte das leituras.

O build padrão aponta para `https://vps-be20beb4.vps.ovh.net/shape/?mode=standalone`. **Antes de abrir o app para testes**, altere `SHAPE_HOST` em `project.yml` para o domínio de homologação em minúsculas e gere novamente. Use HTTPS na porta padrão, sem redirecionamento. Não inclua caminhos, credenciais ou tokens no host. Para um aparelho físico, configure um identificador próprio, equipe e perfil com HealthKit.

## Dados e permissões

- **Treino** usa a sessão persistente do WebKit no domínio configurado. Apenas documentos HTML sob `/shape/` podem abrir. A PWA usa `/api/` na mesma origem para requisições de dados. Mídias locais podem usar `blob:` e `data:`. O compartilhamento fica a cargo do Web Share da PWA quando disponível. Não há ponte nativa de arquivos.
- **Atividade** consulta apenas as métricas marcadas, da meia-noite local até o toque, com amostras inteiramente dentro do período. A leitura é independente da conta web. Os valores ficam em memória até ocultar, trocar de aba, ir ao fundo ou mudar o dia. O gesto de abertura não autentica a pessoa. O [HealthKit protege o estado da autorização de leitura](https://developer.apple.com/documentation/healthkit/authorizing-access-to-health-data), então falta de dados e acesso negado podem produzir o mesmo resultado.
- **Descanso** usa `window.webkit.messageHandlers.shapeRest.postMessage(JSON.stringify(payload))` apenas no documento principal validado. Envie `{type:'enable'}` durante um gesto, `{type:'schedule',id,seconds}`, `{type:'cancel',id}` ou `{type:'disable'}`. IDs devem corresponder a `[A-Za-z0-9_-]{16,80}` e segundos inteiros a 1–900. Ouça `shape-rest-native` em `window`, com `detail = {type,id,ok}`. O ID fica vazio ao habilitar ou desabilitar. Um comando inválido recebe `ok: false` com campos inseguros vazios. Não há resposta para frames recusados ou substituídos.
- O app guarda a preferência de alertas por domínio e associa apenas um resumo SHA-256 do ID ao aviso local. Um [identificador fixo substitui o aviso anterior](https://developer.apple.com/documentation/usernotifications/unnotificationrequest/identifier). O iOS controla a entrega em segundo plano e pode atrasá-la. Em primeiro plano, **Treino** usa o relógio da PWA e **Atividade** solicita um [banner silencioso](https://developer.apple.com/documentation/usernotifications/unusernotificationcenterdelegate/usernotificationcenter(_:willpresent:withcompletionhandler:)). Desabilitar limpa os avisos, sem mudar a permissão do iOS.

## Privacidade e distribuição

O manifesto cobre dados vinculados à conta enviados pela interface web para o serviço do Shape. Inclui nome e identificador, treinos, alimentação e medidas, fotos de progresso, conteúdo criado e interações como participação em ligas. A aba nativa de atividade mantém a consulta local e isolada da página. A leitura de códigos processa a imagem no dispositivo.

Antes de uma distribuição, revisar o fluxo configurado de voz e fotos, a retenção de cada provedor e as declarações do App Store Connect. Incluir áudio se o serviço ativo ou um operador retiver a gravação além da requisição. Confirmar eventuais dados de suporte, cadastro ou métricas do piloto ativadas no servidor. A [orientação da Apple sobre privacidade](https://developer.apple.com/app-store/app-privacy-details/) inclui o tráfego web do próprio produto. O manifesto não substitui a declaração da loja.

## Validação em homologação com dados fictícios

1. Confira login, persistência, falha de rede, câmera, voz, fotos e compartilhamento. Tente outro domínio, caminho fora de `/shape/`, esquema externo, popup, iframe e redirecionamento. Nenhum deve abrir ou acionar a ponte.
2. Com VoiceOver e texto ampliado, teste cada métrica isolada, permissão parcial, recusa e ausência de dados. Revogue em Saúde → perfil → Apps e Serviços → Shape. Confira a proteção no seletor de apps e o retorno sem valores visíveis. Verifique que a PWA não recebe dados de saúde.
3. Com o lado web integrado, teste ativação com e sem gesto, recusa no sistema, dois agendamentos seguidos e cancelamento com ID incorreto e correto. Teste um intervalo em cada aba. Confira que o banner só aparece em Atividade com a tela aberta. Bloqueie a tela e confira um único aviso genérico. Repita com alertas desabilitados.

A validação no Windows se limita aos arquivos e à simulação JavaScript. Compilação, XCTest, WebKit, HealthKit e entrega de avisos precisam de validação no ambiente Apple.
