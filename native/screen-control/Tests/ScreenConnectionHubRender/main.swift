import AppKit
import Foundation
import SwiftUI

// The real hub view with software-only callbacks. No ScreenService singleton, keychain, app launch, URL open,
// network, screen capture, input injection or ordered-in window exists in this fixture.
enum FixtureFailure: Error { case check(String) }
func require(_ condition: @autoclosure () -> Bool, _ message: String) throws {
    if !condition() { throw FixtureFailure.check(message) }
}

// Use the same SwiftUI/AppKit sizing boundary as StatusPanel. The AppKit-only board below cannot expose a
// recursive render caused by a representable forcing ancestor layout from sizeThatFits.
@MainActor
struct HostingFixture: View {
    let snapshot: ScreenMacConnectionSnapshot
    let actions: ScreenMacConnectionHubView.Actions
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Mac 연결").font(.title2.bold())
                GroupBox {
                    ScreenMacConnectionHub(snapshot: snapshot, actions: actions)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                GroupBox { Text("이 Mac · 원격 허용 꺼짐") }
                DisclosureGroup("고급") { Text("software fixture") }
            }.padding(20)
        }.frame(width: 520, height: 740)
    }
}

try MainActor.assumeIsolated {
    _ = NSApplication.shared
    NSApp.setActivationPolicy(.prohibited)
    let output = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
    var registrations = 0, reloads = 0, opened: [String] = []
    let hub = ScreenMacConnectionHubView(actions: .init(registration: { registrations += 1 },
        reload: { reloads += 1 }, open: { opened.append($0) }))
    func buttons() -> [ScreenMacConnectionButton] { hub.arrangedSubviews.compactMap { $0 as? ScreenMacConnectionButton } }
    func peer(_ id: String) throws -> ScreenMacConnectionButton {
        guard let button = buttons().first(where: { $0.identifier?.rawValue == "mac-connection-peer-" + id }) else {
            throw FixtureFailure.check("missing peer button")
        }
        return button
    }
    let pending = ScreenMacConnectionSnapshot(notice: "현재 목록 확인 전", macs: [])
    hub.show(pending)
    try require(!pending.notice.contains("미등록") && !pending.notice.contains("없습니다"), "unknown must not claim not enrolled")
    try require(registrations == 0 && reloads == 0 && opened.isEmpty, "mount must perform no operation")
    buttons().first { $0.title == "커뮤니티 등록·권한…" }?.performClick(nil)
    buttons().first { $0.title == "목록 새로 고침" }?.performClick(nil)
    try require(registrations == 1 && reloads == 1 && opened.isEmpty, "only explicit button actions run")
    let ready = ScreenMacConnectionSnapshot(notice: "현재 서명된 커뮤니티 Mac 목록", macs: [
        .init(id: "enrollment-one", name: "같은 이름", ready: true),
        .init(id: "enrollment-three", name: "같은 이름", ready: true),
        .init(id: "unapproved", name: "아젠투지 1호", ready: false, hint: "아젠투지 1호에서 「모든 기능으로 등록 요청」을 한 번 승인받으면 열립니다.")])
    hub.show(ready)
    try peer("enrollment-three").performClick(nil)
    try require(opened == ["enrollment-three"], "names must not select identities")
    let unapproved = try peer("unapproved")
    try require(!unapproved.isEnabled, "unapproved peer remains disabled")
    // 2026-11-07: a community Mac that cannot open yet is listed with one sentence saying where to finish, not hidden.
    try require(unapproved.title == "아젠투지 1호 열기", "one click per Mac, named by the Mac")
    try require(hub.arrangedSubviews.compactMap { $0 as? NSTextField }.contains { $0.stringValue.contains("아젠투지 1호에서 「모든 기능으로 등록 요청」") },
                "the not-ready Mac says where to finish the entry")
    unapproved.performClick(nil)
    try require(opened.count == 1, "disabled peer cannot launch")
    let oldButton = try peer("enrollment-one")
    hub.show(.init(notice: "기기 목록 확인이 만료됐습니다.", macs: []))
    oldButton.performClick(nil)
    try require(opened.count == 1, "an expired button must not launch")
    hub.show(.init(notice: "다른 등록으로 변경됨", macs: [
        .init(id: "replacement", name: "같은 이름", ready: true)]))
    oldButton.performClick(nil)
    try require(opened.count == 1, "a replaced same-named Mac must not inherit an old action")
    try peer("replacement").performClick(nil)
    try require(opened.last == "replacement", "the replacement uses its exact enrollment")

    let states: [(String, ScreenMacConnectionSnapshot)] = [
        ("pending", pending), ("ready", ready),
        ("view-only", .init(notice: "다른 Mac을 보는 승인만 확인됨", macs: [.init(id: "view", name: "아젠투지 1호", ready: true)])),
        ("expired", .init(notice: "기기 목록 확인이 만료됐습니다. 목록을 새로 고침해 주세요.", macs: []))]
    let board = NSView(); board.wantsLayer = true
    hub.translatesAutoresizingMaskIntoConstraints = false; board.addSubview(hub)
    NSLayoutConstraint.activate([hub.leadingAnchor.constraint(equalTo: board.leadingAnchor, constant: 20),
        hub.topAnchor.constraint(equalTo: board.topAnchor, constant: 20)])
    for (name, state) in states {
        hub.show(state)
        let height = hub.fittingHeight(width: 460)
        try require(height > 100 && height < 1200, "invalid bounded fixture layout")
        board.frame = NSRect(x: 0, y: 0, width: 500, height: height + 40)
        for (appearance, suffix) in [(NSAppearance.Name.aqua, "light"), (.darkAqua, "dark")] {
            board.appearance = NSAppearance(named: appearance)
            board.layoutSubtreeIfNeeded()
            for field in hub.arrangedSubviews.compactMap({ $0 as? NSTextField }) {
                let rect = field.convert(field.bounds, to: board)
                try require(rect.width > 0 && rect.height > 0 && board.bounds.contains(rect), "clipped hub status")
            }
            var png: Data?
            board.appearance?.performAsCurrentDrawingAppearance {
                board.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
                if let bitmap = board.bitmapImageRepForCachingDisplay(in: board.bounds) {
                    board.cacheDisplay(in: board.bounds, to: bitmap)
                    png = bitmap.representation(using: .png, properties: [:])
                }
            }
            guard let png else { throw FixtureFailure.check("offscreen bitmap unavailable") }
            try png.write(to: output.appending(path: "\(name)-\(suffix).png"), options: .withoutOverwriting)
        }
    }
    try require(hub.window == nil, "the AppKit board must remain detached from a window")
    try require(registrations == 1 && reloads == 1 && opened == ["enrollment-three", "replacement"], "rendering must perform no actions")

    // A never-ordered window supplies the real NSHostingView.updateConstraints/content-size negotiation. In
    // b591 this aborts (-6) before the first layout completes; a pure AppKit render falsely passed that source.
    let actions = ScreenMacConnectionHubView.Actions(registration: { registrations += 1 },
        reload: { reloads += 1 }, open: { opened.append($0) })
    let controller = NSHostingController(rootView: HostingFixture(snapshot: pending, actions: actions))
    let window = NSWindow(contentViewController: controller)
    window.styleMask = [.titled, .closable]
    window.isReleasedWhenClosed = false
    func hostedHub(in view: NSView) -> ScreenMacConnectionHubView? {
        if let hub = view as? ScreenMacConnectionHubView { return hub }
        for child in view.subviews { if let hub = hostedHub(in: child) { return hub } }
        return nil
    }
    for (_, state) in states {
        controller.rootView = HostingFixture(snapshot: state, actions: actions)
        for _ in 0..<3 {
            try require(!window.isVisible, "the hosting fixture must never order a window")
            controller.view.needsLayout = true
            window.layoutIfNeeded()
            controller.view.layoutSubtreeIfNeeded()
            _ = controller.view.fittingSize
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.02))
        }
        guard let hosted = hostedHub(in: controller.view) else { throw FixtureFailure.check("missing hosted production hub") }
        try require(hosted.snapshot == state, "hosted snapshot update was not rendered")
        try require(hosted.bounds.width > 100 && hosted.bounds.height > 100 && hosted.bounds.height < 1200,
                    "invalid production SwiftUI fitting size")
        for field in hosted.arrangedSubviews.compactMap({ $0 as? NSTextField }) {
            // AppKit wrapping labels have 2-point horizontal frame padding outside their alignment rect.
            // Check the actual aligned content region; the original detached-board bounds checks stay above.
            let rect = hosted.convert(field.alignmentRect(forFrame: field.frame), from: field.superview)
            try require(rect.width > 0 && rect.height > 0 && hosted.bounds.contains(rect), "clipped hosted status")
        }
    }
    try require(!window.isVisible, "the hosting fixture must remain offscreen")
    try require(registrations == 1 && reloads == 1 && opened == ["enrollment-three", "replacement"], "hosting must perform no actions")
    print("Mac connection hub: explicit-only actions, exact peer identity, expired/replaced refusal, 8 light/dark offscreen renders and production SwiftUI hosting layouts PASS")
}
