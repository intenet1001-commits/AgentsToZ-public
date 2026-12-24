#if os(macOS)
import AppKit

/// 「새 Viewer 준비됨」 (2026-11-06). The main app never stops a running Viewer to update it (SR-35): the update waits until
/// the Viewer is closed. Until now only the main app's panel said so, while the person was looking at the Viewer — on 1호
/// the old 2320 Viewer was reopened from the Dock under the 2366 app and kept showing the old screens. The Viewer now says
/// it itself, with one way forward: quit and let the main app open the new one.
///
/// Display only. The Viewer never installs or verifies anything: it compares its own CFBundleVersion with the one the
/// running main app carries, and its button leaves a small request file and quits. The main app installs the new Viewer
/// with its own signature checks, then opens it once if the request is fresh (`take_reopen_request` in screen_helper.rs).
struct ViewerUpdateNotice: Equatable {
    static let actionTitle = "업데이트하고 다시 열기"
    let line: String
    let next: String

    /// Nil unless the carried Viewer is newer than this one. Unreadable or malformed versions say nothing.
    static func make(own: String?, carried: String?) -> ViewerUpdateNotice? {
        guard let own, let carried, isNewer(carried, than: own) else { return nil }
        return ViewerUpdateNotice(
            line: "새 Viewer \(major(carried)) 준비됨 · 지금 \(major(own))",
            next: "「\(actionTitle)」를 누르면 Viewer가 닫히고 몇 초 뒤 새 버전으로 다시 열립니다. 보고 있던 화면 연결은 끝납니다.")
    }

    /// Dotted numeric versions; anything else is not ordered (false).
    static func isNewer(_ candidate: String, than current: String) -> Bool {
        guard let a = numbers(candidate), let b = numbers(current) else { return false }
        for index in 0..<max(a.count, b.count) {
            let x = index < a.count ? a[index] : 0, y = index < b.count ? b[index] : 0
            if x != y { return x > y }
        }
        return false
    }

    private static func numbers(_ version: String) -> [Int]? {
        let parts = version.split(separator: ".", omittingEmptySubsequences: false)
        guard !parts.isEmpty, parts.count <= 4 else { return nil }
        var values: [Int] = []
        for part in parts {
            guard !part.isEmpty, part.count <= 9, part.allSatisfy({ $0.isASCII && $0.isNumber }), let value = Int(part) else { return nil }
            values.append(value)
        }
        return values
    }

    private static func major(_ version: String) -> String { String(version.split(separator: ".").first ?? Substring(version)) }
}

/// Reads for the notice and the one action. The main app's bundle id and the request path match screen_helper.rs.
enum ViewerUpdateCheck {
    static let mainBundleIdentifier = "com.intenet.agentstozbycs"
    static let requestRelativePath = "Library/Application Support/AgentsToZ Viewer/update-reopen-request"

    static func ownVersion() -> String? { Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String }

    /// The Viewer the running main app carries; nil when the main app is not running (then nothing can install it).
    static func carriedVersion() -> String? {
        guard let main = NSRunningApplication.runningApplications(withBundleIdentifier: mainBundleIdentifier).first?.bundleURL else { return nil }
        let plist = main.appendingPathComponent("Contents/Helpers/AgentsToZ Viewer.app/Contents/Info.plist")
        guard let data = try? Data(contentsOf: plist), data.count <= 64 * 1024,
              let info = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any] else { return nil }
        return info["CFBundleVersion"] as? String
    }

    static func current() -> ViewerUpdateNotice? { ViewerUpdateNotice.make(own: ownVersion(), carried: carriedVersion()) }

    /// Leaves the request and quits. If the request cannot be written the Viewer still quits: the update is made anyway,
    /// and the person opens the new Viewer.
    @MainActor static func requestUpdateAndQuit() {
        let url = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(requestRelativePath)
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? Data("\(ProcessInfo.processInfo.processIdentifier)".utf8).write(to: url, options: .atomic)
        // Pressed through Accessibility (AgentsToZ Use) while the person works in another app: the main app opens the new
        // Viewer a few seconds later, and that one goes behind their windows too (ViewerWindowPresentation).
        // The mark names the app in front (pid and bundle), so the new Viewer can hand activation straight back to it.
        let behind = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(behindRelativePath)
        if NSApp.isActive { try? FileManager.default.removeItem(at: behind) }
        else { try? Data(ViewerReopenBehind.mark(front: NSWorkspace.shared.frontmostApplication).utf8).write(to: behind, options: .atomic) }
        NSApp.terminate(nil)
    }

    static let behindRelativePath = "Library/Application Support/AgentsToZ Viewer/update-reopen-behind"
    /// The request is answered within seconds; an older mark is from a reopen that never came and opens nothing behind.
    static let behindFresh: TimeInterval = 120

    /// The reopen of an update the person did not press themselves, with the app that was in front then; nil otherwise.
    /// The mark is removed either way.
    static func takeReopenBehind(now: Date = Date()) -> ViewerReopenBehind? {
        let url = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(behindRelativePath)
        let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .contentModificationDateKey, .fileSizeKey])
        let data = (values?.fileSize ?? .max) <= 512 ? try? Data(contentsOf: url) : nil
        try? FileManager.default.removeItem(at: url)
        guard values?.isRegularFile == true, let date = values?.contentModificationDate else { return nil }
        let age = now.timeIntervalSince(date)
        guard age >= 0 && age <= behindFresh else { return nil }
        return ViewerReopenBehind.parse(data ?? Data())
    }
}

/// Who had the front when AgentsToZ Use pressed 「업데이트하고 다시 열기」 (2026-11-22). `NSApp.deactivate()` alone left the
/// reopened Viewer active on macOS 26 — 3호 2980 → 2986: its windows went behind Finder's, but the menu bar and the keyboard
/// stayed with the Viewer, so the person's next keys would have gone to it. The new Viewer yields activation to this app.
/// An empty mark (a Viewer before this) still means 「behind」, only without an app to hand back to.
struct ViewerReopenBehind: Equatable {
    let pid: pid_t?
    let bundleIdentifier: String?

    static func mark(front: NSRunningApplication?) -> String {
        guard let front, front.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return "" }
        return "\(front.processIdentifier)\n\(front.bundleIdentifier ?? "")"
    }

    static func parse(_ data: Data) -> ViewerReopenBehind {
        let lines = (String(data: data, encoding: .utf8) ?? "").split(separator: "\n", omittingEmptySubsequences: false)
        let pid = lines.first.flatMap { pid_t(String($0)) }.flatMap { $0 > 0 ? $0 : nil }
        let bundle = lines.count > 1 && !lines[1].isEmpty ? String(lines[1].prefix(200)) : nil
        return ViewerReopenBehind(pid: pid, bundleIdentifier: bundle)
    }

    /// The same app still running (same pid and bundle — a reused pid is not it); nil when it is gone.
    func personApplication() -> NSRunningApplication? {
        guard let pid, let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated,
              app.bundleIdentifier == bundleIdentifier else { return nil }
        return app
    }
}
#endif
