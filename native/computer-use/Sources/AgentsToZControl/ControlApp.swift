import AppKit
import ComputerUseControlCore
import ComputerUseEngine
import ServiceManagement
import SwiftUI

/// AgentsToZ Control: a menu bar app with no Dock icon. launchd starts it as its own LaunchAgent on the main app's
/// first XPC request; then it listens and shows waiting requests in the menu bar. A request never opens or focuses a
/// window, so a person typing or picking elsewhere keeps their focus; the review window opens only when the person
/// chooses it from the menu. Opened from Finder instead, it shows only its settings.
@main @MainActor
enum ControlMain {
    static let delegate = ControlAppDelegate()
    static func main() {
        ScreenRecordingProbe.answerIfAsked()
        ControlUpdateWatch.shared.recordLaunch()
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.delegate = delegate
        app.run()
    }
}

@MainActor
final class ControlAppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let service = ControlShared.service
    private var listener: ControlListener?
    private var statusItem: NSStatusItem?
    private var timer: Timer?
    private var windows: [String: NSWindow] = [:]
    private var lastPending = -1
    private var controlBar: ControlBar?

    /// launchd starts the agent job with XPC_SERVICE_NAME set to its label. This decides the run mode only; it is not
    /// trust (imitating it only fails the Mach service check-in, and peers are checked by signature).
    static var launchedAsAgent: Bool { ProcessInfo.processInfo.environment["XPC_SERVICE_NAME"] == ControlContract.agentLabel }

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard Self.launchedAsAgent else { show("settings"); return }
        listener = ControlListener.start()
        service.startedListening()
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.image = NSImage(systemSymbolName: "hand.raised", accessibilityDescription: "AgentsToZ Control")
        item.button?.imagePosition = .imageLeading
        let menu = NSMenu()
        menu.delegate = self
        item.menu = menu
        statusItem = item
        controlBar = ControlBar(service: ScopedControlShared.service)
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
            MainActor.assumeIsolated { ControlMain.delegate.tick() }
        }
        tick()
    }

    /// Expiry, gone owners and the menu bar count, once a second. The review window resolves targets only while open.
    func tick() {
        service.refresh()
        ScopedControlShared.service.refresh()
        controlBar?.update()
        service.watchPermissions()
        if service.restartForScreenRecording { startAgainForScreenRecording() }
        ControlUpdateWatch.shared.tick()
        if ControlUpdateWatch.shared.updateReady {
            let now = activity
            if ControlBundleUpdate.mayRestart(updateReady: true, now) {
                // A count only: never a grant's ID, label or caller.
                ControlUpdateWatch.log.notice("update: restarting into the installed version; ended \(now.endedGrants, privacy: .public) idle standing grant(s)")
                // launchd starts the installed (new) Control on the main app's next request, as after a screen-recording restart.
                exit(0)
            }
            ControlUpdateWatch.shared.noteWaiting(ControlBundleUpdate.waitingFor(now), lastWork: ControlRequestActivity.lastWorkOperation,
                                                  waived: now.endedGrants)
        }
        if windows["review"]?.isVisible == true { service.refreshReviews() }
        // A pending anchor proposal is counted with the approvals; it never opens or raises a window (Phase 1 C2).
        let count = ControlBundleUpdate.pendingForPerson(approvals: service.pending.count + ScopedControlShared.service.pending.count,
                                                         anchorProposalPending: CommunityControlService.runtimeAnchorProposalPending)
        guard count != lastPending else { return }
        lastPending = count
        statusItem?.button?.title = count > 0 ? " \(count)" : ""
        statusItem?.button?.setAccessibilityLabel(count > 0 ? "AgentsToZ Control, 승인 대기 \(count)건" : "AgentsToZ Control")
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        service.refresh()
        ScopedControlShared.service.refresh()
        menu.removeAllItems()
        let waiting = ControlBundleUpdate.pendingForPerson(approvals: service.pending.count + ScopedControlShared.service.pending.count,
                                                           anchorProposalPending: CommunityControlService.runtimeAnchorProposalPending)
        let review = NSMenuItem(title: waiting > 0 ? "승인 대기 \(waiting)건 검토…" : "승인 요청 없음",
                                action: waiting > 0 ? #selector(openReview) : nil, keyEquivalent: "")
        review.target = self
        menu.addItem(review)
        menu.addItem(.separator())
        let active = service.grants
        menu.addItem(NSMenuItem(title: active.isEmpty ? "제어 중인 창 없음" : "제어 중인 창 \(active.count)개", action: nil, keyEquivalent: ""))
        for grant in active {
            let item = NSMenuItem(title: "중단: \(grant.label)\(grant.halted ? " (멈춤)" : "")", action: #selector(stopOne(_:)), keyEquivalent: "")
            item.representedObject = grant.id
            item.target = self
            item.isEnabled = !grant.halted
            menu.addItem(item)
        }
        if let scoped = ScopedControlShared.service.grant {
            let item = NSMenuItem(title: "중단: \(scoped.label)\(scoped.halted ? " (멈춤)" : "")", action: #selector(stopScope), keyEquivalent: "")
            item.target = self; item.isEnabled = !scoped.halted; menu.addItem(item)
        }
        if !active.isEmpty || ScopedControlShared.service.grant != nil {
            let all = NSMenuItem(title: "모두 중단", action: #selector(stopAll), keyEquivalent: "")
            all.target = self
            menu.addItem(all)
        }
        menu.addItem(.separator())
        let community = CommunityControlService.shared
        community.refreshConnection()
        let line = NSMenuItem(title: CommunityConnectionText.menuTitle(community.connection),
                              action: [.off, .notRegistered].contains(community.connection) ? #selector(openViewer) : nil, keyEquivalent: "")
        line.target = self
        menu.addItem(line)
        if community.connection == .on {
            let off = NSMenuItem(title: "커뮤니티 연결 끄기…", action: #selector(turnCommunityOff), keyEquivalent: "")
            off.target = self
            menu.addItem(off)
        }
        let standing = ScopedControlShared.service.standing
        let allowance = NSMenuItem(title: standing == nil ? "상시 허용 켜기…" : "상시 허용 끄기 (전체 Mac·고른 앱 · 이 Mac과 커뮤니티 AI)",
                                   action: standing == nil ? #selector(enableStanding) : #selector(disableStanding), keyEquivalent: "")
        allowance.target = self; allowance.isEnabled = !ScopedControlShared.service.enablingStanding
        menu.addItem(allowance)
        // A status line only: 「다시 맡기기」 is the control bar's, under its hardware-click rule.
        if standing != nil, let seconds = ScopedControlShared.service.pauseSecondsLeft {
            let paused = NSMenuItem(title: "자동 승인 멈춤 · \(ControlCountdown.text(secondsLeft: seconds)) · 화면 아래 막대에서 다시 맡기기", action: nil, keyEquivalent: "")
            paused.isEnabled = false
            menu.addItem(paused)
        }
        menu.addItem(.separator())
        let settings = NSMenuItem(title: "설정…", action: #selector(openSettings), keyEquivalent: ",")
        settings.target = self
        menu.addItem(settings)
        let quit = NSMenuItem(title: "AgentsToZ Control 종료", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        menu.addItem(quit)
    }

    @objc private func openReview() { show("review") }
    /// Only the explicit management action may bring this window forward. The activation is asynchronous; an
    /// existing AX window or a successful order request alone does not prove that the person can see it.
    func showReviewForMainWindow(owner: ControlOwner) async throws -> Bool {
        show("review", onPointerScreen: true)
        // macOS activation can settle slowly. Observe passively for at most 1.2 seconds; never reactivate.
        for _ in 0..<12 {
            try await Task.sleep(nanoseconds: 100_000_000)
            guard let window = windows["review"] else { return false }
            let frontmost = NSWorkspace.shared.frontmostApplication?.processIdentifier
            let controlPID = ProcessInfo.processInfo.processIdentifier
            let evidence = ReviewPresentationEvidence(
                visible: window.isVisible, activeSpace: window.isOnActiveSpace, keyWindow: window.isKeyWindow,
                partiallyUnobscured: window.occlusionState.contains(.visible), applicationActive: NSApp.isActive,
                applicationFrontmost: frontmost == controlPID,
                onPointerScreen: Self.onPointerScreen(window)
            )
            switch ReviewPresentationDecision.assess(evidence, ownerAlive: ProcessGeneration.alive(owner),
                                                      frontmost: frontmost, ownerPID: owner.pid, controlPID: controlPID) {
            case .confirmed: return true
            case .abort: return false
            case .wait: continue
            }
        }
        return false
    }
    @objc private func openSettings() { show("settings") }

    /// Everything an update restart could cut short (ControlBundleUpdate.mayRestart). A minimized review still counts.
    /// A v1 window grant always waits (a person approved it); only an idle grant the standing allowance opened is waived.
    private var activity: ControlBundleUpdate.Activity {
        let scoped = ScopedControlShared.service
        let waived = scoped.updateHold.map(ControlBundleUpdate.restartMayEnd) == true ? 1 : 0
        return ControlBundleUpdate.Activity(launchedAsAgent: Self.launchedAsAgent,
            pendingApprovals: ControlBundleUpdate.pendingForPerson(approvals: service.pending.count + scoped.pending.count,
                                                                   anchorProposalPending: CommunityControlService.runtimeAnchorProposalPending),
            openGrants: service.grants.count + (scoped.grant == nil ? 0 : 1),
            approving: service.approving != nil || scoped.approving != nil,
            visibleWindows: windows.values.filter { $0.isVisible || $0.isMiniaturized }.count,
            requestsInFlight: ControlRequestActivity.inFlight,
            secondsSinceLastRequest: ProcessInfo.processInfo.systemUptime - ControlRequestActivity.lastEnded,
            waivedGrants: waived)
    }

    /// Screen Recording reaches only a new process. Start again once nothing is pending or granted: the agent exits
    /// and launchd starts it on the main app's next request; a visible settings window comes back in a new instance.
    private func startAgainForScreenRecording() {
        let scoped = ScopedControlShared.service
        guard service.pending.isEmpty, service.grants.isEmpty, scoped.pending.isEmpty, scoped.grant == nil,
              windows["review"]?.isVisible != true, service.approving == nil, scoped.approving == nil else { return }
        guard windows["settings"]?.isVisible == true || !Self.launchedAsAgent else { exit(0) }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.createsNewApplicationInstance = true
        NSWorkspace.shared.openApplication(at: Bundle.main.bundleURL, configuration: configuration) { _, _ in exit(0) }
    }
    @objc private func stopOne(_ sender: NSMenuItem) { if let id = sender.representedObject as? String { service.stop(id) } }
    @objc private func stopAll() { service.stopAll() }
    @objc private func stopScope() { ScopedControlShared.service.stop() }
    @objc private func enableStanding() { Task { await ScopedControlShared.service.enableStanding() } }
    @objc private func disableStanding() { ScopedControlShared.service.disableStanding() }
    /// The menu closes on the press, and a refusal is said only under the settings window's 「AgentsToZ Viewer 열기」
    /// (2026-11-09 review: from the menu, a Viewer running from another place opened nothing and said nothing).
    @objc private func openViewer() {
        let community = CommunityControlService.shared
        community.openViewer()
        if community.problem != nil { show("settings") }
    }
    /// The menu's off switch asks once, in the same words as the settings window.
    @objc private func turnCommunityOff() {
        let alert = NSAlert()
        alert.messageText = CommunityConnectionText.offTitle
        alert.informativeText = CommunityConnectionText.offDetail
        alert.alertStyle = .warning
        alert.addButton(withTitle: "끄기"); alert.addButton(withTitle: "취소")
        NSApp.activate()
        if alert.runModal() == .alertFirstButtonReturn { CommunityControlService.shared.turnOffByPerson() }
    }

    /// Windows open only from the person's own action: the menu, Finder or reopening the app.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        show(service.pending.isEmpty && ScopedControlShared.service.pending.isEmpty
             && !CommunityControlService.runtimeAnchorProposalPending ? "settings" : "review")
        return false
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { !Self.launchedAsAgent }

    private static func rect(_ r: NSRect) -> ReviewRect {
        ReviewRect(x: Double(r.origin.x), y: Double(r.origin.y), width: Double(r.width), height: Double(r.height))
    }
    private static var screens: [ReviewScreen] { NSScreen.screens.map { ReviewScreen(frame: rect($0.frame), visible: rect($0.visibleFrame)) } }
    /// Whether the window is on the display holding the pointer (AppKit global coordinates on both sides).
    static func onPointerScreen(_ window: NSWindow) -> Bool {
        let pointer = NSEvent.mouseLocation
        return ReviewPlacement.onPointerScreen(rect(window.frame), screens: screens, pointerX: Double(pointer.x), pointerY: Double(pointer.y))
    }
    /// The main app's button was just clicked, so the pointer is on the display the person is looking at.
    private func moveToPointerScreen(_ window: NSWindow) {
        let pointer = NSEvent.mouseLocation
        if let frame = ReviewPlacement.frame(for: Self.rect(window.frame), screens: Self.screens, pointerX: Double(pointer.x), pointerY: Double(pointer.y)) {
            window.setFrame(NSRect(x: frame.x, y: frame.y, width: frame.width, height: frame.height), display: false)
        }
    }

    private func show(_ id: String, onPointerScreen: Bool = false) {
        // Every caller is the person's own action; asking here lists Control so the person only flips the switch.
        if id == "settings" { service.requestMissingPermissions() }
        if let window = windows[id] {
            if id == "review" && window.isMiniaturized { window.deminiaturize(nil) }
            if onPointerScreen { moveToPointerScreen(window) }
            window.makeKeyAndOrderFront(nil); NSApp.activate(); return
        }
        let view: AnyView = id == "review" ? AnyView(ReviewPanel(service: service)) : AnyView(SettingsPanel(service: service))
        let window = NSWindow(contentViewController: NSHostingController(rootView: view))
        window.title = id == "review" ? "AgentsToZ Control — 승인 검토" : "AgentsToZ Control — 설정"
        window.styleMask = [.titled, .closable, .miniaturizable, .resizable]
        // A previously opened review can otherwise remain in an inactive Space when explicitly reopened.
        if id == "review" { window.collectionBehavior.insert(.moveToActiveSpace) }
        window.isReleasedWhenClosed = false
        window.center()
        if onPointerScreen { moveToPointerScreen(window) }
        windows[id] = window
        if id == "review" { service.refreshReviews() }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }
}

/// Waiting requests and active grants. The app and window names come from Control's own lookup; the task name is the
/// requester's text and is shown as such. Approving needs Touch ID or the login password.
struct ReviewPanel: View {
    let service: ControlService
    private let scoped = ScopedControlShared.service
    /// Computed, not stored: a sealed or unmarked build never creates the community service from this window (it would
    /// read the binding item), and never lays out the proposal row below.
    private var community: CommunityControlService { .shared }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            // Phase 1 C2: a community connection request waits here, at the top, for the person who opened this window.
            // Only a runtime-marked build has the row, so a sealed review window is laid out exactly as before.
            if CommunityControlService.anchorsInThisBuild {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    if let proposal = community.anchorProposal {
                        AnchorProposalRow(community: community, proposal: proposal, now: context.date)
                    } else if let problem = community.anchorProblem {
                        HStack(alignment: .top) {
                            Text(problem).font(.caption).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
                            Spacer()
                            Button("닫기") { community.dismissAnchorProblem() }
                        }
                    }
                }
            }
            if let problem = service.problem {
                HStack(alignment: .top) {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                    Text(problem).fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button("닫기") { service.dismissProblem() }
                }
                .padding(10).background(.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            }
            if !service.accessibility {
                Label("손쉬운 사용 권한이 없어 지금은 승인할 수 없습니다. 설정에서 확인하세요.", systemImage: "lock")
                    .foregroundStyle(.secondary)
            }
            Text("승인 대기").font(.headline)
            if service.pending.isEmpty && scoped.pending.isEmpty {
                Text("기다리는 요청이 없습니다.").foregroundStyle(.secondary)
            }
            TimelineView(.periodic(from: .now, by: 1)) { context in
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(service.pending, id: \.approvalId) { entry in
                        PendingRow(service: service, entry: entry, info: service.reviews[entry.approvalId], now: context.date)
                    }
                    ForEach(scoped.pending, id: \.approvalId) { entry in
                        ScopedPendingRow(service: scoped, entry: entry, now: context.date)
                    }
                }
            }
            Divider()
            HStack {
                Text("제어 중인 창").font(.headline)
                Spacer()
                if !service.grants.isEmpty || scoped.grant != nil { Button("모두 중단", role: .destructive) { service.stopAll() } }
            }
            if service.grants.isEmpty && scoped.grant == nil { Text("없습니다.").foregroundStyle(.secondary) }
            ForEach(service.grants, id: \.id) { grant in
                HStack {
                    VStack(alignment: .leading) {
                        Text(grant.label)
                        Text("\(grant.caller.sessionId) · \(grant.caller.lane) · \(ControlConsentText.grantAccess(screenAccessApproved: grant.screenAccessApproved))\(grant.halted ? " · 멈춤" : "")")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("중단") { service.stop(grant.id) }.disabled(grant.halted)
                }
            }
            if let grant = scoped.grant {
                HStack {
                    VStack(alignment: .leading) {
                        Text(grant.label)
                        Text("\(grant.caller.sessionId) · 화면·마우스·키보드 · \(grant.halted ? "멈춤" : scoped.standing != nil ? "상시 허용" : "컴퓨터 유즈를 끌 때까지")")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("중단") { scoped.stop() }.disabled(grant.halted)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(18)
        .frame(minWidth: 460, minHeight: 360)
    }
}

/// A proposal from the helpdesk's 「내 커뮤니티 만들기·연결」. 「연결」 asks for Touch ID or the paired Watch, naming the host
/// and the check code; 「거절」 writes nothing. Shown only in the window the person opened.
struct AnchorProposalRow: View {
    let community: CommunityControlService
    let proposal: CommunityAnchorProposal
    let now: Date
    var body: some View {
        let seconds = max(0, Int((Double(proposal.expiresAt) - now.timeIntervalSince1970 * 1000) / 1000))
        VStack(alignment: .leading, spacing: 6) {
            Text("내 커뮤니티 연결 요청").font(.body.weight(.semibold))
            Text("주소: \(proposal.host)").font(.callout)
            Text("프로필: \(proposal.anchor.profileId)").font(.caption).foregroundStyle(.secondary)
            Text("확인 코드: \(proposal.fingerprint)").font(.callout.monospaced())
            Text("헬프데스크에 보이는 확인 코드와 같을 때만 연결하세요. \(ControlCountdown.text(secondsLeft: seconds))")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if let problem = community.anchorProblem { Text(problem).font(.caption).foregroundStyle(.orange) }
            HStack {
                Button("거절") { community.declineAnchor(proposal.proposalId) }
                Button("연결") { Task { await community.confirmAnchor(proposal.proposalId) } }.disabled(community.anchorPrompting)
            }
        }
        .padding(10).background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 8))
    }
}

struct ScopedPendingRow: View {
    let service: ScopedControlService
    let entry: ScopedApprovalEntry
    let now: Date
    var body: some View {
        let seconds = max(0, Int((Double(entry.expiresAt) - now.timeIntervalSince1970 * 1000) / 1000))
        VStack(alignment: .leading, spacing: 6) {
            Text(service.title(entry)).font(.body.weight(.semibold))
            Text("요청: “\(entry.label)”").font(.callout)
            Text("\(entry.caller.sessionId) · \(ControlCountdown.text(secondsLeft: seconds)) · 승인하면 컴퓨터 유즈를 끌 때까지")
                .font(.caption).foregroundStyle(.secondary)
            Text("화면을 읽고 마우스와 키보드를 제어합니다. 앱 전체 범위는 해당 앱의 모든 창에 적용됩니다.")
                .font(.caption).foregroundStyle(.secondary)
            if !service.matches(entry) { Text("요청한 앱이 바뀌었거나 종료됐습니다.").font(.caption).foregroundStyle(.orange) }
            if let problem = service.problem { Text(problem).font(.caption).foregroundStyle(.orange) }
            HStack {
                Button("거부") { service.deny(entry.approvalId) }
                Button("승인…") { Task { await service.approve(entry.approvalId) } }
                    .disabled(!service.matches(entry) || service.approving != nil || service.enablingStanding)
                if StandingAllowance.covers(entry.scope) && service.standing == nil {
                    Button("항상 허용…") { Task { await service.enableStanding(approving: entry.approvalId) } }
                        .disabled(!service.matches(entry) || service.approving != nil || service.enablingStanding)
                }
            }
            if StandingAllowance.covers(entry.scope) && service.standing == nil {
                Text(ControlConsentText.standingOffer).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(10).background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 8))
    }
}

struct PendingRow: View {
    let service: ControlService
    let entry: ApprovalEntry
    let info: ReviewInfo?
    let now: Date
    @State private var allowScreenCapture = false

    var body: some View {
        let seconds = max(0, Int((Double(entry.expiresAt) - now.timeIntervalSince1970 * 1000) / 1000))
        let matches = info?.matches == true
        VStack(alignment: .leading, spacing: 6) {
            Text(info.map { $0.windowTitle.isEmpty ? $0.appName : "\($0.appName) — \($0.windowTitle)" } ?? entry.target.bundleId)
                .font(.body.weight(.semibold))
            Text("요청: “\(entry.label)”").font(.callout)
            Text("\(entry.caller.sessionId) · \(entry.caller.lane) · \(ControlCountdown.text(secondsLeft: seconds)) · 승인하면 10분 동안 이 창 하나만")
                .font(.caption).foregroundStyle(.secondary)
            if info != nil && !matches {
                Text("요청한 창이 바뀌었거나 닫혔습니다. 거부만 할 수 있습니다.").font(.caption).foregroundStyle(.orange)
            }
            if entry.caller.lane == LiveHandsTarget.lane {
                Text("지정한 ChatGPT 창의 사이드바 버튼을 읽고, 표시하고, 누를 수 있습니다.")
                    .font(.caption)
            } else {
                Toggle("이 창의 화면 이미지도 볼 수 있도록 허용", isOn: $allowScreenCapture)
                    .font(.caption)
                if allowScreenCapture {
                    Text("화면 이미지에는 창에 보이는 내용이 포함됩니다. macOS 화면 기록 권한도 필요합니다.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            HStack {
                Button("거부") { service.deny(entry.approvalId) }
                Button("승인…") { Task { await service.approve(entry.approvalId, screenAccessApproved: allowScreenCapture) } }
                    .disabled(!matches || !service.accessibility || service.approving != nil)
            }
        }
        .padding(10)
        .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 8))
    }
}

/// 커뮤니티 연결: one line and one button. Registering and turning a stopped connection back on happen in AgentsToZ
/// Viewer and need the management device's approval, so this section only opens the Viewer for those.
struct CommunitySection: View {
    let service: CommunityControlService
    @State private var confirmingOff = false
    @State private var confirmingLeave = false
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("커뮤니티 연결").font(.headline)
            Text(CommunityConnectionText.line(service.connection))
                .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            HStack {
                switch service.connection {
                case .on: Button("커뮤니티 연결 끄기…", role: .destructive) { confirmingOff = true }
                case .off, .notRegistered: Button("AgentsToZ Viewer 열기") { service.openViewer() }
                case .unavailable: EmptyView()
                }
            }
            if let problem = service.problem { Text(problem).font(.caption).foregroundStyle(.orange) }
            // Phase 1 C2: a runtime build connected to the person's own community (provisional or active) can leave it here.
            if service.anchorResetOffered {
                Button("내 커뮤니티 연결 해제…", role: .destructive) { confirmingLeave = true }
                    .disabled(service.anchorPrompting)
                    .confirmationDialog(CommunityConnectionText.leaveTitle, isPresented: $confirmingLeave) {
                        Button("연결 해제", role: .destructive) { Task { await service.resetAnchor() } }
                        Button("취소", role: .cancel) {}
                    } message: { Text(CommunityConnectionText.leaveDetail) }
            }
            if let problem = service.anchorProblem { Text(problem).font(.caption).foregroundStyle(.orange) }
        }
        .confirmationDialog(CommunityConnectionText.offTitle, isPresented: $confirmingOff) {
            Button("끄기", role: .destructive) { service.turnOffByPerson() }
            Button("취소", role: .cancel) {}
        } message: { Text(CommunityConnectionText.offDetail) }
        .onAppear { service.refreshConnection(); service.refreshAnchor() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            service.refreshConnection(); service.refreshAnchor()
        }
    }
}

/// The words for the community connection, shared by the settings section and the menu.
enum CommunityConnectionText {
    static func line(_ connection: CommunityConnection) -> String {
        switch connection {
        case .on: "켜짐: 같은 커뮤니티의 다른 Mac과 휴대폰이 이 Mac에 대화·작업·팀 요청을 보낼 수 있습니다. 컴퓨터 유즈 「중단」이나 상시 허용 끄기로는 꺼지지 않습니다."
        case .off: "꺼짐: 다른 Mac과 휴대폰이 이 Mac에 연결하지 못합니다. 다시 켜려면 AgentsToZ Viewer의 「커뮤니티 기기 등록·승인」에서 다시 요청하고, 관리 기기(휴대폰 알림)에서 승인하세요."
        case .notRegistered: "등록 안 됨: AgentsToZ Viewer의 「커뮤니티 기기 등록·승인」에서 이 Mac을 한 번 등록하면 다른 Mac과 휴대폰에서 이 Mac을 쓸 수 있습니다."
        case .unavailable: "확인하지 못함: 이 Mac의 커뮤니티 등록 기록을 읽지 못했습니다. Control을 다시 연 뒤 확인하세요."
        }
    }
    static let leaveTitle = "이 Mac을 내 커뮤니티에서 연결 해제할까요?"
    static let leaveDetail = "이 Mac의 커뮤니티 연결을 끄고 이 Mac의 등록 기록과 연결 열쇠를 지웁니다. 다시 연결하려면 헬프데스크 →「내 커뮤니티 만들기·연결」을 한 번 더 하세요."
    static func menuTitle(_ connection: CommunityConnection) -> String {
        switch connection {
        case .on: "커뮤니티 연결: 켜짐"
        case .off: "커뮤니티 연결 꺼짐 · Viewer에서 다시 켜기…"
        case .notRegistered: "커뮤니티 등록 안 됨 · Viewer에서 등록…"
        case .unavailable: "커뮤니티 연결: 확인하지 못함"
        }
    }
    static let offTitle = "커뮤니티 연결을 끌까요?"
    static let offDetail = "다른 Mac과 휴대폰이 이 Mac에 대화·작업·팀 요청을 보내지 못하게 됩니다. 다시 켜려면 AgentsToZ Viewer에서 다시 요청하고 관리 기기에서 승인해야 합니다."
}

/// 상시 허용: on and off here or in the menu. Turning it on needs Touch ID or the login password; off needs nothing.
struct StandingSection: View {
    let service: ScopedControlService
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("상시 허용").font(.headline)
            Text(service.standing.map { ControlConsentText.standingOn(since: Date(timeIntervalSince1970: Double($0.since) / 1000)) } ?? ControlConsentText.standingOff)
                .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if service.standing != nil, let pause = service.pause {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let left = pause.secondsLeft(now: Int64(context.date.timeIntervalSince1970 * 1000))
                    if left > 0 {
                        Text(ControlConsentText.standingPaused(secondsLeft: left))
                            .font(.callout).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            HStack {
                if service.standing == nil {
                    Button("상시 허용 켜기…") { Task { await service.enableStanding() } }.disabled(service.enablingStanding)
                } else {
                    Button("상시 허용 끄기", role: .destructive) { service.disableStanding() }
                }
            }
            if let problem = service.problem { Text(problem).font(.caption).foregroundStyle(.orange) }
        }
    }
}

/// The background service and the permission this app alone holds. Reading them asks for nothing; every change is
/// the person's button.
struct SettingsPanel: View {
    let service: ControlService

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("백그라운드 실행").font(.headline)
            Text(agentText).foregroundStyle(.secondary)
            HStack {
                Button("백그라운드 실행 등록") { service.registerAgent() }
                    .disabled(service.agentStatus == .enabled)
                Button("등록 해제") { Task { await service.unregisterAgent() } }
                    .disabled(service.agentStatus == .notRegistered || service.agentStatus == .notFound)
                Button("로그인 항목 설정 열기…") { SMAppService.openSystemSettingsLoginItems() }
            }
            Divider()
            Text("손쉬운 사용 · 화면 기록").font(.headline)
            Text(service.accessibility ? "손쉬운 사용 허용됨: 창을 읽고 누르는 동작은 Control 프로세스에서 실행됩니다. 이 허용을 메인 앱이나 에이전트 셸에 자동으로 부여하지 않습니다."
                 : "손쉬운 사용 허용 안 됨: 시스템 설정에서 AgentsToZ Control을 허용해야 제어할 수 있습니다.")
                .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Text(service.screenRecording ? "화면 기록 허용됨: 승인한 창의 화면 확인과 화면 속 버튼 선택에 씁니다."
                 : "화면 기록 허용 안 됨: 창 화면 확인과 화면 속 버튼 선택에 필요합니다.")
                .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            HStack {
                Button("손쉬운 사용 요청") { service.requestAccessibility() }.disabled(service.accessibility)
                Button("화면 기록 요청") { service.requestScreenRecording() }.disabled(service.screenRecording)
            }
            HStack {
                Button("손쉬운 사용 설정 열기…") {
                    if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
                        NSWorkspace.shared.open(url)
                    }
                }
                Button("화면 기록 설정 열기…") {
                    if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
                        NSWorkspace.shared.open(url)
                    }
                }
            }
            if !service.accessibility || !service.screenRecording {
                Text("이 창을 열면 Control이 시스템 설정 목록에 스스로 올라가고 설정 화면이 열립니다. 거기서 AgentsToZ Control 스위치만 켜세요. 화면 기록은 켜면 Control이 알아서 다시 시작해 반영합니다. 목록에 켜져 있는데도 여기서 허용 안 됨이면 이전 빌드로 등록된 항목입니다. 목록에서 AgentsToZ Control을 선택해 −로 지운 뒤 요청을 다시 누르세요.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Divider()
            CommunitySection(service: CommunityControlService.shared)
            Divider()
            StandingSection(service: ScopedControlShared.service)
            Divider()
            Text("승인 키").font(.headline)
            Text("처음 승인할 때 이 Mac의 Secure Enclave에 만들어지고, 승인할 때마다 Touch ID나 로그인 암호가 필요합니다. 키는 밖으로 나가지 않습니다.")
                .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Divider()
            Text(service.listening ? "요청 수신 중(백그라운드 서비스)" : "설정 창으로 열림: 요청은 백그라운드 서비스가 받습니다.")
                .font(.caption).foregroundStyle(.secondary)
            if let problem = service.problem { Text(problem).font(.caption).foregroundStyle(.orange) }
            Spacer(minLength: 0)
        }
        .padding(18)
        .frame(minWidth: 460, minHeight: 380)
        .onAppear { service.readAgentStatus(); service.refresh(); service.readScreenRecording() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            service.refresh(); service.readScreenRecording()
        }
    }

    private var agentText: String {
        switch service.agentStatus {
        case .enabled: "켜짐: 메인 앱이 요청할 때 macOS가 이 앱을 백그라운드에서 시작합니다."
        case .requiresApproval: "등록됨, 허용 필요: 로그인 항목 설정에서 AgentsToZ Control을 허용해야 켜집니다."
        case .notFound: "macOS에서 백그라운드 실행 등록을 확인하지 못했습니다. 처음 설정한다면 아래에서 등록하세요. 등록에 실패하면 표시되는 오류를 확인하세요."
        default: "등록 안 됨"
        }
    }
}
