import Darwin
import Foundation
import UserNotifications

enum TestFailure: Error { case assertion(String) }
func require(_ condition: @autoclosure () -> Bool, _ message: String) throws {
    if !condition() { throw TestFailure.assertion(message) }
}
func refused(_ operation: () throws -> Void) -> Bool {
    do { try operation(); return false } catch { return true }
}
func payload(_ id: String = "notice-1", title: String = "Exec needs you",
             body: String = "Open the Run page.") -> Data {
    try! JSONSerialization.data(withJSONObject: ["version": 1, "noticeId": id, "title": title, "body": body])
}
func pair() throws -> (Int32, Int32) {
    var fds: [Int32] = [-1, -1]
    guard socketpair(AF_UNIX, SOCK_STREAM, 0, &fds) == 0 else { throw NoticeError.unavailable }
    return (fds[0], fds[1])
}

let tests: [(String, () throws -> Void)] = [
    ("fresh permission is pending until an asynchronous settings observation is ready", {
        var reply: ((UNAuthorizationStatus) -> Void)?
        var observed: NoticeReadiness?
        NoticeReadiness.query({ reply = $0 }) { observed = $0 }
        try require(observed == nil, "an outstanding settings read cannot admit a claim")
        reply?(.notDetermined)
        try require(observed == .pending, "fresh-install permission must defer")
        NoticeReadiness.query({ $0(.authorized) }) { observed = $0 }
        try require(observed == .ready, "permission grant must become ready")
        NoticeReadiness.query({ $0(.denied) }) { observed = $0 }
        try require(observed == .denied, "a later permission change must be visible")
    }),
    ("readiness query is versioned and carries no notice or authority", {
        if case .readiness = try NoticeRequest.decode(Data("{\"version\":1,\"request\":\"readiness\"}".utf8)) {} else {
            throw TestFailure.assertion("readiness was not recognized")
        }
        for text in ["{\"version\":2,\"request\":\"readiness\"}",
                     "{\"version\":true,\"request\":\"readiness\"}",
                     "{\"version\":1,\"request\":\"unknown\"}",
                     "{\"version\":1,\"request\":\"readiness\",\"userId\":\"other\"}"] {
            try require(refused { _ = try NoticeRequest.decode(Data(text.utf8)) }, "invalid readiness admitted")
        }
        if case .notice = try NoticeRequest.decode(payload()) {} else {
            throw TestFailure.assertion("existing notice shape changed")
        }
    }),
    ("readiness replies contain only one fixed status", {
        for status in [NoticeReadiness.ready, .pending, .denied, .unavailable] {
            let (readFd, writeFd) = try pair()
            defer { close(readFd); close(writeFd) }
            NoticeFrame.reply(writeFd, readiness: status)
            var buffer = [UInt8](repeating: 0, count: 256)
            let count = recv(readFd, &buffer, buffer.count, 0)
            try require(count > 0, "missing readiness response")
            try require(String(bytes: buffer.prefix(count), encoding: .utf8)
                        == "{\"status\":\"\(status.rawValue)\"}\n", "readiness frame changed")
        }
    }),
    ("only opaque IDs produce a lookup URL", {
        for id in ["", "../id", "id?run=other", "user:notice", "☂", String(repeating: "x", count: 129)] {
            try require(NativeNotice.activationURL(id) == nil, "unsafe activation id")
        }
        try require(NativeNotice.activationURL("notice_1")?.absoluteString
                    == "exec://notification/open?id=notice_1", "opaque URL shape")
    }),
    ("saved copy roundtrips without extra authority", {
        let notice = try NativeNotice.decode(payload())
        try require(notice.noticeId == "notice-1" && notice.title == "Exec needs you", "copy changed")
        let extra = Data("{\"version\":1,\"noticeId\":\"notice-1\",\"title\":\"Exec\",\"body\":\"Safe\",\"runId\":\"other\"}".utf8)
        try require(refused { _ = try NativeNotice.decode(extra) }, "extra authority accepted")
    }),
    ("copy defense refuses secrets paths URLs and controls", {
        for text in ["Bearer abc", "/Users/ada/repo", "/home/ada/repo", "https://me:pass@host",
                     "ghp_secret", "sk-test", "first\nsecond", "access_token=secret", ""] {
            try require(refused { _ = try NativeNotice.decode(payload(body: text)) }, "unsafe body accepted")
        }
        try require(refused { _ = try NativeNotice.decode(payload(title: "x", body: String(repeating: "x", count: 121))) }, "body bound")
        _ = try NativeNotice.decode(payload(body: String(repeating: "é", count: 120)))
    }),
    ("malformed version and oversized JSON fail", {
        try require(refused { _ = try NativeNotice.decode(Data("{}".utf8)) }, "malformed frame accepted")
        try require(refused { _ = try NativeNotice.decode(Data(repeating: 32, count: 4097)) }, "byte cap")
    }),
    ("one newline terminated frame is accepted", {
        let (readFd, writeFd) = try pair()
        defer { close(readFd); close(writeFd) }
        let frame = payload() + Data([10])
        _ = frame.withUnsafeBytes { send(writeFd, $0.baseAddress, $0.count, 0) }
        let decoded = try NativeNotice.decode(NoticeFrame.read(readFd))
        try require(decoded.noticeId == "notice-1", "frame changed")
    }),
    ("multiple frames and oversized input are refused", {
        for data in [payload() + Data([10, 10]), Data(repeating: 32, count: 4097)] {
            let (readFd, writeFd) = try pair()
            defer { close(readFd); close(writeFd) }
            _ = data.withUnsafeBytes { send(writeFd, $0.baseAddress, $0.count, 0) }
            try require(refused { _ = try NoticeFrame.read(readFd) }, "invalid frame accepted")
        }
    }),
    ("silent peer has a finite absolute deadline", {
        let (readFd, writeFd) = try pair()
        defer { close(readFd); close(writeFd) }
        let start = DispatchTime.now().uptimeNanoseconds
        try require(refused { _ = try NoticeFrame.read(readFd) }, "silent peer accepted")
        let elapsed = Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000_000
        try require(elapsed >= 1.8 && elapsed < 3.0, "read deadline is not finite")
    }),
    ("runtime private modes and single owner lock", {
        let root = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
            .appendingPathComponent("exec-notify-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let runtime = try PrivateRuntime(directory: root)
        var metadata = stat()
        try require(lstat(root.path, &metadata) == 0 && metadata.st_mode & 0o777 == 0o700, "root mode")
        try require(refused { _ = try PrivateRuntime(directory: root) }, "second owner accepted")
        try require(runtime.socketPath.hasSuffix("/notice.sock"), "socket path")
    }),
    ("symlink ancestors fail before creating a child", {
        let root = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
            .appendingPathComponent("exec-notify-test-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let link = root.appendingPathComponent("link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: root)
        try require(refused { _ = try PrivateRuntime(directory: link.appendingPathComponent("new")) }, "symlink accepted")
        try require(!FileManager.default.fileExists(atPath: root.appendingPathComponent("new").path), "mutation before validation")
    }),
    ("ad hoc binary has no release peer authority", {
        try require(refused { _ = try PeerTrust() }, "unsigned test acquired release authority")
    }),
    ("enclosing console lookup requires Helpers and rejects Resources", {
        let root = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
            .appendingPathComponent("exec-notify-console-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let console = root.appendingPathComponent("Exec.app", isDirectory: true)
        let contents = console.appendingPathComponent("Contents", isDirectory: true)
        try FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
        let plist = """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0"><dict>
          <key>CFBundleIdentifier</key><string>com.exec.app</string>
        </dict></plist>
        """
        try Data(plist.utf8).write(to: contents.appendingPathComponent("Info.plist"))
        let helper = contents.appendingPathComponent("Helpers/exec-notify.app", isDirectory: true)
        let legacy = contents.appendingPathComponent("Resources/exec-notify.app", isDirectory: true)
        try require(ConsoleActivation.enclosingConsole(helper: helper)?.standardizedFileURL
                    == console.standardizedFileURL, "Helpers bundle must resolve enclosing Console")
        try require(ConsoleActivation.enclosingConsole(helper: legacy) == nil,
                    "Resources bundle must be rejected")
    }),
]

var failed = 0
for (name, test) in tests {
    do { try test(); print("PASS \(name)") }
    catch { failed += 1; print("FAIL \(name): \(error)") }
}
print("\(tests.count - failed)/\(tests.count) Swift tests passed")
exit(failed == 0 ? 0 : 1)
