import Foundation

/// The pure decisions behind turning on a Chromium or Electron app's accessibility tree (the engine's
/// `ElectronAccessibility` reads and writes the attributes; this decides only from what it read).
///
/// Two switches exist. `AXManualAccessibility` is Electron's own switch for tools other than VoiceOver and is always
/// preferred. `AXEnhancedUserInterface` is the switch VoiceOver itself sets; Chromium builds its tree for it too, and it
/// can slow that app's window animations while it is on, so it is only a fallback for an app that does not offer the
/// first (ChatGPT.app hosting Codex Desktop, 2026-12-13: `AXManualAccessibility` unsupported, `AXEnhancedUserInterface`
/// settable and off) and it lasts only until the session stops.
public enum AccessibilityTreeSwitch: String, CaseIterable, Sendable {
    case manualAccessibility = "AXManualAccessibility"
    case enhancedUserInterface = "AXEnhancedUserInterface"

    /// What one attribute read showed. `current` is nil when the value is absent, unreadable or not a boolean.
    public struct Reading: Equatable, Sendable {
        public var settable: Bool
        public var current: Bool?
        public init(settable: Bool, current: Bool?) { self.settable = settable; self.current = current }
        /// The app does not offer this switch at all (unsupported attribute or a refused settable query).
        public static let notOffered = Reading(settable: false, current: nil)
    }

    /// Which switch to set, or nil to change nothing. Every gate is required: the app's own focus is empty, this
    /// process can name the app's process generation (so a restore never reaches a restarted app), and this process
    /// has not already set a switch on that same process. A switch that is already on is the app's or another
    /// client's, never ours to set or later turn off — and it means the tree is on, so the fallback is not tried either.
    public static func choose(appFocusEmpty: Bool, processGenerationKnown: Bool, alreadyOurs: Bool,
                              manual: Reading, enhanced: Reading) -> AccessibilityTreeSwitch? {
        guard appFocusEmpty, processGenerationKnown, !alreadyOurs else { return nil }
        if manual.settable { return manual.current == true ? nil : .manualAccessibility }
        if manual.current == true { return nil }
        if enhanced.settable, enhanced.current != true { return .enhancedUserInterface }
        return nil
    }

    /// AXError raw values the decision reads (ApplicationServices is not imported here).
    public static let axSuccess: Int32 = 0
    public static let axNotImplemented: Int32 = -25208

    /// Whether a set may have turned the switch on. Chromium answers `AXEnhancedUserInterface` with notImplemented
    /// (-25208) and still builds its tree about 2.25 s later (ChatGPT.app, 2026-12-13), so that answer counts as "maybe
    /// on" as success does. Any other error changed nothing this process must undo.
    public static func setMayHaveTurnedOn(_ result: Int32) -> Bool { result == axSuccess || result == axNotImplemented }

    /// After the wait: keep the switch recorded for the stop's restore only when the app showed it took effect — the
    /// focused element became readable or a re-read shows the value on. Otherwise this process turns it back off now.
    public static func keepAfterWait(focusReadable: Bool, valueReadsOn: Bool) -> Bool { focusReadable || valueReadsOn }

    /// What a stop turns back off: exactly the switches this process recorded, each on the same process generation it
    /// recorded (an app that restarted starts with its own default and is left alone).
    public struct Record: Hashable, Sendable {
        public var pid: Int32
        public var attribute: AccessibilityTreeSwitch
        public init(pid: Int32, attribute: AccessibilityTreeSwitch) { self.pid = pid; self.attribute = attribute }
    }
    public static func toRestore(_ records: [Record: UInt64], currentStart: (Int32) -> UInt64?) -> [Record] {
        records.filter { currentStart($0.key.pid) == $0.value }.map(\.key)
            .sorted { ($0.pid, $0.attribute.rawValue) < ($1.pid, $1.attribute.rawValue) }
    }
}
