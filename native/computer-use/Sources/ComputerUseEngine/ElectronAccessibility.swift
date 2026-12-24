import ApplicationServices
import ComputerUseControlCore
import Foundation

/// Chromium and Electron apps keep their accessibility tree off until an assistive client turns it on. Electron offers
/// `AXManualAccessibility` for tools other than VoiceOver: Grok Bot showed only its window frame (13 elements) until it
/// was set, and its page (133, one focused AXTextArea) about two seconds after (3호, 2026-11-07: 2032–2043 ms in three
/// runs). An app that does not offer it gets `AXEnhancedUserInterface` instead — VoiceOver's own switch, which Chromium
/// also builds its tree for. It can slow that app's window animations while on, so it is a fallback only and lasts only
/// for the session. ChatGPT.app hosting Codex Desktop (2026-12-13): `AXManualAccessibility` unsupported (-25205),
/// `AXEnhancedUserInterface` settable and off; setting it answered notImplemented (-25208), yet its composer became the
/// focused AXTextArea about 2.25 s later, and setting it back off (also -25208) turned the tree off again.
///
/// Before text, a key, a click's Accessibility hit or an element reading reaches the approved target, the session turns
/// one switch on only for an app whose own focus is empty, only when the app offers it as settable and it is not already
/// on, only when the process generation is known, and changes nothing else (decisions: `AccessibilityTreeSwitch`). The
/// guards themselves only read and still decide. A scoped session turns back off, per switch, exactly what it turned on,
/// for the same process only (an app that restarted starts with its own default again).
@MainActor
enum ElectronAccessibility {
    /// pid and switch → process start, for every switch this process may have turned on. A switch is recorded before the
    /// wait, so a stop during the wait still turns it off; after the wait it stays only if it showed it took effect.
    private static var turnedOn: [AccessibilityTreeSwitch.Record: UInt64] = [:]

    /// Called with the target after its guards passed and before its focus or elements are read. When this turns a
    /// switch on it waits, without holding the main actor (the person's stop stays live), until the guard can name the
    /// focused element or `seconds` pass. The guard then decides as always; waiting proves nothing by itself.
    static func prepare(pid: Int32, seconds: Double = treeBuildSeconds) async {
        let app = AXUIElementCreateApplication(pid)
        var focused: CFTypeRef?
        guard AXUIElementSetMessagingTimeout(app, 0.15) == .success,
              AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &focused) == .noValue,
              let record = enableIfOffered(app: app, pid: pid) else { return }
        let start = turnedOn[record]
        let until = ProcessInfo.processInfo.systemUptime + seconds
        while ProcessInfo.processInfo.systemUptime < until {
            try? await Task.sleep(nanoseconds: 250_000_000)
            if (try? ScopedOSGuard.focusedElement(of: pid)) != nil { return }
        }
        // A stop during the wait already turned it off and cleared the record; a new record is another call's.
        guard let start, turnedOn[record] == start else { return }
        if AccessibilityTreeSwitch.keepAfterWait(focusReadable: false, valueReadsOn: read(record.attribute, of: app).current == true) { return }
        turnedOn[record] = nil
        _ = AXUIElementSetAttributeValue(app, record.attribute.rawValue as CFString, kCFBooleanFalse)
    }
    static let treeBuildSeconds = 3.0

    /// The switch this call set, recorded for restore, or nil when it changed nothing.
    static func enableIfOffered(app: AXUIElement, pid: Int32) -> AccessibilityTreeSwitch.Record? {
        let start = ProcessGeneration.start(pid)
        let alreadyOurs = start != nil && turnedOn.contains { $0.key.pid == pid && $0.value == start }
        let manual = read(.manualAccessibility, of: app)
        // The fallback is read only when Electron's own switch is not offered.
        let enhanced: AccessibilityTreeSwitch.Reading = manual.settable || manual.current == true
            ? .notOffered : read(.enhancedUserInterface, of: app)
        guard let start, let chosen = AccessibilityTreeSwitch.choose(appFocusEmpty: true, processGenerationKnown: true,
                                                                       alreadyOurs: alreadyOurs, manual: manual, enhanced: enhanced)
        else { return nil }
        let result = AXUIElementSetAttributeValue(app, chosen.rawValue as CFString, kCFBooleanTrue)
        guard AccessibilityTreeSwitch.setMayHaveTurnedOn(result.rawValue) else { return nil }
        let record = AccessibilityTreeSwitch.Record(pid: pid, attribute: chosen)
        turnedOn[record] = start
        return record
    }

    private static func read(_ attribute: AccessibilityTreeSwitch, of app: AXUIElement) -> AccessibilityTreeSwitch.Reading {
        var settable: DarwinBoolean = false
        guard AXUIElementIsAttributeSettable(app, attribute.rawValue as CFString, &settable) == .success else { return .notOffered }
        var value: CFTypeRef?
        var current: Bool?
        if AXUIElementCopyAttributeValue(app, attribute.rawValue as CFString, &value) == .success, let value,
           CFGetTypeID(value) == CFBooleanGetTypeID() { current = CFBooleanGetValue((value as! CFBoolean)) }
        return .init(settable: settable.boolValue, current: current)
    }

    /// Turns back off every switch this process turned on that is still on the same process. Best effort: an app that
    /// is busy or gone keeps whatever it has, and nothing here can refuse or fail a stop.
    static func restore() {
        for record in AccessibilityTreeSwitch.toRestore(turnedOn, currentStart: ProcessGeneration.start) {
            let app = AXUIElementCreateApplication(record.pid)
            _ = AXUIElementSetMessagingTimeout(app, 0.15)
            _ = AXUIElementSetAttributeValue(app, record.attribute.rawValue as CFString, kCFBooleanFalse)
        }
        turnedOn.removeAll()
    }

    /// Test seam: what restore would turn off.
    static var pending: [AccessibilityTreeSwitch.Record: UInt64] { turnedOn }
}
