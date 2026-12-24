import ScreenControlCore
import SwiftUI
import UIKit

// Remote stop and notifications in the UI (DESIGN 「알림·원격 차단」): the Mac row's menu in ScreenMacsSection, the
// confirmation and progress sheet, and what a tapped notification offers. Shown only when the build has a push
// endpoint (ScreenPushConfig). Each stop asks for Face ID; turning screen control back on stays at the Mac.
//
// A tapped notification's choices are raised in a window of their own (`ScreenPushTapWindow`), above whatever the app
// is showing. They used to be a dialog and a sheet on the app's root view, which is nearly always presenting something
// already (the workspace cover, its 「Mac 화면」 sheet, a Mac's viewer): the dialog then either closed the workspace to
// show itself, or was dismissed for good by a workspace resuming under it (build 4048, iPhone 13).

/// The Mac row's long-press menu.
struct ScreenRemoteStopMenu: View {
    let mac: SavedScreenMac
    let ask: (ScreenRemoteStopRequest) -> Void
    let notice: (String) -> Void
    /// Which section to draw: both, or one, for a Mac row that puts 「알림 받기」 first, apart from the stops.
    var part: Part = .all
    enum Part { case all, alerts, stops }
    private var center: ScreenPushCenter { .shared }

    /// Whether this phone hears that Mac's notifications, with its current APNs token.
    static func alertsOn(_ mac: SavedScreenMac) -> Bool {
        ScreenPushCenter.shared.subscriptionState(for: mac) == .stored
    }

    var body: some View {
        if ScreenPushConfig.isEnabled {
            switch part {
            case .alerts: alerts
            case .stops: stops
            case .all:
                // 「알림 받기」 first while it is off (2026-11-09): it lets that Mac take Cloudflare connections, and it sat
                // under three destructive items. Each stop still asks first (ScreenRemoteStopPresenter), then Face ID.
                if Self.alertsOn(mac) { stops; alerts } else { alerts; stops }
            }
        }
    }

    private var stops: some View {
        Section("원격 차단 · \(BiometricApproval.methodName)") {
            Button(role: .destructive) { ask(.init(mac: mac, action: .endSession)) } label: {
                Label { Text("지금 끊기"); Text("화면과 워크룸 연결을 모두 끊습니다") } icon: { Image(systemName: "xmark.circle") }
            }
            Button(role: .destructive) { ask(.init(mac: mac, action: .revokeConnected)) } label: {
                Label { Text("이 기기 해지"); Text("화면 제어와 워크룸에서 모두 뺍니다") } icon: { Image(systemName: "person.crop.circle.badge.xmark") }
            }
            Button(role: .destructive) { ask(.init(mac: mac, action: .turnOff)) } label: {
                Label { Text("화면 제어 전체 끄기"); Text("워크룸 연결도 끝납니다") } icon: { Image(systemName: "power") }
            }
        }
    }

    private var alerts: some View {
        Section("알림") {
            if Self.alertsOn(mac) {
                Button("알림 끄기", systemImage: "bell.slash") { Task { notice(await center.unsubscribe(mac)) } }
            } else {
                Button(center.subscriptionState(for: mac).actionTitle(method: BiometricApproval.methodName), systemImage: "bell") {
                    Task { notice(await center.subscribe(mac)) }
                }
            }
        }
    }
}

extension View {
    /// Confirms a remote stop (unless already chosen), then Face ID, sending and the Mac's answer in a small sheet.
    /// `finished` runs when that sheet has gone.
    func screenRemoteStop(_ request: Binding<ScreenRemoteStopRequest?>, finished: @escaping () -> Void = {}) -> some View {
        modifier(ScreenRemoteStopPresenter(request: request, finished: finished))
    }

    /// What a tapped notification offers, when the pinned Mac signed its event. Attach once, at the app's root: this
    /// only watches for the tap, and the choices appear in `ScreenPushTapWindow`, never as a presentation of this view.
    func screenPushTaps() -> some View { modifier(ScreenPushTapPresenter()) }
}

private struct ScreenRemoteStopPresenter: ViewModifier {
    @Binding var request: ScreenRemoteStopRequest?
    var finished: () -> Void = {}
    @State private var running: ScreenRemoteStopRequest?

