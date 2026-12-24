import AppKit
import ApplicationServices
import ComputerUseApproval
import ComputerUseControlCore
import CoreGraphics
import Foundation
import IOKit
import Security

/// Active CG display in global points. IDs are native observations, never supplied as untrusted capture targets.
public struct ScopedOSDisplay: Equatable, Sendable {
    public let nativeID: UInt32
    public let frame: CGRect
    public let scale: Double
    public let rotation: Double
    public init(nativeID: UInt32, frame: CGRect, scale: Double, rotation: Double) {
        self.nativeID = nativeID; self.frame = frame; self.scale = scale; self.rotation = rotation
    }
}

struct ScopedOSWindow: Equatable {
    let id: UInt32
    let pid: Int32
    let frame: CGRect
    let alpha: Double
    let layer: Int
    let title: String?
    init(id: UInt32, pid: Int32, frame: CGRect, alpha: Double, layer: Int = 0, title: String? = nil) {
        self.id = id; self.pid = pid; self.frame = frame; self.alpha = alpha; self.layer = layer; self.title = title
    }
}

/// This engine's own drag, read just before its button goes down: the app under the start point (the drag source) and
/// every window then on screen. While the drag moves, the source shows the dragged item in a new untitled
/// display-sized window at the dragging level (`ScopedOSGuard.dragImage`); only such a window may be looked through.
struct ScopedDragSource: Equatable {
    let target: ScopeApplicationIdentity
    let windowsBefore: Set<UInt32>
}

/// Window numbers of Control's own control bar, registered by AgentsToZControl when it shows the bar (ScopedOSGuard.ownStatusWindow).
@MainActor public enum ScopedOwnStatusWindows {
    public static var ids: Set<UInt32> = []
    public static var clickThroughIDs: Set<UInt32> = []
    /// Control's shields over the windows the AI holds (ControlBar, 2026-11-21): ordinary-level windows directly above each
    /// held window that keep the person's pointer off it until 「직접 하기」. The AI's own pointer input passes through them
    /// (`passPointer` around a pointer action) and its point target is read beneath them.
    public static var shieldIDs: Set<UInt32> = []
    public struct PointerPass {
        public let validate: () throws -> Void
        public let restore: () -> Void
        public init(validate: @escaping () throws -> Void, restore: @escaping () -> Void) {
            self.validate = validate; self.restore = restore
        }
    }
    public static var passPointer: ([CGPoint]) throws -> PointerPass? = { _ in nil }
    /// The control bar's frame in global top-left points (CG space), while it is on screen. Captures leave it out, so an
    /// observation names it (`controlBar`) for the AI.
    public static var barFrame: () -> CGRect? = { nil }
    /// Before a pointer action: moves the control bar off these points (CG space) when it lies over one, and says whether
    /// it moved (ControlBarOccupancy.yieldOrigin, 2026-12-01). Only Control's own bar moves; no guard is relaxed — a point
    /// still on any Control window resolves to Control and is refused (protected-target).
    public static var yieldBar: ([CGPoint]) -> Bool = { _ in false }
}

/// Re-read input *after* potentially slow AX, overlay and point checks. This complements the full
/// grant/idle/target checks. There is no AX call, delay or retry between this check and dispatch.
struct ScopedInputGuard {
    let foreground: pid_t?
    let observed: String

    /// The idle clock and unchanged counters cannot see a button, key or modifier held since before
    /// observation. Keep only the yes/no result. Ignore key activity confined to a different app.
    static func pointerHeld() -> Bool {
        [CGMouseButton.left, .right, .center].contains { CGEventSource.buttonState(.hidSystemState, button: $0) }
    }
    static func keyHeld() -> Bool {
        !CGEventSource.flagsState(.hidSystemState).intersection([.maskShift, .maskControl, .maskAlternate, .maskCommand]).isEmpty ||
            (CGKeyCode(0)..<CGKeyCode(128)).contains { CGEventSource.keyState(.hidSystemState, key: $0) }
    }

    /// A nil target is shared input (session pointer, foreground change). A pointer down can
    /// legitimately change the front app; subsequent events still require every counter to match.
    func check(target: pid_t?, afterPost: Bool, front: pid_t?, pointerHeld: @autoclosure () -> Bool,
               keyHeld: @autoclosure () -> Bool, counters: @autoclosure () -> [UInt32]) throws {
        guard let front, let foreground else { throw ControlError.refuse("human-state-unavailable") }
        if !afterPost || target != nil {
            guard front == foreground else { throw ControlError.refuse("target-changed") }
        }
        let shared = target == nil || target == front
        // After the first event a button or modifier can be our own. Never relax the counter check.
        if !afterPost, pointerHeld() || (shared && keyHeld()) { throw ControlError.refuse("human-active") }
        let now = counters()
        guard now.count == ScopedOSGuard.physicalEventTypes.count, now.contains(where: { $0 != 0 }) else {
            throw ControlError.refuse("human-state-unavailable")
        }
        let evidence = now.map(String.init).joined(separator: ",")
        if shared {
            try ScopedOSGuard.requireSamePhysicalCounters(evidence, observed: observed)
        } else {
            try ScopedOSGuard.requireNoPointerInteraction(evidence, observed: observed)
        }
    }
    @MainActor func check(target: pid_t?, afterPost: Bool) throws {
        guard !ComputerUseEngine.secureInput else { throw ControlError.refuse("secure-state-unavailable") }
        let front = NSWorkspace.shared.frontmostApplication?.processIdentifier
        try check(target: target, afterPost: afterPost, front: front, pointerHeld: Self.pointerHeld(),
                  keyHeld: Self.keyHeld(), counters: ScopedOSGuard.physicalCounters())
        guard NSWorkspace.shared.frontmostApplication?.processIdentifier == front else { throw ControlError.refuse("target-changed") }
    }
}

