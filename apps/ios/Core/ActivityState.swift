import Foundation

enum Metric: String, CaseIterable, Identifiable {
    case steps = "Passos"
    case distance = "Distância a pé e em corrida"
    var id: Self { self }
}

enum Reading: Equatable {
    case value(Double)
    case empty
    case restricted
    case unavailable
    case failed

    static func total(_ number: Double?) -> Self {
        guard let number else { return .empty }
        return number.isFinite && number >= 0 ? .value(number) : .failed
    }
}

struct ActivityState {
    private(set) var selected: Set<Metric> = []
    private(set) var readings: [Metric: Reading] = [:]
    private(set) var period: DateInterval?
    private(set) var request: UUID?

    static func today(now: Date, calendar: Calendar) -> DateInterval {
        DateInterval(start: calendar.startOfDay(for: now), end: now)
    }

    mutating func select(_ metric: Metric, enabled: Bool) {
        clear()
        if enabled { selected.insert(metric) } else { selected.remove(metric) }
    }

    mutating func begin() -> UUID? {
        guard !selected.isEmpty, request == nil else { return nil }
        clear()
        let id = UUID()
        request = id
        return id
    }

    mutating func finish(_ id: UUID, interval: DateInterval, values: [Metric: Reading]) {
        guard request == id else { return }
        readings = values.filter { selected.contains($0.key) }
        period = interval
        request = nil
    }

    private mutating func clear() {
        request = nil
        readings = [:]
        period = nil
    }

    mutating func hide() {
        clear()
        selected = []
    }
}
