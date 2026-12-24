import ScreenControlCore
import AgentsToZCore
import SwiftUI

/// 「Mac 화면」 on the home screen: the Macs this device registered, each opening its screen after Face ID, and
/// registering another from the QR AgentsToZ Screen shows. `scannedInvite` carries a registration QR the home
/// screen's own scanner read, or that the iPhone Camera opened the app with (`RegistrationInvite.scheme`).
struct ScreenMacsSection: View {
    /// The row the presentations hang off; the home screen scrolls to it so a handed-over QR reaches a live row.
    static let registerRowID = "registerScreenMac"
    /// Where a Mac shows its registration QR (AgentsToZ Screen's menu bar icon, first level since 2026-12-21; enabled while
    /// 원격 허용 is on).
    /// Every phone sentence that sends the person to that QR says this; the old name was a control no Mac has (2026-11-09).
    static let macQRPlace = ScreenCommunityRefusal.macQRPlace(qrAction: CommunityApprovalGuide.qrAction)
    /// What a scanner says while the QR in view is one this phone cannot register with (a Mac controller's, or not a
    /// Screen QR): this section's scanner and the home screen's, which hands Screen QRs over to this section.
    static let scanRejectedHint = "이 QR로는 등록할 수 없습니다. Mac \(macQRPlace)로 띄운 QR을 비춰 주세요."
    /// Why the community Macs are not in the list: they are listed only while a use session is open (2026-11-18).
    static let communityMacsNeedUse = "Face ID로 확인하면 커뮤니티 Mac 목록이 열립니다. QR로 등록한 Mac은 목록에 남습니다."
    /// A build without the Workroom push relay (development/UI-test builds): plain words, no 「중계·배포본」, no 「iPhone」 on an
    /// iPad, and no 「이 Mac」 where no Mac is in view (device lane 2026-12-21).
    static let workroomAlertsUnsupported = "이 버전의 앱은 워크룸 알림을 받을 수 없습니다. 알림이 필요하면 알림을 지원하는 AgentsToZ 정식 앱으로 업데이트하세요. 워크룸은 알림 없이도 작업 공간에서 그대로 열 수 있습니다."
    static let routeCaption = "QR로만 등록한 Mac에 씁니다. Mac마다 바꾸려면 그 줄의 ⋯ › 「연결 경로」에서 고르세요."
    static let qrCaption = "Mac \(macQRPlace)로 띄운 QR을 「QR 스캔」으로 찍으세요. 목록에서 지워도 Mac 쪽 등록은 남습니다."
    static let noMacYet = "아직 이 기기에서 열 수 있는 Mac이 없습니다. Mac에서 원격 허용을 켠 뒤 \(macQRPlace)로 QR을 띄우고, 아래 「QR 스캔」으로 찍으면 목록에 바로 생깁니다."
    @Binding var scannedInvite: String?
    /// Whether this section's registration sheet (scanner or registration) is up, for the home screen not to cover it
    /// with the saved workspace when the app comes back to the front.
    var registrationOpen: Binding<Bool> = .constant(false)
    /// Any other AgentsToZ QR read by this section's scanner (community invite, phone link, workspace QR). The home screen
    /// passes its own review, so the phone has one 「QR 스캔」 that takes every QR (2026-11-18). Nil keeps registration only.
    var otherQR: ((String) -> Void)? = nil
    /// The Mac a workspace page named after that Mac brought an AI session's window forward (`external-sessions.viewer`).
    var initialViewerFingerprint: String? = nil
    /// The 「Mac 화면」 header labels this section among the home screen's others; the Workroom's 「Mac 화면」 sheet already
    /// says it in its title and passes false, so the words are not drawn twice (phone wave 2, 2026-12-07).
    var showsHeader = true
    /// That Mac while the list keeps looking for it (`ScreenViewerHandoff`): taken once per presentation, spent when it
    /// opens, when the list cannot name one row, or when the person opens a Mac themselves.
    @State private var pendingViewer: String?
    @State private var armedViewer = false
    @State private var viewerStep: ScreenViewerHandoff.Step?
    @State private var macs = ScreenMacStore.load()
    @State private var community = MobileScreenCommunity.shared
    private var availableMacs: [SavedScreenMac] { ScreenViewerDirectory(registered: macs, community: community).pairedRows }
    /// One sheet for the whole registration: the scanner turns into the registration in place. Closing the scanner
    /// and presenting the registration as a second sheet lost the second one — iOS ignores a presentation while
    /// another sheet is still going away — so a scan only closed the scanner (2026-10-25, iPad mini).
    @Environment(\.scenePhase) private var scenePhase
    @State private var showWorkroomAlerts = false
    @State private var notificationPermissionDenied = false
    @State private var subscribingMac: String?
    @State private var alertResult: (key: String, message: String)?
    @State private var actionsOpen = false
    @State private var openingRemoteWork = false
    @State private var registering = false
    @State private var invite: RegistrationInvite?
    /// The open registration has started (key, App Attest, the Mac's answer) and not yet ended.
    @State private var registrationBusy = false
    @State private var viewing: SavedScreenMac?
    @State private var commonViewing: MobileCommunityScreenTarget?
    /// How `commonViewing` opens: its QR registration first (a tap), or the community route only (「Cloudflare로 열기」).
    @State private var commonNearbyFirst = true
    @AppStorage("screenControl.connectionRoute") private var legacyConnectionRoute = ScreenConnectionRoute.automatic
    @State private var notice: String?
    @State private var useStartNotice: String?
    @State private var deleting: [SavedScreenMac] = []
    @State private var privateNetworkSetup: SavedScreenMac?
    // Local display names are separate from the signed community directory and the pinned Mac identity.
    @AppStorage("screenControl.macDisplayNames") private var displayNamesJSON = "{}"
    @State private var renaming: ScreenMacRenameTarget?
    @State private var remoteStop: ScreenRemoteStopRequest? // push hook: remote stop (ScreenRemoteStopMenu.swift)
    /// Set where the bundled portal can open a Mac's Screen-registered Workroom (design §4.5); nil hides 「워크룸」.
    @Environment(\.openScreenWorkroom) private var openScreenWorkroom

