import ApplicationServices
import ComputerUseControlCore
import CoreGraphics
import Foundation
import OSLog

/// Background input directs actions to the target app while the person works in another foreground app.
/// Accessibility actions and values go straight to the element; key events go to the target process's own queue. Neither
/// moves the pointer. While a different app is in front, typing there or moving the pointer is allowed.
/// Clicks, drags and scrolls can still reach a background window; the session checks those before input.
/// Every result is unverified until a later observation shows its effect — except text into a named field, which is
/// confirmed when that field's value, compared in memory, shows it (`TextEntryEvidence`).

/// Key events delivered to one process, never to the session or HID event stream.
@MainActor
struct ScopedProcessEventSink: ScopedEventSink {
    let pid: pid_t
    private let postEvent: (CGEvent, pid_t) -> Void
    init(pid: pid_t, postEvent: @escaping (CGEvent, pid_t) -> Void = { event, pid in event.postToPid(pid) }) {
        self.pid = pid; self.postEvent = postEvent
    }
    func post(_ event: CGEvent) { postEvent(event, pid) }
}

@MainActor
enum ScopedAccessibilityInput {
    private static let logger = Logger(subsystem: "com.intenet.agentstozbycs.control", category: "scoped-input")
    /// Roles that are never pressed from the background: a click there is a pointer's job or a protected surface's.
    static let windowRoles: Set<String> = ["AXSheet", "AXDialog", "AXSystemDialog", "AXAlert"]
    static let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox"]
    private static let diagnosticRoles = textRoles.union(["AXPopUpButton", "AXButton", "AXMenuItem", "AXStaticText", "AXGroup", "AXWebArea"])

    private static func diagnosticRole(_ element: AXUIElement) -> String {
        guard let role = string(kAXRoleAttribute, of: element), diagnosticRoles.contains(role) else { return "other" }
        return role
    }

    /// What a left click at `point` does in the background, or nil when only a real pointer can do it.
    enum Click { case action(AXUIElement, String), focus(AXUIElement) }

