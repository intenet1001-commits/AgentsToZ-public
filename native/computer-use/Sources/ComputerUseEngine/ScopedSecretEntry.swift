import AppKit
import ApplicationServices
import Carbon
import ComputerUseApproval
import ComputerUseControlCore
import CoreGraphics
import Foundation
import Security

/// The native half of the person's secret entry window (ComputerUseControlCore/SecretEntry.swift; phase 1, this Mac only).
///
/// `pin` fixes the target the moment the AI asks: the front app the AI observed (by signed identity and process
/// generation), its focused window (by window number) and that window's focused password field. It reads where the value
/// would go itself — the web page's origin for a field in a page, the app's code signer — and refuses a page it cannot
/// name, an app without a developer or Apple signature, and an app started for debugging or automation or under the
/// AgentsToZ app that asked. `type` runs after the person's own 「입력」: it checks everything again, then types what the
/// person entered as key codes of the ASCII-capable layout, posted to the pinned process only, one key at a time: before
/// every key it reads the whole re-check list again, and after every key it waits until the field shows one more
/// character. It wipes the bytes when it returns.
///
/// Nothing here shows a window, reads the field's value (only its character count and insertion point), keeps the
/// person's bytes after `type` returns, or hands them to anything but the key events themselves. Protected apps and the
/// OS authentication windows stay refused by the scope rule (`ScopedNativeSession.allows`) and the overlay rule, exactly
/// as for every other AI action.
@MainActor
public final class ScopedSecretEntry {
    public let identity: ScopeApplicationIdentity
    /// What the window shows: Control's own readings (web origin, signer) and the app's own words, cleaned.
    public let shown: SecretEntryDestinationView
    public let windowNumber: UInt32
    /// The AgentsToZ app that asked (the grant's owner): a process under it is not a target.
    private let owner: Int32
    private let application: AXUIElement
    private let window: AXUIElement
    private let element: AXUIElement
    /// The on-screen window list the last full overlay check passed; while it is unchanged the check holds.
    private var clearWindows: [ScopedOSWindow]?

    private init(identity: ScopeApplicationIdentity, shown: SecretEntryDestinationView, windowNumber: UInt32, owner: Int32,
                 application: AXUIElement, window: AXUIElement, element: AXUIElement) {
        self.identity = identity; self.shown = shown; self.windowNumber = windowNumber; self.owner = owner
        self.application = application; self.window = window; self.element = element
    }

