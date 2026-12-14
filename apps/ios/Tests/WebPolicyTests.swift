import XCTest

final class WebPolicyTests: XCTestCase {
    private let policy = WebPolicy(host: "app.example.org")!

    func testBuildHostAndStandaloneEntry() {
        XCTAssertEqual(policy.start.absoluteString, "https://app.example.org/shape/?mode=standalone")
        XCTAssertTrue(policy.allows(policy.start))
        XCTAssertTrue(policy.allows(URL(string: "https://APP.example.org:443/shape/index.html?next=%2F#inicio")))
        for host in ["", ".example.org", "app..org", "app.org.", "-app.org", "app.org:443",
                     "https://app.org", "*.org", "evil.org/shape/", "x'.example.org", "$(SHAPE_HOST)"] {
            XCTAssertNil(WebPolicy(host: host), host)
        }
    }

    func testRejectsOtherOriginsAndAmbiguousPaths() {
        for value in [
            "http://app.example.org/shape/", "https://app.example.org.evil.org/shape/",
            "https://sub.app.example.org/shape/", "https://app.example.org:8443/shape/",
            "https://evil.org@app.example.org/shape/", "https://app.example.org@evil.org/shape/",
            "https://app.example.org./shape/", "https://app.example.org/api/session",
            "https://app.example.org/shape", "https://app.example.org/shape-next/",
            "https://app.example.org/Shape/", "https://app.example.org/shape//host",
            "https://app.example.org/shape/../api/", "https://app.example.org/shape/%2e%2e/api/",
            "https://app.example.org/shape/%252e%252e/", "https://app.example.org/shape/x%2Fy",
            "https://app.example.org/shape/a%5Cb", "https://app.example.org/shape/;a",
            "file:///shape/", "data:text/html,hello", "javascript:void(0)", "about:blank",
            "mailto:hello@example.org", "tel:123", "shape://app.example.org/shape/"
        ] {
            XCTAssertFalse(policy.allows(URL(string: value)), value)
        }
        XCTAssertFalse(policy.allows(nil))
    }

    func testFrameAndCurrentPageBothHaveToMatch() {
        let offsite = URL(string: "https://app.example.org/api/")
        func permits(_ main: Bool = true, scheme: String = "https", host: String = "app.example.org",
                     port: Int = 0, badFrame: Bool = false, badPage: Bool = false) -> Bool {
            policy.allowsFrame(main: main, scheme: scheme, host: host, port: port,
                               request: badFrame ? offsite : policy.start, current: badPage ? offsite : policy.start)
        }
        XCTAssertTrue(permits())
        XCTAssertTrue(permits(port: 443))
        XCTAssertFalse(permits(false))
        XCTAssertFalse(permits(scheme: "http"))
        XCTAssertFalse(permits(host: "evil.org"))
        XCTAssertFalse(permits(port: 8080))
        XCTAssertFalse(permits(badFrame: true))
        XCTAssertFalse(permits(badPage: true))
    }

    func testSameOriginAPIExceptionOnlyForFirstPartyFetch() throws {
        let data = Data(try policy.contentRules().utf8)
        let rules = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
        let triggers = rules.compactMap { $0["trigger"] as? [String: Any] }
        let api = try XCTUnwrap(triggers.first { ($0["url-filter"] as? String)?.hasSuffix("/api/") == true })
        XCTAssertEqual(api["url-filter"] as? String, "^https://app[.]example[.]org/api/")
        XCTAssertEqual(api["resource-type"] as? [String], ["raw"])
        XCTAssertEqual(api["load-type"] as? [String], ["first-party"])
    }
}
