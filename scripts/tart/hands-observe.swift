import AppKit
import ApplicationServices

struct Element: Encodable {
    let role: String
    let value: String
    let description: String
    let name: String
}

struct Window: Encodable {
    let name: String
    let url: String
    let minimized: Bool
    let fullscreen: Bool
    let elements: [Element]
}

struct Observation: Encodable {
    let foreground: String
    let running: Bool
    let pid: pid_t?
    let windowCount: Int
    let windows: [Window]
    let receipt: String
}

struct ControlPoint: Encodable {
    let x: Int
    let y: Int
    let enabled: Bool
}

struct CallPanel: Encodable {
    let editor: ControlPoint
    let send: ControlPoint
    let value: String
    let focused: Bool
    let providerPanel: Bool
    let dismiss: ControlPoint?
}

func value(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &result) == .success else {
        return nil
    }
    return result
}

func text(_ element: AXUIElement, _ attribute: String) -> String {
    let result = value(element, attribute)
    if let url = result as? URL { return url.absoluteString }
    if let string = result as? String { return string }
    if let number = result as? NSNumber { return number.stringValue }
    return ""
}

func elements(_ window: AXUIElement) -> [AXUIElement] {
    var pending = [window]
    var found: [AXUIElement] = []
    while let element = pending.popLast(), found.count < 2_000 {
        found.append(element)
        let children = value(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
        pending.append(contentsOf: children.reversed())
    }
    return found
}

func windows(_ process: NSRunningApplication?) -> [AXUIElement] {
    guard let process else { return [] }
    let application = AXUIElementCreateApplication(process.processIdentifier)
    AXUIElementSetMessagingTimeout(application, 1)
    return value(application, kAXWindowsAttribute) as? [AXUIElement] ?? []
}

func observe(_ window: AXUIElement) -> Window {
    let nodes = elements(window)
    let fields = Array(nodes.dropFirst().lazy.map { node in
        Element(role: text(node, kAXRoleAttribute), value: text(node, kAXValueAttribute),
                description: text(node, kAXDescriptionAttribute), name: text(node, kAXTitleAttribute))
    }.filter { !$0.value.isEmpty || !$0.description.isEmpty || !$0.name.isEmpty }.prefix(220))
    let document = text(window, kAXDocumentAttribute)
    let web = nodes.first { text($0, kAXRoleAttribute) == "AXWebArea" }
    let page = web.map { text($0, kAXURLAttribute) } ?? ""
    let address = fields.first { $0.role == kAXTextFieldRole && $0.value.contains("127.0.0.1:") }?.value ?? ""
    let url = [page, document, address].first { !$0.isEmpty } ?? ""
    return Window(name: text(window, kAXTitleAttribute), url: url,
                  minimized: value(window, kAXMinimizedAttribute) as? Bool ?? false,
                  fullscreen: value(window, "AXFullScreen") as? Bool ?? false,
                  elements: fields)
}

func process(_ bundleId: String) -> NSRunningApplication? {
    NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first
}

func requireElement(_ candidate: CFTypeRef?) -> AXUIElement? {
    guard let candidate, CFGetTypeID(candidate) == AXUIElementGetTypeID() else { return nil }
    return (candidate as! AXUIElement)
}

func point(_ element: AXUIElement) -> ControlPoint? {
    guard let position = value(element, kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
          let size = value(element, kAXSizeAttribute), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
    var origin = CGPoint.zero
    var extent = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &origin),
          AXValueGetValue(size as! AXValue, .cgSize, &extent),
          origin.x.isFinite, origin.y.isFinite, extent.width.isFinite, extent.height.isFinite,
          extent.width > 0, extent.height > 0 else { return nil }
    return ControlPoint(x: Int((origin.x + extent.width / 2).rounded()),
                        y: Int((origin.y + extent.height / 2).rounded()),
                        enabled: value(element, kAXEnabledAttribute) as? Bool ?? false)
}

func callPanel(title: String, input: String, send: String, requestFocus: Bool,
               close: String, provider: String) -> CallPanel? {
    guard let call = process("com.intenet.agentstozbycs") else { return nil }
    let matching = windows(call).filter { text($0, kAXTitleAttribute) == title }
    guard matching.count == 1, let window = matching.first else { return nil }
    let nodes = elements(window)
    func control(_ role: String, _ label: String) -> AXUIElement? {
        let matches = nodes.filter { text($0, kAXRoleAttribute) == role &&
            text($0, kAXDescriptionAttribute) == label }
        return matches.count == 1 ? matches.first : nil
    }
    guard let editor = control(kAXTextFieldRole, input), let editorPoint = point(editor),
          let button = control(kAXButtonRole, send), let sendPoint = point(button) else { return nil }
    let application = AXUIElementCreateApplication(call.processIdentifier)
    let isActiveWindow = NSWorkspace.shared.frontmostApplication?.processIdentifier == call.processIdentifier
        && requireElement(value(application, kAXFocusedWindowAttribute)).map { CFEqual(window, $0) } == true
    var focused = false
    if isActiveWindow {
        if requestFocus && value(editor, kAXFocusedAttribute) as? Bool != true {
            AXUIElementSetAttributeValue(editor, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        }
        focused = value(editor, kAXFocusedAttribute) as? Bool == true ||
            requireElement(value(application, kAXFocusedUIElementAttribute)).map { CFEqual(editor, $0) } == true
    }
    let providerPanel = nodes.contains { text($0, kAXRoleAttribute) == kAXButtonRole &&
        text($0, kAXTitleAttribute).contains(provider) }
    let dismiss = providerPanel ? control(kAXButtonRole, close).flatMap(point) : nil
    return CallPanel(editor: editorPoint, send: sendPoint, value: text(editor, kAXValueAttribute),
                     focused: focused, providerPanel: providerPanel, dismiss: dismiss)
}

var model = [CChar](repeating: 0, count: 128)
var modelSize = model.count
guard sysctlbyname("hw.model", &model, &modelSize, nil, 0) == 0,
      String(cString: model).hasPrefix("VirtualMac"),
      AXIsProcessTrusted() else {
    fputs("The test observer requires Accessibility on an isolated macOS guest.\n", stderr)
    exit(2)
}
if CommandLine.arguments.count == 8, CommandLine.arguments[1] == "call-panel" {
    let arguments = CommandLine.arguments
    guard let result = callPanel(title: arguments[2], input: arguments[3], send: arguments[4],
                                 requestFocus: arguments[5] == "yes", close: arguments[6], provider: arguments[7]) else {
        fputs("The expected Call controls could not be uniquely identified.\n", stderr)
        exit(3)
    }
    print(String(decoding: try JSONEncoder().encode(result), as: UTF8.self))
    exit(0)
}
guard CommandLine.arguments.count == 4 else { exit(2) }
let bundleId = CommandLine.arguments[1]
let marker = CommandLine.arguments[2]
let readTargetUI = CommandLine.arguments[3] == "yes"
let target = process(bundleId)
let targetWindows = windows(target)
let fixtureWindows = readTargetUI ? targetWindows.filter {
    marker.isEmpty || text($0, kAXTitleAttribute).contains(marker)
}.map(observe) : []
let call = windows(process("com.intenet.agentstozbycs")).first {
    text($0, kAXTitleAttribute) == "아젠투지 호출"
}
let receipts = call.map(elements)?.lazy.filter { text($0, kAXRoleAttribute) == kAXStaticTextRole }
    .map { text($0, kAXValueAttribute) }.filter { $0.hasPrefix("핸즈 · ") }.suffix(5) ?? []
let result = Observation(foreground: NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "",
                         running: target != nil, pid: target?.processIdentifier,
                         windowCount: targetWindows.count, windows: fixtureWindows,
                         receipt: receipts.joined(separator: "\n"))
print(String(decoding: try JSONEncoder().encode(result), as: UTF8.self))