    var body: some View {
        Section {
            if pendingViewer != nil, let step = viewerStep, let text = ScreenViewerHandoff.pendingText(step) {
                HStack(spacing: 8) {
                    if step == .wait { ProgressView() }
                    Text(text).font(.subheadline).foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("screenViewerHandoffPending")
            }
            // The sheet's order (2026-12-17, owner: 「중복·불필요 항목을 없애고 단순하게」 — before/after tree in
            // docs/claude/remote-control.md): the Macs, one row each with 「화면 보기」 and 「워크룸」 named; the next step; 「QR
            // 스캔」; remote stop (never folded); alerts; then 「더 보기」 for what most people never touch.
            // One row per Mac: a Mac this phone registered by QR that is also a community Mac (same fingerprint) is drawn once,
            // as its community row, and that row keeps the QR registration's 「알림 받기」 (2026-11-08).
            ForEach(community.unified.screenTargets) { target in
                let qr = qrMac(for: target)
                let namedMac = qr ?? target.mac
                HStack {
                    Button { commonNearbyFirst = true; commonViewing = target } label: {
                        macLabel(displayName(for: namedMac), ScreenRowRoute.rowDetail(community: true, qr: qr != nil, alertsOff: qr.map(alertsOff) == true))
                    }.accessibilityIdentifier("openCommonScreen")
                    Spacer()
                    viewButton(displayName(for: namedMac)) { commonNearbyFirst = true; commonViewing = target }
                    if let qr { workroomButton(qr) }
                    rowMenu(for: namedMac, alertsFor: qr, connectionSettings: false,
                            openCommunityOnly: qr == nil ? nil : { commonNearbyFirst = false; commonViewing = target })
                }.buttonStyle(.borderless)
            }
            ForEach(availableMacs) { mac in
                HStack {
                    Button { viewing = mac } label: {
                        macLabel(displayName(for: mac), ScreenRowRoute.rowDetail(community: mac.communityID != nil, qr: mac.communityID == nil, alertsOff: alertsOff(mac)))
                    }
                    Spacer()
                    viewButton(displayName(for: mac)) { viewing = mac }
                    workroomButton(mac)
                    rowMenu(for: mac, alertsFor: mac.communityID == nil ? mac : nil, connectionSettings: true)
                }.buttonStyle(.borderless)
            }
            .onDelete { offsets in
                let selected = offsets.map { availableMacs[$0] }
                let directIDs = Set(selected.filter { $0.communityID == nil }.map(\.id))
                deleting = macs.filter { $0.communityID == nil && directIDs.contains($0.id) }
                if selected.contains(where: { $0.communityID != nil }) { notice = "커뮤니티 기기의 접근 권한은 관리 기기에서 등록을 해제해 주세요." }
            }
            // The next step. An approved phone that has not started its use sees no community Mac until it does, so the one
            // start sits right under the rows (it was in the community block, under the explanations).
            if community.unified.authorization != nil, !community.unified.useSession.isUsable {
                Button(MobileScreenCommunity.startUseAction, systemImage: "person.badge.key") {
                    useStartNotice = nil
                    Task { useStartNotice = await community.startUnifiedUse() }
                }
                    .disabled(community.busy || community.unified.busy)
                    .accessibilityIdentifier("screenStartCommunityUse")
                // 2026-11-18, iPhone 17 Pro: when the use session ended, the community Macs vanished from this list with nothing
                // saying why (they are listed only while a use session is open). Say it under the one button that brings them back.
                Text(Self.communityMacsNeedUse).font(.caption).foregroundStyle(.secondary)
                    .accessibilityIdentifier("screenCommunityMacsNeedUse")
                if let useStartNotice { Text(useStartNotice).font(.subheadline).accessibilityIdentifier("screenUseStartError") }
            }
            // 2026-11-08, iPhone 17 Pro: a phone with no Mac to open drew only explanations and controls, with nothing saying
            // what to do next. One sentence names the next step. It waits while the start above is the next step, and until a
            // phone that asked to join has had its first refresh answer (2026-11-09: it flashed for a registered phone).
            if community.unified.screenTargets.isEmpty && availableMacs.isEmpty && !community.busy && !community.unified.busy
                && ScreenRowRoute.saysNoMacYet(standing) && !showWorkroomAlerts {
                Text(Self.noMacYet).font(.subheadline).foregroundStyle(.secondary)
                    .accessibilityIdentifier("noScreenMacYet")
            }
            ScreenCommunityApprovalEntry()
            // The presentations hang off this one row, which is always there: modifiers on a List section reach
            // each of its rows, and several rows bound to the same sheet state fight over presenting it.
            Button("QR 스캔", systemImage: "qrcode.viewfinder") {
                invite = nil
                notice = nil
                presentRegistration(true)
            }
            .accessibilityIdentifier("registerScreenMac")
            .id(Self.registerRowID)
            .sheet(isPresented: $registering, onDismiss: {
                invite = nil; registrationBusy = false; registrationOpen.wrappedValue = false
            }) {
                if let invite {
                    // A new QR starts a new registration: without the identity the sheet kept the last one's state
                    // (a failed or finished registration) under the new invitation.
                    ScreenRegistrationSheet(invite: invite, busy: $registrationBusy) { saved in
                        macs = try ScreenMacStore.register(saved)
                    }
                    .id(invite.code.id)
                } else {
                    QRScannerSheet(accepts: { text in
                                       if otherQR != nil, !text.hasPrefix(RegistrationInvite.prefix) { return true }
                                       return (try? RegistrationInvite(deviceRegistrationText: text)) != nil },
                                   rejectedHint: Self.scanRejectedHint) { text in
                        if let otherQR, !text.hasPrefix(RegistrationInvite.prefix) {
                            // Not a registration: the home screen's review takes it once this sheet has gone.
                            registering = false; otherQR(text); return
                        }
                        open(text)
                    }
                }
            }
            .confirmationDialog("이 기기의 Mac 목록에서 지울까요?", isPresented: Binding(
                get: { !deleting.isEmpty }, set: { if !$0 { deleting = [] } }
            ), titleVisibility: .visible) {
                Button("이 기기 목록에서만 지우기", role: .destructive) { removeFromThisDevice() }
                Button("취소", role: .cancel) { deleting = [] }
            } message: {
                Text("Mac의 등록 권한은 남습니다. 연결 권한도 지우려면 Mac의 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 이 기기의 「등록 해지」를 누르세요.")
            }
            .sheet(item: $privateNetworkSetup) { mac in
                ScreenPrivateNetworkSettings(mac: mac) { route in
                    if mac.communityID != nil { try community.saveRoute(for: mac, route: route); return }
                    var latest = try ScreenMacStore.loadForUpdate()
                    guard let index = latest.firstIndex(of: mac) else { throw RegistrationError.malformed }
                    latest[index].privateNetwork = route
                    try ScreenMacStore.save(latest)
                    macs = latest
                }
            }
            .sheet(item: $renaming) { target in
                ScreenMacRenameSheet(target: target) { name in
                    displayNamesJSON = try ScreenMacDisplayNames.updating(json: displayNamesJSON, id: target.id, name: name)
                }
            }
            .fullScreenCover(item: $commonViewing) { target in
                let qr = qrMac(for: target)
                ScreenViewerReopening { reopen in
                    ScreenViewerView(mac: displayMac(target.mac, namedLike: qr), route: .automatic, communityTarget: target.peer, qrMac: qr.map { displayMac($0) },
                                     nearbyFirst: commonNearbyFirst, reopen: reopen)
                }
            }
            .fullScreenCover(item: $viewing) { mac in
                ScreenViewerReopening { reopen in
                    ScreenViewerView(mac: displayMac(mac), route: route(for: mac), reopen: reopen)
                }
            }
            .onChange(of: community.macs.map(\.id)) { _, ids in
                if let current = viewing, current.communityID != nil, !ids.contains(current.id) { viewing = nil }
                openInitialViewer()
            }
            .onChange(of: community.unified.screenTargets.map(\.id)) { _, ids in
                if let current = commonViewing, !ids.contains(current.id) { commonViewing = nil }
                openInitialViewer()
            }
            // The page's Mac is looked for again whenever the list or this phone's standing changes: a community list that
            // was still loading, or one that appears after 「한 번 인증하고 사용 시작」, opens it then.
            .onChange(of: macs.map(\.id)) { _, _ in openInitialViewer() }
            .onChange(of: community.busy || community.unified.busy) { _, _ in openInitialViewer() }
            .onChange(of: standing) { _, _ in openInitialViewer() }
            .onChange(of: registering) { _, _ in openInitialViewer() }
            .onChange(of: actionsOpen) { _, _ in openInitialViewer() }
            // A Mac the person opened themselves spends the page's hint: it never opens over or after that choice.
            .onChange(of: viewing?.id) { _, id in if id != nil { pendingViewer = nil } }
            .onChange(of: commonViewing?.id) { _, id in if id != nil { pendingViewer = nil } }
            .screenRemoteStop($remoteStop) // push hook
            // The home screen and the workspace's 「Mac 화면」 sheet each hold a copy; a Mac registered in one shows in the other.
            .onAppear {
                macs = ScreenMacStore.load { count in notice = "읽지 못한 Mac 연결 정보 \(count)건이 있습니다. 다른 등록은 유지했습니다. 해당 Mac만 다시 등록해 주세요." }
                if !armedViewer { armedViewer = true; pendingViewer = initialViewerFingerprint }
                openInitialViewer()
            }
            // `initial`: a QR handed over before this row existed (the list builds rows as they scroll into view) is
            // read when the row appears, not lost.
            .onChange(of: scannedInvite, initial: true) { _, text in
                guard let text else { return }
                scannedInvite = nil
                open(text)
            }
            if let notice { Text(notice).font(.subheadline).foregroundStyle(.secondary) }
            // Safety stays one tap from the sheet and is never folded: every Mac registered here by QR, including one drawn
            // as its community row, and the community Macs' stop.
            ScreenApprovalShortcuts(qrMacs: macs.filter { $0.communityID == nil }.map(displayMac), ask: { remoteStop = $0 }, notice: { notice = $0 })
            Group {
                if ScreenCommunityAuthority.configured != nil {
                    Button("원격 작업", systemImage: "sparkles.rectangle.stack") {
                        openingRemoteWork = true; registrationOpen.wrappedValue = true; actionsOpen = true
                    }.accessibilityIdentifier("screenRemoteWorkOpen")
                }
            }
            .sheet(isPresented:$actionsOpen,onDismiss:{ registrationOpen.wrappedValue = registering }) { CommunityActionsView(remoteWork: openingRemoteWork) }
            DisclosureGroup("워크룸 알림 설정", isExpanded: $showWorkroomAlerts) {
                if showWorkroomAlerts { workroomAlerts }
            }
            .task(id: showWorkroomAlerts && scenePhase == .active && (ScreenPushConfig.isEnabled || ScreenPushConfig.publicWorkroomEnabled)) {
                guard showWorkroomAlerts, scenePhase == .active,
                      ScreenPushConfig.isEnabled || ScreenPushConfig.publicWorkroomEnabled else { return }
                let denied = await ScreenPushCenter.shared.commonSafetyPermissionDenied()
                if !Task.isCancelled { notificationPermissionDenied = denied }
            }
            // Choices most people never make, each with at most one line. Nothing here stops anything: remote stop is above,
            // and each QR Mac's 「알림 받기」 is its row's ⋯.
            DisclosureGroup("더 보기") {
                // The community account: status, registration and its reviews.
                ScreenCommunityControls()
                if community.unified.canWatchScreens, !community.unified.screenTargets.isEmpty {
                    Button(CommunityApprovalGuide.commonAlertAction, systemImage: "bell") {
                        Task { await community.subscribe(); notice = community.message }
                    }.disabled(community.busy || community.unified.busy)
                }
                if ScreenCommunityAuthority.configured != nil {
                    Button("커뮤니티 기능 · Teams·CLI·브라우저",systemImage:"rectangle.connected.to.line.below") {
                        openingRemoteWork = false; registrationOpen.wrappedValue = true; actionsOpen = true
                    }
                    .accessibilityIdentifier("communityActionsOpen")
                }
                // The route only applies to Macs registered here by QR alone (community rows always connect automatically),
                // so a phone without such a Mac is not asked to choose one.
                if !availableMacs.isEmpty {
                    Picker("기본 화면 연결 경로", selection: $legacyConnectionRoute) {
                        Text("자동").tag(ScreenConnectionRoute.automatic)
                        Text("근거리").tag(ScreenConnectionRoute.nearby)
                        Text("자체 중계 서버").tag(ScreenConnectionRoute.internet)
                        Text("사설망 · Cloudflare").tag(ScreenConnectionRoute.privateNetwork)
                    }
                    .accessibilityIdentifier("screenConnectionRoute")
                    Text(Self.routeCaption).font(.caption).foregroundStyle(.secondary)
                }
                ScreenCommunityManagementEntry()
                Text(Self.qrCaption).font(.caption).foregroundStyle(.secondary)
            }
            // `.contain` keeps the group's own id without stamping it on every row inside, which hid
            // screenCommunityAvailabilityHelp, communityActionsOpen and screenConnectionRoute behind 「screenMacsAdvanced」.
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("screenMacsAdvanced")
        } header: {
            if showsHeader { Text("Mac 화면") }
        }
    }

    @ViewBuilder private var workroomAlerts: some View {
        if ScreenPushConfig.publicWorkroomEnabled {
            Text("승인한 Mac의 워크룸을 여세요. 「내 커뮤니티 등록 → 생체 인증으로 커뮤니티 사용 시작」에서 해당 Mac의 「워크룸 알림 받기 · Face ID」를 누르세요.")
                .accessibilityIdentifier("publicWorkroomAlertSetup")
            Text("Mac의 AgentsToZ 도크에서도 「워크룸 알림」을 켜세요.")
        } else if !ScreenPushConfig.isEnabled {
            Text(Self.workroomAlertsUnsupported)
                .accessibilityIdentifier("workroomAlertUnsupported")
        } else {
            let registrations = macs.filter { $0.communityID == nil }
            if registrations.isEmpty {
                Text("이 기기에 「QR 스캔」으로 등록한 Mac이 없습니다. 워크룸 전용 QR로 연결한 Mac은 그 작업 공간에서 계속 열 수 있습니다.")
                Text("알림을 처음 연결하려면 Mac \(Self.macQRPlace)에서 QR을 띄운 뒤 이 화면의 「QR 스캔」으로 찍으세요. 등록한 적이 있으면 기기 잠금을 풀고 「Mac 화면」을 다시 여세요.")
                    .accessibilityIdentifier("workroomAlertRegistrationHelp")
            } else {
                ForEach(registrations, id: \.pushKey) { mac in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(displayName(for: mac)).font(.headline)
                        if mac.pinned == nil || mac.deviceID == nil {
                            Text("이 Mac의 등록 키를 확인할 수 없습니다. 기기 잠금을 풀고 다시 여세요.")
                        } else {
                            let subscription = ScreenPushCenter.shared.subscriptionState(for: mac)
                            Text(subscription.detail)
                            if subscription != .stored {
                                Button(subscription.actionTitle(method: BiometricApproval.methodName)) {
                                    subscribingMac = mac.pushKey
                                    alertResult = nil
                                    Task {
                                        let message = await ScreenPushCenter.shared.subscribe(mac)
                                        alertResult = (mac.pushKey, message)
                                        subscribingMac = nil
                                    }
                                }
                                .buttonStyle(.bordered)
                                .disabled(subscribingMac != nil)
                                if let alertResult, alertResult.key == mac.pushKey { Text(alertResult.message).font(.caption) }
                            }
                        }
                    }
                }
                Text("Mac의 AgentsToZ 도크에서 「워크룸 알림」을 켜세요. 실제 알림을 눌러 해당 Mac의 세션이 열리는지 확인하세요.")
            }
        }
        if notificationPermissionDenied {
            Text("설정 앱 → 알림 → AgentsToZ에서 알림 표시를 허용하세요.")
        }
    }