    func body(content: Content) -> some View {
        content
            .confirmationDialog(request.map { "\($0.mac.macName)에 「\(ScreenPushCenter.title(of: $0.action))」" } ?? "",
                                isPresented: Binding(get: { request.map { !$0.confirmed } ?? false }, set: { if !$0 { request = nil } }),
                                titleVisibility: .visible, presenting: request) { pending in
                Button("\(BiometricApproval.methodName)로 보내기", role: .destructive) {
                    request = nil
                    start(pending)
                }
                Button("취소", role: .cancel) { request = nil }
            } message: { pending in
                Text(Self.explanation(pending.action))
            }
            .onChange(of: request?.id) { _, _ in
                guard let pending = request, pending.confirmed else { return }
                request = nil
                start(pending)
            }
            .sheet(item: $running, onDismiss: finished) { pending in
                ScreenRemoteStopProgress(request: pending)
                    .presentationDetents([.medium])
            }
    }

    /// After the dialog has gone: iOS drops a sheet presented while another presentation is still going away.
    private func start(_ pending: ScreenRemoteStopRequest) {
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(400))
            running = pending
        }
    }

    static func explanation(_ action: RemoteStopAction) -> String {
        switch action {
        case .endSession: "지금 연결된 화면 보기를 Mac이 끝냅니다. 보낸 뒤 새로 시작된 연결은 끊지 않습니다."
        case .revokeConnected: "지금 이 Mac에 연결된 기기의 등록을 Mac이 지웁니다. 그 기기는 다시 등록해야 연결할 수 있습니다."
        case .revokeDevice: "그 기기의 등록을 Mac이 지웁니다. 그 기기는 다시 등록해야 연결할 수 있습니다."
        case .turnOff: "Mac의 화면 제어를 끕니다. 다시 켜려면 Mac 앞에서 직접 켜야 합니다. 휴대폰으로는 켤 수 없습니다."
        }
    }
}

private struct ScreenRemoteStopProgress: View {
    let request: ScreenRemoteStopRequest
    @Environment(\.dismiss) private var dismiss
    @State private var phase: RemoteStopPhase = .approving

    var body: some View {
        VStack(spacing: 16) {
            Text("\(request.mac.macName) · \(ScreenPushCenter.title(of: request.action))").font(.headline)
            if !phase.isFinished { ProgressView() }
            Text(ScreenPushCenter.message(phase, action: request.action))
                .multilineTextAlignment(.center)
                .accessibilityIdentifier("remoteStopStatus")
            Button(phase.isFinished ? "닫기" : "기다리지 않고 닫기") { dismiss() }
                .buttonStyle(.bordered)
        }
        .padding()
        .task {
            await ScreenPushCenter.shared.send(request.action, to: request.mac) { phase = $0 }
        }
    }
}

/// The root's part: it presents nothing itself. A dialog bound here would be a presentation of the root view, which
/// cannot sit on the workspace cover or a Mac's viewer and is torn down by whichever cover the root presents next.
private struct ScreenPushTapPresenter: ViewModifier {
    @State private var center = ScreenPushCenter.shared
    @Environment(\.scenePhase) private var scenePhase

    func body(content: Content) -> some View {
        content
            .onChange(of: center.tapped?.id, initial: true) { _, id in
                if id != nil { ScreenPushTapWindow.shared.show() }
            }
            // A tap can arrive before the scene is there to hold a window (a cold launch from the notification).
            .onChange(of: scenePhase) { _, phase in
                if phase == .active, center.tapped != nil { ScreenPushTapWindow.shared.show() }
            }
    }
}

/// The window a tapped notification's choices are raised in: above the app's own window, so they show over the
/// workspace, its sheets and a Mac's viewer without closing any of them, and nothing the app presents underneath (a
/// workspace resuming on the active pass) can dismiss them. It never becomes the key window and lets every touch that
/// is not on the dialog or the sheet through, so it cannot hold the app's input even if nothing is showing in it.
@MainActor
final class ScreenPushTapWindow {
    static let shared = ScreenPushTapWindow()
    private var window: UIWindow?

