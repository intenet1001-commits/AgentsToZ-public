import AppKit
import Foundation

struct Trial: Codable {
    let id: String
    let mode: String
    let expected: String
    let startedMs: Double
}

struct Click: Codable {
    let trialId: String
    let mode: String
    let target: String
    let expected: String
    let atMs: Double
    let elapsedMs: Double
    let wrong: Bool
}

@MainActor
final class Benchmark: NSObject, NSApplicationDelegate {
    private let directory: URL
    private let title = NSTextField(labelWithString: "Live Hands Mac Benchmark")
    private let guide = NSTextField(wrappingLabelWithString:
        "같은 과제  •  오른쪽 위에 있는 ‘선택’ 버튼을 한 번 누르세요.")
    private let result = NSTextField(labelWithString: "선택 기록 없음")
    private var window: NSWindow!

    init(directory: URL) {
        self.directory = directory
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let size = NSSize(width: 640, height: 390)
        window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                          styleMask: [.titled, .closable, .miniaturizable],
                          backing: .buffered, defer: false)
        window.title = "Live Hands Mac Benchmark"
        guard let view = window.contentView else { return }
        title.font = .systemFont(ofSize: 23, weight: .semibold)
        title.frame = NSRect(x: 30, y: 331, width: 570, height: 36)
        guide.font = .systemFont(ofSize: 14)
        guide.frame = NSRect(x: 30, y: 285, width: 570, height: 34)
        result.frame = NSRect(x: 30, y: 24, width: 574, height: 27)
        for field in [title, guide, result] { view.addSubview(field) }
        let start = NSButton(title: "계측 시작", target: self, action: #selector(beginMeasurement(_:)))
        start.bezelStyle = .rounded
        start.frame = NSRect(x: 36, y: 205, width: 204, height: 44)
        view.addSubview(start)
        addButton(to: view, at: NSPoint(x: 404, y: 201), position: "upper-right", note: "오른쪽 위")
        addButton(to: view, at: NSPoint(x: 404, y: 92), position: "lower-right", note: "오른쪽 아래")
        addButton(to: view, at: NSPoint(x: 36, y: 92), position: "lower-left", note: "왼쪽 아래")
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    @objc private func beginMeasurement(_ sender: NSButton) {
        let startFile = directory.appendingPathComponent("next-mode.txt")
        let mode = (try? String(contentsOf: startFile, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines)
        // A missing mode or unknown caller cannot count as a Skydive trial.
        let marker: String
        switch mode {
        case "local": marker = "local-marker"
        case "jev": marker = "jev-marker"
        case "skydive": marker = "skydive"
        default: marker = "unattributed"
        }
        let trial = Trial(id: "marker-\(UUID().uuidString)", mode: marker,
                          expected: "upper-right", startedMs: Date().timeIntervalSince1970 * 1000)
        do {
            let data = try JSONEncoder().encode(trial)
            try data.write(to: directory.appendingPathComponent("current-trial.json"), options: .atomic)
            result.stringValue = "계측 중  •  오른쪽 위 ‘선택’을 한 번 누르세요."
        } catch {
            result.stringValue = "계측을 시작할 수 없습니다."
        }
    }

    private func addButton(to view: NSView, at point: NSPoint, position: String, note: String) {
        let label = NSTextField(labelWithString: note)
        label.font = .systemFont(ofSize: 13)
        label.frame = NSRect(x: point.x, y: point.y + 46, width: 160, height: 22)
        view.addSubview(label)
        let button = NSButton(title: "선택", target: self, action: #selector(pressed(_:)))
        button.bezelStyle = .rounded
        button.frame = NSRect(x: point.x, y: point.y, width: 204, height: 44)
        button.identifier = NSUserInterfaceItemIdentifier(position)
        button.setAccessibilityLabel("\(note) 선택")
        view.addSubview(button)
    }

    @objc private func pressed(_ sender: NSButton) {
        guard let target = sender.identifier?.rawValue else { return }
        let now = Date().timeIntervalSince1970 * 1000
        let trialFile = directory.appendingPathComponent("current-trial.json")
        guard let data = try? Data(contentsOf: trialFile),
              let trial = try? JSONDecoder().decode(Trial.self, from: data),
              trial.startedMs <= now,
              now - trial.startedMs < 180_000 else {
            result.stringValue = "선택 \(target)  •  기록할 회차를 시작하세요."
            return
        }
        let click = Click(trialId: trial.id, mode: trial.mode, target: target, expected: trial.expected,
                          atMs: now, elapsedMs: now - trial.startedMs, wrong: target != trial.expected)
        guard let row = try? JSONEncoder().encode(click) else { return }
        let logfile = directory.appendingPathComponent("clicks.jsonl")
        if !FileManager.default.fileExists(atPath: logfile.path) {
            FileManager.default.createFile(atPath: logfile.path, contents: nil)
        }
        do {
            let handle = try FileHandle(forWritingTo: logfile)
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: row + Data([10]))
            result.stringValue = "기록 \(trial.id)  •  \(target)  •  \(click.wrong ? "오클릭" : "정답")"
        } catch {
            result.stringValue = "기록에 실패했습니다."
        }
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    // The bundle and the logs sit under the same disposable benchmark directory.
    let directory = Bundle.main.bundleURL.deletingLastPathComponent()
    let delegate = Benchmark(directory: directory)
    app.delegate = delegate
    app.run()
}
