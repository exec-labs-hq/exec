import AppKit
import Darwin

final class AppDelegate: NSObject, NSApplicationDelegate {
    let presenter = NotificationPresenter()
    var server: NoticeServer?

    func applicationDidFinishLaunching(_ notification: Notification) {
        presenter.requestPermission()
        // Filesystem and code-signature checks never run in the OS callback.
        DispatchQueue.global(qos: .utility).async { [self] in
            do {
                let runtime = try PrivateRuntime(directory: PrivateRuntime.directory)
                let trust = try PeerTrust()
                let server = try NoticeServer(runtime: runtime, trust: trust,
                    readiness: { [presenter] complete in presenter.readiness(completion: complete) },
                    submit: { [presenter] notice, complete in presenter.submit(notice, completion: complete) })
                DispatchQueue.main.async { self.server = server }
            } catch {
                // Fixed diagnostic only. No path, notice, account, or credential.
                fputs("Exec notifications are unavailable.\n", stderr)
                DispatchQueue.main.async { NSApplication.shared.terminate(nil) }
            }
        }
    }

    func applicationWillTerminate(_ notification: Notification) { server?.stop() }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
}

let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.accessory)
application.run()