    /// Where this phone stands in the community, from what has been read since launch (the viewer reads it the same way).
    private var standing: ScreenRowRoute.CommunityStanding {
        ScreenViewerDirectory(registered: macs, community: community).standing
    }

    /// 「워크룸」: this Mac's Workroom in the bundled portal, opened with Face ID there (a QR registration only; owner decision 13).
    @ViewBuilder private func workroomButton(_ mac: SavedScreenMac) -> some View {
        if let openScreenWorkroom, mac.communityID == nil {
            Button("워크룸") { openScreenWorkroom.open(mac.id) }
                .buttonStyle(.bordered).controlSize(.small)
                .accessibilityLabel("\(displayName(for: mac)) 워크룸 열기")
                .accessibilityIdentifier("screenMacWorkroom")
        }
    }

    private func displayName(for mac: SavedScreenMac) -> String {
        ScreenMacDisplayNames.displayName(json: displayNamesJSON, id: mac.id, fallback: mac.macName)
    }

    /// The Mac's name and its one short status line (`ScreenRowRoute.rowDetail`).
    private func macLabel(_ name: String, _ detail: String) -> some View {
        Label {
            VStack(alignment: .leading) {
                Text(name)
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
        } icon: { Image(systemName: "display") }
    }

    /// The row's primary action, named (2026-12-17): the name opens the same screen, but a person sees what the row does.
    private func viewButton(_ name: String, action: @escaping () -> Void) -> some View {
        Button("화면 보기", action: action)
            .buttonStyle(.borderedProminent).controlSize(.small)
            .accessibilityLabel("\(name) 화면 보기")
            .accessibilityIdentifier("screenMacView")
    }

    /// A Mac registered here by QR whose 「알림 받기」 is off (or needs turning on again): this phone does not watch it, so it
    /// takes no other device's internet (Cloudflare) connection on this phone's account.
    private func alertsOff(_ mac: SavedScreenMac) -> Bool {
        guard ScreenPushConfig.isEnabled, mac.communityID == nil else { return false }
        return ScreenPushCenter.shared.subscriptionState(for: mac) != .stored
    }

    private func openInitialViewer() {
        guard let fingerprint = pendingViewer, viewing == nil, commonViewing == nil, !registering, !actionsOpen else { return }
        let lookup = ScreenViewerDirectory(registered: macs, community: community).lookup(fingerprint)
        viewerStep = lookup.step
        switch lookup.destination {
        case let .community(target, _):
            pendingViewer = nil
            commonNearbyFirst = true
            commonViewing = target
        case let .paired(mac):
            pendingViewer = nil
            viewing = mac
        case nil:
            if lookup.step == .giveUp {
                pendingViewer = nil
                notice = ScreenViewerHandoff.giveUpText
            }
        }
    }

    private func displayMac(_ mac: SavedScreenMac) -> SavedScreenMac {
        displayMac(mac, namedLike: nil)
    }

    private func displayMac(_ mac: SavedScreenMac, namedLike registration: SavedScreenMac?) -> SavedScreenMac {
        var copy = mac
        copy.macName = displayName(for: registration ?? mac)
        return copy
    }

    private func beginRename(_ mac: SavedScreenMac) {
        renaming = ScreenMacRenameTarget(id: mac.id, originalName: mac.macName, currentName: displayName(for: mac))
    }

    private func route(for mac: SavedScreenMac) -> ScreenConnectionRoute {
        mac.connectionRoute ?? legacyConnectionRoute
    }

    private func routeTitle(_ route: ScreenConnectionRoute) -> String {
        switch route {
        case .automatic: return "자동"
        case .nearby: return "근거리"
        case .internet: return "자체 중계 서버"
        case .privateNetwork: return "사설망 · Cloudflare"
        }
    }

    @ViewBuilder private func routeChoices(for mac: SavedScreenMac) -> some View {
        ForEach(ScreenConnectionRoute.allCases, id: \.self) { choice in
            Button {
                _ = saveRoute(choice, for: mac)
            } label: {
                if choice == route(for: mac) { Label(routeTitle(choice), systemImage: "checkmark") }
                else { Text(routeTitle(choice)) }
            }
            .disabled(!mac.supports(choice))
        }
    }

    private func saveRoute(_ route: ScreenConnectionRoute, for mac: SavedScreenMac) -> SavedScreenMac? {
        do {
            var latest = try ScreenMacStore.loadForUpdate()
            guard mac.communityID == nil, let index = latest.firstIndex(of: mac), latest[index].supports(route) else {
                macs = latest
                notice = "Mac 등록이나 경로 설정이 바뀌었습니다. 목록에서 다시 선택하세요."
                return nil
            }
            latest[index].connectionRoute = route
            try ScreenMacStore.save(latest)
            macs = latest
            notice = nil
            return latest[index]
        } catch {
            notice = "이 Mac의 연결 경로를 저장하지 못했습니다. 다시 시도해 주세요."
            return nil
        }
    }

    /// The QR registration of a community row's Mac, when this phone has one: the same fingerprint names the same Mac.
    private func qrMac(for target: MobileCommunityScreenTarget) -> SavedScreenMac? {
        ScreenViewerDirectory(registered: macs, community: community).nearbyRegistration(for: target)
    }

    /// The row's ⋯ — the one menu for a Mac (the long press that copied it went 2026-12-17): its QR registration's 「알림」 on or
    /// off, 이름 변경, the connection route (QR rows), a merged row's community-only open, and last one 「원격 차단…」 item.
    private func rowMenu(for mac: SavedScreenMac, alertsFor qrMac: SavedScreenMac?, connectionSettings: Bool,
                         openCommunityOnly: (() -> Void)? = nil) -> some View {
        Menu {
            if let qrMac { ScreenRemoteStopMenu(mac: displayMac(qrMac), ask: { remoteStop = $0 }, notice: { notice = $0 }, part: .alerts) }
            Button("이름 변경…", systemImage: "pencil") { beginRename(mac) }
            if connectionSettings {
                Menu("연결 경로", systemImage: "network") {
                    if mac.communityID == nil { routeChoices(for: mac) }
                    Button("사설망 연결 설정…", systemImage: "network.badge.shield.half.filled") { privateNetworkSetup = mac }
                }
                .accessibilityIdentifier("screenConnectionRoute")
            }
            // A merged row opens its QR registration first; this opens the community route alone.
            if let openCommunityOnly { Button(ScreenRowRoute.communityOnlyAction, systemImage: "cloud") { openCommunityOnly() } }
            // Remote stop one step from the row again (review 2026-12-17), as one item: its three stops keep the same
            // confirmation and Face ID as 「원격 차단」 above.
            if let qrMac, ScreenPushConfig.isEnabled {
                Menu("원격 차단…", systemImage: "hand.raised") {
                    ScreenRemoteStopMenu(mac: displayMac(qrMac), ask: { remoteStop = $0 }, notice: { notice = $0 }, part: .stops)
                }
                .accessibilityIdentifier("screenMacRemoteStop")
            }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel("\(displayName(for: mac)) 더 보기")
        .accessibilityIdentifier("screenMacMore")
    }

    private func removeFromThisDevice() {
        let removed = deleting
        let removedRows = Set(removed)
        do {
            // Read again: another screen may have registered a Mac since this list appeared.
            let remaining = try ScreenMacStore.loadForUpdate().filter { !removedRows.contains($0) }
            try ScreenMacStore.save(remaining)
            macs = remaining
            deleting = []
            notice = "이 기기 목록에서 지웠습니다. Mac의 등록 권한은 남아 있으니 필요하면 Mac에서 등록을 해지하세요."
            for mac in removed { Task { await ScreenPushCenter.shared.unsubscribe(mac) } }
        } catch {
            deleting = []
            notice = "목록을 저장하지 못해 지우지 않았습니다. 다시 시도해 주세요."
        }
    }

    /// From this section's scanner the open sheet turns into the registration; from the home screen's scanner (which
    /// hands the QR over only after its own sheet has gone) it opens the sheet straight on the registration.
    private func open(_ text: String) {
        let next: RegistrationInvite
        do { next = try RegistrationInvite(deviceRegistrationText: text) } catch {
            notice = Self.rejection(for: error)
            // The scanner gives way to the reason; a registration already on screen is not closed by a bad QR.
            if invite == nil { presentRegistration(false) }
            return
        }
        if registering, let current = invite {
            // The same QR again (scanned twice, or opened from the Camera while its registration is up) changes nothing.
            if current.code.id == next.code.id { return }
            // One under way (keys made, the Mac asked) is never dropped for another QR: its outcome is not known yet.
            if registrationBusy {
                notice = Self.busyNotice
                return
            }
        }
        invite = next
        notice = nil
        presentRegistration(true)
    }

    static let busyNotice = "등록이 진행 중이라 새 QR은 열지 않았습니다. 지금 등록을 마치거나 닫은 뒤 다시 찍어 주세요."

    private func presentRegistration(_ open: Bool) {
        registering = open
        // Told at once, not on the next update: the home screen decides on resuming its workspace in between.
        registrationOpen.wrappedValue = open
    }

    /// Why a QR handed to the device registration cannot be used, for every place that receives one.
    static func rejection(for error: Error) -> String {
        if case RegistrationError.wrongPurpose = error {
            return "Mac 컨트롤러 전용 QR은 이 화면에서 등록할 수 없습니다. Mac \(macQRPlace)로 띄운 QR을 사용해 주세요."
        }
        return "AgentsToZ Screen의 등록 QR이 아닙니다."
    }
}

private struct ScreenMacRenameTarget: Identifiable {
    let id: String
    let originalName: String
    let currentName: String
}

private struct ScreenMacRenameSheet: View {
    let target: ScreenMacRenameTarget
    let save: (String?) throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var problem: String?

    private var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var validName: Bool {
        ScreenMacDisplayNames.valid(name)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("이 기기에 표시할 이름") {
                    TextField("Mac 이름", text: $name)
                        .accessibilityIdentifier("screenMacRenameField")
                    Text("이 이름은 이 기기의 Mac 화면 목록과 화면 보기에 표시됩니다. 커뮤니티 기능의 Mac 선택에는 원래 이름이 표시되며 Mac의 이름과 등록 권한은 그대로 유지됩니다.")
                        .font(.caption).foregroundStyle(.secondary)
                    Text("원래 이름: \(target.originalName)").font(.caption).foregroundStyle(.secondary)
                    if !validName { Text("이름은 1~64자로 입력하고 줄바꿈은 제외해 주세요.").font(.caption).foregroundStyle(.secondary) }
                    Button("원래 이름으로 되돌리기") { update(nil) }
                }
                if let problem { Section { Text(problem).foregroundStyle(.red) } }
            }
            .navigationTitle("Mac 이름 변경")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("취소") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("저장") { update(trimmedName) }.disabled(!validName) }
            }
            .onAppear { name = target.currentName }
        }
    }

    private func update(_ value: String?) {
        do { try save(value); dismiss() }
        catch { problem = "이름을 저장하지 못했습니다. 기존 이름은 유지됩니다." }
    }
}

