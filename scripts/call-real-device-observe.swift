// Host observer for scripts/call-real-device.ts. Reads system state through Accessibility (`state`, and `watch-call`,
// which samples only the Call window's reply rows for a short time) and performs only three narrow actions: put one line into the AgentsToZ Call box and press its send button, close one exact window of a
// test-owned app, and press 「저장 안 함」 on a test-created TextEdit sheet. It never moves the pointer or posts keys.
import AppKit
import ApplicationServices
import IOKit

let callBundle = "com.intenet.agentstozbycs"
let callTitle = "아젠투지 호출"
let inputLabel = "아젠투지에게 입력"
let sendLabel = "입력한 글 보내기"
let providerLabel = "OpenAI 공식 API 키 발급 페이지"
let unfoldLabel = "대화 상대·입력칸 펼치기"

func value(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var result: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, attribute as CFString, &result) == .success ? result : nil
}
func text(_ element: AXUIElement, _ attribute: String) -> String {
    let result = value(element, attribute)
    if let url = result as? URL { return url.absoluteString }
    if let string = result as? String { return string }
    if let number = result as? NSNumber { return number.stringValue }
    return ""
}
func classes(_ element: AXUIElement) -> [String] { value(element, "AXDOMClassList") as? [String] ?? [] }
func children(_ element: AXUIElement) -> [AXUIElement] { value(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] }
func descendants(_ root: AXUIElement, limit: Int = 2_500) -> [AXUIElement] {
    var pending = [root], found: [AXUIElement] = []
    while let element = pending.popLast(), found.count < limit {
        found.append(element)
        pending.append(contentsOf: children(element).reversed())
    }
    return found
}
func staticTexts(_ root: AXUIElement) -> [String] {
    descendants(root, limit: 200).filter { text($0, kAXRoleAttribute) == kAXStaticTextRole }
        .map { text($0, kAXValueAttribute) }.filter { !$0.isEmpty }
}
func clip(_ value: String, _ size: Int = 2_000) -> String { String(value.prefix(size)) }

func idleSeconds() -> Double {
    let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOHIDSystem"))
    defer { IOObjectRelease(service) }
    guard service != 0, let raw = IORegistryEntryCreateCFProperty(service, "HIDIdleTime" as CFString, kCFAllocatorDefault, 0)?
        .takeRetainedValue() as? NSNumber else { return -1 }
    return raw.doubleValue / 1_000_000_000
}

struct WindowState: Encodable {
    let title: String; let subrole: String; let minimized: Bool; let fullscreen: Bool
    /// AXSize in points; -1 when the window does not report one. A 0×0 window is a transient helper, not a window.
    let width: Double; let height: Double
    let texts: [String]; let fields: [String]; let documentText: String
}
struct AppState: Encodable { let running: Bool; let pid: Int32?; let hidden: Bool; let windows: [WindowState] }
struct Line: Encodable { let role: String; let text: String }
struct CallState: Encodable {
    let found: Bool; let active: Bool; let textOnly: Bool; let fullscreen: Bool; let status: String
    let fieldValue: String; let fieldEnabled: Bool; let sendEnabled: Bool
    let captions: [Line]; let notices: [String]; let errors: [String]; let handsPending: Bool; let providerPanel: Bool
    /// The dock is folded to one line (fold button reads 「대화 상대·입력칸 펼치기」): one caption row, no input box.
    let folded: Bool
}
struct State: Encodable {
    let front: String; let idleSeconds: Double; let pointer: [Double]; let apps: [String: AppState]; let call: CallState
}

