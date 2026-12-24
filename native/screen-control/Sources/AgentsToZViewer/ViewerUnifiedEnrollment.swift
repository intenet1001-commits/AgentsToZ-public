#if os(macOS)
import Foundation
import LocalAuthentication
import ScreenControlCore

/// Revision 6 (docs/design/community-desktop-trust-2026-11-03.md): before asking a management device, a Mac set up with this
/// AgentsToZ backend joins by itself. `ticket` asks the signed main app for a one-use ticket; `approve` is this Mac's own
/// owner approval (Touch ID, or the Mac password for an owner-presence key) and returns a signer of the plan's BIO key.
struct ViewerAutoJoin {
    let ticket: @MainActor (_ profileId: String, _ deviceId: String, _ digest: String) async throws -> String
    let approve: @MainActor (CommunityOwnerVerificationPolicy) async throws -> any TranscriptSigner
    var prepareFresh: (@MainActor (CommunityAccessPlan, String) async throws -> CommunityAutoJoin.Prepared)? = nil
}
enum ViewerRegistrationOutcome: Equatable {
    /// Joined now without a management device; the community's other devices hear about it.
    case joinedByItself
    /// An approval request is waiting on a management device.
    case awaitingApproval
    /// Nothing new was sent: an existing registration or request was confirmed instead.
    case alreadyRegistered
    /// Why it asked for approval instead of joining by itself (nil when it joined, or auto-join was not tried).
    static func fallbackCopy(_ code: String?) -> String? {
        switch code {
        case nil: nil
        case "JOIN_TICKET_NOT_CONFIGURED", "JOIN_TICKET_BACKEND_MISSING", "AUTO_JOIN_OFF": "이 커뮤니티는 자동 등록이 꺼져 있어"
        case "AUTO_JOIN_SUSPENDED": "최근 자동 등록이 해제되어"
        case "REGISTRATION_REVOKED": "이 Mac은 해제된 적이 있어"
        default: "자동 등록을 지금 확인하지 못해"
        }
    }
}

/// Selection is only an intent. It creates neither device authority nor an executable feature.
struct ViewerFeatureSelection: Equatable {
    /// Every desktop feature, device trust and owner delegation included: entering the community once is the only setup
    /// (docs/design/community-desktop-trust-2026-11-03.md revision 5, 2026-11-07). The review still names device trust.
    static let everything = CommunityCapability.allCases
    /// 「자세히」 starts where 「모든 기능으로 등록 요청」 ends (revision 9, 2026-11-14): one list, everything ticked, a part still
    /// chosen by unticking. Until then it started at screen view and control only, so a request sent from 「자세히」 quietly
    /// left out 에이전트 통신·Teams·기기 신뢰.
    private(set) var capabilities: [CommunityCapability] = Self.everything
    mutating func selectAll() { capabilities = Self.everything }
    mutating func restore(_ values:[CommunityCapability]) { capabilities=values }
    mutating func set(_ capability: CommunityCapability, selected: Bool) {
        var set = Set(capabilities)
        if selected {
            if capability == .ownerDelegation,![CommunityCapability.desktopTrust,.receiveView,.receiveControl].allSatisfy(set.contains) {return}
            set.insert(capability)
            if capability == .screenControl { set.insert(.screenView) }
            if capability == .receiveControl { set.insert(.receiveView) }
        } else {
            set.remove(capability)
            if capability == .screenView { set.remove(.screenControl) }
            if capability == .receiveView { set.remove(.receiveControl) }
            if !set.contains(.screenView),!set.contains(.receiveView) { set.remove(.desktopTrust) }
        }
        if ![CommunityCapability.desktopTrust,.receiveView,.receiveControl].allSatisfy(set.contains) {set.remove(.ownerDelegation)}
        capabilities = CommunityCapability.allCases.filter(set.contains)
    }
}

struct ViewerPreparedEnrollment: Codable, Equatable, Sendable {
    let planId: String, communityId: String, digest: String
    let expiresAt: Int64
    func isCurrent(at: Date = Date()) -> Bool { expiresAt > Int64(at.timeIntervalSince1970 * 1000) }
    func validate(plan: CommunityAccessPlan, at: Date, allowExpired: Bool = false) throws {
        guard UUID(uuidString: planId)?.uuidString.lowercased() == planId,
              UUID(uuidString: communityId)?.uuidString.lowercased() == communityId,
              digest == (try plan.digest), (allowExpired || expiresAt > Int64(at.timeIntervalSince1970 * 1000)) else {
            throw ScreenCommunityError.wrongCommunity
        }
    }
}
/// While a registration code is live: how long is left and where the 관리 기기 shows the request.
/// «유효 시간 안에 확인하세요» alone let 3호's ten-minute code lapse unapproved (2026-11-06).
/// Both admin surfaces list a request as 「<이름> · 기능 등록 검토」 (iOS 「아젠투지 커뮤니티」, Viewer 「AgentsToZ 커뮤니티 기기」).
enum ViewerRegistrationWaitCopy {
    static func message(deviceName: String, expiresAt: Int64, now: Date = Date()) -> String {
        let seconds = Double(expiresAt) / 1000 - now.timeIntervalSince1970
        let minutes = max(1, Int((seconds / 60).rounded(.up)))
        let entry = "「\(deviceName) · 기능 등록 검토」"
        return "관리 기기 승인 대기 · \(minutes)분 안에 관리 기기에서 승인해야 합니다. 관리 휴대폰은 AgentsToZ 앱 「아젠투지 커뮤니티」의 \(entry), 관리 Mac은 AgentsToZ Viewer 「AgentsToZ 커뮤니티 기기」 창의 \(entry)를 누릅니다. 시간이 지나면 같은 기기 키로 다시 요청할 수 있습니다."
    }
}
struct ViewerPendingEnrollment: Decodable, Sendable {
    let planId: String, name: String, kind: CommunityDeviceKind, expiresAt: Int64
}

