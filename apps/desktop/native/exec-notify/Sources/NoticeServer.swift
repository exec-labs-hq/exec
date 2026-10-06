import Darwin
import Foundation

final class NoticeServer {
    private let runtime: PrivateRuntime
    private let trust: PeerTrust
    private let source: DispatchSourceRead
    private let workers = DispatchQueue(label: "com.exec.app.notice.workers", attributes: .concurrent)
    private let slots = DispatchSemaphore(value: 4)
    private let readiness: (@escaping (NoticeReadiness) -> Void) -> Void
    private let submit: (NativeNotice, @escaping (Bool) -> Void) -> Void

    init(runtime: PrivateRuntime, trust: PeerTrust,
         readiness: @escaping (@escaping (NoticeReadiness) -> Void) -> Void,
         submit: @escaping (NativeNotice, @escaping (Bool) -> Void) -> Void) throws {
        self.runtime = runtime
        self.trust = trust
        self.submit = submit
        self.readiness = readiness
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw NoticeError.unavailable }
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        let bytes = Array(runtime.socketPath.utf8) + [0]
        withUnsafeMutableBytes(of: &address.sun_path) { destination in
            destination.copyBytes(from: bytes)
        }
        let bound = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bound == 0, chmod(runtime.socketPath, 0o600) == 0,
              fcntl(fd, F_SETFD, FD_CLOEXEC) == 0,
              fcntl(fd, F_SETFL, O_NONBLOCK) == 0, listen(fd, 4) == 0 else {
            close(fd)
            runtime.removeSocket()
            throw NoticeError.unavailable
        }
        let queue = DispatchQueue(label: "com.exec.app.notice.accept")
        source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
        source.setEventHandler { [weak self] in self?.acceptReady(fd) }
        source.setCancelHandler { close(fd); runtime.removeSocket() }
        source.resume()
    }

    private func acceptReady(_ fd: Int32) {
        // Drain at most four accepts per callback. A full pool closes the new
        // descriptor immediately, so callers never form an unbounded queue.
        for _ in 0..<4 {
            let client = accept(fd, nil, nil)
            guard client >= 0 else { return }
            guard fcntl(client, F_SETFD, FD_CLOEXEC) == 0 else { close(client); continue }
            guard slots.wait(timeout: .now()) == .success else { close(client); continue }
            var noSignal: Int32 = 1
            _ = setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &noSignal,
                           socklen_t(MemoryLayout<Int32>.size))
            workers.async { [self] in
                defer { close(client); slots.signal() }
                guard trust.accepts(client), let data = try? NoticeFrame.read(client),
                      let request = try? NoticeRequest.decode(data) else {
                    NoticeFrame.reply(client, submitted: false)
                    return
                }
                switch request {
                case .readiness:
                    let completion = NoticeCompletion<NoticeReadiness>()
                    readiness { completion.finish($0) }
                    NoticeFrame.reply(client, readiness: completion.wait() ?? .unavailable)
                case .notice(let notice):
                    let completion = NoticeCompletion<Bool>()
                    submit(notice) { completion.finish($0) }
                    NoticeFrame.reply(client, submitted: completion.wait() == true)
                }
            }
        }
    }

    func stop() { source.cancel() }
    deinit { source.cancel() }
}

// Only worker threads wait. The OS completion and main event loop never block.
private final class NoticeCompletion<Value> {
    private let lock = NSLock()
    private let done = DispatchSemaphore(value: 0)
    private var result: Value?

    func finish(_ value: Value) {
        lock.lock()
        let first = result == nil
        if first { result = value }
        lock.unlock()
        if first { done.signal() }
    }

    func wait() -> Value? {
        guard done.wait(timeout: .now() + 3) == .success else { return nil }
        lock.lock()
        defer { lock.unlock() }
        return result
    }
}
