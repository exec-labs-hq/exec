import Darwin
import Foundation

enum NoticeFrame {
    // An absolute deadline bounds slow partial sends as well as silent peers.
    static func read(_ fd: Int32) throws -> Data {
        let deadline = DispatchTime.now().uptimeNanoseconds + 2_000_000_000
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 512)
        while data.count <= NativeNotice.maxBytes {
            let now = DispatchTime.now().uptimeNanoseconds
            guard now < deadline else { throw NoticeError.unavailable }
            var descriptor = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            let milliseconds = Int32(max(1, (deadline - now) / 1_000_000))
            guard poll(&descriptor, 1, milliseconds) > 0 else { throw NoticeError.unavailable }
            let count = recv(fd, &buffer, buffer.count, 0)
            guard count > 0 else { throw NoticeError.invalid }
            data.append(contentsOf: buffer.prefix(count))
            if let newline = data.firstIndex(of: 10) {
                guard newline == data.count - 1, newline <= NativeNotice.maxBytes else {
                    throw NoticeError.invalid
                }
                return data.prefix(upTo: newline)
            }
        }
        throw NoticeError.invalid
    }

    static func reply(_ fd: Int32, submitted: Bool) {
        let text = submitted ? "{\"status\":\"submitted\"}\n" : "{\"status\":\"unavailable\"}\n"
        write(fd, text: text)
    }

    static func reply(_ fd: Int32, readiness: NoticeReadiness) {
        write(fd, text: "{\"status\":\"\(readiness.rawValue)\"}\n")
    }

    private static func write(_ fd: Int32, text: String) {
        var timeout = timeval(tv_sec: 1, tv_usec: 0)
        _ = setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        text.withCString { pointer in _ = send(fd, pointer, strlen(pointer), 0) }
    }
}
