import SwiftUI
import AgentsToZCore
import ScreenControlCore

private struct RequestedAction: Identifiable {
    let id = UUID()
    let action: ProjectAction
    let project: RemoteProject
}

struct RemoteHomeView: View {
    @StateObject private var model = RemoteModel()
    @Environment(\.scenePhase) private var scenePhase
    @State private var scannedText = ""
    @State private var showConnectionOptions = false
    @State private var pairing: LANPairing?
    @State private var showingPhoneBrowser = false
    @State private var phoneBrowserSession = MobileAZBrowserSession()
    @State private var showScanner = false
    @State private var requestedAction: RequestedAction?
    @State private var workroom: LANWorkroomSession?
    @State private var browserAddress: InternetWorkroomAddress?
    @State private var scanAfterWorkroom = false
    /// Set when the scanner hands over a value; a scanner closed without one returns to the saved workspace.
    @State private var scanDelivered = false
    /// The scan was opened from the workroom (「다른 연결 QR 스캔」): it has a workspace to go back to.
    @State private var scanFromWorkroom = false
    /// Why a scan from the workroom could not be used. Shown until the person chooses: going back to the workspace
    /// covers this screen, so returning on its own would hide the reason.
    @State private var rejectedScan: String?
    /// Why a link the app was opened with (KakaoTalk, Messages, the Camera) cannot be used, when no workspace is open.
    /// Shown until the person answers, like `rejectedScan`: the saved workspace would cover this screen and clear its notice.
    @State private var rejectedLink: String?
    /// A 「폰 연결 링크」 waiting for the user's confirmation (step ① data connection only).
    @State private var connectLink: PhoneConnectLink?
    /// A link that arrived while the workroom was open; reviewed once it has closed.
    @State private var linkAfterWorkroom: PhoneConnectLink?
    /// Another saved workspace chosen from a failed page; opened once the workroom has closed.
    @State private var openAfterWorkroom: SavedWorkspace?
    /// A tapped Workroom notice that came while the app was not in front: routed at the top of the next `.active` pass.
    @State private var heldWorkroomTap: TappedWorkroomActivity?
    /// A tapped Workroom notice for the workspace `openAfterWorkroom` opens: delivered to it once the cover has closed.
    @State private var tapAfterWorkroom: TappedWorkroomActivity?
    /// The `.active` pass has not routed its held tap yet: a tap arriving now waits for that routing (newest wins), so its
    /// plain notice reaches the workspace that pass resumes instead of a home notice the resumed cover clears as it appears.
    /// True until the first pass, so a cold-launch tap also waits for it (and for the store wipe it finishes first).
    @State private var activePassRoutingPending = true
    /// Photos shared into "AgentsToZ VOC" that no portal page has taken yet.
    @State private var pendingVocShares = 0
    /// A screen-control registration QR read by this screen's scanner, handed to 「Mac 화면」.
    @State private var screenInvite: String?
    /// A registration QR read by the scanner sheet, held until that sheet has gone: 「Mac 화면」 opens its own sheet, and
    /// iOS drops a presentation made while another sheet is still being dismissed.
    @State private var pendingScreenInvite: String?
    /// A registration QR the iPhone Camera opened the app with while the workspace was open: the workspace shows it in
    /// its own 「Mac 화면」 sheet instead of closing (closing would end the page and its draft).
    @State private var workroomScreenInvite: String?
    /// 「Mac 화면」's registration sheet is up on this screen: coming back to the app must not cover it with the workspace.
    @State private var screenRegistrationOpen = false
    @State private var communityPhoneInvite: CommunityPhoneInvite?
    @State private var pendingCommunityPhoneInvite: CommunityPhoneInvite?
    @State private var workroomPhoneInvite: CommunityPhoneInvite?
    /// A non-registration QR read by 「Mac 화면」's scanner, reviewed here after that sheet has gone.
    @State private var pendingSectionScan: String?
    /// Pull to refresh reads the 「Mac 화면」 rows again: the section loads its QR-registered Macs when it appears.
    @State private var screenMacsReload = 0
    /// Bumped by the toolbar's 「기기 인증」: brings 「기기 암호도 허용」 on screen (it sits below the Mac list).
    @State private var phoneUnlockScrollRequest = 0

    var body: some View {
        // On its own expression: one more modifier on the screen's chain below is past what the compiler type-checks at once.
        homeScreen
            .alert("이 링크는 열 수 없습니다", isPresented: Binding(get: { rejectedLink != nil }, set: { if !$0 { rejectedLink = nil } })) {
                Button("확인") { rejectedLink = nil; model.notice = nil; resumeIfIdle() }
                    .accessibilityIdentifier("rejectedLinkDismiss")
            } message: { Text(rejectedLink ?? "") }
    }

