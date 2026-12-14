import CryptoKit
import Foundation
import UserNotifications

@MainActor
final class RestNotifications {
    private let center = UNUserNotificationCenter.current()
    private let defaults = UserDefaults.standard
    private let enabledKey: String
    private let identifier = RestPolicy.identifier
    private let matchKey = "digest"
    private var tail: Task<Void, Never>?

    init(host: String) {
        enabledKey = "shape.rest.enabled." + host
    }

    // Preserve postMessage order even while the authorization sheet or add() suspends.
    func enqueue(_ command: RestCommand, completion: @escaping (Bool) -> Void) {
        let previous = tail
        tail = Task { @MainActor in
            await previous?.value
            let accepted = await perform(command)
            completion(accepted)
        }
    }

    private func digest(_ id: String) -> String {
        Data(SHA256.hash(data: Data(id.utf8))).base64EncodedString()
    }

    private func authorized() async -> Bool {
        let settings = await center.notificationSettings()
        return settings.authorizationStatus == .authorized
    }

    private func clear() {
        center.removePendingNotificationRequests(withIdentifiers: [identifier])
        center.removeDeliveredNotifications(withIdentifiers: [identifier])
    }

    private func perform(_ command: RestCommand) async -> Bool {
        switch command {
        case .enable:
            do {
                let granted = try await center.requestAuthorization(options: [.alert, .sound])
                let permitted = await authorized()
                defaults.set(granted && permitted, forKey: enabledKey)
                if !granted || !permitted { clear() }
                return granted && permitted
            } catch {
                defaults.removeObject(forKey: enabledKey)
                clear()
                return false
            }
        case .disable:
            defaults.removeObject(forKey: enabledKey)
            clear()
            return true
        case .schedule(let id, let seconds):
            guard RestPolicy.canSchedule(enabled: defaults.bool(forKey: enabledKey),
                                         authorized: await authorized()) else { return false }
            let content = UNMutableNotificationContent()
            content.title = "Shape"
            content.body = "O intervalo terminou."
            content.sound = .default
            content.userInfo = [matchKey: digest(id)]
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: TimeInterval(seconds), repeats: false)
            // UNUserNotificationCenter replaces a pending request with the same identifier.
            let request = UNNotificationRequest(identifier: identifier, content: content, trigger: trigger)
            do {
                try await center.add(request)
                return true
            } catch {
                return false
            }
        case .cancel(let id):
            let pending = await center.pendingNotificationRequests()
            let request = pending.first { $0.identifier == identifier }
            let match = request?.content.userInfo[matchKey] as? String
            guard RestPolicy.canCancel(requested: digest(id), pending: match) else { return false }
            clear()
            return true
        }
    }
}
