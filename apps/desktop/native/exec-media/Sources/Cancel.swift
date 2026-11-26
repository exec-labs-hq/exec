import Darwin
import Dispatch
import Foundation

enum Cancel {
    private static let lock = NSLock()
    private static var cancelled = false
    private static var cancelReason: HelperErrorCode?

    static var isCancelled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return cancelled
    }

    static var reason: HelperErrorCode? {
        lock.lock()
        defer { lock.unlock() }
        return cancelReason
    }

    static func reset() {
        lock.lock()
        cancelled = false
        cancelReason = nil
        lock.unlock()
    }

    static func request(_ code: HelperErrorCode = .cancelled) {
        lock.lock()
        if !cancelled {
            cancelled = true
            cancelReason = code
        }
        lock.unlock()
    }

    static func check() throws {
        lock.lock()
        let isSet = cancelled
        let code = cancelReason ?? .cancelled
        lock.unlock()
        if isSet {
            throw HelperError.cancelled(code)
        }
    }

    static func installSignalHandler() -> DispatchSourceSignal {
        signal(SIGTERM, SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .global(qos: .userInteractive))
        source.setEventHandler {
            Cancel.request(.cancelled)
        }
        source.resume()
        return source
    }
}
