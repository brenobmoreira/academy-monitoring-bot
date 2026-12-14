import SwiftUI
import UIKit
import UserNotifications

// The web countdown is visible in Treino. In Atividade a silent banner
// keeps the reminder visible without adding another sound to the in-app beep.
final class ShapeAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    @MainActor var activitySelected = false

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
                                             willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        let id = notification.request.identifier
        let selected = await MainActor.run { self.activitySelected }
        return RestPolicy.showForegroundBanner(for: id, activitySelected: selected) ? [.banner] : []
    }
}

@main
struct ShapeApp: App {
    @UIApplicationDelegateAdaptor(ShapeAppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var phase
    @State private var activitySelected = false

    var body: some Scene {
        WindowGroup {
            ZStack {
                TabView(selection: $activitySelected) {
                    TrainingView()
                        .tag(false)
                        .tabItem { Label("Treino", systemImage: "dumbbell.fill") }
                    ActivityView()
                        .tag(true)
                        .tabItem { Label("Atividade", systemImage: "figure.walk") }
                }
                .tint(.orange)
                .onChange(of: activitySelected, initial: true) { _, selected in
                    delegate.activitySelected = selected
                }
                .accessibilityHidden(phase != .active)

                if phase != .active {
                    Color(uiColor: .systemBackground).ignoresSafeArea()
                    Label("Shape", systemImage: "figure.run").font(.title.bold())
                }
            }
            .transaction { transaction in
                if phase != .active { transaction.disablesAnimations = true }
            }
        }
    }
}
