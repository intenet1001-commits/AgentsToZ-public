#if os(macOS)
import AppKit
import ScreenControlCore

// The Viewer's main window (docs/design/mac-to-mac-2026-11-01/DESIGN.md 5.1): the Macs this Mac may connect to, each with
// its route, what B last said it grants, whether B confirmed the registration, and the four fingerprint digits to compare
// with B's own list. Enrollment and connection use HumanButton. Read-only discovery and opening an enrollment guide
// use PresentationButton; those actions cannot make a HumanProof or start a session.

@MainActor
final class TargetListController: NSObject, NSWindowDelegate {
    let window: NSWindow
    private let ledger: ViewerTargetsLedger
    private let communityAccount: ViewerCommunityAccount?
    private var communitySheet: ViewerCommunitySheet?
    private var workroomApprovalSheet: WorkroomMacPeerApprovalSheet?
    private var inputRecoverySheet: ViewerInputRecoverySheet?
    private var communityRouteSheet: CommunityRouteSheet?
    private let communityDirectory: () throws -> ViewerCommunityDirectory
    private let rows = NSStackView()
    private let status = NSTextField(wrappingLabelWithString: "")
    private let communityRows = NSStackView()
    private let legacyRows = NSStackView()
    private var advancedRows: NSStackView?
    private lazy var keyboardPanel = makeKeyboardPanel()
    private let keyboardTargets = NSStackView()
    private var keyboardTargetChoice: NSButton?
    private var keyboardTargetScroll: NSScrollView?
    private var selectedKeyboardTarget: String?
    private let keyboardStatus = NSTextField(wrappingLabelWithString: "")
    private var keyboardTrustButton: NSButton?
    private var keyboardLegacyButton: NSButton?
    private let keyboardDraft = RemoteKeyboardView(trustedDevice: false, draftOnly: true, makeButton: { title, _ in
        PresentationButton(title: title) {}
    }, sendText: { _, _ in false })
    private var keyboardPreparationID: UUID?
    /// 「새 Viewer 준비됨」 (ViewerUpdateNotice): hidden unless the running main app carries a newer Viewer.
    private let updateBox = NSStackView()
    private let updateLine = NSTextField(labelWithString: "")
    private let updateNext = NSTextField(wrappingLabelWithString: "")
    private var updateTimer: Timer?
    /// 「승인할 기기 등록 요청 N건」 (CommunityApprovalGuide, 2026-11-08): hidden unless this Mac is a management device
    /// with requests waiting. Requests used to show only inside the community sheet, so a phone's request went unseen.
    private let requestBox = NSStackView()
    /// 「다시 연결」 after a session whose link failed (ScreenReconnect): the Mac's name and why, and the button. It goes
    /// through `connect`/`connectTrusted` like the Mac's own row, never by itself; hidden otherwise.
    private let reconnectBox = NSStackView()
    private let reconnectLine = NSTextField(wrappingLabelWithString: "")
    private var reconnectAction: NSButton?
    private var reconnectID: String?
    private let requestLine = NSTextField(labelWithString: "")
    private let requestNext = NSTextField(wrappingLabelWithString: "")
    private let readRequests: (@MainActor () -> [CommunityRequestNotice])?
    private let readUpdate: () -> ViewerUpdateNotice?
    /// The 「연결」 in progress (biometric approval, path, key exchange), if any: one at a time, so trusted connections never
    /// race the community refresh and journal recovery each one runs (Revision 7).
    private var connecting: (id: String, ticket: Int, keyboard: UUID?, task: Task<Void, Never>)? {
        didSet { if keyboardPreparationID != nil { updateKeyboardActions() } }
    }
    /// The name the connection in progress was started with: if its Mac leaves the list meanwhile it is still named.
    private var connectingName = ""
    /// Moves on every connection started and every one called off; a connection opens a window only while it still holds
    /// the ticket it started with, so one that finished after this Mac locked or slept, or after its Mac was removed here,
    /// closes instead.
    private var ticket = 0
    private let screenSelectionLifecycle=ViewerSelectionFence()
    /// One open session per Mac, in the order they opened, at most `ViewerSelectionSwitch.maximum`, and the trusted choices
    /// made while another connection was in progress (Revision 7). A waiting choice starts through `connectTrusted` again, so
    /// it passes every check a first connection does. Lock, sleep and quit empty the queue.
    final class OpenSession { let session: ViewerSession; let window: SessionWindowController
        init(session: ViewerSession, window: SessionWindowController) { self.session = session; self.window = window } }
    private(set) var book = ViewerSessionBook<OpenSession>()
    var sessions: [OpenSession] { book.values }
    /// Screen's and the main app's selections are read one pull at a time; a reopen while one runs asks for one more pull.
    private var pulling = false, pullAgain = false
    /// The 「Mac 추가」 sheet while it is open.
    private var pairing: PairingSheetController?

