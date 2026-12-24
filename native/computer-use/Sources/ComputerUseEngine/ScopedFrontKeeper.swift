import AppKit
import ApplicationServices
import CoreGraphics
import OSLog

/// Background input never brings anything forward itself (ScopedBackgroundInput.swift), but the app it acts on may: a
/// button it presses can activate that app or open another one over the person's work. On 3호 (2026-11-21) a connection
/// AgentsToZ Use started in the Viewer opened a session window over Orca. The person keeps the front, as with Codex's
/// computer use: when the front app changes within a moment of a background action and the person has not touched this
/// Mac's keyboard, pointer or trackpad since it started, the app that was in front is brought back. The same when its app
/// stays in front but another app's window now lies over the person's window (a restored or newly ordered-front window).
///
/// It runs after the result is returned, so actions are not slower. Pointer input and focus-app are not watched: they are
/// meant to change what is in front, and only while the person is idle (ScopedOSGuard).
@MainActor
enum ScopedFrontKeeper {
    private static let logger = Logger(subsystem: "com.intenet.agentstozbycs.control", category: "front-keeper")
    /// How long after the action an app may still take the front because of it.
    static let watchSeconds = 1.5

    /// Hand the front back only when the action moved it away from the person's app, or put another app's window on top
    /// of theirs (a window restored or opened without activating its app, 3호 v2971), and the person did nothing since.
    static func shouldGiveBack(before: pid_t?, now: pid_t?, topBefore: pid_t? = nil, topNow: pid_t? = nil, personActedSince: Bool) -> Bool {
        guard !personActedSince, let before, let now else { return false }
        if now != before { return true }
        guard let topBefore, let topNow else { return false }
        return topBefore == before && topNow != before
    }

    /// The owner of the frontmost ordinary window (layer 0) on screen.
    static func topWindowOwner() -> pid_t? {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
        let own = ProcessInfo.processInfo.processIdentifier
        // Control's own shields sit directly above the held window; the window beneath counts.
        for window in list where (window[kCGWindowLayer as String] as? Int) == 0
            && (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value != own {
            guard let bounds = window[kCGWindowBounds as String] as? [String: Any],
                  let width = bounds["Width"] as? Double, let height = bounds["Height"] as? Double, width >= 40, height >= 40 else { continue }
            return (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value
        }
        return nil
    }

    struct Watch {
        let before: NSRunningApplication?
        let topBefore: pid_t?
        let started: TimeInterval

        /// Watches in the background for `watchSeconds`; returns at once.
        func finish() {
            guard let before, !before.isTerminated else { return }
            let started = self.started
            Task { @MainActor in
                while ProcessInfo.processInfo.systemUptime - started < ScopedFrontKeeper.watchSeconds {
                    do { try await Task.sleep(nanoseconds: 100_000_000) } catch { return }
                    let now = NSWorkspace.shared.frontmostApplication?.processIdentifier
                    let acted = ScopedFrontKeeper.personActed(since: started)
                    if acted { return }
                    if ScopedFrontKeeper.shouldGiveBack(before: before.processIdentifier, now: now, topBefore: topBefore,
                                                        topNow: ScopedFrontKeeper.topWindowOwner(), personActedSince: acted) {
                        ScopedFrontKeeper.giveBack(to: before, started: started)
                        return
                    }
                }
            }
        }
    }

    static func begin() -> Watch {
        // Include input during the initial window-list lookup in the watch.
        let started = ProcessInfo.processInfo.systemUptime
        return Watch(before: NSWorkspace.shared.frontmostApplication, topBefore: topWindowOwner(), started: started)
    }

    static func quiet(elapsed: TimeInterval, idle: TimeInterval) -> Bool {
        elapsed.isFinite && elapsed >= 0 && elapsed < watchSeconds && idle.isFinite && idle >= elapsed
    }
    /// An event since the action started, missing evidence or an expired watch ends restoration.
    static func personActed(since start: TimeInterval) -> Bool {
        let idle = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: ~0)!)
        return !quiet(elapsed: ProcessInfo.processInfo.systemUptime - start, idle: idle)
    }

    private static func giveBack(to app: NSRunningApplication, started: TimeInterval) {
        // Reading the window list or asking AX for focus can block. Never raise or activate
        // a window on the basis of an earlier idle sample when a person has intervened.
        func canRestore() -> Bool {
            !app.isTerminated && (try? ScopedOSGuard.requireConsentEnvironment()) != nil &&
                !ScopedInputGuard.pointerHeld() && !ScopedInputGuard.keyHeld() && !personActed(since: started)
        }
        let element = AXUIElementCreateApplication(app.processIdentifier)
        guard canRestore() else { return }
        let set = AXUIElementSetAttributeValue(element, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        var done = set == .success || (canRestore() && app.activate())
        // Its own window back on top of the one that came over it: the window the person was looking at.
        var focused: CFTypeRef?
        if AXUIElementCopyAttributeValue(element, kAXFocusedWindowAttribute as CFString, &focused) == .success, let focused,
           CFGetTypeID(focused) == AXUIElementGetTypeID(), canRestore() {
            done = AXUIElementPerformAction(focused as! AXUIElement, kAXRaiseAction as CFString) == .success && done
        }
        logger.info("front given back: \(done ? "yes" : "no", privacy: .public)")
    }
}
