import AppKit
import ApplicationServices
import ArgumentParser
import Foundation

/// Work only in the existing KakaoTalk login. Search and review do not use a call control.
struct VoiceTalkCommand: ParsableCommand {
    static let configuration = CommandConfiguration(commandName: "voice-talk")

    @Flag(name: .long) var dial = false
    @Option(name: .long) var binding: String?

    private static let voice = Set(["Voice Call", "보이스톡", "音声通話"])
    private static let video = Set(["Video Call", "페이스톡", "ビデオ通話"])

    func run() {
        guard AXIsProcessTrusted() else { return reply("accessibility") }
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: KakaoTalkApp.bundleIdentifier)
        guard apps.count == 1, let app = apps.first, let launched = app.launchDate,
              let line = readLine(), !line.isEmpty, line.utf8.count <= 320,
              !line.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              let kakao = try? KakaoTalkApp(autoLaunch: false) else { return reply("unavailable") }

        if dial {
            guard let binding, let target = targetWindow(kakao, title: line),
                  windowBinding(target.window, pid: app.processIdentifier, launched: launched) == binding,
                  KakaoTalkApp.runningApplication?.processIdentifier == app.processIdentifier,
                  dialog(kakao, in: target.window, title: line) == nil else { return reply("changed") }
            // One AX request. AX errors can occur after dispatch and must never cause a second press.
            guard (try? target.button.press()) != nil else { return reply("unknown") }
            var confirm: UIElement?
            let runner = AXActionRunner(traceEnabled: false)
            _ = runner.waitUntil(label: "Voice Talk confirmation", timeout: 0.7) {
                confirm = dialog(kakao, in: target.window, title: line)
                return confirm != nil
            }
            if let confirm, (try? confirm.press()) == nil { return reply("unknown") }
            return reply("dispatched")
        }
        guard binding == nil else { return reply("unavailable") }
        let runner = AXActionRunner(traceEnabled: false)
        guard let main = kakao.windows.first(where: { $0.identifier == "Main Window" }),
              let friends = main.findFirst(identifier: "friends"), friends.isEnabled,
              (try? friends.press()) != nil else { return reply("unavailable") }
        let fields = Set(["Search Friends", "친구 검색", "友だち検索"])
        func searchField() -> UIElement? {
            main.findAll(where: {
                ($0.role == kAXTextFieldRole || $0.role == "AXSearchField") &&
                    [ $0.title, $0.axDescription, $0.helpText, $0.attributeOptional("AXPlaceholderValue") ]
                    .compactMap { $0 }.contains(where: fields.contains)
            }, limit: 2, maxNodes: 240).only
        }
        var search = searchField()
        if search == nil {
            let labels = Set(["Search", "검색", "検索"])
            guard let button = controls(main, labels: labels).only, (try? button.press()) != nil else { return reply("unavailable") }
            _ = runner.waitUntil(label: "friend search", timeout: 1) { search = searchField(); return search != nil }
        }
        guard let search, belongsToWindow(search, main),
              runner.setTextWithVerification(line, on: search, label: "friend name", attempts: 1) else { return reply("unavailable") }
        // Let the search replace the previous rows, then require exactly one friend row whose value matches.
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        let outlines = main.findAll(role: kAXOutlineRole, limit: 2, maxNodes: 240)
        guard let outline = outlines.only, search.stringValue == line else { return reply("unavailable") }
        let rows: [AXUIElement]? = outline.attributeOptional(kAXRowsAttribute)
        guard let rows, rows.count <= 200 else { return reply("unavailable") }
        let matches = rows.map { UIElement($0) }.filter { row in
            row.stringValue == line && (row.frame?.height ?? 0) > 0
        }
        guard let row = matches.only, let frame = row.frame, belongsToWindow(row, main) else {
            return reply(matches.isEmpty ? "not-found" : "ambiguous")
        }
        // Always open the friend row. An already open group chat may have the same title.
        kakao.activate()
        _ = try? main.performAction(kAXRaiseAction)
        let point = CGPoint(x: frame.midX, y: frame.midY)
        // Prove the Friends window has focus before opening the result. Otherwise a previously
        // focused group of the same name can satisfy the chat lookup before this click takes effect.
        func friendsFocused() -> Bool {
            guard let foreground = NSWorkspace.shared.frontmostApplication,
                  foreground.processIdentifier == app.processIdentifier, foreground.launchDate == launched,
                  let focused = kakao.focusedWindow else { return false }
            return CFEqual(focused.axElement, main.axElement)
        }
        guard runner.waitUntil(label: "KakaoTalk friends window", timeout: 0.5, condition: friendsFocused),
              clickFriend(at: point, pid: app.processIdentifier, valid: {
                  guard friendsFocused(), row.stringValue == line, row.frame?.contains(point) == true,
                        let hit = try? kakao.applicationElement.element(at: point),
                        belongsToWindow(hit, main), descends(hit, from: row) else { return false }
                  return friendsFocused()
              }) else { return reply("unavailable") }
        var target: (window: UIElement, button: UIElement)?
        _ = runner.waitUntil(label: "exact KakaoTalk chat", timeout: 1.6) {
            if let found = targetWindow(kakao, title: line),
               let focused = kakao.focusedWindow, CFEqual(focused.axElement, found.window.axElement) {
                target = found
            }
            return target != nil
        }
        guard let target, let identity = windowBinding(target.window, pid: app.processIdentifier, launched: launched) else {
            return reply("unavailable")
        }
        reply("ready", binding: identity)
    }

    private func clickFriend(at point: CGPoint, pid: pid_t, valid: () -> Bool) -> Bool {
        let source = CGEventSource(stateID: .combinedSessionState)
        for count in 1...2 {
            guard let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left),
                  let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left),
                  valid() else { return false }
            down.setIntegerValueField(.mouseEventClickState, value: Int64(count))
            up.setIntegerValueField(.mouseEventClickState, value: Int64(count))
            down.postToPid(pid)
            up.postToPid(pid)
            if count == 1 { Thread.sleep(forTimeInterval: 0.04) }
        }
        return true
    }

    private func controls(_ window: UIElement, labels: Set<String>) -> [UIElement] {
        window.findAll(where: { element in
            element.role == kAXButtonRole && element.isEnabled &&
                [element.title, element.axDescription, element.helpText].compactMap { $0 }.contains(where: labels.contains) &&
                (try? element.actionNames())?.contains(kAXPressAction) == true
        }, limit: 2, maxNodes: 600).filter { belongsToWindow($0, window) || descends($0, from: window) }
    }

    private func targetWindow(_ kakao: KakaoTalkApp, title: String) -> (window: UIElement, button: UIElement)? {
        guard let window = kakao.windows.filter({ $0.title == title && $0.identifier != "Main Window" }).only,
              let call = controls(window, labels: Self.voice).only,
              controls(window, labels: Self.video).only != nil else { return nil }
        return (window, call)
    }

    private func dialog(_ kakao: KakaoTalkApp, in target: UIElement, title: String) -> UIElement? {
        let direct = Set(["Do you want to call \(title)?", "\(title)님과 보이스톡을 하시겠습니까?"])
        let attached = direct.union(["Do you want to start Voice Call?", "보이스톡을 시작하시겠습니까?"])
        let candidates = target.children.filter { $0.role == kAXSheetRole } +
            kakao.windows.filter { $0.role == "AXDialog" || $0.role == "AXAlert" || $0.attributeOptional(kAXSubroleAttribute) == "AXDialog" }
        let matches = candidates.filter { element in
            let labels = belongsToWindow(element, target) ? attached : direct
            return [element.title, element.axDescription].compactMap { $0 }.contains(where: labels.contains) ||
                element.findAll(where: { $0.role == kAXStaticTextRole && [$0.title,$0.stringValue].compactMap { $0 }.contains(where: labels.contains) },
                                limit: 1, maxNodes: 40).count == 1
        }
        guard let sheet = matches.only else { return nil }
        return controls(sheet, labels: Set(["OK", "Confirm", "Voice Call", "확인", "보이스톡"])).only
    }

    private func windowBinding(_ window: UIElement, pid: pid_t, launched: Date) -> String? {
        guard let frame = window.frame else { return nil }
        // AX does not expose a window number on all KakaoTalk versions. Bind only when exactly one
        // WindowServer window owned by this process has this frame, and recheck at dispatch.
        guard let infos = CGWindowListCopyWindowInfo(.optionAll, kCGNullWindowID) as? [[String: Any]],
              let info = infos.filter({
                  guard $0[kCGWindowOwnerPID as String] as? pid_t == pid,
                        $0[kCGWindowLayer as String] as? Int == 0,
                        let bounds = $0[kCGWindowBounds as String] as? [String: Any],
                        let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return false }
                  return rect == frame
              }).only,
              let id = info[kCGWindowNumber as String] as? UInt32 else { return nil }
        return "\(pid):\(Int64(launched.timeIntervalSince1970 * 1_000)):\(id)"
    }

    private func descends(_ element: UIElement, from ancestor: UIElement) -> Bool {
        var cursor: UIElement? = element
        for _ in 0..<10 {
            guard let current = cursor else { return false }
            if CFEqual(current.axElement, ancestor.axElement) { return true }
            cursor = current.parent
        }
        return false
    }

    private func reply(_ state: String, binding: String? = nil) {
        var value = ["state": state]
        if let binding { value["binding"] = binding }
        if let data = try? JSONSerialization.data(withJSONObject: value), let output = String(data: data, encoding: .utf8) {
            print(output)
        }
    }
}

private extension Array {
    var only: Element? { count == 1 ? first : nil }
}
