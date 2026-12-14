import UIKit
import WebKit

@MainActor
final class RestBridge: NSObject, WKScriptMessageHandler {
    private static let world = WKContentWorld.world(name: "ShapeRest")
    private static let name = "shapeRest"
    private let policy: WebPolicy
    private let notifications: RestNotifications
    private var document: UUID?

    init(policy: WebPolicy) {
        self.policy = policy
        notifications = RestNotifications(host: policy.host)
    }

    func invalidate() { document = nil }
    func committed() { document = UUID() }

    func install(in controller: WKUserContentController) {
        // WebKit registers native handlers on every frame in a world. Keep that
        // world private and expose just the main-frame facade at document start.
        controller.add(self, contentWorld: Self.world, name: Self.name)
        // WebPolicy accepts only lowercase DNS labels. No untrusted JS input here.
        let guardSource = """
        if (window !== window.top || location.origin !== 'https://\(policy.host)' ||
            !location.pathname.startsWith('/shape/') || location.pathname.includes('%') ||
            location.pathname.includes('//') || /[^a-zA-Z0-9._~/-]/.test(location.pathname)) return;
        """
        let relay = """
        (() => {
          \(guardSource)
          window.addEventListener('shape-rest-request', event => {
            const body = typeof event.detail === 'string' && event.detail.length <= 512 ? event.detail : '';
            window.webkit.messageHandlers.shapeRest.postMessage({
              body, gesture: navigator.userActivation?.isActive === true
            });
          });
        })();
        """
        let facade = """
        (() => {
          \(guardSource)
          if (!window.webkit) Object.defineProperty(window, 'webkit', { value: {} });
          const api = window.webkit;
          if (!api.messageHandlers) Object.defineProperty(api, 'messageHandlers', { value: {} });
          Object.defineProperty(api.messageHandlers, 'shapeRest', {
            value: Object.freeze({
              postMessage(body) {
                window.dispatchEvent(new CustomEvent('shape-rest-request', {
                  detail: typeof body === 'string' ? body : ''
                }));
              }
            })
          });
        })();
        """
        controller.addUserScript(WKUserScript(source: relay, injectionTime: .atDocumentStart,
                                               forMainFrameOnly: true, in: Self.world))
        controller.addUserScript(WKUserScript(source: facade, injectionTime: .atDocumentStart,
                                               forMainFrameOnly: true, in: .page))
    }

    func trusts(_ frame: WKFrameInfo, in view: WKWebView) -> Bool {
        let origin = frame.securityOrigin
        return document != nil && policy.allowsFrame(
            main: frame.isMainFrame, scheme: origin.protocol, host: origin.host, port: origin.port,
            request: frame.request.url, current: view.url
        )
    }

    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        let frame = message.frameInfo
        guard message.name == Self.name, let view = message.webView,
              let page = document, trusts(frame, in: view) else { return }
        let envelope = message.body as? [String: Any]
        let request = RestMessage(envelope?["body"] as? String ?? "",
                                  gesture: envelope?["gesture"] as? Bool == true &&
                                      UIApplication.shared.applicationState == .active)
        let reply: (Bool) -> Void = { [weak self, weak view] ok in
            guard let self, let view, self.document == page, self.trusts(frame, in: view) else { return }
            view.callAsyncJavaScript(
                "window.dispatchEvent(new CustomEvent('shape-rest-native', {detail: {type, id, ok}}));",
                arguments: ["type": request.type, "id": request.id, "ok": ok],
                in: frame, in: .page, completionHandler: nil
            )
        }
        guard let command = request.command else { reply(false); return }
        notifications.enqueue(command, completion: reply)
    }
}
