import XCTest

final class ActivityTests: XCTestCase {
    func testDayStartsAtLocalMidnightAcrossOffsetChanges() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        for (month, day, hours) in [(3, 8, 11), (11, 1, 13)] {
            let noon = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: month, day: day, hour: 12)))
            let interval = ActivityState.today(now: noon, calendar: calendar)
            XCTAssertEqual(interval.end, noon)
            XCTAssertEqual(interval.start, calendar.startOfDay(for: noon))
            XCTAssertEqual(interval.duration, Double(hours * 3600))
        }
    }

    func testMidnightInBrazil() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Sao_Paulo"))
        let midnight = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 13)))
        XCTAssertEqual(ActivityState.today(now: midnight, calendar: calendar).duration, 0)
        XCTAssertEqual(ActivityState.today(now: midnight.addingTimeInterval(30), calendar: calendar).start, midnight)
    }

    func testNoReadBeforeSelectionAndNoLeakAfterHiding() throws {
        var state = ActivityState()
        XCTAssertNil(state.begin())
        state.select(.steps, enabled: true)
        XCTAssertNil(state.request)
        let old = try XCTUnwrap(state.begin())
        XCTAssertNil(state.begin())
        state.hide()
        XCTAssertTrue(state.selected.isEmpty)
        XCTAssertNil(state.request)
        state.select(.distance, enabled: true)
        let current = try XCTUnwrap(state.begin())
        let range = ActivityState.today(now: Date(), calendar: .current)
        state.finish(old, interval: range, values: [.steps: .value(1)])
        XCTAssertTrue(state.readings.isEmpty)
        XCTAssertNil(state.period)
        state.finish(current, interval: range, values: [.steps: .value(2), .distance: .empty])
        XCTAssertEqual(state.readings, [.distance: .empty])
        state.hide()
        XCTAssertTrue(state.readings.isEmpty)
        XCTAssertNil(state.period)
    }

    func testGranularReadingsAndChangingSelection() throws {
        var state = ActivityState()
        state.select(.steps, enabled: true)
        state.select(.distance, enabled: true)
        let request = try XCTUnwrap(state.begin())
        let range = ActivityState.today(now: Date(), calendar: .current)
        state.finish(request, interval: range, values: [.steps: .value(10), .distance: .restricted])
        XCTAssertEqual(state.readings[.steps], .value(10))
        XCTAssertEqual(state.readings[.distance], .restricted)
        state.select(.distance, enabled: false)
        XCTAssertEqual(state.selected, [.steps])
        XCTAssertTrue(state.readings.isEmpty)
        XCTAssertEqual(Reading.total(nil), .empty)
        XCTAssertEqual(Reading.total(0), .value(0))
        XCTAssertEqual(Reading.total(.infinity), .failed)
        XCTAssertEqual(Reading.total(-1), .failed)
        XCTAssertNotEqual(Reading.empty, .restricted)
        XCTAssertNotEqual(Reading.failed, .unavailable)
    }
}
