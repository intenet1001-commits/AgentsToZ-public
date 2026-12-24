import AgentsToZCore
import ScreenControlCore
import SwiftUI
import UIKit

/// Presentation never authenticates or launches work. Each operation is a person's explicit button action.
struct CommunityActionsView: View {
    var fleetOnly = false
    var remoteWork = false
    var browserOnly = false
    var onOpenWorkspace: ((Bool) -> Void)?
    @AppStorage("agentsToZ.browser.lastMacEnrollment") private var lastBrowserMac = ""
    @State private var workSelection = ""
    @State private var browserContinuation: ContinuedBrowserPage?
    @State private var workViewing: MobileCommunityScreenTarget?
    @State private var showWorkFleet = false
    @Environment(\.dismiss) private var dismiss
    @State private var actions = MobileCommunityActions()
    @State private var title = ""
@State private var goal = ""
@State private var task = ""
@State private var instruction = ""
@State private var evaluation = ""
    @State private var agentRequest = ""
    @State private var workDrafts: [String:String] = [:]
@State private var browserValue = ""
    @State private var agent = "codex"
    @State private var model = ""
    @State private var provider = ""
    @State private var effort = ""
    @State private var cancelConfirmation = false
    /// 「AI 멈추고 Mac에서 직접 하기」 asks once before it stops the AI; set only by that button.
    @State private var takeConfirmation = false
    /// 「바꾸기」 on the one-line Mac row: shows the sign-in line and the Mac list again while connected.
    @State private var changingBrowserMac = false
    /// 「구성 수정」 keeps what the person typed: the plan is read again from these rows, never rebuilt from a reply.
    @State private var planMembers: [MobileTeamPlanRequest] = [.init()]
    @State private var memberInstruction: [String:String] = [:]
    /// Which member a stop addresses; nil is the whole team. Set only by the button that opens the confirmation.
    @State private var cancelMember: String?
    @State private var enrolling = false
    @State private var fleetQuestion = ""
    @State private var ceoMessage = ""
    @State private var fleetChosen: Set<String> = []
    private func human() { actions.humanAction(at:Date(),tick:.now) }
    var body: some View {
        if ScreenCommunityAuthority.configured != nil {
            configuredActions
        } else {
            NavigationStack {
                List {
                    ScreenCommunityUnavailableSection()
                    if remoteWork { workspaceLinks }
                }
                .navigationTitle(navigationTitle)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("닫기") { dismiss() } } }
            }
        }
    }

    private var navigationTitle: String {
        browserOnly ? "Mac 브라우저" : remoteWork ? "원격 작업" : fleetOnly ? "CEO · 여러 Mac" : "커뮤니티 기능"
    }

    private var configuredActions: some View {
        NavigationStack {
            ScrollViewReader { scroll in
            Form {
                // 2026-12-01 phone audit: 「Mac 브라우저」 opened on a sign-in line, a Mac list and a footer while the thing the
                // person came for (what the AI waits for) sat below them. Once connected, that card is the first section and the
                // rest collapses into one line 「<Mac> · 연결됨 · 바꾸기」.
                if browserFocus {
                    browserTab
                    browserMacLine
                } else {
                // 「바꾸기」 opened the Mac list: one row goes back to the focused card without reconnecting.
                if browserOnly && actions.connected && actions.purpose == .browser && changingBrowserMac {
                    Section {
                        Button("그대로 두기") { changingBrowserMac = false }.frame(minHeight: 44)
                            .accessibilityIdentifier("browserMacKeep")
                    }
                }
                // 2026-11-08, iPhone 17 Pro: a 「사용할 기능」 picker came first and emptied the Mac list on every switch, so each
                // feature read as its own step. One start now lists every approved Mac with its features; a tap connects.
                Section {
                    Text(actions.message).font(.subheadline).foregroundStyle(.secondary).accessibilityIdentifier("communityActionsStatus")
                    // A start that this device's approval cannot cover is disabled: the hint below names the missing
                    // feature and its button asks for it. Pressing it used to spend Face ID and end in a lookup error.
                    if browserOnly && actions.workUseReady {
                        Button("Mac 브라우저 새로고침", systemImage: "arrow.clockwise") {
                            human(); Task { await startBrowser(reuseOnly: true) }
                        }.disabled(actions.busy || actions.startNeedsApproval(only: .browser))
                    } else if remoteWork && actions.workUseReady {
                        Button("Mac 목록 새로고침", systemImage: "arrow.clockwise") {
                            human(); Task { await actions.start(reuseOnly: true, includeScreen: true) }
                        }.disabled(actions.busy)
                    } else {
                        Button(MobileScreenCommunity.startUseAction,systemImage:"person.badge.key") {
                            human(); Task { if browserOnly { await startBrowser() } else { await actions.start(includeScreen: remoteWork) } }
                        }
                            .disabled(actions.busy || actions.startNeedsApproval(includeScreen: remoteWork, only: browserOnly ? .browser : nil))
                            .accessibilityIdentifier("communityActionsStart")
                    }
                    if (browserOnly ? actions.missingPurposes.contains(.browser) : !actions.missingPurposes.isEmpty) && (!remoteWork || !actions.workUseReady) {
                        Text(actions.approvalHint).font(.caption).foregroundStyle(.secondary)
                            .accessibilityIdentifier("communityActionsApprovalHint")
                        Button(actions.approvalButtonTitle,systemImage:"checkmark.seal") { actions.prepareAllFeatures(); enrolling = true }
                            .disabled(actions.busy).accessibilityIdentifier("communityActionsRequestAll")
                    }
                } footer: { Text("한 번 인증하면 Mac·기능을 바꿔도 다시 인증하지 않습니다. 60분 동안 조작이 없거나 기기를 잠그면 끝납니다.") }
                }
                if remoteWork { remoteWorkPicker }
                ForEach(fleetOnly || remoteWork || browserFocus ? [] : actions.macs,id:\.body.deviceId) { mac in
                    Section(mac.body.name) {
                        ForEach(actions.offers[mac.body.deviceId] ?? [],id:\.self) { feature in
                            Button { human(); Task { await connectFeature(feature, to: mac) } } label: {
                                HStack {
                                    Label(feature.title,systemImage:Self.symbol(feature))
                                    Spacer()
                                    if actions.connected && actions.selectedTarget == mac.body.deviceId && actions.purpose == feature {
                                        Image(systemName:"checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("연결됨")
                                    }
                                }
                            }
                            .disabled(actions.busy).accessibilityIdentifier("communityAction-\(feature.rawValue)-\(mac.body.deviceId)")
                        }
                    }
                }
                if !fleetOnly && actions.connected && (!remoteWork || actions.selectedEnrollment == selectedWorkMac?.body.enrollmentId) {
                    if !browserFocus { Section {
                        Text("\(connectedName) · \(actions.purpose.title)").font(.headline).id(Self.connectedID)
                        if actions.commands.isEmpty { Text("이 Mac에서 아직 연결된 기능이 없습니다. Mac의 기능 허용 상태를 확인하세요.") }
                        Button("연결 닫기") { human(); Task { await actions.disconnect() } }.disabled(actions.busy)
                    } header: { Text("연결됨") } }
                    if !actions.choices.isEmpty {
                        Section(actions.purpose == .teams ? "이 Mac이 허용한 프로젝트":"현재 허용된 대상") {
                            ForEach(actions.choices) { choice in
                                Button { human(); Task { await actions.choose(choice.id) } } label: {
                                    HStack { Text(choice.label); Spacer(); if actions.contextID == choice.id { Image(systemName:"checkmark") } }
                                }.disabled(actions.busy)
                            }
                            if actions.choicesHaveMore { Button("다음 대상 보기") { human(); Task { await actions.nextChoices() } }.disabled(actions.busy) }
                            if actions.choiceLimitReached { Text("이 화면에는 최대 200개까지 표시합니다.").font(.caption).foregroundStyle(.secondary) }
                        }
                    }
                    if actions.purpose == .teams { teams }
                    else if actions.purpose == .agentSettings { settings }
                    else if actions.purpose == .browser { browser }
                    else { approvalsEntry; agentActions }
                    if !actions.detail.isEmpty { Section("현재 상태") { Text(actions.detail).font(.subheadline).textSelection(.enabled) } }
                }
                if remoteWork && actions.workUseReady && (actions.fleetMacs.count > 1 || actions.fleet != nil) {
                    Section {
                        Button(showWorkFleet ? "여러 Mac 질문 접기" : "여러 Mac에 묻기", systemImage: "rectangle.on.rectangle") { showWorkFleet.toggle() }
                    }
                }
                if fleetOnly && !actions.fleetMacs.isEmpty { ceoAsk }
                if (!remoteWork || showWorkFleet) && (actions.fleetMacs.count > (fleetOnly ? 0 : 1) || actions.fleet != nil) { fleetAsk }
                if fleetOnly && !actions.macs.isEmpty && actions.fleetMacs.isEmpty {
                    Text("현재 OPS를 사용할 수 있는 Mac이 없습니다. 각 Mac의 커뮤니티 기능 허용 상태를 확인하세요.")
                }
                if !browserOnly && !actions.records.isEmpty {
                    Section("이 기기의 원래 작업 기록") {
                        ForEach(actions.records) { record in
                            VStack(alignment:.leading,spacing:8) {
                                Text("\(record.targetName) · \(record.purpose.title)").font(.headline)
                                Text(record.phase == .consumed ? "요청 영수증 확인" : record.phase == .accepted ? "응답 저장됨 · 수령 확인 필요":"결과 확인 필요 · 다시 실행하지 않음").font(.caption).foregroundStyle(.secondary)
                                if record.phase == .consumed {
                                    if record.purpose == .teams || record.purpose == .agent {
                                        Button("원래 작업 열기") {
                                            human(); Task { await actions.openRecordedResult(record) }
                                        }.disabled(actions.busy || remoteWork && !workMacs.contains { $0.body.enrollmentId == record.targetEnrollmentID })
                                    }
                                    Button("수령한 영수증 정리") { actions.forget(record) }.disabled(actions.busy)
                                }
                                else { Button("원래 작업 결과 조회") { human(); Task { await actions.recover(record) } }.disabled(actions.busy) }
                            }
                            // Two buttons share this row: without a borderless style one tap fires both.
                            .buttonStyle(.borderless).padding(.vertical,4)
                        }
                    }
                }
            }
            .onChange(of:actions.connected) { _, connected in
                if connected { changingBrowserMac = false }
                if connected && !browserFocus { withAnimation { scroll.scrollTo(Self.connectedID,anchor:.top) } }
            }
            }
            .background(CommunityActionsHumanEvents { kind,date,tick in actions.humanEvent(kind:kind,at:date,tick:tick) })
            .navigationTitle(navigationTitle)
            .task {
                if browserOnly { await startBrowser(reuseOnly: true) }
                if fleetOnly { await actions.start(reuseOnly: true) }
                if remoteWork { await actions.start(reuseOnly: true, includeScreen: true) }
            }
            .onChange(of: workMacs.map(\.body.enrollmentId), initial: true) { _, ids in
                if remoteWork && !ids.contains(workSelection) { workSelection = ids.count == 1 ? ids[0] : "" }
            }
            // The picker follows the channel that actually opened: a recorded task reopens its own Mac, and the row
            // above the request always names the enrollment the request will reach.
            .onChange(of: actions.selectedEnrollment) { _, enrollment in
                if remoteWork, let enrollment { workSelection = enrollment }
            }
            .fullScreenCover(item: $workViewing) { target in
                ScreenViewerReopening { reopen in
                    let qr = ScreenMacStore.load().first { $0.id == target.id && $0.communityID == nil }
                    return ScreenViewerView(mac: target.mac, communityTarget: target.peer, qrMac: qr, nearbyFirst: false, reopen: reopen)
                }
            }
            .toolbar { ToolbarItem(placement:.cancellationAction) { Button("닫기") { dismiss() } } }
            .onDisappear { Task { await actions.disconnect() } }
            .confirmationDialog(cancelMember == nil ? "이 모바일에서 시작한 팀을 중지할까요?":"이 팀원만 중지할까요?",isPresented:$cancelConfirmation,titleVisibility:.visible) {
                Button(cancelMember == nil ? "팀 중지":"이 팀원 중지",role:.destructive) {
                    let member = cancelMember
                    human(); Task { if let member { await actions.cancelTeam(member:member) } else { await actions.cancelTeam() } }
                }
            }
            .sheet(item:$browserContinuation) { page in
                MobileAZBrowser(initialURL: page.url)
            }
            .sheet(isPresented:$enrolling) { ScreenUnifiedEnrollmentView() }
        }
    }
    private var workMacs: [CommunityAuthorization] {
        guard remoteWork, actions.workUseReady else { return [] }
        var seen = Set<String>()
        return (actions.macs + actions.workScreens.map(\.peer)).filter { $0.isCurrent() && seen.insert($0.body.enrollmentId).inserted }
    }

    private var selectedWorkMac: CommunityAuthorization? {
        workMacs.first { $0.body.enrollmentId == workSelection }
    }

    /// 「같은 이름의 Mac 두 대도 실제 등록별로 구분한다」: two Macs sharing a name are told apart by their enrollment, and the
    /// same label is used wherever a request names its target — the last confirmation before anything is sent.
    private func workMacLabel(_ mac: CommunityAuthorization) -> String {
        workMacs.filter { $0.body.name == mac.body.name }.count > 1
            ? "\(mac.body.name) · \(mac.body.enrollmentId.suffix(4))" : mac.body.name
    }

    @ViewBuilder private var remoteWorkPicker: some View {
        if !workMacs.isEmpty {
            Section("공통 등록 Mac") {
                Picker("Mac", selection: $workSelection) {
                    Text("선택하세요").tag("")
                    ForEach(workMacs, id: \.body.enrollmentId) { mac in
                        Text(workMacLabel(mac)).tag(mac.body.enrollmentId)
                    }
                }.disabled(actions.busy).accessibilityIdentifier("remoteWorkMacPicker")
                if let mac = selectedWorkMac {
                    let features = actions.macs.contains { $0.body.enrollmentId == mac.body.enrollmentId }
                        ? actions.offers[mac.body.deviceId] ?? [] : []
                    if features.contains(.agent) { workAction("AI에 맡기기", "sparkles", .agent, mac) }
                    if features.contains(.browser) { workAction("Mac 브라우저", "safari", .browser, mac) }
                    if let screen = actions.workScreens.first(where: { $0.peer.body.enrollmentId == mac.body.enrollmentId }) {
                        let control = actions.canControlWorkScreen && screen.peer.body.capabilities.contains(.receiveControl)
                        Button(control ? "직접 조작" : "화면 보기", systemImage: "display") {
                            human(); Task { workViewing = await actions.openWorkScreen(mac) }
                        }.disabled(actions.busy).accessibilityIdentifier("remoteWorkScreen")
                    }
                    if features.contains(.teams) { workAction("팀 프로젝트 열기", "person.3", .teams, mac) }
                }
            }
        }
        workspaceLinks
    }

    @ViewBuilder private var workspaceLinks: some View {
        if let onOpenWorkspace {
            Section {
                Button("업무 스레드", systemImage: "text.bubble") { onOpenWorkspace(true); dismiss() }
                    .accessibilityIdentifier("remoteWorkOpenThreads")
                Button("대화 세션", systemImage: "terminal") { onOpenWorkspace(false); dismiss() }
            } header: { Text("기존 작업 공간") } footer: { Text("기존 작업 공간에 연결된 Mac과 프로젝트를 사용합니다.") }
        }
    }

    private func workAction(_ label: String, _ icon: String, _ purpose: CommunityMobileControlPurpose, _ mac: CommunityAuthorization) -> some View {
        Button(label, systemImage: icon) {
            human(); Task { await connectFeature(purpose, to: mac, preselectSingleTarget: true) }
        }.disabled(actions.busy).accessibilityIdentifier("remoteWork-\(purpose.rawValue)")
    }

    private func startBrowser(reuseOnly: Bool = false) async {
        await actions.start(reuseOnly: reuseOnly, only: .browser)
        let allowed = actions.macs.filter { $0.isCurrent() && actions.offers[$0.body.deviceId]?.contains(.browser) == true }
        if let mac = allowed.first(where: { $0.body.enrollmentId == lastBrowserMac }) ?? (allowed.count == 1 ? allowed[0] : nil) {
            await connectFeature(.browser, to: mac)
        }
    }

    /// 「Mac 브라우저」 from the main entry lists the Mac's tabs only when the Mac offers the `waiting` read, and then picks
    /// the single tab (or the one whose AI waits), so 「허용」 is reachable without a tab pick. Connecting never opens a page on
    /// this iPhone by itself: 「이 iPhone에서 페이지 열기」 stays an explicit button.
    private func connectFeature(_ purpose: CommunityMobileControlPurpose, to mac: CommunityAuthorization, preselectSingleTarget: Bool = false) async {
        await actions.connect(mac.body.deviceId, purpose: purpose, expectedEnrollment: mac.body.enrollmentId, preselectSingleTarget: preselectSingleTarget,
                              loadContexts: !browserOnly, preselectBrowserWait: browserOnly)
        guard purpose == .browser, actions.purpose == .browser, actions.connected, actions.selectedEnrollment == mac.body.enrollmentId else { return }
        lastBrowserMac = mac.body.enrollmentId
    }
    /// Connected from 「Mac 브라우저」: the waiting card leads and the sign-in line, Mac list and footer fold into one row.
    private var browserFocus: Bool { browserOnly && actions.connected && actions.purpose == .browser && !changingBrowserMac }
    private var browserMacLine: some View {
        Section {
            HStack(spacing:8) {
                Text("\(connectedName) · 연결됨").font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                    .accessibilityIdentifier("browserMacLine")
                Spacer(minLength:8)
                Button("바꾸기") { changingBrowserMac = true }.buttonStyle(.borderless).frame(minHeight: 44)
                    .accessibilityIdentifier("browserMacChange")
            }
        }
    }

    private static let connectedID = "communityActionsConnected"
    private var connectedName: String {
        if remoteWork, let enrollment = actions.selectedEnrollment,
           let mac = workMacs.first(where: { $0.body.enrollmentId == enrollment }) { return workMacLabel(mac) }
        return actions.macs.first { $0.body.deviceId == actions.selectedTarget }?.body.name ?? "Mac"
    }
    private static func symbol(_ feature: CommunityMobileControlPurpose) -> String {
        switch feature { case .agent: "bubble.left.and.text.bubble.right"; case .teams: "person.3"; case .agentSettings: "gauge.with.dots.needle.67percent"; case .browser: "safari" }
    }
    private var workRequestDraft: Binding<String> {
        guard remoteWork else { return $agentRequest }
        let enrollment = workSelection
        return Binding(get: { workDrafts[enrollment] ?? "" }, set: { workDrafts[enrollment] = $0 })
    }

    /// 결재함 (P3, 2026-12-11): reachable from the OPS feature of a Mac that offers it; hidden for older Macs.
    @ViewBuilder private var approvalsEntry: some View {
        if actions.offersApprovals {
            Section("결재") {
                NavigationLink {
                    ApprovalInboxView(actions: actions, human: human)
                } label: {
                    let waiting = actions.approvalCards().filter { $0.review != nil }.count
                    HStack { Label("결재함", systemImage: "checkmark.seal"); Spacer(); if waiting > 0 { Text("\(waiting)").font(.caption.bold()).padding(.horizontal, 8).padding(.vertical, 2).background(.red, in: Capsule()).foregroundStyle(.white) } }
                }
            }
            .task(id: actions.selectedTarget) { await actions.loadApprovals() }
        }
    }

    private var agentActions: some View {
        Group { if actions.contextID != nil {
            Section(remoteWork ? "\(connectedName) · OPS 요청" : "이 Mac의 OPS에 요청") {
                let draft = workRequestDraft
                Text("Mac에서 구성한 현재 OPS가 처리합니다. 요청 접수와 실제 완료는 상태 조회로 구분합니다.").font(.caption).foregroundStyle(.secondary)
                TextField("요청할 작업", text: draft, axis: .vertical).lineLimit(3...8)
                Button(remoteWork ? "\(connectedName)에 요청 보내기" : "OPS에 요청 보내기") {
                    let text = draft.wrappedValue
                    human(); Task { await actions.submitAgent(text) }
                }.disabled(!actions.supports("submit",mode:"effect") || draft.wrappedValue.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                if actions.agentRef != nil { Button("원래 요청 상태 조회") { human(); Task { await actions.refreshSelection() } }.disabled(!actions.supports("status",mode:"query")) }
                ForEach(["result","evidence","message"],id:\.self) { field in
                    if let page = actions.agentPages[field] {
                        Text(field == "result" ? "결과":field == "evidence" ? "확인 근거":"안내").font(.headline)
                        Text(page.text).textSelection(.enabled)
                        if page.nextOffset != nil { Button("다음 내용 보기") { human(); Task { await actions.readAgent(field) } }.disabled(!actions.supports("read",mode:"query")) }
                    }
                }
            }
        } }
    }
    /// 「아젠투지 CEO」: the person says it once; one Mac works as the CEO and hands the work to the others (src/ceoRole.ts).
    @ViewBuilder private var ceoAsk: some View {
        Section {
            Text("CEO에게만 말하면 켜진 Mac 하나가 CEO가 되어 각 Mac의 상황을 살피고, 맞는 Mac에 일을 나눠 맡긴 뒤 Mac별로 보고합니다.").font(.caption).foregroundStyle(.secondary)
            TextField("CEO에게 할 말",text:$ceoMessage,axis:.vertical).lineLimit(2...6).accessibilityIdentifier("ceoAskMessage")
            Button("CEO에게 보내기",systemImage:"person.crop.circle.badge.checkmark") {
                let text = ceoMessage
                human(); Task { await actions.askCeo(text,preferred:actions.selectedTarget) }
            }
                .disabled(actions.busy || ceoMessage.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || !actions.fleetCanAskAgain)
                .accessibilityIdentifier("ceoAskSend")
        } header: { Text("아젠투지 CEO") } footer: {
            Text("받을 Mac이 꺼져 있어 보내지 못했을 때만 다음 Mac으로 갑니다. 결과를 모르는 요청은 다른 Mac에 다시 보내지 않습니다. CEO의 답은 아래 카드에 나옵니다.")
        }
    }
    /// 「등록된 모든 Mac에 같은 질문」: one ordinary OPS request per chosen Mac, each answer on its own card. Nothing is merged.
    @ViewBuilder private var fleetAsk: some View {
        Section {
            ForEach(actions.fleetMacs,id:\.deviceID) { mac in
                Toggle(mac.name,isOn:Binding(get:{ fleetChosen.contains(mac.deviceID) },
                                             set:{ on in if !on { fleetChosen.remove(mac.deviceID) } else if fleetChosen.count < FleetAskLedger.maximumMacs { fleetChosen.insert(mac.deviceID) } }))
                    .disabled(actions.busy || (!fleetChosen.contains(mac.deviceID) && fleetChosen.count >= FleetAskLedger.maximumMacs))
            }
            if actions.fleetMacs.count > FleetAskLedger.maximumMacs { Text("한 번에 \(FleetAskLedger.maximumMacs)대까지 고를 수 있습니다.").font(.caption).foregroundStyle(.secondary) }
            TextField(fleetOnly ? "선택한 Mac에 물을 질문" : "모든 Mac에 물을 질문",text:$fleetQuestion,axis:.vertical).lineLimit(2...6).accessibilityIdentifier("fleetAskQuestion")
            Button("고른 Mac마다 따로 보내기",systemImage:"paperplane") { human(); Task { await actions.askFleet(fleetQuestion,deviceIDs:fleetChosen) } }
                .disabled(actions.busy || fleetChosen.isEmpty || fleetQuestion.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || !actions.fleetCanAskAgain)
                .accessibilityIdentifier("fleetAskSend")
            if !actions.fleetCanAskAgain { Text("기다리는 답이나 결과를 확인할 요청이 있어 새 질문은 카드를 닫은 뒤 보낼 수 있습니다.").font(.caption).foregroundStyle(.secondary) }
            if !actions.fleetMessage.isEmpty { Text(actions.fleetMessage).font(.subheadline).foregroundStyle(.secondary).accessibilityIdentifier("fleetAskStatus") }
        } header: { Text(fleetOnly ? "등록된 Mac 고르기" : "등록된 모든 Mac에 같은 질문") } footer: {
            Text("Mac마다 그 Mac의 OPS가 따로 답합니다. 보내기 직전에 Mac마다 새 요청 번호를 만들고, 결과를 모르는 요청은 다시 보내지 않고 원래 요청의 결과만 조회합니다. 답을 하나로 합치지 않습니다.")
        }
        .onChange(of:actions.fleetMacs.map(\.deviceID),initial:true) { _, ids in
            if !fleetOnly && !remoteWork && fleetChosen.isEmpty { fleetChosen = Set(ids.prefix(FleetAskLedger.maximumMacs)) }
            else { fleetChosen = fleetChosen.intersection(ids) }
        }
        if let fleet = actions.fleet {
            ForEach(fleet.entries) { entry in fleetCard(entry) }
            Section {
                if fleet.entries.contains(where: { $0.state == .accepted || $0.state == .answered }) {
                    Button("모든 답 확인",systemImage:"arrow.clockwise") { human(); Task { await actions.fleetCheckAnswers() } }.disabled(actions.busy)
                }
                if !fleet.unsent.isEmpty {
                    Button("보내지 못한 Mac에 다시 보내기") { human(); Task { await actions.fleetSendUnsent() } }.disabled(actions.busy)
                }
                Button("질문 카드 닫기") { actions.fleetClear() }.disabled(actions.busy)
            } footer: { Text("「다시 보내기」는 아무것도 보내지 못한 Mac에만 갑니다. 카드를 닫아도 각 Mac의 원래 요청은 「이 기기의 원래 작업 기록」에 남습니다.") }
        }
    }
    private func fleetCard(_ entry: FleetAskLedger.Entry) -> some View {
        Section {
            LabeledContent("상태",value:Self.fleetState(entry))
            if !entry.conclusion.isEmpty {
                VStack(alignment:.leading,spacing:4) {
                    Text("결론").font(.headline)
                    Text(entry.conclusion).textSelection(.enabled)
                    if entry.conclusionTruncated { Text("일부만 보입니다 · 전체는 그 Mac에서 확인하세요.").font(.caption).foregroundStyle(.secondary) }
                }
            }
            if entry.state == .answered || !entry.evidence.isEmpty {
                VStack(alignment:.leading,spacing:4) {
                    Text("근거").font(.headline)
                    if entry.evidence.isEmpty { Text("근거 없음").foregroundStyle(.secondary) }
                    ForEach(Array(entry.evidence.enumerated()),id:\.offset) { _, line in
                        HStack(alignment:.firstTextBaseline,spacing:6) {
                            if line.unverified { Text("미확인").font(.caption.bold()).foregroundStyle(.orange) }
                            Text(line.text).textSelection(.enabled)
                        }
                    }
                    if entry.evidenceTruncated { Text("근거 일부만 보입니다.").font(.caption).foregroundStyle(.secondary) }
                }
            }
            if !entry.note.isEmpty { Text(entry.note).font(.caption).foregroundStyle(.secondary) }
            if entry.state == .accepted || entry.state == .answered {
                Button("답 확인") { human(); Task { await actions.fleetCheckAnswers(only:entry.deviceID) } }.disabled(actions.busy)
            } else if entry.state == .unknown {
                Button("원래 요청 결과만 조회") { human(); Task { await actions.fleetReadReceipt(entry.deviceID) } }.disabled(actions.busy)
            }
        } header: { Text("다른 기기의 답 · \(entry.name)") }
        .accessibilityIdentifier("fleetAnswer-\(entry.deviceID)")
    }
    private static func fleetState(_ entry: FleetAskLedger.Entry) -> String {
        switch entry.state {
        case .ready: "보내기 전"
        case .sending: "보내는 중"
        case .accepted: "받음 · \(FleetAskLedger.progressLabel(entry.progress))"
        case .answered: FleetAskLedger.progressLabel(entry.progress)
        case .unknown: "결과 확인 필요 · 다시 보내지 않음"
        case .refused: "Mac이 받지 않음"
        case .notSent: "보내지 못함"
        }
    }
    private var teams: some View {
        Group {
            if actions.contextID != nil && actions.supports("plan",mode:"query") { teamPlanning }
            else if actions.contextID != nil && actions.supports("create",mode:"effect") {
                Section("새 팀 작업") {
                    TextField("팀 이름",text:$title)
                    TextField("팀 목표",text:$goal,axis:.vertical).lineLimit(2...5)
                    Picker("사용할 AI",selection:$agent) { Text("Codex").tag("codex"); Text("Claude").tag("claude"); Text("Hermes").tag("hermes"); Text("Antigravity").tag("agy") }
                    TextField("모델 · 비우면 해당 AI의 현재 기본값",text:$model).textInputAutocapitalization(.never).autocorrectionDisabled()
                    if agent == "hermes" { TextField("공급자 · 비우면 현재 기본값",text:$provider).textInputAutocapitalization(.never).autocorrectionDisabled() }
                    TextField("에포트 · 해당 AI가 지원하는 값",text:$effort).textInputAutocapitalization(.never).autocorrectionDisabled()
                    TextField("팀원에게 맡길 작업",text:$task,axis:.vertical).lineLimit(3...8)
                    Button("선택한 AI로 팀 작업 시작") { human(); Task { await actions.createTeam(title:title,goal:goal,agent:agent,model:model,provider:provider,effort:effort,task:task) } }
                        .disabled(title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || goal.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || task.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                }
            }
            if actions.teamRef != nil {
                Section("이 모바일이 시작한 팀") {
                    Button("팀 상태 조회") { human(); Task { await actions.refreshSelection() } }.disabled(!actions.supports("status",mode:"query"))
                        .accessibilityIdentifier("teamStatusRead")
                    if actions.teamMembers.isEmpty {
                        TextField("추가 지시",text:$instruction,axis:.vertical).lineLimit(2...6)
                        Button("팀에 지시 보내기") { human(); Task { await actions.instruct(instruction) } }.disabled(!actions.supports("instruct",mode:"effect") || instruction.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                    }
                    Button("팀 전체 중지",role:.destructive) { cancelMember = nil; cancelConfirmation = true }.disabled(!actions.supports("cancel",mode:"effect"))
                }
                // Each member's own evidence: what it reports, whether the instruction was really delivered, and its state.
                ForEach(actions.teamMembers) { member in
                    Section("\(member.name) · \(member.agent)\(member.role == "reviewer" ? " · 검토":"")") {
                        LabeledContent("상태",value:member.state)
                        LabeledContent("전달",value:member.delivery)
                        if let report = member.report { Text(report).font(.subheadline).textSelection(.enabled) }
                        TextField("이 팀원에게 보낼 지시",text:instructionDraft(member.id),axis:.vertical).lineLimit(2...6)
                        Button("이 팀원에게 보내기") {
                            let text = memberInstruction[member.id] ?? ""
                            human(); Task { await actions.instruct(text,member:member.id) }
                        }
                        .disabled(!actions.supports("instruct",mode:"effect") || (memberInstruction[member.id] ?? "").trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                        .accessibilityIdentifier("teamMemberInstruct-\(member.id)")
                        Button("이 팀원 중지",role:.destructive) { cancelMember = member.id; cancelConfirmation = true }.disabled(!actions.supports("cancel",mode:"effect"))
                    }
                }
            }
        }
    }
    private func instructionDraft(_ member: String) -> Binding<String> {
        Binding(get: { memberInstruction[member] ?? "" }, set: { memberInstruction[member] = $0 })
    }
    private var planIncomplete: Bool {
        title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || goal.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty
            || planMembers.contains { $0.task.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty }
    }
    /// 「팀 계획 · 시작 전에 확인」 (docs/design/mobile-remote-work-2026-11-09 §2): the composition is written here, the Mac
    /// answers with the plan it can actually start, and only then does 「팀 시작」 appear.
    @ViewBuilder private var teamPlanning: some View {
        if let plan = actions.teamPlan, actions.teamRef == nil {
            Section {
                LabeledContent("프로젝트",value:plan.project)
                ForEach(plan.members) { member in
                    LabeledContent("\(member.name) · \(member.agent)",value:member.role == "reviewer" ? "검토":"작업")
                    Text(member.task).font(.caption).foregroundStyle(.secondary)
                }
                Text("이 계획은 \(max(1,plan.expiresInSeconds / 60))분 안에 시작할 수 있습니다. 시간이 지나면 계획을 다시 확인합니다.")
                    .font(.caption).foregroundStyle(.secondary)
                Button("팀 시작",systemImage:"play.circle") { human(); Task { await actions.startPlannedTeam() } }
                    .disabled(!actions.supports("create",mode:"effect")).accessibilityIdentifier("teamPlanStart")
                Button("구성 수정") { actions.forgetPlan() }.disabled(actions.busy).accessibilityIdentifier("teamPlanEdit")
            } header: { Text("팀 계획 · \(title)") } footer: { Text("확인한 이 계획 그대로 시작합니다. 대상·역할을 바꾸면 계획을 다시 확인합니다.") }
            if !actions.planExcluded.isEmpty { planExclusions }
        } else if actions.teamRef == nil {
            Section("새 팀 작업") {
                TextField("팀 이름",text:$title)
                TextField("팀 목표",text:$goal,axis:.vertical).lineLimit(2...5)
            }
            ForEach($planMembers) { $member in
                Section("팀원 \((planMembers.firstIndex { $0.id == member.id } ?? 0) + 1)") {
                    Picker("사용할 AI",selection:$member.agent) { Text("Codex").tag("codex"); Text("Claude").tag("claude"); Text("Hermes").tag("hermes"); Text("Antigravity").tag("agy") }
                    Picker("역할",selection:$member.role) { Text("작업").tag("worker"); Text("검토").tag("reviewer") }
                    TextField("이 팀원에게 맡길 작업",text:$member.task,axis:.vertical).lineLimit(2...6)
                    TextField("모델 · 비우면 해당 AI의 현재 기본값",text:$member.model).textInputAutocapitalization(.never).autocorrectionDisabled()
                    if member.agent == "hermes" { TextField("공급자 · 비우면 현재 기본값",text:$member.provider).textInputAutocapitalization(.never).autocorrectionDisabled() }
                    TextField("에포트 · 해당 AI가 지원하는 값",text:$member.effort).textInputAutocapitalization(.never).autocorrectionDisabled()
                    if planMembers.count > 1 {
                        Button("이 팀원 빼기",role:.destructive) { planMembers.removeAll { $0.id == member.id } }
                    }
                }
            }
            Section {
                if planMembers.count < MobileTeamPlan.maximumMembers {
                    Button("팀원 추가",systemImage:"person.badge.plus") { planMembers.append(.init()) }.accessibilityIdentifier("teamPlanAddMember")
                }
                Button("계획 확인",systemImage:"list.bullet.rectangle") {
                    human(); Task { await actions.planTeam(title:title,goal:goal,members:planMembers) }
                }.disabled(actions.busy || planIncomplete).accessibilityIdentifier("teamPlanConfirm")
            } footer: { Text("계획 확인은 아무것도 시작하지 않습니다. 이 Mac이 시작할 수 있는 팀원과 제외된 팀원을 먼저 보여 줍니다.") }
            if !actions.planExcluded.isEmpty { planExclusions }
        }
    }
    private var planExclusions: some View {
        Section("제외된 팀원") {
            ForEach(actions.planExcluded) { excluded in
                VStack(alignment:.leading,spacing:4) {
                    Text(excluded.agent).font(.headline)
                    Text(excluded.reason).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }
    private var settings: some View {
        Group { if actions.contextID != nil {
            Section("CLI 에포트") {
                Text("Mac의 auto·recommend·off와 수동 고정 설정을 유지합니다. 모델·공급자·계정을 자동 교체하지 않습니다.").font(.caption).foregroundStyle(.secondary)
                Button("현재 정책 확인") { human(); Task { await actions.refreshSelection() } }.disabled(!actions.supports("status",mode:"query"))
                if !actions.effortLabel.isEmpty { LabeledContent("현재 에포트",value:actions.effortLabel).accessibilityIdentifier("communityEffortLabel") }
                Text(MacEffortLabel.changesOnThatMac).font(.caption).foregroundStyle(.secondary)
                TextField("평가할 작업",text:$evaluation,axis:.vertical).lineLimit(3...8)
                Button("기존 정책으로 재평가") { human(); Task { await actions.evaluate(evaluation) } }.disabled(!actions.supports("evaluate",mode:"effect") || evaluation.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
            }
        } }
    }
    /// F12: what the AI waits for, and the two answers this phone has — 「결제 한 번 허용」 for one paused action, and
    /// 「AI 멈추고 Mac에서 직접 하기」 behind one confirmation. A page dialog is only shown; it is answered on the Mac.
    /// Both answers are full-width, at least 44 points tall, and drawn as buttons, never as a plain text line.
    @ViewBuilder private func browserWait(_ waiting: MobileBrowserWaiting) -> some View {
        VStack(alignment:.leading,spacing:10) {
            Text(waiting.headline).font(.headline).accessibilityIdentifier("browserWaitHeadline")
            ForEach(Array(waiting.lines.enumerated()),id:\.offset) { _, line in Text(line).font(.callout).foregroundStyle(.secondary) }
            if waiting.canApprove {
                Button { human(); Task { await actions.approveBrowserWait() } } label: {
                    Text(waiting.approveLabel).frame(maxWidth: .infinity).frame(minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .disabled(actions.busy || !actions.supports("approve",mode:"effect")).accessibilityIdentifier("browserWaitApprove")
            }
            if waiting.isWaiting {
                Button(role:.destructive) { takeConfirmation = true } label: {
                    Text(MobileBrowserWaiting.takeActionName).frame(maxWidth: .infinity).frame(minHeight: 44)
                }
                .buttonStyle(.bordered)
                .disabled(actions.busy || !actions.supports("take",mode:"effect")).accessibilityIdentifier("browserWaitTake")
                // Attached to this button (not the sheet, which already carries the team-stop dialog) so the two never collide.
                .confirmationDialog(MobileBrowserWaiting.takeActionName,isPresented:$takeConfirmation,titleVisibility:.visible) {
                    Button(MobileBrowserWaiting.takeActionName,role:.destructive) { human(); Task { await actions.takeBrowserBack() } }
                        .accessibilityIdentifier("browserWaitTakeConfirm")
                } message: { Text(MobileBrowserWaiting.takeExplanation) }
                Text(MobileBrowserWaiting.takeExplanation).font(.caption).foregroundStyle(.secondary)
            }
        }
    }
    /// 「연결한 브라우저 탭」: the waiting card, or the settled answer in the same place after 「허용」 or a stop, so the result
    /// is read where the question was, not only in the status line at the top.
    @ViewBuilder private var browserTab: some View {
        if actions.contextID != nil || actions.browserResult != nil || browserFocus {
            Section("연결한 브라우저 탭") {
                if let result = actions.browserResult {
                    Label(result,systemImage:"info.circle").font(.callout).accessibilityIdentifier("browserWaitResult")
                }
                if let waiting = actions.browserWaiting, waiting.isWaiting { browserWait(waiting) }
                else if actions.browserResult == nil {
                    if actions.browserProbing {
                        HStack(spacing:8) { ProgressView(); Text("AI가 기다리는 확인을 찾는 중입니다.") }
                            .font(.callout).foregroundStyle(.secondary).accessibilityIdentifier("browserWaitProbing")
                    } else {
                        let status = browserWaitStatus
                        Text(status.text).font(.callout).foregroundStyle(.secondary).accessibilityIdentifier(status.id)
                    }
                }
                // Focus mode hides the status line at the top, so a refused read or a failed list says so here.
                if browserFocus, let said = browserFocusMessage {
                    Text(said).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("browserStatusLine")
                }
                if actions.contextID != nil {
                    Button("현재 페이지 확인",systemImage:"arrow.clockwise") { human(); Task { await actions.refreshSelection() } }
                        .disabled(actions.busy || !actions.supports("observe",mode:"query"))
                } else if browserFocus, actions.offersBrowserWaiting {
                    // The look at connect ran once: without a chosen tab this is the only way to read the tabs again here.
                    Button("다시 확인",systemImage:"arrow.clockwise") { human(); Task { await actions.recheckBrowserWaiting() } }
                        .disabled(actions.busy || actions.browserProbing).accessibilityIdentifier("browserWaitRecheck")
                }
            }
        }
    }
    /// What the screen knows about waiting, and never more: 「없습니다」 only when a `waiting` read for that tab (or for every
    /// probed tab) came back with an answer. Several waiting tabs are counted; an unread tab or an older Mac says so.
    private var browserWaitStatus: (text: String, id: String) {
        if !actions.offersBrowserWaiting {
            return ("이 Mac은 AI가 기다리는 확인을 알려 주지 않습니다. Mac 화면으로 이어 보거나 이 기기에서 페이지를 여세요.", "browserWaitUnsupported")
        }
        if let id = actions.contextID {
            return actions.browserWaitReadFor == id ? ("AI가 기다리는 확인이 없습니다.", "browserWaitNone")
                : ("이 탭에서 AI가 기다리는 확인을 읽지 못했습니다. 「현재 페이지 확인」으로 다시 읽을 수 있습니다.", "browserWaitUnread")
        }
        if let count = actions.browserWaitingTabs, count >= 2 {
            return ("AI가 확인을 기다리는 탭이 \(count)개\(actions.browserWaitProbeComplete ? "" : " 이상")입니다. 아래에서 탭을 고르세요.", "browserWaitSeveral")
        }
        if actions.browserWaitingTabs == 0, actions.browserWaitProbeComplete {
            return ("열린 탭 어디에도 AI가 기다리는 확인이 없습니다.", "browserWaitNone")
        }
        // No tab to pick: the Mac lists only tabs an AI holds, so none is an ordinary state, not something to choose from.
        if actions.choices.isEmpty, !actions.choicesHaveMore {
            return ("지금 이 Mac에 AI가 쓰는 브라우저 탭이 없습니다. AI가 브라우저를 쓰기 시작하면 「다시 확인」으로 볼 수 있습니다.", "browserWaitNoTabs")
        }
        return ("탭을 고르면 AI가 기다리는 확인을 볼 수 있습니다.", "browserWaitPickTab")
    }
    /// The status line's sentence once it changed after connecting, unless the result row already says it.
    private var browserFocusMessage: String? {
        let said = actions.message
        guard said != MobileCommunityActions.connectedMessage, !said.isEmpty else { return nil }
        if let result = actions.browserResult, said.hasPrefix(result) { return nil }
        return said
    }
    private var browser: some View {
        Group {
            Section("Mac 브라우저") {
                Button("이 기기에서 페이지 열기",systemImage:"safari") {
                    human()
                    Task { if let url = await actions.continueBrowser() { browserContinuation = ContinuedBrowserPage(url:url) } }
                }
                .disabled(!actions.supports("continuation",mode:"query") || actions.busy)
                .accessibilityIdentifier("continueDesktopBrowserOnPhone")
                if let mac = actions.connectedBrowserMac {
                    Button("Mac 화면으로 이어 보기",systemImage:"display") {
                        human()
                        Task { workViewing = await actions.openWorkScreen(mac) }
                    }.disabled(actions.busy).accessibilityIdentifier("continueBrowserOnMacScreen")
                }
            }
            if !browserFocus { browserTab }
            if actions.contextID != nil { Section("페이지 요소") {
                TextField("선택한 입력란에 채울 내용",text:$browserValue,axis:.vertical).lineLimit(1...5)
                ForEach(actions.elements) { element in
                    VStack(alignment:.leading,spacing:6) {
                        Text(element.name.isEmpty ? element.role:element.name)
                        if !element.options.isEmpty {
                            ForEach(element.options,id:\.self) { option in Button(option) { human(); Task { await actions.browser("select",element:element,value:option) } }.disabled(!actions.supports("select",mode:"effect")) }
                        } else if ["textbox","searchbox","combobox"].contains(element.role) {
                            Button("이 입력란 채우기") { human(); Task { await actions.browser("fill",element:element,value:browserValue) } }.disabled(!actions.supports("fill",mode:"effect") || browserValue.isEmpty)
                        } else { Button("이 요소 클릭") { human(); Task { await actions.browser("click",element:element,value:"") } }.disabled(!actions.supports("click",mode:"effect")) }
                    }
                    .buttonStyle(.borderless) // a select's options share one row: one tap must pick one option
                }
            } }
        }
    }
}

/// Observes original UIKit events in this sheet's window. It never recognizes, prevents or synthesizes input.
private struct CommunityActionsHumanEvents: UIViewRepresentable {
    let observed: @MainActor (MobileCommunityUseSession.HumanActivity,Date,ContinuousClock.Instant) -> Void
    func makeUIView(context: Context) -> ObserverView { ObserverView(observed:observed) }
    func updateUIView(_ view: ObserverView,context: Context) {}
    static func dismantleUIView(_ view: ObserverView,coordinator: ()) { view.detach() }
    final class ObserverView: UIView {
        private let gesture: PassiveEvents
        private weak var installedWindow: UIWindow?
        init(observed: @escaping @MainActor (MobileCommunityUseSession.HumanActivity,Date,ContinuousClock.Instant) -> Void) {
            gesture = PassiveEvents(observed:observed); super.init(frame:.zero); isUserInteractionEnabled = false
        }
        required init?(coder: NSCoder) { nil }
        override func didMoveToWindow() { super.didMoveToWindow(); detach(); if let window { window.addGestureRecognizer(gesture); installedWindow = window } }
        func detach() { installedWindow?.removeGestureRecognizer(gesture); installedWindow = nil }
    }
    final class PassiveEvents: UIGestureRecognizer, UIGestureRecognizerDelegate {
        private let observed: @MainActor (MobileCommunityUseSession.HumanActivity,Date,ContinuousClock.Instant) -> Void
        init(observed: @escaping @MainActor (MobileCommunityUseSession.HumanActivity,Date,ContinuousClock.Instant) -> Void) {
            self.observed = observed; super.init(target:nil,action:nil); delegate = self
            cancelsTouchesInView = false; delaysTouchesBegan = false; delaysTouchesEnded = false
        }
        private func emit(_ kind: MobileCommunityUseSession.HumanActivity,_ timestamp: TimeInterval) {
            let age = ProcessInfo.processInfo.systemUptime - timestamp
            guard age >= 0, age <= 55 else { return }
            let tick = ContinuousClock.now.advanced(by:.seconds(-age)), date = Date().addingTimeInterval(-age)
            observed(kind,date,tick)
        }
        override func touchesBegan(_ touches: Set<UITouch>,with event: UIEvent) { if let touch = touches.first { emit(.touch,touch.timestamp) } }
        override func touchesMoved(_ touches: Set<UITouch>,with event: UIEvent) { if let touch = touches.first { emit(.touch,touch.timestamp) } }
        override func touchesEnded(_ touches: Set<UITouch>,with event: UIEvent) { if let touch = touches.first { emit(.touch,touch.timestamp) }; state = .failed }
        override func touchesCancelled(_ touches: Set<UITouch>,with event: UIEvent) { state = .failed }
        override func pressesBegan(_ presses: Set<UIPress>,with event: UIPressesEvent) { if let press = presses.first(where:{ $0.key != nil }) { emit(.key,press.timestamp) }; state = .failed }
        override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
        override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool { true }
    }
}

/// 결재함: the connected Mac's cards for this phone. Names come from this phone's own list; a sender's or AI's words stay folded.
private struct ApprovalInboxView: View {
    let actions: MobileCommunityActions
    let human: () -> Void
    var body: some View {
        let cards = actions.approvalCards()
        List {
            if let inbox = actions.approvalInbox, !inbox.registered {
                Section { Text("이 기기는 이 Mac의 결재 기기로 등록되지 않았어요. Mac의 AgentsToZ 앱에서 「다른 Mac의 작업을 휴대폰으로 결재」로 등록할 수 있어요.") }
                if let own = actions.ownApprovalFingerprint {
                    Section("등록할 때 Mac에서 확인할 코드") { Text(CrossDeviceApprovalPresentation.registrationCode(fingerprint: own)).font(.title3.monospaced()) }
                }
            } else if cards.isEmpty {
                Section { Text(actions.approvalInbox == nil ? "결재함을 불러오는 중이에요." : "기다리는 결재가 없어요.") }
            }
            ForEach(cards, id: \.approvalId) { card in
                NavigationLink { ApprovalDetailView(actions: actions, card: card, human: human) } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(card.title).font(.headline)
                        Text(card.headline).font(.subheadline)
                        Text(card.detail).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            if !actions.approvalMessage.isEmpty { Section { Text(actions.approvalMessage).font(.footnote) } }
        }
        .navigationTitle("결재함")
        .refreshable { await actions.loadApprovals() }
        .task { await actions.loadApprovals() }
    }
}

private struct ApprovalDetailView: View {
    let actions: MobileCommunityActions
    let card: CrossDeviceApprovalPresentation
    let human: () -> Void
    @State private var stopConfirmation = false
    var body: some View {
        List {
            Section(card.title) {
                Text(card.headline).font(.headline)
                Text(card.detail).font(.subheadline)
            }
            if let text = card.aiText {
                Section { DisclosureGroup(CrossDeviceApprovalPresentation.aiDisclosureTitle) { Text(text).font(.callout).textSelection(.enabled) } }
            }
            if card.review != nil {
                Section {
                    Button("Face ID로 허락") { human(); Task { await actions.decideApproval(card, .approve) } }
                        .disabled(!actions.supports("decide", mode: "effect"))
                    Button("Face ID로 거절", role: .destructive) { human(); Task { await actions.decideApproval(card, .deny) } }
                        .disabled(!actions.supports("decide", mode: "effect"))
                } footer: { Text("결정은 한 번만 보내요. 결과를 확인하지 못하면 다시 보내지 않고 아래 기록에서 원래 결과만 확인해요.") }
            }
            if card.kind != .result || card.review != nil {
                Section {
                    Button("작업 멈추기", role: .destructive) { stopConfirmation = true }.disabled(!actions.supports("stop", mode: "effect"))
                }
            }
            if !actions.approvalMessage.isEmpty { Section { Text(actions.approvalMessage).font(.footnote) } }
        }
        .navigationTitle(card.title)
        .confirmationDialog("이 작업을 멈출까요? 그 Mac은 이 작업을 더 진행하지 않아요.", isPresented: $stopConfirmation, titleVisibility: .visible) {
            Button("작업 멈추기", role: .destructive) { human(); Task { await actions.stopApprovalTask(card.taskId) } }
        }
    }
}

private struct ContinuedBrowserPage: Identifiable {
    let url: URL
    var id: URL { url }
}
