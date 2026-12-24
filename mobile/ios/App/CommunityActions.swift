import AgentsToZCore
import Foundation
import Observation
import ScreenControlCore
import Security

/// Separate journal account. No session key, biometric result, target path or endpoint is serialized.
private final class MobileActionJournalBackend: CommunityMobileControlJournalBackend, @unchecked Sendable {
    private let lock = NSLock()
    private var query: [String:Any] { [kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"com.intenet.agentstoz.mobile.community-actions",kSecAttrAccount as String:"original-effects-v2",kSecAttrSynchronizable as String:false] }
    func read() throws -> Data? { try lock.withLock { try bytes() } }
    private func bytes() throws -> Data? {
        var q = query; q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?; let code = SecItemCopyMatching(q as CFDictionary,&item)
        if code == errSecItemNotFound { return nil }
        guard code == errSecSuccess, let data = item as? Data else { throw ScreenCommunityError.service("CONTROL_JOURNAL_UNAVAILABLE") }; return data
    }
    func write(_ bytes: Data) throws {
        try lock.withLock {
            let code: OSStatus
            if try self.bytes() == nil {
                var q = query; q[kSecValueData as String] = bytes; q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
                code = SecItemAdd(q as CFDictionary,nil)
            } else { code = SecItemUpdate(query as CFDictionary,[kSecValueData as String:bytes] as CFDictionary) }
            guard code == errSecSuccess else { throw ScreenCommunityError.service("CONTROL_JOURNAL_UNAVAILABLE") }
        }
    }
}
typealias MobileActionChoice = CommunityMobileControlChoice
struct MobileAgentPage: Sendable { let text: String, nextOffset: Int?, totalChars: Int }
struct MobileActionCommand: Sendable { let op: String, mode: String, label: String }
/// One member as the Mac plans it: the AI, its role and the task, before anything starts.
struct MobileTeamPlanMember: Identifiable, Sendable { var id: String { name }; let name: String, agent: String, role: String, task: String }
/// A member the plan leaves out, with the Mac's own reason. Shown in the plan, never silently dropped.
struct MobileTeamPlanExclusion: Identifiable, Sendable { var id: String { agent + reason }; let agent: String, reason: String }
/// 「팀 계획」: the confirmed plan this phone holds between 「계획 확인」 and 「팀 시작」. The reference, revision and digest go
/// back unchanged, so the Mac starts the plan the person read and nothing else. Present only when it can start.
struct MobileTeamPlan: Sendable {
    /// The same ceiling as the Mac's team service (src/teamLaunchOptions.ts TEAM_MAX_MEMBERS).
    static let maximumMembers = 6
    let reference: String, revision: String, digest: String, project: String, expiresInSeconds: Int
    let members: [MobileTeamPlanMember]
}
/// What this phone asks a plan for. The Mac decides what can start, names the members and leaves the rest out.
struct MobileTeamPlanRequest: Identifiable, Sendable {
    let id = UUID()
    var agent = "codex", role = "worker", task = "", model = "", provider = "", effort = ""
    var fields: [String:Any] {
        var out: [String:Any] = ["agent":agent,"task":task]
        if role == "reviewer" { out["role"] = "reviewer" }
        if !model.isEmpty { out["model"] = model }
        if agent == "hermes", !provider.isEmpty { out["provider"] = provider }
        if !effort.isEmpty { out["effort"] = effort }
        return out
    }
}
/// A started plan team's member: its own state, delivery and report are separate evidence.
struct MobileTeamMemberStatus: Identifiable, Sendable { let id: String, name: String, agent: String, role: String, state: String, delivery: String, report: String? }
struct MobileBrowserElement: Identifiable, Sendable {
    var id: String { "\(frame ?? "main"):\(selector)" }
    let selector: String, role: String, name: String, frame: String?, options: [String]
}
/// A reason that nothing left the phone for one Mac of 「등록된 모든 Mac에 같은 질문」.
private enum FleetNotSent: Error { case reason(String) }
/// The Mac answered a browser read with `{outcome:"unknown",code:"MOBILE_QUERY_UNAVAILABLE"}`: a sound reply that it could
/// not read. Nothing ran, so the connection is kept (unlike a malformed reply or a broken channel).
private enum MobileQueryUnavailable: Error { case notRead }
private enum ActionJSON {
    static func object(_ bytes: Data) throws -> [String:Any] { guard bytes.count <= 16_000, let value = try JSONSerialization.jsonObject(with: bytes) as? [String:Any] else { throw ScreenCommunityError.malformed }; return value }
    static func exact(_ value: [String:Any], _ keys: Set<String>) throws { guard Set(value.keys) == keys else { throw ScreenCommunityError.malformed } }
    static func text(_ value: Any?, maximum: Int = 4000) throws -> String { guard let s = value as? String, s.utf8.count <= maximum, !s.unicodeScalars.contains(where: { $0.value < 32 && $0.value != 9 && $0.value != 10 && $0.value != 13 }) else { throw ScreenCommunityError.malformed }; return s }
    static func bool(_ value: Any?) throws -> Bool { guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { throw ScreenCommunityError.malformed }; return n.boolValue }
    static func id(_ value: Any?) throws -> String { let id = try text(value,maximum:36); guard UUID(uuidString:id)?.uuidString.lowercased() == id else { throw ScreenCommunityError.malformed }; return id }
    static func data(_ value: [String:Any]) throws -> Data { try JSONSerialization.data(withJSONObject:value,options:.withoutEscapingSlashes) }
}