/// This changes only the route to a previously registered, pinned Mac. It never registers a new identity, signs in
/// to Cloudflare, enables a VPN or replaces the biometric approval required by the ordinary screen handshake.
private struct ScreenPrivateNetworkSettings: View {
    let mac: SavedScreenMac
    let save: (ScreenPrivateNetworkRoute?) throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var address = ""
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            Form {
                Section(mac.macName) {
                    Text("먼저 Cloudflare One Agent에 본인 조직으로 로그인하고 VPN 연결을 켜세요. 이 Mac 한 대와 화면 제어 포트만 허용한 경로를 사용합니다.")
                    TextField("Mac의 사설 IPv4 주소", text: $address, prompt: Text("예: 192.168.1.10"))
                        .keyboardType(.decimalPad).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityIdentifier("screenPrivateNetworkAddress")
                    Text("Cloudflare에 등록한 이 Mac의 주소를 입력하세요. Mac의 주소가 바뀌면 Cloudflare 경로와 이 설정을 함께 갱신해야 합니다.")
                        .font(.caption).foregroundStyle(.secondary)
                    Button("사설망 경로 저장") { update(remove: false) }
                        .disabled(!ScreenPrivateNetworkRoute.validAddress(address))
                    if mac.privateNetwork != nil {
                        Button("사설망 경로 지우기", role: .destructive) { update(remove: true) }
                    }
                }
                Section {
                    Text("저장 후 ‘화면 연결 경로’에서 ‘사설망 · Cloudflare’를 선택하세요. 자동 연결은 이 경로를 사용하지 않습니다. 기존 Mac 등록과 매 연결 기기 인증은 그대로 필요합니다.")
                    Text("이 설정은 Cloudflare 터널이나 VPN을 만들지 않습니다. Cloudflare에서 접근 권한을 끄려면 해당 터널과 등록 기기를 별도로 해지하세요.")
                }
                if let problem { Section { Text(problem).foregroundStyle(.red) } }
            }
            .navigationTitle("사설망 연결 설정")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("닫기") { dismiss() } } }
            .onAppear { address = mac.privateNetwork?.address ?? (ScreenPrivateNetworkRoute.validAddress(mac.address) ? mac.address : "") }
        }
    }

    private func update(remove: Bool) {
        do {
            try save(remove ? nil : ScreenPrivateNetworkRoute(address: address))
            dismiss()
        } catch {
            problem = "설정을 저장하지 못했습니다. Mac 목록을 다시 열고 등록 상태와 주소를 확인하세요. 기존 설정은 유지했습니다."
        }
    }
}