    /// Pins the target, or throws the code that refuses it (SecretEntryOutcome.refusal maps it to the AI's reason).
    /// `observedPid`/`observedStart` are the front app of the AI's own observation (the host sends them): any other app,
    /// or a new process of it, is refused. Secure Event Input is expected here (the target's own password field holds
    /// it), so this does not use the general consent guard that refuses it; it checks the parts that matter itself.
    public static func pin(scope: ScopeApprovalScope, observedPid: Int32, observedStart: String, owner: Int32) throws -> ScopedSecretEntry {
        guard !NSScreen.screens.isEmpty else { throw ControlError.refuse("no-human-surface") }
        guard ScopedOSGuard.screenUnlocked() else { throw ControlError.refuse("locked") }
        guard ComputerUseEngine.accessibilityTrusted else { throw ControlError.refuse("permission-unavailable") }
        let front = try ScopedOSGuard.currentForegroundIdentity()
        // The same rule as every action: a protected app (Control, system authentication and consent windows, the
        // Passwords app …) is never a target, and an app scope admits only its own approved process.
        guard ScopedNativeSession.allows(front, in: scope) else {
            throw ControlError.refuse(ScopedProtectedTargets.refuses(bundleId: front.bundleId) ? "protected-target" : "target-changed")
        }
        // The app in front is the one the AI looked at, not whatever came forward since.
        guard front.pid == observedPid, front.processStart == observedStart else { throw ControlError.refuse("target-changed") }
        // Signed by Apple, for the Mac App Store or with a Developer ID (read from the signature; never a development build).
        guard let signature = signature(of: front) else { throw ControlError.refuse("untrusted-signer") }
        let application = AXUIElementCreateApplication(front.pid)
        guard AXUIElementSetMessagingTimeout(application, 0.15) == .success else { throw ControlError.refuse("window-gone") }
        // Not open to another program: launch switches, the asking app's own process tree, its developer tools or an
        // extension page, Apple Events allowed to run JavaScript.
        guard !instrumented(front, owner: owner, application: application) else { throw ControlError.refuse("automated-target") }
        guard let window = focusedWindow(of: application, pid: front.pid), let number = windowNumber(of: window) else {
            throw ControlError.refuse("window-gone")
        }
        let (element, role, subrole) = try ScopedOSGuard.focusedElement(of: front.pid)
        guard SecretEntrySecureRole.isSecure(role: role, subrole: subrole) else { throw ControlError.refuse("not-secure-field") }
        guard belongs(element, to: window) else { throw ControlError.refuse("target-changed") }
        let origin = try destination(of: element, in: window, bundleId: front.bundleId)
        // A Developer ID app's own field: Apple notarized that app (a web page is judged by its origin instead).
        if SecretEntrySigner.needsNotarization(signature.kind, webPage: origin != nil),
           !satisfies(signature.staticCode, SecretEntrySigner.notarizedRequirement) {
            throw ControlError.refuse("untrusted-signer")
        }
        _ = try overlayCheck()
        guard ProcessGeneration.start(front.pid).map(String.init) == front.processStart,
              frontmost(application, pid: front.pid) else { throw ControlError.refuse("target-changed") }
        let name = SecretEntryText.displayed(NSRunningApplication(processIdentifier: front.pid)?.localizedName ?? front.bundleId, limit: 60)
        let shown = SecretEntryDestinationView(origin: origin, signer: signature.display, appName: name, windowTitle: title(of: window))
        return ScopedSecretEntry(identity: front, shown: shown, windowNumber: number, owner: owner,
                                 application: application, window: window, element: element)
    }

