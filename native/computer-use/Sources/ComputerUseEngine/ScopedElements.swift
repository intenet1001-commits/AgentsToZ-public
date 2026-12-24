import ApplicationServices
import ComputerUseControlCore
import CoreGraphics
import CryptoKit
import Foundation

/// The Accessibility elements of one observed app (`scope-observe` with `elements`) and actions on them by ref
/// (`scope-act`), so an agent finds and works a control from text instead of a screen image (SCOPE-CONTRACT.md,
/// 「Elements」; benchmark scripts/perf/computer-use).
///
/// Reading is bounded to what a capture of that app could show: its own unminimized windows on a display, and inside
/// them only elements whose frame is visible within the window and every enclosing scroll area — never scrolled-out
/// rows, hidden content or another process's elements. A secure text field is listed by role alone: no value, no ref,
/// nothing below it. Text is cut to `textCharacters`. Refs live exactly as long as the observation they came from: one
/// action consumes it (as for every v2 input), so a ref never outlives what the agent saw.
///
/// Acting re-reads the element first (owner, role, secure, enabled, ordinary window) and refuses on any change. Actions
/// inside a sheet, dialog or modal window are refused here as for a background click: those are the pointer path's.
/// `type`, `set-value`, `clear`, `focus`, `select`, `choose`, `raise`, `minimize`, `expand`/`collapse` and `check`/`uncheck` read
/// the state back and report `confirmed` only when it matches; a press or menu command stays dispatched-unverified until a later
/// observation shows its effect. `find` keeps only the lines whose name or value holds that text (refs go to those alone).
/// `menu` walks the app's menu bar along the path the agent names and presses the last item; it never opens a menu or
/// returns what it passed, so a menu's items (recent files, history) are never read out.
/// With `windows`, a window's line carries its frame (top-left global points, as the observation's displays) and a
/// minimized window is listed by its title alone (nothing below it is read); `move`, `resize` and `maximize` keep a window
/// wholly on one of the observation's displays and `restore` brings a minimized one back, each read back for `confirmed`.
@MainActor
enum ScopedElements {
    static let visitLimit = 2_000, outputLimit = 250, depthLimit = 40, childLimit = 300, textCharacters = 160
    static let seconds = 1.5
    /// How long one Accessibility action may take to be answered (reads keep 0.15 s each).
    static let actionMessagingTimeout: Float = 1.0
    /// The first question to an app, its window list: a sleeping background app wakes on it and answers late. With 0.15 s
    /// Calculator's reading came back empty three times in a row, then cut short (2026-12-20), and Hands called its keys missing.
    static let wakeMessagingTimeout: Float = 1.0
    static var actions: Set<String> { ScopeControlRequest.actOperations }

    // Paseo's desktop composer is more than 50 AX levels deep. Apply the extra depth only to its app grant.
    static func observationDepth(applicationGrantBundleID: String?) -> Int {
        applicationGrantBundleID == "sh.paseo.desktop" ? 80 : depthLimit
    }

    struct Ref {
        let element: AXUIElement
        let role: String
        let pid: pid_t
        /// The app's own AXIdentifier when it gives one: a ref whose element now names another is not that element.
        let identifier: String?
        /// Read inside a sheet, dialog or modal window: listed, never acted on in the background.
        let dialog: Bool
        var claudeConversation: ClaudeConversation?
        var claudeDraft: ClaudeDraft?
        var observedTextDigest: String?
        var inputIdentity: InputIdentity?
        var paseoComposer: PaseoComposer?
        var paseoControlName: String?
        var kakaoComposer: KakaoComposer?
        var kakaoSend: KakaoComposer?
        var kakaoRowTitle: String?
    }
    /// Bind the raw AX context, not a shortened display name or a synthetic marker.
    /// An unnamed editor is legitimate, but nil is an observed value, never a wildcard.
    struct InputIdentity {
        let window: AXUIElement
        let windowTitle: String?
        let subrole: String?
        let title: String?
        let description: String?
        let placeholder: String?

        func matches(_ other: InputIdentity) -> Bool {
            CFEqual(window, other.window) && windowTitle == other.windowTitle && subrole == other.subrole &&
                title == other.title && description == other.description && placeholder == other.placeholder
        }
        private static let guardedRoles: [String: Set<String>] = [
            "press": ["AXButton", "AXRow"],
            "set-value": ["AXTextField", "AXTextArea"],
            "close": ["AXWindow"],
        ]

        static func required(action: String, role: String) -> Bool {
            guardedRoles[action]?.contains(role) == true
        }

        static func records(role: String) -> Bool {
            guardedRoles.values.contains { $0.contains(role) }
        }
    }
    struct KakaoComposer {
        let window: AXUIElement
        let title: String
        let editor: AXUIElement
        let digest: String
        /// This never grants an action. Only a fresh observation of these same AX objects can supply a new ref.
        func sameRoom(as other: KakaoComposer) -> Bool {
            title == other.title && CFEqual(window, other.window) && CFEqual(editor, other.editor)
        }
    }
    struct KakaoDraft {
        let room: KakaoComposer
        let expected: String
        let checking: Bool
        func permitsSend(_ candidate: KakaoComposer) -> Bool {
            !checking && room.sameRoom(as: candidate) && expected == candidate.digest
        }
    }
    struct PaseoComposer {
        let serverId: String
        let agentId: String
        let editor: AXUIElement
        let draftDigest: String
        let focused: Bool
        let displays: [CGRect]
    }
    struct ClaudeConversation {
        let webArea: AXUIElement
        let key: String
    }
    struct ClaudeDraft {
        let editor: AXUIElement
        let digest: String
    }
    /// One display of the observation: its frame and the part a window may fill (below the menu bar, beside the Dock).
    struct Screen {
        let frame: CGRect
        let visible: CGRect
    }
    struct Reading {
        var elements: [[String: Any]] = []
        var refs: [String: Ref] = [:]
        var truncated = false
        var paseoComposer: PaseoComposer?
    }

    // MARK: pure rules (ScopedElementsTests)

    static let shortRoles: [String: String] = [
        "AXButton": "button", "AXCheckBox": "checkbox", "AXRadioButton": "radio", "AXLink": "link",
        "AXTextField": "textfield", "AXTextArea": "textarea", "AXComboBox": "combobox", "AXPopUpButton": "popup",
        "AXMenuButton": "menubutton", "AXSlider": "slider", "AXIncrementor": "stepper", "AXDisclosureTriangle": "disclosure",
        "AXRow": "row", "AXCell": "cell", "AXMenuItem": "menuitem", "AXStaticText": "text", "AXHeading": "heading",
        "AXImage": "image", "AXWindow": "window", "AXSheet": "sheet", "AXTabGroup": "tabs", "AXSwitch": "switch",
        "AXColorWell": "colorwell", "AXDateField": "datefield", "AXSearchField": "searchfield"]
    /// Roles that get a ref: controls an agent acts on. Anything else that advertises AXPress also gets one (web groups).
    static let actionable: Set<String> = ["AXButton", "AXCheckBox", "AXRadioButton", "AXLink", "AXTextField", "AXTextArea",
        "AXComboBox", "AXPopUpButton", "AXMenuButton", "AXSlider", "AXIncrementor", "AXDisclosureTriangle", "AXRow",
        "AXMenuItem", "AXSwitch", "AXColorWell", "AXDateField", "AXWindow"]
    /// Roles listed without a ref when they carry text: what an agent reads to decide and to verify.
    static let context: Set<String> = ["AXStaticText", "AXHeading", "AXImage", "AXSheet"]
    /// A window's title-bar buttons carry no title: their subrole says which they are.
    static let windowButtonNames: [String: String] = ["AXCloseButton": "close", "AXMinimizeButton": "minimize",
                                                      "AXZoomButton": "zoom", "AXFullScreenButton": "full screen"]
    /// Pickers `choose` takes an option of by its text.
    static let pickerRoles: Set<String> = ["AXPopUpButton", "AXComboBox", "AXMenuButton"]
    /// Actions that carry `text`, and only those.
    static var textActions: Set<String> { ScopeControlRequest.actTextOperations }
    static let menuDepth = 6
    static let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox"]
    static let toggleRoles: Set<String> = ["AXCheckBox", "AXSwitch", "AXRadioButton"]
    /// Never entered: their content is not part of the window an agent sees, or is a menu only open on request.
    /// (An open pop-up menu is an AXMenu below its button and is read; the menu bar belongs to the app, not a window.)
    static let skippedRoles: Set<String> = ["AXMenuBar"]