    private var homeScreen: some View {
        NavigationStack {
            ScrollViewReader { scroll in
            List {
                if model.snapshot == nil, LANWorkroomSession.savedWorkspaces.resumeTarget == nil { welcomeSection }
                if let snapshot = model.snapshot {
                    projectSections(snapshot)
                } else {
                    onboardingSections
                }
                ScreenMacsSection(scannedInvite: $screenInvite, registrationOpen: $screenRegistrationOpen, otherQR: { pendingSectionScan = $0 })
                    .id(screenMacsReload)
                    // 「워크룸」 on a QR-registered Mac row opens the saved bundled portal on that Mac's Workroom (Face ID there).
                    .environment(\.openScreenWorkroom, LANWorkroomSession.savedBundledConfig == nil ? nil : ScreenWorkroomOpener { macFp in
                        openScreenWorkroom(macFp: macFp)
                    })
                if (model.snapshot != nil || !showConnectionOptions), let notice = model.notice {
                    Section { Text(notice).font(.subheadline).accessibilityIdentifier("connectionNotice") }
                }
                if pendingVocShares > 0 && workroom == nil {
                    Section {
                        Label("공유한 사진 \(pendingVocShares)건이 대기 중입니다 — Mac에 연결하면 VOC 작성 화면에 담깁니다.", systemImage: "photo.on.rectangle")
                            .font(.subheadline).accessibilityIdentifier("pendingVocShares")
                    }
                }
                if model.busy { ProgressView("확인 중") }
                PhoneUnlockSection()
                appInfoSection
            }
            .onChange(of: showConnectionOptions) { _, open in
                if open { withAnimation { scroll.scrollTo("connectionAddress", anchor: .center) } }
            }
            .onChange(of: phoneUnlockScrollRequest) { _, _ in
                withAnimation { scroll.scrollTo(PhoneUnlockSection.sectionID, anchor: .center) }
            }
            // 「Mac 화면」 sits below the projects: bring its row on screen so the handed-over QR reaches a live row
            // (rows off screen have no presentations).
            .onChange(of: screenInvite) { _, text in
                if text != nil { scroll.scrollTo(ScreenMacsSection.registerRowID, anchor: .center) }
            }
            }
            .navigationTitle("AgentsToZ")
            .refreshable { await refreshHome() }
            .sheet(isPresented: $showingPhoneBrowser, onDismiss: resumeIfIdle) { MobileAZBrowser(session: phoneBrowserSession) }
            .toolbar {
                Button("AZ 브라우저", systemImage: "globe") { MobileAZBrowser.present($showingPhoneBrowser) }
                    .accessibilityIdentifier("openAZBrowser")
                // A visible way to 「기기 암호도 허용」, which is below the fold on first launch (device lane 2026-12-21).
                Button(PhoneUnlockSection.title, systemImage: "lock.shield") { phoneUnlockScrollRequest &+= 1 }
                    .accessibilityIdentifier("openPhoneUnlockSettings")
                if model.snapshot != nil {
                    Button("새로고침", systemImage: "arrow.clockwise") { Task { await model.refresh() } }.disabled(model.busy)
                }
            }
            // 「다른 연결 QR 스캔」 closed the workroom to get here; cancelling must not strand the phone on the
            // first screen (only a relaunch would bring the workspace back).
            .sheet(isPresented: $showScanner, onDismiss: {
                if !scanDelivered { resumeIfIdle() }
                scanDelivered = false; scanFromWorkroom = false
                if let invite = pendingScreenInvite { pendingScreenInvite = nil; screenInvite = invite }
                if let invite = pendingCommunityPhoneInvite { pendingCommunityPhoneInvite = nil; communityPhoneInvite = invite }
            }) {
                // A Mac's Screen registration QR goes to 「Mac 화면」's own registration once this sheet has gone, as one the
                // iPhone Camera opens does: the same strict parser, the Mac's name, SAS and Face ID (2026-11-09; this
                // scanner used to refuse it and send the person to 「Mac 화면」). Only one this phone cannot register with is skipped.
                QRScannerSheet(accepts: { !$0.hasPrefix(RegistrationInvite.prefix) || (try? RegistrationInvite(deviceRegistrationText: $0)) != nil },
                               rejectedHint: ScreenMacsSection.scanRejectedHint,
                               // No camera: the home address field is the manual way in. Counted as delivered so closing the
                               // sheet does not reopen the saved workspace over the field.
                               manualEntry: { scanDelivered = true; scanFromWorkroom = false; showScanner = false; showConnectionOptions = true }) { value in
                    let returnable = scanFromWorkroom
                    scanDelivered = true; scanFromWorkroom = false; showScanner = false; review(value)
                    // A value the review could not use opened nothing: without this the phone stayed on the first screen,
                    // whose address field a bundled-portal user has no address for, until a relaunch. A registration QR
                    // handed to 「Mac 화면」 opened something.
                    if returnable, pairing == nil, browserAddress == nil, connectLink == nil, pendingScreenInvite == nil, pendingCommunityPhoneInvite == nil {
                        rejectedScan = model.notice ?? "QR을 확인해 주세요."
                    }
                }
            }
            .sheet(item: $communityPhoneInvite, onDismiss: resumeIfIdle) { invite in
                CommunityPhoneInviteSheet(invite: invite)
            }
            .alert("이 QR로는 연결할 수 없습니다", isPresented: Binding(get: { rejectedScan != nil }, set: { if !$0 { rejectedScan = nil } })) {
                Button("작업 공간으로 돌아가기") { rejectedScan = nil; model.notice = nil; resumeIfIdle() }
                    .accessibilityIdentifier("rejectedScanReturn")
                Button("다시 스캔") { rejectedScan = nil; model.notice = nil; scanFromWorkroom = true; showScanner = true }
                    .accessibilityIdentifier("rejectedScanRetry")
            } message: { Text(rejectedScan ?? "") }
            .alert("같은 네트워크용 QR입니다", isPresented: Binding(get: { pairing != nil }, set: { if !$0 { pairing = nil } })) {
                if let selected = pairing {
                    Button("같은 네트워크에서 연결") {
                        pairing = nil
                        Task {
                            await model.disconnect()
                            guard scenePhase == .active else { return }
                            workroom = LANWorkroomSession(pairing: selected)
                        }
                    }

                }
                Button("취소", role: .cancel) { pairing = nil; resumeIfIdle() }
            } message: { Text((pairing?.origin ?? "") + "\n이 QR은 같은 개인 네트워크에서만 사용합니다. 5G·외부 Wi-Fi에서는 취소한 뒤 컴퓨터의 ‘외부 인터넷 연결’ QR을 스캔하세요." + (LANWorkroomSession.savedWorkspaces.internet != nil ? "\n인터넷 작업 공간은 그대로 남아 첫 화면에서 다시 열 수 있습니다." : "")) }
            .confirmationDialog("이 개인 포털에 연결할까요?", isPresented: Binding(get: { browserAddress != nil }, set: { if !$0 { browserAddress = nil } })) {
                if let selected = browserAddress {
                    Button("내 작업 공간 열기") {
                        browserAddress = nil
                        Task {
                            await model.disconnect()
                            guard scenePhase == .active else { return }
                            workroom = LANWorkroomSession(internet: selected)
                        }
                    }
                }
                Button("취소", role: .cancel) { browserAddress = nil; resumeIfIdle() }
            } message: { Text((browserAddress?.origin ?? "") + "\n본인의 개인 포털인지 확인하세요. 현황과 북마크는 로그인 후 이용하고, 기기에서 실행하는 작업은 별도 연결 승인이 필요합니다." + qrReplacesLinkNotice(browserAddress)) }
            .confirmationDialog("이 폰 연결 링크를 적용할까요?", isPresented: Binding(get: { connectLink != nil }, set: { if !$0 { connectLink = nil } }), titleVisibility: .visible) {
                if let link = connectLink {
                    Button("데이터 연결 · \(link.supabaseHost)") { apply(link) }.accessibilityIdentifier("applyConnectLink")
                }
                Button("취소", role: .cancel) { connectLink = nil; resumeIfIdle() }
            } message: {
                Text(connectLink.map(connectLinkMessage) ?? "")
            }
            .fullScreenCover(item: $workroom, onDismiss: {
                refreshPendingVocShares()
                if scanAfterWorkroom { scanAfterWorkroom = false; scanFromWorkroom = true; showScanner = true }
                if let link = linkAfterWorkroom { linkAfterWorkroom = nil; connectLink = link }
                if let other = openAfterWorkroom { openAfterWorkroom = nil; workroom = LANWorkroomSession.open(other) }
                // A Camera QR the workspace closed before reading goes to this screen's 「Mac 화면」, not to a later workspace.
                else if let invite = workroomScreenInvite { workroomScreenInvite = nil; screenInvite = invite }
                // A tap closed a page that never loaded (`WorkroomPushRoute.switchTo`): the workspace that reaches its Mac gets it.
                if let tap = tapAfterWorkroom {
                    tapAfterWorkroom = nil
                    if let opened = workroom { opened.deliverWorkroomTap(tap) }
                    else if !tap.core.isExpired(at: Date()) { model.notice = tap.notice }
                }
            }) { session in
                LANWorkroomView(session: session, phoneBrowserSession: phoneBrowserSession, onReconnect: { session.end(.disconnected); scanAfterWorkroom = true; workroom = nil }, onDone: {
                    // What 「이 앱의 연결 정보 지우기」 actually did — not what it was meant to do.
                    if let report = session.wipeReport { model.notice = report.message }
                    workroom = nil
                }, onOpenSaved: { other in
                    // The cover closes first; the other workspace opens once it has (onDismiss).
                    session.end(.disconnected); openAfterWorkroom = other; workroom = nil
                }, screenInvite: $workroomScreenInvite, phoneInvite: $workroomPhoneInvite)
                // A notice from before (a cancelled scan, an ended LAN list) no longer describes anything once a workspace opens.
                .onAppear { model.notice = nil }
            }
            .confirmationDialog("Mac에서 실행할 동작을 확인하세요", isPresented: Binding(get: { requestedAction != nil }, set: { if !$0 { requestedAction = nil } })) {
                if let request = requestedAction {
                    Button("\(request.project.name) · \(request.action.label)", role: request.action == .stop ? .destructive : nil) {
                        requestedAction = nil; Task { await model.perform(request.action, project: request.project) }
                    }
                }
                Button("취소", role: .cancel) { requestedAction = nil }
            }
            // 「폰 연결 링크」 tapped in KakaoTalk/Messages. Only the `agentstoz` scheme; the OAuth callback
            // scheme is consumed by ASWebAuthenticationSession and never arrives here.
            .onChange(of: screenRegistrationOpen) { _, open in
                if !open, let text = pendingSectionScan { pendingSectionScan = nil; review(text) }
            }
            .onOpenURL { url in
                if url.scheme == "agentstoz", url.host == "community-phone" { return reviewPhoneInvite(url.absoluteString, opened: true) }
                // The Mac's 「Mac 화면 기기 등록」 QR read by the iPhone Camera: its text is a URL in its own scheme.
                if let invite = RegistrationInvite.text(openedURL: url) { return openScreenRegistration(invite) }
                guard url.scheme == PhoneConnectLink.scheme else { return }
                guard let link = parseConnectLink(url.absoluteString, source: .opened) else { return rejectOpenedLink() }
                if let session = workroom {
                    // The confirmation cannot sit on top of the full-screen workroom; close it (the Mac
                    // session and this phone's stored sign-in stay) and review the link on the home screen.
                    linkAfterWorkroom = link; session.end(.disconnected); workroom = nil
                } else { connectLink = link }
            }
            .task(id: scenePhase) {
                if scenePhase == .background {
                    showScanner = false; pairing = nil; browserAddress = nil; scannedText = ""; requestedAction = nil; scanAfterWorkroom = false; connectLink = nil
                    scanFromWorkroom = false; rejectedScan = nil; rejectedLink = nil; openAfterWorkroom = nil
                    // A tap that was about to switch workspaces is routed again when the app is back in front.
                    if heldWorkroomTap == nil, let tap = tapAfterWorkroom { heldWorkroomTap = tap }
                    tapAfterWorkroom = nil
                    communityPhoneInvite = nil; pendingCommunityPhoneInvite = nil; workroomPhoneInvite = nil
                    workroom?.end(.background)
                    // Suspend, not disconnect. The socket goes and in-flight work is cancelled,
                    // but the session stays valid on the Mac and the token stays on this phone,
                    // so coming back does not need a new QR. Screen lock counts as background.
                    await model.suspend()
                    return
                }
                if scenePhase == .active {
                    // Taps arriving until the held one is routed below join it (`activePassRoutingPending`).
                    activePassRoutingPending = true
                    refreshPendingVocShares()
                    // A store whose wipe could not finish goes now, before any workspace page exists (a tap's page included).
                    if workroom == nil { WorkroomStoreWipe.purgePending() }
                    // A tap that came while the app was not in front (or during the wait above) goes before the saved workspace
                    // resumes: it may open the workspace that reaches its Mac instead of the one saved last. A plain notice for
                    // it moves into the workspace resumed below, whose cover clears this screen's notice as it appears.
                    activePassRoutingPending = false
                    var tapNotice: String?
                    if let held = heldWorkroomTap { heldWorkroomTap = nil; tapNotice = routeWorkroomTap(held) }
                    // Not while a scan or its confirmation is open: a camera permission prompt makes the scene
                    // inactive, and reopening the saved workspace here would cover the scan the user asked for. Not while a tap
                    // is switching workspaces either: the closing cover opens the one that reaches its Mac.
                    if workroom == nil, !workroomSwitchPending, !showScanner, pairing == nil, browserAddress == nil, connectLink == nil, linkAfterWorkroom == nil,
                       !showingPhoneBrowser, rejectedLink == nil, rejectedScan == nil, !screenRegistrationPending, let resumed = LANWorkroomSession.resumeSaved() {
                        workroom = resumed
                        if let tapNotice { resumed.showWorkroomTapNotice(tapNotice) }
                    }
                    // A restored WK workspace is the sole connection owner (also the one a switching tap is about to open).
                    if workroom == nil, !workroomSwitchPending { await model.resume() }
                    return
                }
            }
            .onChange(of: ScreenPushCenter.shared.liveReport?.report) { _, report in
                if report != nil { resumeIfIdle() }
            }
            // A tapped Workroom notice: this view alone takes it, once, and routes it (`routeWorkroomTap`).
            .onChange(of: ScreenPushCenter.shared.workroomTapID, initial: true) { _, id in
                guard id != nil, let tap = ScreenPushCenter.shared.takeWorkroomTap() else { return }
                // The `.active` pass is still waiting before its routing: that routing takes this tap (a newer one replaces).
                if activePassRoutingPending { heldWorkroomTap = tap; return }
                routeWorkroomTap(tap)
            }
        }
    }