/// The same RAM use episode backs every purpose and target; each target/purpose owns a distinct encrypted channel.
@MainActor @Observable final class MobileCommunityActions {
    /// Every Mac this phone may use, with the features each allows here, read together after the one use start. The old
    /// feature-first picker emptied this list on every switch, so each feature read as its own step (2026-11-08, iPhone 17 Pro).
    private(set) var macs: [CommunityAuthorization] = []
    private(set) var offers: [String:[CommunityMobileControlPurpose]] = [:]
    private(set) var workScreens: [MobileCommunityScreenTarget] = []
    var workUseReady: Bool { center.unified.useSession.isUsable }
    var canControlWorkScreen: Bool { center.unified.authorization?.body.capabilities.contains(.screenControl) == true }
    private(set) var commands: [MobileActionCommand] = []
    private(set) var choices: [MobileActionChoice] = []
    private(set) var choicesHaveMore = false
    private(set) var choiceLimitReached = false
    private(set) var records: [CommunityMobileControlJournal.Record] = []
    private(set) var elements: [MobileBrowserElement] = []
    /// F12: what the Mac browser's AI waits for (the `waiting` query), read on each explicit look, never polled.
    private(set) var browserWaiting: MobileBrowserWaiting?
    /// The settled answer of the last browser effect, kept where the waiting card was so the person sees what happened
    /// without reading the status line. Cleared when another tab is chosen or the connection closes.
    private(set) var browserResult: String?
    /// The tab whose `waiting` read last came back with an answer. Only then may the screen say nothing is waiting there;
    /// a refused or unreadable read leaves it nil, and the screen says it could not read instead.
    private(set) var browserWaitReadFor: String?
    /// After the connect-time look across a few tabs: how many had the AI waiting, and whether every tab answered.
    /// nil when no look ran (one tab, too many tabs, an older Mac, or the look failed).
    private(set) var browserWaitingTabs: Int?
    private(set) var browserWaitProbeComplete = false
    /// True while that connect-time look runs, so the screen shows progress rather than a guess.
    private(set) var browserProbing = false
    /// The Mac offers the F12 read (an older Mac lists only the original browser commands).
    var offersBrowserWaiting: Bool { commands.contains { $0.op == "waiting" && $0.mode == "query" } }
    static let connectedMessage = "연결됨 · Mac이 현재 제공하는 기능만 사용할 수 있습니다."
    private(set) var message = "「\(MobileScreenCommunity.startUseAction)」을 누르면 승인된 모든 Mac과 기능이 아래에 함께 나옵니다."
    private(set) var detail = ""
    private(set) var busy = false
    private(set) var connected = false
    private(set) var selectedTarget: String?
    private(set) var selectedEnrollment: String?
    private(set) var contextID: String?
    private(set) var observationID: String?
    private(set) var teamRef: String?
    private(set) var teamGeneration: String?
    /// The plan read from the Mac and not yet started. Cleared when it starts, when the composition changes, or on disconnect.
    private(set) var teamPlan: MobileTeamPlan?
    /// Members the last plan read left out, with the Mac's reason. Kept even when nothing can start.
    private(set) var planExcluded: [MobileTeamPlanExclusion] = []
    /// Members of the team this plan started, as the Mac last reported them.
    private(set) var teamMembers: [MobileTeamMemberStatus] = []
    private(set) var agentRef: String?
    private(set) var agentRevision: Int64?
    private(set) var agentPages: [String:MobileAgentPage] = [:]
    /// The other Mac's 「에포트 자동」 as read (`agent-settings` status). Read only: it changes on that Mac's own screen.
    private(set) var effortLabel = ""
    /// 「등록된 모든 Mac에 같은 질문」: RAM only. Each Mac's original request is also in the journal, so after a restart it is
    /// still found (and only its receipt read) in 「이 기기의 원래 작업 기록」.
    private(set) var fleet: FleetAskLedger?
    private(set) var fleetMessage = ""
    var purpose: CommunityMobileControlPurpose = .teams
    @ObservationIgnored private let center = MobileScreenCommunity.shared
    @ObservationIgnored private let journal = CommunityMobileControlJournal(backend:MobileActionJournalBackend())
    @ObservationIgnored private var choiceList = CommunityMobileControlChoiceList()
    @ObservationIgnored private var client: CommunityMobileControlClient?
    @ObservationIgnored private var suspension: UUID?
    @ObservationIgnored private var epoch = 0
    @ObservationIgnored private var pendingActivity: (date: Date, tick: ContinuousClock.Instant)?
    @ObservationIgnored private var lastActivity: ContinuousClock.Instant?
    var permittedPurposes: [CommunityMobileControlPurpose] { CommunityMobileControlPurpose.allCases.filter { center.unified.authorization?.body.capabilities.contains($0.capability) == true } }
    /// A feature is never requested on its own: one registration request carries every feature and one approval on the
    /// management device opens them together (2026-11-08: 「이 기능을 먼저 선택하고」 read as one approval per feature).
    var waitingForApproval: Bool { center.unified.authorization == nil && center.unified.isWaitingForApproval }
    /// Features this device's approval does not cover yet. Empty once every feature is open, and then nothing is said.
    var missingPurposes: [CommunityMobileControlPurpose] { CommunityMobileControlPurpose.allCases.filter { !permittedPurposes.contains($0) } }
    var approvalHint: String {
        if waitingForApproval { return "이 기기는 관리 기기의 승인을 기다리는 중입니다. 등록 요청에 담긴 기능은 승인 한 번으로 함께 열립니다. " + CommunityApprovalGuide.whereToApprove }
        if center.unified.authorization == nil { return "이 기기는 아직 커뮤니티 승인 전입니다. 모든 기능을 담아 한 번 등록 요청하면 관리 기기의 승인 한 번으로 함께 열립니다." }
        return "승인 범위에 없는 기능: \(missingPurposes.map(\.title).joined(separator:" · "))"
    }
    var approvalButtonTitle: String { waitingForApproval ? "등록 요청·승인 상태 보기" : center.unified.authorization == nil ? "모든 기능 한 번에 등록 요청…" : "빠진 기능까지 한 번에 등록 요청…" }
    /// Opens the one registration screen with every feature chosen, unless a request is already waiting there.
    func prepareAllFeatures() { if !waitingForApproval { center.unified.selectAll() } }
    func supports(_ op: String, mode: String) -> Bool { connected && !busy && commands.contains { $0.op == op && $0.mode == mode } }
    private var kind: String { switch purpose { case .agent:"agent"; case .teams:"teams"; case .agentSettings:"agent-settings"; case .browser:"browser" } }
    private func command(_ op: String, _ fields: [String:Any] = [:]) throws -> Data { try ActionJSON.data(["kind":kind,"op":op].merging(fields){$1}) }
    private func current(_ target: String, _ selected: CommunityMobileControlPurpose) async throws -> CommunityMobileControlContext { try await center.unified.actionContext(for:selected,target:target) }
    func start(reuseOnly: Bool = false, includeScreen: Bool = false, only: CommunityMobileControlPurpose? = nil) async {
        guard !busy, !reuseOnly || center.unified.useSession.isUsable else { return }
        busy = true; defer { busy = false }
        do {
            // One use episode carries every approved feature (requireUse starts it with all of them), so one capability is
            // enough to start it; the rest are only listed.
            let first = only ?? permittedPurposes.first ?? purpose
            let capability: CommunityCapability = includeScreen && permittedPurposes.isEmpty ? .screenView : first.capability
            if reuseOnly {
                _ = try await center.unified.liveUse(for: capability)
            } else {
                do { _ = try await center.requireUnifiedUse(for:capability) }
                catch ScreenCommunityError.service("NOT_AUTHORIZED") {
                    guard only == nil, let refreshed = permittedPurposes.first?.capability, refreshed != capability else {
                        throw ScreenCommunityError.service("NOT_AUTHORIZED")
                    }
                    _ = try await center.requireUnifiedUse(for: refreshed)
                }
            }
            var listed: [CommunityAuthorization] = [], offered: [String:[CommunityMobileControlPurpose]] = [:]
            var listIncomplete = false
            let features = only.map { [$0] } ?? (includeScreen ? permittedPurposes.filter { $0 == .agent || $0 == .teams || $0 == .browser } : permittedPurposes)
            for feature in features {
                let peers: [CommunityAuthorization]
                do { peers = try await center.unified.actionTargets(for:feature,refresh:true) }
                catch where includeScreen { listIncomplete = true; continue }
                for peer in peers {
                    if let existing = listed.first(where: { $0.body.deviceId == peer.body.deviceId }) {
                        guard existing.body.enrollmentId == peer.body.enrollmentId else { throw ScreenCommunityError.wrongCommunity }
                    } else { listed.append(peer) }
                    offered[peer.body.deviceId,default:[]].append(feature)
                }
            }
            var screens: [MobileCommunityScreenTarget] = []
            if includeScreen, center.unified.authorization?.body.capabilities.contains(.screenView) == true {
                do {
                    try await center.unified.refreshScreenTargets()
                    screens = center.unified.screenTargets
                } catch { listIncomplete = true }
            }
            guard center.unified.useSession.isUsable else { throw ScreenCommunityError.service("SESSION_EXPIRED") }
            try Task.checkCancellation()
            if includeScreen, let selectedTarget, let selectedEnrollment,
               !listed.contains(where: { $0.body.deviceId == selectedTarget && $0.body.enrollmentId == selectedEnrollment && offered[selectedTarget]?.contains(purpose) == true }) {
                await disconnect()
            }
            macs = listed; offers = offered; workScreens = screens
            try loadRecords()
            if listIncomplete { message = "일부 기능 목록을 확인하지 못했습니다. 확인된 기능을 사용하거나 Mac 목록을 새로고침하세요." }
            else if listed.isEmpty && workScreens.isEmpty { message = "현재 이 기기에 기능을 허용한 Mac이 없습니다. 각 Mac의 공통 등록·기능 허용을 확인하세요." }
            else { message = "승인된 Mac과 사용 가능한 기능을 불러왔습니다. Mac을 바꿔도 다시 인증하지 않습니다." }
        } catch {
            // The list is cleared because it could not be confirmed; this phone's own journal is not part of it. An
            // unknown original request has to stay findable here, because its receipt query is the only way to settle it.
            if includeScreen { await disconnect(); macs = []; offers = [:]; workScreens = []; try? loadRecords() }
            // Looking the registration up again cannot help when the approval simply lacks the feature: name it.
            if case ScreenCommunityError.service("NOT_AUTHORIZED") = error, startNeedsApproval(includeScreen: includeScreen, only: only) {
                message = approvalNeeded(only: only)
            } else { message = Self.describe(error) }
        }
    }
    /// This device's approval is loaded and does not cover what a start here needs: the one feature the sheet is for,
    /// or, with none named, any feature at all (screen viewing counts in 원격 작업). False while no approval is loaded,
    /// because the start reads the approval first. The start button is disabled on this, next to the approval hint.
    func startNeedsApproval(includeScreen: Bool = false, only: CommunityMobileControlPurpose? = nil) -> Bool {
        guard let approved = center.unified.authorization?.body.capabilities else { return false }
        if let only { return !approved.contains(only.capability) }
        return permittedPurposes.isEmpty && !(includeScreen && approved.contains(.screenView))
    }
    private func approvalNeeded(only: CommunityMobileControlPurpose?) -> String {
        let feature = only.map { "「\($0.title)」 기능이" } ?? "이 화면에서 쓰는 기능이"
        let next = center.unified.isWaitingForApproval ? "보낸 등록 요청이 승인되면 다시 시작해 주세요." : "커뮤니티 등록에서 이 기능을 함께 요청해 승인받은 뒤 다시 시작해 주세요."
        return "이 기기의 승인 범위에 \(feature) 없어 Mac 목록을 불러오지 않았습니다. \(next)"
    }
    /// One tap on a Mac's feature row: that Mac with that feature. The use started above already carries every feature, so
    /// switching Mac or feature asks for no new authentication and keeps the list.
    /// `preselectBrowserWait`: 「Mac 브라우저」 opened from the main entry. When the Mac offers the `waiting` read, its tabs are
    /// listed right after connecting and the single tab, or the one tab whose AI is waiting, is chosen, so 「허용」 is one tap away.
    func connect(_ target: String, purpose next: CommunityMobileControlPurpose, expectedEnrollment: String? = nil,
                 preselectSingleTarget: Bool = false, loadContexts: Bool = true, preselectBrowserWait: Bool = false) async {
        guard !busy, offers[target]?.contains(next) == true else { return }
        await useFeature(next)
        await connect(target, expectedEnrollment: expectedEnrollment, preselectSingleTarget: preselectSingleTarget, loadContexts: loadContexts, preselectBrowserWait: preselectBrowserWait)
    }
    /// The Mac behind 「Mac 화면으로 이어 보기」. A Mac may be registered with the browser feature and without
    /// 「이 Mac 화면 보기 허용」; it has no screen this phone can open, so it is not offered (the 원격 작업 picker applies
    /// the same rule through `workScreens`).
    var connectedBrowserMac: CommunityAuthorization? {
        guard connected, purpose == .browser, let selectedTarget, let selectedEnrollment,
              center.unified.authorization?.body.capabilities.contains(.screenView) == true else { return nil }
        return macs.first { $0.body.deviceId == selectedTarget && $0.body.enrollmentId == selectedEnrollment && $0.body.capabilities.contains(.receiveView) }
    }
    func openWorkScreen(_ peer: CommunityAuthorization) async -> MobileCommunityScreenTarget? {
        guard !busy else { return nil }; busy = true; defer { busy = false }
        do {
            try await flushHumanActivity()
            let target = try await center.unified.screenTarget(deviceID: peer.body.deviceId)
            guard target.peer.body.enrollmentId == peer.body.enrollmentId else { throw ScreenCommunityError.wrongCommunity }
            return target
        } catch ScreenCommunityError.service("NOT_ENROLLED") where center.unified.authorization?.isCurrent() == true {
            // `screenTarget` uses this code for a Mac that is not among the screens this phone may view. This phone's own
            // approval is current, so the line must not say 「이 기기는 아직 커뮤니티에 등록되지 않았습니다」.
            message = center.unified.useSession.isUsable ? Self.screenNotListed(peer.body.name) : Self.screenUseEnded
            return nil
        } catch { message = Self.describe(error); return nil }
    }
    nonisolated static func screenNotListed(_ name: String) -> String {
        "이 기기가 화면을 볼 수 있는 Mac 목록에 ‘\(name)’이(가) 없습니다. 그 Mac의 공통 등록에 「\(CommunityCapability.receiveView.title)」이 들어 있는지 확인한 뒤 Mac 목록을 새로고침하세요."
    }
    nonisolated static let screenUseEnded = "공통 사용이 끝나 화면을 열지 못했습니다. 「\(MobileScreenCommunity.startUseAction)」으로 다시 시작해 주세요."
    /// Each feature has its own encrypted channel, so a switch closes the open one first. Nothing is authenticated again.
    private func useFeature(_ next: CommunityMobileControlPurpose) async { guard purpose != next else { return }; await disconnect(); purpose = next }
    private func connect(_ target: String, expectedEnrollment: String? = nil, preselectSingleTarget: Bool = false, loadContexts: Bool = true, preselectBrowserWait: Bool = false) async {
        guard !busy else { return }; busy = true; defer { busy = false }
        do { try await flushHumanActivity(); try await open(target, expectedEnrollment: expectedEnrollment, preselectSingleTarget: preselectSingleTarget, loadContexts: loadContexts, preselectBrowserWait: preselectBrowserWait); message = Self.connectedMessage }
        catch { message = Self.describe(error); await disconnect() }
    }
    private func open(_ target: String, expectedEnrollment: String? = nil, preselectSingleTarget: Bool = false, loadContexts: Bool = true, preselectBrowserWait: Bool = false) async throws {
        await disconnect(); let generation = epoch, selected = purpose
        let context = try await current(target,selected), unified = center.unified
        if let expectedEnrollment, context.receiver.body.enrollmentId != expectedEnrollment { throw ScreenCommunityError.wrongCommunity }
        let relay = try CommunityRelayContext(communityID:context.mobile.body.communityId,enrollmentID:context.mobile.body.enrollmentId,deviceID:context.mobile.body.deviceId,publicKey:context.session.body.publicKey,role:.client,sessionID:context.session.body.sessionId)
        let carrier = try await CommunityMobileControlCarrier.open(authority:context.authority,context:relay,purpose:selected,
            fence:{ _ = try await unified.liveUse(for:selected.capability) },
            ticketProvider:{ try await unified.actionTicket(for:selected,connectionID:$0) },
            proofSigner:{ proof in let signer = try await unified.useSession.signer(for:selected.capability); return try await proof.signed(by:signer) })
        do {
            let active = try await CommunityMobileControlClient.connect(context:context,wire:carrier,
                current:{
                    let current = try await unified.actionContext(for:selected,target:target)
                    guard current.receiver.body.enrollmentId == context.receiver.body.enrollmentId else { throw ScreenCommunityError.wrongCommunity }
                    return current
                }, signer:{ try await unified.useSession.signMobileControl($0) })
            guard generation == epoch else { await active.close(); throw ScreenCommunityError.service("SESSION_EXPIRED") }
            client = active; selectedTarget = target; selectedEnrollment = context.receiver.body.enrollmentId
            suspension = try unified.useSession.observeSuspension { [weak self] in self?.suspend() }
            let response = try await active.request(.capabilities(purpose:selected)); try installManifest(response.result,for:selected)
            connected = true; try loadRecords()
            let list = selected == .teams ? "projects" : selected == .agent ? "targets":"contexts"
            let browserWait = preselectBrowserWait && selected == .browser && offersBrowserWaiting
            let listed = commands.contains(where: { $0.op == list && $0.mode == "query" })
            if loadContexts, listed {
                _ = try await query(list)
                if preselectSingleTarget, selected == .agent, choices.count == 1, !choicesHaveMore {
                    contextID = choices.first?.id
                }
            }
            if browserWait, listed, generation == epoch { try await preselectBrowserTab(listFirst: !loadContexts) }
        } catch { await carrier.close(); throw error }
    }
    private func installManifest(_ bytes: Data, for purpose: CommunityMobileControlPurpose) throws {
        let value = try ActionJSON.object(bytes); try ActionJSON.exact(value,["outcome","purpose","commands"])
        guard value["outcome"] as? String == "capabilities", value["purpose"] as? String == purpose.rawValue, let rows = value["commands"] as? [[String:Any]], rows.count <= 32 else { throw ScreenCommunityError.malformed }
        var result: [MobileActionCommand] = [], seen: Set<String> = []
        for row in rows {
            try ActionJSON.exact(row,["op","mode","label"]); let op = try ActionJSON.text(row["op"],maximum:48), mode = try ActionJSON.text(row["mode"],maximum:7)
            guard op.range(of:"^[a-z][a-z0-9-]{0,47}$",options:.regularExpression) != nil, ["query","effect"].contains(mode), seen.insert("\(mode):\(op)").inserted else { throw ScreenCommunityError.malformed }
            result.append(.init(op:op,mode:mode,label:try ActionJSON.text(row["label"],maximum:240)))
        }
        commands = result
    }
    private func loadRecords() throws {
        guard let own = center.unified.authorization else { records = []; return }
        let owner = try CommunityMobileControlPolicy.receiptOwner(own)
        records = try journal.records(ownerHash:owner) // every feature and Mac: an unknown result must stay findable
    }
    /// Called at the real button handler, before network work; polls and responses never invoke this entry point.
    func humanAction(at date: Date, tick: ContinuousClock.Instant) {
        guard center.unified.useSession.isUsable else { return }; pendingActivity = (date,tick)
    }
    func humanEvent(kind: MobileCommunityUseSession.HumanActivity, at date: Date, tick: ContinuousClock.Instant) {
        guard center.unified.useSession.isUsable, !center.unified.useSession.busy,
              Int64(date.timeIntervalSince1970 * 1000) > (center.unified.useSession.session?.body.lastHumanAt ?? Int64.max),
              lastActivity.map({ $0.duration(to:tick) >= .seconds(15) }) ?? true else { return }
        lastActivity = tick
        Task { [weak self] in
            guard let self else { return }
            do { try await self.center.unified.useSession.recordHumanActivity(kind,observedAt:date,observedTick:tick) }
            catch { self.message = "실제 조작을 확인하지 못했습니다. 공통 사용 상태를 확인하세요." }
        }
    }
    private func flushHumanActivity() async throws {
        guard let observed = pendingActivity else { return }; pendingActivity = nil
        guard center.unified.useSession.isUsable,
              Int64(observed.date.timeIntervalSince1970 * 1000) > (center.unified.useSession.session?.body.lastHumanAt ?? Int64.max),
              lastActivity.map({ $0.duration(to:observed.tick) >= .seconds(15) }) ?? true else { return }
        lastActivity = observed.tick
        try await center.unified.useSession.recordHumanActivity(.action,observedAt:observed.date,observedTick:observed.tick)
    }
    @discardableResult private func query(_ op: String, _ fields: [String:Any] = [:]) async throws -> Data {
        guard let client, commands.contains(where: { $0.op == op && $0.mode == "query" }) else { throw ScreenCommunityError.service("FEATURE_UNAVAILABLE") }
        do {
            let response = try await client.request(.query(purpose:purpose,command:command(op,fields)))
            _ = try parse(response.result,op:op,operation:nil,followingCursor:fields["cursor"] as? String); return response.result
        } catch MobileQueryUnavailable.notRead {
            // The Mac answered on a sound channel that it could not make this read: nothing ran, the connection stays.
            throw MobileQueryUnavailable.notRead
        } catch { await disconnect(); throw error }
    }
    func nextChoices() async {
        guard !busy, connected, let cursor = choiceList.nextCursor, purpose != .agent else { return }
        busy = true; defer { busy = false }
        do { try await flushHumanActivity(); _ = try await query(purpose == .teams ? "projects":"contexts",["cursor":cursor]) }
        // The Mac answered that it could not make this read: the connection and the list already shown are kept.
        catch MobileQueryUnavailable.notRead { message = "Mac이 지금 다음 목록을 읽지 못했습니다. 연결과 지금 목록은 그대로이고 아무것도 실행하지 않았습니다." }
        catch { message = "대상 목록이 바뀌었거나 다음 목록을 확인하지 못했습니다. Mac에 다시 연결해 처음부터 확인하세요." }
    }
    func choose(_ id: String) async {
        guard !busy, choices.contains(where: { $0.id == id }) else { return }; busy = true; defer { busy = false }
        contextID = id; observationID = nil; elements = []; detail = ""; effortLabel = ""; browserWaiting = nil; browserResult = nil
        do {
            try await flushHumanActivity()
            if purpose == .browser { try await selectBrowserContext(id) }
            else if purpose == .agentSettings { _ = try await query("status",["context":id]) }
        }
        catch { message = Self.describe(error) }
    }
    private func selectBrowserContext(_ id: String) async throws {
        contextID = id; observationID = nil; elements = []; detail = ""; browserWaiting = nil; browserResult = nil; browserWaitReadFor = nil
        _ = try await query("observe",["context":id])
        if offersBrowserWaiting { _ = try await query("waiting",["context":id]); if browserWaiting != nil { browserWaitReadFor = id } }
    }
    /// The connect-time look is a convenience, never a new way to fail: a read the Mac refuses or cannot make leaves
    /// 「탭을 고르세요」 and keeps the connection. Only a broken channel (already disconnected by `query`) fails the connect.
    private func preselectBrowserTab(listFirst: Bool) async throws {
        let generation = epoch; browserProbing = true; defer { browserProbing = false }
        do {
            if listFirst { _ = try await query("contexts") }
            if let id = try await waitingBrowserContext() { try await selectBrowserContext(id) }
        } catch {
            guard generation == epoch, client != nil else { throw error }
            contextID = nil; observationID = nil; elements = []; detail = ""; browserWaiting = nil; browserWaitReadFor = nil
        }
    }
    /// The tab to choose without asking: the only one, or among a few the single one whose AI waits. Reads are bounded
    /// (at most four `waiting` reads, once per connect, never polled); with two waiting tabs or more the person picks.
    /// A tab the Mac refuses or cannot read is skipped and counted as unread, never as 「nothing waiting」.
    private func waitingBrowserContext() async throws -> String? {
        browserWaitingTabs = nil; browserWaitProbeComplete = false
        guard !choicesHaveMore, !choices.isEmpty else { return nil }
        if choices.count == 1 { return choices[0].id }
        guard choices.count <= Self.browserWaitProbeLimit else { return nil }
        var waiting: [String] = [], unread = 0
        for choice in choices {
            browserWaiting = nil
            do { _ = try await query("waiting",["context":choice.id]) } catch MobileQueryUnavailable.notRead {}
            if let read = browserWaiting { if read.isWaiting { waiting.append(choice.id) } } else { unread += 1 }
        }
        browserWaiting = nil
        browserWaitingTabs = waiting.count; browserWaitProbeComplete = unread == 0
        return waiting.count == 1 ? waiting[0] : nil
    }
    private static let browserWaitProbeLimit = 4
    /// 「다시 확인」 in the focused 「Mac 브라우저」 card while no tab is chosen: lists the tabs again and repeats the bounded
    /// look (the connect-time look ran once and is never polled). Reads only; a read the Mac cannot make keeps the connection.
    func recheckBrowserWaiting() async {
        guard !busy, connected, purpose == .browser, offersBrowserWaiting else { return }
        busy = true; defer { busy = false }
        do { try await flushHumanActivity(); try await preselectBrowserTab(listFirst: true) }
        catch { message = Self.describe(error) }
    }
    func refreshSelection() async {
        guard !busy else { return }; busy = true; defer { busy = false }
        do {
            try await flushHumanActivity()
            if purpose == .teams, let teamRef, let teamGeneration { _ = try await query("status",["ref":teamRef,"generation":teamGeneration]) }
            else if purpose == .agent, let contextID, let agentRef { _ = try await query("status",["context":contextID,"ref":agentRef]) }
            else if let contextID {
                _ = try await query(purpose == .browser ? "observe":"status",["context":contextID])
                if purpose == .browser, offersBrowserWaiting {
                    browserWaiting = nil; browserWaitReadFor = nil
                    _ = try await query("waiting",["context":contextID]); if browserWaiting != nil { browserWaitReadFor = contextID }
                }
            }
        } catch { message = Self.describe(error) }
    }
    // MARK: 결재함 (P3, 2026-12-11). Only a Mac that offers the `approvals` op shows it; an older Mac never sees it asked for.
    private(set) var approvalInbox: (registered: Bool, cards: [CrossDeviceApprovalCard])?
    private(set) var approvalMessage = ""
    var offersApprovals: Bool { connected && purpose == .agent && commands.contains { $0.op == "approvals" && $0.mode == "query" } }
    /// Names and controlKeys from this phone's own directory rows, never from a card.
    var approvalDevices: [CrossDeviceApprovalKnownDevice] { macs.map { .init(deviceId: $0.body.deviceId, name: $0.body.name, controlKey: $0.body.controlKey) } }
    var ownApprovalFingerprint: String? { center.unified.authorization.flatMap { CrossDeviceApprovalPresentation.keyFingerprint(biometricPublicKey: $0.body.biometricPublicKey) } }
    func approvalCards(now: Date = Date()) -> [CrossDeviceApprovalPresentation] {
        guard let inbox = approvalInbox, let own = ownApprovalFingerprint, let selectedTarget else { return [] }
        return inbox.cards.map { CrossDeviceApprovalPresentation.present($0, devices: approvalDevices, ownKeyFingerprint: own,
                                                                         executorDeviceId: selectedTarget, now: Int64(now.timeIntervalSince1970 * 1000)) }
    }
    func loadApprovals() async {
        guard offersApprovals, !busy else { return }
        do { try await query("approvals") } catch { approvalInbox = nil; approvalMessage = "결재함을 불러오지 못했어요. 다시 연결한 뒤 확인하세요." }
    }
    /// Face ID first; then the one signed decision goes through `effect`, which records it before sending and never resends
    /// on an unknown result (the record's receipt is the only follow-up).
    func decideApproval(_ shown: CrossDeviceApprovalPresentation, _ decision: CrossDeviceApprovalChallenge.Decision) async {
        guard let review = shown.review, !busy, supports("decide", mode: "effect"), review.challenge.executorDeviceId == selectedTarget else { return }
        let challenge = review.challenge
        let signature: Data
        do {
            signature = try await center.unified.signApprovalDecision(challenge.decisionBytes(decision),
                reason: decision == .approve ? "결재: 허락합니다 — \(review.headline)" : "결재: 거절합니다 — \(review.headline)")
        } catch { approvalMessage = "Face ID 확인을 마치지 못해 아무것도 보내지 않았어요."; return }
        guard Int64(Date().timeIntervalSince1970 * 1000) < challenge.expiresAt else { approvalMessage = CrossDeviceApprovalText.refusal(.expired); return }
        guard let body = review.decideCommand(decision, signature: signature)["decision"] else { return }
        // Face ID can take long enough for another request to start; a decision that was not dispatched says so (2026-12-11 review).
        guard await effect("decide", ["decision": body]) else { approvalMessage = Self.approvalNotSent(busy: busy); return }
        await loadApprovals()
    }
    func stopApprovalTask(_ taskId: String) async {
        guard supports("stop", mode: "effect") else { return }
        guard await effect("stop", ["taskId": taskId]) else { approvalMessage = Self.approvalNotSent(busy: busy); return }
        await loadApprovals()
    }
    /// Nothing left this phone: no journal record, no request. The owner may try again; nothing is resent on its own.
    static func approvalNotSent(busy: Bool) -> String {
        busy ? "다른 요청을 처리하는 중이라 보내지 않았어요. 잠시 뒤 다시 시도하세요." : "연결이 바뀌어 보내지 않았어요. 다시 연결한 뒤 시도하세요."
    }
    func submitAgent(_ text: String) async { guard let contextID else { return }; await effect("submit",["context":contextID,"text":text]) }
    func readAgent(_ field: String) async {
        guard !busy, ["result","evidence","message"].contains(field), let page = agentPages[field], let offset = page.nextOffset,
              let contextID, let agentRef, let agentRevision else { return }; busy = true; defer { busy = false }
        do { try await flushHumanActivity(); _ = try await query("read",["context":contextID,"ref":agentRef,"field":field,"offset":offset,"revision":agentRevision]) }
        catch { message = "출력의 상태가 바뀌었거나 확인을 완료하지 못했습니다. 작업 상태를 다시 확인하세요." }
    }
    func openRecordedResult(_ record: CommunityMobileControlJournal.Record) async {
        guard !busy, record.phase == .consumed, let result = record.result else { return }
        await useFeature(record.purpose); busy = true; defer { busy = false }
        do {
            try await flushHumanActivity()
            if selectedTarget != record.targetDeviceID || !connected { try await open(record.targetDeviceID, expectedEnrollment: record.targetEnrollmentID) }
            let context = try await current(record.targetDeviceID,purpose)
            guard try CommunityMobileControlPolicy.receiptOwner(context.mobile) == record.ownerHash,
                  context.receiver.body.enrollmentId == record.targetEnrollmentID else { throw ScreenCommunityError.wrongCommunity }
            _ = try parse(result,op:nil,operation:record.operation)
            message = "원래 작업 결과를 열었습니다. 현재 상태는 별도로 조회하세요."
        } catch { message = "현재 등록과 일치하는 원래 작업 결과를 열지 못했습니다." }
    }
    /// Reads the plan: the Mac answers with the members it can actually start here and the ones it leaves out. A plan
    /// starts nothing — only `startPlannedTeam` does, and only for the plan revision that came back here.
    func planTeam(title: String, goal: String, members: [MobileTeamPlanRequest]) async {
        guard !busy, let contextID, supports("plan",mode:"query"), !members.isEmpty else { return }
        busy = true; defer { busy = false }
        teamPlan = nil; planExcluded = []
        do {
            try await flushHumanActivity()
            _ = try await query("plan",["project":contextID,"title":title,"goal":goal,"members":members.map(\.fields)])
        } catch { message = Self.describe(error) }
    }
    func forgetPlan() { teamPlan = nil; planExcluded = [] }
    /// 「팀 시작」: the confirmed reference, revision and digest go back exactly as read. A changed or expired plan is
    /// refused by the Mac, and this phone never builds a new plan to retry with.
    func startPlannedTeam() async {
        guard let plan = teamPlan else { return }
        await effect("create",["plan":plan.reference,"revision":plan.revision,"digest":plan.digest])
        if teamRef != nil { teamPlan = nil }
    }
    func instruct(_ text: String, member: String) async {
        guard let teamRef, let teamGeneration else { return }
        await effect("instruct",["ref":teamRef,"generation":teamGeneration,"text":text,"member":member])
    }
    func cancelTeam(member: String) async {
        guard let teamRef, let teamGeneration else { return }
        await effect("cancel",["ref":teamRef,"generation":teamGeneration,"member":member])
    }
    func createTeam(title: String, goal: String, agent: String, model: String, provider: String, effort: String, task: String) async {
        guard let contextID, ["codex","claude","hermes","agy"].contains(agent) else { return }
        var member: [String:Any] = ["agent":agent,"task":task]
        if !model.isEmpty { member["model"] = model }; if agent == "hermes", !provider.isEmpty { member["provider"] = provider }; if !effort.isEmpty { member["effort"] = effort }
        await effect("create",["project":contextID,"title":title,"goal":goal,"member":member])
    }
    func instruct(_ text: String) async { guard let teamRef, let teamGeneration else { return }; await effect("instruct",["ref":teamRef,"generation":teamGeneration,"text":text]) }
    func cancelTeam() async { guard let teamRef, let teamGeneration else { return }; await effect("cancel",["ref":teamRef,"generation":teamGeneration]) }
    func evaluate(_ text: String) async { guard let contextID else { return }; await effect("evaluate",["context":contextID,"text":text]) }
    func continueBrowser() async -> URL? {
        guard !busy, connected, purpose == .browser, supports("continuation",mode:"query") else { return nil }
        let observedEpoch = epoch
        busy = true; defer { busy = false }
        do {
            try await flushHumanActivity()
            let data = try await query("continuation")
            guard epoch == observedEpoch else { return nil }
            guard let result = try JSONSerialization.jsonObject(with:data) as? [String:Any] else { return nil }
            let url = try Self.continuationURL(result)
            if url == nil { message = "선택한 Mac 브라우저에서 이어 열 수 있는 페이지가 없습니다." }
            return url
        } catch MobileQueryUnavailable.notRead {
            message = "Mac이 지금 현재 페이지를 읽지 못했습니다. 연결은 그대로이고 아무것도 실행하지 않았습니다."
            return nil
        } catch {
            message = "Mac의 현재 페이지를 열지 못했습니다. 연결과 브라우저 상태를 확인하세요."
            return nil
        }
    }

