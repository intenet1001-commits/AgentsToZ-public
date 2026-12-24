import Foundation

/// The HID idle clock counts this engine's own pointer events: on 3호 (2026-11-22) a drag took it from 82.9 s to 1.4 s with
/// all 14 physical counters unchanged, as 1호 had shown for keys (2026-10-31, idle 0 about 10 ms after our event). So the
/// next pointer action was refused `human-active-idle` by the previous action's own input.
///
/// A pointer action that ends with the counters still equal to its observation leaves a mark: the time of its last event and
/// those counters. The action passed the 1.5 s idle check before its first event, and the counters held from that
/// observation to its end. While they still hold, and nothing reached the idle clock after the mark (allowing the delivery
/// delay), the person has not used a counted input since before that action, so the idle check is met. Any counted event
/// (a changed counter) or any input newer than our last event ends it, and the raw idle age decides as before.
/// Uncounted HID input inside the delivery delay is the remaining blind spot; the counters still guard every event.
@MainActor
enum ScopedOwnPointerInput {
    struct Mark: Equatable { let at: TimeInterval; let counters: [UInt32] }
    /// How long after we hand an event to the OS its idle reset may land (1호 measured about 10 ms).
    static let deliveryDelay: TimeInterval = 0.2
    private(set) static var mark: Mark?

    static func note(counters: [UInt32], at time: TimeInterval = ProcessInfo.processInfo.systemUptime) {
        mark = Mark(at: time, counters: counters)
    }
    static func forget() { mark = nil }

    /// The idle age to judge the person by: the raw age, or the threshold when the only input since is our own mark's.
    static func personIdle(_ idle: Double, now: TimeInterval, counters: [UInt32]?, mark: Mark?) -> Double {
        guard idle.isFinite, idle >= 0, idle < ComputerUseEngine.humanIdleSeconds,
              let mark, let counters, counters == mark.counters else { return idle }
        let since = now - mark.at
        guard since.isFinite, since >= 0, idle + deliveryDelay >= since else { return idle }
        return ComputerUseEngine.humanIdleSeconds
    }
    static func personIdle(_ idle: Double) -> Double {
        guard let mark else { return idle }
        return personIdle(idle, now: ProcessInfo.processInfo.systemUptime, counters: ScopedOSGuard.physicalCounters(), mark: mark)
    }
}
