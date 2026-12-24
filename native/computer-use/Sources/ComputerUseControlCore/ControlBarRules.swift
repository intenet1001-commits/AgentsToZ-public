import CoreGraphics
import Foundation

/// Who holds the Mac while a v2 grant is open, as the on-screen control bar shows it (AgentsToZControl/ControlBar.swift).
public enum ControlBarOwner: Equatable, Sendable { case agent, person }

public enum ControlBarOccupancy {
    /// nil means desktop scope. Application scope has only its own visible window bounds.
    public static func displayIDs(displays: [(id: UInt32, bounds: CGRect)], windows: [CGRect]?) -> Set<UInt32> {
        guard let windows else { return Set(displays.map(\.id)) }
        return Set(displays.filter { display in
            windows.contains(where: { !$0.isEmpty && $0.intersects(display.bounds) })
        }.map(\.id))
    }

    /// The green outline around one occupied window, in AppKit space (y up). The tag never sits on the window's title bar,
    /// where its close, minimize and zoom buttons are: on 3호 (2026-11-21) the tag inside the upper left of a window at the
    /// top of the screen lay over those buttons, and a click on 「AZ use」 minimized the Viewer the AI was working in. It goes
    /// above the window's upper-left corner, else below its lower-left corner, else inside its lower-left corner.
    public struct Outline: Equatable, Sendable {
        public let edges: [CGRect]
        public let tag: CGRect?
    }
    /// How far down from a window's top edge its title bar (and the controls in it) reaches.
    public static let titleBand: CGFloat = 52
    public static func outline(window: CGRect, visible: CGRect, thickness: CGFloat = 3, tag size: CGSize) -> Outline {
        let w = window.standardized, t = thickness
        let edges = [
            CGRect(x: w.minX - t, y: w.maxY, width: w.width + 2 * t, height: t),
            CGRect(x: w.minX - t, y: w.minY - t, width: w.width + 2 * t, height: t),
            CGRect(x: w.minX - t, y: w.minY, width: t, height: w.height),
            CGRect(x: w.maxX, y: w.minY, width: t, height: w.height),
        ]
        let left = max(w.minX - t, visible.minX)
        let above = CGRect(x: left, y: w.maxY + t, width: size.width, height: size.height)
        if visible.contains(above) { return Outline(edges: edges, tag: above) }
        let below = CGRect(x: left, y: w.minY - t - size.height, width: size.width, height: size.height)
        if visible.contains(below) { return Outline(edges: edges, tag: below) }
        let onScreen = visible.intersection(w)
        let inset: CGFloat = 6
        let inside = CGRect(x: onScreen.minX + inset, y: onScreen.minY + inset, width: size.width, height: size.height)
        let clearOfTitle = inside.maxY <= w.maxY - titleBand
        return Outline(edges: edges, tag: onScreen.contains(inside) && clearOfTitle ? inside : nil)
    }

    /// Where the whole-Mac badge goes on one display (AppKit space): the first corner of the visible frame, upper left
    /// first, that is clear of every window's title bar (`titleBars`), keeping the corner it is in while that stays clear.
    /// The upper-left corner alone covered the close and minimize buttons of a window placed at the top left. When no
    /// corner is clear it goes to the lower left, where windows keep no title bar.
    public static func badgeOrigin(visible: CGRect, size: CGSize, titleBars: [CGRect], current: CGPoint? = nil) -> CGPoint {
        let corners = [
            CGPoint(x: visible.minX + 12, y: visible.maxY - size.height - 10),
            CGPoint(x: visible.maxX - size.width - 12, y: visible.maxY - size.height - 10),
            CGPoint(x: visible.minX + 12, y: visible.minY + 10),
            CGPoint(x: visible.maxX - size.width - 12, y: visible.minY + 10),
        ]
        func clear(_ origin: CGPoint) -> Bool {
            let frame = CGRect(origin: origin, size: size)
            return !titleBars.contains { $0.intersects(frame) }
        }
        if let current, corners.contains(current), clear(current) { return current }
        return corners.first(where: clear) ?? corners[2]
    }

    /// The control bar kept wholly on a visible frame: a bar left where a display used to be, or dragged half off it,
    /// hid 「중단」 off screen (3호, 2026-11-21: 528 points wide at x 1220 on a 1512-point display).
    public static func onScreen(_ frame: CGRect, visible: CGRect) -> CGRect {
        var f = frame
        f.origin.x = min(max(f.minX, visible.minX), visible.maxX - f.width)
        f.origin.y = min(max(f.minY, visible.minY), visible.maxY - f.height)
        return f
    }