func application(_ bundle: String) -> NSRunningApplication? {
    NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first { !$0.isTerminated }
}
func windows(_ app: NSRunningApplication?) -> [AXUIElement] {
    guard let app else { return [] }
    let element = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(element, 1.5)
    return value(element, kAXWindowsAttribute) as? [AXUIElement] ?? []
}
func size(_ element: AXUIElement) -> (Double, Double) {
    guard let raw = value(element, kAXSizeAttribute), CFGetTypeID(raw) == AXValueGetTypeID() else { return (-1, -1) }
    var size = CGSize.zero
    guard AXValueGetValue(raw as! AXValue, .cgSize, &size) else { return (-1, -1) }
    return (Double(size.width), Double(size.height))
}
func observeWindow(_ window: AXUIElement, deep: Bool) -> WindowState {
    let nodes = deep ? Array(descendants(window, limit: 1_500).dropFirst()) : []
    let texts = Array(nodes.lazy.filter { text($0, kAXRoleAttribute) == kAXStaticTextRole }
        .map { clip(text($0, kAXValueAttribute), 200) }.filter { !$0.isEmpty }.prefix(120))
    let fields = Array(nodes.lazy.filter { [kAXTextFieldRole, "AXSearchField", kAXComboBoxRole].contains(text($0, kAXRoleAttribute)) }
        .map { clip(text($0, kAXValueAttribute), 200) }.prefix(20))
    let area = nodes.first { text($0, kAXRoleAttribute) == kAXTextAreaRole }.map { clip(text($0, kAXValueAttribute)) } ?? ""
    let (width, height) = size(window)
    return WindowState(title: text(window, kAXTitleAttribute), subrole: text(window, kAXSubroleAttribute),
                       minimized: value(window, kAXMinimizedAttribute) as? Bool ?? false,
                       fullscreen: value(window, "AXFullScreen") as? Bool ?? false,
                       width: width, height: height,
                       texts: texts, fields: fields, documentText: area)
}
func observeApp(_ bundle: String, deep: Bool) -> AppState {
    guard let app = application(bundle) else { return AppState(running: false, pid: nil, hidden: false, windows: []) }
    // Finder: titles only. Its other windows belong to the person; the runner keeps only scratch titles.
    let readContent = deep && bundle != "com.apple.finder"
    return AppState(running: true, pid: app.processIdentifier, hidden: app.isHidden,
                    windows: windows(app).prefix(12).map { observeWindow($0, deep: readContent) })
}

struct CallControls { let window: AXUIElement; let field: AXUIElement?; let send: AXUIElement?; let nodes: [AXUIElement] }
func callControls() -> CallControls? {
    let matching = windows(application(callBundle)).filter { text($0, kAXTitleAttribute) == callTitle }
    guard matching.count == 1, let window = matching.first else { return nil }
    let nodes = descendants(window)
    func control(_ role: String, _ label: String) -> AXUIElement? {
        let found = nodes.filter { text($0, kAXRoleAttribute) == role && text($0, kAXDescriptionAttribute) == label }
        return found.count == 1 ? found.first : nil
    }
    return CallControls(window: window, field: control(kAXTextFieldRole, inputLabel), send: control(kAXButtonRole, sendLabel), nodes: nodes)
}
func observeCall() -> CallState {
    guard let call = callControls() else {
        return CallState(found: false, active: false, textOnly: false, fullscreen: false, status: "", fieldValue: "", fieldEnabled: false,
                         sendEnabled: false, captions: [], notices: [], errors: [], handsPending: false, providerPanel: false, folded: false)
    }
    let nodes = call.nodes
    let dockButton = nodes.first { classes($0).contains("az-voice-dock__call") }
    let dockLabel = dockButton.map { text($0, kAXDescriptionAttribute) } ?? ""
    let fullscreen = nodes.contains { classes($0).contains("az-voice-dock__fullscreen-panel") }
    let captions: [Line] = nodes.filter { classes($0).contains("az-voice-dock__said") }.compactMap { node in
        let parts = staticTexts(node)
        guard let speaker = parts.first else { return nil }
        return Line(role: speaker == "나" ? "user" : "assistant", text: parts.dropFirst().joined())
    }
    let notices = nodes.filter { classes($0).contains("az-voice-dock__notice") }.map { staticTexts($0).joined(separator: " ") }
    let errors = nodes.filter { classes($0).contains("az-voice-dock__error") }.map { staticTexts($0).joined(separator: " ") }
    let active = dockLabel.hasPrefix("아젠투지 · ")
    let status = active ? String(dockLabel.dropFirst("아젠투지 · ".count)).replacingOccurrences(of: " · 대화 창 열기", with: "") : dockLabel
    return CallState(found: true, active: active,
                     textOnly: active ? status.contains("텍스트로만") : dockLabel.contains("텍스트 시작"),
                     fullscreen: fullscreen, status: status,
                     fieldValue: call.field.map { text($0, kAXValueAttribute) } ?? "",
                     fieldEnabled: call.field.flatMap { value($0, kAXEnabledAttribute) as? Bool } ?? false,
                     sendEnabled: call.send.flatMap { value($0, kAXEnabledAttribute) as? Bool } ?? false,
                     captions: captions, notices: notices.filter { !$0.isEmpty }, errors: errors.filter { !$0.isEmpty },
                     handsPending: notices.contains { $0.contains("핸즈 실행 중") },
                     providerPanel: nodes.contains { text($0, kAXRoleAttribute) == kAXButtonRole && text($0, kAXTitleAttribute).contains(providerLabel) },
                     folded: nodes.contains { text($0, kAXRoleAttribute) == kAXButtonRole && text($0, kAXDescriptionAttribute) == unfoldLabel })
}

