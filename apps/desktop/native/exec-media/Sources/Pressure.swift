import Dispatch
import Foundation

final class PressureMonitor {
    private let lock = NSLock()
    private var source: DispatchSourceMemoryPressure?
    private let onCritical: () -> Void

    init(onCritical: @escaping () -> Void = { Cancel.request(.notEnoughMemory) }) {
        self.onCritical = onCritical
    }

    func start() {
        lock.lock()
        defer { lock.unlock() }
        guard source == nil else { return }
        let monitor = DispatchSource.makeMemoryPressureSource(
            eventMask: .critical,
            queue: DispatchQueue.global(qos: .utility)
        )
        monitor.setEventHandler { [weak self, weak monitor] in
            guard let self, let monitor else { return }
            self.handle(event: monitor.data)
        }
        source = monitor
        monitor.resume()
    }

    func handle(event: DispatchSource.MemoryPressureEvent) {
        if event.contains(.critical) {
            onCritical()
        }
    }

    func stop() {
        lock.lock()
        let current = source
        source = nil
        lock.unlock()
        current?.cancel()
    }

    deinit {
        stop()
    }
}