    /// How far around the bar a point still counts as on it: the window server's hit-test and the AI's aim are not exact.
    public static let yieldMargin: CGFloat = 8
    /// Where the control bar goes when the AI's next pointer action lands on it (AppKit space, y up), or nil when no point
    /// is on it or no place on this visible frame is clear of every point (the bar then stays and the guard refuses the
    /// point as before: protected-target). Live 2026-12-01: the bar, bottom centre above the Dock, lay exactly over the
    /// model and effort pickers at the bottom of Antigravity's composer (and where Codex, Hermes and Claude keep theirs);
    /// the click resolved to Control and was refused, and the AI could not see why, since captures leave Control out.
    /// The bar moves rather than letting the click through or hiding: the person still sees that the AI holds the Mac.
    /// Places, first clear one wins: top centre, bottom centre, then the four corners of the visible frame.
    public static func yieldOrigin(bar: CGRect, points: [CGPoint], visible: CGRect, margin: CGFloat = yieldMargin) -> CGPoint? {
        func covers(_ frame: CGRect) -> Bool { points.contains { frame.insetBy(dx: -margin, dy: -margin).contains($0) } }
        guard covers(bar), bar.width > 0, bar.height > 0, visible.width >= bar.width, visible.height >= bar.height else { return nil }
        let inset: CGFloat = 18, size = bar.size
        let left = visible.minX + inset, right = visible.maxX - size.width - inset, centre = visible.midX - size.width / 2
        let top = visible.maxY - size.height - inset, bottom = visible.minY + inset
        let places = [CGPoint(x: centre, y: top), CGPoint(x: centre, y: bottom), CGPoint(x: left, y: bottom),
                      CGPoint(x: right, y: bottom), CGPoint(x: left, y: top), CGPoint(x: right, y: top)]
        return places.map { onScreen(CGRect(origin: $0, size: size), visible: visible) }
            .first { !covers($0) }?.origin
    }

    /// The bar's part on one display, relative to that display's origin, in the same top-left points as the display's
    /// frame (CG space, y down): what an observation names as the area the bar covers. nil when it is not on that display.
    public static func barRegion(bar: CGRect, display: CGRect) -> CGRect? {
        let part = bar.intersection(display)
        guard !part.isNull, part.width > 0, part.height > 0 else { return nil }
        return part.offsetBy(dx: -display.minX, dy: -display.minY)
    }

    /// The one window the AI's last action went to, from layer-0 windows listed front to back (CG space, y down).
    /// A pointer action names the topmost window under its point; a keyboard or aimed action names its app, whose
    /// frontmost real window is the one it types into. Control's own windows never count.
    public static func targetWindow(_ windows: [(id: UInt32, pid: Int32, bounds: CGRect)], pid: Int32?, point: CGPoint?,
                                    own: Int32, minimum: CGFloat = 40) -> (id: UInt32, pid: Int32)? {
        let real = windows.filter { $0.pid != own && $0.bounds.width >= minimum && $0.bounds.height >= minimum }
        if let point {
            guard let hit = real.first(where: { $0.bounds.contains(point) && (pid == nil || $0.pid == pid) }) else { return nil }
            return (hit.id, hit.pid)
        }
        if let pid, let front = real.first(where: { $0.pid == pid }) { return (front.id, front.pid) }
        return nil
    }

    /// Which of an application's windows get an outline: visible, not tiny (tooltips, drag images), at most `limit`, front first.
    /// A held window's shield belongs directly above it in the front-to-back window list; anything else is ordered again.
    /// A window that is not on screen needs nothing.
    public static func shieldNeedsOrdering(_ order: [UInt32], shield: UInt32, window: UInt32) -> Bool {
        guard let held = order.firstIndex(of: window) else { return false }
        guard let placed = order.firstIndex(of: shield) else { return true }
        return placed != held - 1
    }

    /// A held window's marks (its four green edges and its 「AZ use」 tag) and its shield sit together directly above it,
    /// shield nearest, at the ordinary level: a window the person brings forward covers all of them, as it covers the held
    /// window itself. The edges were at the status level until 2026-11-22 and were drawn across the person's front window
    /// (3호, Orca over a held Safari window). Anything else, including a mark not yet on screen, is ordered again.
    /// `marks` holds only the marks that should be on screen. A window that is not on screen needs nothing.
    public static func outlineNeedsOrdering(_ order: [UInt32], window: UInt32, shield: UInt32, marks: [UInt32]) -> Bool {
        guard let held = order.firstIndex(of: window) else { return false }
        guard let placed = order.firstIndex(of: shield), placed == held - 1 else { return true }
        guard !marks.contains(0), placed - marks.count >= 0 else { return true }
        return Set(order[(placed - marks.count)..<placed]) != Set(marks)
    }

    public static func outlinedWindows(_ windows: [(id: UInt32, bounds: CGRect)], minimum: CGFloat = 40,
                                       limit: Int = 4) -> [(id: UInt32, bounds: CGRect)] {
        Array(windows.filter { $0.bounds.width >= minimum && $0.bounds.height >= minimum }.prefix(limit))
    }
}

/// The verified signing identity of the process that posted an event (Security framework, strict validation).
public struct ControlBarPoster: Equatable, Sendable {
    public let identifier: String
    public let team: String?
    public let apple: Bool
    public init(identifier: String, team: String?, apple: Bool) { self.identifier = identifier; self.team = team; self.apple = apple }
}