/// One sample of the Call's reply rows, kept only when it differs from the sample before it.
struct Frame: Encodable { let atMs: Int; let captions: [Line]; let notices: [String]; let errors: [String]; let handsPending: Bool }
struct Watch: Encodable { let samples: Int; let frames: [Frame] }
/// Reply rows under the dock in one pass: each node's class list is read once, and the memory-notice and beeper
/// regions (never reply rows) are not walked. Much cheaper than observeCall, so it can sample every ~50 ms.
func replyRows(_ dock: AXUIElement) -> (captions: [Line], notices: [String], errors: [String], pending: Bool) {
    var captions: [Line] = [], notices: [String] = [], errors: [String] = []
    var pending = [dock], visited = 0
    while let node = pending.popLast(), visited < 1_500 {
        visited += 1
        let list = classes(node)
        if list.contains("az-notices") || list.contains("az-beeper") { continue }
        if list.contains("az-voice-dock__said") {
            let parts = staticTexts(node)
            if let speaker = parts.first { captions.append(Line(role: speaker == "나" ? "user" : "assistant", text: parts.dropFirst().joined())) }
            continue
        }
        if list.contains("az-voice-dock__notice") { let t = staticTexts(node).joined(separator: " "); if !t.isEmpty { notices.append(t) }; continue }
        if list.contains("az-voice-dock__error") { let t = staticTexts(node).joined(separator: " "); if !t.isEmpty { errors.append(t) }; continue }
        pending.append(contentsOf: children(node).reversed())
    }
    return (captions, notices, errors, notices.contains { $0.contains("핸즈 실행 중") })
}
func watchCall(durationMs: Int, intervalMs: Int) -> Watch {
    let start = Date()
    var frames: [Frame] = [], samples = 0
    guard let call = callControls() else { return Watch(samples: 0, frames: []) }
    // The dock region (AXLandmarkComplementary 「아젠투지 텍스트 대화」/「…음성」, class az-voice-dock); else the whole window.
    func findDock(_ call: CallControls) -> AXUIElement { call.nodes.first { classes($0).contains("az-voice-dock") } ?? call.window }
    var dock = findDock(call)
    var last: (captions: [String], notices: [String], errors: [String], pending: Bool)? = nil
    repeat {
        // React may replace the dock element (view change); a stale element has no children, so find it again.
        if children(dock).isEmpty, let again = callControls() { dock = findDock(again) }
        let rows = replyRows(dock)
        samples += 1
        let key = (rows.captions.map { $0.role + "\u{1f}" + $0.text }, rows.notices, rows.errors, rows.pending)
        if last == nil || last!.captions != key.0 || last!.notices != key.1 || last!.errors != key.2 || last!.pending != key.3 {
            frames.append(Frame(atMs: Int(Date().timeIntervalSince(start) * 1000), captions: rows.captions, notices: rows.notices,
                                errors: rows.errors, handsPending: rows.pending))
            last = key
        }
        let elapsed = Date().timeIntervalSince(start) * 1000
        if elapsed >= Double(durationMs) { break }
        usleep(useconds_t(max(10, min(intervalMs, durationMs - Int(elapsed))) * 1000))
    } while true
    return Watch(samples: samples, frames: frames)
}

func emit<T: Encodable>(_ value: T) {
    print(String(decoding: try! JSONEncoder().encode(value), as: UTF8.self))
}
struct Outcome: Encodable { let ok: Bool; let reason: String }
func fail(_ reason: String) -> Never { emit(Outcome(ok: false, reason: reason)); exit(0) }