/// Presentation only. An expired challenge never remains confirmable and never creates a new request.
struct ViewerEnrollmentReviewPresentation {
    struct Expired: Equatable {
        let planId: String, name: String
        let choice: CommunityManagementChoice
        let requestExpiresAt: Int64
        let message = "검토 유효기간 만료·원래 등록 요청 유지"
    }
    private(set) var review: CommunityAccessReview?
    private(set) var confirmation = CommunityEnrollmentConfirmation()
    /// Whether this review needs the code comparison (revision 5: one tap unless the name is ambiguous). Fails closed.
    private(set) var comparison = CommunityEnrollmentComparison.membersUnknown
    private(set) var expired: Expired?
    private var requestExpiresAt: Int64?
    mutating func open(_ review: CommunityAccessReview, requestExpiresAt: Int64?, comparison: CommunityEnrollmentComparison = .membersUnknown) {
        dismiss(); self.review = review; self.requestExpiresAt = requestExpiresAt; self.comparison = comparison
    }
    mutating func dismiss() { review = nil; confirmation.reset(); comparison = .membersUnknown; expired = nil; requestExpiresAt = nil }
    /// The one approval gate: the person's comparison when it is required, otherwise only the review's own currency checks.
    func approvalReady(for review: CommunityAccessReview, now: Date = Date()) -> Bool {
        guard self.review?.digest == review.digest else { return false }
        return comparison.required ? confirmation.isConfirmed(for: review, now: now) : CommunityEnrollmentConfirmation.isApprovable(review, now: now)
    }
    mutating func resetConfirmation() { confirmation.reset() }
    mutating func confirm(digest: String, confirmed: Bool, at now: Date = Date()) {
        guard let review, review.digest == digest else { confirmation.reset(); return }
        confirmation.setConfirmed(confirmed, for: review, now: now)
    }
    @discardableResult mutating func expire(at now: Date, choice: CommunityManagementChoice) -> Bool {
        let at = Int64(now.timeIntervalSince1970 * 1000)
        guard let review, review.expiresAt <= at else { return false }
        let pending = requestExpiresAt.flatMap { $0 > at ? Expired(planId: review.planId, name: review.plan.name, choice: choice, requestExpiresAt: $0) : nil }
        dismiss(); expired = pending
        return true
    }
    mutating func validatePending(_ pending: [ViewerPendingEnrollment]) {
        guard let expired else { return }
        if !pending.contains(where: { $0.planId == expired.planId && $0.expiresAt == expired.requestExpiresAt }) { self.expired = nil }
    }
}

/// No BIO key replacement. The operation key and unknown-result fence have their own access-grouped item.
final class ViewerUnifiedStore: @unchecked Sendable {
    struct Accepted: Codable, Sendable { let envelope: ScreenCommunityEnvelope; let checkedAt: Date }
    struct State: Codable, Sendable {
        let operationBlob: Data
        var plan: CommunityAccessPlan?
        var stagedPlan:CommunityAccessPlan?
        var prepared: ViewerPreparedEnrollment?
        var accepted: Accepted?
        var approving: CommunityAccessPlan?
        var approvingCommunity: String?
        var approvedReceipt: Accepted?
        var journal: CommunityAccessJournal?
    }
    private let backend: any ViewerTargetsBackend
    private let lock = NSLock()
    init(backend: any ViewerTargetsBackend = KeychainTargets(account: "unified-enrollment-v2")) { self.backend = backend }
    func read() throws -> State? {
        lock.lock(); defer { lock.unlock() }
        return try backend.read().map { try JSONDecoder().decode(State.self, from: $0) }
    }
    @discardableResult func update(_ transform: (inout State) throws -> Void) throws -> State {
        lock.lock(); defer { lock.unlock() }
        guard let bytes = try backend.read() else { throw ScreenCommunityError.service("DEVICE_KEY_MISSING") }
        var state = try JSONDecoder().decode(State.self, from: bytes)
        try transform(&state); try backend.write(JSONEncoder().encode(state)); return state
    }
    func install(_ state: State) throws {
        lock.lock(); defer { lock.unlock() }
        guard try backend.read() == nil else { throw ScreenCommunityError.service("DEVICE_KEY_EXISTS") }
        try backend.write(JSONEncoder().encode(state))
    }
    /// Preserve accepted authority while a new intent is awaiting review. Stale/unknown writes cannot start a new plan.
    func stage(_ plan:CommunityAccessPlan,expectedAcceptedPlan:CommunityAccessPlan?) throws {
        try update { state in
            guard state.journal==nil,state.stagedPlan==nil,state.prepared==nil,
                  (state.accepted==nil ? nil : state.plan)==expectedAcceptedPlan else { throw ScreenCommunityError.service("REGISTRATION_RESULT_PENDING") }
            if state.accepted != nil { state.stagedPlan=plan } else { state.plan=plan }
        }
    }
    @MainActor func commitAccepted(_ grant:CommunityAuthorization,plan:CommunityAccessPlan,preserveStaged:Bool) throws {
        try ViewerUnifiedEnrollment.validate(grant,plan:plan)
        try update { state in
            guard preserveStaged ? state.plan==plan : (state.stagedPlan ?? state.plan)==plan else { throw ScreenCommunityError.staleRevision }
            state.accepted = .init(envelope:grant.envelope,checkedAt:Date(timeIntervalSince1970:Double(grant.body.issuedAt)/1000))
            state.plan=plan
            if !preserveStaged { state.prepared=nil;state.stagedPlan=nil }
        }
    }
}