private struct IdentifiedInvite: Identifiable {
    let invite: RegistrationInvite
    var id: Data { invite.code.id }
}

/// 「승인·중단 바로 가기」 in the 「Mac 화면」 sheet (top-right of 「내 작업 공간」): the approval and stop screens that already exist, one tap away. It adds no
/// counts and no new action. Shared OPS memory candidates are approved only on the Mac (the AgentsToZ panel).
private struct ScreenApprovalShortcuts: View {
    /// The Macs registered here by QR, already under their local display names.
    let qrMacs: [SavedScreenMac]
    let ask: (ScreenRemoteStopRequest) -> Void
    let notice: (String) -> Void
    @State private var center = MobileScreenCommunity.shared
    @State private var enrolling = false
    @State private var safety = false
    private var commonStop: Bool { center.unified.canWatchScreens }
    private var qrStops: Bool { ScreenPushConfig.isEnabled && !qrMacs.isEmpty }
    var body: some View {
        if center.administrator || commonStop || qrStops { shortcuts }
    }
    private var shortcuts: some View {
        VStack(alignment: .leading, spacing: 8) {
            // 「승인」 only where the approval shortcut is drawn (an administrator); otherwise the one item is 원격 차단 (phone wave 2).
            Label(center.administrator ? "승인·중단 바로 가기" : "중단 바로 가기", systemImage: "checkmark.shield").font(.headline)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
            if center.administrator {
                Button("등록·승인 대기", systemImage: "person.badge.clock") { enrolling = true }
                    .frame(minHeight: 44, alignment: .leading)
                    .accessibilityIdentifier("shortcutEnrollmentApproval")
            }
            if commonStop || qrStops {
                Menu {
                    if commonStop {
                        Button("공통 등록 Mac · 상태·원격 중지…", systemImage: "display.2") { safety = true }
                    }
                    if qrStops {
                        ForEach(qrMacs, id: \.self) { mac in
                            Menu(mac.macName) { ScreenRemoteStopMenu(mac: mac, ask: ask, notice: notice) }
                        }
                    }
                } label: { Label("원격 차단", systemImage: "hand.raised") }
                .frame(minHeight: 44, alignment: .leading)
                .accessibilityIdentifier("shortcutRemoteStop")
            }
            if center.administrator { Text("공유 OPS 기억 후보는 Mac에서만 승인합니다.").font(.caption).foregroundStyle(.secondary) }
        }
        .buttonStyle(.borderless)
        .sheet(isPresented: $enrolling) { ScreenUnifiedEnrollmentView() }
        .sheet(isPresented: $safety) {
            NavigationStack {
                ScreenCommunitySafetyView()
                    .navigationTitle("공통 Mac 상태·원격 중지")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("닫기") { safety = false } } }
            }
        }
    }
}

