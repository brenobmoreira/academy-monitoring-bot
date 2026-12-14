import Foundation

enum RestCommand: Equatable {
    case enable
    case schedule(id: String, seconds: Int)
    case cancel(id: String)
    case disable
}

struct RestMessage {
    let type: String
    let id: String
    let command: RestCommand?

    init(_ body: String, gesture: Bool) {
        guard body.utf8.count <= 512,
              let values = try? JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any],
              let action = values["type"] as? String,
              ["enable", "schedule", "cancel", "disable"].contains(action) else {
            type = ""
            id = ""
            command = nil
            return
        }
        type = action
        let token = values["id"] as? String ?? ""
        id = (action == "schedule" || action == "cancel") && Self.validID(token) ? token : ""
        switch action {
        case "enable" where values.count == 1 && gesture:
            command = .enable
        case "disable" where values.count == 1:
            command = .disable
        case "cancel" where values.count == 2 && !id.isEmpty:
            command = .cancel(id: id)
        case "schedule" where values.count == 3 && !id.isEmpty:
            // JSON booleans also bridge to NSNumber and can cast to Int.
            guard let number = values["seconds"] as? NSNumber,
                  ["i", "q", "s"].contains(String(cString: number.objCType)),
                  let seconds = number as? Int, (1...900).contains(seconds) else {
                command = nil
                return
            }
            command = .schedule(id: id, seconds: seconds)
        default:
            command = nil
        }
    }

    private static func validID(_ value: String) -> Bool {
        (16...80).contains(value.utf8.count) && value.utf8.allSatisfy {
            (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0)
                || $0 == 45 || $0 == 95
        }
    }
}

enum RestPolicy {
    static let identifier = "shape.rest"

    static func showForegroundBanner(for id: String, activitySelected: Bool) -> Bool {
        id == identifier && activitySelected
    }

    static func canSchedule(enabled: Bool, authorized: Bool) -> Bool {
        enabled && authorized
    }

    static func canCancel(requested: String, pending: String?) -> Bool {
        requested == pending
    }
}