    @ViewBuilder private func projectSections(_ snapshot: RemoteSnapshot) -> some View {
        Section {
            Label(snapshot.hostName, systemImage: "desktopcomputer")
            Text("같은 Wi-Fi · 프로젝트 \(snapshot.projectCount)개").foregroundStyle(.secondary)
            if let checked = model.checkedAt { Text("마지막 확인 \(checked.formatted(date: .omitted, time: .standard))").font(.caption).foregroundStyle(.secondary) }
            Button("연결 해제", role: .destructive) {
                let origin = model.resumableOrigin
                Task {
                    await model.disconnect()
                    // The workroom keeps its own durable store for this Mac; ending
                    // on purpose has to clear that too, or the next connection would
                    // silently resume a session the user just ended.
                    if let origin { await LANWorkroomSession.forget(origin: origin) }
                }
            }
            Button("QR 스캔", systemImage: "qrcode.viewfinder") { showScanner = true }
            Text("워크룸은 새 QR이 필요합니다. Mac에서 QR 새로 만들기를 누른 뒤 스캔하세요. 프로젝트 전용 연결의 QR은 재사용할 수 없습니다.").font(.caption).foregroundStyle(.secondary)
        }
        Section("프로젝트") {
            ForEach(snapshot.projects) { project in
                VStack(alignment: .leading, spacing: 10) {
                    Label(project.name, systemImage: project.kind == "worktree" ? "arrow.triangle.branch" : "folder")
                        .font(.headline)
                    Text([project.statusLabel, project.branch, project.port.map { "포트 \($0)" }].compactMap { $0 }.joined(separator: " · "))
                        .font(.subheadline).foregroundStyle(.secondary)
                    if let alias = project.alias { Text(alias).font(.subheadline).foregroundStyle(.secondary) }
                    HStack {
                        ForEach(project.availableActions, id: \.rawValue) { action in
                            Button(action.label) { requestedAction = RequestedAction(action: action, project: project) }
                                .buttonStyle(.bordered).disabled(model.busy)
                        }
                    }
                }.padding(.vertical, 6)
            }
            if snapshot.nextPage != nil {
                Button("더 보기") { Task { await model.refresh(loadMore: true) } }.disabled(model.busy)
            }
            if snapshot.projects.isEmpty { Text("Mac에 표시할 프로젝트가 없습니다.").foregroundStyle(.secondary) }
        }
    }