    init(ledger: ViewerTargetsLedger, communityDirectory: @escaping () throws -> ViewerCommunityDirectory = ViewerCommunityReader.read, communityAccount: ViewerCommunityAccount? = nil,
         readUpdate: @escaping () -> ViewerUpdateNotice? = ViewerUpdateCheck.current,
         readRequests: (@MainActor () -> [CommunityRequestNotice])? = nil) {
        self.ledger = ledger
        self.readUpdate = readUpdate
        self.readRequests = readRequests
        self.communityAccount = communityAccount
        self.communityDirectory = communityDirectory
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 460, height: 360),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        super.init()
        window.title = "AgentsToZ Viewer"
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.contentView = makeContent()
        window.center()
        ledger.load()
        communityAccount?.changed = { [weak self] in self?.communityChanged() }
        refresh()
    }

    private func presentWorkroomApproval() {
        guard window.attachedSheet == nil else { return }
        let sheet = WorkroomMacPeerApprovalSheet()
        workroomApprovalSheet = sheet
        sheet.closed = { [weak self] in self?.workroomApprovalSheet = nil }
        sheet.begin(on: window)
    }

    private func makeContent() -> NSView {
        let title = NSTextField(labelWithString: "Mac")
        title.font = .systemFont(ofSize: 24, weight: .semibold)
        let add = PresentationButton(title: "Mac 추가…") { [weak self] in self?.presentPairing() }
        let reload = PresentationButton(title: "커뮤니티 목록 새로 고침") { [weak self] in self?.refreshCommunity() }
        communityRows.orientation = .vertical
        communityRows.alignment = .leading
        communityRows.spacing = 10
        rows.orientation = .vertical
        rows.alignment = .leading
        rows.spacing = 6
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        let document = FlippedView()
        document.translatesAutoresizingMaskIntoConstraints = false
        rows.translatesAutoresizingMaskIntoConstraints = false
        document.addSubview(rows)
        NSLayoutConstraint.activate([
            rows.leadingAnchor.constraint(equalTo: document.leadingAnchor),
            rows.trailingAnchor.constraint(equalTo: document.trailingAnchor),
            rows.topAnchor.constraint(equalTo: document.topAnchor),
            rows.bottomAnchor.constraint(equalTo: document.bottomAnchor),
        ])
        scroll.documentView = document
        document.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor).isActive = true
        status.textColor = .secondaryLabelColor
        status.isHidden = true
        let community = PresentationButton(title: "커뮤니티 기기 등록·승인…") { [weak self] in self?.presentCommunity() }
        legacyRows.orientation = .vertical
        legacyRows.alignment = .leading
        legacyRows.spacing = 12
        let legacy = NSStackView(views: [legacyRows, communityRows, add])
        legacy.orientation = .vertical
        legacy.alignment = .leading
        legacy.spacing = 12
        legacy.isHidden = true
        advancedRows = legacy
        // Keep the advanced content inside the scroll view so compact windows do not clip its controls.
        let advanced = PresentationButton(title: "이전 등록…") { [weak legacy] in
            if let legacy { legacy.isHidden.toggle() }
        }
        let actions = NSStackView(views: [community, reload, advanced])
        updateLine.font = .boldSystemFont(ofSize: 14)
        updateLine.identifier = NSUserInterfaceItemIdentifier("viewer-update-line")
        updateNext.textColor = .secondaryLabelColor
        updateNext.identifier = NSUserInterfaceItemIdentifier("viewer-update-next")
        let updateAction = PresentationButton(title: ViewerUpdateNotice.actionTitle) { ViewerUpdateCheck.requestUpdateAndQuit() }
        updateAction.identifier = NSUserInterfaceItemIdentifier("viewer-update-action")
        updateBox.setViews([updateLine, updateNext, updateAction], in: .leading)
        updateBox.orientation = .vertical
        updateBox.alignment = .leading
        updateBox.spacing = 6
        updateBox.isHidden = true
        requestLine.font = .boldSystemFont(ofSize: 14)
        requestLine.identifier = NSUserInterfaceItemIdentifier("viewer-request-line")
        requestNext.textColor = .secondaryLabelColor
        requestNext.identifier = NSUserInterfaceItemIdentifier("viewer-request-next")
        let requestAction = PresentationButton(title: CommunityApprovalGuide.bannerAction) { [weak self] in self?.presentCommunity() }
        requestAction.identifier = NSUserInterfaceItemIdentifier("viewer-request-action")
        requestBox.setViews([requestLine, requestNext, requestAction], in: .leading)
        requestBox.orientation = .vertical
        requestBox.alignment = .leading
        requestBox.spacing = 6
        requestBox.isHidden = true
        reconnectLine.identifier = NSUserInterfaceItemIdentifier("viewer-reconnect-line")
        reconnectBox.setViews([reconnectLine], in: .leading)
        reconnectBox.orientation = .vertical
        reconnectBox.alignment = .leading
        reconnectBox.spacing = 6
        reconnectBox.isHidden = true
        let workroomApproval = PresentationButton(title: "워크룸 재인증 승인…") { [weak self] in
            self?.presentWorkroomApproval()
        }
        workroomApproval.identifier = NSUserInterfaceItemIdentifier("viewer-workroom-peer-approval")
        let column = NSStackView(views: [updateBox, requestBox, reconnectBox, title, scroll, status, actions, workroomApproval])
        column.orientation = .vertical
        column.alignment = .leading
        column.edgeInsets = NSEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
        scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 125).isActive = true
        scroll.widthAnchor.constraint(equalTo: column.widthAnchor, constant: -32).isActive = true
        status.widthAnchor.constraint(equalTo: column.widthAnchor, constant: -32).isActive = true
        updateNext.widthAnchor.constraint(equalTo: column.widthAnchor, constant: -32).isActive = true
        requestNext.widthAnchor.constraint(equalTo: column.widthAnchor, constant: -32).isActive = true
        reconnectLine.widthAnchor.constraint(equalTo: column.widthAnchor, constant: -32).isActive = true
        return column
    }

    /// Offers 「다시 연결」 for the Mac whose session just failed, with why. The button is the same kind as that Mac's row:
    /// device trust connects through `connectTrusted`, which checks the trust again; an older registration through
    /// `connect`, which asks for Touch ID again.
    private func offerReconnect(_ id: String, text: String) {
        withdrawReconnect()
        guard let target = stored(id) else { return }
        let again: NSButton
        if desktopTrustSelection(id) != nil {
            again = PresentationButton(title: ScreenLinkText.reconnect) { [weak self] in self?.connectTrusted(id) }
        } else {
            again = HumanButton(title: ScreenLinkText.reconnect) { [weak self] proof in self?.connect(id, proof) }
        }
        again.toolTip = ScreenLinkText.reconnectHelp
        again.identifier = NSUserInterfaceItemIdentifier("viewer-reconnect-action")
        reconnectLine.stringValue = ViewerSelectionText.ended(target.displayName, text)
        reconnectBox.addView(again, in: .leading)
        reconnectAction = again
        reconnectBox.isHidden = false
        reconnectID = id
    }

    private func withdrawReconnect() {
        reconnectID = nil
        if let reconnectAction { reconnectBox.removeView(reconnectAction) }
        reconnectAction = nil
        reconnectBox.isHidden = true
    }

    /// The main app can be updated while this Viewer stays open, so the notice is read again every minute too.
    func refreshUpdateNotice() {
        let notice = readUpdate()
        updateLine.stringValue = notice?.line ?? ""
        updateNext.stringValue = notice?.next ?? ""
        updateBox.isHidden = notice == nil
    }

    /// The management Mac's waiting requests, read from the account (presentation only).
    func refreshRequestBanner() {
        let waiting = readRequests?() ?? communityAccount?.waitingRequests ?? []
        requestLine.stringValue = waiting.isEmpty ? "" : CommunityApprovalGuide.bannerLine(count: waiting.count)
        requestNext.stringValue = waiting.isEmpty ? "" : CommunityApprovalGuide.bannerNext(names: waiting.map(\.name))
        requestBox.isHidden = waiting.isEmpty
        // Seen while the window is closed; clicking the icon reopens it (applicationShouldHandleReopen).
        NSApp?.dockTile.badgeLabel = CommunityApprovalGuide.dockBadge(count: waiting.count)
    }

    func show() {
        refreshUpdateNotice()
        refreshRequestBanner()
        if updateTimer == nil {
            updateTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.refreshUpdateNotice() } }
        }
        communityAccount?.resume();refreshCommunity();window.makeKeyAndOrderFront(nil)
        pullSelections()
    }

    /// Launch and reopen (Screen's list or the main app's 「화면 보기」 opened this Viewer): take what each one chose. Never
    /// after a session ends or this Mac locks, so nothing opens by itself later. Every read of one pull is fenced from the
    /// pull's start: a lock, sleep or quit between two reads stops the rest of the pull before it takes anything.
    private func pullSelections() {
        guard !pulling else { pullAgain = true; return }
        pulling = true
        Task { [weak self] in
            repeat {
                guard let mark = self?.screenSelectionLifecycle.mark else { break }
                self?.pullAgain = false
                await self?.consumeScreenSelection(since:mark)
                await self?.consumeMainSelection(since:mark)
            } while self?.pullAgain == true
            self?.pulling = false
        }
    }

    /// Shared asynchronous intent fence. No caller receives a session or authority from this read preparation.
    func prepareScreenSelection<Value:Sendable>(since mark:UInt64?=nil,using read:@MainActor ()async throws->Value)async throws->Value {
        try await screenSelectionLifecycle.prepare(since:mark,using:read)
    }
    /// Screen's list hands over up to four picks, first in, first out (ScreenCommunityBroker); each is validated before it
    /// touches any session. An older Screen hands over one.
    private func consumeScreenSelection(since mark:UInt64)async {
        for _ in 0..<ViewerSelectionSwitch.maximum {
            do {
                let selected:String?=try await prepareScreenSelection(since:mark) { [self] in
                    let values=try await ScreenCommunityCommand(.viewerTargetConsume).call().values
                    guard values.count==1,let encoded=values[0].string else {return nil}
                    guard let account=communityAccount,let unified=account.unified else {throw ScreenCommunityError.expired}
                    let raw=try ScreenCommunityRequest.decodeBase64(encoded,max:4_096),hint=try JSONDecoder().decode(CommunityViewerHandoff.self,from:raw)
                    let own=try await account.currentAuthorization()
                    guard let target=account.commonTargets.first(where:{$0.id==hint.targetEnrollmentId || account.commonPeer($0.id)?.body.enrollmentId==hint.targetEnrollmentId}),let peer=account.commonPeer(target.id) else {throw ScreenCommunityError.expired}
                    try hint.validate(authority:unified.authority,own:own,target:peer)
                    return target.id
                }
                guard let selected else {return}
                // Several windows at once (Revision 7): another Mac opens beside the ones already open.
                connectTrusted(selected)
            } catch ViewerSelectionFenceError.cancelled {
                return
            } catch {
                // 2026-11-08: seen once on 3호 and not reproduced after the Viewer restarted; the code says which check refused.
                say("Screen에서 선택한 Mac의 현재 기기 신뢰를 확인하지 못했습니다. 목록을 갱신해 다시 선택하세요. (코드: \(CommunityScreenDiagnostics.code(error)))")
            }
        }
    }

    /// 「화면 보기」 in the main app (Revision 7): it names a Mac by its community device id over a socket whose both ends check
    /// the other's signature (ViewerMainSelection). The id is looked up only in this Viewer's own issuer-signed directory, and
    /// only a current desktop peer with device trust opens, through the same `connectTrusted` a list click runs. An unknown id
    /// opens nothing.
    private func consumeMainSelection(since mark:UInt64)async {
        for _ in 0..<ViewerSelectionSwitch.maximum {
            do {
                // The socket read is inside the fence too: a lock while it waits, or before it starts, opens nothing afterwards.
                let pick:ViewerMainSelection.Pick=try await prepareScreenSelection(since:mark) { [self] in
                    guard let deviceId=await ViewerMainSelection.take() else {return .none}
                    guard let account=communityAccount,account.unified != nil else {throw ScreenCommunityError.expired}
                    _=try await account.currentAuthorization()
                    if let found=ViewerMainSelection.target(for:deviceId,in:account.commonTargets.compactMap { target in account.commonPeer(target.id).map { (target.id,$0) } }) {
                        return .target(found)
                    }
                    let unlinked=ViewerMainSelection.unlinked(in:account.commonTargets.compactMap { target in account.commonPeer(target.id).map { (target.displayName,$0) } })
                    return unlinked.isEmpty ? .unknown : .unlinked(unlinked)
                }
                switch pick {
                case .none: return
                case .unknown: say(ViewerMainSelection.unknown)
                case .unlinked(let names): say(ViewerMainSelection.unlinked(names))
                case .target(let selected): connectTrusted(selected)
                }
            } catch ViewerSelectionFenceError.cancelled {
                return
            } catch {
                say("AgentsToZ에서 고른 Mac의 현재 기기 신뢰를 확인하지 못했습니다. 목록을 갱신해 다시 누르세요. (코드: \(CommunityScreenDiagnostics.code(error)))")
            }
        }
    }

    func say(_ text: String) {
        status.stringValue = text
        status.isHidden = text.isEmpty
        if keyboardPreparationID != nil { keyboardStatus.stringValue = text }
    }

    // MARK: Rows

    func refresh() {
        for stack in [rows, legacyRows] {
            for view in stack.arrangedSubviews {
                stack.removeArrangedSubview(view)
                view.removeFromSuperview()
            }
        }
        let common = communityAccount?.commonTargets ?? []
        let paired = ledger.targets ?? []
        let known = Set(common.map(\.id)).union(paired.map(\.id))
        let olderCommunity = communityAccount?.unified?.hasEnrollmentPlan == true
            ? [] : (communityAccount?.targets ?? []).filter { !known.contains($0.id) }
        let commonIDs = Set(common.map(\.id))
        for target in common { addConnectionRow(for: target) }
        for target in paired where !commonIDs.contains(target.id) {
            addConnectionRow(for: target)
            legacyRows.addArrangedSubview(legacySettings(for: target, community: false))
        }
        for target in olderCommunity {
            addConnectionRow(for: target)
            legacyRows.addArrangedSubview(legacySettings(for: target, community: true))
        }
        if rows.arrangedSubviews.isEmpty {
            let empty = NSTextField(wrappingLabelWithString: "등록된 Mac이 없습니다. 「커뮤니티 기기 등록·승인…」에서 Mac을 등록하세요.")
            empty.textColor = .secondaryLabelColor
            rows.addArrangedSubview(empty)
        }
        switch ledger.contents {
        case .unreadable(let reason):
            legacyRows.addArrangedSubview(NSTextField(wrappingLabelWithString: "\(ScreenTargetText.storeUnreadable)\n\(reason)"))
        case .loaded(let decoded) where decoded.dropped > 0:
            legacyRows.addArrangedSubview(NSTextField(wrappingLabelWithString: "손상된 항목 \(decoded.dropped)개를 읽지 못했습니다."))
        default: break
        }
        if let advancedRows { rows.addArrangedSubview(advancedRows) }
        refreshCommunity()
        if keyboardPreparationID != nil { refreshKeyboardTargets() }
    }

    /// Display-only hints: names are never matched to pinned targets and membership never supplies a grant or route.
    private func refreshCommunity() {
        for view in communityRows.arrangedSubviews { communityRows.removeArrangedSubview(view); view.removeFromSuperview() }
        guard let directory = try? communityDirectory() else {
            communityRows.addArrangedSubview(NSTextField(wrappingLabelWithString:
                "최신 커뮤니티 목록을 받지 못했습니다. AgentsToZ에서 커뮤니티 연결을 확인한 뒤 새로 고침하세요. 기존 등록 Mac에는 계속 연결할 수 있습니다."))
            return
        }
        guard directory.inside else {
            communityRows.addArrangedSubview(NSTextField(wrappingLabelWithString:
                "AgentsToZ의 「기기 간 대화」에서 커뮤니티에 참여하면 다른 기기가 여기에 표시됩니다."))
            return
        }
        if directory.devices.isEmpty {
            communityRows.addArrangedSubview(NSTextField(wrappingLabelWithString: "현재 커뮤니티에서 다른 기기를 찾지 못했습니다."))
        }
        for device in directory.devices {
            let name = NSTextField(labelWithString: ViewerCommunityText.deviceName(device.name))
            name.toolTip = device.name
            name.font = .boldSystemFont(ofSize: 14)
            let seen = ViewerCommunityText.lastResponse(device.lastSeenAt)
            let detail = NSTextField(wrappingLabelWithString: "\(seen) · 화면 연결 지원·등록은 별도 확인")
            detail.textColor = .secondaryLabelColor
            let register = PresentationButton(title: "화면 등록 안내…") { [weak self] in self?.presentPairing(communityName: device.name) }
            let row = NSStackView(views: [name, detail, register])
            row.orientation = .vertical
            row.alignment = .leading
            communityRows.addArrangedSubview(row)
        }
    }

    private func addConnectionRow(for target: ViewerTarget) {
        let row: NSButton
        if desktopTrustSelection(target.id) != nil {
            row = PresentationButton(title: target.displayName) { [weak self] in self?.connectTrusted(target.id) }
        } else {
            row = HumanButton(title: target.displayName) { [weak self] proof in self?.connect(target.id, proof) }
        }
        row.bezelStyle = .rounded
        row.alignment = .left
        row.font = .systemFont(ofSize: 14, weight: .medium)
        row.image = NSImage(systemSymbolName: "desktopcomputer", accessibilityDescription: nil)
        row.imagePosition = .imageLeft
        row.imageHugsTitle = true
        row.lineBreakMode = .byTruncatingTail
        row.toolTip = target.displayName
        row.identifier = NSUserInterfaceItemIdentifier("viewer-connect-row")
        rows.addArrangedSubview(row)
        row.widthAnchor.constraint(equalTo: rows.widthAnchor).isActive = true
        row.heightAnchor.constraint(equalToConstant: 40).isActive = true
        if desktopTrustSelection(target.id)?.canControl == true {
            let pilot = HumanButton(title: "직접 입력 시험") { [weak self] proof in
                self?.connectDirectInput(target.id, proof)
            }
            pilot.setAccessibilityLabel("\(target.displayName) 직접 입력 시험")
            rows.addArrangedSubview(pilot)
        }
    }

    private func legacySettings(for target: ViewerTarget, community: Bool) -> NSView {
        let name = NSTextField(labelWithString: target.displayName)
        name.font = .boldSystemFont(ofSize: 13)
        let fingerprint = NSTextField(labelWithString: "키 지문 \(target.keyFingerprint4)")
        fingerprint.textColor = .secondaryLabelColor
        let routes: [(ViewerTarget.Route, String)] = [(.auto, "자동"), (.nearby, "근거리만"), (.private, "인터넷만")]
        var actions: [NSView] = routes.map { route, title in
            HumanButton(title: target.route == route ? "✓ \(title)" : title) { [weak self] proof in
                self?.choose(route, for: target.id, proof)
            }
        }
        if community {
            actions.append(PresentationButton(title: "사설망 주소 설정…") { [weak self] in self?.editCommunityAddress(target) })
        } else {
            actions.append(HumanButton(title: "이 Mac에서 삭제", guarded: { false }) { [weak self] proof in self?.remove(target.id, proof) })
        }
        let section = NSStackView(views: [name, fingerprint, NSStackView(views: actions)])
        section.orientation = .vertical
        section.alignment = .leading
        section.spacing = 4
        return section
    }

    // MARK: Actions (each ran from this Mac's hardware: HumanActions)

    private func stored(_ id: String) -> ViewerTarget? {
        communityAccount?.commonTargets.first { $0.id == id } ?? ledger.targets?.first { $0.id == id } ?? (communityAccount?.unified?.hasEnrollmentPlan == true ? nil : communityAccount?.targets.first { $0.id == id })
    }
    private func desktopTrustSelection(_ id:String)->CommunityDesktopScreenTrust? {
        guard let unified=communityAccount?.unified,let own=unified.authorization,let peer=communityAccount?.commonPeer(id) else { return nil }
        return try? CommunityDesktopScreenTrust.verified(authority:unified.authority,controller:own,receiver:peer)
    }
    /// Every open session renews from the fresh signed state, or ends on its own (Revision 7: each has its own lease).
    private func communityChanged() {
        for open in sessions where open.session.isTrustedDeviceSession {
            if let own=communityAccount?.unified?.authorization,let peer=communityAccount?.commonPeer(open.session.target.id) {
                open.session.renewDesktopTrust(controller:own,receiver:peer)
            }
        }
        // A choice connecting or waiting whose Mac left the list never opens later by itself: each one is named (2026-11-09:
        // dropped queued choices used to vanish without a word).
        // A Mac that left the list is offered for nothing.
        if let id = reconnectID, stored(id) == nil { withdrawReconnect() }
        let calledOff = connecting.flatMap { stored($0.id) == nil ? connectingName : nil }
        let notOpened = (calledOff.map { [$0] } ?? []) + book.dropQueued { stored($0) == nil }
        if calledOff != nil { callOffConnecting(ViewerSelectionText.notOpened(notOpened)) }
        for open in sessions where stored(open.session.target.id) == nil { open.session.end(.here, text: "커뮤니티 등록이 해제되었거나 연결 확인이 만료되었습니다.") }
        refreshRequestBanner()
        refresh()
        inputRecoverySheet?.render()
        startNextQueued()
        // Said last: every session ending above says its own line first.
        if !notOpened.isEmpty { say(ViewerSelectionText.notOpened(notOpened)) }
    }
    private func presentCommunity() {
        screenSelectionLifecycle.cancel()
        guard communitySheet == nil, inputRecoverySheet == nil, let account = communityAccount else { return }
        let sheet = ViewerCommunitySheet(account: account)
        sheet.closed = { [weak self] in self?.communitySheet = nil }
        communitySheet = sheet; sheet.begin(on: window)
        Task { await account.refresh() }
    }

    private func presentInputRecovery(for controller: SessionWindowController) {
        let session = controller.session
        guard communitySheet == nil, inputRecoverySheet == nil, controller.window.attachedSheet == nil,
              session.inputHeldAtMac, !session.isOver,
              let account = communityAccount, account.canPerformBiometricApproval,
              let trust = desktopTrustSelection(session.target.id), trust.canControl else { return }
        let sheet = ViewerInputRecoverySheet(account: account, targetEnrollmentID: trust.receiver.enrollmentId,
                                             targetName: session.target.displayName) { [weak session] in
            session.map { $0.inputHeldAtMac && !$0.isOver } ?? false
        }
        sheet.closed = { [weak self, weak controller] in
            self?.inputRecoverySheet = nil
            controller?.inputRecoveryChanged = nil
        }
        controller.inputRecoveryChanged = { [weak sheet] in sheet?.render() }
        inputRecoverySheet = sheet
        sheet.begin(on: controller.window)
    }

    private func choose(_ route: ViewerTarget.Route, for id: String, _ proof: HumanProof) {
        guard communityAccount?.commonPeer(id) == nil, let target = stored(id) else { return }
        do {
            if ledger.targets?.contains(where: { $0.id == id }) == true { try ledger.replace(target.choosingRoute(route)) }
            else { try communityAccount?.saveRoute(for: target, address: target.privateNetwork, selection: route, proof) }
        } catch { say(ScreenTargetText.storeUnreadable) }
        refresh()
    }
    private func editCommunityAddress(_ target: ViewerTarget) {
        guard communityRouteSheet == nil, communityAccount?.commonPeer(target.id) == nil else { return }
        let sheet = CommunityRouteSheet(target: target) { [weak self] address, proof in
            guard let self, let account = self.communityAccount else { throw ScreenCommunityError.notConfigured }
            try account.saveRoute(for: target, address: address, proof)
        }
        sheet.closed = { [weak self] in self?.communityRouteSheet = nil }
        communityRouteSheet = sheet; sheet.begin(on: window)
    }

    /// A legacy row's 「연결」 (Touch ID each time): never queued, so its prompt never appears later by itself.
    private func connect(_ id: String, _ proof: HumanProof) {
        let keyboard = keyboardPreparationID.flatMap { draft in
            keyboardPanel.isKeyWindow && selectedKeyboardTarget == id ? draft : nil
        }
        switch book.decide(id,connecting:connecting?.id) {
        case .connect: connectInternal(id,trusted:false,keyboard:keyboard)
        case .bringForward: bringForward(id,keyboard:keyboard)
        case .alreadyConnecting: return
        case .queued: say(ViewerSelectionText.legacyWhileConnecting)
        case .atCapacity: say(ViewerSelectionText.atCapacity)
        }
    }
    /// Clicking a device-trusted Mac, a pick in Screen's list or the main app's 「화면 보기」: connects now, or waits for the connection in
    /// progress. A waiting choice comes back here when it starts, so device trust is checked again then.
    private func connectTrusted(_ id:String, keyboard: UUID? = nil) {
        guard desktopTrustSelection(id) != nil else {
            // Nothing opens without device trust; the row is drawn again so the row remains available for a local click.
            if let target=stored(id) { say(ViewerSelectionText.noDeviceTrust(target.displayName)); Task { [weak self] in self?.refresh() } }
            else { say(ViewerSelectionText.notInList) }
            return
        }
        let name=stored(id)?.displayName ?? "선택한 Mac"
        switch book.decide(id,connecting:connecting?.id) {
        case .connect: connectInternal(id,trusted:true,keyboard:keyboard)
        case .bringForward: bringForward(id,keyboard:keyboard)
        case .alreadyConnecting: say(ViewerSelectionText.alreadyConnecting(name))
        case .queued:
            if keyboard != nil { say("진행 중인 연결이 끝난 뒤 입력을 보낼 Mac을 다시 선택하세요.") }
            else { book.enqueue(id, name: name);say(ViewerSelectionText.queued(name)) }
        case .atCapacity: say(ViewerSelectionText.atCapacity)
        }
    }
    /// The next waiting choice, once nothing is connecting.
    private func startNextQueued() {
        while connecting == nil, let next = book.nextQueued() { connectTrusted(next) }
    }

    /// A one-session pilot. Background selections, queued connections, and reconnect cannot opt in.
    private func connectDirectInput(_ id: String, _ proof: HumanProof) {
        guard desktopTrustSelection(id)?.canControl == true else { return }
        guard case .connect = book.decide(id, connecting: connecting?.id) else {
            say("이 Mac의 기존 연결이나 진행 중인 연결을 끝낸 뒤 직접 입력을 시험하세요.")
            return
        }
        connectInternal(id, trusted: true, keyboard: nil, directInputProof: proof)
    }

    private func bringForward(_ id:String, keyboard: UUID?) {
        guard let controller = book.value(for: id)?.window else { return }
        if !finishKeyboardPreparation(keyboard, in: controller) { ViewerWindowPresentation.present(controller.window) }
    }
    private func connectInternal(_ id:String,trusted:Bool,keyboard:UUID?, directInputProof: HumanProof? = nil) {
        guard connecting == nil, book.value(for: id) == nil, book.count < ViewerSelectionSwitch.maximum, let target = stored(id) else { return }
        ticket &+= 1
        let mine = ticket
        let common = communityAccount?.commonPeer(id) != nil
        guard !trusted || common else { return }
        say(common ? "\(target.displayName)에 연결 중…" : ScreenConnectionPhase.approval.progressMessage)
        if keyboard != nil, common { keyboardStatus.stringValue = "\(target.displayName)에 연결 중…" }
        withdrawReconnect()
        // From this click: approval, the route, B's authentication and the first picture (ScreenConnectionTimeline).
        let timer = ScreenConnectionTimer()
        let task = Task { [weak self] in
            do {
                let connected: ScreenTargetConnector.Connected
                if common {
                    guard let account = self?.communityAccount, let unified = account.unified else { throw ScreenCommunityError.notConfigured }
                    let own = try await account.currentAuthorization()
                    guard let peer = account.commonPeer(id), peer.isCurrent() else { throw ScreenCommunityError.service("NOT_ENROLLED") }
                    if trusted { _ = try CommunityDesktopScreenTrust.verified(authority:unified.authority,controller:own,receiver:peer) }
                    let signer = try await account.operationSigner(for: .screenView)
                    guard let self, self.ticket == mine, !Task.isCancelled else { return }
                    timer.reached(.community)
                    self.say(ScreenConnectionPhase.community.progressMessage)
                    connected = try await CommunityScreenConnector.connect(authority: unified.authority, own: own, target: peer, signer: signer,
                        ticketProvider: { [weak account] connectionID in
                            guard let account else { throw ScreenCommunityError.notConfigured }
                            return try await account.screenRelayTicket(connectionID: connectionID)
                        }, signerProvider: { [weak account] in
                            guard let account else { throw ScreenCommunityError.notConfigured }
                            return try await account.operationSigner(for: .screenView)
                        }, firstPictureVideoQuality: .balanced, enableDirectVideo: true, enableFiles: true,
                        enableCursorShapes: true, enableFilePull: true, enableLatencyProbe: true,
                        enableDirectInput: trusted && directInputProof != nil,
                        routeOpened: { timer.reached(.authenticatingMac) })
                } else {
                    connected = try await ViewerConnection.connect(target) { [weak self] phase in
                        timer.reached(phase)
                        await MainActor.run {
                            guard let self, self.ticket == mine else { return }
                            self.say(phase.progressMessage)
                        }
                    }
                }
                // Called off meanwhile (this Mac locked, slept or switched users; the Mac was removed here): B's session
                // closes at once and no window opens.
                timer.reached(.firstFrame)
                guard let self, self.ticket == mine, !Task.isCancelled else {
                    await connected.viewer.close()
                    return
                }
                self.connecting = nil
                if self.stored(id) == nil {
                    await connected.viewer.close()
                    self.say(ScreenTargetText.removedHere)
                    self.startNextQueued()
                    return
                }
                var listUpdated = common || self.ledger.targets?.contains(where: { $0.id == id }) == false
                if !common, let current = self.ledger.targets?.first(where: { $0.id == id }) {
                    do {
                        try self.ledger.replace(current.after(connecting: .success(Date())))
                        listUpdated = true
                    } catch {}
                }
                self.refresh()
                self.open(connected, target: self.stored(id) ?? target, listUpdated: listUpdated, commonRegistration: common, keyboard: keyboard,
                          timer: timer)
                self.startNextQueued()
            } catch {
                let text = common ? ViewerConnection.communityMessage(for: error, name: target.displayName) : await ViewerConnection.message(for: error, target: target)
                // A refusal changes nothing stored (ViewerTargets.swift): only the words. A connection called off has
                // said its own.
                guard let self, self.ticket == mine else { return }
                self.connecting = nil
                self.say(ViewerSelectionText.ended(target.displayName, text))
                self.startNextQueued()
            }
        }
        connecting = (id, mine, keyboard, task)
        connectingName = target.displayName
    }

    /// Calls off the 「연결」 in progress, if any, and says `text`.
    private func callOffConnecting(_ text: String) {
        guard let pending = connecting else { return }
        connecting = nil
        ticket &+= 1
        pending.task.cancel()
        say(text)
    }

    private func open(_ connected: ScreenTargetConnector.Connected, target: ViewerTarget, listUpdated: Bool, commonRegistration: Bool, keyboard: UUID?,
                      timer: ScreenConnectionTimer) {
        let session = ViewerSession(target: target, connected: connected, ledger: ledger, commonRegistration: commonRegistration, timer: timer)
        let controller = SessionWindowController(session: session)
        // 「다시 연결」 while B has stopped answering: this session ends first (its unsent input goes with it), then the Mac's
        // ordinary connect path opens a new one, as its own row would.
        controller.reconnect = { [weak self, weak session] proof in
            guard let self, let session, session.offersReconnect else { return }
            let id = session.target.id
            session.end(.here, text: ScreenLinkText.endedToReconnect)
            if let proof { self.connect(id, proof) } else { self.connectTrusted(id) }
        }
        controller.chooseKeyboardTarget = { [weak self] in self?.showKeyboardPreparation() }
        if session.isTrustedDeviceSession, communityAccount?.canPerformBiometricApproval == true,
           communityAccount?.ownerRecovery != nil, desktopTrustSelection(target.id)?.canControl == true {
            controller.showInputRecovery = { [weak self, weak controller] in
                guard let controller else { return }
                self?.presentInputRecovery(for: controller)
            }
        }
        controller.closed = { [weak self, weak session] text in
            guard let self, let session else { return }
            self.closed(session, text: text)
        }
        let previous = sessions.last?.window.window
        guard book.opened(target.id, OpenSession(session: session, window: controller)) else {
            // Cannot happen while connections run one at a time; never a second window for one Mac or a fifth one.
            session.end(.here, text: ViewerSelectionText.atCapacity); return
        }
        // Connected and authenticated is not yet a picture: the list says so until the window's first frame arrives.
        let opened = ScreenConnectionPhase.firstFrame.progressMessage
        say(ViewerSelectionText.ended(target.displayName, listUpdated ? opened : opened + " · " + ScreenTargetText.listUpdateFailed))
        controller.firstPicture = { [weak self] in
            let displaying = ScreenConnectionPhase.displaying.progressMessage
            self?.say(ViewerSelectionText.ended(target.displayName, listUpdated ? displaying : displaying + " · " + ScreenTargetText.listUpdateFailed))
        }
        controller.place(after: previous)
        _ = finishKeyboardPreparation(keyboard, in: controller)
        controller.show()
    }

    /// One window closed or its session ended: only that one leaves the list (an older session object frees nothing else). The
    /// list comes forward only when no session window is left, so closing one does not take the focus from the others.
    private func closed(_ session: ViewerSession, text: String) {
        if let open = sessions.first(where: { $0.session === session }) {
            if inputRecoverySheet?.parent === open.window.window { inputRecoverySheet?.close() }
            book.closed(open)
        }
        ledger.load()
        refresh()
        say(ViewerSelectionText.ended(session.target.displayName, text))
        // Only a link that failed offers 「다시 연결」; a session B ended, held or lowered on purpose already said why.
        if session.reconnect.isOffered, connecting == nil { offerReconnect(session.target.id, text: text) }
        else if reconnectID == session.target.id { withdrawReconnect() }
        if book.isEmpty, connecting == nil { showList() }
    }
    /// The list after the last session window closed: what `show` did then, except taking Screen's or the main app's choices,
    /// so nothing opens by itself after a session ends.
    private func showList() {
        refreshUpdateNotice(); refreshRequestBanner()
        communityAccount?.resume(); refreshCommunity(); ViewerWindowPresentation.present(window)
    }

    /// The session window with the keyboard focus, if any.
    func keySession() -> SessionWindowController? { sessions.first { $0.window.window.isKeyWindow }?.window }

    /// A shortcut with no Mac argument can reveal only the current or sole live session.
    func showKeyboardForOpenSession() -> Bool {
        let live = sessions.filter { !$0.session.isOver }
        let current = live.first { $0.window.window.isKeyWindow } ?? live.first { $0.window.window.isMainWindow }
        guard let chosen = current ?? (live.count == 1 ? live.first : nil) else { return false }
        chosen.window.showKeyboardOnly()
        return true
    }

    /// Jump Desktop may be the only viewer open. Let the person compose first and choose a registered Mac before sending.
    func showKeyboardShortcut() {
        if keyboardPreparationID == nil, showKeyboardForOpenSession() { return }
        showKeyboardPreparation()
    }

    private func showKeyboardPreparation() {
        if keyboardPreparationID == nil {
            keyboardPreparationID = UUID()
            keyboardStatus.stringValue = "받는 Mac을 선택하고 연결하세요."
        }
        let panel = keyboardPanel
        communityAccount?.resume()
        refreshKeyboardTargets()
        NSApp.activate(ignoringOtherApps: true)
        if window.attachedSheet == nil { window.orderOut(nil) }
        panel.makeKeyAndOrderFront(nil)
        keyboardDraft.focusComposer()
    }

    private func makeKeyboardPanel() -> NSPanel {
        let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 520, height: 224),
                            styleMask: [.titled, .closable, .utilityWindow], backing: .buffered, defer: false)
        panel.title = "원격 키보드"
        panel.delegate = self
        panel.isReleasedWhenClosed = false
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.sharingType = .none
        panel.collectionBehavior.formUnion([.canJoinAllSpaces, .fullScreenAuxiliary])

        let targetChoice = PresentationButton(title: "Mac 선택…") { [weak self] in
            guard let self, let scroll = self.keyboardTargetScroll else { return }
            self.showKeyboardTargets(scroll.isHidden)
        }
        targetChoice.setAccessibilityLabel("받는 Mac 선택")
        targetChoice.setContentHuggingPriority(.defaultLow, for: .horizontal)
        targetChoice.cell?.lineBreakMode = .byTruncatingTail
        keyboardTargetChoice = targetChoice
        let trusted = PresentationButton(title: "연결") { [weak self] in
            guard let self, let id = self.selectedKeyboardTarget, let draft = self.keyboardPreparationID else { return }
            self.connectTrusted(id, keyboard: draft)
        }
        let legacy = HumanButton(title: "연결") { [weak self] proof in
            guard let self, let id = self.selectedKeyboardTarget, self.keyboardPreparationID != nil else { return }
            self.connect(id, proof)
        }
        for button in [trusted, legacy] as [NSButton] {
            button.bezelColor = .controlAccentColor
            button.setContentHuggingPriority(.required, for: .horizontal)
        }
        keyboardTrustButton = trusted
        keyboardLegacyButton = legacy
        let targetRow = NSStackView(views: [NSTextField(labelWithString: "받는 Mac"), targetChoice, trusted, legacy])
        targetRow.alignment = .centerY
        targetRow.spacing = 8
        keyboardTargets.orientation = .vertical
        keyboardTargets.alignment = .leading
        keyboardTargets.spacing = 4
        let document = FlippedView()
        document.translatesAutoresizingMaskIntoConstraints = false
        keyboardTargets.translatesAutoresizingMaskIntoConstraints = false
        document.addSubview(keyboardTargets)
        let targetScroll = NSScrollView()
        targetScroll.hasVerticalScroller = true
        targetScroll.drawsBackground = false
        targetScroll.documentView = document
        NSLayoutConstraint.activate([
            document.widthAnchor.constraint(equalTo: targetScroll.contentView.widthAnchor),
            keyboardTargets.leadingAnchor.constraint(equalTo: document.leadingAnchor),
            keyboardTargets.trailingAnchor.constraint(equalTo: document.trailingAnchor),
            keyboardTargets.topAnchor.constraint(equalTo: document.topAnchor),
            keyboardTargets.bottomAnchor.constraint(equalTo: document.bottomAnchor),
            targetScroll.heightAnchor.constraint(equalToConstant: 86),
        ])
        targetScroll.isHidden = true
        keyboardTargetScroll = targetScroll
        keyboardStatus.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        keyboardStatus.textColor = .secondaryLabelColor
        let manage = PresentationButton(title: "기기 관리…") { [weak self] in
            guard let self else { return }
            self.keyboardPanel.orderOut(nil)
            self.show()
        }
        manage.bezelStyle = .inline
        let footer = NSStackView(views: [keyboardStatus, manage])
        footer.alignment = .centerY
        footer.spacing = 8
        let column = NSStackView(views: [targetRow, targetScroll, keyboardDraft, footer])
        column.orientation = .vertical
        column.alignment = .leading
        column.spacing = 12
        column.edgeInsets = NSEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
        for row in [targetRow, targetScroll, keyboardDraft, footer] as [NSView] {
            row.widthAnchor.constraint(equalTo: column.widthAnchor, constant: -32).isActive = true
        }
        let material = NSVisualEffectView()
        material.material = .popover
        material.blendingMode = .behindWindow
        column.translatesAutoresizingMaskIntoConstraints = false
        material.addSubview(column)
        NSLayoutConstraint.activate([
            column.leadingAnchor.constraint(equalTo: material.leadingAnchor),
            column.trailingAnchor.constraint(equalTo: material.trailingAnchor),
            column.topAnchor.constraint(equalTo: material.topAnchor),
            column.bottomAnchor.constraint(lessThanOrEqualTo: material.bottomAnchor),
        ])
        panel.contentView = material
        panel.center()
        return panel
    }

    private func showKeyboardTargets(_ expanded: Bool) {
        guard let scroll = keyboardTargetScroll, scroll.isHidden == expanded else { return }
        let frame = keyboardPanel.frame
        scroll.isHidden = !expanded
        keyboardPanel.setContentSize(NSSize(width: 520, height: expanded ? 322 : 224))
        keyboardPanel.setFrameTopLeftPoint(NSPoint(x: frame.minX, y: frame.maxY))
    }

    private func refreshKeyboardTargets() {
        let account = communityAccount
        let common = account?.commonTargets ?? []
        let legacy = account?.unified?.hasEnrollmentPlan == true ? [] : (account?.targets ?? [])
        var seen = Set<String>()
        let targets = (common + (ledger.targets ?? []) + legacy).filter { seen.insert($0.id).inserted }
        if !targets.contains(where: { $0.id == selectedKeyboardTarget }) {
            selectedKeyboardTarget = targets.count == 1 ? targets.first?.id : nil
        }
        let chosen = targets.first { $0.id == selectedKeyboardTarget }
        keyboardTargetChoice?.title = chosen?.displayName ?? (targets.isEmpty ? "등록된 Mac 없음" : "Mac 선택…")
        for view in keyboardTargets.arrangedSubviews { view.removeFromSuperview() }
        for target in targets {
            let button = PresentationButton(title: target.displayName) { [weak self] in
                guard let self, self.connecting == nil else { return }
                self.selectedKeyboardTarget = target.id
                self.keyboardTargetChoice?.title = target.displayName
                self.showKeyboardTargets(false)
                self.keyboardStatus.stringValue = "연결한 뒤 작성한 내용을 보낼 수 있습니다."
                self.updateKeyboardActions()
                self.keyboardDraft.focusComposer()
            }
            keyboardTargets.addArrangedSubview(button)
        }
        updateKeyboardActions()
    }

    private func updateKeyboardActions() {
        let target = selectedKeyboardTarget
        let canChoose = connecting == nil
        let trusted = target.flatMap(desktopTrustSelection) != nil
        keyboardTargetChoice?.isEnabled = canChoose && !keyboardTargets.arrangedSubviews.isEmpty
        keyboardTrustButton?.isHidden = target != nil && !trusted
        keyboardTrustButton?.isEnabled = canChoose && trusted
        keyboardLegacyButton?.isHidden = target == nil || trusted
        keyboardLegacyButton?.isEnabled = canChoose && target != nil
    }

    private func finishKeyboardPreparation(_ id: UUID?, in controller: SessionWindowController) -> Bool {
        guard let id, id == keyboardPreparationID else { return false }
        let moved = controller.showKeyboardOnly(draft: keyboardDraft)
        if moved { closeKeyboardPreparation() }
        else { say("작성한 내용은 원격 키보드 입력창에 남아 있습니다.") }
        return true
    }

    private func closeKeyboardPreparation() {
        guard let id = keyboardPreparationID else { return }
        keyboardPreparationID = nil
        if keyboardDraft.composingHere { keyboardPanel.makeFirstResponder(nil) }
        keyboardDraft.clear()
        showKeyboardTargets(false)
        keyboardPanel.orderOut(nil)
        if connecting?.keyboard == id { callOffConnecting("입력 연결을 취소했습니다.") }
    }

    func windowWillClose(_ notification: Notification) {
        if keyboardPreparationID != nil, notification.object as? NSWindow === keyboardPanel {
            closeKeyboardPreparation()
            startNextQueued()
        }
    }

    /// Quit: every session ends, and nothing waiting or in progress opens.
    func endAll() {
        inputRecoverySheet?.close()
        closeKeyboardPreparation()
        screenSelectionLifecycle.cancel(); pullAgain = false
        let open = book.tripAll()
        withdrawReconnect()
        callOffConnecting(ScreenTargetText.connectGuardTripped)
        for each in open { each.session.end(.here) }
    }

    private func remove(_ id: String, _ proof: HumanProof) {
        guard communityAccount?.commonPeer(id) == nil, let target = stored(id) else { return }
        // A connection to this Mac still in progress never opens: it is not connected, so B is only told by its own list.
        if connecting?.id == id { callOffConnecting(ScreenTargetText.removedHere) }
        book.dropQueued { $0 == id }
        startNextQueued()
        Task { [weak self] in
            guard let self else { return }
            var unenrolled = false
            if let open = self.book.value(for: id) {
                unenrolled = await open.session.unenroll(proof: proof)
                open.session.end(.here, text: unenrolled ? ScreenTargetText.unenrolled : nil)
            }
            do {
                try self.ledger.remove(id: target.id)
                self.say(unenrolled ? ScreenTargetText.unenrolled : ScreenTargetText.removedHere)
            } catch {
                self.say(ScreenTargetText.storeUnreadable)
            }
            self.refresh()
        }
    }

    /// 「Mac 추가…」: the registration sheet (PairingSheet.swift, DESIGN 6.3). Not while connecting or in a session: B
    /// closes its registration window when a session starts (SR-37), and one thing at a time here.
    private func presentPairing(communityName: String? = nil) {
        guard pairing == nil, connecting == nil, book.isEmpty else {
            say("열린 등록 창 또는 연결을 마친 뒤 Mac을 추가하세요."); return
        }
        let sheet = PairingSheetController(model: PairingSheetModel { [weak self] result, key, proof in
            guard let self else { return ScreenTargetText.storeUnreadable }
            return self.storePairing(result, key: key, proof)
        }, communityName: communityName)
        sheet.closed = { [weak self] in
            self?.pairing = nil
            self?.refresh()
        }
        pairing = sheet
        sheet.begin(on: window)
    }

    /// Keeps the Mac the sheet just paired with: a new row, or one that replaces the row for the same Mac (a new key;
    /// its saved address and route stay). `proof` is the hardware click that picked B's window. Returns why the row
    /// could not be kept, nil when it was.
    private func storePairing(_ result: ControllerPairingResult, key: ControllerKeyMaterial, _ proof: HumanProof) -> String? {
        do {
            let paired = try ViewerTarget(hostPublicKey: result.host.publicKey, name: result.hostName, controllerKeyBlob: key.blob,
                                          controllerPublicKey: key.signer.publicKey,
                                          state: result.state == .confirmed ? .confirmed : .needsCheck, pairedAt: Date())
            try ledger.update { targets in
                var row = paired
                if let previous = targets.first(where: { $0.id == paired.id }) {
                    if let address = previous.privateNetwork { row = row.savingAddress(address) }
                    row = row.choosingRoute(previous.route)
                }
                return targets.filter { $0.id != row.id } + [row]
            }
            say("‘\(ControllerPairingText.showable(result.hostName))’을(를) 추가했습니다")
            return nil
        } catch {
            say(ScreenTargetText.storeUnreadable)
            return "\(error)"
        }
    }

    /// A control ran by anything but this Mac's hardware while no session window has the keyboard: say so on the sheet
    /// when it is open, else on the list.
    func tellNotInFront(_ reason: ScreenInputRefusal = .notTheControl) {
        if communitySheet != nil { communityAccount?.inputRefused(reason) }
        else if let pairing { pairing.model.refused() } else { say(ScreenInputOriginText.notInFront) }
    }

    /// This Mac locked, slept or switched users: every session ends at once and none is resumed by itself, the connection
    /// still in progress never opens, and every waiting choice is dropped (Revision 7).
    func guardTripped() {
        inputRecoverySheet?.close()
        closeKeyboardPreparation()
        screenSelectionLifecycle.cancel() // Also invalidates IPC/auth reads before connecting is reserved.
        pullAgain = false // A reopen asked for before the lock pulls nothing after it.
        let open = book.tripAll()
        withdrawReconnect()
        callOffConnecting(ScreenTargetText.connectGuardTripped)
        for each in open { each.session.end(.guardTripped) }
        if !open.isEmpty { say(ViewerSelectionText.trippedAll(open.count)) }
        // A registration in progress ends too, and K_A with it: the person registers again in front of both Macs.
        pairing?.close()
    }
}

/// A document view whose rows start at the top.
final class FlippedView: NSView {
    override var isFlipped: Bool { true }
}
#endif