@MainActor
final class ViewerUnifiedEnrollment {
    let authority: ScreenCommunityAuthority
    private let store: ViewerUnifiedStore
    private var coordinator: CommunityAccessCoordinator?
    private(set) var authorization: CommunityAuthorization?
    private(set) var hasEnrollmentPlan = false
    private(set) var targets: [ViewerTarget] = []
    private(set) var peerAuthorizations: [String: CommunityAuthorization] = [:]
    var changed: () -> Void = {}
    private var expiry: Task<Void, Never>?
    private var generation = 0
    private(set) var prepared: ViewerPreparedEnrollment?
    private var reviewPresentation = ViewerEnrollmentReviewPresentation()
    var review: CommunityAccessReview? { reviewPresentation.review }
    var confirmation: CommunityEnrollmentConfirmation { reviewPresentation.confirmation }
    var comparison: CommunityEnrollmentComparison { reviewPresentation.comparison }
    func approvalReady(for review: CommunityAccessReview) -> Bool { reviewPresentation.approvalReady(for: review) }
    var expiredReview: ViewerEnrollmentReviewPresentation.Expired? { reviewPresentation.expired }
    private(set) var pending: [ViewerPendingEnrollment] = []
    private(set) var pendingStatus = "등록 요청을 아직 조회하지 않았습니다."
    private(set) var managementChoice = CommunityManagementChoice.unchanged
    private(set) var registrationExpired = false
    private(set) var registrationMessage = ""
    private var reviewEpoch = 0
    var registrationExpiresAt: Int64? { prepared?.expiresAt }
    private(set) var selection = ViewerFeatureSelection()
    private var selectionEdited=false
    init(authority: ScreenCommunityAuthority, store: ViewerUnifiedStore = ViewerUnifiedStore()) {
        self.authority = authority; self.store = store
        do { hasEnrollmentPlan = try store.read()?.plan != nil }
        catch { hasEnrollmentPlan = true } // An unreadable common account cannot authorize a weaker community path.
    }
    func set(_ capability: CommunityCapability, selected: Bool) { selectionEdited=true;reviewPresentation.resetConfirmation(); selection.set(capability, selected: selected) }
    func selectAll() { selectionEdited=true;reviewPresentation.resetConfirmation(); selection.selectAll() }
    /// Back to the stored plan's set, or — with no plan yet — to the default (everything), so cancelling an edit never leaves a
    /// smaller list than the one the person was shown first.
    func cancelSelectionChanges() { if let plan=try? store.read()?.plan { selection.restore(plan.capabilities) } else { selection = ViewerFeatureSelection() };selectionEdited=false;reviewPresentation.resetConfirmation() }
    var selected: [CommunityCapability] { selection.capabilities }
    var knownRegistrationPolicy: CommunityOwnerVerificationPolicy? {
        do { return try store.read()?.plan?.ownerVerificationPolicy } catch { return nil }
    }
    var isWaitingForApproval: Bool { prepared?.isCurrent() ?? false }
    var registrationCode: String? { guard isWaitingForApproval, let prepared else { return nil }; return CommunityEnrollmentCode.formatted(digest: prepared.digest) }
    func pendingUnavailable() { pending = []; pendingStatus = "등록 요청 조회 실패 · 새로 고침으로 다시 확인하세요." }
    /// A membership answer of "not a member": the approval queue does not apply, it did not fail to load.
    func registrationNotMember(_ status: String) { pending = []; pendingStatus = status }
    func resetConfirmation() { reviewPresentation.resetConfirmation() }
    func confirmRegistration(digest: String, confirmed: Bool) {
        reviewPresentation.confirm(digest: digest, confirmed: confirmed)
    }
    func dismissReview() { reviewEpoch &+= 1; reviewPresentation.dismiss(); managementChoice = .unchanged }
    private var administratorContext: String?
    private var administratorRevision: Int64?
    func validateReviewContext(certificate: ScreenCommunityCertificate?, revision: Int64? = nil, at now: Date = Date()) {
        let context = certificate.map { "\($0.communityID):\($0.member.enrollmentID):\($0.member.keyEpoch):\($0.member.admin):\(ScreenCommunityRequest.base64($0.member.hostKey)):\(ScreenCommunityRequest.base64($0.member.viewerKey))" }
        if administratorContext != context || (revision != nil && administratorRevision != nil && administratorRevision != revision) {
            dismissReview()
        }
        administratorContext = context
        if let revision { administratorRevision = revision }
        guard let review else { return }
        guard let certificate, certificate.member.admin, review.admin == certificate.member.enrollmentID,
              review.management == nil || review.management?.communityId == certificate.communityID,
              revision == nil || revision == review.revision else { dismissReview(); return }
        if reviewPresentation.expire(at: now, choice: managementChoice) { reviewEpoch &+= 1; managementChoice = .unchanged }
    }
    var hasPendingMutation: Bool { (try? store.read()?.journal) != nil }