    /// A useful first-run home also appears when no personal workspace has been configured yet.
    /// Installation and connection are separate states; never present an empty portal while waiting for a QR.
    private var welcomeSection: some View {
        Section {
            VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 12) {
                    Image(systemName: "square.stack.3d.up.fill").font(.largeTitle).foregroundStyle(.tint)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("AgentsToZ Mobile").font(.title2.bold())
                        Text("Mac과 AI 작업을 이 기기에서").font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                Text("Mac의 「Mac 연결」 QR을 포함해 아젠투지 QR은 어느 것이든 「QR 스캔」 하나로 찍으면 됩니다. 연결한 작업 공간은 다음 실행에도 열립니다.")
                    .font(.subheadline)
                Button { showScanner = true } label: {
                    Label("QR 스캔", systemImage: "qrcode.viewfinder")
                        .frame(maxWidth: .infinity).padding(.vertical, 5)
                }
                .buttonStyle(.borderedProminent).accessibilityIdentifier("startConnectionQR")
                // First-launch actions: a 44 pt target each, not the 21 pt text line (device lane 2026-12-21).
                Button {
                    if let link = parseConnectLink(UIPasteboard.general.string ?? "") { connectLink = link }
                    else { showConnectionOptions = true }
                } label: {
                    Label("폰 연결 링크 붙여넣기", systemImage: "link").frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(.borderless).accessibilityIdentifier("pasteConnectLink")
                Button { showConnectionOptions.toggle() } label: {
                    Label("포털 주소 · 다른 연결 방법", systemImage: "slider.horizontal.3").frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("showConnectionOptions")
                if !PortalSchemeHandler.isAvailable {
                    Label("작업 화면 파일이 없는 빌드입니다. 앱을 업데이트하거나 「포털 주소 · 다른 연결 방법」에서 개인 포털 주소로 연결해 주세요.", systemImage: "exclamationmark.triangle")
                        .font(.subheadline).foregroundStyle(.orange).accessibilityIdentifier("missingBundledPortal")
                }
            }
            .padding(.vertical, 12)
        }
        .listRowBackground(Color.accentColor.opacity(0.07))
    }

    @ViewBuilder private var onboardingSections: some View {
        // After 「돌아가기」 or a scan the app could not use, the saved workspace is still here: say so and open it.
        // Before this, only an app switch or a relaunch brought it back, and a bundled-portal user has no address to type.
        let saved = LANWorkroomSession.savedWorkspaces
        if workroom == nil, let target = saved.resumeTarget {
            Section {
                savedWorkspaceButton(target).accessibilityIdentifier("openSavedWorkspace")
                ForEach(Array(saved.alternatives(to: target).enumerated()), id: \.offset) { _, other in
                    savedWorkspaceButton(other).accessibilityIdentifier("openOtherSavedWorkspace")
                }
                Button("다른 작업 공간 연결", systemImage: "link") { showConnectionOptions.toggle() }
                    .accessibilityIdentifier("showConnectionOptions")
            } header: {
                Text("저장된 작업 공간")
            } footer: {
                Text("최근 작업 공간으로 돌아갑니다. 워크룸은 해당 공간에서 승인한 Mac 연결을 사용합니다.")
            }
        }
        if showConnectionOptions {
        Section {
            TextField("https://내-개인-포털.example", text: $scannedText).accessibilityIdentifier("connectionAddress")
                .id("connectionAddress")
                .keyboardType(.URL)
                .textContentType(.URL)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .onChange(of: scannedText) { _, value in if value.utf8.count > 4096 { scannedText = ""; model.notice = "연결 주소가 너무 깁니다." } }
            Button("작업 공간 열기") { review(scannedText, addressField: true) }.disabled(scannedText.isEmpty || model.busy).accessibilityIdentifier("reviewConnectionAddress")
            if let notice = model.notice {
                Text(notice).font(.subheadline).foregroundStyle(.secondary).accessibilityIdentifier("connectionNotice")
            }
        } header: {
            Text("개인 포털로 시작")
        } footer: {
            Text("웹에서 사용하던 HTTPS 포털 주소를 입력하세요. 다음 실행부터 같은 작업 공간으로 돌아옵니다.")
        }
        Section("QR로 연결") {
            Button("QR 스캔", systemImage: "qrcode.viewfinder") { showScanner = true }.disabled(model.busy).accessibilityIdentifier("scanConnectionQR")
            Text("Mac의 아젠투지 QR은 어느 것이든 이 버튼 하나로 찍으면 됩니다. 앱이 QR 종류를 알아보고 맞는 연결로 엽니다.").font(.subheadline).foregroundStyle(.secondary)
            Button("폰 연결 링크 붙여넣기", systemImage: "link") {
                if let link = parseConnectLink(UIPasteboard.general.string ?? "") { connectLink = link }
            }.disabled(model.busy).accessibilityIdentifier("pasteConnectLinkAdvanced")
            Text("Mac 앞이 아닐 때: Mac의 원격제어 창에서 복사한 「폰 연결 링크」를 카카오톡 「나와의 채팅」 등으로 받아 누르거나 복사해 여기에 붙여 넣으세요. 로그인하면 프로젝트 현황·북마크·기록을 볼 수 있습니다. Mac 제어는 나중에 Mac 앞에서 QR을 스캔하고 승인해야 합니다.").font(.subheadline).foregroundStyle(.secondary)
        }
        }

    }

    private func savedWorkspaceButton(_ workspace: SavedWorkspace) -> some View {
        let label = (workspace.openLabel, workspace.hostLabel)
        return Button {
            if workroom == nil, let session = LANWorkroomSession.open(workspace) { workroom = session }
            else { model.notice = "이 작업 공간을 열 수 없습니다. QR을 다시 스캔하세요." }
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                Label(label.0, systemImage: workspace.isLAN ? "wifi" : "square.grid.2x2")
                Text(label.1).font(.caption).foregroundStyle(.secondary)
            }
        }.disabled(model.busy)
    }