    private static func continuationURL(_ value: [String:Any]) throws -> URL? {
        try ActionJSON.exact(value,["url"])
        if value["url"] is NSNull { return nil }
        let raw = try ActionJSON.text(value["url"],maximum:512)
        guard let url = URL(string:raw), url.scheme == "https", let host = url.host, !host.isEmpty,
              host.lowercased() != "localhost", url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil else { throw ScreenCommunityError.malformed }
        return url
    }

    /// F12 「허용」: the one paused action this phone read, by its opaque approval. The AI still sends it again itself.
    func approveBrowserWait() async {
        guard let contextID, let waiting = browserWaiting, waiting.canApprove, let approval = waiting.approval else { return }
        await effect("approve",["context":contextID,"approval":approval])
    }
    /// F12 「AI 멈추기」: ends the AI's control of that page; the person continues on the Mac.
    func takeBrowserBack() async { guard let contextID else { return }; await effect("take",["context":contextID]) }
    func browser(_ op: String, element: MobileBrowserElement, value: String) async {
        guard ["click","fill","select"].contains(op), let contextID, let observationID, elements.contains(where: { $0.id == element.id }) else { return }
        var fields: [String:Any] = ["context":contextID,"observationId":observationID,"selector":element.selector]
        if let frame = element.frame { fields["frame"] = frame }; if op == "fill" { fields["text"] = value }; if op == "select" { guard element.options.contains(value) else { return }; fields["value"] = value }
        await effect(op,fields); self.observationID = nil; elements = [] // A new action always requires a new observation.
    }
    /// True once the request was taken up (busy set, journal path entered), whatever its outcome; false when nothing was sent.
    @discardableResult
    private func effect(_ op: String, _ fields: [String:Any]) async -> Bool {
        guard !busy, supports(op,mode:"effect"), let client, let selectedTarget else { return false }; busy = true; defer { busy = false }
        var record: CommunityMobileControlJournal.Record?
        do {
            try await flushHumanActivity()
            let context = try await current(selectedTarget,purpose), bytes = try command(op,fields), operation = try CommunityMobileControlOperation.make()
            record = try journal.prepare(operation:operation,context:context,command:bytes) // Before dispatch, including process loss.
            let response = try await client.request(.effect(purpose:purpose,operation:operation,command:bytes))
            let terminal = try parse(response.result,op:op,operation:operation)
            try journal.receive(operation.operationId,ownerHash:record!.ownerHash,response:response,terminal:terminal)
            if terminal { try await consume(record!,response:response) }
            try loadRecords()
        } catch {
            if let record {
                try? journal.markUnknown(record.id,ownerHash:record.ownerHash); try? loadRecords(); message = "실행 결과를 확정하지 못했습니다. 아래 원래 작업의 결과만 조회하세요."
                if purpose == .browser { browserResult = MobileBrowserWaiting.unknownResult }
            }
            else { message = Self.describe(error); if purpose == .browser { browserResult = message } }
        }
        return true
    }
    func recover(_ record: CommunityMobileControlJournal.Record) async {
        guard !busy else { return }
        await useFeature(record.purpose); busy = true; defer { busy = false }
        do {
            try await flushHumanActivity()
            if selectedTarget != record.targetDeviceID || !connected { try await open(record.targetDeviceID, expectedEnrollment: record.targetEnrollmentID) }
            guard let client else { throw ScreenCommunityError.service("SESSION_EXPIRED") }
            let context = try await current(record.targetDeviceID,purpose)
            guard try CommunityMobileControlPolicy.receiptOwner(context.mobile) == record.ownerHash, context.receiver.body.enrollmentId == record.targetEnrollmentID else { throw ScreenCommunityError.wrongCommunity }
            let response = try await client.request(.receipt(operation:record.operation))
            let value = try ActionJSON.object(response.result)
            if value["outcome"] as? String == "consumed" {
                try checkReceipt(value,operation:record.operation,extra:[])
                guard let digest = record.resultDigest, record.phase == .accepted || record.phase == .consumed else { throw ScreenCommunityError.wrongRequest }
                try journal.markConsumed(record.id,ownerHash:record.ownerHash,resultDigest:digest)
            } else {
                let terminal = try parse(response.result,op:nil,operation:record.operation)
                try journal.receive(record.id,ownerHash:record.ownerHash,response:response,terminal:terminal)
                if terminal { try await consume(record,response:response) }
            }
            try loadRecords()
        } catch { message = "원래 영수증 확인을 완료하지 못했습니다. 다시 실행하지 않았습니다." }
    }
    // MARK: 「아젠투지 CEO」 — the person talks only to the CEO (src/ceoRole.ts, 2026-11-18). The message goes to ONE Mac's OPS
    // with this header; that Mac works as the CEO and hands work to the other Macs itself. Only a phone-originated request
    // with the header becomes a CEO task (src/opsRequestHost.ts), so the Macs it hands work to never fan out again.

