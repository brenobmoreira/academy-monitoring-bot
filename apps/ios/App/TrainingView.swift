import SwiftUI
import WebKit

struct TrainingView: View {
    private let policy: WebPolicy? = {
        let domains = Bundle.main.object(forInfoDictionaryKey: "WKAppBoundDomains") as? [String]
        guard let domains, domains.count == 1 else { return nil }
        return WebPolicy(host: domains[0])
    }()

    @State private var loading = true
    @State private var failed = false

    var body: some View {
        if let policy {
            if failed {
                ContentUnavailableView {
                    Label("Treino indisponível", systemImage: "wifi.exclamationmark")
                } description: {
                    Text("Confira a conexão e tente abrir o Shape novamente.")
                } actions: {
                    Button("Tentar novamente") {
                        loading = true
                        failed = false
                    }
                }
            } else {
                TrainingWebView(policy: policy, loading: $loading, failed: $failed)
                    .overlay {
                        if loading { ProgressView("Abrindo o Shape…").padding().background(.regularMaterial) }
                    }
            }
        } else {
            ContentUnavailableView("Endereço do Shape inválido", systemImage: "lock.trianglebadge.exclamationmark")
        }
    }
}

private struct TrainingWebView: UIViewRepresentable {
    let policy: WebPolicy
    @Binding var loading: Bool
    @Binding var failed: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.limitsNavigationsToAppBoundDomains = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = true
        let coordinator = context.coordinator
        coordinator.bridge.install(in: config.userContentController)
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = coordinator
        view.uiDelegate = coordinator
        view.allowsLinkPreview = false
        view.allowsBackForwardNavigationGestures = false
        coordinator.start(view)
        return view
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.bridge.invalidate()
        coordinator.observation = nil
        view.navigationDelegate = nil
        view.uiDelegate = nil
        view.stopLoading()
        let controller = view.configuration.userContentController
        controller.removeAllScriptMessageHandlers()
        controller.removeAllUserScripts()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        private let parent: TrainingWebView
        let bridge: RestBridge
        var observation: NSKeyValueObservation?
        private var blocked = false

        init(_ parent: TrainingWebView) {
            self.parent = parent
            bridge = RestBridge(policy: parent.policy)
        }

        func start(_ view: WKWebView) {
            // Observe history.pushState/replaceState as well as document navigations.
            observation = view.observe(\.url, options: [.new]) { [weak self] webView, change in
                guard let value = change.newValue, let url = value else { return }
                Task { @MainActor [weak self, weak webView] in
                    guard let self, let webView, !self.parent.policy.allows(url) else { return }
                    self.reject(webView)
                }
            }
            Task { @MainActor [weak self, weak view] in
                guard let self else { return }
                do {
                    let rules = try self.parent.policy.contentRules()
                    let list = try await WKContentRuleListStore.default().compileContentRuleList(
                        forIdentifier: "ShapeOrigin", encodedContentRuleList: rules
                    )
                    guard let view, view.navigationDelegate === self else { return }
                    guard let list else { self.reject(view); return }
                    view.configuration.userContentController.add(list)
                    view.load(URLRequest(url: self.parent.policy.start))
                } catch {
                    if let view { self.reject(view) }
                }
            }
        }

        private func reject(_ view: WKWebView) {
            guard !blocked else { return }
            blocked = true
            bridge.invalidate()
            view.stopLoading()
            parent.failed = true
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            let initialRequest = webView.url == nil && action.request.url == parent.policy.start
            let allowed = !blocked && action.targetFrame?.isMainFrame == true &&
                (initialRequest || action.sourceFrame.isMainFrame) && !action.shouldPerformDownload &&
                parent.policy.allows(action.request.url)
            return allowed ? .allow : .cancel
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
            guard !blocked, response.isForMainFrame, response.canShowMIMEType,
                  parent.policy.allows(response.response.url),
                  let http = response.response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                  http.mimeType == "text/html" else {
                if response.isForMainFrame { reject(webView) }
                return .cancel
            }
            return .allow
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            bridge.invalidate()
            parent.loading = true
        }

        func webView(_ webView: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
            reject(webView)
        }

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
            guard !blocked, parent.policy.allows(webView.url) else { reject(webView); return }
            bridge.committed()
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            parent.loading = false
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                     withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { reject(webView) }
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            reject(webView)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { reject(webView) }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            nil
        }

        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision {
            let valid = bridge.trusts(frame, in: webView) && origin.protocol == "https" &&
                origin.host.lowercased() == parent.policy.host && (origin.port == 0 || origin.port == 443)
            return valid ? .prompt : .deny
        }
    }
}