/// 「AI에게 넘기기」 accepts a person's click only. Pure: the bar passes in what it read from the event.
/// Hardware input carries no posting process. Remote desktop and every other posted event are refused: an AI could
/// otherwise drive a remote-desktop client as if it were the person. `syntheticTag` is forgeable and only refuses.
/// 「직접 하기」 and 「중단」 take nothing from the person and need no such check.
public enum ControlBarClick {
    public static let appleRemoteDesktop: Set<String> = ["com.apple.screensharing.agent", "com.apple.screensharing.daemon",
                                                         "com.apple.AppleVNCServer", "com.apple.RemoteDesktopAgent"]
    /// Team ID → identifiers (Jump Desktop Connect, read with codesign on 1호 2026-10-31).
    public static let teamRemoteDesktop: [String: Set<String>] = ["2HCKV38EEC": ["com.p5sys.jump.connect"]]
    /// Older than this, or not this bar's own window, and the event is not the click that ran the button's action.
    public static let freshSeconds = 1.0

    /// nil accepts; otherwise a short code for the log.
    public static func handBackRefusal(isMouseUp: Bool, inBar: Bool, ownMouseDown: Bool, inButton: Bool, clickCount: Int, ageSeconds: Double, sourcePid: Int64, userData: Int64,
                                       ownPid: Int64, syntheticTag: Int64, poster: ControlBarPoster?) -> String? {
        guard isMouseUp, inBar, ownMouseDown, inButton else { return "not-a-bar-click" }
        guard clickCount == 1 else { return "not-a-single-click" }
        guard ageSeconds >= 0, ageSeconds <= freshSeconds else { return "stale-event" }
        guard userData != syntheticTag else { return "engine-event" }
        if sourcePid == 0 { return nil }
        guard sourcePid != ownPid else { return "own-event" }
        guard let poster else { return "poster-unverified" }
        if poster.apple && appleRemoteDesktop.contains(poster.identifier) { return "remote-desktop-event" }
        if let team = poster.team, teamRemoteDesktop[team]?.contains(poster.identifier) == true { return "remote-desktop-event" }
        return "poster-not-remote-desktop"
    }
}

public enum ControlBarText {
    public static let agentTitle = "AZ use"
    public static func title(_ owner: ControlBarOwner) -> String {
        owner == .agent ? agentTitle : "직접 사용 중"
    }
    /// A remote label is display-only: the device name comes from the community.
    public static func remoteSource(callerLane: String, label: String) -> String? {
        guard callerLane == "remote" else { return nil }
        guard label.hasPrefix("원격 ") else { return "원격" }
        let payload = label.dropFirst(3)
        guard let end = payload.range(of: " / 연결 ", options: .backwards) else { return "원격" }
        let name = payload[..<end.lowerBound].trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.count <= 32,
              name.unicodeScalars.allSatisfy({ $0.properties.generalCategory != .control && $0.properties.generalCategory != .format }) else { return "원격" }
        return "원격 · " + name
    }
    public static func primary(_ owner: ControlBarOwner) -> String { owner == .agent ? "직접 하기" : "AI에게 넘기기" }
    public static let stop = "중단"
    /// A refused hand-back, as the bar's two lines (each fits the bar without truncation).
    public static let handBackRefusedTitle = "사람의 클릭으로 확인되지 않았습니다"
    public static let handBackRefused = "넘기지 않았습니다 · 이 Mac에서 직접 눌러 주세요"
    /// After 「중단」 under the standing allowance (2026-11-14): nothing is approved by itself for 10 minutes, or until the
    /// person's own click on 「다시 맡기기」 (the same click rule as 「AI에게 넘기기」; no authentication).
    public static let pausedTitle = "자동 승인 멈춤"
    public static let resume = "다시 맡기기"
    public static let resumeRefused = "다시 맡기지 않았습니다 · 이 Mac에서 직접 눌러 주세요"
    public static func pausedDetail(secondsLeft: Int) -> String { "\(ControlCountdown.text(secondsLeft: secondsLeft)) · 그동안 AI 요청은 기다립니다" }
    public static func action(_ operation: String) -> String {
        switch operation {
        case "scope-click": return "클릭"
        case "scope-type-text": return "입력"
        case "scope-key": return "키"
        case "scope-scroll": return "스크롤"
        case "scope-drag": return "끌기"
        case "scope-focus-app": return "앱 전환"
        case "scope-act": return "요소 조작"
        default: return "동작"
        }
    }
    public static func ago(_ seconds: Int) -> String {
        seconds < 5 ? "방금" : seconds < 60 ? "\(seconds)초 전" : "\(seconds / 60)분 전"
    }
    public static func detail(_ owner: ControlBarOwner, scope: String, lastOperation: String?, secondsAgo: Int?) -> String {
        guard owner == .agent else { return "AI는 기다립니다 · 넘기면 화면을 새로 보고 이어갑니다" }
        guard let lastOperation, let secondsAgo else { return "\(scope) · 화면을 보는 중" }
        return "\(scope) · 마지막 동작: \(action(lastOperation)) · \(ago(secondsAgo))"
    }
}