    private func transport(create: Bool) throws -> (ViewerUnifiedStore.State, CommunityAccessCoordinator) {
        var state = try store.read()
        if state == nil, create {
            // Create only when the dedicated account has never existed. A missing/unreadable existing key is an error.
            let blob = try CommunityAutomaticKey.make()
            let initial = ViewerUnifiedStore.State(operationBlob: blob)
            try store.install(initial); state = initial
        }
        guard let state else { throw ScreenCommunityError.service("NOT_ENROLLED") }
        _ = try SecureEnclaveTranscriptSigner(dataRepresentation: state.operationBlob)
        if coordinator == nil {
            let store = store
            coordinator = CommunityAccessCoordinator(authority: authority, pending: state.journal, save: { journal in
                try store.update { $0.journal = journal }
            })
        }
        return (state, coordinator!)
    }
    private func args(_ values: [Any]) throws -> Data { try JSONSerialization.data(withJSONObject: values) }
    private func checked(_ reply: CommunityAccessReply, plan: CommunityAccessPlan, expectedEnrollment: String? = nil, recovered: Bool = false) throws -> CommunityAuthorization {
        let grant = try reply.authorization(authority: authority, now: recovered ? Date(timeIntervalSince1970: Double(reply.issuedAt) / 1000) : Date())
        try Self.validate(grant, plan: plan, expectedEnrollment: expectedEnrollment)
        return grant
    }
    static func validate(_ grant: CommunityAuthorization, plan: CommunityAccessPlan, expectedEnrollment: String? = nil) throws {
        let value = grant.body
        guard value.profileId == plan.profileId, value.deviceId == plan.deviceId, value.deviceKind == plan.kind,
              value.name == plan.name, value.hostPublicKey == plan.hostKey, value.controlKey == plan.controlKey, value.agentDeviceId == plan.agentDeviceId,
              value.publicKey == plan.operationKey, value.biometricPublicKey == plan.biometricKey,
              value.version == plan.version, value.authenticationPolicy == plan.authenticationPolicy,
              value.capabilities == plan.capabilities,
              expectedEnrollment == nil || value.enrollmentId == expectedEnrollment else { throw ScreenCommunityError.wrongCommunity }
    }
    private func accept(_ reply: CommunityAccessReply, plan: CommunityAccessPlan, expectedEnrollment: String? = nil,preserveStaged:Bool=false) throws {
        let grant = try checked(reply, plan: plan, expectedEnrollment: expectedEnrollment)
        if let prepared = try store.read()?.prepared, grant.body.communityId != prepared.communityId { throw ScreenCommunityError.wrongCommunity }
        try store.commitAccepted(grant,plan:plan,preserveStaged:preserveStaged)
        if !selectionEdited { selection.restore(plan.capabilities) }
        authorization = grant;if !preserveStaged { prepared = nil }; registrationExpired = false; registrationMessage = preserveStaged ? "기존 기능 등록 유지 · 변경 승인 결과를 확인하는 중입니다." : "기능 등록 완료 · 실제 연결·OS 권한은 별도 확인"
        expiry?.cancel()
        let expires = grant.body.expiresAt
        expiry = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(max(0, expires - Int64(Date().timeIntervalSince1970 * 1000))))
            guard !Task.isCancelled, let self, self.authorization?.body.expiresAt == expires else { return }
            self.authorization = nil; self.targets = []; self.peerAuthorizations = [:]; self.changed()
        }
    }
    private func acceptPrepared(_ reply: CommunityAccessReply, plan: CommunityAccessPlan, recovered: Bool = false) throws {
        guard reply.kind == "prepared" else { throw ScreenCommunityError.wrongRequest }
        let receipt = try JSONDecoder().decode(ViewerPreparedEnrollment.self, from: reply.encodedValue())
        try receipt.validate(plan: plan, at: Date(), allowExpired: recovered)
        try store.update { $0.prepared = receipt }; prepared = receipt; registrationExpired = false; registrationMessage = receipt.isCurrent() ? ViewerRegistrationWaitCopy.message(deviceName: plan.name, expiresAt: receipt.expiresAt) : "이전 요청의 승인 여부를 확인하는 중입니다."
    }
    /// Receipt recovery never replays a mutation. The original plan/review is persisted before dispatch.
    private func recover(host: any TranscriptSigner, coordinator: CommunityAccessCoordinator) async throws {
        guard let journal = await coordinator.snapshot(), let state = try store.read() else { return }
        let reply: CommunityAccessReply
        do { reply = try await coordinator.recover(using: host) }
        catch {
            guard ["prepare", "auto-join"].contains(journal.operation), let plan = state.stagedPlan ?? state.plan,
                  (error as? ScreenCommunityError) == ScreenCommunityError.expired || (error as? ScreenCommunityError) == ScreenCommunityError.service("RECEIPT_NOT_FOUND") else { throw error }
            try await lookupRegistration(plan: plan, host: host, transport: coordinator, original: journal); return
        }
        switch journal.operation {
        case "prepare":
            guard let plan = state.stagedPlan ?? state.plan else { throw ScreenCommunityError.malformed }; try acceptPrepared(reply, plan: plan, recovered: true)
        case "auto-join":
            // Our own join was admitted. Its lease may be old, so only its subject is checked here; the refresh that follows
            // installs a current authorization for the same plan (lookupRegistration → registered).
            guard let plan = state.stagedPlan ?? state.plan else { throw ScreenCommunityError.malformed }
            _ = try checked(reply, plan: plan, recovered: true)
        case "approve", "approve-management":
            guard let plan = state.approving else { throw ScreenCommunityError.malformed }
            let approved = try checked(reply, plan: plan, recovered: true) // This may be another device: never install it as our own grant.
            guard state.approvingCommunity == approved.body.communityId else { throw ScreenCommunityError.wrongCommunity }
            try store.update { $0.approvedReceipt = .init(envelope: reply.envelope, checkedAt: Date(timeIntervalSince1970: Double(reply.issuedAt) / 1000)) }
        default: throw ScreenCommunityError.wrongRequest
        }
        try await coordinator.acknowledge(journal.id)
        try store.update { $0.approving = nil; $0.approvingCommunity = nil }
    }
    /// Read-only recovery; neither expiry nor absence dispatches a replacement prepare.
    private func lookupRegistration(plan: CommunityAccessPlan, host: any TranscriptSigner, transport: CommunityAccessCoordinator, original: CommunityAccessJournal? = nil) async throws {
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(plan))
        var values: [Any] = [object]
        if let original { values.append(try JSONSerialization.jsonObject(with: JSONEncoder().encode(original.envelope))) }
        let reply = try await transport.request(.recoverRegistration, actor: nil, argumentsJSON: args(values), signer: host)
        switch try CommunityRegistrationLookup.verify(reply, authority: authority, plan: plan, communityId: prepared?.communityId) {
        case .registered:
            try accept(reply, plan: plan)
            if let original { try await transport.acknowledge(original.id) }
        case .pending:
            try acceptPrepared(reply, plan: plan)
            if let original { try await transport.acknowledge(original.id) }
        case .absent(let proof):
            if original != nil { try await transport.resolveExpiredPrepare(using: proof) }
            try store.update { $0.prepared = nil;$0.stagedPlan=nil }; prepared = nil; registrationExpired = true
            registrationMessage = "기존 요청이 없거나 만료되었음을 확인했습니다. 같은 기기 키로 다시 등록 요청할 수 있습니다."
        }
    }
    /// Why the last request asked for approval instead of joining by itself (a Worker or main-app code), if it did.
    private(set) var autoJoinFallback: String?
    @discardableResult
    func request(identity: ScreenCommunityHostIdentity, biometricKey: Data, name: String, controlKey: Data? = nil, agentDeviceId: String? = nil,controlCandidate:CommunityEnrollmentTransport.ControlCandidate?=nil, authenticationPolicy:String?=nil,
                 autoJoin: ViewerAutoJoin? = nil) async throws -> ViewerRegistrationOutcome {
        autoJoinFallback = nil
        let (state, transport) = try transport(create: true)
        try await recover(host: identity.signer, coordinator: transport)
        let current = try store.read()!
        if current.prepared != nil || current.stagedPlan != nil || (current.plan != nil && current.accepted == nil) {
            // Even an expired staging record may have been approved (or joined by itself) while this device was offline.
            try await refresh(identity: identity)
            if prepared != nil { return .awaitingApproval }
            if !registrationExpired { return .alreadyRegistered }
        }
        let operation = try SecureEnclaveTranscriptSigner(dataRepresentation: state.operationBlob)
        let prior = current.accepted == nil ? nil : current.plan
        let preservedControl:Data?
        if let value=prior?.controlKey { preservedControl=try ScreenCommunityRequest.decodeBase64(value,max:87) } else { preservedControl=nil }
        let preservedAgent = prior?.agentDeviceId
        let plan = try CommunityAccessPlan(profileId: identity.profileID, deviceId: identity.deviceID, name: name, kind: .desktop,
            hostKey: identity.publicKey.x963Representation, biometricKey: biometricKey, operationKey: operation.publicKey.x963Representation, controlKey: preservedControl ?? controlKey, agentDeviceId: preservedAgent ?? agentDeviceId, capabilities: selected, authenticationPolicy: authenticationPolicy)
        if let prior,plan.capabilities.contains(.desktopTrust) || prior.capabilities.contains(.desktopTrust) {
            guard prior.version==plan.version,prior.authenticationPolicy==plan.authenticationPolicy,prior.hostKey==plan.hostKey,prior.biometricKey==plan.biometricKey,prior.operationKey==plan.operationKey,
                  prior.controlKey==nil || prior.controlKey==plan.controlKey else { throw ScreenCommunityError.service("TRUST_UPDATE_KEY_ROTATION_REFUSED") }
            if prior.controlKey==nil,plan.controlKey != nil {
                guard plan.capabilities.contains(.agentSettings) || plan.capabilities.contains(.browser),let controlCandidate,
                      plan.controlKey==ScreenCommunityRequest.base64(controlCandidate.publicKey),plan.agentDeviceId==controlCandidate.agentDeviceId else { throw ScreenCommunityError.service("TRUST_UPDATE_CONTROL_BINDING_REQUIRED") }
            }
        }
        // Ticket and owner approval come first: neither changes the community, and a cancelled approval sends nothing.
        var preparedJoin: CommunityAutoJoin.Prepared?
        if let autoJoin {
            do {
                let ticket = try await autoJoin.ticket(plan.profileId, plan.deviceId, try plan.digest)
                if let prepareFresh = autoJoin.prepareFresh {
                    preparedJoin = try await prepareFresh(plan, ticket)
                } else {
                    let owner = try await autoJoin.approve(plan.ownerVerificationPolicy ?? .biometric)
                    guard ScreenCommunityRequest.base64(owner.publicKey.x963Representation) == plan.biometricKey else { throw ScreenCommunityError.wrongCommunity }
                    preparedJoin = try await CommunityAutoJoin.prepare(plan: plan, ticketId: ticket, owner: owner)
                }
            } catch let error as LAError where [.userCancel, .appCancel, .systemCancel].contains(error.code) {
                throw ScreenCommunityError.service("OWNER_APPROVAL_CANCELLED")
            } catch is CancellationError { throw CancellationError() }
            catch { autoJoinFallback = Self.code(error) }
        }
        try Task.checkCancellation()
        try store.stage(plan,expectedAcceptedPlan:prior);hasEnrollmentPlan = true
        if let prepared = preparedJoin {
            do {
                // Journaled like prepare: a lost answer is read back from its receipt or proven absent, never resent.
                let reply = try await transport.request(.autoJoin, actor: nil, argumentsJSON: prepared.values,
                                                        signer: identity.signer, mutation: true, id: prepared.id, nonce: prepared.nonce)
                try accept(reply, plan: plan); try await transport.acknowledge(reply.requestId)
                registrationMessage = "커뮤니티 등록 완료 · 이 Mac이 바로 들어왔고 다른 기기에 알림이 갑니다. 실제 연결·OS 권한은 별도 확인"
                return .joinedByItself
            } catch {
                // An unknown outcome keeps its fence for the next refresh; a definite refusal asks for approval instead.
                guard await transport.snapshot() == nil else { throw error }
                autoJoinFallback = Self.code(error)
            }
        }
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(plan))
        let reply = try await transport.request(.prepare, actor: nil, argumentsJSON: args([object]), signer: identity.signer, mutation: true)
        try acceptPrepared(reply, plan: plan); try await transport.acknowledge(reply.requestId)
        return .awaitingApproval
    }
    private static func code(_ error: Error) -> String {
        if case ScreenCommunityError.service(let code) = error { return code }
        return "AUTO_JOIN_UNAVAILABLE"
    }
    func refresh(identity: ScreenCommunityHostIdentity, legacy: ScreenCommunityCertificate? = nil) async throws {
        do { try await refreshStored(identity: identity, legacy: legacy) }
        catch {
            registrationMessage = (error as? ScreenCommunityError) == .service("REQUEST_STILL_POSSIBLE") ? "이전 요청이 아직 도착할 수 있어 결과를 확인 중입니다. 새 요청은 보내지 않습니다." : "등록 상태 조회 실패 · 기존 요청을 보존했습니다. 인터넷 연결을 확인하고 다시 조회하세요."
            throw error
        }
    }
    private func refreshStored(identity: ScreenCommunityHostIdentity, legacy: ScreenCommunityCertificate?) async throws {
        let epoch = generation
        try await refreshPending(identity: identity, legacy: legacy)
        guard epoch == generation else { throw ScreenCommunityError.service("LOCALLY_LEFT") }
        guard let stored = try store.read() else { return }
        // Every Viewer process on this Mac shares this one store (2026-11-08: 1호 and 3호 each ran two Viewers). A process
        // that launched before another one made the plan kept `false` from launch: it listed the common Macs this refresh
        // finds, yet counted the old community's and still showed its weaker rows. Raised here, never lowered.
        if stored.plan != nil { hasEnrollmentPlan = true }
        let (_, transport) = try transport(create: false)
        var uncertainStage=false
        do { try await recover(host: identity.signer, coordinator: transport) }
        catch {
            guard let state=try store.read(),["prepare","auto-join"].contains(state.journal?.operation ?? ""),let staged=state.stagedPlan,
                  let accepted=state.accepted,let plan=state.plan else { throw error }
            // A read-only lease renewal can coexist with an unresolved staged mutation. It never clears or replays it.
            try await refreshAccepted(accepted,plan:plan,staged:staged,identity:identity,transport:transport,epoch:epoch,expectedEnrollment:legacy?.member.enrollmentID)
            uncertainStage=true;registrationMessage="기존 등록 유지 · 변경 요청 결과는 불명이며 원래 요청을 보존했습니다."
        }
        guard epoch == generation else { throw ScreenCommunityError.service("LOCALLY_LEFT") }
        guard let state = try store.read(), let plan = state.plan else { return }
        guard plan.deviceId == identity.deviceID, plan.profileId == identity.profileID,
              plan.hostKey == ScreenCommunityRequest.base64(identity.publicKey.x963Representation) else { throw ScreenCommunityError.wrongCommunity }
        if uncertainStage { /* The current accepted policy was renewed above; keep the original stage fence. */ }
        else if let prepared = state.prepared {
            let pendingPlan=state.stagedPlan ?? plan
            try prepared.validate(plan: pendingPlan, at: Date(), allowExpired: true)
            self.prepared = prepared
            do {
                let reply = try await transport.request(.status, actor: nil, argumentsJSON: args([prepared.planId]), signer: identity.signer)
                guard epoch == generation else { throw ScreenCommunityError.service("LOCALLY_LEFT") }
                if reply.kind == "authorization" { try accept(reply, plan: pendingPlan, expectedEnrollment: legacy?.member.enrollmentID) }
                else { try acceptPrepared(reply, plan: pendingPlan) }
            } catch ScreenCommunityError.service("REQUEST_EXPIRED") {
                try await lookupRegistration(plan: pendingPlan, host: identity.signer, transport: transport)
            }
            if let after=try store.read(),after.stagedPlan != nil,let accepted=after.accepted,let oldPlan=after.plan {
                try await refreshAccepted(accepted,plan:oldPlan,staged:after.stagedPlan,identity:identity,transport:transport,epoch:epoch,expectedEnrollment:legacy?.member.enrollmentID)
            }
        } else if let staged=state.stagedPlan {
            try await lookupRegistration(plan:staged,host:identity.signer,transport:transport)
            if let after=try store.read(),let accepted=after.accepted,let oldPlan=after.plan { try await refreshAccepted(accepted,plan:oldPlan,staged:after.stagedPlan,identity:identity,transport:transport,epoch:epoch,expectedEnrollment:legacy?.member.enrollmentID) }
        } else if let saved = state.accepted {
            try await refreshAccepted(saved,plan:plan,staged:nil,identity:identity,transport:transport,epoch:epoch,expectedEnrollment:legacy?.member.enrollmentID)
        } else { try await lookupRegistration(plan: plan, host: identity.signer, transport: transport) }
        if let authorization {
            _ = try await ScreenCommunityCommand(.accessCommit, certificate: authorization.envelope).call()
            guard epoch == generation else {
                _ = try? await ScreenCommunityCommand(.withdraw).call()
                throw ScreenCommunityError.service("LOCALLY_LEFT")
            }
            if authorization.body.capabilities.contains(.screenView), let state = try store.read() {
                let directory = try await accessDirectory()
                guard epoch == generation else { throw ScreenCommunityError.service("LOCALLY_LEFT") }
                var targets: [ViewerTarget] = [], peers: [String: CommunityAuthorization] = [:]
                for peer in directory where peer.body.deviceKind == .desktop && peer.body.enrollmentId != authorization.body.enrollmentId && peer.body.capabilities.contains(.receiveView) {
                    let target = try CommunityViewerTarget.make(peer: peer, own: authorization, operationBlob: state.operationBlob)
                    targets.append(target); peers[target.id] = peer
                }
                self.targets = targets; peerAuthorizations = peers
            } else { targets = []; peerAuthorizations = [:] }
        }
    }
    /// The management Mac's once-a-minute look at the queue (CommunityApprovalGuide). It is the same signed list the sheet
    /// reads, and it changes nothing on the service.
    func pollPending(identity: ScreenCommunityHostIdentity, legacy: ScreenCommunityCertificate) async throws {
        try await refreshPending(identity: identity, legacy: legacy)
    }
    private func refreshPending(identity: ScreenCommunityHostIdentity, legacy: ScreenCommunityCertificate?) async throws {
        guard let legacy else { pending = []; pendingStatus = "이 기기 등록 전 · 관리 기기에서 등록 요청을 확인하세요."; return }
        guard legacy.member.admin else { pending = []; pendingStatus = "등록됨 · " + CommunityApprovalGuide.notApproverQueue("이 Mac"); validateReviewContext(certificate: legacy); return }
        do {
            let transport = CommunityAccessCoordinator(authority: authority, pending: nil, save: { _ in throw ScreenCommunityError.malformed })
            let reply = try await transport.request(.list, actor: legacy.member.enrollmentID, argumentsJSON: args([legacy.communityID]), signer: identity.signer)
            guard reply.kind == "pending-list" else { throw ScreenCommunityError.wrongRequest }
            let rows = try JSONDecoder().decode([ViewerPendingEnrollment].self, from: reply.encodedValue())
            guard rows.count <= 32, Set(rows.map(\.planId)).count == rows.count,
                  rows.allSatisfy({ UUID(uuidString: $0.planId)?.uuidString.lowercased() == $0.planId && CommunityAccessName.isValid($0.name) && $0.expiresAt > Int64(Date().timeIntervalSince1970 * 1000) }) else { throw ScreenCommunityError.malformed }
            pending = rows; reviewPresentation.validatePending(rows)
            pendingStatus = rows.isEmpty ? "관리 기기 · 현재 승인할 기능 등록 요청이 없습니다." : "관리 기기 · 기능 등록 요청 \(rows.count)건"
        } catch { pending = []; pendingStatus = "등록 요청 조회 실패 · 새로 고침으로 다시 확인하세요."; throw error }
    }
    private func refreshAccepted(_ saved:ViewerUnifiedStore.Accepted,plan:CommunityAccessPlan,staged:CommunityAccessPlan?,identity:ScreenCommunityHostIdentity,transport:CommunityAccessCoordinator,epoch:Int,expectedEnrollment:String?) async throws {
        let old=try CommunityAccessReply.verify(saved.envelope,authority:authority,now:saved.checkedAt).authorization(authority:authority,now:saved.checkedAt)
        try Self.validate(old,plan:plan,expectedEnrollment:expectedEnrollment)
        guard let stored=try store.read() else { throw ScreenCommunityError.service("DEVICE_KEY_MISSING") }
        let signer=try SecureEnclaveTranscriptSigner(dataRepresentation:stored.operationBlob)
        let reply=try await transport.request(.authorization,actor:old.body.enrollmentId,argumentsJSON:args([old.body.communityId]),signer:signer)
        guard epoch==generation else { throw ScreenCommunityError.service("LOCALLY_LEFT") }
        let grant=try reply.authorization(authority:authority)
        if let staged,(try? Self.validate(grant,plan:staged,expectedEnrollment:old.body.enrollmentId)) != nil {
            try accept(reply,plan:staged,expectedEnrollment:old.body.enrollmentId)
        } else { try accept(reply,plan:plan,expectedEnrollment:old.body.enrollmentId,preserveStaged:staged != nil) }
    }
    func loadReview(_ id: String, identity: ScreenCommunityHostIdentity, legacy: ScreenCommunityCertificate, choice: CommunityManagementChoice = .unchanged,
                    members: [CommunityEnrollmentComparison.Member]? = nil) async throws {
        validateReviewContext(certificate: legacy)
        dismissReview(); managementChoice = choice; let epoch = reviewEpoch
        guard legacy.member.admin else { throw ScreenCommunityError.service("ADMIN_REQUIRED") }
        let (_, transport) = try transport(create: true)
        try await recover(host: identity.signer, coordinator: transport)
        let operation: CommunityAccessRequest.Operation = choice == .unchanged ? .review : .reviewManagement
        let values: [Any] = [legacy.communityID, id] + (choice.administrator.map { [$0] } ?? [])
        let response = try await transport.request(operation, actor: legacy.member.enrollmentID, argumentsJSON: args(values), signer: identity.signer)
        let checked = try choice == .unchanged ? response.review(authority: authority, adminId: legacy.member.enrollmentID) : response.managementReview(authority: authority, administrator: legacy)
        guard epoch == reviewEpoch, managementChoice == choice else { throw ScreenCommunityError.service("REVIEW_CONTEXT_CHANGED") }
        reviewPresentation.open(checked, requestExpiresAt: pending.first(where: { $0.planId == checked.planId })?.expiresAt,
            comparison: .judge(review: checked, pendingNames: pending.map(\.name), members: members))
    }
    func approve(signer: any TranscriptSigner, legacy: ScreenCommunityCertificate, confirmedDigest: String) async throws {
        guard let review, review.hasValidManagementBinding, legacy.member.admin, confirmedDigest == review.digest, approvalReady(for: review), review.admin == legacy.member.enrollmentID, review.expiresAt > Int64(Date().timeIntervalSince1970 * 1000),
              ScreenCommunityRequest.base64(signer.publicKey.x963Representation) == ScreenCommunityRequest.base64(legacy.member.viewerKey) else { throw ScreenCommunityError.wrongCommunity }
        let (_, transport) = try transport(create: false)
        guard await transport.snapshot() == nil else { throw ScreenCommunityError.service("RECOVER_EXISTING_REQUEST") }
        guard self.review?.digest == confirmedDigest, approvalReady(for: review) else { throw ScreenCommunityError.service("REGISTRATION_CODE_CONFIRMATION_REQUIRED") }
        try store.update { $0.approving = review.plan; $0.approvingCommunity = legacy.communityID }
        let response = try await transport.request(review.approvalOperation, actor: review.admin,
            argumentsJSON: review.approvalArguments(communityId: legacy.communityID), signer: signer, mutation: true)
        let grant = try checked(response, plan: review.plan)
        guard grant.body.communityId == legacy.communityID else { throw ScreenCommunityError.wrongCommunity }
        // Keep an approval receipt even for a different subject before clearing its unknown-result fence.
        try store.update { $0.approvedReceipt = .init(envelope: response.envelope, checkedAt: Date(timeIntervalSince1970: Double(response.issuedAt) / 1000)) }
        try await transport.acknowledge(response.requestId)
        try store.update { $0.approving = nil; $0.approvingCommunity = nil }; dismissReview()
    }
    /// Revision 6: the Macs that joined by themselves this week, newest first. Read with this Mac's operation key; changes nothing.
    func joinNotices() async throws -> CommunityJoinNotices {
        guard let authorization, authorization.isCurrent(), let state = try store.read(), let plan = state.plan else { throw ScreenCommunityError.service("NOT_ENROLLED") }
        try Self.validate(authorization, plan: plan)
        let (_, transport) = try transport(create: false)
        let reply = try await transport.request(.joinNotices, actor: authorization.body.enrollmentId, argumentsJSON: args([authorization.body.communityId]),
                                                signer: SecureEnclaveTranscriptSigner(dataRepresentation: state.operationBlob))
        return try CommunityJoinNotices.checked(reply, communityId: authorization.body.communityId)
    }
    /// Undoes one join with this Mac's own owner key and pauses auto-join for the community. Not journaled: a lost answer is
    /// settled by reading the notices again (the Mac shows as removed, or pressing again is refused as already removed).
    func revokeJoin(_ enrollmentId: String, signer: any TranscriptSigner) async throws -> CommunityJoinNotices.AutoJoin {
        guard let authorization, authorization.isCurrent(), enrollmentId != authorization.body.enrollmentId,
              ScreenCommunityRequest.base64(signer.publicKey.x963Representation) == authorization.body.biometricPublicKey else { throw ScreenCommunityError.wrongCommunity }
        let (_, transport) = try transport(create: false)
        let reply = try await transport.request(.joinRevoke, actor: authorization.body.enrollmentId,
                                                argumentsJSON: args([authorization.body.communityId, enrollmentId]), signer: signer)
        return try CommunityJoinNotices.revoked(reply, communityId: authorization.body.communityId, enrollmentId: enrollmentId)
    }
    func operationSigner(for capability: CommunityCapability) throws -> any TranscriptSigner {
        guard let authorization, authorization.isCurrent(), authorization.body.capabilities.contains(capability),
              let state = try store.read(), let plan = state.plan else { throw ScreenCommunityError.service("NOT_AUTHORIZED") }
        try Self.validate(authorization, plan: plan)
        let signer = try SecureEnclaveTranscriptSigner(dataRepresentation: state.operationBlob)
        guard ScreenCommunityRequest.base64(signer.publicKey.x963Representation) == authorization.body.publicKey else { throw ScreenCommunityError.wrongCommunity }
        return try CommunityPurposeSigner(inner: signer, authorization: authorization, capability: capability)
    }
    func accessDirectory() async throws -> [CommunityAuthorization] {
        guard let authorization else { throw ScreenCommunityError.service("NOT_ENROLLED") }
        let (_, transport) = try transport(create: false)
        let response = try await transport.request(.directory, actor: authorization.body.enrollmentId,
            argumentsJSON: args([authorization.body.communityId, NSNull()]), signer: operationSigner(for: .screenView))
        let peers=try response.directory(authority:authority,communityId:authorization.body.communityId)
        if authorization.body.capabilities.contains(.desktopTrust) {_ = try await ScreenCommunityCommand(.viewerDirectoryCommit,certificate:response.envelope).call()}
        return peers
    }
    func ownerOperationSigner()throws->any TranscriptSigner {
        guard let authorization,let state=try store.read(),let plan=state.plan else {throw ScreenCommunityError.service("NOT_ENROLLED")}
        try Self.validate(authorization,plan:plan)
        return try CommunityOwnerOperationSigner(inner:SecureEnclaveTranscriptSigner(dataRepresentation:state.operationBlob),own:authorization)
    }
    func endLocally() { generation &+= 1; expiry?.cancel(); authorization = nil; targets = []; peerAuthorizations = [:]; pending = []; dismissReview() }
    /// Registration is deliberately separate from driver readiness; these labels never claim live control.
    func status(for capability: CommunityCapability) -> String {
        guard let authorization, authorization.isCurrent(), authorization.body.capabilities.contains(capability) else {
            return registrationExpired ? "요청 만료 · 명시적으로 다시 요청 가능" : (prepared == nil ? "선택 후 등록 필요" : "관리 기기 승인 대기")
        }
        switch capability {
        case .screenView, .screenControl, .receiveView, .receiveControl, .desktopTrust: return "등록됨 · Screen 연결·OS 권한 확인 필요"
        case .ownerDelegation: return "등록됨 · 최초 위임 준비만 포함 · 실제 보류 해제는 다른 Mac의 요청별 생체 승인"
        case .communicate, .teams, .agentSettings, .browser: return "등록됨 · 기능 연결 준비 중"
        }
    }
}
#endif
