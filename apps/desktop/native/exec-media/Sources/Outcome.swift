import Darwin
import Foundation

enum HelperErrorCode: String, Equatable {
    case invalidRequest = "invalid_request"
    case pathDenied = "path_denied"
    case unsupportedFormat = "unsupported_format"
    case noVideoTrack = "no_video_track"
    case corruptMedia = "corrupt_media"
    case diskFull = "disk_full"
    case notEnoughMemory = "not_enough_memory"
    case webkitFailed = "webkit_failed"
    case exportFailed = "export_failed"
    case cancelled = "cancelled"
    case internalError = "internal"
}

struct HelperError: Error {
    let code: HelperErrorCode
    let message: String

    var exitCode: Int32 {
        switch code {
        case .invalidRequest: return 2
        case .cancelled: return 4
        default: return 3
        }
    }

    static func unsupportedFormat() -> HelperError {
        HelperError(
            code: .unsupportedFormat,
            message: "Exec can't read this video format. Convert it to MP4 or MOV and add it again."
        )
    }

    static func cancelled(_ code: HelperErrorCode) -> HelperError {
        if code == .notEnoughMemory {
            return HelperError(
                code: .notEnoughMemory,
                message: "Not enough free memory to finish this operation. Close other apps and try again."
            )
        }
        return HelperError(code: .cancelled, message: "Operation cancelled.")
    }
}

enum ProgressPhase: String {
    case derive, capture, compose, encode, verify
}

final class ProgressWriter {
    private static let minIntervalNs: UInt64 = 250_000_000
    private let lock = NSLock()
    private let now: () -> UInt64
    private let sink: (Data) -> Void
    private var lastEmitNs: UInt64?

    init(
        now: @escaping () -> UInt64 = { DispatchTime.now().uptimeNanoseconds },
        sink: ((Data) -> Void)? = nil
    ) {
        self.now = now
        self.sink = sink ?? { Outcome.writeAll(fd: STDOUT_FILENO, data: $0) }
    }

    @discardableResult
    func emit(phase: ProgressPhase, pct: Int, force: Bool = false) -> Bool {
        lock.lock()
        let currentNs = now()
        if !force, let last = lastEmitNs, currentNs >= last, currentNs - last < Self.minIntervalNs {
            lock.unlock()
            return false
        }
        lastEmitNs = currentNs
        lock.unlock()

        let clamped = max(0, min(100, pct))
        let line = "{\"event\":\"progress\",\"phase\":\"\(phase.rawValue)\",\"pct\":\(clamped)}\n"
        if let d = line.data(using: .utf8) { sink(d) }
        return true
    }
}

protocol JSONRepresentable {
    func jsonObject() -> [String: Any]
}

enum Outcome {
    static func writeAtomic(_ data: Data, to path: String) throws {
        let partPath = path + ".part"
        let fd = open(partPath, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0o600)
        if fd < 0 {
            throw mapErrno(errno, fallback: "Could not open output file.")
        }
        let writeErr = writeAllWithErrno(fd: fd, data: data)
        let closeResult = close(fd)
        if let errNo = writeErr {
            unlink(partPath)
            throw mapErrno(errNo, fallback: "Could not write output file.")
        }
        if closeResult != 0 {
            let errNo = errno
            unlink(partPath)
            throw mapErrno(errNo, fallback: "Could not close output file.")
        }
        if rename(partPath, path) != 0 {
            let errNo = errno
            unlink(partPath)
            throw mapErrno(errNo, fallback: "Could not finalize output file.")
        }
    }

    static func writeSuccess(_ payload: JSONRepresentable, to path: String) throws {
        var obj = payload.jsonObject()
        obj["ok"] = true
        let data = try JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
        try writeAtomic(data, to: path)
    }

    static func writeError(_ error: HelperError, to path: String) throws {
        let obj: [String: Any] = [
            "ok": false,
            "code": error.code.rawValue,
            "message": error.message,
        ]
        let data = try JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])
        try writeAtomic(data, to: path)
    }

    static func writeDiagnostic(_ message: String) {
        let line = message.hasSuffix("\n") ? message : "\(message)\n"
        if let d = line.data(using: .utf8) { writeAll(fd: STDERR_FILENO, data: d) }
    }

    static func writeAll(fd: Int32, data: Data) {
        _ = writeAllWithErrno(fd: fd, data: data)
    }

    private static func writeAllWithErrno(fd: Int32, data: Data) -> Int32? {
        data.withUnsafeBytes { rawBuffer -> Int32? in
            guard let base = rawBuffer.baseAddress else { return nil }
            var offset = 0
            while offset < rawBuffer.count {
                let written = Darwin.write(fd, base.advanced(by: offset), rawBuffer.count - offset)
                if written < 0 {
                    if errno == EINTR { continue }
                    return errno
                }
                offset += written
            }
            return nil
        }
    }

    static func mapErrno(_ errNo: Int32, fallback: String) -> HelperError {
        if errNo == ENOSPC || errNo == EDQUOT {
            return HelperError(code: .diskFull, message: "Not enough free space to save the file.")
        }
        return HelperError(code: .internalError, message: fallback)
    }
}