/// Conservative OS evidence for a local control session. IOConsoleLocked is an XNU implementation key, not a public
/// SDK lock contract. An absent/wrong value is unknown and never means unlocked; a separate live check is required at
/// every observation/capture/input boundary. Fast User Switching and screen sharing still require real-device checks.
public enum ScopedOSGuard {
    static func boolean(_ value: Any?) -> Bool? {
        guard let value, CFGetTypeID(value as CFTypeRef) == CFBooleanGetTypeID() else { return nil }
        return CFBooleanGetValue(((value as CFTypeRef) as! CFBoolean))
    }
    static func unlocked(rootLocked: Any?, onConsole: Any?, loginDone: Any?, sessionUID: Any?, currentUID: uid_t) -> Bool {
        guard boolean(rootLocked) == false, boolean(onConsole) == true, boolean(loginDone) == true,
              let uid = sessionUID as? NSNumber, CFGetTypeID(uid) != CFBooleanGetTypeID(),
              !CFNumberIsFloatType(uid as CFNumber), uid.int64Value >= 0,
              uid.uint64Value == UInt64(currentUID) else { return false }
        return true
    }
    public static func screenUnlocked() -> Bool {
        // IOConsoleLocked is a property of the registry root, not the IOService plane root.
        let root = IORegistryGetRootEntry(kIOMainPortDefault)
        guard root != IO_OBJECT_NULL else { return false }
        defer { IOObjectRelease(root) }
        guard let locked = IORegistryEntryCreateCFProperty(root, "IOConsoleLocked" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue(),
              let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
        return unlocked(rootLocked: locked, onConsole: session[kCGSessionOnConsoleKey as String],
                        loginDone: session[kCGSessionLoginDoneKey as String], sessionUID: session[kCGSessionUserIDKey as String],
                        currentUID: getuid())
    }
    /// Authentication happens after a person's click; unlike input checks this does not require idle time.
    @MainActor public static func requireConsentEnvironment(requireScreenRecording: Bool = true) throws {
        guard ComputerUseEngine.accessibilityTrusted, !requireScreenRecording || CGPreflightScreenCaptureAccess() else { throw ControlError.refuse("permission-unavailable") }
        guard screenUnlocked(), !ComputerUseEngine.secureInput else { throw ControlError.refuse("secure-state-unavailable") }
    }
    /// A password typed into the system's authentication sheet keeps Secure Event Input on for a moment after
    /// `evaluatePolicy` returns, so checking at once refused a consent the person had just given (1호, 2026-10-31:
    /// password over remote access, no Touch ID). Wait a bounded time for it to clear; the caller still runs
    /// `requireConsentEnvironment` and refuses when it has not.
    @MainActor public static func awaitSecureInputRelease(limitMs: Int = 3_000) async -> Bool {
        await waitWhile({ ComputerUseEngine.secureInput }, limitMs: limitMs) { try? await Task.sleep(nanoseconds: UInt64($0) * 1_000_000) }
    }
    /// Checks `held` before each pause and gives up after `limitMs` worth of pauses. Returns whether it was released.
    @MainActor static func waitWhile(_ held: () -> Bool, limitMs: Int, stepMs: Int = 100, pause: (Int) async -> Void) async -> Bool {
        var waited = 0
        while held() {
            guard waited < limitMs else { return false }
            await pause(stepMs); waited += stepMs
        }
        return true
    }
    @MainActor public static func requireGeneral() throws {
        try requireConsentEnvironment()
        try requireIdleInputAge(ScopedOwnPointerInput.personIdle(ComputerUseEngine.secondsSinceHumanInput()))
    }
    // Diagnostic codes distinguish the two independent checks without identifying who produced an OS event.
    // Keep the same thresholds and exact counter equality. The idle check discounts only this engine's own last pointer
    // event, and only while the counters prove no counted input since (ScopedOwnPointerInput); no event is ever attributed.
    static func requireIdleInputAge(_ idle: Double) throws {
        guard idle.isFinite, idle >= ComputerUseEngine.humanIdleSeconds else { throw ControlError.refuse("human-active-idle") }
    }
    static func requireSamePhysicalCounters(_ current: String, observed: String) throws {
        guard current == observed else { throw ControlError.refuse("human-active-events") }
    }

    /// A scroll or Command-click can operate on a background window without switching apps.
    /// A person can still type or move the pointer elsewhere while AX works in the background.
    static func requireNoPointerInteraction(_ current: String, observed: String) throws {
        guard let before = physicalCounters(evidence: observed), let after = physicalCounters(evidence: current) else {
            throw ControlError.refuse("human-state-unavailable")
        }
        for (i, event) in physicalEventTypes.enumerated() {
            switch event {
            case .keyDown, .keyUp, .flagsChanged, .mouseMoved: continue
            default: guard before[i] == after[i] else { throw ControlError.refuse("human-active-events") }
            }
        }
    }

    /// NSRunningApplication sometimes returns a missing identifier for an unchanged, running PID.
    /// One fresh metadata read only. Never retry a dispatch, termination, different generation or signing failure.
    static func runningBundle(start: UInt64, generation: () -> UInt64?, read: () throws -> String?) throws -> String? {
        if let id = try read(), !id.isEmpty { return id }
        guard generation() == start else { throw ControlError.refuse("scope-app-unverifiable") }
        let id = try read()
        guard generation() == start else { throw ControlError.refuse("scope-app-unverifiable") }
        return id?.isEmpty == false ? id : nil
    }

    /// Resolve any running app, including protected apps, from current OS signature and kernel generation. This
    /// does not authorize that app; apply ScopedProtectedTargets before exposing, capturing, focusing or acting.
    @MainActor public static func identity(pid: Int32) throws -> ScopeApplicationIdentity {
        guard pid > 0, let start = ProcessGeneration.start(pid) else {
            throw ControlError.refuse("scope-app-unverifiable")
        }
        var app: NSRunningApplication?
        let id = try runningBundle(start: start, generation: { ProcessGeneration.start(pid) }) {
            app = NSRunningApplication(processIdentifier: pid)
            guard app?.isTerminated != true else { throw ControlError.refuse("scope-app-unverifiable") }
            return app?.bundleIdentifier
        }
        let bundle: String
        if let id { bundle = id }
        else if verifiedCompositor(pid) == start { bundle = "com.apple.WindowServer" }
        else { throw ControlError.refuse("scope-app-unverifiable") }
        let signature = try ComputerUseEngine.signature(pid)
        let result = ScopeApplicationIdentity(bundleId: bundle, teamId: signature.team, codeHash: signature.hash,
                                              pid: pid, processStart: String(start))
        guard ComputerUseScopeApproval.validApplication(result), ProcessGeneration.start(pid) == start,
              app?.isTerminated != true else { throw ControlError.refuse("scope-app-unverifiable") }
        return result
    }

    /// Read-only identity, including the Control window while a newly approved grant starts.
    @MainActor public static func currentForegroundIdentity() throws -> ScopeApplicationIdentity {
        guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier else {
            throw ControlError.refuse("human-state-unavailable")
        }
        let app = try identity(pid: pid)
        guard ScopedGuardDiagnostics.unchanged(NSWorkspace.shared.frontmostApplication?.processIdentifier == pid, at: .foregroundIdentity) else { throw ControlError.refuse("target-changed") }
        return app
    }
    @MainActor public static func foregroundIdentity() throws -> ScopeApplicationIdentity {
        let app = try currentForegroundIdentity()
        guard !ScopedProtectedTargets.refuses(bundleId: app.bundleId) else { throw ControlError.refuse("protected-foreground") }
        return app
    }

    /// Read only AX focus metadata, never values. Text roles must have an explicitly verified nonsecure subrole;
    /// unsupported or malformed focus is unknown. Reject generic containers whose focused descendant is ambiguous.
    @MainActor public static func requireSafeFocus(forText: Bool) throws {
        let front = try foregroundIdentity()
        let (focused, role, subrole) = try focusedElement(of: front.pid)
        let safe: Bool
        if containerRoles.contains(role) {
            safe = try focusedTextDescendant(of: focused, acceptNonText: !forText)
        } else { safe = safeFocus(role: role, subrole: subrole, forText: forText) }
        guard safe,
              NSWorkspace.shared.frontmostApplication?.processIdentifier == front.pid,
              ProcessGeneration.start(front.pid).map(String.init) == front.processStart else {
            throw ControlError.refuse("focus-unverifiable")
        }
    }

    /// The focus inside `app` for background input, which does not need the app in front: the element itself when it
    /// is a verified nonsecure text field or area (text goes in through Accessibility), nil when the safe target is a
    /// focused descendant of a container or a non-text control (keys are posted to the app instead). The same role
    /// rules as `requireSafeFocus`; unsafe, ambiguous or unreadable focus refuses, as does a changed process generation.
    @MainActor public static func backgroundFocus(of app: ScopeApplicationIdentity, forText: Bool) throws -> AXUIElement? {
        guard ScopedGuardDiagnostics.unchanged(ProcessGeneration.start(app.pid).map(String.init) == app.processStart, at: .backgroundGeneration) else { throw ControlError.refuse("target-changed") }
        let (focused, role, subrole) = try focusedElement(of: app.pid)
        let safe = containerRoles.contains(role) ? try focusedTextDescendant(of: focused, acceptNonText: !forText)
                                                 : safeFocus(role: role, subrole: subrole, forText: forText)
        guard safe, ProcessGeneration.start(app.pid).map(String.init) == app.processStart else {
            throw ControlError.refuse("focus-unverifiable")
        }
        return ["AXTextField", "AXTextArea"].contains(role) ? focused : nil
    }

    static let containerRoles: Set<String> = FocusSearch.containerRoles
    /// The application's own focused element (not the system-wide one), with its role and nonsecure-checkable subrole.
    @MainActor static func focusedElement(of pid: Int32) throws -> (AXUIElement, String, String?) {
        let app = AXUIElementCreateApplication(pid)
        guard AXUIElementSetMessagingTimeout(app, 0.15) == .success else { throw ControlError.refuse("focus-unverifiable") }
        var focusedValue: CFTypeRef?
        let focusedResult = AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &focusedValue)
        if focusedResult == .noValue { return try focusedTextInFocusedWindow(of: app, pid: pid) }
        guard focusedResult == .success, let focusedValue, CFGetTypeID(focusedValue) == AXUIElementGetTypeID() else {
            throw ControlError.refuse("focus-unverifiable")
        }
        let focused = focusedValue as! AXUIElement
        var owner: pid_t = 0
        guard AXUIElementSetMessagingTimeout(focused, 0.15) == .success,
              AXUIElementGetPid(focused, &owner) == .success, owner == pid else { throw ControlError.refuse("focus-unverifiable") }
        var roleValue: CFTypeRef?, subroleValue: CFTypeRef?
        guard AXUIElementCopyAttributeValue(focused, kAXRoleAttribute as CFString, &roleValue) == .success,
              let role = roleValue as? String, !role.isEmpty else { throw ControlError.refuse("focus-unverifiable") }
        let subroleResult = AXUIElementCopyAttributeValue(focused, kAXSubroleAttribute as CFString, &subroleValue)
        if subroleResult == .success, !(subroleValue is String) { throw ControlError.refuse("focus-unverifiable") }
        guard subroleResult == .success || subroleResult == .noValue || subroleResult == .attributeUnsupported else {
            throw ControlError.refuse("focus-unverifiable")
        }
        return (focused, role, subroleResult == .success ? subroleValue as? String : nil)
    }