/// A handoff can only select a Screen row the phone could already open manually.
enum ScreenViewerDestination: Identifiable {
    case community(MobileCommunityScreenTarget, nearby: SavedScreenMac?)
    case paired(SavedScreenMac)

    var id: String {
        switch self {
        case let .community(target, _): return target.id
        case let .paired(mac): return mac.id
        }
    }
}

@MainActor struct ScreenViewerDirectory {
    let registered: [SavedScreenMac]
    let community: MobileScreenCommunity

    private var directRows: [SavedScreenMac] {
        ScreenViewerHandoff.preferredQRRows(registered.filter { $0.communityID == nil }, fingerprint: \.id, registeredAt: \.registeredAt)
    }

    var pairedRows: [SavedScreenMac] {
        let common = Set(community.unified.screenTargets.map(\.id))
        let direct = directRows
        let legacy = Set(direct.map(\.id))
        return direct.filter { !common.contains($0.id) } + community.macs.filter {
            !community.unified.hasEnrollmentPlan && !legacy.contains($0.id) && !common.contains($0.id)
        }
    }

    var standing: ScreenRowRoute.CommunityStanding {
        let unified = community.unified
        return ScreenRowRoute.standing(hasPlan: unified.hasEnrollmentPlan, readSinceLaunch: unified.standingRead,
                                       joined: unified.authorization != nil, useOpen: unified.useSession.isUsable,
                                       waiting: unified.isWaitingForApproval)
    }