    private static var scene: UIWindowScene? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.first { $0.activationState == .foregroundActive }
            ?? scenes.first { $0.activationState == .foregroundInactive } ?? scenes.first
    }

    /// Raises the choices for `ScreenPushCenter.tapped`. Does nothing without a tap, a scene, or while already up: the
    /// window that is up shows a newer tap itself.
    func show() {
        guard window == nil, ScreenPushCenter.shared.tapped != nil, let scene = Self.scene else { return }
        // The keyboard is drawn above every window of the app; put it away so the choices are not under it. What was
        // typed stays in its field.
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        let host = UIHostingController(rootView: ScreenPushTapChoices(finished: { [weak self] in self?.close() }))
        host.view.backgroundColor = .clear
        let window = PassThroughWindow(windowScene: scene)
        window.windowLevel = .alert
        window.backgroundColor = .clear
        window.rootViewController = host
        window.isHidden = false
        self.window = window
    }

    private func close() {
        window?.isHidden = true
        window?.rootViewController = nil
        window = nil
    }

    private final class PassThroughWindow: UIWindow {
        /// The app's own window keeps the keyboard, the first responder and 「the key window」 other code presents from.
        override var canBecomeKey: Bool { false }

        /// Only what is presented in this window (the dialog, the progress sheet) takes touches; its empty root does not.
        override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
            guard let hit = super.hitTest(point, with: event) else { return nil }
            if let root = rootViewController?.view, hit.isDescendant(of: root) { return nil }
            return hit
        }
    }
}

/// The dialog and its progress sheet, on an empty view filling `ScreenPushTapWindow`.
private struct ScreenPushTapChoices: View {
    /// Nothing is left to show: the window can go.
    let finished: () -> Void
    @State private var center = ScreenPushCenter.shared
    @State private var request: ScreenRemoteStopRequest?
    /// A chosen stop is on its way to its progress sheet, or showing there.
    @State private var stopping = false

    private var idle: Bool { center.tapped == nil && !stopping }

    var body: some View {
        Color.clear
            .confirmationDialog(center.tapped.map(Self.title) ?? "",
                                isPresented: Binding(get: { center.tapped != nil }, set: { if !$0 { center.tapped = nil } }),
                                titleVisibility: .visible, presenting: center.tapped) { tapped in
                Button("지금 끊기 · \(BiometricApproval.methodName)", role: .destructive) { choose(.endSession, tapped) }
                Button("‘\(tapped.event.actorName)’ 해지 · \(BiometricApproval.methodName)", role: .destructive) { choose(.revokeDevice(tapped.event.actorID), tapped) }
                Button("화면 제어 전체 끄기 · \(BiometricApproval.methodName)", role: .destructive) { choose(.turnOff, tapped) }
                Button("괜찮아요", role: .cancel) { center.tapped = nil }
            } message: { _ in
                Text("본인이 한 일이 아니면 막을 수 있습니다. 화면 제어 전체 끄기는 다시 켜려면 Mac에서 켜야 합니다.")
            }
            .screenRemoteStop($request) { stopping = false }
            .task(id: idle) {
                // The dialog or the sheet is still animating away when this turns idle; a newer tap in that time keeps
                // the window. Read again after the wait: this view may not have been updated for that tap yet.
                guard idle, (try? await Task.sleep(for: .milliseconds(450))) != nil, center.tapped == nil, !stopping else { return }
                finished()
            }
    }

    private func choose(_ action: RemoteStopAction, _ tapped: TappedScreenEvent) {
        stopping = true
        center.tapped = nil
        request = ScreenRemoteStopRequest(mac: tapped.mac, action: action, confirmed: true)
    }

    static func title(_ tapped: TappedScreenEvent) -> String {
        let time = tapped.event.date.formatted(date: .omitted, time: .shortened)
        return switch tapped.event.kind {
        case .connected: "‘\(tapped.event.actorName)’이(가) \(tapped.mac.macName)에 연결했습니다 (\(time))"
        case .registered: "‘\(tapped.event.actorName)’이(가) \(tapped.mac.macName)에 새로 등록되었습니다 (\(time))"
        case .controllerConnected: "Mac 컨트롤러 ‘\(tapped.event.actorName)’이(가) \(tapped.mac.macName)에 연결했습니다 (\(time))"
        case .controllerRegistered: "Mac 컨트롤러 ‘\(tapped.event.actorName)’이(가) \(tapped.mac.macName)에 등록되었습니다 (\(time))"
        }
    }
}
