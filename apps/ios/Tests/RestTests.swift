import XCTest

final class RestTests: XCTestCase {
    private let token = "ABCdef12345678_-"

    func testSingleReminderWhenWorkoutHidden() {
        XCTAssertTrue(RestPolicy.showForegroundBanner(for: "shape.rest", activitySelected: true))
        XCTAssertFalse(RestPolicy.showForegroundBanner(for: "shape.rest", activitySelected: false))
        XCTAssertFalse(RestPolicy.showForegroundBanner(for: "other", activitySelected: true))
    }

    private func schedule(_ seconds: String, id: String? = nil) -> RestMessage {
        RestMessage(#"{"type":"schedule","id":"\#(id ?? token)","seconds":\#(seconds)}"#, gesture: false)
    }

    func testCommandsAndGesture() {
        let enable = #"{"type":"enable"}"#
        XCTAssertEqual(RestMessage(enable, gesture: true).command, .enable)
        let rejected = RestMessage(enable, gesture: false)
        XCTAssertNil(rejected.command)
        XCTAssertEqual(rejected.type, "enable")
        XCTAssertEqual(rejected.id, "")
        XCTAssertEqual(RestMessage(#"{"type":"disable"}"#, gesture: false).command, .disable)
        XCTAssertEqual(RestMessage(#"{"type":"cancel","id":"\#(token)"}"#, gesture: false).command,
                       .cancel(id: token))
        XCTAssertEqual(schedule("1").command, .schedule(id: token, seconds: 1))
        let longID = String(repeating: "-", count: 80)
        XCTAssertEqual(schedule("900", id: longID).command, .schedule(id: longID, seconds: 900))
    }

    func testRejectsExtraFieldsAndWrongTypes() {
        for body in ["", "[]", "null", "{", #"{"type":"unknown"}"#,
                     #"{"type":"enable","seconds":1}"#, #"{"type":"disable","id":"\#(token)"}"#,
                     #"{"type":"cancel","id":"\#(token)","seconds":5}"#,
                     #"{"type":"schedule","seconds":5}"#, #"{"type":"cancel"}"#,
                     #"{"type":"schedule","id":"\#(token)","seconds":1,"title":"text"}"#,
                     String(repeating: " ", count: 513) + #"{"type":"enable"}"#] {
            XCTAssertNil(RestMessage(body, gesture: true).command, body)
        }
        for seconds in ["0", "901", "-5", "1.1", "true", "false", "null", #""12""#, "[]", "{}"] {
            let message = schedule(seconds)
            XCTAssertNil(message.command, seconds)
            XCTAssertEqual(message.id, token)
        }
    }

    func testUnsafeStringsNeverEchoBack() {
        for id in ["", String(token.dropLast()), String(repeating: "Z", count: 81),
                   token + " ", token + "ç", token + "'", token + "/", token + #"\n"#] {
            let message = schedule("20", id: id)
            XCTAssertNil(message.command)
            XCTAssertEqual(message.id, "")
        }
        XCTAssertEqual(RestMessage(#"{"type":"';alert(1)"}"#, gesture: true).type, "")
    }

    func testRequiresBothPermissionsAndMatchingID() {
        for enabled in [false, true] {
            for authorized in [false, true] {
                XCTAssertEqual(RestPolicy.canSchedule(enabled: enabled, authorized: authorized), enabled && authorized)
            }
        }
        XCTAssertFalse(RestPolicy.canCancel(requested: token, pending: nil))
        XCTAssertFalse(RestPolicy.canCancel(requested: token, pending: token + "_"))
        XCTAssertTrue(RestPolicy.canCancel(requested: token, pending: token))
    }
}