    private var appInfoSection: some View {
        let info = Bundle.main.infoDictionary ?? [:]
        let version = info["CFBundleShortVersionString"] as? String ?? "?"
        let build = info["CFBundleVersion"] as? String ?? "?"
        let channel = info["AgentsToZReleaseChannel"] as? String ?? "unknown"
        let commit = info["AgentsToZSourceCommit"] as? String ?? "unknown"
        let source = commit.count >= 8 ? String(commit.prefix(8)) : commit
        return Section("앱 정보") {
            LabeledContent("버전", value: "\(version) (\(build))")
            LabeledContent("빌드", value: "\(channel) · \(source)")
        }
    }

    /// Pull to refresh reloads what this screen shows. It used to reload only the same-Wi-Fi project list, which nothing
    /// in the app opens any more (`RemoteModel.refresh` returns at once without that list): the spinner came and went and
    /// no row changed. Now the QR-registered Macs are read again from this device (one registered or removed in the
    /// workspace's 「Mac 화면」), and a phone that is in a community asks for its Macs again, under the same condition as the
    /// list's own polling (`MobileScreenCommunity.resume`). The spinner stays until that answer.
    private func refreshHome() async {
        if model.snapshot != nil { await model.refresh() }
        // Not under a registration this screen is in the middle of: its sheet belongs to the section.
        if !screenRegistrationPending { screenMacsReload &+= 1 }
        let community = MobileScreenCommunity.shared
        guard ScreenCommunityAuthority.configured != nil, !community.busy, !community.unified.busy,
              let saved = try? MobileCommunityStore.read(),
              saved.enrollment?.automaticRefreshInterval() != nil || community.unified.hasEnrollmentPlan else { return }
        await community.refresh()
    }

