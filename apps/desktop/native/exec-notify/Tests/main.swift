import Darwin
import Foundation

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
]

var failed = 0
for (name, test) in tests {
    do { try test(); print("PASS \(name)") }
    catch { failed += 1; print("FAIL \(name): \(error)") }
}
print("\(tests.count - failed)/\(tests.count) Swift tests passed")
exit(failed == 0 ? 0 : 1)