    func nearbyRegistration(for target: MobileCommunityScreenTarget) -> SavedScreenMac? {
        directRows.first { $0.id == target.id }
    }

    func lookup(_ fingerprint: String) -> (step: ScreenViewerHandoff.Step, destination: ScreenViewerDestination?) {
        func matches(_ mac: SavedScreenMac) -> Bool {
            ScreenControlIdentity.matchesRegisteredFingerprint(fingerprint, id: mac.id, publicKey: mac.macPublicKey)
        }
        let common = community.unified.screenTargets.filter { matches($0.mac) }
        let paired = pairedRows.filter(matches)
        let step = ScreenViewerHandoff.step(community: common.count, paired: paired.count,
                                            loading: community.busy || community.unified.busy, standing: standing)
        switch step {
        case .openCommunity: return (step, common.first.map { .community($0, nearby: nearbyRegistration(for: $0)) })
        case .openPaired: return (step, paired.first.map(ScreenViewerDestination.paired))
        case .wait, .waitForUse, .giveUp: return (step, nil)
        }
    }
}

/// What 「워크룸」 on a Mac row does: the bundled portal opens that Mac's Screen-registered Workroom (Face ID there). Passed
/// through the environment so the sheet and the home screen keep their `ScreenMacsSection(...)` calls as they are.
struct ScreenWorkroomOpener {
    let open: @MainActor (_ macFingerprint: String) -> Void
}

private struct ScreenWorkroomOpenerKey: EnvironmentKey {
    static var defaultValue: ScreenWorkroomOpener? { nil }
}

extension EnvironmentValues {
    var openScreenWorkroom: ScreenWorkroomOpener? {
        get { self[ScreenWorkroomOpenerKey.self] }
        set { self[ScreenWorkroomOpenerKey.self] = newValue }
    }
}