    private func refreshPendingVocShares() {
        guard let outbox = VocShareOutbox.shared() else { pendingVocShares = 0; return }
        Task {
            let count = await Task.detached(priority: .utility) { outbox.pending().count }.value
            pendingVocShares = count
        }
    }

    /// Step ① only: validate a 「폰 연결 링크」 (also found inside a pasted chat message).
    /// `source`: `.opened` for a link tapped outside the app (`onOpenURL`); the person pasted nothing then.
    private func parseConnectLink(_ text: String, source: ConnectionInputGuidance.ConnectLinkSource = .pasted) -> PhoneConnectLink? {
        guard let raw = PhoneConnectLink.extract(from: text) else {
            model.notice = ConnectionInputGuidance.connectLinkMissing(from: source)
            return nil
        }
        guard let link = try? PhoneConnectLink(link: raw), link.bundledPortal != nil else {
            model.notice = ConnectionInputGuidance.connectLinkUnusable
            return nil
        }
        guard PortalSchemeHandler.isAvailable else {
            model.notice = "이 앱 빌드에는 내장 포털이 없어 연결 링크를 사용할 수 없습니다. Mac의 인터넷 연결 QR을 스캔하세요."
            return nil
        }
        return link
    }

    /// Names the Supabase host and the Mac: a link from someone else could point this phone at their
    /// project, where whatever is saved would go to them.
    private func connectLinkMessage(_ link: PhoneConnectLink) -> String {
        var lines = ["Supabase 프로젝트: \(link.supabaseHost)", "Mac: \(link.hostName)", "포털: \(link.portalHost)",
                     "본인이 자기 Mac에서 복사한 링크인지 확인하세요. 다른 사람의 링크라면 그 사람의 프로젝트에 로그인·저장하게 됩니다.",
                     "이 링크는 데이터 연결만 합니다. Mac 제어는 Mac 앞에서 QR을 스캔하고 6자리 코드를 승인해야 합니다."]
        if let saved = LANWorkroomSession.savedBundledConfig, saved.supabaseUrl != link.supabaseUrl {
            lines.append("지금 사용 중인 연결(\(saved.supabaseUrl.dropFirst("https://".count)))을 이 링크로 바꿉니다.")
        }
        return lines.joined(separator: "\n")
    }

    /// Step ④ of the contract: when a QR names another Supabase project than the one a link set up,
    /// the QR wins — say so before connecting.
    private func qrReplacesLinkNotice(_ address: InternetWorkroomAddress?) -> String {
        guard let next = address?.bundledPortal, let saved = LANWorkroomSession.savedBundledConfig,
              saved.supabaseUrl != next.supabaseUrl else { return "" }
        return "\n\n이 QR의 Supabase 프로젝트(\(next.supabaseUrl.dropFirst("https://".count)))가 링크로 연결한 프로젝트(\(saved.supabaseUrl.dropFirst("https://".count)))와 다릅니다. QR의 설정으로 바꾸며, 이 프로젝트에 다시 로그인해야 할 수 있습니다."
    }

    private func apply(_ link: PhoneConnectLink) {
        connectLink = nil
        Task {
            await model.disconnect()
            guard scenePhase == .active else { return }
            if let session = LANWorkroomSession(linked: link) { workroom = session }
            else { model.notice = "이 앱 빌드에서는 연결 링크를 열 수 없습니다." }
        }
    }

    /// 「워크룸」 on a Mac row of this screen: the saved bundled portal opens, and once it listed its Macs it opens that one's
    /// Screen-registered Workroom (Face ID is asked there, by `open`).
    private func openScreenWorkroom(macFp: String) {
        guard workroom == nil, !workroomSwitchPending, let config = LANWorkroomSession.savedBundledConfig,
              let session = LANWorkroomSession.open(.bundled(config)) else {
            model.notice = "워크룸을 열지 못했습니다. 잠시 후 다시 눌러 주세요."
            return
        }
        session.requestScreenWorkroom(macFp: macFp)
        workroom = session
    }

    /// Cancelling a link, a scan or its confirmation must not strand the phone on the home screen when it
    /// was already connected.
    private func resumeIfIdle() {
        if workroom == nil, !workroomSwitchPending, scenePhase == .active, !showScanner, pairing == nil, browserAddress == nil, connectLink == nil, rejectedLink == nil, rejectedScan == nil,
           !showingPhoneBrowser, !screenRegistrationPending, let resumed = LANWorkroomSession.resumeSaved() { workroom = resumed }
    }

    /// A tapped Workroom notice, routed once (`WorkroomPushRoute`): to the open workspace or the saved one whose page proved
    /// it reaches that Mac (that page opens the session only after it read the Mac's identity again), else the plain notice.
    /// A loaded page is never closed for a tap. Returns the notice when it went to this screen.
    @discardableResult
    private func routeWorkroomTap(_ tap: TappedWorkroomActivity) -> String? {
        guard !tap.core.isExpired(at: Date()) else { return nil }
        let saved = LANWorkroomSession.savedWorkspaces
        if let scope = tap.publicWorkspaceScope {
            guard let bundled = saved.bundled, LANWorkroomSession.currentPublicWorkroomPushScope(for: bundled) == scope else { return nil }
        }
        let bindings = WorkroomPushBindings(store: UserDefaults.standard)
        let push = ScreenPushCenter.shared
        let registeredWorkspace = saved.bundled.flatMap { bundled -> SavedWorkspace? in
            if tap.publicWorkspaceKey != nil { return bundled }
            let registered = ScreenMacStore.load().contains { mac in
                mac.id == tap.core.mac && mac.communityID == nil && mac.deviceID != nil &&
                    push.subscribed.contains(mac.pushKey) && !push.stale.contains(mac.pushKey)
            }
            return registered ? bundled : nil
        }
        let decision = WorkroomPushRoute.decide(
            mac: tap.core.mac, sceneActive: scenePhase == .active,
            open: workroom.map { WorkroomPushRoute.OpenWorkspace(workspace: $0.workspace, hasLoadedDocument: $0.hasLoadedDocument,
                                                                  opensWithOneUseLink: $0.opensWithOneUseLink) },
            blockingUI: workroomTapBlockingUI,
            candidates: WorkroomPushRoute.candidates(resumeTarget: saved.resumeTarget, bundled: saved.bundled, web: saved.web),
            registeredScreenWorkspace: registeredWorkspace, publicWorkspaceKey: tap.publicWorkspaceKey,
            isBound: { bindings.isBound(mac: $0, workspace: $1) })
        switch decision {
        case .hold:
            heldWorkroomTap = tap
        case .deliverToOpen:
            workroom?.deliverWorkroomTap(tap)
        case .switchTo(let other):
            // The open page never loaded: close it and open the workspace that reaches that Mac (onDismiss delivers the tap).
            workroom?.end(.disconnected); openAfterWorkroom = other; tapAfterWorkroom = tap; workroom = nil
        case .noticeInOpen:
            workroom?.showWorkroomTapNotice(tap.notice)
        case .open(let target):
            if let opened = LANWorkroomSession.open(target) {
                workroom = opened
                opened.deliverWorkroomTap(tap)
            } else {
                model.notice = tap.notice
                return tap.notice
            }
        case .noticeOnHome:
            model.notice = tap.notice
            return tap.notice
        }
        return nil
    }

    /// The closing cover is about to open another workspace (a saved one chosen from a failed page, or the one a tap switches
    /// to): nothing resumes a different one in between, which onDismiss would then replace without ending it.
    private var workroomSwitchPending: Bool { openAfterWorkroom != nil || tapAfterWorkroom != nil }

    /// Something on this screen the person is in the middle of: a tap does not open a workspace over it.
    private var workroomTapBlockingUI: Bool {
        showScanner || pairing != nil || browserAddress != nil || connectLink != nil || linkAfterWorkroom != nil
            || showingPhoneBrowser || rejectedLink != nil || rejectedScan != nil || screenRegistrationPending
    }

    /// A Mac-screen registration QR is on its way to 「Mac 화면」 or its sheet is up.
    private var screenRegistrationPending: Bool {
        screenInvite != nil || pendingScreenInvite != nil || screenRegistrationOpen || communityPhoneInvite != nil || pendingCommunityPhoneInvite != nil
    }

    /// A link this app was opened with that it cannot use (`model.notice` holds why). It is said where the person is looking:
    /// inside the open workspace, or in an alert on this screen that holds the saved workspace back until it is answered.
    /// Before, the reason went only to this screen's notice, under the workspace: the app came forward with nothing changed,
    /// and the stale line showed up later (or the resuming workspace cleared it unread).
    private func rejectOpenedLink() {
        guard let reason = model.notice else { return }
        if let session = workroom {
            model.notice = nil
            session.openedLinkIssue = reason
        } else {
            rejectedLink = reason
        }
    }

    /// `opened`: the link came from outside the app (`onOpenURL`), not from this screen's scanner or address field.
    private func reviewPhoneInvite(_ text: String, opened: Bool = false) {
        do {
            guard let invite = try CommunityPhoneInvite.read(text), let authority = ScreenCommunityAuthority.configured else { throw ScreenCommunityError.notConfigured }
            _ = try invite.verify(authority: authority)
            if showScanner || scanDelivered {
                pendingCommunityPhoneInvite = invite; scanDelivered = true; showScanner = false
            } else if workroom != nil {
                workroomPhoneInvite = invite
            } else {
                communityPhoneInvite = invite
            }
        } catch {
            model.notice = MobileScreenCommunity.describePhoneInvite(error)
            if opened { rejectOpenedLink() }
        }
    }

    /// The iPhone Camera read the Mac's registration QR and opened this app with it. Like a QR scanned in the app it
    /// lands on the registration, where the person checks the Mac's name and taps 「이 기기 등록」; nothing reaches the
    /// Mac before that. The text is read by the same strict parser (`deviceRegistrationText`) wherever it lands.
    private func openScreenRegistration(_ text: String) {
        if workroom != nil {
            workroomScreenInvite = text
        } else if showScanner {
            // The workspace scanner is still up: hand the QR over once it has gone, as a scanned one is.
            scanDelivered = true; pendingScreenInvite = text; showScanner = false
        } else {
            model.notice = nil
            screenInvite = text
        }
    }

    private func review(_ value: String, addressField: Bool = false) {
        model.notice = nil
        scannedText = ""
        if value.lowercased().hasPrefix("agentstoz://community-phone") { return reviewPhoneInvite(value) }
        if value.hasPrefix(RegistrationInvite.prefix) {
            // From the scanner sheet (`scanDelivered`) wait for it to finish closing; typed text has no sheet to wait for.
            if scanDelivered { pendingScreenInvite = value } else { screenInvite = value }
            return
        }
        if value.contains(PhoneConnectLink.prefix) {
            if let link = parseConnectLink(value) { connectLink = link }
            return
        }
        do {
            if value.hasPrefix("https:") {
                browserAddress = try addressField ? InternetWorkroomAddress(portalInput: value) : InternetWorkroomAddress(scanned: value)
            }
            else { pairing = try LANPairing(scanned: value) }
        }
        catch {
            model.notice = ConnectionInputGuidance.failure(addressField: addressField,
                httpsInput: value.hasPrefix("https:"), fallback: (error as? RemoteFailure)?.errorDescription)
        }
    }
}
