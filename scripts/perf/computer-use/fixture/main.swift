// Computer-use benchmark fixture (scripts/perf/computer-use/README.md). One small window: a text field, a button, two
// labels, a pop-up (Alpha/Beta/Gamma) and a checkbox, plus a 「Bench > Reset Counter」 menu command. It never activates itself. It writes its window/button/field frames (top-left display points) and its own
// state so the harness judges every driver by the same ground truth, never by the driver under test.
//   argv[1]  path of frames.json (state.json is written beside it)
//   --float  keep the window at the floating level, above other apps, so a point click lands on its visible part
import AppKit

let framesPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "/tmp/atzbench-frames.json"
let statePath = (framesPath as NSString).deletingLastPathComponent + "/state.json"
let floating = CommandLine.arguments.contains("--float")

final class Delegate: NSObject, NSApplicationDelegate, NSTextFieldDelegate {
    var window: NSWindow!
    let input = NSTextField(frame: NSRect(x: 20, y: 140, width: 260, height: 24))
    let button = NSButton(frame: NSRect(x: 290, y: 136, width: 110, height: 32))
    let countLabel = NSTextField(labelWithString: "count: 0")
    let mirrorLabel = NSTextField(labelWithString: "mirror: ")
    let picker = NSPopUpButton(frame: NSRect(x: 20, y: 10, width: 130, height: 26), pullsDown: false)
    let wrap = NSButton(checkboxWithTitle: "Wrap", target: nil, action: nil)
    var count = 0
    var lastText = ""

    func applicationDidFinishLaunching(_ note: Notification) {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 420, height: 200),
                          styleMask: [.titled, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = "ATZBench"
        input.placeholderString = "type here"
        input.setAccessibilityLabel("Bench input")
        input.delegate = self
        button.title = "Increment"
        button.bezelStyle = .rounded
        button.target = self
        button.action = #selector(increment)
        countLabel.frame = NSRect(x: 20, y: 90, width: 380, height: 24)
        countLabel.setAccessibilityLabel("Counter")
        mirrorLabel.frame = NSRect(x: 20, y: 50, width: 380, height: 24)
        mirrorLabel.setAccessibilityLabel("Mirror")
        picker.addItems(withTitles: ["Alpha", "Beta", "Gamma"])
        picker.target = self; picker.action = #selector(changed)
        picker.setAccessibilityLabel("Option")
        wrap.frame = NSRect(x: 170, y: 12, width: 100, height: 22)
        wrap.target = self; wrap.action = #selector(changed)
        for view in [input, button, countLabel, mirrorLabel, picker, wrap] as [NSView] { window.contentView!.addSubview(view) }
        let menu = NSMenu(), appItem = NSMenuItem(), benchItem = NSMenuItem()
        appItem.submenu = NSMenu(title: "ATZBench")
        appItem.submenu!.addItem(withTitle: "Quit ATZBench", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let bench = NSMenu(title: "Bench")
        let reset = bench.addItem(withTitle: "Reset Counter", action: #selector(resetCounter), keyEquivalent: "")
        reset.target = self
        benchItem.submenu = bench
        menu.addItem(appItem); menu.addItem(benchItem)
        NSApp.mainMenu = menu
        for name in [NSWindow.didMiniaturizeNotification, NSWindow.didDeminiaturizeNotification] {
            NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { _ in self.writeState() }
        }
        let screen = NSScreen.screens[0]
        window.setFrameTopLeftPoint(NSPoint(x: screen.frame.minX + 40, y: screen.frame.maxY - 80))
        if floating { window.level = .floating }
        window.orderFrontRegardless()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.writeFrames(); self.writeState() }
        // An Accessibility value write may not send controlTextDidChange, so the field's own value is polled too.
        Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { _ in
            if self.input.stringValue != self.lastText { self.lastText = self.input.stringValue; self.writeState() }
        }
    }

    @objc func increment() {
        if CommandLine.arguments.contains("--fresh-field") { input.stringValue = ""; lastText = "" }
        count += 1
        countLabel.stringValue = "count: \(count)"
        writeState()
    }
    @objc func resetCounter() { count = 0; countLabel.stringValue = "count: 0"; writeState() }
    @objc func changed() { writeState() }

    func controlTextDidChange(_ obj: Notification) { mirrorLabel.stringValue = "mirror: \(input.stringValue)"; writeState() }

    func writeState() {
        let data = try! JSONSerialization.data(withJSONObject: ["count": count, "text": input.stringValue,
                                                                "option": picker.titleOfSelectedItem ?? "", "wrap": wrap.state == .on,
                                                                "minimized": window.isMiniaturized])
        try! data.write(to: URL(fileURLWithPath: statePath), options: .atomic)
    }

    func writeFrames() {
        let mainHeight = NSScreen.screens[0].frame.maxY
        func topLeft(_ view: NSView) -> [String: Double] {
            let rect = window.convertToScreen(view.convert(view.bounds, to: nil))
            return ["x": rect.minX, "y": mainHeight - rect.maxY, "w": rect.width, "h": rect.height]
        }
        let frame = window.frame
        let json: [String: Any] = [
            "pid": ProcessInfo.processInfo.processIdentifier, "floating": floating,
            "window": ["x": frame.minX, "y": mainHeight - frame.maxY, "w": frame.width, "h": frame.height],
            "button": topLeft(button), "input": topLeft(input),
        ]
        let data = try! JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])
        try! data.write(to: URL(fileURLWithPath: framesPath), options: .atomic)
    }
}

let app = NSApplication.shared
let delegate = Delegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
