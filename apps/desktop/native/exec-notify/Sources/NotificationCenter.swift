import AppKit
import Foundation
import UserNotifications

final class NotificationPresenter: NSObject, UNUserNotificationCenterDelegate {
    private let center = UNUserNotificationCenter.current()

    override init() {
        super.init()
        // Install before NSApplication.run to receive cold launch activation.
        center.delegate = self
    }

    func requestPermission() {
        center.getNotificationSettings { [center] settings in
            if settings.authorizationStatus == .notDetermined {
                center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
            }
        }
    }

    func readiness(completion: @escaping (NoticeReadiness) -> Void) {
        NoticeReadiness.query({ [center] reply in
            center.getNotificationSettings { reply($0.authorizationStatus) }
        }, completion: completion)
    }

    func submit(_ notice: NativeNotice, completion: @escaping (Bool) -> Void) {
        center.getNotificationSettings { [center] settings in
            guard settings.authorizationStatus == .authorized
                    || settings.authorizationStatus == .provisional else {
                completion(false)
                return
            }
            let content = UNMutableNotificationContent()
            content.title = notice.title
            content.body = notice.body
            content.sound = .default
            content.userInfo = ["notificationId": notice.noticeId]
            let request = UNNotificationRequest(identifier: notice.noticeId, content: content, trigger: nil)
            // Success means submitted to the OS, never proof a person saw it.
            center.add(request) { error in completion(error == nil) }
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                willPresent notification: UNNotification,
                                withCompletionHandler completionHandler:
                                    @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter,
                                didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        let id = response.notification.request.content.userInfo["notificationId"] as? String
        completionHandler()
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let id, let url = NativeNotice.activationURL(id) else { return }
        DispatchQueue.main.async { ConsoleActivation.open(url) }
    }
}

enum ConsoleActivation {
    static func enclosingConsole(helper: URL) -> URL? {
        let console = helper.deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
        guard helper.deletingLastPathComponent().lastPathComponent == "Resources",
              helper.deletingLastPathComponent().deletingLastPathComponent().lastPathComponent == "Contents",
              console.pathExtension == "app",
              Bundle(url: console)?.bundleIdentifier == "com.exec.app" else { return nil }
        return console
    }

    static func open(_ url: URL) {
        guard let console = enclosingConsole(helper: Bundle.main.bundleURL) else { return }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        // Select our enclosing application explicitly; a changed default URL
        // handler must not receive a notice. Console authenticates the lookup.
        NSWorkspace.shared.open([url], withApplicationAt: console,
                                configuration: configuration) { _, _ in }
    }
}