    /// Must equal OPS_CEO_HEADER in src/ceoRole.ts (tests/ceo-role.test.ts keeps them equal).
    static let ceoHeader = "[아젠투지 CEO에게 · 여러 기기를 지휘해 주세요]\n"
    /// The Macs that may take the CEO message, the one this phone last worked with first.
    func ceoMacOrder(preferred: String?) -> [String] {
        let ids = fleetMacs.map(\.deviceID)
        guard let preferred, ids.contains(preferred) else { return ids }
        return [preferred] + ids.filter { $0 != preferred }
    }
    /// One message, one Mac at a time. Only a Mac the message provably never reached (not sent) passes it to the next;
    /// once one Mac is sending, waiting or unknown, no other Mac gets it — an unknown request is only ever read back.
    func askCeo(_ text: String, preferred: String?) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        for deviceID in ceoMacOrder(preferred: preferred) {
            await askFleet(Self.ceoHeader + trimmed, deviceIDs: [deviceID])
            guard fleet?.entry(deviceID)?.state == .notSent else { return }
        }
    }

    // MARK: 「등록된 모든 Mac에 같은 질문」 — the existing mobile-agent submit, once per chosen Mac, nothing merged.

    /// The Macs that allow the OPS request feature, in the order the community lists them.
    var fleetMacs: [FleetAskLedger.Mac] { macs.filter { offers[$0.body.deviceId]?.contains(.agent) == true }.map { .init(deviceID:$0.body.deviceId,name:$0.body.name) } }
    /// A new question replaces the cards only once none of them is still waiting, sending or unknown.
    var fleetCanAskAgain: Bool { fleet?.entries.allSatisfy { [.answered, .refused, .notSent, .ready].contains($0.state) } ?? true }
    func askFleet(_ question: String, deviceIDs: Set<String>) async {
        guard !busy, fleetCanAskAgain else { return }
        await useFeature(.agent) // the question goes out on the OPS request feature whichever feature was open
        do { fleet = try FleetAskLedger(question:question,macs:fleetMacs.filter { deviceIDs.contains($0.deviceID) }) }
        catch { fleetMessage = "질문은 비우지 말고, Mac은 1대에서 \(FleetAskLedger.maximumMacs)대까지 고르세요."; return }
        await fleetSendUnsent()
    }
    /// Sends to each Mac nothing has left for yet (never to one that is waiting, unknown or answered), one at a time.
    func fleetSendUnsent() async {
        guard !busy, let pending = fleet?.unsent, !pending.isEmpty else { return }
        await useFeature(.agent); busy = true; defer { busy = false }
        fleetMessage = "Mac마다 따로 보내는 중입니다."
        do { try await flushHumanActivity() } catch { fleetMessage = Self.describe(error); return }
        for deviceID in pending { await fleetSend(deviceID) }
        await disconnect(); try? loadRecords()
        fleetMessage = fleetSummary()
    }
    private func fleetSend(_ deviceID: String) async {
        guard purpose == .agent, let question = fleet?.question else { return }
        var record: CommunityMobileControlJournal.Record?
        do {
            try await open(deviceID)
            guard let client, commands.contains(where: { $0.op == "submit" && $0.mode == "effect" }) else { throw FleetNotSent.reason("이 Mac은 휴대폰의 OPS 요청을 허용하지 않았습니다.") }
            guard let choice = choices.first else { throw FleetNotSent.reason("이 Mac에 질문을 받을 OPS가 없습니다.") }
            let context = try await current(deviceID,.agent), bytes = try command("submit",["context":choice.id,"text":question])
            // Minted for this Mac alone, right before its own send: the Mac refuses an id older than 30 s.
            let operation = try CommunityMobileControlOperation.make()
            try fleet?.beginSend(deviceID,operationID:operation.operationId,createdAt:operation.createdAt,context:choice.id,now:Int64(Date().timeIntervalSince1970 * 1000))
            record = try journal.prepare(operation:operation,context:context,command:bytes) // Before dispatch, including process loss.
            let response = try await client.request(.effect(purpose:.agent,operation:operation,command:bytes))
            let outcome = try FleetAskLedger.decodeSubmit(response.result)
            try fleet?.receiveSubmit(deviceID,outcome)
            let terminal: Bool; if case .accepted = outcome { terminal = true } else { terminal = false }
            try journal.receive(operation.operationId,ownerHash:record!.ownerHash,response:response,terminal:terminal)
            if terminal { try await consume(record!,response:response) }
        } catch {
            if let record {
                // It may have left. Never again under a new id: from here only this id's receipt is read.
                try? journal.markUnknown(record.id,ownerHash:record.ownerHash)
                if fleet?.entry(deviceID)?.state == .sending { try? fleet?.markUnknown(deviceID) }
            } else { try? fleet?.markNotSent(deviceID,reason:Self.fleetReason(error)) }
        }
    }
    /// Reads each answer with the same `status` the single request uses, one Mac at a time. A Mac not read now keeps its last answer.
    func fleetCheckAnswers(only deviceID: String? = nil) async {
        guard !busy, let ledger = fleet else { return }
        let asked = ledger.entries.map(\.deviceID).filter { (deviceID == nil || $0 == deviceID) && ledger.statusRequest($0) != nil }
        guard !asked.isEmpty else { return }
        await useFeature(.agent)
        busy = true; defer { busy = false }
        do { try await flushHumanActivity() } catch { fleetMessage = Self.describe(error); return }
        var missed: [String] = []
        for id in asked {
            guard let request = fleet?.statusRequest(id) else { continue }
            do {
                try await open(id)
                guard let client, commands.contains(where: { $0.op == "status" && $0.mode == "query" }) else { throw FleetNotSent.reason("") }
                let response = try await client.request(.query(purpose:.agent,command:command("status",["context":request.context,"ref":request.ref])))
                try fleet?.receiveStatus(id,FleetAskLedger.decodeStatus(response.result))
            } catch { missed.append(fleet?.entry(id)?.name ?? id) }
        }
        await disconnect()
        fleetMessage = missed.isEmpty ? fleetSummary() : "\(missed.joined(separator:", "))의 답을 지금 읽지 못했습니다. 다시 보내지 않았습니다."
    }
    /// The only action an unknown card has: the receipt of its original id. Nothing is sent again.
    func fleetReadReceipt(_ deviceID: String) async {
        guard !busy, let request = fleet?.receiptRequest(deviceID) else { return }
        await useFeature(.agent); busy = true; defer { busy = false }
        do {
            try await flushHumanActivity()
            guard let own = center.unified.authorization else { throw ScreenCommunityError.service("SESSION_EXPIRED") }
            let owner = try CommunityMobileControlPolicy.receiptOwner(own)
            guard let record = try journal.records(ownerHash:owner).first(where: { $0.id == request.operationID && $0.operation.createdAt == request.createdAt && $0.targetDeviceID == deviceID && $0.purpose == .agent }) else { throw ScreenCommunityError.wrongRequest }
            try await open(deviceID)
            guard let client else { throw ScreenCommunityError.service("SESSION_EXPIRED") }
            let context = try await current(deviceID,.agent)
            guard try CommunityMobileControlPolicy.receiptOwner(context.mobile) == record.ownerHash, context.receiver.body.enrollmentId == record.targetEnrollmentID else { throw ScreenCommunityError.wrongCommunity }
            let response = try await client.request(.receipt(operation:record.operation))
            let outcome = try FleetAskLedger.decodeSubmit(response.result)
            try fleet?.receiveReceipt(deviceID,outcome)
            switch outcome {
            case .consumed:
                if let digest = record.resultDigest, record.phase == .accepted || record.phase == .consumed { try journal.markConsumed(record.id,ownerHash:record.ownerHash,resultDigest:digest) }
            case .accepted:
                try journal.receive(record.id,ownerHash:record.ownerHash,response:response,terminal:true); try await consume(record,response:response)
            case .undetermined, .refused:
                try journal.receive(record.id,ownerHash:record.ownerHash,response:response,terminal:false)
            }
            fleetMessage = fleetSummary()
        } catch { fleetMessage = "원래 요청의 결과를 확인하지 못했습니다. 다시 보내지 않았습니다." }
        await disconnect(); try? loadRecords()
    }
    /// Closes the cards. Each original request stays in 「이 기기의 원래 작업 기록」, where an unknown one is still only looked up.
    func fleetClear() { guard !busy else { return }; fleet = nil; fleetMessage = "" }
    private func fleetSummary() -> String {
        guard let entries = fleet?.entries else { return "" }
        func count(_ states: [FleetAskLedger.State]) -> Int { entries.filter { states.contains($0.state) }.count }
        var parts: [String] = []
        if count([.accepted]) > 0 { parts.append("받음 \(count([.accepted]))대") }
        if count([.answered]) > 0 { parts.append("답 \(count([.answered]))대") }
        if count([.unknown]) > 0 { parts.append("결과 확인 필요 \(count([.unknown]))대") }
        if count([.notSent, .ready]) > 0 { parts.append("보내지 못함 \(count([.notSent, .ready]))대") }
        if count([.refused]) > 0 { parts.append("거절 \(count([.refused]))대") }
        return parts.joined(separator:" · ")
    }
    private static func fleetReason(_ error: Error) -> String {
        if case let FleetNotSent.reason(text) = error, !text.isEmpty { return text }
        if case FleetAskLedger.FleetAskError.stale = error { return "보내기 직전 확인이 늦어 보내지 않았습니다. 다시 보내면 새 번호로 보냅니다." }
        return "보내지 않았습니다 · \(describe(error))"
    }
    private func consume(_ record: CommunityMobileControlJournal.Record, response: CommunityMobileControlResponse) async throws {
        guard let client else { throw ScreenCommunityError.service("SESSION_EXPIRED") }
        let ack = try await client.request(.consumed(operation:record.operation,resultDigest:response.resultDigest))
        let value = try ActionJSON.object(ack.result); try checkReceipt(value,operation:record.operation,extra:[])
        guard value["outcome"] as? String == "consumed" else { throw ScreenCommunityError.wrongRequest }
        try journal.markConsumed(record.id,ownerHash:record.ownerHash,resultDigest:response.resultDigest)
    }
    func forget(_ record: CommunityMobileControlJournal.Record) {
        do { try journal.forgetConsumed(record.id,ownerHash:record.ownerHash); try loadRecords() } catch { message = "완료를 확인한 기록만 정리할 수 있습니다." }
    }
    private func checkReceipt(_ value: [String:Any], operation: CommunityMobileControlOperation, extra: Set<String>) throws {
        try ActionJSON.exact(value,Set(["outcome","operationId","createdAt"]).union(extra))
        guard value["operationId"] as? String == operation.operationId, let n = value["createdAt"] as? NSNumber,
              CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue == Double(operation.createdAt) else { throw ScreenCommunityError.wrongRequest }
    }
    private func parse(_ bytes: Data, op: String?, operation: CommunityMobileControlOperation?, followingCursor: String? = nil) throws -> Bool {
        let v = try ActionJSON.object(bytes)
        if let outcome = v["outcome"] as? String, ["pending","unknown","expired","unseen"].contains(outcome), let operation {
            try checkReceipt(v,operation:operation,extra:v["code"] == nil ? []:["code"])
            message = MobileBrowserWaiting.resultText(outcome) + " 원래 영수증만 조회할 수 있습니다."
            if purpose == .browser { browserResult = MobileBrowserWaiting.resultText(outcome) }
            return false
        }
        if v["outcome"] as? String == "refused" {
            try ActionJSON.exact(v,["outcome","code"]); let code = try ActionJSON.text(v["code"],maximum:80)
            message = MobileBrowserWaiting.refusalText(code); if purpose == .browser, operation != nil { browserResult = message }
            return false
        }
        // A browser read the Mac could not make (src/communityMobileControlHost.ts answers a failed query this way).
        if purpose == .browser, operation == nil, Set(v.keys) == ["outcome","code"], v["outcome"] as? String == "unknown",
           v["code"] as? String == "MOBILE_QUERY_UNAVAILABLE" { throw MobileQueryUnavailable.notRead }
        if op == "projects" || op == "contexts" || op == "targets" {
            let page = try CommunityMobileControlChoicePage.decode(bytes,purpose:purpose,operation:op!)
            try choiceList.accept(page,following:followingCursor)
            choices = choiceList.choices; choicesHaveMore = choiceList.nextCursor != nil; choiceLimitReached = choiceList.limitReached
            return false
        }
        switch purpose {
        case .teams:
            if op == "plan" { try installPlan(v); return false }
            if v["outcome"] as? String == "accepted" {
                try ActionJSON.exact(v,["outcome","ref","generation"]); teamRef = try ActionJSON.id(v["ref"]); teamGeneration = try ActionJSON.id(v["generation"]); message = "팀 실행을 접수했습니다. 상태 조회로 진행 상황을 확인하세요."; return true
            }
            if v["outcome"] as? String == "instructed" {
                try ActionJSON.exact(v,v["member"] == nil ? ["outcome","delivery"]:["outcome","delivery","member"])
                _ = try ActionJSON.text(v["delivery"],maximum:80)
                if let raw = v["member"] { message = "팀원 \(try ActionJSON.text(raw,maximum:3))에게 보낸 지시 결과를 기록했습니다." }
                else { message = "팀 지시 결과를 기록했습니다." }
                return true
            }
            if v["outcome"] as? String == "cancelled" {
                if v["closed"] == nil, v["unstarted"] == nil { try ActionJSON.exact(v,["outcome"]); message = "팀 중지를 확인했습니다."; return true }
                try ActionJSON.exact(v,["outcome","closed","unstarted"])
                let closed = try Self.memberIdentifiers(v["closed"]), unstarted = try Self.memberIdentifiers(v["unstarted"])
                // 「시작된 팀원의 실제 정지 결과를 확인한다」: a member with no session was never running, which is not a stop.
                message = "정지를 확인한 팀원: " + (closed.isEmpty ? "없음":closed.joined(separator:" · "))
                    + (unstarted.isEmpty ? "":" · 시작 기록이 없는 팀원: " + unstarted.joined(separator:" · "))
                return true
            }
            guard op == "status" else { throw ScreenCommunityError.malformed }
            let allowed: Set<String> = ["ref","generation","state","delivery","report","members"]
            guard Set(v.keys).isSubset(of:allowed), Set(["ref","generation","state"]).isSubset(of:Set(v.keys)), try ActionJSON.id(v["ref"]) == teamRef, try ActionJSON.id(v["generation"]) == teamGeneration else { throw ScreenCommunityError.wrongRequest }
            detail = "상태: \(try ActionJSON.text(v["state"],maximum:80))"
            if let rows = v["members"] as? [[String:Any]] {
                guard v["delivery"] == nil, v["report"] == nil, rows.count <= MobileTeamPlan.maximumMembers else { throw ScreenCommunityError.malformed }
                teamMembers = try rows.map(Self.memberStatus); return false
            }
            guard v["members"] == nil else { throw ScreenCommunityError.malformed }
            teamMembers = []
            if let report = v["report"] as? [String:Any] { try ActionJSON.exact(report,["status","summary"]); detail += "\n" + (try ActionJSON.text(report["summary"],maximum:16_000)) }; return false
        case .agentSettings:
            if v["outcome"] as? String == "evaluated" { try ActionJSON.exact(v,["outcome","effort"]); guard let effort = v["effort"] as? [String:Any] else { throw ScreenCommunityError.malformed }; try showEffort(effort); message = "기존 CLI 정책을 유지하며 에포트를 재평가했습니다."; return true }
            guard op == "status" else { throw ScreenCommunityError.malformed }; try showEffort(v); return false
        case .browser:
            if op == "continuation" { _ = try Self.continuationURL(v); return false }
            if op == "waiting" { browserWaiting = try MobileBrowserWaiting.decode(bytes); return false }
            if let outcome = v["outcome"] as? String, Set(v.keys) == ["outcome"], let said = MobileBrowserWaiting.outcomeText(outcome) {
                message = said; browserWaiting = nil; browserResult = said
                // After 「AI 멈추기」 this context is the person's on the Mac: nothing more is offered for it here.
                if outcome == "taken" { contextID = nil; observationID = nil; elements = []; detail = "" }
                return true
            }
            if let outcome = v["outcome"] as? String, ["completed","applied","unknown","rejected","reviewed"].contains(outcome), Set(v.keys) == ["outcome"] {
                message = MobileBrowserWaiting.resultText(outcome); browserResult = message; return true
            }
            guard op == "observe" else { throw ScreenCommunityError.malformed }; try ActionJSON.exact(v,["observation"])
            if v["observation"] is NSNull { observationID = nil; elements = []; detail = "현재 확인할 브라우저 화면이 없습니다."; return false }
            guard let o = v["observation"] as? [String:Any] else { throw ScreenCommunityError.malformed }; try ActionJSON.exact(o,["id","title","text","elements","truncated"])
            observationID = try ActionJSON.text(o["id"],maximum:64); detail = try ActionJSON.text(o["title"],maximum:720) + "\n" + ActionJSON.text(o["text"],maximum:16_000)
            guard try ActionJSON.bool(o["truncated"]), let rows = o["elements"] as? [[String:Any]], rows.count <= 16 else { throw ScreenCommunityError.malformed }
            elements = try rows.map { row in
                guard Set(row.keys).isSubset(of:["selector","role","name","frame","shadow","options","moreOptions"]) else { throw ScreenCommunityError.malformed }
                let selector = try ActionJSON.text(row["selector"],maximum:4096), role = try ActionJSON.text(row["role"],maximum:120), name = try ActionJSON.text(row["name"],maximum:1000)
                let frame = try row["frame"].map { try ActionJSON.text($0,maximum:4) }
                if let frame { guard frame.range(of:"^(main|f[1-9][0-9]?)$",options:.regularExpression) != nil else { throw ScreenCommunityError.malformed } }
                let options: [String]
                if let raw = row["options"] as? [String] { guard raw.count <= 100 else { throw ScreenCommunityError.malformed }; options = try raw.map { try ActionJSON.text($0,maximum:1000) } }
                else if let raw = row["options"] as? [[String:Any]] { guard raw.count <= 100 else { throw ScreenCommunityError.malformed }; options = try raw.map { try ActionJSON.text($0["value"],maximum:1000) } }
                else { options = [] }
                return .init(selector:selector,role:role,name:name,frame:frame,options:options)
            }; return false
        case .agent:
            if op == "approvals" { approvalInbox = try CrossDeviceApprovalCard.decodeInbox(bytes); approvalMessage = ""; return false }
            if Set(v.keys) == ["approvalId","state","outcome","taskStopped"] {
                _ = try ActionJSON.id(v["approvalId"]); let state = try ActionJSON.text(v["state"],maximum:16), outcome = try ActionJSON.text(v["outcome"],maximum:16)
                _ = try ActionJSON.bool(v["taskStopped"])
                guard ["decided","already","closed","superseded"].contains(outcome) else { throw ScreenCommunityError.malformed }
                approvalMessage = outcome == "superseded" ? CrossDeviceApprovalText.result("superseded", decidedHere: nil)
                    : CrossDeviceApprovalText.result(state, decidedHere: outcome == "decided" ? true : nil)
                message = approvalMessage; return true
            }
            if Set(v.keys) == ["taskId","stopped","fresh"] || Set(v.keys) == ["taskId","stopped"] {
                _ = try ActionJSON.id(v["taskId"]); guard try ActionJSON.bool(v["stopped"]) else { throw ScreenCommunityError.malformed }
                approvalMessage = "작업을 멈췄어요. 그 Mac은 이 작업을 더 진행하지 않아요."; message = approvalMessage; return true
            }
            if v["accepted"] != nil, try ActionJSON.bool(v["accepted"]) {
                try ActionJSON.exact(v,["accepted","ref","createdAt"])
                guard let operation, try ActionJSON.id(v["ref"]) == operation.operationId,
                      try integer(v["createdAt"]) == operation.createdAt else { throw ScreenCommunityError.wrongRequest }
                agentRef = operation.operationId; agentRevision = nil; agentPages = [:]
                message = "Mac의 현재 OPS에 요청을 접수했습니다. 완료 여부는 상태 조회로 확인하세요."; return true
            }
            if op == "status" {
                try ActionJSON.exact(v,["ref","state","createdAt","updatedAt","result","evidence","message"])
                guard try ActionJSON.id(v["ref"]) == agentRef else { throw ScreenCommunityError.wrongRequest }
                _ = try integer(v["createdAt"]); agentRevision = try integer(v["updatedAt"])
                detail = "OPS 요청 상태: \(try ActionJSON.text(v["state"],maximum:80))"
                for field in ["result","evidence","message"] { agentPages[field] = try agentPage(v[field]) }; return false
            }
            if op == "read" {
                try ActionJSON.exact(v,["ref","field","revision","text","nextOffset","totalChars"])
                let field = try ActionJSON.text(v["field"],maximum:8)
                guard try ActionJSON.id(v["ref"]) == agentRef, ["result","evidence","message"].contains(field),
                      try integer(v["revision"]) == agentRevision else { throw ScreenCommunityError.wrongRequest }
                agentPages[field] = try agentPage(["text":v["text"] as Any,"nextOffset":v["nextOffset"] as Any,"totalChars":v["totalChars"] as Any]); return false
            }
            throw ScreenCommunityError.malformed
        }
    }
    private func installPlan(_ v: [String:Any]) throws {
        if v["plan"] is NSNull {
            try ActionJSON.exact(v,["plan","excluded"])
            teamPlan = nil; planExcluded = try Self.exclusions(v["excluded"])
            message = "이 Mac에서 시작할 수 있는 팀원이 없습니다. 아래 사유를 보고 구성을 고치세요."
            return
        }
        try ActionJSON.exact(v,["plan","revision","digest","expiresInSeconds","project","members","excluded"])
        let digest = try ActionJSON.text(v["digest"],maximum:64)
        guard digest.range(of:"^[0-9a-f]{64}$",options:.regularExpression) != nil,
              let rows = v["members"] as? [[String:Any]], !rows.isEmpty, rows.count <= MobileTeamPlan.maximumMembers else { throw ScreenCommunityError.malformed }
        let members: [MobileTeamPlanMember] = try rows.map { row in
            try ActionJSON.exact(row,["name","agent","role","task"])
            let role = try ActionJSON.text(row["role"],maximum:8)
            guard ["worker","reviewer"].contains(role) else { throw ScreenCommunityError.malformed }
            return .init(name:try ActionJSON.text(row["name"],maximum:48),agent:try ActionJSON.text(row["agent"],maximum:16),
                role:role,task:try ActionJSON.text(row["task"],maximum:240))
        }
        guard Set(members.map(\.name)).count == members.count else { throw ScreenCommunityError.malformed }
        planExcluded = try Self.exclusions(v["excluded"])
        teamPlan = .init(reference:try ActionJSON.id(v["plan"]),revision:try ActionJSON.id(v["revision"]),digest:digest,
            project:try ActionJSON.text(v["project"],maximum:120),expiresInSeconds:Int(try integer(v["expiresInSeconds"])),members:members)
        message = "계획을 확인하세요. 「팀 시작」은 이 계획 그대로 시작합니다."
    }
    private static func exclusions(_ raw: Any?) throws -> [MobileTeamPlanExclusion] {
        guard let rows = raw as? [[String:Any]], rows.count <= MobileTeamPlan.maximumMembers else { throw ScreenCommunityError.malformed }
        return try rows.map { row in
            try ActionJSON.exact(row,["agent","reason"])
            return .init(agent:try ActionJSON.text(row["agent"],maximum:24),reason:try ActionJSON.text(row["reason"],maximum:240))
        }
    }
    private static func memberStatus(_ row: [String:Any]) throws -> MobileTeamMemberStatus {
        guard Set(row.keys).isSubset(of:["id","name","agent","role","state","delivery","report"]),
              Set(["id","name","agent","role","state","delivery"]).isSubset(of:Set(row.keys)) else { throw ScreenCommunityError.malformed }
        let role = try ActionJSON.text(row["role"],maximum:8)
        guard ["worker","reviewer"].contains(role) else { throw ScreenCommunityError.malformed }
        var report: String?
        if let raw = row["report"] as? [String:Any] {
            try ActionJSON.exact(raw,["status","summary"])
            let status = try ActionJSON.text(raw["status"],maximum:16), summary = try ActionJSON.text(raw["summary"],maximum:1200)
            report = status + " · " + summary
        } else if row["report"] != nil { throw ScreenCommunityError.malformed }
        let id = try ActionJSON.text(row["id"],maximum:3)
        guard id.range(of:"^m[1-9][0-9]?$",options:.regularExpression) != nil else { throw ScreenCommunityError.malformed }
        return .init(id:id,name:try ActionJSON.text(row["name"],maximum:48),agent:try ActionJSON.text(row["agent"],maximum:16),
            role:role,state:try ActionJSON.text(row["state"],maximum:16),delivery:try ActionJSON.text(row["delivery"],maximum:16),report:report)
    }
    private static func memberIdentifiers(_ raw: Any?) throws -> [String] {
        guard let rows = raw as? [String], rows.count <= MobileTeamPlan.maximumMembers else { throw ScreenCommunityError.malformed }
        return try rows.map { value in
            let id = try ActionJSON.text(value,maximum:3)
            guard id.range(of:"^m[1-9][0-9]?$",options:.regularExpression) != nil else { throw ScreenCommunityError.malformed }
            return id
        }
    }
    private func integer(_ value: Any?) throws -> Int64 {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue >= 0,
              n.doubleValue <= 9_007_199_254_740_991, floor(n.doubleValue) == n.doubleValue else { throw ScreenCommunityError.malformed }; return n.int64Value
    }
    private func agentPage(_ raw: Any?) throws -> MobileAgentPage {
        guard let p = raw as? [String:Any] else { throw ScreenCommunityError.malformed }; try ActionJSON.exact(p,["text","nextOffset","totalChars"])
        let total = try integer(p["totalChars"]), next: Int64?
        if p["nextOffset"] is NSNull { next = nil } else { next = try integer(p["nextOffset"]) }
        guard next == nil || next! <= total else { throw ScreenCommunityError.malformed }
        return .init(text:try ActionJSON.text(p["text"],maximum:16_000),nextOffset:next.map(Int.init),totalChars:Int(total))
    }
    private func showEffort(_ v: [String:Any]) throws {
        guard Set(v.keys).isSubset(of:["auto","mode","session"]) else { throw ScreenCommunityError.malformed }; _ = try ActionJSON.bool(v["auto"])
        let mode = try v["mode"].map { try ActionJSON.text($0,maximum:16) } ?? "기존 설정"
        guard ["auto","recommend","off","기존 설정"].contains(mode) else { throw ScreenCommunityError.malformed }
        var level: String?
        if let session = v["session"] as? [String:Any] { guard Set(session.keys).isSubset(of:["agent","mode","tier","reason","level","origin","skipped","seen","manual","runtimeStatus","advice"]) else { throw ScreenCommunityError.malformed }; if let raw = session["level"] as? String { level = try ActionJSON.text(raw,maximum:80) } }
        effortLabel = MacEffortLabel.text(mode:v["mode"] == nil ? nil : mode,auto:try ActionJSON.bool(v["auto"]),level:level)
        detail = "CLI 정책: \(mode)" + (level.map { " · \($0)" } ?? "")
    }
    private func suspend() { epoch &+= 1; connected = false; approvalInbox = nil; detail = ""; effortLabel = ""; teamPlan = nil; planExcluded = []; teamMembers = []; commands = []; choices = []; choiceList = .init(); choicesHaveMore = false; choiceLimitReached = false; elements = []; observationID = nil; browserWaiting = nil; browserResult = nil; browserWaitReadFor = nil; browserWaitingTabs = nil; browserWaitProbeComplete = false; browserProbing = false; let old = client; client = nil; Task { await old?.close() }; message = "앱이 비활성화되어 연결을 중지했습니다. 유효한 공통 사용 세션으로 다시 연결할 수 있습니다." }
    func disconnect() async { epoch &+= 1; approvalInbox = nil; if let suspension { center.unified.useSession.removeSuspensionObserver(suspension); self.suspension = nil }; let old = client; client = nil; connected = false; detail = ""; effortLabel = ""; teamPlan = nil; planExcluded = []; teamMembers = []; selectedTarget = nil; selectedEnrollment = nil; contextID = nil; commands = []; choices = []; choiceList = .init(); choicesHaveMore = false; choiceLimitReached = false; elements = []; observationID = nil; browserWaiting = nil; browserResult = nil; browserWaitReadFor = nil; browserWaitingTabs = nil; browserWaitProbeComplete = false; browserProbing = false; teamRef = nil; teamGeneration = nil; agentRef = nil; agentRevision = nil; agentPages = [:]; await old?.close() }
    static func describe(_ error: Error) -> String {
        if case CommunityMobileControlClientError.unknown = error { return "결과를 확정하지 못했습니다. 원래 작업의 영수증만 조회하세요." }
        if case CommunityMobileControlClientError.notDispatched = error { return "연결 상태를 확인하지 못해 보내지 않았습니다." }
        if case MobileQueryUnavailable.notRead = error { return MobileBrowserWaiting.queryUnavailable }
        return MobileScreenCommunity.describe(error)
    }
}
