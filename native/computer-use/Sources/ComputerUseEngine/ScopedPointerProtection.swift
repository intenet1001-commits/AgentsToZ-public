import ComputerUseControlCore
import CoreGraphics
import Foundation

/// Protects the exact apps whose shields briefly pass pointer events. The tap is process-targeted and only sees
/// pointer buttons, drags and scrolls. It never reads keys, and the callback runs outside the AppKit run loop.
@MainActor
public final class ScopedPointerProtection {
    private let taps: [CFMachPort]
    private let runLoop: TapRunLoop

    public init(pids: Set<Int32>) throws {
        let events: [CGEventType] = [
            .leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp,
            .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel,
        ]
        let mask = events.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
        var taps: [CFMachPort] = []
        var sources: [CFRunLoopSource] = []
        do {
            for pid in pids.sorted() {
                guard pid > 0, let tap = CGEvent.tapCreateForPid(pid: pid, place: .headInsertEventTap,
                             options: .defaultTap, eventsOfInterest: mask, callback: { _, type, event, _ in
                    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
                        return Unmanaged.passUnretained(event)
                    }
                    let source = event.getIntegerValueField(.eventSourceUnixProcessID)
                    let tag = event.getIntegerValueField(.eventSourceUserData)
                    return ScopedPointerProtection.allows(source: source, tag: tag, ownPid: getpid()) ? Unmanaged.passUnretained(event) : nil
                }, userInfo: nil) else { throw ControlError.refuse("pointer-protection-unavailable") }
                CGEvent.tapEnable(tap: tap, enable: false)
                taps.append(tap)
                guard let source = CFMachPortCreateRunLoopSource(nil, tap, 0) else {
                    throw ControlError.refuse("pointer-protection-unavailable")
                }
                sources.append(source)
            }
            let runLoop = TapRunLoop(sources)
            guard runLoop.start() else { throw ControlError.refuse("pointer-protection-unavailable") }
            taps.forEach { CGEvent.tapEnable(tap: $0, enable: true) }
            guard taps.allSatisfy({ CGEvent.tapIsEnabled(tap: $0) }) else {
                runLoop.stop()
                throw ControlError.refuse("pointer-protection-unavailable")
            }
            self.taps = taps
            self.runLoop = runLoop
        } catch {
            taps.forEach { CFMachPortInvalidate($0) }
            throw error
        }
    }

    nonisolated static func allows(source: Int64, tag: Int64, ownPid: Int32) -> Bool {
        source == Int64(ownPid) && tag == ScopedSyntheticEvents.tag
    }

    public func check() throws {
        guard taps.allSatisfy({ CGEvent.tapIsEnabled(tap: $0) }) else {
            throw ControlError.refuse("pointer-protection-unavailable")
        }
    }

    public func stop() {
        taps.forEach { CFMachPortInvalidate($0) }
        runLoop.stop()
    }

    /// The collection is immutable. The lock serializes publishing, reading and stopping the CFRunLoop.
    private final class TapRunLoop: @unchecked Sendable {
        private let sources: [CFRunLoopSource]
        private let lock = NSLock()
        private let ready = DispatchSemaphore(value: 0)
        private var loop: CFRunLoop?
        private var stopped = false

        init(_ sources: [CFRunLoopSource]) { self.sources = sources }

        func start() -> Bool {
            let thread = Thread { [self] in
                let loop = CFRunLoopGetCurrent()!
                lock.lock()
                guard !stopped else { lock.unlock(); return }
                sources.forEach { CFRunLoopAddSource(loop, $0, .commonModes) }
                self.loop = loop
                // The block runs only once CFRunLoopRun has entered, so stop cannot race ahead of its first run.
                CFRunLoopPerformBlock(loop, CFRunLoopMode.defaultMode.rawValue) { self.ready.signal() }
                lock.unlock()
                CFRunLoopRun()
            }
            thread.name = "AgentsToZ pointer protection"
            thread.qualityOfService = .userInteractive
            thread.start()
            if ready.wait(timeout: .now() + .milliseconds(100)) == .success { return true }
            stop()
            return false
        }

        func stop() {
            lock.lock()
            defer { lock.unlock() }
            stopped = true
            if let loop {
                CFRunLoopPerformBlock(loop, CFRunLoopMode.defaultMode.rawValue) { CFRunLoopStop(loop) }
                CFRunLoopWakeUp(loop)
            }
            loop = nil
        }
    }
}