    static func secure(role: String, subrole: String?) -> Bool {
        role == "AXSecureTextField" || subrole == "AXSecureTextField" || subrole?.hasPrefix("AXSecure") == true
    }
    static func shortRole(_ role: String, subrole: String?) -> String {
        if secure(role: role, subrole: subrole) { return "securefield" }
        if subrole == "AXSearchField" { return "searchfield" }
        if subrole == "AXSwitch" { return "switch" }
        if subrole == "AXTabButton" { return "tab" }
        if let short = shortRoles[role] { return short }
        let bare = role.hasPrefix("AX") ? String(role.dropFirst(2)) : role
        let letters = String(bare.lowercased().unicodeScalars.filter { (97...122).contains($0.value) }.prefix(24).map(Character.init))
        return letters.isEmpty ? "other" : letters
    }
    /// Cut to `textCharacters` UTF-16 units (the host bounds text in JavaScript's units), never inside a character.
    static func clip(_ text: String?) -> String? {
        guard let text else { return nil }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.utf16.count <= textCharacters { return trimmed }
        var out = "", units = 0
        for character in trimmed {
            let size = String(character).utf16.count
            if units + size > textCharacters - 1 { break }
            out.append(character); units += size
        }
        return out + "…"
    }
    /// What the agent sees of one element, or nil when it is not worth a line. `ref` is given only to actionable ones.
    static func entry(role: String, subrole: String?, title: String?, description: String?, placeholder: String?,
                      value: Any?, enabled: Bool?, focused: Bool?, selected: Bool?, expanded: Bool?, pressable: Bool,
                      dialog: Bool, ref: String?) -> [String: Any]? {
        let isSecure = secure(role: role, subrole: subrole)
        let name = clip(title) ?? clip(description) ?? (textRoles.contains(role) || isSecure ? clip(placeholder) : nil)
            ?? subrole.flatMap { windowButtonNames[$0] }
        var out: [String: Any] = ["role": shortRole(role, subrole: subrole)]
        if let name { out["name"] = name }
        if isSecure { out["secure"] = true; return out }
        let getsRef = actionable.contains(role) || pressable
        if !getsRef {
            // Context: a line only with something to read. A static text's words are its value.
            let text = clip(stringValue(value))
            guard context.contains(role), name != nil || text != nil else { return nil }
            if let text, text != name { out["value"] = text }
            if role == "AXSheet", dialog { out["dialog"] = true }
            return out
        }
        if let ref { out["ref"] = ref }
        if toggleRoles.contains(role) || role == "AXDisclosureTriangle", let number = value as? NSNumber {
            if number.intValue == 2 { out["checked"] = "mixed" } else { out["checked"] = number.intValue != 0 }
        } else if role == "AXTextArea", let raw = value as? String, !raw.isEmpty {
            // A nonempty draft is distinct from a matching placeholder and from an empty composer.
            out["value"] = clip(raw) ?? " "
        } else if let text = clip(stringValue(value)), text != name {
            out["value"] = text
        }
        if enabled == false { out["disabled"] = true }
        if focused == true { out["focused"] = true }
        if selected == true { out["selected"] = true }
        if let expanded { out["expanded"] = expanded }
        if dialog { out["dialog"] = true }
        return out
    }
    /// Which site a page is, never its path or query: the host must know a bank's page before any of it reaches an AI.
    /// A page of the browser itself is named by its scheme (`about:`, `chrome:`).
    static func site(_ address: Any?) -> String? {
        guard let url = address as? URL ?? (address as? String).flatMap(URL.init(string:)), let scheme = url.scheme?.lowercased() else { return nil }
        let text = scheme == "http" || scheme == "https" ? (url.host(percentEncoded: true) ?? "").lowercased() : scheme + ":"
        return (1...253).contains(text.utf16.count) && text.utf8.allSatisfy { $0 > 32 && $0 < 127 } ? text : nil
    }
    static let pageDialogs: Set<String> = ["AXApplicationDialog", "AXApplicationAlertDialog"]
    /// Text too long for its line is told apart by its digest.
    static func cutDigest(_ value: Any?) -> String? {
        guard let text = value as? String, text.utf16.count > textCharacters, text.utf8.count <= 4_000_000 else { return nil }
        return SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }
    /// `find`: the line's name or value holds `text`, ignoring case, accents and the invisible direction marks some apps
    /// wrap around what they show (Calculator's display reads "\u{200E}1\u{200E}0" for 10; a find for "10" missed it).
    static func matches(_ line: [String: Any], _ text: String) -> Bool {
        let wanted = withoutDirectionMarks(text)
        guard !wanted.isEmpty else { return false }
        for key in ["name", "value"] {
            if let field = line[key] as? String,
               withoutDirectionMarks(field).range(of: wanted, options: [.caseInsensitive, .diacriticInsensitive]) != nil { return true }
        }
        return false
    }
    /// LRM, RLM, the embeddings and overrides (U+202A…U+202E) and the isolates (U+2066…U+2069): never on screen.
    static func withoutDirectionMarks(_ text: String) -> String {
        String(String.UnicodeScalarView(text.unicodeScalars.filter { scalar in
            !(scalar.value == 0x200E || scalar.value == 0x200F || (0x202A...0x202E).contains(scalar.value) || (0x2066...0x2069).contains(scalar.value))
        }))
    }
    /// The path of a `menu` command: 1…`menuDepth` titles separated by `>`, none empty.
    static func menuPath(_ text: String) -> [String]? {
        let parts = text.split(separator: ">", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
        guard (1...menuDepth).contains(parts.count), parts.allSatisfy({ !$0.isEmpty }) else { return nil }
        return parts
    }
    /// The one title among `titles` that `wanted` names: exact, else the only one equal ignoring case and a trailing ellipsis.
    static func pick(_ wanted: String, among titles: [String?]) -> Int? {
        if let exact = titles.firstIndex(where: { $0 == wanted }) { return exact }
        func bare(_ s: String) -> String {
            var t = s.trimmingCharacters(in: .whitespaces)
            for tail in ["…", "..."] where t.hasSuffix(tail) { t = String(t.dropLast(tail.count)) }
            return t.lowercased()
        }
        let key = bare(wanted)
        let loose = titles.indices.filter { titles[$0].map(bare) == key }
        return loose.count == 1 ? loose[0] : nil
    }
    /// A window frame an action may set: wholly on one display, never partly off screen or across a gap between displays.
    static func fits(_ target: CGRect, on screens: [CGRect]) -> Bool {
        target.width >= 1 && target.height >= 1 && screens.contains { $0.contains(target) }
    }
    /// `maximize`: the free part of the display that holds most of the window (as agent-desktop: the visible frame, not zoom).
    static func maximized(_ window: CGRect, on screens: [Screen]) -> CGRect? {
        let area = { (r: CGRect) -> CGFloat in r.isNull ? 0 : r.width * r.height }
        guard let best = screens.max(by: { area($0.frame.intersection(window)) < area($1.frame.intersection(window)) }),
              area(best.frame.intersection(window)) > 0 else { return nil }
        return best.visible
    }
    /// Read back within a point: AppKit stores window frames in whole points on most displays.
    static func near(_ a: CGRect, _ b: CGRect) -> Bool {
        abs(a.minX - b.minX) <= 1 && abs(a.minY - b.minY) <= 1 && abs(a.width - b.width) <= 1 && abs(a.height - b.height) <= 1
    }
    /// `maximize` read back: inside the free area and covering nearly all of it. An app may keep a few points for its own
    /// sizing (the fixture's window stopped 2 pt short of 1,335; a terminal stops at a whole row).
    static func fills(_ window: CGRect, _ visible: CGRect) -> Bool {
        visible.insetBy(dx: -1, dy: -1).contains(window) && window.width >= visible.width * 0.97 && window.height >= visible.height * 0.97
    }
    /// A window line's frame, in whole points.
    /// A window a person does not see as one of the app's windows: a palette, a floating or helper window (AXFloatingWindow,
    /// AXUnknown, Chess's untitled one on 2026-12-21). The window list (`windowOnly`) leaves it out, so 「창 닫아」 counts and
    /// closes only the app's own windows. No subrole is not proof of anything: such a window still counts.
    static func auxiliaryWindow(subrole: String?) -> Bool {
        guard let subrole else { return false }
        return subrole != "AXStandardWindow"
    }
    /// Under one point a window shows nothing, and its frame could not be named in whole points (the host refuses a 0 width).
    static func seenWindow(_ extent: CGSize) -> Bool { extent.width >= 1 && extent.height >= 1 }
    /// A menu command goes to the app's main window. With no main window at all (Preview showing only its Open panel), the
    /// focused window named by the ref is the one it goes to.
    static func menuWindowAccepted(isMain: Bool?, appHasMainWindow: Bool, isFocusedWindow: Bool) -> Bool {
        isMain == true || !appHasMainWindow && isFocusedWindow
    }
    static func frameLine(_ frame: CGRect) -> [String: Int] {
        ["x": Int(frame.minX.rounded()), "y": Int(frame.minY.rounded()), "width": Int(frame.width.rounded()), "height": Int(frame.height.rounded())]
    }
    static func stringValue(_ value: Any?) -> String? {
        if let s = value as? String { return s }
        if let n = value as? NSNumber, CFGetTypeID(n) == CFNumberGetTypeID() { return n.stringValue }
        return nil
    }
    /// The AX action a press uses on an element that advertises `available`, or nil (never a second guess after dispatch).
    static func pressAction(role: String, available: [String]) -> String? {
        if let picker = ScopedAccessibilityInput.pickerAction(role: role, available: available) { return picker }
        return available.contains(kAXPressAction) ? kAXPressAction : nil
    }
    /// Which actions an element of `role` takes. `text` must be present exactly for `textActions`.
    static func admits(action: String, role: String, available: [String], hasText: Bool) -> Bool {
        guard actions.contains(action), hasText == textActions.contains(action) else { return false }
        switch action {
        case "raise": return role == "AXWindow" && available.contains(kAXRaiseAction)
        case "minimize", "menu", "move", "resize", "maximize", "restore", "close": return role == "AXWindow"
        case "choose": return pickerRoles.contains(role)
        case "press": return pressAction(role: role, available: available) != nil
        case "show-menu": return available.contains(kAXShowMenuAction)
        case "increment": return available.contains(kAXIncrementAction)
        case "decrement": return available.contains(kAXDecrementAction)
        case "scroll-to": return available.contains("AXScrollToVisible")
        case "type", "clear": return textRoles.contains(role)
        case "check", "uncheck": return toggleRoles.contains(role) && (action == "check" || role != "AXRadioButton")
        case "expand", "collapse": return role == "AXDisclosureTriangle" || role == "AXRow"
        default: return true // focus, set-value and select are judged by the element's settable attribute
        }
    }

    /// An exact value witness, independent of the intentionally shortened display value.
    static func textDigest(_ value: Any?) -> String? {
        guard let text = value as? String, text.utf8.count <= 16_000 else { return nil }
        return SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    // MARK: reading

    private static let readAttributes = [kAXRoleAttribute, kAXSubroleAttribute, kAXTitleAttribute, kAXDescriptionAttribute,
        kAXPlaceholderValueAttribute, kAXValueAttribute, kAXEnabledAttribute, kAXFocusedAttribute, kAXSelectedAttribute,
        kAXExpandedAttribute, kAXPositionAttribute, kAXSizeAttribute, kAXDisclosingAttribute, kAXIdentifierAttribute] as [CFString]

    private static func attributes(_ element: AXUIElement, _ names: [CFString]) -> [Any?]? {
        guard AXUIElementSetMessagingTimeout(element, 0.15) == .success else { return nil }
        var values: CFArray?
        guard AXUIElementCopyMultipleAttributeValues(element, names as CFArray, AXCopyMultipleAttributeOptions(rawValue: 0), &values) == .success,
              let array = values as? [Any], array.count == names.count else { return nil }
        return array.map { value in
            // A missing attribute comes back as an AXValue of type axError.
            if CFGetTypeID(value as CFTypeRef) == AXValueGetTypeID(), AXValueGetType(value as! AXValue) == .axError { return nil }
            if value is NSNull { return nil }
            return value
        }
    }
    private static func point(_ value: Any?) -> CGPoint? {
        guard let value, CFGetTypeID(value as CFTypeRef) == AXValueGetTypeID() else { return nil }
        var p = CGPoint.zero
        return AXValueGetValue(value as! AXValue, .cgPoint, &p) ? p : nil
    }
    private static func size(_ value: Any?) -> CGSize? {
        guard let value, CFGetTypeID(value as CFTypeRef) == AXValueGetTypeID() else { return nil }
        var s = CGSize.zero
        return AXValueGetValue(value as! AXValue, .cgSize, &s) ? s : nil
    }
    private static func bool(_ value: Any?) -> Bool? {
        guard let value, CFGetTypeID(value as CFTypeRef) == CFBooleanGetTypeID() else { return nil }
        return CFBooleanGetValue((value as! CFBoolean))
    }
    private static func elements(_ name: String, of element: AXUIElement, limit: Int) -> [AXUIElement] {
        var count: CFIndex = 0
        guard AXUIElementGetAttributeValueCount(element, name as CFString, &count) == .success, count > 0 else { return [] }
        var values: CFArray?
        guard AXUIElementCopyAttributeValues(element, name as CFString, 0, min(count, limit), &values) == .success,
              let list = values as? [AXUIElement] else { return [] }
        return list
    }
    private static func owner(_ element: AXUIElement) -> pid_t? {
        var pid: pid_t = 0
        return AXUIElementGetPid(element, &pid) == .success ? pid : nil
    }
    static func actionNames(_ element: AXUIElement) -> [String] {
        var names: CFArray?
        return AXUIElementCopyActionNames(element, &names) == .success ? (names as? [String]) ?? [] : []
    }

    /// Only the local Claude Code route yields an opaque witness. Neither the URL nor the native session ID crosses Control.
    static func localClaudeConversationKey(_ address: URL) -> String? {
        guard let url = URLComponents(url: address, resolvingAgainstBaseURL: false), url.scheme == "https", url.host == "claude.ai",
              url.user == nil, url.password == nil, url.port == nil, url.percentEncodedQuery == nil, url.percentEncodedFragment == nil else { return nil }
        let prefix = "/epitaxy/"
        guard url.percentEncodedPath.hasPrefix(prefix) else { return nil }
        let session = String(url.percentEncodedPath.dropFirst(prefix.count))
        guard session.count == 42, session.range(of: #"^local_[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$"#, options: .regularExpression) != nil else { return nil }
        return SHA256.hash(data: Data(("claude:" + session).utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func claudeConversationKey(_ webArea: AXUIElement) -> String? {
        for name in [kAXURLAttribute, kAXDocumentAttribute] {
            let value = read(name, of: webArea)
            let url = value as? URL ?? (value as? String).flatMap(URL.init(string:))
            if let url, let key = localClaudeConversationKey(url) { return key }
        }
        return nil
    }
    private static func matchesClaudeConversation(_ element: AXUIElement, pid: pid_t, _ witness: ClaudeConversation) -> Bool {
        var node = element
        for _ in 0..<depthLimit {
            guard let parent = read(kAXParentAttribute, of: node), CFGetTypeID(parent as CFTypeRef) == AXUIElementGetTypeID() else { return false }
            node = parent as! AXUIElement
            guard owner(node) == pid else { return false }
            if read(kAXRoleAttribute, of: node) as? String == "AXWebArea" {
                return CFEqual(node, witness.webArea) && claudeConversationKey(node) == witness.key
            }
        }
        return false
    }

    private static func page(_ webArea: AXUIElement, role: String = "webarea") -> [String: Any] {
        var line: [String: Any] = ["role": role]
        if let site = site(read(kAXURLAttribute, of: webArea)) ?? site(read(kAXDocumentAttribute, of: webArea)) { line["site"] = site }
        return line
    }
    /// The pages shown in every open window, found without entering one: a long page must not hide which site it is, nor
    /// which site is in the window behind it. A search cut short says so with a page of no known site.
    private static func pages(of app: AXUIElement, pid: pid_t, maxDepth: Int, deadline: TimeInterval) -> [[String: Any]] {
        var out: [[String: Any]] = [], visited = 0
        let limit = min(deadline, ProcessInfo.processInfo.systemUptime + seconds / 2)
        for window in elements(kAXWindowsAttribute, of: app, limit: 50) where bool(read(kAXMinimizedAttribute, of: window)) != true {
            var level = [window]
            for _ in 0...maxDepth where !level.isEmpty {
                var next: [AXUIElement] = []
                for node in level {
                    visited += 1
                    guard visited <= visitLimit, out.count < 40, ProcessInfo.processInfo.systemUptime < limit else { return out + [["role": "webarea"]] }
                    guard owner(node) == pid, let role = read(kAXRoleAttribute, of: node) as? String else { continue }
                    if role == "AXWebArea" { out.append(page(node)); continue }
                    if pageless.contains(role) { continue }
                    next += elements(kAXChildrenAttribute, of: node, limit: childLimit)
                }
                level = next
            }
        }
        return out
    }
    /// A page is never inside one of these.
    private static let pageless: Set<String> = ["AXButton", "AXStaticText", "AXImage", "AXTextField", "AXTextArea", "AXMenuBar", "AXMenu", "AXLink",
        "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXComboBox", "AXSlider", "AXTable", "AXOutline", "AXScrollBar"]

    /// Reads `pid`'s on-screen windows within `displays` (global points). Never acts, focuses or raises anything.
    static func read(pid: pid_t, displays: [CGRect], find: String? = nil, windows: Bool = false, windowOnly: Bool = false, pageContext: Bool = false,
                     claudeConversationProof: Bool = false, applicationGrantBundleID: String? = nil,
                     observedBundleID: String? = nil, kakaoDraft: KakaoDraft? = nil) -> Reading {
        var reading = Reading()
        var focusedClaudeEditors: [String: [ClaudeDraft]] = [:]
        let maxDepth = observationDepth(applicationGrantBundleID: applicationGrantBundleID)
        var visited = 0, nextRef = 1
        var defaults: [AXUIElement] = []
        let app = AXUIElementCreateApplication(pid)
        // The window list is asked first, with time for a sleeping app to wake; everything after it waits 0.15 s per read.
        guard AXUIElementSetMessagingTimeout(app, wakeMessagingTimeout) == .success else { reading.truncated = true; return reading }
        let appWindows = elements(kAXWindowsAttribute, of: app, limit: 50)
        guard AXUIElementSetMessagingTimeout(app, 0.15) == .success else { reading.truncated = true; return reading }
        let deadline = ProcessInfo.processInfo.systemUptime + seconds

        func visit(_ node: AXUIElement, clip parentClip: CGRect, screen: CGRect, depth: Int, dialog: Bool, web: Bool, pageDialog: Bool = false,
                   conversation inherited: ClaudeConversation?, root: (window: AXUIElement, title: String?)? = nil) {
            guard !reading.truncated else { return }
            guard visited < visitLimit, reading.elements.count < outputLimit, depth <= maxDepth,
                  ProcessInfo.processInfo.systemUptime < deadline else { reading.truncated = true; return }
            visited += 1
            guard owner(node) == pid, let v = attributes(node, readAttributes), let role = v[0] as? String, !role.isEmpty,
                  !skippedRoles.contains(role) else { return }
            let subrole = v[1] as? String
            let parent = root ?? (window: node, title: v[2] as? String)
            // An open pop-up menu may reach past its window's edge: it is clipped by its display only.
            let clip = role == "AXMenu" ? screen : parentClip
            var area = clip
            var nodeFrame: CGRect?
            if let origin = point(v[10]), let extent = size(v[11]), extent.width > 0, extent.height > 0 {
                let frame = CGRect(origin: origin, size: extent)
                // Out of sight (scrolled out, behind the window's edge): neither it nor anything below it is shown.
                guard frame.intersects(clip) else { return }
                if role == "AXScrollArea" { area = clip.intersection(frame) }
                nodeFrame = frame
            }
            let inDialog = dialog || role == "AXSheet"
            let isSecure = secure(role: role, subrole: subrole)
            let inWeb = web || role == "AXWebArea"
            let inPageDialog = pageContext && (pageDialog || subrole.map(pageDialogs.contains) == true)
            if pageContext {
                // Named again where it stands: the page may have changed since the pages were listed. A frame has its own address.
                if role == "AXWebArea" { reading.elements.append(page(node, role: web ? "webframe" : "webarea")) }
                if role == "AXWindow" || role == "AXSheet", let button = read("AXDefaultButton", of: node),
                   CFGetTypeID(button as CFTypeRef) == AXUIElementGetTypeID() { defaults.append(button as! AXUIElement) }
            }
            let conversation: ClaudeConversation?
            if claudeConversationProof && role == "AXWebArea" {
                conversation = claudeConversationKey(node).map { ClaudeConversation(webArea: node, key: $0) }
            } else { conversation = inherited }
            // Web pages make controls of plain groups; asking every AppKit container for its actions would only cost time.
            let pressable = !isSecure && !actionable.contains(role) && !context.contains(role) && (inWeb || role == "AXGroup")
                && actionNames(node).contains(kAXPressAction)
            let gets = !isSecure && (actionable.contains(role) || pressable)
            let ref = gets ? "e\(nextRef)" : nil
            let includeLine = !claudeConversationProof || role == "AXWindow" || isSecure || inDialog
                || (conversation != nil && (role == "AXTextArea" || role == "AXButton"))
            if includeLine, let line = entry(role: role, subrole: subrole, title: v[2] as? String, description: v[3] as? String,
                                placeholder: v[4] as? String, value: isSecure ? nil : v[5], enabled: bool(v[6]), focused: bool(v[7]),
                                selected: bool(v[8]), expanded: bool(v[9]) ?? bool(v[12]), pressable: pressable, dialog: inDialog, ref: ref),
               find.map({ matches(line, $0) }) ?? true {
                var line = line
                if windows, depth == 0, role == "AXWindow", let nodeFrame { line["frame"] = frameLine(nodeFrame) }
                if pageContext, ref != nil {
                    if inWeb, textRoles.contains(role) { line["web"] = true }
                    if inPageDialog { line["pageDialog"] = true }
                    if role == "AXButton", defaults.contains(where: { CFEqual($0, node) }) { line["default"] = true }
                    if textRoles.contains(role), !isSecure, let digest = cutDigest(v[5]) { line["digest"] = digest }
                }
                let witness = (role == "AXTextArea" || role == "AXButton") && !inDialog ? conversation : nil
                if let ref {
                    if let witness { line["conversationKey"] = witness.key }
                    let draft: ClaudeDraft?
                    if let witness, role == "AXTextArea", bool(v[7]) == true, let digest = textDigest(v[5]) {
                        let value = ClaudeDraft(editor: node, digest: digest)
                        draft = value
                        line["draftDigest"] = digest
                        focusedClaudeEditors[witness.key, default: []].append(value)
                    } else { draft = nil }
                    let observedTextDigest = textRoles.contains(role) && draft == nil && !inDialog && !isSecure
                        ? textDigest(v[5]) : nil
                    // Empty is positive evidence. A missing/whitespace-only/redacted
                    // display value is not enough to let Hands fill this control.
                    if observedTextDigest != nil, (v[5] as? String) == "" { line["empty"] = true }
                    reading.refs[ref] = Ref(element: node, role: role, pid: pid, identifier: v[13] as? String, dialog: inDialog,
                                            claudeConversation: witness, claudeDraft: draft, observedTextDigest: observedTextDigest)
                    if !inDialog, InputIdentity.records(role: role) {
                        reading.refs[ref]?.inputIdentity = InputIdentity(window: parent.window, windowTitle: parent.title,
                            subrole: subrole, title: v[2] as? String, description: v[3] as? String, placeholder: v[4] as? String)
                    }
                    nextRef += 1
                }
                reading.elements.append(line)
            }
            if isSecure || windowOnly { return }
            // A table or list may hold thousands of rows: only its visible ones, when it says which.
            let visible = elements(kAXVisibleChildrenAttribute, of: node, limit: childLimit)
            for child in visible.isEmpty ? elements(kAXChildrenAttribute, of: node, limit: childLimit) : visible {
                visit(child, clip: area, screen: screen, depth: depth + 1, dialog: inDialog, web: inWeb, pageDialog: inPageDialog, conversation: conversation, root: parent)
                if reading.truncated { return }
            }
        }

        if pageContext { reading.elements = pages(of: app, pid: pid, maxDepth: maxDepth, deadline: deadline) }
        for window in appWindows {
            guard let v = attributes(window, [kAXRoleAttribute, kAXMinimizedAttribute, kAXPositionAttribute, kAXSizeAttribute,
                                              kAXSubroleAttribute, kAXTitleAttribute, kAXIdentifierAttribute] as [CFString]),
                  v[0] as? String == "AXWindow" else { continue }
            if bool(v[1]) == true {
                // Minimized: its title alone (as the Dock and the Window menu show it) so `restore` can name it.
                guard windows, owner(window) == pid else { continue }
                guard reading.elements.count < outputLimit else { reading.truncated = true; break }
                var line: [String: Any] = ["role": "window", "minimized": true]
                if let name = clip(v[5] as? String) { line["name"] = name }
                guard find.map({ matches(line, $0) }) ?? true else { continue }
                let ref = "e\(nextRef)"; nextRef += 1
                line["ref"] = ref
                reading.elements.append(line)
                reading.refs[ref] = Ref(element: window, role: "AXWindow", pid: pid, identifier: v[6] as? String,
                                        dialog: !minimizedOrdinary(window))
                continue
            }
            guard let origin = point(v[2]), let extent = size(v[3]), seenWindow(extent) else { continue }
            let frame = CGRect(origin: origin, size: extent)
            guard let screen = windowOnly ? frame : displays.first(where: { $0.intersects(frame) }) else { continue }
            let first = reading.elements.count
            let ordinary = ScopedAccessibilityInput.ordinaryWindow(window)
            // The window list for 「창 닫아」 holds the app's own windows. A dialog stays listed (and holds the close back).
            if windowOnly, ordinary, auxiliaryWindow(subrole: v[4] as? String) { continue }
            let attachedSheet = windowOnly && elements(kAXChildrenAttribute, of: window, limit: childLimit).contains {
                read(kAXRoleAttribute, of: $0) as? String == "AXSheet"
            }
            visit(window, clip: frame.intersection(screen), screen: screen, depth: 0,
                  dialog: !ordinary || attachedSheet, web: false, conversation: nil)
            if reading.truncated { break }
            if find == nil, observedBundleID?.lowercased() == "com.kakao.kakaotalkmac" {
                // Only Control may supply the semantic markers below, never app-provided text.
                for i in first..<reading.elements.count {
                    if let name = reading.elements[i]["name"] as? String, kakaoMarkers.contains(name) {
                        reading.elements[i]["name"] = nil
                    }
                }
                if ordinary, let name = v[5] as? String, !name.isEmpty, name == clip(name),
                   first < reading.elements.count, reading.elements[first]["role"] as? String == "window",
                   reading.elements[first]["name"] as? String == name {
                    annotateKakaoWindow(&reading, from: first, window: window, title: name, prior: kakaoDraft)
                }
            }
        }
        // The send button and focused editor must come from the same WebArea observation.
        let sendNames: Set<String> = ["send", "send message", "send prompt", "보내기", "메시지 보내기", "전송"]
        for i in reading.elements.indices {
            let line = reading.elements[i]
            guard line["role"] as? String == "button", let ref = line["ref"] as? String,
                  let name = (line["name"] as? String)?.lowercased(), sendNames.contains(name),
                  let key = line["conversationKey"] as? String, let editors = focusedClaudeEditors[key], editors.count == 1 else { continue }
            reading.refs[ref]?.claudeDraft = editors[0]
            reading.elements[i]["draftDigest"] = editors[0].digest
        }
        if applicationGrantBundleID == "sh.paseo.desktop", !reading.truncated, find == nil,
           let bound = paseoComposerRows(reading.elements, requireFocus: false), let editor = reading.refs[bound.editorRef],
           let digest = editor.observedTextDigest {
            let witness = PaseoComposer(serverId: bound.serverId, agentId: bound.agentId, editor: editor.element,
                                        draftDigest: digest, focused: bound.focused, displays: displays)
            reading.paseoComposer = witness
            reading.refs[bound.editorRef]?.paseoComposer = witness
            let address = "\(bound.serverId) \(bound.agentId)"
            let composerControls = Set(["AgentsToZ composer " + address] + ["low", "medium", "high"].map { "AgentsToZ set \($0) \(address)" })
            for row in reading.elements {
                guard row["role"] as? String == "button", let ref = row["ref"] as? String,
                      let name = row["name"] as? String else { continue }
                if sendNames.contains(name.lowercased()) {
                    if bound.focused { reading.refs[ref]?.paseoComposer = witness }
                } else if composerControls.contains(name) {
                    reading.refs[ref]?.paseoComposer = witness
                    reading.refs[ref]?.paseoControlName = name
                }
            }
        }
        return reading
    }

    private static let kakaoEditors: Set<String> = ["Enter a message", "메시지 입력", "메시지를 입력하세요"]
    private static let kakaoSearch = ["Search chatrooms, participants", "채팅방, 참여자 검색", "채팅방·참여자 검색"]
    private static let kakaoMarkers: Set<String> = [
        "KakaoTalk · Search field", "KakaoTalk · Composer", "KakaoTalk · Cleared composer", "KakaoTalk · Send"
    ]
    private static let kakaoSendLabels: Set<String> = ["Send", "Send Message", "Send message", "보내기", "메시지 보내기", "전송"]

    /// A fourth, unlabeled tool in the footer could be anything. Require an explicit and uncontradicted AX label.
    static func kakaoSendLabel(title: String?, description: String?, help: String?) -> Bool {
        let names = [title, description, help].compactMap { clip($0) }
        return !names.isEmpty && names.allSatisfy { kakaoSendLabels.contains($0) }
    }

    private static func kakaoSendControl(_ element: AXUIElement) -> Bool {
        guard let v = attributes(element, [kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute] as [CFString]) else { return false }
        return kakaoSendLabel(title: v[0] as? String, description: v[1] as? String, help: v[2] as? String)
    }

    private static func kakaoRow(_ row: AXUIElement) -> (cell: AXUIElement, title: String)? {
        guard let cell = elements(kAXChildrenAttribute, of: row, limit: 4).first,
              read(kAXRoleAttribute, of: cell) as? String == "AXCell",
              let title = elements(kAXChildrenAttribute, of: cell, limit: 12).first(where: {
                  read(kAXRoleAttribute, of: $0) as? String == "AXStaticText"
              }),
              let value = read(kAXValueAttribute, of: title) as? String, !value.isEmpty else { return nil }
        return (cell, value)
    }

    private static func containingWindow(_ element: AXUIElement) -> AXUIElement? {
        if let value = read(kAXWindowAttribute, of: element), CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID() {
            return (value as! AXUIElement)
        }
        var cursor = element
        for _ in 0..<30 {
            if read(kAXRoleAttribute, of: cursor) as? String == "AXWindow" { return cursor }
            guard let value = read(kAXParentAttribute, of: cursor), CFGetTypeID(value as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
            cursor = value as! AXUIElement
        }
        return nil
    }

    // The normal display line can trim whitespace or omit the placeholder. It is never an empty-draft witness.
    private static func verifiedKakaoField(_ ref: Ref, window: AXUIElement) -> String? {
        guard let parent = containingWindow(ref.element), CFEqual(parent, window), !ref.dialog,
              let value = read(kAXValueAttribute, of: ref.element) as? String,
              let digest = textDigest(value), digest == ref.observedTextDigest else { return nil }
        return value
    }

    private static func annotateKakaoWindow(_ reading: inout Reading, from first: Int,
                                            window: AXUIElement, title: String, prior: KakaoDraft?) {
        let range = first..<reading.elements.count
        if ["KakaoTalk", "카카오톡"].contains(title) {
            for i in range {
                guard let id = reading.elements[i]["ref"] as? String, let row = reading.refs[id] else { continue }
                if row.role == "AXRow" {
                    // An AXRow label can be a participant or message preview. Only expose the room's own exact name.
                    reading.elements[i]["name"] = nil
                    guard let info = kakaoRow(row.element), clip(info.title) == info.title else { continue }
                    reading.elements[i]["name"] = info.title
                    reading.refs[id]?.kakaoRowTitle = info.title
                } else if row.role == "AXTextField", kakaoSearch.contains(reading.elements[i]["name"] as? String ?? ""),
                          let value = verifiedKakaoField(row, window: window), value.utf16.count <= textCharacters {
                    reading.elements[i]["name"] = "KakaoTalk · Search field"
                    reading.elements[i]["value"] = value.isEmpty ? nil : value
                }
            }
            return
        }
        let editors = range.filter {
            reading.elements[$0]["role"] as? String == "textarea" &&
                kakaoEditors.contains(reading.elements[$0]["name"] as? String ?? "")
        }
        guard editors.count == 1, let index = editors.first,
              let editorID = reading.elements[index]["ref"] as? String, let editor = reading.refs[editorID],
              let draft = verifiedKakaoField(editor, window: window), let digest = editor.observedTextDigest else { return }
        let witness = KakaoComposer(window: window, title: title, editor: editor.element, digest: digest)
        reading.refs[editorID]?.kakaoComposer = witness
        if draft.isEmpty {
            let cleared = prior?.checking == true && prior?.room.sameRoom(as: witness) == true
            reading.elements[index]["name"] = cleared ? "KakaoTalk · Cleared composer" : "KakaoTalk · Composer"
            return
        }
        guard prior?.permitsSend(witness) == true else { return }
        reading.elements[index]["name"] = "KakaoTalk · Composer"
        let candidates = range.filter { i in
            guard i > index, reading.elements[i]["role"] as? String == "button",
                  let id = reading.elements[i]["ref"] as? String, let button = reading.refs[id],
                  let parent = containingWindow(button.element), CFEqual(parent, window) else { return false }
            return kakaoSendControl(button.element)
        }
        guard candidates.count == 1, let candidate = candidates.first,
              let id = reading.elements[candidate]["ref"] as? String, let button = reading.refs[id],
              actionNames(button.element).contains(kAXPressAction), !button.dialog else { return }
        reading.elements[candidate]["name"] = "KakaoTalk · Send"
        reading.refs[id]?.kakaoSend = witness
    }

    /// While a picker is open the editor can lose focus. Input and Send still require focus.
    static func paseoComposerRows(_ elements: [[String: Any]], requireFocus: Bool = true)
        -> (serverId: String, agentId: String, editorRef: String, focused: Bool)? {
        guard elements.filter({ $0["role"] as? String == "window" }).count == 1,
              !elements.contains(where: { $0["dialog"] as? Bool == true || $0["secure"] as? Bool == true || $0["minimized"] as? Bool == true }) else { return nil }
        let prefix = "AgentsToZ composer "
        let marks: [String] = elements.compactMap { line in
            guard line["role"] as? String == "button", let name = line["name"] as? String,
                  name.hasPrefix(prefix) else { return nil }
            return String(name.dropFirst(prefix.count))
        }
        guard marks.count == 1, let mark = marks.first else { return nil }
        let address = mark.split(separator: " ", omittingEmptySubsequences: false)
        guard address.count == 2 else { return nil }
        let serverId = String(address[0])
        let agentId = String(address[1])
        guard serverId.range(of: #"\Asrv_[A-Za-z0-9_-]{6,96}\z"#, options: .regularExpression) != nil,
              UUID(uuidString: agentId)?.uuidString.lowercased() == agentId else { return nil }
        let editors = elements.filter {
            $0["role"] as? String == "textarea" && $0["name"] as? String == "Message agent..."
                && $0["disabled"] as? Bool != true
        }
        guard editors.count == 1, let ref = editors.first?["ref"] as? String else { return nil }
        let focused = editors.first?["focused"] as? Bool == true
        guard !requireFocus || focused else { return nil }
        return (serverId, agentId, ref, focused)
    }

    private static func currentPaseoComposer(_ prior: PaseoComposer, target: Ref) -> Bool {
        let observation = read(pid: target.pid, displays: prior.displays, find: nil, applicationGrantBundleID: "sh.paseo.desktop")
        guard let next = observation.paseoComposer else { return false }
        return next.serverId == prior.serverId && next.agentId == prior.agentId
            && CFEqual(next.editor, prior.editor) && next.draftDigest == prior.draftDigest
            && observation.refs.values.contains { $0.paseoComposer != nil && $0.paseoControlName == target.paseoControlName && CFEqual($0.element, target.element) }
    }

    // MARK: acting

    private static func settable(_ name: String, _ element: AXUIElement) -> Bool {
        var value = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(element, name as CFString, &value) == .success && value.boolValue
    }
    private static func read(_ name: String, of element: AXUIElement) -> Any? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success, let value else { return nil }
        return value
    }
    private static func set(_ name: String, _ value: CFTypeRef, on element: AXUIElement) -> AXError {
        AXUIElementSetAttributeValue(element, name as CFString, value)
    }
    /// A state read back after an action: AppKit applies most at once or on the next turn of its run loop (60 ms); a
    /// pop-up's choice lands as its menu fades (~200 ms measured) and a minimize as its animation ends.
    private static func settled(within seconds: Double = 0.06, _ check: () -> Bool) async -> Bool {
        if check() { return true }
        let deadline = ProcessInfo.processInfo.systemUptime + seconds
        repeat {
            try? await Task.sleep(nanoseconds: 30_000_000)
            if check() { return true }
        } while ProcessInfo.processInfo.systemUptime < deadline
        return false
    }
    private static func checked(_ element: AXUIElement) -> Bool? { (read(kAXValueAttribute, of: element) as? NSNumber).map { $0.intValue != 0 } }
    private static func expandedState(_ element: AXUIElement, role: String) -> Bool? {
        if role == "AXDisclosureTriangle" { return checked(element) }
        return bool(read(kAXDisclosingAttribute, of: element)) ?? bool(read(kAXExpandedAttribute, of: element))
    }

    /// A minimized window reports the AXDialog subrole (measured on macOS 26 with a standard window), so only its modal
    /// flag tells a real dialog from a window in the Dock.
    private static func minimizedOrdinary(_ window: AXUIElement) -> Bool { bool(read(kAXModalAttribute, of: window)) != true }

    /// Re-reads the element and refuses when it is not the one observed, or is not one a background action may touch.
    static func recheck(_ ref: Ref, verifyInputIdentity: Bool = false) -> MutationResult? {
        if ref.dialog { return .refused("dialog-requires-pointer") }
        if let witness = ref.claudeConversation, !matchesClaudeConversation(ref.element, pid: ref.pid, witness) { return .refused("element-changed") }
        var names = [kAXRoleAttribute, kAXSubroleAttribute, kAXEnabledAttribute, kAXIdentifierAttribute]
        if verifyInputIdentity { names += [kAXTitleAttribute, kAXDescriptionAttribute, kAXPlaceholderValueAttribute] }
        guard AXUIElementSetMessagingTimeout(ref.element, 0.15) == .success, owner(ref.element) == ref.pid,
              let v = attributes(ref.element, names as [CFString]),
              v[0] as? String == ref.role, v[3] as? String == ref.identifier else { return .refused("element-changed") }
        if secure(role: ref.role, subrole: v[1] as? String) { return .refused("secure-element") }
        let window: Any? = ref.role == "AXWindow" ? ref.element : read(kAXWindowAttribute, of: ref.element)
        guard let window, CFGetTypeID(window as CFTypeRef) == AXUIElementGetTypeID(),
              owner(window as! AXUIElement) == ref.pid else { return .refused("element-changed") }
        let host = window as! AXUIElement
        if verifyInputIdentity {
            guard let prior = ref.inputIdentity, let fields = attributes(host, [kAXTitleAttribute as CFString]),
                  prior.matches(InputIdentity(window: host, windowTitle: fields[0] as? String, subrole: v[1] as? String,
                     title: v[4] as? String, description: v[5] as? String, placeholder: v[6] as? String)) else {
                return .refused("element-changed")
            }
        }
        let minimized = bool(read(kAXMinimizedAttribute, of: host)) == true
        // In a minimized window only the window itself is acted on (restore); its controls are out of sight.
        if minimized, ref.role != "AXWindow" { return .refused("window-minimized") }
        if !(minimized ? minimizedOrdinary(host) : ScopedAccessibilityInput.ordinaryWindow(host)) { return .refused("dialog-requires-pointer") }
        if bool(v[2]) == false { return .refused("element-disabled") }
        return nil
    }

    /// The menu item `path` names in `pid`'s menu bar, walking closed menus by title only. Nothing read is returned.
    private static func menuItem(pid: pid_t, path: [String]) -> AXUIElement? {
        let app = AXUIElementCreateApplication(pid)
        guard AXUIElementSetMessagingTimeout(app, 0.15) == .success, let bar = read(kAXMenuBarAttribute, of: app),
              CFGetTypeID(bar as CFTypeRef) == AXUIElementGetTypeID() else { return nil }
        var level = elements(kAXChildrenAttribute, of: bar as! AXUIElement, limit: childLimit)
        for (depth, title) in path.enumerated() {
            let titles = level.map { read(kAXTitleAttribute, of: $0) as? String }
            guard let index = pick(title, among: titles) else { return nil }
            let item = level[index]
            let menus = elements(kAXChildrenAttribute, of: item, limit: 4).filter { read(kAXRoleAttribute, of: $0) as? String == "AXMenu" }
            if depth == path.count - 1 {
                // The last title is a command: a menu bar title or a submenu is not one.
                guard read(kAXRoleAttribute, of: item) as? String == "AXMenuItem", menus.isEmpty else { return nil }
                return item
            }
            guard let menu = menus.first else { return nil }
            level = elements(kAXChildrenAttribute, of: menu, limit: childLimit)
        }
        return nil
    }

    /// A pop-up's option by its text: opens its menu, presses the one item `text` names, or closes the menu again.
    private static func choose(_ text: String, on element: AXUIElement, role: String, available: [String],
                               dispatch: (() -> AXError) -> MutationResult?) async -> MutationResult {
        let open = available.contains(kAXShowMenuAction) ? kAXShowMenuAction : available.contains(kAXPressAction) ? kAXPressAction : nil
        guard let open else { return .refused("action-unsupported") }
        if let failed = dispatch({ AXUIElementPerformAction(element, open as CFString) }) { return failed }
        var menu: AXUIElement?
        for _ in 0..<10 {
            menu = elements(kAXChildrenAttribute, of: element, limit: 4).first { read(kAXRoleAttribute, of: $0) as? String == "AXMenu" }
            if menu != nil { break }
            try? await Task.sleep(nanoseconds: 50_000_000)
        }
        // The menu opened (or may have): from here every way out leaves it closed, or says it may not be.
        guard let menu else { return .dispatchedUnverified }
        let items = elements(kAXChildrenAttribute, of: menu, limit: childLimit)
        let titles = items.map { read(kAXRoleAttribute, of: $0) as? String == "AXMenuItem" ? read(kAXTitleAttribute, of: $0) as? String : nil }
        guard let index = pick(text, among: titles), bool(read(kAXEnabledAttribute, of: items[index])) != false else {
            let failed = dispatch({ AXUIElementPerformAction(menu, kAXCancelAction as CFString) })
            return failed == nil ? .refused("option-unavailable") : .dispatchedUnverified
        }
        if let failed = dispatch({ AXUIElementPerformAction(items[index], kAXPressAction as CFString) }) {
            // The menu was open: a refusal now is not "nothing happened". An unknown press stays unknown.
            if failed != .refused("guard-refused") { _ = dispatch({ AXUIElementPerformAction(menu, kAXCancelAction as CFString) }) }
            return failed == .unknown ? .unknown : .dispatchedUnverified
        }
        // A pull-down button has no value to read back; a pop-up shows the chosen title.
        guard role == "AXPopUpButton" else { return .dispatchedUnverified }
        return await settled(within: 0.8) { read(kAXValueAttribute, of: element) as? String == titles[index] } ? .confirmed : .dispatchedUnverified
    }

    /// Performs `action` on `ref`. The caller has checked the observation, the app's identity, scope and the consent
    /// environment immediately before; `beforeDispatch` repeats those checks right before the event leaves.
    /// `typeKeys` sends `type` text once as key events when Chromium dropped the insert; the caller sends only while
    /// `ref`'s element is still the app's focus (`TextEntryEvidence`).
    static func perform(_ action: String, on ref: Ref, text: String?, point target: CGPoint? = nil, size wanted: CGSize? = nil,
                        screens: @autoclosure () -> [Screen] = [], beforeDispatch: () throws -> Void, beforeInput: () throws -> Void = {},
                        typeKeys: ((String) async -> MutationResult)? = nil) async -> MutationResult {
        if let refusal = recheck(ref) { return refusal }
        let element = ref.element, role = ref.role
        let available = actionNames(element)
        if action == "press", let title = ref.kakaoRowTitle {
            guard let current = kakaoRow(element), current.title == title, owner(current.cell) == ref.pid else {
                return .refused("target-changed")
            }
            if !available.contains(kAXPressAction) {
                let actions = actionNames(current.cell)
                guard let open = [kAXPressAction, "AXOpen"].first(where: { actions.contains($0) }) else {
                    return .refused("action-unsupported")
                }
                do { try beforeDispatch() } catch { return .refused("guard-refused") }
                if let refusal = recheck(ref, verifyInputIdentity: true) { return refusal }
                guard let fresh = kakaoRow(element), fresh.title == title, CFEqual(fresh.cell, current.cell) else {
                    return .refused("target-changed")
                }
                do { try beforeInput() } catch { return .refused("guard-refused") }
                let error = AXUIElementPerformAction(current.cell, open as CFString)
                return error == .success ? .dispatchedUnverified : ScopedAccessibilityInput.outcome(error)
            }
        }
        guard admits(action: action, role: role, available: available, hasText: text != nil) else { return .refused("action-unsupported") }
        // A minimized window is only brought back (or left minimized): everything else waits for it to be on screen.
        let minimized = role == "AXWindow" && bool(read(kAXMinimizedAttribute, of: element)) == true
        if minimized, action != "restore", action != "minimize" { return .refused("window-minimized") }
        func dispatch(_ send: () -> AXError) -> MutationResult? {
            if let prior = ref.paseoComposer,
               action == "type" && !prior.focused || !currentPaseoComposer(prior, target: ref) { return .refused("composer-changed") }
            do { try beforeDispatch() } catch { return .refused("guard-refused") }
            let bound = InputIdentity.required(action: action, role: role)
            let room = action == "press" ? ref.kakaoSend : ref.kakaoComposer
            if bound || ref.claudeDraft != nil || room != nil,
               let refusal = recheck(ref, verifyInputIdentity: bound) { return refusal }
            if let draft = ref.claudeDraft {
                guard let witness = ref.claudeConversation, owner(draft.editor) == ref.pid,
                      CFEqual(draft.editor, ref.element) || matchesClaudeConversation(draft.editor, pid: ref.pid, witness),
                      textDigest(read(kAXValueAttribute, of: draft.editor)) == draft.digest else { return .refused("composer-changed") }
            }
            if ["type", "set-value"].contains(action), let digest = ref.observedTextDigest,
               textDigest(read(kAXValueAttribute, of: element)) != digest { return .refused("composer-changed") }
            if action == "press", let title = ref.kakaoRowTitle,
               kakaoRow(element)?.title != title { return .refused("target-changed") }
            if let room {
                guard action != "press" || kakaoSendControl(element),
                      let inputWindow = containingWindow(element), let editorWindow = containingWindow(room.editor),
                      CFEqual(inputWindow, room.window), CFEqual(editorWindow, room.window),
                      owner(room.editor) == ref.pid, read(kAXTitleAttribute, of: room.window) as? String == room.title,
                      read(kAXRoleAttribute, of: room.editor) as? String == "AXTextArea",
                      !secure(role: "AXTextArea", subrole: read(kAXSubroleAttribute, of: room.editor) as? String),
                      textDigest(read(kAXValueAttribute, of: room.editor)) == room.digest else { return .refused("composer-changed") }
                // AX reads can be slow. Repeat Control's HID/foreground guard at the dispatch boundary.
                do { try beforeDispatch() } catch { return .refused("guard-refused") }
            }
            do { try beforeInput() } catch { return .refused("guard-refused") }
            let error = send()
            return error == .success ? nil : ScopedAccessibilityInput.outcome(error)
        }
        func perform(_ name: String) -> MutationResult {
            dispatch {
                // Reads wait 0.15 s; an action waits for the app to carry it out. A background app (Calculator under App
                // Nap, 2026-12-20) took longer than 0.15 s to answer a press it did make: kAXErrorCannotComplete came back,
                // the receipt said unknown and the grant stopped, while the display showed the digit.
                _ = AXUIElementSetMessagingTimeout(element, actionMessagingTimeout)
                return AXUIElementPerformAction(element, name as CFString)
            } ?? .dispatchedUnverified
        }
        switch action {
        case "press": return perform(pressAction(role: role, available: available)!)
        case "close":
            guard let raw = read(kAXCloseButtonAttribute, of: element),
                  CFGetTypeID(raw as CFTypeRef) == AXUIElementGetTypeID() else { return .refused("action-unsupported") }
            let button = raw as! AXUIElement
            guard owner(button) == ref.pid,
                  read(kAXSubroleAttribute, of: button) as? String == "AXCloseButton",
                  bool(read(kAXEnabledAttribute, of: button)) == true else { return .refused("action-unsupported") }
            if let failed = dispatch({ AXUIElementPerformAction(button, kAXPressAction as CFString) }) { return failed }
            let application = AXUIElementCreateApplication(ref.pid)
            return await settled(within: 1.0) {
                guard let remaining = read(kAXWindowsAttribute, of: application) as? [AXUIElement] else { return false }
                return !remaining.contains { CFEqual($0, element) }
            } ? .confirmed : .dispatchedUnverified
        case "show-menu": return perform(kAXShowMenuAction)
        case "increment": return perform(kAXIncrementAction)
        case "decrement": return perform(kAXDecrementAction)
        case "scroll-to": return perform("AXScrollToVisible")
        case "focus":
            guard settable(kAXFocusedAttribute, element) else { return .refused("action-unsupported") }
            if let failed = dispatch({ set(kAXFocusedAttribute, kCFBooleanTrue, on: element) }) { return failed }
            return await settled { bool(read(kAXFocusedAttribute, of: element)) == true } ? .confirmed : .dispatchedUnverified
        case "select":
            guard settable(kAXSelectedAttribute, element) else { return .refused("action-unsupported") }
            if let failed = dispatch({ set(kAXSelectedAttribute, kCFBooleanTrue, on: element) }) { return failed }
            return await settled { bool(read(kAXSelectedAttribute, of: element)) == true } ? .confirmed : .dispatchedUnverified
        case "set-value":
            guard let text, settable(kAXValueAttribute, element) else { return .refused("action-unsupported") }
            let numeric = !textRoles.contains(role)
            let value: CFTypeRef
            if numeric { guard let number = Double(text), number.isFinite else { return .refused("value-not-a-number") }; value = NSNumber(value: number) }
            else { value = text as CFString }
            if let failed = dispatch({ set(kAXValueAttribute, value, on: element) }) { return failed }
            return await settled {
                let now = read(kAXValueAttribute, of: element)
                return numeric ? (now as? NSNumber)?.doubleValue == (value as! NSNumber).doubleValue : now as? String == text
            } ? .confirmed : .dispatchedUnverified
        case "clear":
            guard settable(kAXValueAttribute, element) else { return .refused("action-unsupported") }
            if let failed = dispatch({ set(kAXValueAttribute, "" as CFString, on: element) }) { return failed }
            return await settled { (read(kAXValueAttribute, of: element) as? String)?.isEmpty == true } ? .confirmed : .dispatchedUnverified
        case "type":
            // Insert at the caret as typing does (replacing a selection); the field gets focus first when it has none.
            guard let text else { return .refused("type-unsupported") }
            let before = read(kAXValueAttribute, of: element) as? String
            if let witness = ref.paseoComposer, CFEqual(witness.editor, element) {
                guard before == "", settable(kAXValueAttribute, element) else { return .refused("composer-changed") }
                if let failed = dispatch({ set(kAXValueAttribute, text as CFString, on: element) }) { return failed }
                return await settled(within: 0.25) { read(kAXValueAttribute, of: element) as? String == text } ? .confirmed : .dispatchedUnverified
            }
            if !settable(kAXSelectedTextAttribute, element) {
                // Chromium's contenteditable can expose only AXValue. The same observed Claude editor must
                // be empty here and at the dispatch check before setting the complete value.
                guard let draft = ref.claudeDraft, CFEqual(draft.editor, element), before == "",
                      settable(kAXValueAttribute, element) else { return .refused("type-unsupported") }
                if let failed = dispatch({ set(kAXValueAttribute, text as CFString, on: element) }) { return failed }
                return await settled { read(kAXValueAttribute, of: element) as? String == text } ? .confirmed : .dispatchedUnverified
            }
            if bool(read(kAXFocusedAttribute, of: element)) != true, settable(kAXFocusedAttribute, element) {
                if let failed = dispatch({ set(kAXFocusedAttribute, kCFBooleanTrue, on: element) }) { return failed }
            }
            // A definite failure here leaves at most the focus moved, never text typed.
            if let failed = dispatch({ set(kAXSelectedTextAttribute, text as CFString, on: element) }) { return failed }
            guard let before else { return .dispatchedUnverified }
            let inserted = await ScopedAccessibilityInput.watch(element, before: before, text: text,
                                                                seconds: ScopedAccessibilityInput.insertWatchSeconds)
            // Chromium web content answers success to the insert and drops it (Codex in ChatGPT.app, 2026-12-13): the
            // value proved unchanged, so the same text goes once as keys to this same focused element.
            guard inserted.keysMayFollow, let typeKeys else { return inserted.sentResult }
            let keyed = await typeKeys(text)
            guard keyed == .dispatchedUnverified else { return keyed }
            return await ScopedAccessibilityInput.watch(element, before: before, text: text,
                                                        seconds: ScopedAccessibilityInput.keysWatchSeconds).sentResult
        case "raise":
            if let failed = dispatch({ AXUIElementPerformAction(element, kAXRaiseAction as CFString) }) { return failed }
            return await settled { bool(read(kAXMainAttribute, of: element)) == true } ? .confirmed : .dispatchedUnverified
        case "minimize":
            if bool(read(kAXMinimizedAttribute, of: element)) == true { return .confirmed }
            guard settable(kAXMinimizedAttribute, element) else { return .refused("action-unsupported") }
            if let failed = dispatch({ set(kAXMinimizedAttribute, kCFBooleanTrue, on: element) }) { return failed }
            return await settled(within: 1.5) { bool(read(kAXMinimizedAttribute, of: element)) == true } ? .confirmed : .dispatchedUnverified
        case "restore":
            if !minimized { return .confirmed }
            guard settable(kAXMinimizedAttribute, element) else { return .refused("action-unsupported") }
            if let failed = dispatch({ set(kAXMinimizedAttribute, kCFBooleanFalse, on: element) }) { return failed }
            return await settled(within: 1.5) { bool(read(kAXMinimizedAttribute, of: element)) == false } ? .confirmed : .dispatchedUnverified
        case "move", "resize", "maximize":
            if bool(read("AXFullScreen", of: element)) == true { return .refused("window-fullscreen") }
            guard let origin = point(read(kAXPositionAttribute, of: element)), let extent = size(read(kAXSizeAttribute, of: element)) else {
                return .refused("element-changed")
            }
            // Only window geometry mutations need AppKit's visible areas. Ordinary
            // AX presses still run the layout, foreground, overlay and input guards.
            let screens = screens()
            let frame: CGRect
            switch action {
            case "move": guard let target else { return .refused("action-unsupported") }; frame = CGRect(origin: target, size: extent)
            case "resize": guard let wanted else { return .refused("action-unsupported") }; frame = CGRect(origin: origin, size: wanted)
            default:
                guard let filled = maximized(CGRect(origin: origin, size: extent), on: screens) else { return .refused("window-off-display") }
                frame = filled
            }
            guard fits(frame, on: screens.map(\.frame)) else { return .refused("frame-off-display") }
            let moves = !near(CGRect(origin: frame.origin, size: .zero), CGRect(origin: origin, size: .zero))
            let sizes = abs(frame.width - extent.width) > 1 || abs(frame.height - extent.height) > 1
            if !moves, !sizes { return .confirmed }
            if moves, !settable(kAXPositionAttribute, element) { return .refused("action-unsupported") }
            if sizes, !settable(kAXSizeAttribute, element) { return .refused("action-unsupported") }
            // The position first (a larger size at the old origin could run off the display), then the size.
            var sent = false
            if moves {
                var origin = frame.origin
                guard let value = AXValueCreate(.cgPoint, &origin) else { return .refused("action-unsupported") }
                if let failed = dispatch({ set(kAXPositionAttribute, value, on: element) }) { return failed }
                sent = true
            }
            if sizes {
                var extent = frame.size
                guard let value = AXValueCreate(.cgSize, &extent) else { return sent ? .dispatchedUnverified : .refused("action-unsupported") }
                if let failed = dispatch({ set(kAXSizeAttribute, value, on: element) }) {
                    // The window may already have moved: a refusal now is not "nothing happened".
                    return sent ? (failed == .unknown ? .unknown : .dispatchedUnverified) : failed
                }
            }
            // An app may hold a minimum or maximum size, or snap to a grid: the next observation's frame says where it went.
            return await settled(within: 0.3) {
                guard let o = point(read(kAXPositionAttribute, of: element)), let e = size(read(kAXSizeAttribute, of: element)) else { return false }
                let now = CGRect(origin: o, size: e)
                return action == "maximize" ? fills(now, frame) : near(now, frame)
            } ? .confirmed : .dispatchedUnverified
        case "menu":
            guard let text, let path = menuPath(text) else { return .refused("menu-path-invalid") }
            // A menu command goes to the app's main window: the ref names that window, so it must be the main one, or the
            // focused one of an app that has no main window.
            let application = AXUIElementCreateApplication(ref.pid)
            let mainWindow = read(kAXMainWindowAttribute, of: application), focusedWindow = read(kAXFocusedWindowAttribute, of: application)
            let isFocused = focusedWindow.map { CFGetTypeID($0 as CFTypeRef) == AXUIElementGetTypeID() && CFEqual($0 as CFTypeRef, element) } ?? false
            guard menuWindowAccepted(isMain: bool(read(kAXMainAttribute, of: element)), appHasMainWindow: mainWindow != nil,
                                     isFocusedWindow: isFocused) else { return .refused("window-not-main") }
            guard let item = menuItem(pid: ref.pid, path: path) else { return .refused("menu-item-unavailable") }
            if bool(read(kAXEnabledAttribute, of: item)) == false { return .refused("menu-item-disabled") }
            return dispatch({ AXUIElementPerformAction(item, kAXPressAction as CFString) }) ?? .dispatchedUnverified
        case "choose":
            guard let text else { return .refused("action-unsupported") }
            if role == "AXComboBox", settable(kAXValueAttribute, element) {
                if let failed = dispatch({ set(kAXValueAttribute, text as CFString, on: element) }) { return failed }
                return await settled(within: 0.3) { read(kAXValueAttribute, of: element) as? String == text } ? .confirmed : .dispatchedUnverified
            }
            return await choose(text, on: element, role: role, available: available, dispatch: dispatch)
        case "check", "uncheck", "expand", "collapse":
            let wanted = action == "check" || action == "expand"
            let state: () -> Bool? = { action == "check" || action == "uncheck" ? checked(element) : expandedState(element, role: role) }
            if state() == wanted { return .confirmed }
            if role == "AXRow" {
                guard settable(kAXDisclosingAttribute, element) else { return .refused("action-unsupported") }
                if let failed = dispatch({ set(kAXDisclosingAttribute, wanted ? kCFBooleanTrue : kCFBooleanFalse, on: element) }) { return failed }
            } else {
                guard let press = pressAction(role: role, available: available) else { return .refused("action-unsupported") }
                if let failed = dispatch({ AXUIElementPerformAction(element, press as CFString) }) { return failed }
            }
            return await settled { state() == wanted } ? .confirmed : .dispatchedUnverified
        default: return .refused("action-unsupported")
        }
    }
}