guard AXIsProcessTrusted() else {
    fputs("Accessibility permission is required for the terminal that runs this observer.\n", stderr)
    exit(2)
}
let arguments = Array(CommandLine.arguments.dropFirst())
switch arguments.first {
case "state":
    // state <deep yes|no> <bundle,bundle,...>
    guard arguments.count == 3 else { exit(64) }
    let deep = arguments[1] == "yes"
    var apps: [String: AppState] = [:]
    for bundle in arguments[2].split(separator: ",").map(String.init) where !bundle.isEmpty { apps[bundle] = observeApp(bundle, deep: deep) }
    let pointer = NSEvent.mouseLocation
    emit(State(front: NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "", idleSeconds: idleSeconds(),
               pointer: [Double(pointer.x), Double(pointer.y)], apps: apps, call: observeCall()))
case "watch-call":
    // watch-call <durationMs> <intervalMs>: read-only; every distinct reply-row frame of the Call window in that time.
    guard arguments.count == 3, let duration = Int(arguments[1]), let interval = Int(arguments[2]),
          (1...10_000).contains(duration), (10...1_000).contains(interval) else { exit(64) }
    emit(watchCall(durationMs: duration, intervalMs: interval))
case "send":
    // send <text>: only into an empty, enabled Call box; the send button must turn enabled from the typed value.
    guard arguments.count == 2, !arguments[1].isEmpty else { exit(64) }
    guard let call = callControls(), let field = call.field, let send = call.send else { fail("call-controls-not-unique") }
    guard text(field, kAXValueAttribute).isEmpty else { fail("call-box-has-draft") }
    guard value(field, kAXEnabledAttribute) as? Bool == true else { fail("call-box-disabled") }
    AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    guard AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, arguments[1] as CFString) == .success else { fail("value-not-settable") }
    var ready = false
    for _ in 0..<15 {
        usleep(100_000)
        if text(field, kAXValueAttribute) == arguments[1], value(send, kAXEnabledAttribute) as? Bool == true { ready = true; break }
    }
    guard ready else {
        AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, "" as CFString)
        fail("page-did-not-take-value")
    }
    guard AXUIElementPerformAction(send, kAXPressAction as CFString) == .success else { fail("send-press-failed") }
    emit(Outcome(ok: true, reason: "ax-value"))
case "press-send":
    // After a keyboard paste fallback: press send only when the box holds exactly <text>.
    guard arguments.count == 2, let call = callControls(), let field = call.field, let send = call.send else { fail("call-controls-not-unique") }
    guard text(field, kAXValueAttribute) == arguments[1] else { fail("call-box-value-mismatch") }
    guard AXUIElementPerformAction(send, kAXPressAction as CFString) == .success else { fail("send-press-failed") }
    emit(Outcome(ok: true, reason: "pressed"))
case "focus-call":
    guard let call = callControls(), let field = call.field, let app = application(callBundle) else { fail("call-controls-not-unique") }
    app.activate()
    AXUIElementPerformAction(call.window, kAXRaiseAction as CFString)
    AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    usleep(300_000)
    emit(Outcome(ok: NSWorkspace.shared.frontmostApplication?.bundleIdentifier == callBundle, reason: "focus"))
case "close-window":
    // close-window <bundle> <exact title> <index>: the index-th window with that title (z-order) of a test-owned app.
    guard arguments.count == 4, let index = Int(arguments[3]) else { exit(64) }
    let matching = windows(application(arguments[1])).filter { text($0, kAXTitleAttribute) == arguments[2] }
    guard index >= 0, index < matching.count else { fail("no-such-window") }
    guard let button = value(matching[index], kAXCloseButtonAttribute), CFGetTypeID(button) == AXUIElementGetTypeID(),
          AXUIElementPerformAction(button as! AXUIElement, kAXPressAction as CFString) == .success else { fail("close-press-failed") }
    emit(Outcome(ok: true, reason: "closed"))
case "press-sheet":
    // press-sheet <bundle> <label|label...>: one enabled button with one of the labels on a sheet or dialog.
    guard arguments.count == 3 else { exit(64) }
    let labels = Set(arguments[2].split(separator: "|").map(String.init))
    let candidates = windows(application(arguments[1])).flatMap { descendants($0, limit: 400) }
        .filter { text($0, kAXRoleAttribute) == kAXButtonRole && labels.contains(text($0, kAXTitleAttribute)) &&
            value($0, kAXEnabledAttribute) as? Bool == true }
    guard let button = candidates.first else { fail("no-sheet-button") }
    guard AXUIElementPerformAction(button, kAXPressAction as CFString) == .success else { fail("sheet-press-failed") }
    emit(Outcome(ok: true, reason: "pressed"))
default:
    exit(64)
}