    static func safeFocus(role: String, subrole: String?, forText: Bool = true) -> Bool {
        FocusSearch.safeFocus(role: role, subrole: subrole, forText: forText)
    }

    /// Chromium and Electron apps can leave the application's own focused element empty while a text box has focus
    /// (Grok Bot 0.78.1 on 3호, 2026-11-06: -25212 with exactly one focused, nonsecure AXTextArea in its window). Look in
    /// the app's focused window instead — a wider bound than a container's search, because the window holds the whole
    /// page — and accept only exactly one focused, known nonsecure text field or area: never a container, a control or
    /// several candidates, and never a value. Keys and text then go to that element exactly as for an app that names it.
    /// Reads only: an Electron app's tree is turned on before this, by the session (ElectronAccessibility.prepare).
    @MainActor static func focusedTextInFocusedWindow(of app: AXUIElement, pid: Int32) throws -> (AXUIElement, String, String?) {
        var windowValue: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &windowValue) == .success,
              let windowValue, CFGetTypeID(windowValue) == AXUIElementGetTypeID() else { throw ControlError.refuse("focus-unverifiable") }
        let window = windowValue as! AXUIElement
        var owner: pid_t = 0
        guard AXUIElementSetMessagingTimeout(window, 0.15) == .success,
              AXUIElementGetPid(window, &owner) == .success, owner == pid,
              let match = try FocusSearch.single(below: window, probe: accessibilityProbe(seconds: windowSearchSeconds),
                                                 acceptNonText: false, limit: windowSearchLimit),
              FocusSearch.textRoles.contains(match.role) else { throw ControlError.refuse("focus-unverifiable") }
        return (match.node, match.role, match.subrole)
    }
    static let windowSearchLimit = 1024
    static let windowSearchSeconds = 1.0

    /// Generic web/group focus does not identify the field receiving text. Traverse a small bounded AX subtree and
    /// require exactly one explicitly focused, known nonsecure text field. Never read its value or infer from labels.
    @MainActor static func focusedTextDescendant(of root: AXUIElement, acceptNonText: Bool = false) throws -> Bool {
        try FocusSearch.single(below: root, probe: accessibilityProbe(seconds: 0.5), acceptNonText: acceptNonText, limit: 96) != nil
    }

    /// The Accessibility reads of a focus search: the same results refuse as before the search was shared (2026-11-07).
    @MainActor static func accessibilityProbe(seconds: Double) -> FocusSearchProbe<AXUIElement> {
        let deadline = ProcessInfo.processInfo.systemUptime + seconds
        let refuse = { ControlError.refuse("focus-unverifiable") as any Error }
        return FocusSearchProbe<AXUIElement>(
            prepare: { element in guard AXUIElementSetMessagingTimeout(element, 0.15) == .success else { throw refuse() } },
            focused: { element in
                var focusedValue: CFTypeRef?
                let result = AXUIElementCopyAttributeValue(element, kAXFocusedAttribute as CFString, &focusedValue)
                if result == .noValue || result == .attributeUnsupported { return nil }
                guard result == .success, let focusedValue, CFGetTypeID(focusedValue) == CFBooleanGetTypeID() else { throw refuse() }
                return CFBooleanGetValue((focusedValue as! CFBoolean))
            },
            roles: { element in
                var roleValue: CFTypeRef?, subroleValue: CFTypeRef?
                guard AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &roleValue) == .success,
                      let role = roleValue as? String else { throw refuse() }
                let result = AXUIElementCopyAttributeValue(element, kAXSubroleAttribute as CFString, &subroleValue)
                guard result == .success || result == .noValue || result == .attributeUnsupported,
                      result != .success || subroleValue is String else { throw refuse() }
                return (role, result == .success ? subroleValue as? String : nil)
            },
            children: { element in
                var childrenValue: CFTypeRef?
                let result = AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &childrenValue)
                if result == .noValue || result == .attributeUnsupported { return nil }
                guard result == .success, let childrenValue, let children = childrenValue as? [AXUIElement] else { throw refuse() }
                return children
            },
            identity: { AnyHashable(CFHash($0)) },
            expired: { ProcessInfo.processInfo.systemUptime >= deadline },
            refuse: refuse)
    }

    /// Physical-event counters only. Synthetic events from a private source still require real-device attribution
    /// testing; if the OS treats them as HID activity this safely refuses the next guard rather than guessing.
    /// `requireIdle: false` reads the counters while the person may be using the Mac (background input and observation
    /// do not share the pointer with them); pointer input still compares them and requires the idle age first.
    @MainActor public static func physicalEvidence(requireIdle: Bool = true) throws -> String {
        if requireIdle { try requireGeneral() } else { try requireConsentEnvironment() }
        return try checkedPhysicalCounters()
    }
    /// Bracket the foreground and physical sample together. Both are taken inside the same
    /// consent checks, with no await, AX read or input between them.
    @MainActor static func observationEvidence() throws -> (ScopeApplicationIdentity, String) {
        try requireConsentEnvironment()
        let foreground = try currentForegroundIdentity()
        return (foreground, try checkedPhysicalCounters())
    }
    @MainActor private static func checkedPhysicalCounters() throws -> String {
        let counts = physicalCounters()
        guard counts.contains(where: { $0 != 0 }) else { throw ControlError.refuse("human-state-unavailable") }
        try requireConsentEnvironment()
        return counts.map(String.init).joined(separator: ",")
    }
    // kCGAnyInputEventType is documented for elapsed time, not the counter API. Read documented individual
    // input-event counters and compare the whole vector. Synthetic-event attribution requires real-device tests.
    // Order matches ScopedGuardSample.counterNames.
    static let physicalEventTypes: [CGEventType] = [.keyDown, .keyUp, .flagsChanged, .mouseMoved, .leftMouseDown, .leftMouseUp,
        .rightMouseDown, .rightMouseUp, .otherMouseDown, .otherMouseUp, .leftMouseDragged, .rightMouseDragged,
        .otherMouseDragged, .scrollWheel]
    /// The raw counter vector, with no check. Only checkedPhysicalCounters decides; diagnostics merely compare readings.
    static func physicalCounters() -> [UInt32] {
        physicalEventTypes.map { CGEventSource.counterForEventType(.hidSystemState, eventType: $0) }
    }
    /// The counter vector inside an observation's physicalEvidence string, or nil when it is not exactly that shape.
    static func physicalCounters(evidence: String) -> [UInt32]? {
        let parts = evidence.split(separator: ",", omittingEmptySubsequences: false)
        let values = parts.compactMap { UInt32($0) }
        return values.count == physicalEventTypes.count && parts.count == values.count ? values : nil
    }
    /// The foreground process generation and the consent environment (unlocked, no secure input), with no claim about
    /// whether the person is using the Mac: observation and capture bind this across their awaits. Background input
    /// never shares the pointer or keyboard focus with the person, so their activity does not void what was seen.
    @MainActor public static func foregroundEvidence(allowProtectedForeground: Bool = false) throws -> String {
        try requireConsentEnvironment()
        let app = try currentForegroundIdentity()
        if !allowProtectedForeground && ScopedProtectedTargets.refuses(bundleId: app.bundleId) {
            throw ControlError.refuse("protected-foreground")
        }
        return "\(app.pid):\(app.processStart)"
    }
    /// Capture evidence also binds the foreground generation across awaits.
    @MainActor public static func humanEvidence(allowProtectedForeground: Bool = false) throws -> String {
        let physical = try physicalEvidence()
        let app = try currentForegroundIdentity()
        if !allowProtectedForeground && ScopedProtectedTargets.refuses(bundleId: app.bundleId) {
            throw ControlError.refuse("protected-foreground")
        }
        return "\(app.pid):\(app.processStart):" + physical
    }

    /// Snapshot all active physical display IDs and their geometry. A missing, duplicate or malformed screen fails.
    @MainActor public static func displayLayout() throws -> [ScopedOSDisplay] {
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0, count <= 32 else {
            throw ControlError.refuse("display-unavailable")
        }
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count)), actual: UInt32 = 0
        guard CGGetActiveDisplayList(count, &ids, &actual) == .success, actual == count,
              Set(ids).count == ids.count, !ids.contains(0) else { throw ControlError.refuse("display-unavailable") }
        return try ids.sorted().map { id in
            let frame = CGDisplayBounds(id), pixels = CGDisplayPixelsWide(id), heightPixels = CGDisplayPixelsHigh(id), rotation = CGDisplayRotation(id)
            guard frame.origin.x.isFinite, frame.origin.y.isFinite, frame.width.isFinite, frame.height.isFinite,
                  frame.width > 0, frame.height > 0, pixels > 0, heightPixels > 0, rotation.isFinite else {
                throw ControlError.refuse("display-unavailable")
            }
            let scale = Double(pixels) / Double(frame.width)
            let heightScale = Double(heightPixels) / Double(frame.height)
            guard scale.isFinite, scale > 0, heightScale.isFinite,
                  abs(scale - heightScale) <= max(scale, heightScale) * 0.05 else { throw ControlError.refuse("display-unavailable") }
            return ScopedOSDisplay(nativeID: id, frame: frame, scale: scale, rotation: rotation)
        }
    }

    /// CGWindowList is ordered front to back. Any visible window whose bounds/owner cannot be proven aborts rather
    /// than being skipped: doing otherwise could click through an opaque security or password overlay.
    @MainActor static func visibleWindows() throws -> [ScopedOSWindow] {
        guard let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            throw ControlError.refuse("window-list-unavailable")
        }
        var result: [ScopedOSWindow] = []
        for row in rows {
            guard let id = (row[kCGWindowNumber as String] as? NSNumber)?.uint32Value, id > 0,
                  let pid = (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value, pid > 0,
                  let layer = (row[kCGWindowLayer as String] as? NSNumber)?.intValue,
                  let bounds = row[kCGWindowBounds as String] as? [String: Any],
                  let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary),
                  let alpha = (row[kCGWindowAlpha as String] as? NSNumber)?.doubleValue,
                  alpha.isFinite, alpha >= 0, alpha <= 1,
                  frame.origin.x.isFinite, frame.origin.y.isFinite, frame.width.isFinite, frame.height.isFinite,
                  frame.width >= 0, frame.height >= 0 else { throw ControlError.refuse("window-list-unavailable") }
            if alpha == 0 || frame.width == 0 || frame.height == 0 { continue }
            result.append(ScopedOSWindow(id: id, pid: pid, frame: frame, alpha: alpha, layer: layer,
                                         title: row[kCGWindowName as String] as? String))
        }
        return result
    }

    /// The input target at `point`. `hitPID` is the process the window server's accessibility hit-test says receives
    /// input there; the front-to-back window list must agree. The first window under the point is not the target by
    /// itself: the Dock keeps a display-sized layer-20 sheet in front of every app that passes events through outside
    /// its tiles. Only such a verified sheet (`systemOverlay`) is looked through, and only when the hit-test names
    /// another process. When it names the sheet's owner while any other window lies beneath, a tile cannot be told
    /// from a pass-through, so it refuses. Any other disagreement, an unverifiable owner or a protected target refuses.
    /// During this engine's own drag, the source's drag image (`dragImage`) is looked through the same way, once, and only
    /// when the hit-test names another process; over the source itself the image stays the window in front, as before.
    static func pointTarget(at point: CGPoint, hitPID: Int32, windows: [ScopedOSWindow], displays: [ScopedOSDisplay],
                            systemOverlay: (ScopedOSWindow, [ScopedOSDisplay]) -> Bool,
                            dragImage: (ScopedOSWindow, [ScopedOSDisplay]) -> Bool = { _, _ in false },
                            resolve: (Int32) throws -> ScopeApplicationIdentity) throws -> ScopeApplicationIdentity {
        guard point.x.isFinite, point.y.isFinite, hitPID > 0 else { throw ControlError.refuse("target-unavailable") }
        var overlayOwners = Set<Int32>(), beneath: ScopedOSWindow?, lookedThroughDrag = false
        for window in windows where window.frame.contains(point) {
            if systemOverlay(window, displays) { overlayOwners.insert(window.pid); continue }
            if !lookedThroughDrag, window.pid != hitPID, dragImage(window, displays) { lookedThroughDrag = true; continue }
            beneath = window; break
        }
        if let beneath { guard beneath.pid == hitPID else { throw ControlError.refuse("target-unavailable") } }
        else { guard overlayOwners.contains(hitPID) else { throw ControlError.refuse("target-unavailable") } }
        let target = try resolve(hitPID)
        guard target.pid == hitPID, !ScopedProtectedTargets.refuses(bundleId: target.bundleId) else {
            throw ControlError.refuse("protected-target")
        }
        return target
    }

    /// The Dock's transparent full-display sheet, by shape only: Dock window level, the exact frame of one active
    /// display and the observed title. The real caller also requires an Apple-signed com.apple.dock owner.
    static func dockSheet(_ window: ScopedOSWindow, displays: [ScopedOSDisplay]) -> Bool {
        guard window.title == "Dock", window.layer == Int(CGWindowLevelForKey(.dockWindow)) else { return false }
        return fillsOneDisplay(window, displays: displays)
    }

    /// Notification Center's transparent full-display sheet, by shape only (measured 2026-12-13 on 1호, macOS 26: while a
    /// banner stays on screen — 「Google Password Required」 never leaves by itself — com.apple.notificationcenterui keeps a
    /// window titled "Notification Center" at layer 21, one level above the Dock's, with the exact frame of the display, in
    /// front of every app; the accessibility hit-test names the app beneath everywhere outside the banners). Unexempted,
    /// every coordinate click on any app refused `target-unavailable` for as long as the banner stayed, so the desktop
    /// effort helper could never open a picker. Looked through by the same rules as the Dock sheet: only when the hit-test
    /// names another process, whose window must be the one beneath; a click on a banner itself still refuses. The real
    /// caller also requires an Apple-signed com.apple.notificationcenterui owner.
    static func notificationSheet(_ window: ScopedOSWindow, displays: [ScopedOSDisplay]) -> Bool {
        guard window.title == "Notification Center", window.layer == Int(CGWindowLevelForKey(.dockWindow)) + 1 else { return false }
        return fillsOneDisplay(window, displays: displays)
    }

    private static func fillsOneDisplay(_ window: ScopedOSWindow, displays: [ScopedOSDisplay]) -> Bool {
        displays.contains { display in
            abs(window.frame.minX - display.frame.minX) <= 1 && abs(window.frame.minY - display.frame.minY) <= 1 &&
                abs(window.frame.width - display.frame.width) <= 1 && abs(window.frame.height - display.frame.height) <= 1
        }
    }

    /// The image of the item this engine's own drag carries (measured 2026-11-23 on 3호, macOS 26: a Finder file drag
    /// showed a new untitled Finder window at the dragging level 500, alpha 1, the exact frame of the display, in front of
    /// everything at every point, while the accessibility hit-test kept naming the app beneath). Unexempted, every
    /// midpoint of a drag from one app to another refused, because the window in front and the hit-test disagree.
    /// It must belong to the drag source, must not have been on screen before the button went down, and needs the
    /// dragging level, an empty title and one display's exact frame. The real caller also checks the source's generation.
    static func dragImage(_ window: ScopedOSWindow, source: ScopedDragSource, displays: [ScopedOSDisplay]) -> Bool {
        guard window.pid == source.target.pid, !source.windowsBefore.contains(window.id),
              window.layer == Int(CGWindowLevelForKey(.draggingWindow)), (window.title ?? "").isEmpty else { return false }
        return displays.contains { display in
            abs(window.frame.minX - display.frame.minX) <= 1 && abs(window.frame.minY - display.frame.minY) <= 1 &&
                abs(window.frame.width - display.frame.width) <= 1 && abs(window.frame.height - display.frame.height) <= 1
        }
    }

    /// The drag source at the start point of this engine's own drag and the windows on screen, read just before its
    /// button goes down (see `ScopedDragSource`). The start point is checked as any point after the action's own event.
    @MainActor static func dragSource(at point: CGPoint) throws -> ScopedDragSource {
        let target = try pointTargetIdentity(at: point, requireIdle: false)
        return ScopedDragSource(target: target, windowsBefore: Set(try visibleWindows().map(\.id)))
    }

    /// The process the window server routes input at `point` to, from the system-wide accessibility hit-test. A timeout
    /// set on the system-wide element is this process's global AX timeout; it is bounded so an unresponsive app refuses
    /// quickly and is reset to the default before returning. Elements given their own timeout elsewhere keep it.
    @MainActor static func accessibilityHitPID(at point: CGPoint) throws -> Int32 {
        guard point.x.isFinite, point.y.isFinite else { throw ControlError.refuse("target-unavailable") }
        let system = AXUIElementCreateSystemWide()
        guard AXUIElementSetMessagingTimeout(system, 0.25) == .success else { throw ControlError.refuse("target-unavailable") }
        defer { _ = AXUIElementSetMessagingTimeout(system, 0) }
        var element: AXUIElement?, pid: pid_t = 0
        guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &element) == .success, let element,
              AXUIElementGetPid(element, &pid) == .success, pid > 0 else { throw ControlError.refuse("target-unavailable") }
        return pid
    }

    /// Resolve and re-check the input target at `point` (see `pointTarget`). The hit-test, the windows under the point,
    /// the display layout and every process generation involved must be unchanged across the check.
    /// `requireIdle: false` is for a check after this action's own event (its idle age is the action's, not the person's)
    /// and for background input, which does not move the pointer. `drag` is this engine's own drag in progress: only then
    /// is its source's drag image looked through, and the source process must be the same one across the check.
    @MainActor public static func pointTargetIdentity(at point: CGPoint, requireIdle: Bool = true) throws -> ScopeApplicationIdentity {
        try pointTargetIdentity(at: point, requireIdle: requireIdle, drag: nil)
    }
    @MainActor static func pointTargetIdentity(at point: CGPoint, requireIdle: Bool, drag: ScopedDragSource?) throws -> ScopeApplicationIdentity {
        if requireIdle { try requireGeneral() } else { try requireConsentEnvironment() }
        let displays = try displayLayout()
        guard displays.filter({ $0.frame.contains(point) }).count == 1 else { throw ControlError.refuse("coordinate-unavailable") }
        let windows = try visibleWindows()
        let hit = try accessibilityHitPID(at: point)
        var overlays: [Int32: (identifier: String, start: UInt64)] = [:], pointers: [Int32: UInt64] = [:], lookedThroughDrag = false
        let clickThrough = ScopedOwnStatusWindows.clickThroughIDs, shields = ScopedOwnStatusWindows.shieldIDs
        let ownPid = ProcessInfo.processInfo.processIdentifier
        let result = try pointTarget(at: point, hitPID: hit, windows: windows, displays: displays, systemOverlay: { window, displays in
            // Control's registered click-through windows: the bar's at the status level, a held window's edges at the ordinary
            // level directly above it (ControlBar.refreshOutlines, 2026-11-22). Input passes through both, as through a shield.
            if ownStatusWindow(window, ownPid: ownPid, ids: clickThrough) || ownShield(window, ownPid: ownPid, ids: shields.union(clickThrough)) { return true }
            // Input passes through the pointer's own window to the window beneath it, which must be the hit-test owner.
            if pointerWindow(window), let start = verifiedCompositor(window.pid) { pointers[window.pid] = start; return true }
            if dockSheet(window, displays: displays), let start = verifiedApple(window.pid, identifier: "com.apple.dock") {
                overlays[window.pid] = ("com.apple.dock", start); return true
            }
            if notificationSheet(window, displays: displays), let start = verifiedApple(window.pid, identifier: "com.apple.notificationcenterui") {
                overlays[window.pid] = ("com.apple.notificationcenterui", start); return true
            }
            return false
        }, dragImage: { window, displays in
            guard let drag, dragImage(window, source: drag, displays: displays),
                  ProcessGeneration.start(window.pid).map(String.init) == drag.target.processStart else { return false }
            lookedThroughDrag = true; return true
        }, resolve: { try identity(pid: $0) })
        try requireConsentEnvironment()
        guard try displayLayout() == displays else { throw ControlError.refuse("display-changed") }
        guard ScopedGuardDiagnostics.unchanged(sameExceptOwn(windows.filter({ $0.frame.contains(point) }), (try visibleWindows()).filter({ $0.frame.contains(point) }), ownPid: ownPid), at: .pointerWindows),
              ScopedGuardDiagnostics.unchanged(try accessibilityHitPID(at: point) == hit, at: .pointerHit),
              ScopedGuardDiagnostics.unchanged(ProcessGeneration.start(result.pid).map(String.init) == result.processStart, at: .pointerGeneration),
              ScopedGuardDiagnostics.unchanged(overlays.allSatisfy({ verifiedApple($0.key, identifier: $0.value.identifier) == $0.value.start }), at: .pointerDockGeneration),
              ScopedGuardDiagnostics.unchanged(pointers.allSatisfy({ verifiedCompositor($0.key) == $0.value }), at: .pointerCompositorGeneration),
              ScopedGuardDiagnostics.unchanged(!lookedThroughDrag || drag.map({ ProcessGeneration.start($0.target.pid).map(String.init) == $0.target.processStart }) == true,
                                               at: .pointerDragGeneration) else {
            throw ControlError.refuse("target-changed")
        }
        return result
    }

    /// Known ordinary Control windows can remain behind another app; the capture filter excludes them and point
    /// operations independently check the actual topmost target. System authentication surfaces and protected
    /// higher-level overlays other than AgentsToZ's own always-on-top window still block; unknown owners fail closed.
    /// Only three tightly bounded observed compositor decorations are exempt from global overlay refusal. They are
    /// never an input target. A title or layer alone is not an identity: the real caller also verifies Apple signing.
    static func compositorDecoration(_ window: ScopedOSWindow, displays: [ScopedOSDisplay],
                                     windows: [ScopedOSWindow] = []) -> Bool {
        let cursorLayer = Int(CGWindowLevelForKey(.cursorWindow))
        for display in displays where display.frame.intersects(window.frame) {
            if pointerWindow(window) || menuBarWindow(window, on: display) { return true }
            guard window.title == "StatusIndicator", window.layer == cursorLayer,
                  window.frame.width > 0, window.frame.width <= 64,
                  window.frame.height > 0, window.frame.height <= 64 else { continue }
            if abs(window.frame.minY - display.frame.minY) <= 5 { return true }
            // A taller menu bar can center the indicator more than five points below the display edge.
            // Both windows come from the same snapshot and must belong to the same verified WindowServer process.
            if windows.contains(where: { menu in
                menu.pid == window.pid && menu.frame.contains(window.frame) && menuBarWindow(menu, on: display)
            }) { return true }
        }
        return false
    }
    private static func menuBarWindow(_ window: ScopedOSWindow, on display: ScopedOSDisplay) -> Bool {
        window.title == "Menubar" && window.layer == Int(CGWindowLevelForKey(.mainMenuWindow)) &&
            abs(window.frame.minX - display.frame.minX) <= 2 && abs(window.frame.minY - display.frame.minY) <= 2 &&
            abs(window.frame.width - display.frame.width) <= 2 && window.frame.height > 0 && window.frame.height <= 80
    }
    /// The mouse pointer, when the compositor draws it as its own window (measured 2026-10-31 on macOS 26.7: WindowServer
    /// window 4, 「Cursor」, cursor level, 28×40 at the pointer, while a screen capture was running). It follows the
    /// pointer anywhere, so the frame is bounded by size only (an enlarged accessibility pointer stays under 256 pt).
    /// Unexempted, it refused every v2 capture and action as `protected-overlay`, and a point under it as another owner.
    static func pointerWindow(_ window: ScopedOSWindow) -> Bool {
        window.title == "Cursor" && window.layer == Int(CGWindowLevelForKey(.cursorWindow)) &&
            window.frame.width > 0 && window.frame.width <= 256 && window.frame.height > 0 && window.frame.height <= 256
    }
    static func verifiedCompositor(_ pid: Int32) -> UInt64? { verifiedApple(pid, identifier: "com.apple.WindowServer") }
    /// The process generation of an Apple-anchored process with exactly this signing identifier, or nil.
    static func verifiedApple(_ pid: Int32, identifier: String) -> UInt64? {
        guard pid > 0, identifier.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "." }),
              let start = ProcessGeneration.start(pid) else { return nil }
        var code: SecCode?, requirement: SecRequirement?
        let attrs = [kSecGuestAttributePid: pid] as CFDictionary
        guard SecCodeCopyGuestWithAttributes(nil, attrs, [], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString("anchor apple and identifier \"\(identifier)\"" as CFString, [], &requirement) == errSecSuccess,
              let requirement, SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess,
              ProcessGeneration.start(pid) == start else { return nil }
        return start
    }
    public static func isVerifiedCompositor(_ identity: ScopeApplicationIdentity) -> Bool {
        identity.bundleId == "com.apple.WindowServer" && verifiedCompositor(identity.pid).map(String.init) == identity.processStart
    }
    /// AgentsToZ's always-on-top 「아젠투지 호출」 window is an ordinary activating window kept in front, so it gets the
    /// rule its sibling windows already get: the capture filter excludes it, a point on it resolves to AgentsToZ and is
    /// refused, and it can take keys only while AgentsToZ is frontmost, which is protected-foreground. Refusing everything
    /// while it was visible anywhere protected nothing more. Only the main app's exact bundle at always-on-top levels
    /// qualifies: tao sets level 5 (its `kCGFloatingWindowLevelKey` key used as a level; measured on that window
    /// 2026-10-28), and 3 is the real floating level should tao correct it. Control and every other protected app keep
    /// blocking above layer 0; security surfaces block at any layer. A nonactivating panel takes keys without its app
    /// being frontmost; an AgentsToZ window made that way must not get this exemption.
    static let ownAlwaysOnTopLayers: Set<Int> = [Int(CGWindowLevelForKey(.floatingWindow)), 5]
    static func ownAlwaysOnTop(_ window: ScopedOSWindow, owner: ScopeApplicationIdentity) -> Bool {
        owner.bundleId.lowercased() == "com.intenet.agentstozbycs" && ownAlwaysOnTopLayers.contains(window.layer)
    }
    /// Control's own control bar (AgentsToZControl/ControlBar.swift) shows who holds the Mac while a grant is open, so it is
    /// up during every capture and action. It is a borderless panel that can never become key or main — no key the AI
    /// sends can reach it — and a point on it still resolves to Control and is refused (protected-target); the capture
    /// filter excludes Control as before. Only the window numbers this process registered for the bar, owned by this
    /// process, at the status-bar level the bar uses, are exempt. Every other Control window keeps blocking above layer 0.
    /// The bar moved up to the status level after another app's floating window covered it on 1호 (2026-10-31); the floating
    /// level stays accepted because 1637 shipped the bar there by mistake and every action was then refused as an overlay.
    static let ownStatusLayers: Set<Int> = [Int(CGWindowLevelForKey(.statusWindow)), Int(CGWindowLevelForKey(.floatingWindow))]
    static func ownStatusWindow(_ window: ScopedOSWindow, ownPid: Int32, ids: Set<UInt32>) -> Bool {
        window.pid == ownPid && ids.contains(window.id) && ownStatusLayers.contains(window.layer)
    }
    /// One of Control's shields: its own registered window at the ordinary level, never another app's.
    static func ownShield(_ window: ScopedOSWindow, ownPid: Int32, ids: Set<UInt32>) -> Bool {
        window.pid == ownPid && ids.contains(window.id) && window.layer == 0
    }
    @MainActor static func noProtectedOverlays(windows: [ScopedOSWindow], displays: [ScopedOSDisplay],
                                               resolve: (Int32) throws -> ScopeApplicationIdentity,
                                               compositor: (ScopedOSWindow, [ScopedOSDisplay]) -> Bool = { _, _ in false },
                                               ownStatus: Set<UInt32>? = nil) throws -> [Int32: ScopeApplicationIdentity] {
        var identities: [Int32: ScopeApplicationIdentity] = [:]
        let statusIds = ownStatus ?? ScopedOwnStatusWindows.ids, ownPid = ProcessInfo.processInfo.processIdentifier
        for window in windows where displays.contains(where: { $0.frame.intersects(window.frame) }) {
            if compositor(window, displays) { continue }
            if ownStatusWindow(window, ownPid: ownPid, ids: statusIds) { continue }
            let app: ScopeApplicationIdentity
            if let known = identities[window.pid] { app = known }
            else { app = try resolve(window.pid); identities[window.pid] = app }
            // Authentication, consent and security prompts block at any layer (ScopedProtectedTargets.securitySurfaces).
            guard app.pid == window.pid, !ScopedProtectedTargets.blocksWhileVisible(bundleId: app.bundleId),
                  !(window.layer > 0 && ScopedProtectedTargets.refuses(bundleId: app.bundleId) && !ownAlwaysOnTop(window, owner: app)) else {
                throw ControlError.refuse("protected-overlay")
            }
        }
        return identities
    }
    /// Two reads of the window list are the same for every guard when only window alpha moved: no rule reads alpha, and a
    /// fully transparent window is already out of the list (`visibleWindows`). A fading tooltip or Control's own bar fading
    /// in or out therefore gives the same verdict on both reads. Measured 3호 2026-11-23: Calculator's tooltip under the
    /// resting pointer faded out over ~260 ms (alpha every 40–60 ms) while the AI dragged a file onto Calculator; no read
    /// matched the next, and the drag halted at step overlay-windows, reported as a takeover with nobody at the Mac.
    static func sameExceptAlpha(_ a: [ScopedOSWindow], _ b: [ScopedOSWindow]) -> Bool {
        a.count == b.count && zip(a, b).allSatisfy {
            $0.id == $1.id && $0.pid == $1.pid && $0.frame == $1.frame && $0.layer == $1.layer && $0.title == $1.title
        }
    }
    /// Two reads that differ only in Control's own windows (its bar, a held window's edges, tag and shield). Control draws
    /// these itself, so such a difference does not show the screen moving under a check. Real run 2026-12-15 07:58 (v4444,
    /// 1호): the desktop effort helper's first click on Paseo started the outline around Paseo's window; its panels came
    /// in while the overlay check read the window list, no two reads matched within the attempts, and the click was
    /// refused `target-changed` at step overlay-windows. Each retry restarted the outline the same way, and the helper held.
    /// Callers still check the newest list (stableWindowCheck) or re-read the hit-test (pointTargetIdentity), so a
    /// Control window that would be refused, or one that now answers the hit-test, is still refused.
    static func sameExceptOwn(_ a: [ScopedOSWindow], _ b: [ScopedOSWindow], ownPid: Int32) -> Bool {
        sameExceptAlpha(a.filter { $0.pid != ownPid }, b.filter { $0.pid != ownPid })
    }
    /// How many times the overlay check reads the window list when it keeps changing, and how long it waits between reads.
    static let overlayStabilityAttempts = 4
    static let overlaySettleMicroseconds: useconds_t = 40_000
    /// Checks a window list that may change while it is checked, e.g. when the app just clicked opens a tooltip.
    ///
    /// Before 2026-11-07 the overlay check read the list twice and refused unless both reads were identical. A tooltip
    /// opened after the mouse-down therefore failed the check between down and up, and the dispatcher reported that as
    /// a human takeover and halted the grant, although nobody had touched the Mac. Each attempt checks the list it read
    /// and passes only if the next read is identical, so a pass still means "a list that held still while it was checked
    /// has no protected window". A protected window that appears is refused by `check` on the next attempt, and a list
    /// that never settles within the attempts is refused as before (`target-changed` at step overlay-windows).
    /// "Identical" ignores alpha alone (`sameExceptAlpha`). When only Control's own windows changed (`sameExceptOwn`), every
    /// other window held still and the newest list is checked too, so it passes only if that list passes as well.
    @MainActor static func stableWindowCheck<T>(attempts: Int = overlayStabilityAttempts,
                                                ownPid: Int32? = ProcessInfo.processInfo.processIdentifier,
                                                read: () throws -> [ScopedOSWindow],
                                                settle: () -> Void = { usleep(overlaySettleMicroseconds) },
                                                check: ([ScopedOSWindow]) throws -> T) throws -> T {
        var windows = try read()
        for attempt in 1...max(1, attempts) {
            let result = try check(windows)
            let again = try read()
            if sameExceptAlpha(again, windows) { return result }
            if let ownPid, sameExceptOwn(again, windows, ownPid: ownPid) { return try check(again) }
            guard attempt < attempts else { break }
            windows = again
            settle()
        }
        _ = ScopedGuardDiagnostics.unchanged(false, at: .overlayWindows)
        throw ControlError.refuse("target-changed")
    }
    // A command typed into Live Call leaves the signed main app in front. An AX button press
    // or an empty-field value write to *another* app never needs to type into that foreground.
    // This is separate from focus-app: no prefix match, no Control windows, no raw input.
    static func allowsBackgroundElement(observed: ScopeApplicationIdentity?, front: ScopeApplicationIdentity,
                                        target: ScopeApplicationIdentity, operation: String, action: String,
                                        role: String, dialog: Bool, empty: Bool) -> Bool {
        guard operation == "scope-act", observed == front, front.teamId == HelperSigning.team,
              front.bundleId == HelperSigning.appIdentifier, target.pid != front.pid, !dialog,
              !RefusedTargets.refuses(bundle: target.bundleId) else { return false }
        switch action {
        case "press": return role == "AXButton" || role == "AXRow"
        case "close": return role == "AXWindow"
        case "set-value": return empty && (role == "AXTextField" || role == "AXTextArea")
        default: return false
        }
    }
    struct BackgroundElement {
        let observed: ScopeApplicationIdentity
        let target: ScopeApplicationIdentity
        let action: String
        let role: String
        let dialog: Bool
        let empty: Bool
    }
    @MainActor public static func requireNoProtectedOverlays(allowOwnForeground: Bool = false, requireScreenRecording: Bool = true) throws {
        try requireNoProtectedOverlays(allowOwnForeground: allowOwnForeground, requireScreenRecording: requireScreenRecording,
                                       backgroundElement: nil)
    }
    @MainActor static func requireNoProtectedOverlays(allowOwnForeground: Bool = false, requireScreenRecording: Bool = true,
                                                      backgroundElement: BackgroundElement?) throws {
        try requireConsentEnvironment(requireScreenRecording: requireScreenRecording)
        let foreground = try currentForegroundIdentity()
        let own = foreground.bundleId.lowercased() == "com.intenet.agentstozbycs" ||
            foreground.bundleId.lowercased().hasPrefix("com.intenet.agentstozbycs.")
        if let backgroundElement, foreground != backgroundElement.observed { throw ControlError.refuse("target-changed") }
        let fromCall = backgroundElement.map { input in
            allowsBackgroundElement(observed: input.observed, front: foreground, target: input.target,
                operation: "scope-act", action: input.action, role: input.role, dialog: input.dialog, empty: input.empty)
        } ?? false
        guard !ScopedProtectedTargets.refuses(bundleId: foreground.bundleId) || (allowOwnForeground && own) || fromCall else {
            throw ControlError.refuse("protected-foreground")
        }
        let displays = try displayLayout()
        var compositors: [Int32: UInt64] = [:]
        let identities = try stableWindowCheck(read: { try visibleWindows() }) { windows in
            compositors = [:]
            let identities = try noProtectedOverlays(windows: windows, displays: displays, resolve: { try identity(pid: $0) }, compositor: { window, displays in
                guard compositorDecoration(window, displays: displays, windows: windows),
                      let start = verifiedCompositor(window.pid) else { return false }
                compositors[window.pid] = start; return true
            })
            try requireConsentEnvironment(requireScreenRecording: requireScreenRecording)
            guard try displayLayout() == displays else { throw ControlError.refuse("display-changed") }
            return identities
        }
        if fromCall, try currentForegroundIdentity() != foreground { throw ControlError.refuse("target-changed") }
        guard ScopedGuardDiagnostics.unchanged(identities.values.allSatisfy({ ProcessGeneration.start($0.pid).map(String.init) == $0.processStart }), at: .overlayGeneration),
              ScopedGuardDiagnostics.unchanged(compositors.allSatisfy({ verifiedCompositor($0.key) == $0.value }), at: .overlayCompositorGeneration) else {
            throw ControlError.refuse("target-changed")
        }
    }
}