    /// The keys of the ASCII-capable layout a password field types with, as the lock-screen injector reads them
    /// (ScreenHost/InputInjector.swift `LockScreenKeys`); US ANSI when the system names none.
    public static func keys() -> SecretEntryKeys {
        if let source = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
           let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) {
            let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
            let table = data.withUnsafeBytes { buffer -> SecretEntryKeys? in
                guard let layout = buffer.baseAddress?.assumingMemoryBound(to: UCKeyboardLayout.self) else { return nil }
                return SecretEntryKeys.from { code, shift in translate(layout, code: code, shift: shift) }
            }
            if let table, table.count >= 80 { return table }
        }
        return .usANSI
    }
    nonisolated private static func translate(_ layout: UnsafePointer<UCKeyboardLayout>, code: UInt16, shift: Bool) -> String? {
        var dead: UInt32 = 0, length = 0
        var chars = [UniChar](repeating: 0, count: 4)
        let modifiers: UInt32 = shift ? UInt32(shiftKey >> 8) & 0xFF : 0
        let status = UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), modifiers, UInt32(LMGetKbdType()),
                                    OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, chars.count, &length, &chars)
        guard status == noErr, length > 0 else { return nil }
        return String(utf16CodeUnits: chars, count: length)
    }

    /// Types `value` into the pinned field after the person's 「입력」 and wipes it, whatever happens. `opened` is the key
    /// table the window checked the value with. `grant` reads who holds the grant now (the person's 「직접 하기」 or 「중단」
    /// on the control bar, a revoke, a quit stop it between two keys: every key waits on the run loop). `submit` presses
    /// Return after the last key (the window's 「입력하고 제출」, off unless the person ticked it).
    public func type(_ value: SecretValue, submit: Bool, keys opened: SecretEntryKeys,
                     grant: @escaping () -> SecretEntryReading.Grant) async -> SecretEntryOutcome {
        defer { value.wipe() }
        guard opened.untypable(value) == nil else { return .refused(.unknown) }
        // The click or Return that pressed 「입력」 is over before anything is compared with the person's input.
        guard await Self.released() else { return .refused(.humanActive) }
        // The person may have gone to a password manager meanwhile: their 「입력」 means this field, so bring it back.
        if !Self.frontmost(application, pid: identity.pid) {
            _ = AXUIElementSetAttributeValue(application, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        }
        _ = AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
        try? await Task.sleep(for: .milliseconds(150))
        if !focusIsPinned() {
            _ = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            try? await Task.sleep(for: .milliseconds(100))
        }
        // The layout in use now that the target is in front (an app may keep its own input source) is the one the window
        // checked the value with.
        guard Self.keys() == opened else { return .refused(.inputSourceChanged) }
        // The expensive parts once: the same signed process, the same page, still not open to another program, and no
        // protected window anywhere on screen.
        guard (try? ScopedOSGuard.identity(pid: identity.pid)) == identity else {
            return .refused(processState() == .gone ? .windowGone : .targetChanged)
        }
        let origin: String?
        do { origin = try Self.destination(of: element, in: window, bundleId: identity.bundleId) }
        catch { return .refused(.targetChanged) }
        guard origin == shown.origin else { return .refused(.targetChanged) }
        guard !Self.instrumented(identity, owner: owner, application: application) else { return .refused(.automatedTarget) }
        do { clearWindows = try Self.overlayCheck() }
        catch { return .refused(SecretEntryOutcome.refusal(code: (error as? ControlError)?.code ?? "unknown")) }
        // Each key is confirmed by the field itself before the next one goes (SecretEntryPacing).
        let base = mark()
        guard SecretEntryPacing.confirmable(base) else { return .refused(.unconfirmableField) }
        // Every key from here on is compared with the person's input counters as they are now (the guard's
        // human-active-events judgement). Control's own events do not move them.
        let baseline = ScopedOSGuard.physicalCounters()
        guard baseline.contains(where: { $0 != 0 }), let source = CGEventSource(stateID: .privateState) else { return .refused(.unknown) }
        source.userData = ScopedSyntheticEvents.tag
        let target = identity.pid
        func recheck() -> SecretEntryRefusal? { SecretEntryRecheck.refusal(reading(grant: grant(), baseline: baseline)) }
        // Key codes go to the pinned process's own event queue (as background input's ScopedProcessEventSink does), never
        // to the session or HID stream, where whichever app or window has the keyboard focus at that moment would get them.
        func press(_ code: UInt16, shift: Bool) -> Bool {
            guard let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
                  let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false) else { return false }
            down.flags = shift ? .maskShift : []
            up.flags = down.flags
            // A key that went down always goes up: nothing is left held in the person's app.
            down.postToPid(target)
            up.postToPid(target)
            return true
        }
        var typed = 0
        for index in 0..<value.count {
            if let reason = recheck() { return typed > 0 ? .stopped(reason) : .refused(reason) }
            let byte = value.byte(at: index)
            guard let stroke = opened.stroke(byte), press(stroke.code, shift: stroke.shift) else {
                return typed > 0 ? .stopped(.unknown) : .refused(.unknown)
            }
            typed += 1
            // The field shows this key before the next one goes: a key still queued, or one that went elsewhere, stops it.
            guard await acknowledged(base, typed: typed) else { return .stopped(.targetChanged) }
        }
        value.wipe()
        if submit {
            if let reason = recheck() { return .stopped(reason) }
            guard press(0x24, shift: false) else { return .stopped(.unknown) }
        }
        return .entered
    }

    /// Waits (at most SecretEntryLimits.keyAckMs) until the field reports `typed` more characters than `base`. Every wait
    /// returns to the run loop, so the person's buttons, a revoke or the target quitting are seen before the next key.
    private func acknowledged(_ base: SecretEntryPacing.Mark, typed: Int) async -> Bool {
        let deadline = ProcessInfo.processInfo.systemUptime + Double(SecretEntryLimits.keyAckMs) / 1000
        repeat {
            try? await Task.sleep(for: .milliseconds(SecretEntryLimits.keyAckStepMs))
            switch SecretEntryPacing.judge(base: base, now: mark(), typed: typed) {
            case .done: return true
            case .mismatch: return false
            case .wait: break
            }
        } while ProcessInfo.processInfo.systemUptime < deadline
        return false
    }

    /// What Control reads about the pinned target before every key (SecretEntryRecheck decides).
    func reading(grant: SecretEntryReading.Grant, baseline: [UInt32]) -> SecretEntryReading {
        SecretEntryReading(grant: grant, unlocked: ScopedOSGuard.screenUnlocked(), accessibility: ComputerUseEngine.accessibilityTrusted,
                           process: processState(), windowPresent: windowOnScreen(), elementSame: focusIsPinned(),
                           elementSecure: pinnedIsSecure(), frontmost: Self.frontmost(application, pid: identity.pid),
                           overlayClear: overlayStillClear(), countersUnchanged: ScopedOSGuard.physicalCounters() == baseline)
    }

    private func processState() -> SecretEntryReading.Process {
        guard let start = ProcessGeneration.start(identity.pid),
              NSRunningApplication(processIdentifier: identity.pid)?.isTerminated == false else { return .gone }
        return String(start) == identity.processStart ? .same : .changed
    }
    private func windowOnScreen() -> Bool {
        guard let rows = CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(windowNumber)) as? [[String: Any]],
              let row = rows.first(where: { ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value == windowNumber }) else { return false }
        return (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == identity.pid
            && (row[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue == true
    }
    /// The app's focused window and focused element are still the pinned ones.
    private func focusIsPinned() -> Bool {
        guard AXUIElementSetMessagingTimeout(application, 0.15) == .success,
              let focusedWindow = Self.copyElement(application, kAXFocusedWindowAttribute), CFEqual(focusedWindow, window),
              let focused = Self.copyElement(application, kAXFocusedUIElementAttribute) else { return false }
        return CFEqual(focused, element)
    }
    private func pinnedIsSecure() -> Bool {
        guard AXUIElementSetMessagingTimeout(element, 0.15) == .success else { return false }
        var role: CFTypeRef?, subrole: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &role) == .success, let role = role as? String else { return false }
        _ = AXUIElementCopyAttributeValue(element, kAXSubroleAttribute as CFString, &subrole)
        return SecretEntrySecureRole.isSecure(role: role, subrole: subrole as? String)
    }
    /// What the field reports about itself (SecretEntryPacing.Mark): its character count and its selection. Not its
    /// value — not even the bullets a password field shows.
    private func mark() -> SecretEntryPacing.Mark {
        var mark = SecretEntryPacing.Mark()
        guard AXUIElementSetMessagingTimeout(element, 0.15) == .success else { return mark }
        var count: CFTypeRef?
        if AXUIElementCopyAttributeValue(element, kAXNumberOfCharactersAttribute as CFString, &count) == .success,
           let number = count as? NSNumber, number.intValue >= 0 { mark.count = number.intValue }
        var selection: CFTypeRef?
        if AXUIElementCopyAttributeValue(element, kAXSelectedTextRangeAttribute as CFString, &selection) == .success, let selection,
           CFGetTypeID(selection) == AXValueGetTypeID() {
            var range = CFRange()
            if AXValueGetValue(selection as! AXValue, .cfRange, &range), range.location >= 0, range.length >= 0 {
                mark.caret = range.location; mark.selected = range.length
            }
        }
        return mark
    }
    /// The full overlay check (signed owners of every visible window) only when the window list changed since it passed.
    private func overlayStillClear() -> Bool {
        guard let windows = try? ScopedOSGuard.visibleWindows() else { return false }
        if let clearWindows, clearWindows == windows { return true }
        guard let checked = try? Self.overlayCheck() else { clearWindows = nil; return false }
        clearWindows = checked
        return true
    }

    /// The target is the active app now, read live from Accessibility (its own AXFrontmost and the system-wide focused
    /// application), not from NSWorkspace's answer, which lags behind a switch.
    static func frontmost(_ application: AXUIElement, pid: Int32) -> Bool {
        var flag: CFTypeRef?
        guard AXUIElementCopyAttributeValue(application, kAXFrontmostAttribute as CFString, &flag) == .success,
              (flag as? Bool) == true else { return false }
        let system = AXUIElementCreateSystemWide()
        var focusedPid: pid_t = 0
        guard AXUIElementSetMessagingTimeout(system, 0.15) == .success,
              let focused = copyElement(system, kAXFocusedApplicationAttribute),
              AXUIElementGetPid(focused, &focusedPid) == .success else { return false }
        return focusedPid == pid
    }

    /// The origin of the web page the field is in (its nearest web area's own address), or nil for an app's own field.
    /// Refused: a page whose address is unreadable or not an http(s) page on a named host, a browser's field outside any
    /// page, and a field whose ancestry cannot be read to its window.
    static func destination(of element: AXUIElement, in window: AXUIElement, bundleId: String) throws -> String? {
        let unverified = ControlError.refuse("unverified-destination")
        var current = element
        for _ in 0..<256 {
            // A read that fails (a timeout, a busy app) is not the top of the tree: the field might be in a page.
            guard AXUIElementSetMessagingTimeout(current, 0.15) == .success, let kind = try role(of: current) else { throw unverified }
            if kind == "AXWebArea" {
                guard let origin = SecretEntryDestination.origin(address(of: current)) else { throw unverified }
                return origin
            }
            var value: CFTypeRef?
            let result = AXUIElementCopyAttributeValue(current, kAXParentAttribute as CFString, &value)
            let parent: AXUIElement?
            switch result {
            case .success:
                guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { throw unverified }
                parent = (value as! AXUIElement)
            case .noValue, .attributeUnsupported: parent = nil
            default: throw unverified
            }
            // The top of the field's own tree: an app's own field, unless the app is a browser (its password fields are pages).
            guard let parent, !CFEqual(parent, window), (try? role(of: parent)) != "AXApplication" else {
                if SecretEntryDestination.isBrowser(bundleId: bundleId) { throw unverified }
                return nil
            }
            current = parent
        }
        throw unverified
    }
    /// The element's role; nil when it has none, and a throw when it cannot be read.
    private static func role(of element: AXUIElement) throws -> String? {
        var value: CFTypeRef?
        switch AXUIElementCopyAttributeValue(element, kAXRoleAttribute as CFString, &value) {
        case .success: return value as? String
        case .noValue, .attributeUnsupported: return nil
        default: throw ControlError.refuse("unverified-destination")
        }
    }
    /// The web area's document address (AXURL, else AXDocument). Only its origin is kept.
    private static func address(of area: AXUIElement) -> String? {
        for attribute in [kAXURLAttribute, kAXDocumentAttribute] {
            var value: CFTypeRef?
            guard AXUIElementCopyAttributeValue(area, attribute as CFString, &value) == .success, let value else { continue }
            if CFGetTypeID(value) == CFURLGetTypeID() { return CFURLGetString((value as! CFURL)) as String }
            if let text = value as? String, !text.isEmpty { return text }
        }
        return nil
    }

    /// Who signed the target, from its own verified signature (SecretEntrySigner): its kind and how the window names it.
    struct Signature {
        let kind: SecretEntrySigner.Kind
        let display: String
        let staticCode: SecStaticCode
    }
    /// nil for a development build, ad hoc or unsigned code, no team ID, or a team other than the pinned identity's.
    static func signature(of app: ScopeApplicationIdentity) -> Signature? {
        var code: SecCode?, staticCode: SecStaticCode?, info: CFDictionary?
        guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: app.pid] as CFDictionary, [], &code) == errSecSuccess, let code,
              SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), nil) == errSecSuccess,
              SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode,
              SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess,
              let fields = info as? [String: Any] else { return nil }
        let flags = (fields[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0
        guard flags & SecCodeSignatureFlags.adhoc.rawValue == 0 else { return nil }
        let team = fields[kSecCodeInfoTeamIdentifier as String] as? String ?? ""
        guard team == app.teamId else { return nil }
        // The running code against each certificate requirement (the kernel validated its pages; nothing is re-hashed).
        let kind = SecretEntrySigner.kind { text in
            var requirement: SecRequirement?
            guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess, let requirement else { return false }
            return SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess
        }
        let leaf = (fields[kSecCodeInfoCertificates as String] as? [SecCertificate])?.first
        let summary = leaf.flatMap { SecCertificateCopySubjectSummary($0) as String? }
        guard let display = SecretEntrySigner.display(kind: kind, teamId: team, certificateSummary: summary) else { return nil }
        return Signature(kind: kind, display: display, staticCode: staticCode)
    }
    /// The app on disk satisfies `text` (used for `notarized`: a stapled ticket, or the one this Mac recorded when it first
    /// checked the app). Resources are not re-hashed; the running process was already validated above.
    static func satisfies(_ staticCode: SecStaticCode, _ text: String) -> Bool {
        var requirement: SecRequirement?
        guard SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess, let requirement else { return false }
        return SecStaticCodeCheckValidity(staticCode, SecCSFlags(rawValue: kSecCSDoNotValidateResources), requirement) == errSecSuccess
    }

    /// Another program may be inside the target's pages or fields: it was started with a debugging or automation switch
    /// or its launch arguments cannot be read (SecretEntryLaunch), it runs under the AgentsToZ app that asked (a browser a
    /// Workroom AI launched), Apple Events may run JavaScript in it (SecretEntryBrowserSettings), or its developer tools or
    /// an extension's page are open in it. Checked when the target is pinned and again before the first key.
    static func instrumented(_ app: ScopeApplicationIdentity, owner: Int32, application: AXUIElement) -> Bool {
        guard let arguments = launchArguments(app.pid) else { return true }
        if SecretEntryLaunch.automated(arguments: arguments) { return true }
        if SecretEntryLaunch.descends(app.pid, from: owner, parent: ProcessGeneration.parent) != false { return true }
        if SecretEntryBrowserSettings.appleEventsJavaScript(bundleId: app.bundleId, arguments: arguments) { return true }
        return inspectorOpen(application)
    }
    /// A developer tools page or an extension's own page in one of the target's windows: a window's own address or title,
    /// or a web area's address (SecretEntryInstrumentation). A page's own content is not searched. Fails closed when the
    /// windows cannot be read or there are more than SecretEntryLimits.inspectorScanElements elements to look at.
    static func inspectorOpen(_ application: AXUIElement) -> Bool {
        guard let windows = elements(application, kAXWindowsAttribute) else { return true }
        var queue: [(element: AXUIElement, depth: Int)] = []
        for window in windows.prefix(64) {
            guard AXUIElementSetMessagingTimeout(window, 0.15) == .success else { return true }
            if let address = address(of: window), SecretEntryInstrumentation.inspectorAddress(address) { return true }
            var title: CFTypeRef?
            if AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &title) == .success, let title = title as? String,
               SecretEntryInstrumentation.inspectorTitle(title) { return true }
            queue.append((window, 0))
        }
        var index = 0
        while index < queue.count {
            guard index < SecretEntryLimits.inspectorScanElements else { return true }
            let (element, depth) = queue[index]
            index += 1
            guard AXUIElementSetMessagingTimeout(element, 0.15) == .success else { return true }
            let kind: String?
            do { kind = try role(of: element) } catch { return true }
            if kind == "AXWebArea" {
                if let address = address(of: element), SecretEntryInstrumentation.inspectorAddress(address) { return true }
                continue
            }
            guard depth < 48 else { continue }
            guard let children = elements(element, kAXChildrenAttribute) else { return true }
            queue.append(contentsOf: children.map { ($0, depth + 1) })
        }
        return false
    }
    /// An element array attribute: [] when the element has none, nil when it cannot be read.
    private static func elements(_ owner: AXUIElement, _ attribute: String) -> [AXUIElement]? {
        var value: CFTypeRef?
        switch AXUIElementCopyAttributeValue(owner, attribute as CFString, &value) {
        case .success:
            guard let array = value as? [AnyObject] else { return nil }
            return array.compactMap { item in CFGetTypeID(item) == AXUIElementGetTypeID() ? (item as! AXUIElement) : nil }
        case .noValue, .attributeUnsupported: return []
        default: return nil
        }
    }
    /// The process's argv (KERN_PROCARGS2: argc, the executable path, then the arguments). The environment that follows
    /// is never parsed, and the whole buffer is zeroed before it is freed.
    nonisolated static func launchArguments(_ pid: Int32) -> [String]? {
        guard pid > 0 else { return nil }
        var limitName: [Int32] = [CTL_KERN, KERN_ARGMAX]
        var limit: Int32 = 0, limitSize = MemoryLayout<Int32>.size
        guard sysctl(&limitName, 2, &limit, &limitSize, nil, 0) == 0, limit > 8, limit <= 16 << 20 else { return nil }
        var buffer = [UInt8](repeating: 0, count: Int(limit))
        defer { buffer.withUnsafeMutableBytes { raw in if let base = raw.baseAddress { _ = memset_s(base, raw.count, 0, raw.count) } } }
        var name: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
        var size = buffer.count
        let status = buffer.withUnsafeMutableBytes { raw in sysctl(&name, 3, raw.baseAddress, &size, nil, 0) }
        guard status == 0, size > 4, size <= buffer.count else { return nil }
        let argc = Int(buffer.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) })
        guard argc > 0, argc <= 4096 else { return nil }
        var index = 4
        while index < size, buffer[index] != 0 { index += 1 }
        while index < size, buffer[index] == 0 { index += 1 }
        var arguments: [String] = []
        while arguments.count < argc, index < size {
            let start = index
            while index < size, buffer[index] != 0 { index += 1 }
            arguments.append(String(decoding: buffer[start..<index], as: UTF8.self))
            index += 1
        }
        return arguments.count == argc ? arguments : nil
    }

    /// No authentication, consent or protected window on any display: the rule every action uses
    /// (ScopedOSGuard.noProtectedOverlays), over a window list that held still while it was checked.
    static func overlayCheck() throws -> [ScopedOSWindow] {
        let displays = try ScopedOSGuard.displayLayout()
        return try ScopedOSGuard.stableWindowCheck(read: { try ScopedOSGuard.visibleWindows() }) { windows in
            _ = try ScopedOSGuard.noProtectedOverlays(windows: windows, displays: displays, resolve: { try ScopedOSGuard.identity(pid: $0) },
                compositor: { window, displays in
                    ScopedOSGuard.compositorDecoration(window, displays: displays) && ScopedOSGuard.verifiedCompositor(window.pid) != nil
                })
            return windows
        }
    }
    /// Waits (at most SecretEntryLimits.releaseWaitMs) until the person's buttons, keys and modifiers are all up.
    static func released() async -> Bool {
        let deadline = ProcessInfo.processInfo.systemUptime + Double(SecretEntryLimits.releaseWaitMs) / 1000
        while held() {
            guard ProcessInfo.processInfo.systemUptime < deadline else { return false }
            try? await Task.sleep(for: .milliseconds(20))
        }
        return true
    }
    nonisolated static func held() -> Bool {
        ScopedInputGuard.pointerHeld() || ScopedInputGuard.keyHeld()
    }

    private static func copyElement(_ owner: AXUIElement, _ attribute: String) -> AXUIElement? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(owner, attribute as CFString, &value) == .success, let value,
              CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }
    private static func focusedWindow(of application: AXUIElement, pid: Int32) -> AXUIElement? {
        guard let window = copyElement(application, kAXFocusedWindowAttribute) else { return nil }
        var owner: pid_t = 0
        guard AXUIElementSetMessagingTimeout(window, 0.15) == .success, AXUIElementGetPid(window, &owner) == .success,
              owner == pid else { return nil }
        return window
    }
    private static func windowNumber(of window: AXUIElement) -> UInt32? {
        var number: CGWindowID = 0
        return exactAXWindowID(window, &number) == .success && number > 0 ? number : nil
    }
    /// The field's own window is the pinned one. A web view that names no window for its element is judged by the app's
    /// focused window instead (checked again before every key).
    private static func belongs(_ element: AXUIElement, to window: AXUIElement) -> Bool {
        var value: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(element, kAXWindowAttribute as CFString, &value)
        if result == .attributeUnsupported || result == .noValue { return true }
        guard result == .success, let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return false }
        return CFEqual(value, window)
    }
    /// The window title as the app sets it, cleaned for display (SecretEntryText.displayed) and shown to the person only,
    /// labelled as the app's own words; never sent anywhere.
    private static func title(of window: AXUIElement) -> String? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &value) == .success,
              let text = value as? String else { return nil }
        return SecretEntryText.displayed(text, limit: 80)
    }
}
