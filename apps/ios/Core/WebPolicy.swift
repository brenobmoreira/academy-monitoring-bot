import Foundation

struct WebPolicy {
    let host: String
    let start: URL

    init?(host: String) {
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard host.utf8.count <= 253, labels.count > 1,
              labels.allSatisfy({ label in
                  (1...63).contains(label.count) && label.first != "-" && label.last != "-" &&
                  label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
              }),
              let start = URL(string: "https://\(host)/shape/?mode=standalone") else { return nil }
        self.host = host
        self.start = start
    }

    func allows(_ url: URL?) -> Bool {
        guard let url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: true),
              parts.scheme?.lowercased() == "https", parts.user == nil, parts.password == nil,
              parts.host?.lowercased() == host, parts.port == nil || parts.port == 443 else { return false }
        let authority = url.absoluteString.dropFirst("https://".count).prefix { $0 != "/" }.lowercased()
        guard authority == host || authority == host + ":443" else { return false }
        let path = parts.percentEncodedPath
        // The standalone shell has ASCII paths. Reject even nested percent escapes.
        return path.hasPrefix("/shape/") && !path.contains("//") &&
            path.utf8.allSatisfy { byte in
                (65...90).contains(byte) || (97...122).contains(byte) ||
                (48...57).contains(byte) || [45, 46, 47, 95, 126].contains(byte)
            } && !path.split(separator: "/").contains { $0 == "." || $0 == ".." }
    }

    func allowsFrame(main: Bool, scheme: String, host: String, port: Int,
                     request: URL?, current: URL?) -> Bool {
        main && scheme == "https" && host.lowercased() == self.host &&
            (port == 0 || port == 443) && allows(request) && allows(current)
    }

    // The PWA uses fetch('/api/...') for its own account. Never allow /api/ as a page.
    func contentRules() throws -> String {
        let origin = "^https://" + host.replacingOccurrences(of: ".", with: "[.]")
        let rules: [[String: Any]] = [
            ["trigger": ["url-filter": ".*"], "action": ["type": "block"]],
            ["trigger": ["url-filter": origin + "/shape/", "url-filter-is-case-sensitive": true],
             "action": ["type": "ignore-previous-rules"]],
            ["trigger": ["url-filter": origin + "/api/", "url-filter-is-case-sensitive": true,
                         "resource-type": ["raw"], "load-type": ["first-party"]],
             "action": ["type": "ignore-previous-rules"]],
            ["trigger": ["url-filter": "^blob:https://" + host.replacingOccurrences(of: ".", with: "[.]") + "/",
                         "resource-type": ["image", "media"]],
             "action": ["type": "ignore-previous-rules"]],
            ["trigger": ["url-filter": "^data:", "resource-type": ["image", "media"]],
             "action": ["type": "ignore-previous-rules"]]
        ]
        return String(decoding: try JSONSerialization.data(withJSONObject: rules), as: UTF8.self)
    }
}