    private static func prepared(_ element: AXUIElement) -> Bool { AXUIElementSetMessagingTimeout(element, 0.15) == .success }
    private static func string(_ name: String, of element: AXUIElement) -> String? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success, let value,
              CFGetTypeID(value) == CFStringGetTypeID() else { return nil }
        return (value as! String)
    }
    private static func element(_ name: String, of element: AXUIElement) -> AXUIElement? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success, let value,
              CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }
    private static func owner(_ element: AXUIElement) -> pid_t? {
        var pid: pid_t = 0
        return AXUIElementGetPid(element, &pid) == .success ? pid : nil
    }
    private static func actions(_ element: AXUIElement) -> [String] {
        var names: CFArray?
        return AXUIElementCopyActionNames(element, &names) == .success ? (names as? [String]) ?? [] : []
    }
    private static func settable(_ name: String, _ element: AXUIElement) -> Bool {
        var value = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(element, name as CFString, &value) == .success && value.boolValue
    }
    private static func secure(role: String?, subrole: String?) -> Bool {
        role == "AXSecureTextField" || subrole == "AXSecureTextField" || subrole?.hasPrefix("AXSecure") == true
    }

    /// A picker may expose ShowMenu instead of Press; a combo box must not lose either action to its text-field
    /// focus fallback. Only use an action advertised by that exact element, never try a second action after dispatch.
    static func pickerAction(role: String, available: [String]) -> String? {
        guard role == "AXComboBox" || role == "AXPopUpButton" else { return nil }
        if available.contains(kAXPressAction) { return kAXPressAction }
        return available.contains(kAXShowMenuAction) ? kAXShowMenuAction : nil
    }

    /// The element of `pid` under `point` (global points), and how to act on it without a pointer: press the nearest
    /// pressable element (itself or up to four ancestors, never past its window), or give focus to a nonsecure text
    /// field. The element's window must be an ordinary window of the same process — a sheet, dialog, alert or modal
    /// window, an unreadable role or a secure field leaves the click to the pointer path and its stricter guards.
    static func click(at point: CGPoint, pid: pid_t) -> Click? {
        var selectedPath = "no-ax-action"
        var hitRole = "unresolved"
        var applicationHitRole = "unresolved", screenHitRole = "unresolved"
        defer {
            logger.debug("AX selection pid=\(pid, privacy: .public) x=\(Double(point.x), privacy: .public) y=\(Double(point.y), privacy: .public) applicationRole=\(applicationHitRole, privacy: .public) screenRole=\(screenHitRole, privacy: .public) selectedRole=\(hitRole, privacy: .public) path=\(selectedPath, privacy: .public)")
        }
        guard point.x.isFinite, point.y.isFinite else { return nil }
        // Read-only comparison for the installed picker investigation; never dispatch through this second hit.
        // Resolve it first, so diagnostic messaging does not delay the final screen-wide hit.
        let app = AXUIElementCreateApplication(pid)
        var applicationHit: AXUIElement?
        if prepared(app), AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &applicationHit) == .success,
           let applicationHit, owner(applicationHit) == pid, prepared(applicationHit) {
            applicationHitRole = diagnosticRole(applicationHit)
        }
        // Resolve the same visible topmost element as pointTargetIdentity. An application-local hit must not
        // substitute another element after that guard established which app is actually under the point.
        let system = AXUIElementCreateSystemWide()
        guard prepared(system) else { return nil }
        var hit: AXUIElement?
        guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &hit) == .success, let hit,
              prepared(hit), owner(hit) == pid, let window = element(kAXWindowAttribute, of: hit), prepared(window),
              owner(window) == pid, ordinaryWindow(window) else { return nil }
        screenHitRole = diagnosticRole(hit)
        var current = hit
        for _ in 0..<5 {
            guard owner(current) == pid, let role = string(kAXRoleAttribute, of: current) else { return nil }
            hitRole = diagnosticRoles.contains(role) ? role : "other"
            let subrole = string(kAXSubroleAttribute, of: current)
            if secure(role: role, subrole: subrole) || windowRoles.contains(role) || role == "AXWindow" || role == "AXApplication" { return nil }
            let available = actions(current)
            if let action = pickerAction(role: role, available: available) {
                selectedPath = action == kAXShowMenuAction ? "picker-show-menu" : "picker-press"
                return .action(current, action)
            }
            if textRoles.contains(role) {
                guard settable(kAXFocusedAttribute, current) else { return nil }
                selectedPath = "text-focus"; return .focus(current)
            }
            if available.contains(kAXPressAction) { selectedPath = "press"; return .action(current, kAXPressAction) }
            guard let parent = element(kAXParentAttribute, of: current), prepared(parent) else { return nil }
            current = parent
        }
        return nil
    }

    static func ordinaryWindow(_ window: AXUIElement) -> Bool {
        guard string(kAXRoleAttribute, of: window) == "AXWindow" else { return false }
        if let subrole = string(kAXSubroleAttribute, of: window), windowRoles.contains(subrole) || subrole == "AXSystemDialog" { return false }
        var modal: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(window, kAXModalAttribute as CFString, &modal)
        if result == .attributeUnsupported || result == .noValue { return true }
        guard result == .success, let modal, CFGetTypeID(modal) == CFBooleanGetTypeID() else { return false }
        return !CFBooleanGetValue((modal as! CFBoolean))
    }

    /// An Accessibility call that timed out may still have been carried out by the app: that is unknown, not refused.
    static func outcome(_ error: AXError) -> MutationResult {
        switch error {
        case .success: return .dispatchedUnverified
        case .cannotComplete: return .unknown
        default: return .refused("background-action-failed")
        }
    }
    static func perform(_ click: Click) -> MutationResult {
        let error: AXError
        switch click {
        case .action(let element, let action): error = AXUIElementPerformAction(element, action as CFString)
        case .focus(let element): error = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        }
        logger.debug("AX execution status=\(error.rawValue, privacy: .public)")
        return outcome(error)
    }

    /// What an insert did. `noEffect` carries the unchanged value read just before it, for the key route's own check.
    enum Insertion { case finished(MutationResult), noEffect(before: String) }

    /// How long a proven no-effect insert is watched before key events may follow. Chromium drops the insert at once;
    /// an app that applies it later than this could get the text twice, so this is not shortened.
    static let insertWatchSeconds = 0.5
    /// How long typed keys are watched for the value to show them (renderer, then the browser's tree update).
    static let keysWatchSeconds = 1.0

    /// Insert at the caret (replacing a selection) as typing does. Nil when the field does not take inserted text this
    /// way — nothing was sent, and the caller posts key events to the process instead. The field's value is read before
    /// and after only to compare in memory (`TextEntryEvidence`); it is never logged, returned or kept.
    /// Chromium web content answers success and drops the insert (2026-12-13, Codex in ChatGPT.app): that is
    /// `noEffect`, and only then may the caller send the same text once as keys to the same focused element.
    static func insert(_ text: String, into element: AXUIElement, beforeInput: () throws -> Void) async -> Insertion? {
        guard prepared(element), settable(kAXSelectedTextAttribute, element) else { return nil }
        let before = value(of: element)
        do { try beforeInput() } catch { return .finished(.refused("guard-refused")) }
        let error = AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, text as CFString)
        guard error == .success else { return .finished(outcome(error)) }
        guard let before else { return .finished(.dispatchedUnverified) }
        let evidence = await watch(element, before: before, text: text, seconds: insertWatchSeconds)
        if evidence.keysMayFollow { return .noEffect(before: before) }
        return .finished(evidence.sentResult)
    }

    /// The field's value as a string, or nil when unreadable or not text. For in-memory comparison only.
    static func value(of element: AXUIElement) -> String? {
        guard prepared(element) else { return nil }
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXValueAttribute as CFString, &value) == .success, let value,
              CFGetTypeID(value) == CFStringGetTypeID() else { return nil }
        return (value as! String)
    }

    /// Reads the value until it differs from `before` or `seconds` pass, without holding the main actor. Any read that
    /// differs or fails decides at once; `noEffect` means every read through the whole wait equalled `before`.
    static func watch(_ element: AXUIElement, before: String, text: String, seconds: Double) async -> TextEntryEvidence {
        let deadline = ProcessInfo.processInfo.systemUptime + seconds
        while true {
            let evidence = TextEntryEvidence.judge(before: before, after: value(of: element), text: text)
            if evidence != .noEffect { return evidence }
            if ProcessInfo.processInfo.systemUptime >= deadline { return .noEffect }
            // A cancelled wait proves nothing, so it never lets keys follow.
            do { try await Task.sleep(nanoseconds: 30_000_000) } catch { return .unreadable }
        }
    }
}
