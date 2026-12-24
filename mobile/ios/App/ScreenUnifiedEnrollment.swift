import AgentsToZCore
import CryptoKit
import DeviceCheck
import Foundation
import Observation
import ScreenControlCore
import Security
import SwiftUI
import UIKit

struct MobileSafetyPending:Codable,Identifiable {
    let commandId:String,receiverEnrollmentId:String,receiver:ScreenCommunityEnvelope,receiverCheckedAt:Date,activationId:String,action:String,submittedAt:Date
    var id:String { commandId }
}

private struct MobilePreparedEnrollment: Codable, Equatable {
    let planId: String, communityId: String, digest: String
    let expiresAt: Int64
}
enum MobileRegistrationObservationError: Error { case superseded }
private struct MobileRegistrationLookupState: Equatable {
    let plan: CommunityAccessPlan?
    let prepared: MobilePreparedEnrollment?
    let accepted: MobileUnifiedStore.Accepted?
    let journal: CommunityAccessJournal?
    init(_ state: MobileUnifiedStore.State?) {
        plan = state?.plan; prepared = state?.prepared; accepted = state?.accepted; journal = state?.journal
    }
}
private struct MobilePendingEnrollment: Decodable { let planId: String, name: String, kind: CommunityDeviceKind, expiresAt: Int64 }
private final class MobileUnifiedStore: @unchecked Sendable {
    struct Accepted: Codable, Equatable { let envelope: ScreenCommunityEnvelope; let checkedAt: Date }
    struct State: Codable {
        let operationBlob: Data
        var plan: CommunityAccessPlan?
        var prepared: MobilePreparedEnrollment?
        var accepted: Accepted?
        var approving: CommunityAccessPlan?
        var approvingCommunity: String?
        var approvalReceipt: Accepted?
        var journal: CommunityAccessJournal?
        var safetyRequests:[MobileSafetyPending]?
        var safetySubscriptionJournal:CommunitySafetySubscriptionJournal?
    }
    private let service: String
    init(service: String = "com.intenet.agentstoz.mobile.screen-community") { self.service = service }
    private let lock = NSLock()
    private var query: [String: Any] { [kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: service, kSecAttrAccount as String: "unified-enrollment-v2",
        kSecAttrSynchronizable as String: false] }
    private func bytes() throws -> Data? {
        var q = query; q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?; let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }; return data
    }
    func read() throws -> State? { try lock.withLock { try bytes().map { try JSONDecoder().decode(State.self, from: $0) } } }
    func install(_ state: State) throws {
        try lock.withLock {
            guard try bytes() == nil else { throw ScreenCommunityError.service("DEVICE_KEY_EXISTS") }
            let q = query.merging([kSecValueData as String: try JSONEncoder().encode(state), kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]) { $1 }
            let status = SecItemAdd(q as CFDictionary, nil)
            guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        }
    }
    func update(_ transform: (inout State) throws -> Void) throws {
        try lock.withLock {
            guard let bytes = try bytes() else { throw ScreenCommunityError.service("DEVICE_KEY_MISSING") }
            var state = try JSONDecoder().decode(State.self, from: bytes); try transform(&state)
            let status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: try JSONEncoder().encode(state)] as CFDictionary)
            guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        }
    }
}

extension MobileUnifiedEnrollment {
    /// A device-level hint for the bundled portal. The saved receipt is checked at the time it was accepted,
    /// so a returning phone can still find its community offline. Every operation checks current authorization.
    nonisolated static func holdsAcceptedCommunityEnrollment() -> Bool? {
        guard let authority = ScreenCommunityAuthority.configured else { return nil }
        do {
            guard let saved = try MobileUnifiedStore().read()?.accepted,
                  let account = try MobileCommunityStore.read(), account.enrollment?.locallyLeft != true else { return false }
            let reply = try CommunityAccessReply.verify(saved.envelope, authority: authority, now: saved.checkedAt)
            let grant = try reply.authorization(authority: authority, now: saved.checkedAt)
            return grant.body.deviceKind == .mobile && grant.body.deviceId == account.deviceID
        } catch { return nil }
    }
}

/// A fresh signed peer plus a display-only DTO using the real pre-existing biometric blob. Never saved to ScreenMacStore.
struct MobileCommunityScreenTarget: Identifiable {
    let peer: CommunityAuthorization
    let mac: SavedScreenMac
    var id: String { mac.id }
}

struct MobileWorkroomPushReceipt: Decodable {
    let hostId: String
    let sequence: Int64
    let generation: String?
    let enabledAt: Int64?
    let expiresAt: Int64?
}

@MainActor @Observable final class MobileUnifiedEnrollment {
    /// Every feature by default: one request, one approval on the management device opens them together. The person
    /// removes what they do not want (2026-11-08: a two-feature default made each later feature look like its own approval).
    private(set) var capabilities: [CommunityCapability] = MobileUnifiedEnrollment.available
    private(set) var authorization: CommunityAuthorization?
    private(set) var hasEnrollmentPlan = false
    /// Whether this phone's own standing has been read since launch: a refresh answered (an authorization, a waiting request
    /// or a verified absence), or the community use ended here. Until then a nil `authorization` means "not loaded yet",
    /// not "not joined" (2026-11-08 review: the viewer told a registered phone to register; `ScreenRowRoute.standing`).
    private(set) var standingRead = false
    private(set) var screenTargets: [MobileCommunityScreenTarget] = []
    private(set) var review: CommunityAccessReview?
    /// What the last review or approval press came to, shown with the approval requests. `message` is this phone's own
    /// standing and every refresh rewrites it, so an approval's success and its failure both vanished within the same press.
    /// Kept until another review loads or the person leaves the review.
    private(set) var reviewNotice: String?
    private(set) var confirmation = CommunityEnrollmentConfirmation()
    private(set) var ownerPolicyConfirmation = CommunityOwnerPolicyReview()
    private(set) var preparedDigest: String?
    private(set) var pending: [(id: String, name: String)] = []
    private(set) var pendingStatus = "등록 요청을 아직 조회하지 않았습니다."
    private(set) var managementChoice = CommunityManagementChoice.unchanged
    private(set) var registrationExpired = false
    private(set) var safetyMessage="공통 알림·원격 중지 준비 전"
    private(set) var safetyStates:[String:CommunitySafetyRemoteState]=[:]
    private(set) var safetyTargets:[CommunityAuthorization]=[]
    private(set) var safetyPending:[MobileSafetyPending]=[]
    private(set) var safetyNotificationsDenied=false
    private var safetyBusy=false
    @ObservationIgnored private var safetySubscriptionConfirmed = false
    @ObservationIgnored private var recoveredPhoneInvite = false
    /// A read found this approved phone's change request gone (nobody approved it in time) and kept its approval. That read
    /// also heals the store, so the next one finds nothing to report: the note stays until this phone asks again, an approval
    /// for something else arrives, or it leaves. A read that finds nothing new does not take it down.
    @ObservationIgnored private var changeRequestExpired = false
    /// A stored approval the service said no longer stands, so a waiting request is not slowed by asking again.
    @ObservationIgnored private var goneApproval: MobileUnifiedStore.Accepted?
    static let changeRequestExpiredMessage = "기능 변경 요청이 승인 전에 만료됐습니다. 기존 승인은 그대로이며, 필요한 기능을 골라 다시 요청할 수 있습니다."
    static let changeRequestWaitingMessage = "기존 승인은 그대로 사용할 수 있습니다. 새로 요청한 기능은 관리 기기의 승인을 기다리는 중입니다. " + CommunityApprovalGuide.whereToApprove
    var registrationExpiresAt: Int64? { approvalDeadline }
    private(set) var waiting = false
    private(set) var busy = false
    private(set) var message = "사용할 기능을 함께 선택하고 관리 기기에서 한 번 승인하세요."
    let useSession: MobileCommunityUseSession
    private let trustedAuthority: ScreenCommunityAuthority?
    private let scopedPublicRegistration: Bool
    @ObservationIgnored private let store: MobileUnifiedStore
    @ObservationIgnored private var coordinator: CommunityAccessCoordinator?
    @ObservationIgnored private var controlPeers: [CommunityMobileControlPurpose: (sessionID: String, peers: [CommunityAuthorization])] = [:]
    @ObservationIgnored private var actionEpoch = 0
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var registrationPresentation = CommunityRegistrationPresentationRevision()
    var registrationObservation: CommunityRegistrationPresentationRevision.Observation { registrationPresentation.observation }
    func registrationObservationIsCurrent(_ observation: CommunityRegistrationPresentationRevision.Observation) -> Bool {
        registrationPresentation.isCurrent(observation)
    }
    private func checkRegistrationObservation(_ observation: CommunityRegistrationPresentationRevision.Observation, duringOwnRequest: Bool = false) throws {
        guard registrationPresentation.isCurrent(observation, duringOwnRequest: duringOwnRequest) else { throw MobileRegistrationObservationError.superseded }
    }
    @ObservationIgnored private var boundAccount: MobileCommunityAccount?
    @ObservationIgnored private var approvalDeadline: Int64?
    @ObservationIgnored private var fallbackCertificate: ScreenCommunityCertificate?
    convenience init() {
        self.init(authority: ScreenCommunityAuthority.configured, store: MobileUnifiedStore(), scoped: false)
    }
    convenience init(authority: ScreenCommunityAuthority, scope: PublicEnrollmentScope) {
        self.init(authority: authority, store: MobileUnifiedStore(service: scope.keychainService), scoped: true)
    }
    private init(authority: ScreenCommunityAuthority?, store: MobileUnifiedStore, scoped: Bool) {
        self.trustedAuthority = authority
        self.scopedPublicRegistration = scoped
        self.store = store
        self.useSession = MobileCommunityUseSession(authority: authority)
        guard trustedAuthority != nil else { return }
        do { hasEnrollmentPlan = try store.read()?.plan != nil }
        catch { hasEnrollmentPlan = true }
        safetyPending=(try? store.read()?.safetyRequests) ?? []
        useSession.authorizationProvider = { [weak self] in
            guard let self, let account = self.boundAccount else { throw ScreenCommunityError.service("NOT_ENROLLED") }
            try await self.refresh(account: account)
            guard let authorization = self.authorization else { throw ScreenCommunityError.service("NOT_ENROLLED") }
            return authorization
        }
    }
    var isWaitingForApproval: Bool { waiting && (approvalDeadline ?? 0) > Int64(Date().timeIntervalSince1970 * 1000) }
    static let available = CommunityCapability.allCases.filter { $0 != .receiveView && $0 != .receiveControl && $0 != .desktopTrust && $0 != .ownerDelegation }
    var pendingRegistrationPresentation: CommunityPendingRegistrationPresentation? {
        CommunityPendingRegistrationPresentation(digest: preparedDigest, expiresAt: approvalDeadline, waiting: waiting)
    }
    var registrationCode: String? { pendingRegistrationPresentation?.code }
    func pendingRegistrationOnly() { pending = []; pendingStatus = CommunityApprovalGuide.notMemberQueue }
    func resetConfirmation() { actionEpoch &+= 1; confirmation.reset(); ownerPolicyConfirmation.reset() }
    func ownerPolicyRequirement(for review: CommunityAccessReview) -> CommunityOwnerPolicyReview.Requirement {
        CommunityOwnerPolicyReview.requirement(version: review.plan.version, deviceKind: review.plan.kind.rawValue, authenticationPolicy: review.plan.authenticationPolicy)
    }
    func ownerPolicyIsConfirmed(for review: CommunityAccessReview) -> Bool {
        ownerPolicyConfirmation.isConfirmed(digest: review.digest, requirement: ownerPolicyRequirement(for: review))
    }
    func confirmOwnerPolicy(digest: String, confirmed: Bool) {
        actionEpoch &+= 1
        guard let review, review.digest == digest else { ownerPolicyConfirmation.reset(); return }
        ownerPolicyConfirmation.setConfirmed(confirmed, digest: digest, requirement: ownerPolicyRequirement(for: review))
    }
    func confirmRegistration(digest: String, confirmed: Bool) {
        guard let review, review.digest == digest else { resetConfirmation(); return }
        confirmation.setConfirmed(confirmed, for: review)
    }
    func selectAll() { resetConfirmation(); capabilities = Self.available }
    func set(_ capability: CommunityCapability, selected: Bool) {
        guard Self.available.contains(capability) else { return }
        resetConfirmation()
        var set = Set(capabilities)
        if selected { set.insert(capability); if capability == .screenControl { set.insert(.screenView) } }
        else { set.remove(capability); if capability == .screenView { set.remove(.screenControl) } }
        capabilities = Self.available.filter(set.contains)
    }
    private func args(_ values: [Any]) throws -> Data { try JSONSerialization.data(withJSONObject: values) }
    private func transport(create: Bool) throws -> (MobileUnifiedStore.State, CommunityAccessCoordinator) {
        guard let authority = trustedAuthority else { throw ScreenCommunityError.notConfigured }
        var state = try store.read()
        if state == nil, create { let new = MobileUnifiedStore.State(operationBlob: try CommunityAutomaticKey.make()); try store.install(new); state = new }
        guard let state else { throw ScreenCommunityError.service("NOT_ENROLLED") }
        _ = try SecureEnclaveTranscriptSigner(dataRepresentation: state.operationBlob)
        if coordinator == nil { let store = store; coordinator = CommunityAccessCoordinator(authority: authority, pending: state.journal, save: { journal in try store.update { $0.journal = journal } }) }
        return (state, coordinator!)
    }
    private func validate(_ grant: CommunityAuthorization, plan: CommunityAccessPlan) throws {
        guard plan.version == 1, plan.authenticationPolicy == nil, grant.body.version == 1, grant.body.authenticationPolicy == nil,
              grant.body.profileId == plan.profileId, grant.body.deviceId == plan.deviceId, grant.body.deviceKind == .mobile,
              grant.body.name == plan.name, grant.body.hostPublicKey == plan.hostKey, grant.body.controlKey == plan.controlKey, grant.body.agentDeviceId == plan.agentDeviceId,
                  grant.body.publicKey == plan.operationKey, grant.body.biometricPublicKey == plan.biometricKey,
              grant.body.capabilities == plan.capabilities else { throw ScreenCommunityError.wrongCommunity }
    }
    /// The plan the stored approval was given for. A later request for more features (or under a new device name) replaces
    /// `plan` before anyone approves it, so the approval is checked against its own name and features on this device's
    /// same keys. Everything else must still match: an approval for other keys is refused as before.
    private func approvedPlan(of grant: CommunityAuthorization, requested plan: CommunityAccessPlan) throws -> CommunityAccessPlan {
        if (try? validate(grant, plan: plan)) != nil { return plan }
        let approved = try CommunityAccessPlan(profileId: plan.profileId, deviceId: plan.deviceId, name: grant.body.name, kind: .mobile,
            hostKey: ScreenCommunityRequest.decodeBase64(plan.hostKey, max: 87), biometricKey: ScreenCommunityRequest.decodeBase64(plan.biometricKey, max: 87),
            operationKey: ScreenCommunityRequest.decodeBase64(plan.operationKey, max: 87), capabilities: grant.body.capabilities)
        try validate(grant, plan: approved)
        return approved
    }
    /// The service's answer that the approval this phone stored no longer stands (it left or was removed), or that the
    /// stored one was never for these keys. Only then may a waiting request be read without it.
    private static func approvalIsGone(_ error: Error) -> Bool {
        guard let error = error as? ScreenCommunityError else { return false }
        return error == .service("NOT_ENROLLED") || error == .service("REGISTRATION_REVOKED") || error == .wrongCommunity
    }
    /// `keepingRequest`: the approval this phone already holds is renewed while its change request still waits, so the
    /// request, its code and its deadline stay as they are.
    private func install(_ reply: CommunityAccessReply, plan: CommunityAccessPlan, keepingRequest: Bool = false) throws {
        guard let authority = trustedAuthority else { throw ScreenCommunityError.notConfigured }
        let grant = try reply.authorization(authority: authority); try validate(grant, plan: plan)
        if let expected = try store.read()?.prepared?.communityId, grant.body.communityId != expected { throw ScreenCommunityError.wrongCommunity }
        try store.update { $0.accepted = .init(envelope: reply.envelope, checkedAt: Date(timeIntervalSince1970: Double(reply.issuedAt) / 1000)); if !keepingRequest { $0.prepared = nil } }
        if authorization?.body.revision != grant.body.revision { useSession.invalidate(reason: "기기 권한이 갱신되어 사용 세션을 종료했습니다.") }
        try useSession.updateAuthorization(grant)
        // An approval for something other than what this phone held: the note about the request that ran out is over.
        if let held = authorization, (try? validate(held, plan: plan)) == nil { changeRequestExpired = false }
        authorization = grant
        if !keepingRequest { waiting = false; preparedDigest = nil; approvalDeadline = nil; registrationExpired = false }
    }
    /// Renews the approval this phone holds. `plan` is what it last asked for. While a change request waits, the approval is
    /// renewed for what was approved and the request is left alone. Once that request is proven gone, the stored plan goes
    /// back to the approved one, so a request nobody approved in time never costs the phone the features it had.
    private func renewApproval(_ saved: MobileUnifiedStore.Accepted, requested plan: CommunityAccessPlan, operationBlob: Data,
        authority: ScreenCommunityAuthority, transport: CommunityAccessCoordinator, epoch: Int,
        observation: CommunityRegistrationPresentationRevision.Observation, duringOwnRequest: Bool) async throws {
        let previous = try CommunityAccessReply.verify(saved.envelope, authority: authority, now: saved.checkedAt).authorization(authority: authority, now: saved.checkedAt)
        let approved = try approvedPlan(of: previous, requested: plan)
        let operation = try SecureEnclaveTranscriptSigner(dataRepresentation: operationBlob)
        let reply = try await transport.request(.authorization, actor: previous.body.enrollmentId, argumentsJSON: args([previous.body.communityId]), signer: operation)
        try checkRegistrationObservation(observation, duringOwnRequest: duringOwnRequest)
        guard epoch == generation else { throw ScreenCommunityError.service("LOCALLY_LEFT") }
        // Approved between two reads: the answer is already for what was asked.
        if approved != plan, (try? validate(reply.authorization(authority: authority), plan: plan)) != nil { try install(reply, plan: plan); return }
        let requestWaits = try store.read()?.prepared != nil
        try install(reply, plan: approved, keepingRequest: requestWaits)
        if approved != plan, !requestWaits { try store.update { $0.plan = approved } }
    }
    private func installPrepared(_ reply: CommunityAccessReply, plan: CommunityAccessPlan, recovered: Bool = false) throws {
        guard reply.kind == "prepared" else { throw ScreenCommunityError.wrongRequest }
        let receipt = try JSONDecoder().decode(MobilePreparedEnrollment.self, from: reply.encodedValue())
        guard UUID(uuidString: receipt.planId)?.uuidString.lowercased() == receipt.planId,
              UUID(uuidString: receipt.communityId)?.uuidString.lowercased() == receipt.communityId,
              receipt.digest == (try plan.digest), (recovered || receipt.expiresAt > Int64(Date().timeIntervalSince1970 * 1000)) else { throw ScreenCommunityError.wrongCommunity }
        try store.update { $0.prepared = receipt }; waiting = true; registrationExpired = false; approvalDeadline = receipt.expiresAt; preparedDigest = receipt.digest
    }
    private func recover(host: any TranscriptSigner, transport: CommunityAccessCoordinator,
        observation: CommunityRegistrationPresentationRevision.Observation? = nil, duringOwnRequest: Bool = false) async throws {
        let observation = observation ?? registrationObservation
        try checkRegistrationObservation(observation, duringOwnRequest: duringOwnRequest)
        guard let journal = await transport.snapshot(), let state = try store.read(), let authority = trustedAuthority else { return }
        let reply: CommunityAccessReply
        do { reply = try await transport.recover(using: host) }
        catch {
            guard journal.operation == "prepare", let plan = state.plan,
                  (error as? ScreenCommunityError) == ScreenCommunityError.expired || (error as? ScreenCommunityError) == ScreenCommunityError.service("RECEIPT_NOT_FOUND") else { throw error }
            try await lookupRegistration(plan: plan, host: host, transport: transport, original: journal, hadRequest: true, observation: observation, duringOwnRequest: duringOwnRequest); return
        }
        try checkRegistrationObservation(observation, duringOwnRequest: duringOwnRequest)
        if journal.operation == "prepare", let plan = state.plan {
            if reply.kind == "phone-invite-redeemed" {
                let (grant, _) = try CommunityPhoneInvite.redemption(reply, authority: authority)
                try install(grant, plan: plan)
                recoveredPhoneInvite = true
            }
            else if reply.kind == "authorization" { try install(reply, plan: plan) }
            else { try installPrepared(reply, plan: plan, recovered: true) }
        }
        else if ["approve", "approve-management"].contains(journal.operation), let plan = state.approving {
            let grant = try reply.authorization(authority: authority, now: Date(timeIntervalSince1970: Double(reply.issuedAt) / 1000))
            guard grant.body.version == plan.version, grant.body.authenticationPolicy == plan.authenticationPolicy,
                  state.approvingCommunity == grant.body.communityId, grant.body.profileId == plan.profileId, grant.body.deviceId == plan.deviceId,
                  grant.body.name == plan.name, grant.body.hostPublicKey == plan.hostKey, grant.body.controlKey == plan.controlKey, grant.body.agentDeviceId == plan.agentDeviceId,
                  grant.body.publicKey == plan.operationKey, grant.body.biometricPublicKey == plan.biometricKey,
                  grant.body.capabilities == plan.capabilities, grant.body.deviceKind == plan.kind else { throw ScreenCommunityError.wrongCommunity }
            try store.update { $0.approvalReceipt = .init(envelope: reply.envelope, checkedAt: Date(timeIntervalSince1970: Double(reply.issuedAt) / 1000)) }
        } else { throw ScreenCommunityError.wrongRequest }
        try await transport.acknowledge(journal.id); try checkRegistrationObservation(observation, duringOwnRequest: duringOwnRequest); try store.update { $0.approving = nil; $0.approvingCommunity = nil }
    }
    @discardableResult
    private func lookupRegistration(plan: CommunityAccessPlan, host: any TranscriptSigner, transport: CommunityAccessCoordinator, original: CommunityAccessJournal? = nil, hadRequest: Bool = false,
        observation: CommunityRegistrationPresentationRevision.Observation, duringOwnRequest: Bool = false) async throws -> CommunityRegistrationAbsence? {
        try checkRegistrationObservation(observation, duringOwnRequest: duringOwnRequest)
        let before = MobileRegistrationLookupState(try store.read())
        guard let authority = trustedAuthority else { throw ScreenCommunityError.notConfigured }
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(plan))
        var values: [Any] = [object]
        if let original { values.append(try JSONSerialization.jsonObject(with: JSONEncoder().encode(original.envelope))) }
        let reply = try await transport.request(.recoverRegistration, actor: nil, argumentsJSON: args(values), signer: host)
        let lookup = try CommunityRegistrationLookup.verify(reply, authority: authority, plan: plan, communityId: before.prepared?.communityId)
        try checkRegistrationObservation(observation, duringOwnRequest: duringOwnRequest)
        guard MobileRegistrationLookupState(try store.read()) == before else { throw MobileRegistrationObservationError.superseded }
        switch lookup {
        case .registered:
            try install(reply, plan: plan)
            if let original { try await transport.acknowledge(original.id) }
            return nil
        case .pending:
            try installPrepared(reply, plan: plan)
            if let original { try await transport.acknowledge(original.id) }
            return nil
        case .absent(let proof):
            if original != nil { try await transport.resolveExpiredPrepare(using: proof) }
            try checkRegistrationObservation(observation, duringOwnRequest: duringOwnRequest)
            try store.update { $0.prepared = nil }; waiting = false; preparedDigest = nil; approvalDeadline = nil; registrationExpired = true
            // Always replace the sheet text — the caller may have just written 「…승인을 기다리는 중입니다」. 「Expired」 only when this
            // phone had sent a request (a journaled prepare or a stored one the service called expired); otherwise nothing expired (TestFlight 3921).
            message = hadRequest ? "보낸 등록 요청이 만료됐습니다. 사용할 기능을 골라 다시 등록을 요청하세요." : CommunityUnregisteredPresentation.notRequestedMessage
            return proof
        }
    }
    func request(account: MobileCommunityAccount) async {
        await request(account: account, managementOnly: false)
    }

    func requestManagement(account: MobileCommunityAccount) async {
        await request(account: account, managementOnly: true)
    }

    private func request(account: MobileCommunityAccount, managementOnly: Bool) async {
        guard !busy else { return }; busy = true
        let observation = registrationPresentation.beginRequest()
        defer { registrationPresentation.finishRequest(observation); busy = false }
        do {
            guard let authority = trustedAuthority else { throw ScreenCommunityError.notConfigured }
            let (_, transport) = try transport(create: true)
            let host = try SecureEnclaveTranscriptSigner(dataRepresentation: account.identityBlob)
            try await recover(host: host, transport: transport, observation: observation, duringOwnRequest: true)
            try checkRegistrationObservation(observation, duringOwnRequest: true)
            let existing = try store.read()
            if existing?.prepared != nil || (existing?.plan != nil && existing?.accepted == nil) {
                _ = try await refreshObserved(account: account, legacy: nil, observation: observation, duringOwnRequest: true)
                try checkRegistrationObservation(observation, duringOwnRequest: true)
                // An approved phone whose earlier change request ran out keeps its approval, and this press sends the new one.
                if waiting || !(registrationExpired || changeRequestExpired) || (authorization != nil && !changeRequestExpired) { return }
            }
            let state = try store.read()!, operation = try SecureEnclaveTranscriptSigner(dataRepresentation: state.operationBlob)
            let biometric = try SecureEnclaveTranscriptSigner(dataRepresentation: account.viewerBlob)
            let approved: CommunityAuthorization?
            if managementOnly {
                _ = try await refreshObserved(account: account, legacy: nil, observation: observation, duringOwnRequest: true)
                try checkRegistrationObservation(observation, duringOwnRequest: true)
                guard !isWaitingForApproval else { return }
                guard let authorization, authorization.isCurrent() else { throw ScreenCommunityError.service("NOT_ENROLLED") }
                approved = authorization
            } else {
                approved = nil
            }
            let name = approved?.body.name ?? MobileDeviceName.requestName(assigned: UIDevice.current.name, generic: UIDevice.current.model, machine: MobileDeviceName.machineIdentifier())
            let plan = try CommunityAccessPlan(profileId: authority.profileID, deviceId: account.deviceID, name: name, kind: .mobile,
                hostKey: host.publicKey.x963Representation, biometricKey: biometric.publicKey.x963Representation, operationKey: operation.publicKey.x963Representation, capabilities: approved?.body.capabilities ?? capabilities)
            // A new request replaces the note about the one that ran out, whatever becomes of this one.
            try store.update { $0.plan = plan; $0.prepared = nil }; hasEnrollmentPlan = true; changeRequestExpired = false
            let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(plan))
            let reply = try await transport.request(.prepare, actor: nil, argumentsJSON: args([object]), signer: host, mutation: true)
            try checkRegistrationObservation(observation, duringOwnRequest: true)
            try installPrepared(reply, plan: plan); try await transport.acknowledge(reply.requestId)
            try checkRegistrationObservation(observation, duringOwnRequest: true)
            message = "선택한 기능을 한 번에 등록 요청했습니다. " + CommunityApprovalGuide.whereToApprove + " " + CommunityApprovalGuide.watcherHint
        } catch {
            if registrationPresentation.isCurrent(observation, duringOwnRequest: true), !(error is MobileRegistrationObservationError) { message = MobileScreenCommunity.describe(error) }
        }
    }
    func redeem(_ invite: CommunityPhoneInvite, account: MobileCommunityAccount, administrator: Bool) async throws {
        guard !busy else { throw ScreenCommunityError.service("BUSY") }
        guard let authority = trustedAuthority else { throw ScreenCommunityError.notConfigured }
        let approval = try invite.verify(authority: authority)
        guard !administrator || approval.firstPhoneAdmin else { throw ScreenCommunityError.wrongCommunity }
        busy = true; let observation = registrationPresentation.beginRequest()
        defer { registrationPresentation.finishRequest(observation); busy = false }
        let (state, coordinator) = try transport(create: true)
        let host = try SecureEnclaveTranscriptSigner(dataRepresentation: account.identityBlob)
        if state.journal != nil {
            try await recover(host: host, transport: coordinator, observation: observation, duringOwnRequest: true)
            if authorization != nil {
                boundAccount = account
                await syncSafetyNotifications(account: account, certificate: nil, requestPermission: true)
                message = "원래 요청에서 등록을 확인했습니다. 알림을 허용한 뒤 ‘한 번 인증하고 사용 시작’을 누르세요."
                return
            }
            throw ScreenCommunityError.service("RECOVER_EXISTING_REQUEST")
        }
        guard state.plan == nil, state.prepared == nil, state.accepted == nil else { throw ScreenCommunityError.service("RECOVER_EXISTING_REQUEST") }
        let attest = DCAppAttestService.shared
        guard attest.isSupported else { throw ScreenCommunityError.service("PHONE_ATTESTATION_UNAVAILABLE") }
        let biometric = try await FaceIDApprovedSigner.approve(dataRepresentation: account.viewerBlob, reason: "이 기기를 커뮤니티에 등록합니다")
        let operation = try SecureEnclaveTranscriptSigner(dataRepresentation: state.operationBlob)
        let name = MobileDeviceName.requestName(assigned: UIDevice.current.name, generic: UIDevice.current.model, machine: MobileDeviceName.machineIdentifier())
        let plan = try CommunityAccessPlan(profileId: authority.profileID, deviceId: account.deviceID, name: name, kind: .mobile,
            hostKey: host.publicKey.x963Representation, biometricKey: biometric.publicKey.x963Representation,
            operationKey: operation.publicKey.x963Representation, capabilities: approval.capabilities)
        let candidate = P256.Signing.PrivateKey()
        let sessionPublicKey = ScreenCommunityRequest.base64(candidate.publicKey.x963Representation)
        let binding = try invite.binding(approval: approval, plan: plan, administrator: administrator, sessionPublicKey: sessionPublicKey)
        let proof = try await biometric.signature(for: CommunityPhoneInvite.proofBytes(binding)).rawRepresentation
        let appKey = try await attest.generateKey()
        let attestation = try await attest.attestKey(appKey, clientDataHash: CommunityPhoneInvite.attestationHash(binding: binding, proof: proof))
        try Task.checkCancellation()
        try checkRegistrationObservation(observation, duringOwnRequest: true)
        _ = try invite.verify(authority: authority)
        guard UIApplication.shared.isProtectedDataAvailable, let key = Data(base64Encoded: appKey), key.count == 32 else { throw ScreenCommunityError.malformed }
        try store.update { $0.plan = plan; $0.prepared = nil }; hasEnrollmentPlan = true
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(plan))
        let parameters: [String: Any] = ["kind": "preapproved-phone-v1", "invite": invite.token, "administrator": administrator,
            "attestation": ["keyId": ScreenCommunityRequest.base64(key), "object": ScreenCommunityRequest.base64(attestation)],
            "phoneProof": ScreenCommunityRequest.base64(proof), "sessionPublicKey": sessionPublicKey]
        let dispatchedAt = ContinuousClock.now
        let sessionReply: CommunityAccessReply
        let authorizedPhone: CommunityAuthorization
        do {
            let reply = try await coordinator.request(.prepare, actor: nil, argumentsJSON: args([object, parameters]), signer: host, mutation: true)
            try checkRegistrationObservation(observation, duringOwnRequest: true)
            let (grant, session) = try CommunityPhoneInvite.redemption(reply, authority: authority)
            let authorization = try grant.authorization(authority: authority)
            guard authorization.body.communityId == approval.communityId else { throw ScreenCommunityError.wrongCommunity }
            try install(grant, plan: plan)
            try await coordinator.acknowledge(reply.requestId)
            sessionReply = session; authorizedPhone = authorization
        } catch {
            if await coordinator.snapshot() == nil, authorization == nil { try store.update { $0.plan = nil }; hasEnrollmentPlan = false }
            throw error
        }
        boundAccount = account
        safetySubscriptionConfirmed = false
        await syncSafetyNotifications(account: account, certificate: nil, requestPermission: true)
        if safetySubscriptionConfirmed, !Task.isCancelled {
            do { try useSession.adoptPhoneInvite(sessionReply, authorization: authorizedPhone, authority: authority, candidate: candidate, dispatchedAt: dispatchedAt) }
            catch { message = "이 기기를 등록했습니다. 공통 사용은 목록에서 다시 시작하세요. " + MobileScreenCommunity.describe(error); return }
        }
        message = "이 기기의 커뮤니티 등록을 확인했습니다. " + safetyMessage
    }
    @discardableResult
    func refresh(account: MobileCommunityAccount, legacy: ScreenCommunityCertificate? = nil,
        observation: CommunityRegistrationPresentationRevision.Observation? = nil) async throws -> CommunityRegistrationAbsence? {
        try await refreshObserved(account: account, legacy: legacy, observation: observation ?? registrationObservation)
    }
    private func refreshObserved(account: MobileCommunityAccount, legacy: ScreenCommunityCertificate?,
        observation: CommunityRegistrationPresentationRevision.Observation, duringOwnRequest: Bool = false) async throws -> CommunityRegistrationAbsence? {
        do {
            let absence = try await refreshStored(account: account, legacy: legacy, observation: observation, duringOwnRequest: duringOwnRequest)
            standingRead = true
            return absence
        } catch {
            if error is MobileRegistrationObservationError { throw error }
            message = (error as? ScreenCommunityError) == .service("REQUEST_STILL_POSSIBLE") ? "이전 요청이 아직 도착할 수 있어 결과를 확인 중입니다. 새 요청은 보내지 않습니다." : "등록 상태 조회 실패 · 기존 요청을 보존했습니다. 인터넷 연결을 확인하고 다시 조회하세요."
            throw error
        }
    }
    private func refreshStored(account: MobileCommunityAccount, legacy: ScreenCommunityCertificate?,
        observation: CommunityRegistrationPresentationRevision.Observation, duringOwnRequest: Bool) async throws -> CommunityRegistrationAbsence? {
        try checkRegistrationObservation(observation, duringOwnRequest: duringOwnRequest)
        let epoch = generation
        boundAccount = account
        if let legacy { fallbackCertificate = legacy }
        guard try store.read() != nil else { return nil }
        guard let authority = trustedAuthority else { throw ScreenCommunityError.notConfigured }
        let (saved, transport) = try transport(create: false), host = try SecureEnclaveTranscriptSigner(dataRepresentation: account.identityBlob)
        try await recover(host: host, transport: transport, observation: observation, duringOwnRequest: duringOwnRequest)
        try checkRegistrationObservation(observation, duringOwnRequest: duringOwnRequest)
        guard epoch == generation else { throw ScreenCommunityError.service("LOCALLY_LEFT") }
        let state = try store.read() ?? saved
        // A store without a plan belongs to a phone that only approves others (loading a review creates it): it has no
        // enrollment of its own to read. Throwing here turned every later refresh, also the one after a successful approval,
        // into 「등록 상태 조회 실패」 and 「관리 역할 조회 실패」 with the approval queue emptied.
        guard let plan = state.plan else { return nil }
        guard plan.deviceId == account.deviceID, plan.hostKey == ScreenCommunityRequest.base64(host.publicKey.x963Representation) else { throw ScreenCommunityError.wrongCommunity }
        var verifiedAbsence: CommunityRegistrationAbsence?
        if let prepared = state.prepared {
            guard prepared.digest == (try plan.digest) else { throw ScreenCommunityError.wrongCommunity }
            waiting = prepared.expiresAt > Int64(Date().timeIntervalSince1970 * 1000); approvalDeadline = prepared.expiresAt; preparedDigest = waiting ? prepared.digest : nil
            message = isWaitingForApproval ? "관리 기기의 승인을 기다리는 중입니다. " + CommunityApprovalGuide.whereToApprove : "이전 등록 요청을 확인하는 중입니다."
            do {
                let reply = try await transport.request(.status, actor: nil, argumentsJSON: args([prepared.planId]), signer: host)
                try checkRegistrationObservation(observation, duringOwnRequest: duringOwnRequest)
                guard epoch == generation else { throw ScreenCommunityError.service("LOCALLY_LEFT") }
                if reply.kind == "authorization" { try install(reply, plan: plan) } else { try installPrepared(reply, plan: plan) }
            } catch ScreenCommunityError.service("REQUEST_EXPIRED") {
                verifiedAbsence = try await lookupRegistration(plan: plan, host: host, transport: transport, hadRequest: true, observation: observation, duringOwnRequest: duringOwnRequest)
            }
            // A phone that was already approved asked for a change (more features, or under a new name). Its approval is
            // not for `plan`, so it is renewed on its own: while the change waits (a relaunch still loads it) and after the
            // change ran out unapproved (the phone keeps what it had instead of failing every later read).
            if let after = try store.read(), let saved = after.accepted, saved != goneApproval, after.plan == plan, after.prepared != nil || verifiedAbsence != nil {
                do {
                    try await renewApproval(saved, requested: plan, operationBlob: after.operationBlob, authority: authority, transport: transport,
                        epoch: epoch, observation: observation, duringOwnRequest: duringOwnRequest)
                    // Still registered: the absence proves only that the change request is gone.
                    if verifiedAbsence != nil { verifiedAbsence = nil; changeRequestExpired = true }
                } catch where Self.approvalIsGone(error) {
                    // The earlier approval no longer stands (this phone left or was removed and asked again): only the
                    // request counts, as before, and the waiting poll does not ask about that approval again.
                    goneApproval = saved
                }
            }
        } else if let saved = state.accepted {
            // Also repairs a phone whose change request ran out before this build, which left the unapproved plan stored.
            try await renewApproval(saved, requested: plan, operationBlob: state.operationBlob, authority: authority, transport: transport,
                epoch: epoch, observation: observation, duringOwnRequest: duringOwnRequest)
        } else { verifiedAbsence = try await lookupRegistration(plan: plan, host: host, transport: transport, observation: observation, duringOwnRequest: duringOwnRequest) }
        if authorization != nil {
            message = changeRequestExpired ? Self.changeRequestExpiredMessage
                : isWaitingForApproval ? Self.changeRequestWaitingMessage
                : recoveredPhoneInvite && !useSession.isUsable
                ? "원래 요청에서 등록을 확인했습니다. 알림을 허용한 뒤 ‘한 번 인증하고 사용 시작’을 누르세요."
                : "공통 기기 등록 완료 · 실제 기능·연결 준비 상태는 별도 확인"
        }
        return verifiedAbsence
    }
    func absentRegistrationDisposition(_ absence: CommunityRegistrationAbsence?, afterLegacyError code: String,
        unifiedRefreshSucceeded: Bool, legacyCertificateLookupFailed: Bool, account: MobileCommunityAccount,
        observation: CommunityRegistrationPresentationRevision.Observation) -> CommunityAbsentRegistrationPresentation.Disposition {
        guard let boundAccount, boundAccount.deviceID == account.deviceID, boundAccount.identityBlob == account.identityBlob,
              boundAccount.viewerBlob == account.viewerBlob, let authority = trustedAuthority,
              let state = try? store.read(), let plan = state.plan, plan.deviceId == account.deviceID else { return .failure }
        return CommunityAbsentRegistrationPresentation.disposition(absence, currentPlan: plan, authority: authority,
            afterLegacyError: code, unifiedRefreshSucceeded: unifiedRefreshSucceeded,
            legacyCertificateLookupFailed: legacyCertificateLookupFailed,
            observationIsCurrent: registrationObservationIsCurrent(observation),
            hasNewRegistrationState: state.prepared != nil || state.accepted != nil || state.journal != nil || authorization != nil || waiting)
    }
    func registrationAbsent() { pending = []; pendingStatus = CommunityAbsentRegistrationPresentation.approvalQueueMessage }
    /// A membership answer of "not a member": the approval queue does not apply, it did not fail to load.
    func registrationNotMember(_ status: String) { pending = []; pendingStatus = status }
    func refreshScreenTargets() async throws {
        guard let account = boundAccount, let authority = trustedAuthority,
              let own = authorization, own.isCurrent(), useSession.isUsable else { screenTargets = []; return }
        let use = try await useSession.currentSession(for: .screenView)
        let signer = try useSession.signer(for: .screenView)
        let request = try CommunityAccessRequest(operation: .directory, actor: own.body.enrollmentId,
            argumentsJSON: args([own.body.communityId, use.body.sessionId]))
        let reply = try await CommunityAccessHTTP(authority: authority).send(request.signed(by: signer), requestId: request.id)
        guard useSession.isUsable else { throw ScreenCommunityError.service("SESSION_EXPIRED") }
        let peers = try reply.directory(authority: authority, communityId: own.body.communityId)
        let biometric = try SecureEnclaveTranscriptSigner(dataRepresentation: account.viewerBlob)
        guard ScreenCommunityRequest.base64(biometric.publicKey.x963Representation) == own.body.biometricPublicKey else { throw ScreenCommunityError.wrongCommunity }
        screenTargets = try peers.filter { $0.body.deviceKind == .desktop && $0.body.enrollmentId != own.body.enrollmentId && $0.body.capabilities.contains(.receiveView) }.map { peer in
            let host = try P256.Signing.PublicKey(x963Representation: ScreenCommunityRequest.decodeBase64(peer.body.hostPublicKey, max: 87))
            let fingerprint = ScreenControlIdentity.fingerprint(of: host)
            var mac = SavedScreenMac(id: fingerprint.map { String(format: "%02x", $0) }.joined(), macName: peer.body.name,
                macPublicKey: host.x963Representation, hostName: ScreenNearby.screenService(fingerprint: fingerprint), address: "", port: ScreenPrivateNetworkRoute.port,
                deviceKey: account.viewerBlob, deviceName: UIDevice.current.name, registeredAt: Date(timeIntervalSince1970: Double(peer.body.issuedAt) / 1000))
            mac.communityID = peer.body.communityId
            return MobileCommunityScreenTarget(peer: peer, mac: mac)
        }
    }
    func setPublicWorkroomPush(_ target: MobileCommunityScreenTarget, enabled: Bool) async throws -> (MobileWorkroomPushReceipt, Data?) {
        guard scopedPublicRegistration, let own = authorization, own.isCurrent(), useSession.isUsable,
              let authority = trustedAuthority, let account = boundAccount, let state = try store.read(),
              target.peer.isCurrent(), screenTargets.contains(where: { $0.peer.body == target.peer.body }),
              target.peer.body.communityId == own.body.communityId else { throw ScreenCommunityError.wrongCommunity }
        let actor = own.body.enrollmentId
        let host = target.peer.body.enrollmentId
        let http = CommunityAccessHTTP(authority: authority)
        let operationKey = try SecureEnclaveTranscriptSigner(dataRepresentation: state.operationBlob)
        guard ScreenCommunityRequest.base64(operationKey.publicKey.x963Representation) == own.body.publicKey else {
            throw ScreenCommunityError.wrongCommunity
        }
        let status = try CommunityAccessRequest(operation: .workroomPushStatus, actor: actor,
            argumentsJSON: args([own.body.communityId, host]))
        let existing = try Self.workroomPushReceipt(await http.send(status.signed(by: operationKey), requestId: status.id), host: host)
        let token: Data? = enabled ? try await ScreenPushCenter.shared.communityDeviceToken() : nil
        let approved = try await FaceIDApprovedSigner.approve(dataRepresentation: account.viewerBlob,
            reason: enabled ? "이 Mac의 워크룸 알림을 받습니다" : "이 Mac의 워크룸 알림을 끕니다")
        try Task.checkCancellation()
        guard authorization?.body.enrollmentId == actor, authorization?.body.revision == own.body.revision,
              ScreenCommunityRequest.base64(approved.publicKey.x963Representation) == own.body.biometricPublicKey,
              existing.sequence < 9_007_199_254_740_991 else { throw ScreenCommunityError.wrongCommunity }
        let address: Any = token.map { [
            "token": ScreenPushCenter.hex($0), "environment": ScreenPushConfig.environment == .sandbox ? "sandbox" : "production",
            "topic": ScreenPushConfig.topic
        ] as Any } ?? NSNull()
        let sequence = existing.sequence + 1
        let request = try CommunityAccessRequest(operation: .workroomPushSubscribe, actor: actor,
            argumentsJSON: args([own.body.communityId, host, address, sequence]))
        let answer: MobileWorkroomPushReceipt
        do {
            answer = try Self.workroomPushReceipt(await http.send(request.signed(by: approved), requestId: request.id), host: host)
        } catch {
            try Task.checkCancellation()
            // Recover the exact request's result once. A different update to the same subscription proves nothing here.
            let signer = try SecureEnclaveTranscriptSigner(dataRepresentation: account.identityBlob)
            let check = try CommunityAccessRequest(operation: .receipt, actor: actor, argumentsJSON: args([request.id]))
            let receipt = try await http.send(check.signed(by: signer), requestId: check.id)
            struct Original: Decodable { let originalRequestId: String; let result: ScreenCommunityEnvelope }
            guard receipt.kind == "receipt" else { throw error }
            let original = try JSONDecoder().decode(Original.self, from: receipt.encodedValue())
            let recovered = try CommunityAccessReply.verify(original.result, authority: authority)
            guard original.originalRequestId == request.id, recovered.requestId == request.id else { throw error }
            answer = try Self.workroomPushReceipt(recovered, host: host)
        }
        guard answer.sequence == sequence, (answer.generation != nil) == enabled else {
            throw ScreenCommunityError.wrongRequest
        }
        return (answer, token)
    }

    private static func workroomPushReceipt(_ reply: CommunityAccessReply, host: String) throws -> MobileWorkroomPushReceipt {
        guard reply.kind == "workroom-push-subscription" else { throw ScreenCommunityError.wrongRequest }
        let result = try JSONDecoder().decode(MobileWorkroomPushReceipt.self, from: reply.encodedValue())
        guard result.hostId == host, result.sequence >= 0 else { throw ScreenCommunityError.wrongRequest }
        if let generation = result.generation {
            guard UUID(uuidString: generation)?.uuidString.lowercased() == generation, let enabledAt = result.enabledAt,
                  let expiresAt = result.expiresAt, enabledAt > 0, expiresAt - enabledAt == 30 * 86_400_000 else {
                throw ScreenCommunityError.malformed
            }
        } else if result.enabledAt != nil || result.expiresAt != nil {
            throw ScreenCommunityError.malformed
        }
        return result
    }
    func screenTarget(deviceID: String) async throws -> MobileCommunityScreenTarget {
        try await refreshScreenTargets()
        guard let target = screenTargets.first(where: { $0.peer.body.deviceId == deviceID }), target.peer.isCurrent() else { throw ScreenCommunityError.service("NOT_ENROLLED") }
        return target
    }
    func refreshPending(account: MobileCommunityAccount, certificate: ScreenCommunityCertificate) async throws {
        guard certificate.member.admin, let authority = trustedAuthority else { pending = []; pendingStatus = CommunityApprovalGuide.notApproverQueue("이 기기"); validateReviewContext(certificate: certificate); return }
        let host = try SecureEnclaveTranscriptSigner(dataRepresentation: account.identityBlob)
        let transport = CommunityAccessCoordinator(authority: authority, pending: nil, save: { _ in throw ScreenCommunityError.malformed })
        let reply = try await transport.request(.list, actor: certificate.member.enrollmentID, argumentsJSON: args([certificate.communityID]), signer: host)
        guard reply.kind == "pending-list" else { throw ScreenCommunityError.wrongRequest }
        let rows = try JSONDecoder().decode([MobilePendingEnrollment].self, from: reply.encodedValue())
        guard rows.count <= 32, Set(rows.map(\.planId)).count == rows.count, rows.allSatisfy({ UUID(uuidString: $0.planId)?.uuidString.lowercased() == $0.planId && CommunityAccessName.isValid($0.name) && $0.expiresAt > Int64(Date().timeIntervalSince1970 * 1000) }) else { throw ScreenCommunityError.malformed }
        pending = rows.map { ($0.planId, $0.name) }; pendingStatus = rows.isEmpty ? "현재 승인할 기능 등록 요청이 없습니다." : "기능 등록 요청 \(rows.count)건"
    }
    func loadReview(_ id: String, account: MobileCommunityAccount, certificate: ScreenCommunityCertificate, choice: CommunityManagementChoice = .unchanged, notice: CommunityAccessNotice? = nil) async {
        guard !busy else { return }; busy = true; defer { busy = false }
        validateReviewContext(certificate: certificate)
        cancelReview(); managementChoice = choice; let epoch = actionEpoch
        do {
            guard let authority = trustedAuthority, certificate.member.admin else { throw ScreenCommunityError.notConfigured }
            let (_, transport) = try transport(create: true), host = try SecureEnclaveTranscriptSigner(dataRepresentation: account.identityBlob)
            try await recover(host: host, transport: transport)
            let operation: CommunityAccessRequest.Operation = choice == .unchanged ? .review : .reviewManagement
            let values: [Any] = [certificate.communityID, id] + (choice.administrator.map { [$0] } ?? [])
            let reply = try await transport.request(operation, actor: certificate.member.enrollmentID, argumentsJSON: args(values), signer: host)
            let checked = try choice == .unchanged ? reply.review(authority: authority, adminId: certificate.member.enrollmentID) : reply.managementReview(authority: authority, administrator: certificate)
            if let notice { try notice.validate(review: checked, communityId: certificate.communityID) }
            guard epoch == actionEpoch, managementChoice == choice else { throw ScreenCommunityError.service("REVIEW_CONTEXT_CHANGED") }
            review = checked; reviewNotice = nil
        } catch {
            // With the approval requests, where the press was, and not on the top line (this phone's own standing,
            // which the next refresh rewrites).
            reviewNotice = MobileScreenCommunity.describe(error)
        }
    }
    /// Why a review press did nothing, from the caller that checks the approver's role before `loadReview` runs.
    func reportReview(_ text: String) { reviewNotice = text }
    /// A registration request that failed before it reached `request(account:)`, on the line the sheet shows.
    func reportRequestFailure(_ text: String) { message = text }
    /// A review lives two minutes, and every confirmation check is false once it has run out. Closes it and says so,
    /// instead of a press (or a finished Face ID) that ends with nothing on screen.
    @discardableResult private func closeIfExpired(_ review: CommunityAccessReview) -> Bool {
        guard review.expiresAt <= Int64(Date().timeIntervalSince1970 * 1000) else { return false }
        if self.review?.digest == review.digest { cancelReview() }
        reviewNotice = Self.reviewExpiredNotice
        return true
    }
    /// Nothing else redraws the sheet when the open review runs out, so the sheet calls this at that moment: the approve
    /// button does not stay up on a review that can no longer be approved.
    func expireReview() { if !busy, let review { closeIfExpired(review) } }
    func clearReviewNotice() { reviewNotice = nil }
    static let reviewExpiredNotice = "검토 시간이 지나 승인하지 않고 검토를 닫았습니다. 승인하려면 요청 목록에서 다시 검토해 주세요."
    func approve(account: MobileCommunityAccount, certificate: ScreenCommunityCertificate, confirmedDigest: String,
                 verifyContext: (() async throws -> Void)? = nil) async {
        guard !busy, certificate.member.admin, let review, review.hasValidManagementBinding, confirmedDigest == review.digest,
              let authority = trustedAuthority else { return }
        guard confirmation.isConfirmed(for: review), ownerPolicyIsConfirmed(for: review) else { closeIfExpired(review); return }
        busy = true; defer { busy = false }
        actionEpoch &+= 1; let epoch = actionEpoch
        // Set once the approval may have left this phone: a failure after that is 「결과 미확인」 while its journal is open.
        var sent = false
        do {
            let (_, transport) = try transport(create: false)
            guard await transport.snapshot() == nil else { throw ScreenCommunityError.service("RECOVER_EXISTING_REQUEST") }
            guard epoch == actionEpoch, self.review?.digest == confirmedDigest, confirmation.isConfirmed(for: review), ownerPolicyIsConfirmed(for: review), !Task.isCancelled else { closeIfExpired(review); return }
            let signer = try await FaceIDApprovedSigner.approve(dataRepresentation: account.viewerBlob, reason: "‘\(review.plan.name)’의 선택 기능과 \(managementChoice.title)을 함께 확인합니다")
            try await verifyContext?()
            guard epoch == actionEpoch, self.review?.digest == confirmedDigest, confirmation.isConfirmed(for: review), ownerPolicyIsConfirmed(for: review), !Task.isCancelled else { closeIfExpired(review); return }
            guard review.admin == certificate.member.enrollmentID,
                  signer.publicKey.x963Representation == certificate.member.viewerKey else { throw ScreenCommunityError.wrongCommunity }
            try store.update { $0.approving = review.plan; $0.approvingCommunity = certificate.communityID }
            sent = true
            let reply = try await transport.request(review.approvalOperation, actor: review.admin,
                argumentsJSON: review.approvalArguments(communityId: certificate.communityID), signer: signer, mutation: true)
            let grant = try reply.authorization(authority: authority)
            guard grant.body.version == review.plan.version, grant.body.authenticationPolicy == review.plan.authenticationPolicy,
                  grant.body.profileId == review.plan.profileId, grant.body.deviceId == review.plan.deviceId, grant.body.deviceKind == review.plan.kind,
                  grant.body.name == review.plan.name, grant.body.hostPublicKey == review.plan.hostKey, grant.body.controlKey == review.plan.controlKey, grant.body.agentDeviceId == review.plan.agentDeviceId,
                  grant.body.publicKey == review.plan.operationKey, grant.body.biometricPublicKey == review.plan.biometricKey,
                  grant.body.capabilities == review.plan.capabilities, grant.body.communityId == certificate.communityID else { throw ScreenCommunityError.wrongCommunity }
            try store.update { $0.approvalReceipt = .init(envelope: reply.envelope, checkedAt: Date(timeIntervalSince1970: Double(reply.issuedAt) / 1000)) }
            try await transport.acknowledge(reply.requestId); try store.update { $0.approving = nil; $0.approvingCommunity = nil }; resetConfirmation(); self.review = nil
            message = "선택한 기능을 한 번에 승인했습니다. 등록 기기에서 준비 상태를 확인하세요."
            reviewNotice = "‘\(review.plan.name)’의 선택한 기능을 승인했습니다. 그 기기에서 준비 상태를 확인하세요."
        } catch {
            let text = MobileScreenCommunity.describe(error); message = text
            // The service's refusal closes the journal; an open one means the answer never arrived.
            var unknown = false
            if sent, await coordinator?.snapshot() != nil { unknown = true }
            reviewNotice = (unknown ? "승인 결과를 확인하지 못했습니다. 다시 승인하지 말고 「등록 상태 새로 고침」으로 결과부터 확인하세요. " : "승인되지 않았습니다. ") + text
        }
    }
    func pendingUnavailable() { pending = []; pendingStatus = "등록 요청 조회 실패 · 새로 고침으로 다시 확인하세요." }
    func cancelReview() { resetConfirmation(); review = nil; managementChoice = .unchanged }
    private var administratorContext: String?
    private var administratorRevision: Int64?
    func validateReviewContext(certificate: ScreenCommunityCertificate?, revision: Int64? = nil) {
        let context = certificate.map { "\($0.communityID):\($0.member.enrollmentID):\($0.member.keyEpoch):\($0.member.admin):\(ScreenCommunityRequest.base64($0.member.hostKey)):\(ScreenCommunityRequest.base64($0.member.viewerKey))" }
        if administratorContext != context || (revision != nil && administratorRevision != nil && administratorRevision != revision) {
            cancelReview()
        }
        administratorContext = context
        if let revision { administratorRevision = revision }
        guard let review else { return }
        guard let certificate, certificate.member.admin, review.admin == certificate.member.enrollmentID,
              review.management == nil || review.management?.communityId == certificate.communityID,
              revision == nil || revision == review.revision,
              review.expiresAt > Int64(Date().timeIntervalSince1970 * 1000) else { cancelReview(); return }
    }
    /// Called only from a person's explicit use-start or Mac-row action. Errors, including BIO cancellation, propagate.
    func requireUse(account: MobileCommunityAccount, for capability: CommunityCapability = .screenView) async throws -> (CommunityAuthorization, CommunityUseSession) {
        try await refresh(account: account)
        guard let authorization, let authority = trustedAuthority else { throw ScreenCommunityError.service("NOT_ENROLLED") }
        // The approval was just read. Authenticating cannot open a feature it does not cover, so Face ID is not asked
        // for one: the same refusal `currentSession(for:)` gave after the use had already been started.
        guard authorization.body.capabilities.contains(capability) else { throw ScreenCommunityError.service("NOT_AUTHORIZED") }
        if !useSession.isUsable {
            try await useSession.start(authorization: authorization, biometricBlob: account.viewerBlob, capabilities: authorization.body.capabilities, authority: authority)
        }
        try await useSession.waitUntilActive()
        let current = try await useSession.currentSession(for: capability)
        guard let own = self.authorization, own.isCurrent() else { throw ScreenCommunityError.service("NOT_ENROLLED") }
        return (own, current)
    }
    func startUse(account: MobileCommunityAccount) async {
        guard !busy else { return }; busy = true; defer { busy = false }
        do {
            try await refresh(account: account)
            guard let capability = authorization?.body.capabilities.first else { throw ScreenCommunityError.service("NOT_ENROLLED") }
            _ = try await requireUse(account: account, for: capability)
            if authorization?.body.capabilities.contains(.screenView) == true { try await refreshScreenTargets() }
        } catch { message = MobileScreenCommunity.describe(error) }
    }
    /// Relay renewal cannot start or approve a use session; it fails closed after lock, idle or process loss.
    func screenTicket(connectionID: String) async throws -> CommunityRelayTicket {
        guard useSession.isUsable, let account = boundAccount, let authority = trustedAuthority else { throw ScreenCommunityError.service("SESSION_EXPIRED") }
        try await refresh(account: account)
        let use = try await useSession.currentSession(for: .screenView)
        guard let own = authorization else { throw ScreenCommunityError.service("NOT_ENROLLED") }
        let signer = try useSession.signer(for: .screenView)
        let request = try CommunityAccessRequest(operation: .relayTicket, actor: own.body.enrollmentId,
            argumentsJSON: args([own.body.communityId, "screen", connectionID, "client", use.body.sessionId]))
        let reply = try await CommunityAccessHTTP(authority: authority).send(request.signed(by: signer), requestId: request.id)
        return try reply.relayTicket(for: own, session: use, connectionId: connectionID, purpose: .screen, role: .client)
    }
    /// 결재 (2026-12-11): one cross-device approval decision, signed with this phone's community biometric key after Face ID.
    /// The key must still be the one the issuer certified for this phone; the caller journals the command before it sends it.
    func signApprovalDecision(_ bytes: Data, reason: String) async throws -> Data {
        guard let own = authorization, own.isCurrent(), let account = boundAccount else { throw ScreenCommunityError.service("NOT_ENROLLED") }
        let approved = try await FaceIDApprovedSigner.approve(dataRepresentation: account.viewerBlob, reason: reason)
        try Task.checkCancellation()
        guard authorization?.body.enrollmentId == own.body.enrollmentId, authorization?.body.revision == own.body.revision,
              ScreenCommunityRequest.base64(approved.publicKey.x963Representation) == own.body.biometricPublicKey else { throw ScreenCommunityError.wrongCommunity }
        return try await approved.signature(for: bytes).rawRepresentation
    }
    /// Lease refresh only. A socket callback can never open or approve a new use episode.
    func liveUse(for capability: CommunityCapability) async throws -> (CommunityAuthorization, CommunityUseSession) {
        guard useSession.isUsable, let account = boundAccount else { throw ScreenCommunityError.service("SESSION_EXPIRED") }
        if authorization?.isCurrent(at: Date().addingTimeInterval(10)) != true { try await refresh(account: account) }
        let use = try await useSession.currentSession(for: capability)
        guard let own = authorization, own.isCurrent(), useSession.isUsable else { throw ScreenCommunityError.service("SESSION_EXPIRED") }
        return (own, use)
    }
    func actionTargets(for purpose: CommunityMobileControlPurpose, refresh: Bool = false) async throws -> [CommunityAuthorization] {
        let (own,use) = try await liveUse(for: purpose.capability)
        if !refresh, let cached = controlPeers[purpose], !cached.peers.isEmpty, cached.sessionID == use.body.sessionId,
           cached.peers.allSatisfy({ $0.isCurrent(at: Date().addingTimeInterval(10)) }) { return cached.peers }
        guard let authority = trustedAuthority else { throw ScreenCommunityError.notConfigured }
        let signer = try useSession.signer(for: purpose.capability)
        let request = try CommunityAccessRequest(operation: .directory, actor: own.body.enrollmentId,
            argumentsJSON: args([own.body.communityId,use.body.sessionId]))
        let reply = try await CommunityAccessHTTP(authority: authority).send(request.signed(by: signer), requestId: request.id)
        guard useSession.isUsable, useSession.session?.body.sessionId == use.body.sessionId else { throw ScreenCommunityError.service("SESSION_EXPIRED") }
        let peers = try reply.directory(authority: authority, communityId: own.body.communityId).filter {
            $0.body.deviceKind == .desktop && $0.body.enrollmentId != own.body.enrollmentId && $0.body.controlKey != nil && $0.body.capabilities.contains(purpose.capability)
        }
        controlPeers[purpose] = (use.body.sessionId,peers); return peers
    }
    func actionContext(for purpose: CommunityMobileControlPurpose, target: String) async throws -> CommunityMobileControlContext {
        let peers = try await actionTargets(for: purpose), (own,use) = try await liveUse(for: purpose.capability)
        guard let authority = trustedAuthority, let peer = peers.first(where: { $0.body.deviceId == target }) else { throw ScreenCommunityError.service("NOT_ENROLLED") }
        return try CommunityMobileControlContext(authority: authority,mobile: own,session: use,receiver: peer,purpose: purpose)
    }
    func actionTicket(for purpose: CommunityMobileControlPurpose, connectionID: String) async throws -> CommunityRelayTicket {
        let (own,use) = try await liveUse(for: purpose.capability)
        guard let authority = trustedAuthority, let relayPurpose = CommunityRelayPurpose(rawValue: purpose.rawValue) else { throw ScreenCommunityError.notConfigured }
        let signer = try useSession.signer(for: purpose.capability)
        let request = try CommunityAccessRequest(operation: .relayTicket, actor: own.body.enrollmentId,
            argumentsJSON: args([own.body.communityId,purpose.rawValue,connectionID,"client",use.body.sessionId]))
        let reply = try await CommunityAccessHTTP(authority: authority).send(request.signed(by: signer),requestId: request.id)
        guard useSession.isUsable else { throw ScreenCommunityError.service("SESSION_EXPIRED") }
        return try reply.relayTicket(for: own,session: use,connectionId: connectionID,purpose: relayPurpose,role: .client)
    }
    func endLocally() { generation &+= 1; standingRead = true; registrationPresentation.invalidate(); controlPeers = [:]; fallbackCertificate = nil; approvalDeadline = nil; preparedDigest = nil; screenTargets = []; authorization = nil; pending = []; safetyStates=[:];safetyTargets=[];safetyPending=[];resetConfirmation(); review = nil; waiting = false; changeRequestExpired = false; useSession.invalidate() }
    var isSafetyBusy:Bool { safetyBusy }
    var canWatchScreens:Bool { authorization?.body.capabilities.contains(.screenView) == true }
    /// Only explicit UI actions call this helper; normal poll/notification callbacks cannot start a use episode.
    private func safetyHumanUse(account:MobileCommunityAccount) async throws -> (CommunityAuthorization,CommunityUseSession) {
        let existing=useSession.isUsable,at=Date(),tick=ContinuousClock.now
        _ = try await requireUse(account:account,for:.screenView)
        if existing { try await useSession.recordHumanActivity(.action,observedAt:at,observedTick:tick) }
        return try await liveUse(for:.screenView)
    }
    func refreshSafety(account:MobileCommunityAccount) async {
        guard !safetyBusy else { return };safetyBusy=true;defer { safetyBusy=false }
        do {
            guard let authority=trustedAuthority else { throw ScreenCommunityError.notConfigured }
            _ = try await safetyHumanUse(account:account)
            try await refreshScreenTargets();safetyTargets=screenTargets.map(\.peer);safetyStates=[:]
            for target in safetyTargets.prefix(32) {
                let (own,use)=try await liveUse(for:.screenView)
                let proof=try CommunitySafetyMobileRequest.state(authorization:own,session:use,receiverEnrollmentId:target.body.enrollmentId)
                let signature=try await useSession.signSafety(proof)
                let reply=try await CommunityAccessHTTP(authority:authority).send(proof.envelope(signature:signature),requestId:proof.request.id)
                guard useSession.isUsable else { throw ScreenCommunityError.expired }
                safetyStates[target.body.enrollmentId]=try CommunitySafetyRemoteState.verify(reply.envelope,authority:authority,requestId:proof.request.id,expectedReceiver:target)
            }
            safetyMessage=Self.safetyStateRead
        } catch { safetyStates=[:];safetyMessage="등록 유지 · 공통 원격 중지 상태를 확인하지 못했습니다. " + MobileScreenCommunity.describe(error) }
    }
    func stopSafety(account:MobileCommunityAccount,target:CommunityAuthorization,action:CommunitySafetyAction,targetEnrollmentId:String?=nil) async {
        guard !safetyBusy else { return };safetyBusy=true;defer { safetyBusy=false }
        // Until the request is recorded below, nothing has left this phone: a failure before that is 「보내지 않았습니다」,
        // never 「결과 미확정 · 새로 보내지 마세요」 about a request that does not exist.
        var recorded=false
        do {
            guard let authority=trustedAuthority else { throw ScreenCommunityError.notConfigured }
            // The signed Mac state lives at most 90 seconds and the button can outlive it on screen (or in the open alert).
            guard let remote=safetyStates[target.body.enrollmentId],let activation=remote.activationId,
                  remote.expiresAt>Int64(Date().timeIntervalSince1970*1000) else {
                safetyStates[target.body.enrollmentId]=nil;safetyMessage=Self.safetyStateExpiredNotSent;return
            }
            let (own,use)=try await safetyHumanUse(account:account)
            let command=try CommunitySafetyCommandBody(action:action,targetEnrollmentId:targetEnrollmentId,expectedSessionId:action == .end ? remote.state?.session?.channelId : nil)
            let proof=try CommunitySafetyMobileRequest.stop(authorization:own,session:use,receiverEnrollmentId:target.body.enrollmentId,activationId:activation,command:command)
            let record=MobileSafetyPending(commandId:proof.request.id,receiverEnrollmentId:target.body.enrollmentId,receiver:target.envelope,receiverCheckedAt:Date(),activationId:activation,action:action.rawValue,submittedAt:Date())
            try store.update { state in
                var records=state.safetyRequests ?? [];guard records.count<32 else { throw ScreenCommunityError.service("SAFETY_RECEIPT_LIMIT") };records.append(record);state.safetyRequests=records
            }
            recorded=true
            safetyPending=try store.read()?.safetyRequests ?? []
            let signature=try await useSession.signSafety(proof)
            let reply=try await CommunityAccessHTTP(authority:authority).send(proof.envelope(signature:signature),requestId:proof.request.id)
            let receipt=try CommunitySafetyReceipt.verify(reply.envelope,authority:authority,requestId:proof.request.id,commandId:proof.request.id,receiver:target,activationId:activation)
            showSafetyReceipt(receipt)
        } catch {
            if recorded { safetyMessage="실행 결과를 확정하지 못했습니다. 새로 보내지 말고 원래 요청의 결과만 확인하세요. " + MobileScreenCommunity.describe(error) }
            else if case ScreenCommunityError.service("SAFETY_RECEIPT_LIMIT")=error { safetyMessage=Self.safetyReceiptsFullNotSent }
            else { safetyMessage=Self.safetyNotSentPrefix + MobileScreenCommunity.describe(error) }
        }
    }
    static let safetyStateExpiredNotSent="Mac 상태 확인이 만료되어 중지 요청을 보내지 않았습니다. 「현재 Mac 상태 확인」을 누른 뒤 다시 중지하세요."
    static let safetyStateRead="현재 공통 화면 상태를 확인했습니다. 알림의 실제 수신을 보증하는 표시는 아닙니다."
    static let safetyStateExpired="Mac 상태 확인이 만료됐습니다. 중지하려면 「현재 Mac 상태 확인」을 다시 누르세요."
    static let safetyReceiptsFullNotSent="결과를 확인하지 않은 중지 요청이 가득 차 새 요청을 보내지 않았습니다. 아래 「원래 요청 결과 확인」에서 결과를 먼저 확인하세요."
    static let safetyNotSentPrefix="중지 요청을 보내지 않았습니다. "
    /// When the earliest signed Mac state on the stop screen stops being current. Each lives at most 90 seconds.
    var nextSafetyExpiry:Int64? { safetyStates.values.map(\.expiresAt).min() }
    /// The stop buttons are drawn from a current state. Nothing else redraws the screen when one runs out, so the screen
    /// calls this at that moment: the buttons leave and the row asks for a new status read.
    /// The line above the rows is also where a stop's result and 「새로 보내지 말고…」 are shown, and the state a stop used
    /// runs out seconds later. So only the line that says the status was read is replaced; anything else stays.
    func dropExpiredSafetyStates() {
        let now=Int64(Date().timeIntervalSince1970*1000),current=safetyStates.filter { $0.value.expiresAt>now }
        guard current.count != safetyStates.count else { return }
        safetyStates=current
        if !safetyBusy,safetyMessage==Self.safetyStateRead { safetyMessage=Self.safetyStateExpired }
    }
    private func storedSafetyReceiver(_ record:MobileSafetyPending,authority:ScreenCommunityAuthority,communityId:String) throws -> CommunityAuthorization {
        let reply=try CommunityAccessReply.verify(record.receiver,authority:authority,now:record.receiverCheckedAt)
        if reply.kind=="authorization" { return try reply.authorization(authority:authority,now:record.receiverCheckedAt) }
        let directory=try reply.directory(authority:authority,communityId:communityId,now:record.receiverCheckedAt)
        // The pending record stores the signed directory. Its receiver is the exact immutable command target.
        guard let target=directory.first(where:{$0.body.enrollmentId==record.receiverEnrollmentId}) else { throw ScreenCommunityError.service("SAFETY_TARGET_UNAVAILABLE") }
        return target
    }
    func readSafetyResult(account:MobileCommunityAccount,record:MobileSafetyPending) async {
        guard !safetyBusy else { return };safetyBusy=true;defer { safetyBusy=false }
        do {
            guard let authority=trustedAuthority else { throw ScreenCommunityError.notConfigured }
            let (own,use)=try await safetyHumanUse(account:account)
            let receiver=try storedSafetyReceiver(record,authority:authority,communityId:own.body.communityId)
            let proof=try CommunitySafetyMobileRequest.result(authorization:own,session:use,commandId:record.commandId),signature=try await useSession.signSafety(proof)
            let reply=try await CommunityAccessHTTP(authority:authority).send(proof.envelope(signature:signature),requestId:proof.request.id)
            let receipt=try CommunitySafetyReceipt.verify(reply.envelope,authority:authority,requestId:proof.request.id,commandId:record.commandId,receiver:receiver,activationId:record.activationId)
            showSafetyReceipt(receipt)
            if [.result,.expired,.refused].contains(receipt.state) { try store.update { $0.safetyRequests=($0.safetyRequests ?? []).filter{$0.commandId != record.commandId} };safetyPending=try store.read()?.safetyRequests ?? [] }
        } catch { safetyMessage="원래 요청 결과를 확인하지 못했습니다. 재실행하지 않았습니다. " + MobileScreenCommunity.describe(error) }
    }
    private func showSafetyReceipt(_ receipt:CommunitySafetyReceipt) {
        switch receipt.state {
        case .result: safetyMessage="Mac 서명으로 확인한 결과: \(receipt.result?.outcome.rawValue ?? "확인 불가")"
        case .queued: safetyMessage="원격 중지 요청 접수 · Mac의 서명 결과를 기다립니다."
        case .unseen: safetyMessage="원래 요청의 접수를 확인하지 못했습니다. 실행하지 않았다고 단정하거나 자동 재전송하지 않습니다."
        case .expired: safetyMessage="원래 요청이 만료되었습니다. 자동 재실행하지 않습니다."
        case .refused: safetyMessage="원래 요청이 거절되었습니다. 자동 재실행하지 않습니다."
        }
    }
    /// No status refresh requests OS permission or biometrics. A separately observed denial supersedes unknown enables.
    func syncSafetyNotifications(account:MobileCommunityAccount,certificate:ScreenCommunityCertificate?,requestPermission:Bool) async {
        // A runtime registration has no publisher push grant. Keep its membership separate from legacy device subscriptions.
        guard !scopedPublicRegistration else { return }
        guard UIApplication.shared.applicationState == .active,let own=authorization,own.isCurrent(),let authority=trustedAuthority else { return }
        let epoch=generation
        do {
            let administrator=certificate?.member.admin == true
            let eligible=administrator || own.body.capabilities.contains(.screenView)
            let observation=try await CommunitySafetyNotificationObservation.read(token:{
                if eligible { return try await ScreenPushCenter.shared.commonSafetyDeviceToken(requestPermission:requestPermission) }
                return nil
            },denied:{ await ScreenPushCenter.shared.commonSafetyPermissionDenied() })
            let token=observation.token,denied=observation.permissionDenied
            guard epoch==generation,UIApplication.shared.applicationState == .active,authorization?.body.enrollmentId==own.body.enrollmentId else { return }
            safetyNotificationsDenied=denied
            let enabled=eligible && token != nil && !denied
            let digest=try CommunityMobileControlPolicy.authorizationDigest(own)
            let hex=token?.map { String(format:"%02x",$0) }.joined()
            let subscription:[String:Any]? = enabled ? ["token":hex!,"environment":ScreenPushConfig.environment == .sandbox ? "sandbox" : "production","topic":ScreenPushConfig.topic] : nil
            let binding=SHA256.hash(data:try args([own.body.communityId,own.body.enrollmentId,digest,own.body.keyEpoch,enabled ? [hex!,ScreenPushConfig.environment == .sandbox ? "sandbox" : "production",ScreenPushConfig.topic] as Any : NSNull()])).map { String(format:"%02x",$0) }.joined()
            guard let saved=try store.read() else { return }
            let journal=saved.safetySubscriptionJournal ?? CommunitySafetySubscriptionJournal()
            let signer=try SecureEnclaveTranscriptSigner(dataRepresentation:saved.operationBlob)
            guard ScreenCommunityRequest.base64(signer.publicKey.x963Representation)==own.body.publicKey else { throw ScreenCommunityError.wrongCommunity }
            let explicitNewNegative=requestPermission && denied
            if requestPermission,enabled,journal.desiredBinding==binding,journal.confirmedSequence==journal.sequence {
                safetySubscriptionConfirmed = true
                safetyMessage="Mac 화면 연결 알림이 등록되어 있습니다."
            }
            if journal.desiredBinding != binding || explicitNewNegative {
                // A never-subscribed, unapproved mobile has no watcher to remove and needs no background mutation.
                if !enabled,!explicitNewNegative,journal.desiredBinding==nil,journal.pending.isEmpty {
                    safetyMessage=administrator ? "등록 유지 · 화면 연결·보안·등록 요청 알림은 ‘알림 허용’에서 준비하세요." : eligible ? "Mac 화면 연결 알림을 받으려면 이 기기의 알림을 허용하세요." : CommunityApprovalGuide.notWatcher;return
                }
                let previous=journal.sequence,sequence=try journal.nextSequence
                let request=try CommunityAccessRequest(operation:.safetySubscribe,actor:own.body.enrollmentId,argumentsJSON:args([own.body.communityId,subscription as Any? ?? NSNull(),["sequence":sequence,"policyDigest":digest,"keyEpoch":own.body.keyEpoch]]))
                try store.update { state in
                    var next=state.safetySubscriptionJournal ?? CommunitySafetySubscriptionJournal()
                    try next.reserve(requestId:request.id,binding:binding,expectedPrevious:previous,isRemoval:!enabled);state.safetySubscriptionJournal=next
                }
                let envelope=try await request.signed(by:signer)
                guard epoch==generation,authorization?.body.enrollmentId==own.body.enrollmentId,try store.read()?.safetySubscriptionJournal?.mayDispatch(request.id)==true else {
                    // No dispatch occurred. A newer observed OS state owns the next request.
                    try store.update { $0.safetySubscriptionJournal?.abandonUnsigned(request.id) };return
                }
                try store.update { state in
                    guard state.safetySubscriptionJournal != nil else { throw ScreenCommunityError.wrongRequest }
                    try state.safetySubscriptionJournal?.recordSigned(envelope,requestId:request.id)
                }
                let reply=try await CommunityAccessHTTP(authority:authority).send(envelope,requestId:request.id)
                let receipt=try CommunitySafetySubscription.verify(reply,authority:authority,own:own,requestId:request.id)
                try receipt.validate(expectedEnabled:enabled,policyDigest:digest,keyEpoch:own.body.keyEpoch,revision:own.body.revision)
                try finishSafetySubscription(sequence:sequence)
                guard epoch==generation else { return }
                if try store.read()?.safetySubscriptionJournal?.sequence==sequence {
                    safetySubscriptionConfirmed = enabled
                    safetyMessage=enabled ? "Mac 화면 연결 알림이 등록되었습니다." : "설정 앱 → 알림 → AgentsToZ에서 알림을 허용해 주세요."
                }
            }
            // Unknown mutations are recovered only by their immutable original receipt, never resent under a new ID.
            for pending in try store.read()?.safetySubscriptionJournal?.recoveryCandidates ?? [] {
                guard epoch==generation else { return }
                if pending.envelope==nil {
                    try store.update { state in
                        state.safetySubscriptionJournal?.abandonUnsigned(pending.requestId)
                    };continue // Crash before the signed-envelope write proves no dispatch happened.
                }
                do {
                    guard let original=pending.envelope else { throw ScreenCommunityError.wrongRequest }
                    let recovery=try CommunitySafetySubscriptionRecovery(own:own,original:original)
                    let host=try SecureEnclaveTranscriptSigner(dataRepresentation:account.identityBlob)
                    let reply=try await CommunityAccessHTTP(authority:authority).send(recovery.signed(by:host),requestId:recovery.request.id)
                    let receipt=try CommunitySafetySubscription.recover(reply,authority:authority,own:own,originalRequestId:pending.requestId)
                    try receipt.validate(expectedEnabled:recovery.expectsSubscription)
                    try finishSafetySubscription(sequence:pending.sequence)
                    if try store.read()?.safetySubscriptionJournal?.sequence == pending.sequence { safetySubscriptionConfirmed = recovery.expectsSubscription }
                } catch { if epoch==generation,pending.sequence >= (try store.read()?.safetySubscriptionJournal?.confirmedSequence ?? 0) { safetyMessage="등록 유지 · 공통 알림 구독의 원래 요청 결과를 확인하는 중입니다. 새 요청으로 재전송하지 않습니다." } }
            }
        } catch { if epoch==generation {
            if case ScreenCommunityError.service("SUBSCRIPTION_EVIDENCE_FULL")=error {
                safetyMessage="공통 알림 구독 제거 미확인 · 미확정 요청의 증거 보존공간이 가득 찼습니다. 원본을 보존했으며 새 요청을 보내지 않았습니다."
            } else { safetyMessage="등록 유지 · 공통 알림 구독 결과를 확인하지 못했습니다. " + MobileScreenCommunity.describe(error) }
        } }
    }
    private func finishSafetySubscription(sequence:Int64) throws {
        // Preserve older unknown evidence even after the issuer tombstones its observation sequence.
        try store.update { $0.safetySubscriptionJournal?.committed(through:sequence) }
    }
    func status(_ capability: CommunityCapability) -> String {
        guard authorization?.isCurrent() == true, authorization?.body.capabilities.contains(capability) == true else { return isWaitingForApproval ? "관리 기기 승인 대기" : "등록 필요" }
        return capability == .screenView || capability == .screenControl ? "등록됨 · Screen 연결 준비 필요" : "등록됨 · 커뮤니티 기능에서 현재 Mac의 허용·연결 확인"
    }
}

struct CommunityPhoneInviteSheet: View {
    let invite: CommunityPhoneInvite
    @Environment(\.dismiss) private var dismiss
    @State private var administrator = false
    @State private var busy = false
    @State private var done = false
    @State private var message = ""

    var body: some View {
        NavigationStack {
            TimelineView(.periodic(from: .now, by: 1)) { timeline in
                let approval = ScreenCommunityAuthority.configured.flatMap { try? invite.verify(authority: $0, now: timeline.date) }
                Form {
                    if let approval, !done {
                        Section("이 기기로 하게 되는 것") {
                            ForEach(approval.capabilities, id: \.rawValue) { capability in Text(capability.title) }
                            Text("Mac 화면 연결 알림을 받습니다.")
                            if approval.firstPhoneAdmin {
                                Toggle("관리 기기로 등록", isOn: $administrator).disabled(busy)
                            }
                        }
                        Button("Face ID로 시작") {
                            busy = true; message = ""
                            Task { @MainActor in
                                defer { busy = false }
                                do { try await MobileScreenCommunity.shared.redeemPhoneInvite(invite, administrator: administrator); done = true }
                                catch { message = MobileScreenCommunity.describePhoneInvite(error) }
                            }
                        }.disabled(busy).accessibilityIdentifier("communityPhoneInviteStart")
                    } else if done {
                        Text(MobileScreenCommunity.shared.unified.message)
                        Button("확인") { dismiss() }
                    } else if !busy {
                        Text("QR이 만료됐습니다. 관리 Mac에서 새 QR을 표시해 주세요.")
                    }
                    if busy { ProgressView("등록 중…") }
                    if !message.isEmpty { Text(message).foregroundStyle(.red) }
                }
            }
            .navigationTitle("휴대폰 연결")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("닫기") { dismiss() }.disabled(busy) } }
            .interactiveDismissDisabled(busy)
        }
    }
}

struct ScreenCommunityUnavailableSection: View {
    static let workroomWithoutCommunity = "커뮤니티 없이도 워크룸은 쓸 수 있습니다. 이 창을 닫고 「Mac 화면」의 「QR 스캔」으로 Mac의 연결 QR을 찍으세요. 한 번 연결한 작업 공간은 다음부터 첫 화면에서 바로 열립니다."
    var body: some View {
        if PublicEnrollmentScope.available(in: Bundle.main.infoDictionary ?? [:], bundleID: Bundle.main.bundleIdentifier) {
            Section("개인 작업 공간에서 내 커뮤니티 연결") {
                Text("이 창을 닫고 워크룸을 여세요. 개인 작업 공간에 로그인한 뒤 이미 승인한 Mac을 골라 ‘내 커뮤니티 등록’을 누르세요.")
            }.accessibilityIdentifier("screenCommunityWorkspaceEntry")
        } else {
            Section("이 앱에는 연결할 커뮤니티가 설정되어 있지 않습니다") {
                Text("이 버전에서는 내 커뮤니티를 추가할 수 없습니다.")
                // Names controls this app really has (device lane 2026-12-21: 「‘워크룸’」 and 「작업 기기 연결 · QR 스캔」 are portal labels).
                Text(Self.workroomWithoutCommunity)
            }
            .accessibilityIdentifier("screenCommunityUnavailable")
        }
    }
}

struct ScreenUnifiedEnrollmentView: View {
    var approvalEntry = false
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        if ScreenCommunityAuthority.configured != nil {
            ConfiguredScreenUnifiedEnrollmentView(approvalEntry: approvalEntry)
        } else {
            NavigationStack {
                List {
                    ScreenCommunityUnavailableSection()
                }
                .navigationTitle(approvalEntry ? CommunityApprovalGuide.mobileApprovalAction : "커뮤니티 간편 등록")
                .toolbar { Button("닫기") { dismiss() } }
            }
        }
    }
}

private struct ConfiguredScreenUnifiedEnrollmentView: View {
    let approvalEntry: Bool
    @State private var center = MobileScreenCommunity.shared
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text(center.unified.message).font(.subheadline).foregroundStyle(.secondary)
                    Text("등록은 한 번, 모바일 사용 시작은 생체 인증 한 번입니다. OS 권한과 상대 Mac의 수신 허용은 따로 확인합니다.").font(.caption)
                }
                if center.unified.review == nil, let code = center.unified.registrationCode {
                    Section("이 기기의 등록 코드") {
                        Text(code).font(.title2.monospaced()).accessibilityIdentifier("screenCommunityRegistrationCode")
                        if let expires = center.unified.registrationExpiresAt {
                            Text("코드 만료: " + Date(timeIntervalSince1970: Double(expires) / 1000).formatted(date: .omitted, time: .standard))
                                .font(.caption).accessibilityIdentifier("screenCommunityRegistrationExpiry")
                        }
                        Text("관리 기기에 표시된 코드가 같은지 비교한 뒤 승인하세요. 이름만으로 승인하지 마세요.").font(.caption)
                    }
                }
                Section("관리 역할·승인 요청") {
                    // What the last review or approval press came to. The line at the top is this phone's own standing.
                    if let notice = center.unified.reviewNotice {
                        Text(notice).font(.subheadline).accessibilityIdentifier("screenCommunityReviewNotice")
                    }
                    Text(center.managementStatus)
                    if center.administrator || !approvalEntry {
                        Text(center.unified.pendingStatus).font(.caption).foregroundStyle(.secondary)
                    } else {
                        if let directory = center.directory, directory.isCurrent(at: Date()) {
                            let approvers = directory.members.filter(\.admin).map(\.name)
                            if !approvers.isEmpty { Text("확인된 관리 기기 · " + approvers.joined(separator: ", ")).font(.caption) }
                        }
                        Text(CommunityApprovalGuide.mobileRoleHandoff).font(.caption)
                        if center.unified.authorization != nil, !center.unified.isWaitingForApproval {
                            Button(CommunityApprovalGuide.mobileRoleRequest) { Task { await center.requestUnified(managementOnly: true) } }
                                .disabled(center.unified.busy || center.busy)
                                .accessibilityIdentifier("screenCommunityRequestManagement")
                        }
                    }
                    ForEach(center.unified.pending, id: \.id) { item in
                        Button("\(item.name) · 선택 기능 검토") { Task { await center.loadUnifiedReview(item.id) } }.disabled(center.busy || center.unified.busy)
                    }
                    Button("등록 상태 새로 고침") { Task { await center.refreshUnified() } }.disabled(center.unified.busy)
                }
                if let review = center.unified.review {
                    ScreenCommunityRequestReview(model: center.unified, review: review,
                        working: center.busy, load: { id, choice in await center.loadUnifiedReview(id, choice: choice) },
                        approve: { digest in await center.approveUnified(confirmedDigest: digest) },
                        cancel: { center.cancelUnifiedReview() })
                } else {
                    // Its alert subscription and stop actions act only for the management device (a phone without the role
                    // got 「notWatcher」 text and disabled stops); the sheet's 「새 기기 승인 알림 받기」 is the same call.
                    if center.unified.authorization != nil, center.administrator {
                        Section("화면 연결·보안·등록 요청 알림") {
                            Text(center.unified.safetyMessage).font(.caption)
                            Button(center.unified.safetyNotificationsDenied ? "알림 꺼짐 상태 반영" : "공통 알림 허용·상태 반영") { Task { await center.subscribe() } }.disabled(center.unified.busy)
                            NavigationLink("공통 Mac 상태·원격 중지") { ScreenCommunitySafetyView() }
                        }
                    }
                    if !approvalEntry || center.unified.authorization == nil {
                        featureRegistration
                    }
                    if !approvalEntry, center.unified.authorization != nil {
                        Section("공통 사용 세션") {
                            Text(center.unified.useSession.message).font(.subheadline)
                            if center.unified.useSession.isUsable {
                                Button("사용 잠그기") { Task { await center.unified.useSession.close() } }
                            } else {
                                Button(MobileScreenCommunity.startUseAction) { Task { await center.startUnifiedUse() } }.disabled(center.unified.busy)
                                if let notice = center.useStartNotice, notice != center.unified.message {
                                    Text(notice).font(.caption).foregroundStyle(.secondary).accessibilityIdentifier("screenCommunityUseNotice")
                                }
                            }
                        }
                    }
                }
            }.navigationTitle(approvalEntry ? CommunityApprovalGuide.mobileApprovalAction : "커뮤니티 간편 등록")
                .toolbar { Button("닫기") { center.cancelUnifiedReview(); dismiss() } }
                .task { await center.refresh() }
                .onDisappear { center.cancelUnifiedReview(); center.clearUseStartNotice() }
        }
    }

    private var featureRegistration: some View {
        Section("이 기기에서 사용할 기능") {
            // Everything starts selected; the button returns only once something was turned off.
            if !MobileUnifiedEnrollment.available.allSatisfy({ center.unified.capabilities.contains($0) }) {
                Button("전체 선택") { center.unified.selectAll() }.disabled(center.unified.busy || center.unified.isWaitingForApproval)
            }
            ForEach(MobileUnifiedEnrollment.available, id: \.rawValue) { capability in
                Toggle(isOn: Binding(get: { center.unified.capabilities.contains(capability) }, set: { center.unified.set(capability, selected: $0) })) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(capability.title)
                        Text(center.unified.status(capability)).font(.caption).foregroundStyle(.secondary)
                    }
                }.disabled(center.unified.busy || center.unified.isWaitingForApproval) // the waiting request keeps its features
            }
            Button(CommunityApprovalGuide.requestAction) { Task { await center.requestUnified() } } // one name whether or not a request expired (3921: no 「기기 키」)
                .disabled(center.unified.busy || center.unified.capabilities.isEmpty || center.unified.isWaitingForApproval)
        }
    }
}

/// Explicit native owner actions only. Entering the view neither starts a biometric use episode nor a screen session.
struct ScreenCommunitySafetyView:View {
    private let center=MobileScreenCommunity.shared
    @State private var confirming:SafetyChoice?
    private struct SafetyChoice:Identifiable {
        let id=UUID(),target:CommunityAuthorization,action:CommunitySafetyAction,targetEnrollmentId:String?
    }
    var body:some View {
        List {
            Section {
                Text(center.unified.safetyMessage).font(.callout)
                Text("커뮤니티 Mac의 연결 알림을 받고 현재 화면 연결을 끊을 수 있습니다. 중지 결과는 Mac의 서명으로 확인합니다.").font(.caption)
                Button(CommunityApprovalGuide.commonAlertAction) { Task { await center.subscribe() } }.disabled(center.busy || center.unified.isSafetyBusy)
                Button("현재 Mac 상태 확인") { Task { await center.refreshCommonSafety() } }.disabled(center.unified.isSafetyBusy)
            }
            ForEach(center.unified.safetyTargets,id:\.body.enrollmentId) { target in
                Section(target.body.name) {
                    let remote=center.unified.safetyStates[target.body.enrollmentId]
                    let current=remote.map{$0.expiresAt>Int64(Date().timeIntervalSince1970*1000)} ?? false
                    // No state at all: not read yet, or the read ran out. That is this phone's knowledge, not the Mac being offline.
                    Text(remote == nil || !current ? "상태 확인 필요 · 위 「현재 Mac 상태 확인」을 누르세요." : remote?.state == nil ? "현재 상태 미확인 · 오프라인일 수 있습니다." : (remote?.state?.power == .off ? "화면 수신 꺼짐" : "Mac의 최근 수신 상태 확인됨"))
                    if current,remote?.activationId != nil {
                        if remote?.state?.session != nil {
                            Button("지금 화면 연결 끊기") { confirming = .init(target:target,action:.end,targetEnrollmentId:nil) }
                            if center.administrator,let peer=remote?.state?.session?.controllerEnrollmentId {
                                Button("현재 연결 기기의 이 Mac 공통 화면 접근 차단",role:.destructive) { confirming = .init(target:target,action:.revoke,targetEnrollmentId:peer) }
                            }
                        }
                        if center.administrator {
                            Button("이 Mac 화면 수신 끄기",role:.destructive) { confirming = .init(target:target,action:.turnOff,targetEnrollmentId:nil) }
                        }
                    }
                }.disabled(center.unified.isSafetyBusy)
            }
            if !center.unified.safetyPending.isEmpty {
                Section("원래 요청 결과 확인") {
                    Text("결과가 미확정인 요청은 다시 실행하지 않습니다. 원래 요청의 서명 결과만 조회합니다.").font(.caption)
                    ForEach(center.unified.safetyPending) { record in
                        Button(record.submittedAt.formatted(date:.omitted,time:.shortened) + " · 결과만 확인") { Task { await center.readCommonSafetyResult(record) } }
                            .disabled(center.unified.isSafetyBusy)
                    }
                }
            }
        }.navigationTitle("공통 원격 중지")
            // A signed Mac state is valid for at most 90 seconds and nothing else redraws this screen when it runs out: the
            // stop buttons stayed up and a later press sent nothing. Wake at each expiry and let the model drop the state.
            .task(id:center.unified.nextSafetyExpiry) {
                while !Task.isCancelled,let expiry=center.unified.nextSafetyExpiry {
                    try? await Task.sleep(for:.milliseconds(max(0,expiry-Int64(Date().timeIntervalSince1970*1000))+100))
                    if !Task.isCancelled { center.unified.dropExpiredSafetyStates() }
                }
            }
            .alert(item:$confirming) { choice in
                Alert(title:Text(choice.action == .revoke ? "이 기기의 해당 Mac 공통 화면 접근을 차단할까요?" : "선택한 Mac의 화면 연결을 중지할까요?"),message:Text("전역 커뮤니티 등록·Teams·컴퓨터 유즈 권한·관리 역할은 변경하지 않습니다. 수신을 끄면 해당 Mac에서 직접 다시 켜야 합니다."),primaryButton:.destructive(Text("중지 요청")) { Task { await center.stopCommonSafety(choice.target,action:choice.action,targetEnrollmentId:choice.targetEnrollmentId) } },secondaryButton:.cancel())
            }
    }
}

@MainActor struct ScreenCommunityRequestReview: View {
    let model: MobileUnifiedEnrollment
    let review: CommunityAccessReview
    let working: Bool
    let load: (String, CommunityManagementChoice) async -> Void
    let approve: (String) async -> Void
    let cancel: () -> Void

    var body: some View {
        Section("\(review.plan.name) · 선택한 기능 검토") {
            if model.ownerPolicyRequirement(for: review) == .macOSOwnerPresence {
                Text("macOS 소유자 인증(암호 허용)").font(.headline).accessibilityIdentifier("screenCommunityOwnerPolicy")
                Text("상대 Mac은 Touch ID·Apple Watch 또는 macOS 계정 암호로 본인을 확인합니다. 지문 등록은 필수가 아닙니다. 이 모바일의 사용 인증은 계속 생체 인증입니다.").font(.caption)
                Toggle("상대 Mac의 계정 암호 인증 허용을 확인했습니다", isOn: Binding(get: { model.ownerPolicyIsConfirmed(for: review) }, set: { model.confirmOwnerPolicy(digest: review.digest, confirmed: $0) }))
                    .disabled(model.busy).accessibilityIdentifier("screenCommunityOwnerPolicyConfirmation")
            } else if model.ownerPolicyRequirement(for: review) == .unsupported {
                Text("이 등록의 인증 정책은 지원하지 않아 승인할 수 없습니다.").foregroundStyle(.red)
            }
            ForEach(review.plan.capabilities, id: \.rawValue) { Text($0.title) }
            if review.plan.capabilities.contains(.desktopTrust) {
                Text("등록 Mac의 키와 선택 권한을 지속 신뢰합니다. 그 Mac에서 승인된 프로그램도 선택 범위에서 연결할 수 있으며, 매번 물리 클릭·생체 확인을 증명하는 모드는 아닙니다. 직접 입력 보류와 OS 권한은 유지됩니다.").font(.caption)
            }
            if review.plan.capabilities.contains(.ownerDelegation) {Text("이 모바일의 같은 생체 승인으로 대상 Mac의 최초 입력 보류 해제 위임만 준비합니다. 이후 실제 해제는 현재 다른 승인 Mac에서 요청별 소유자 확인이 필요하며, 대상이 직접 꺼 둔 위임·OS 권한·Screen 켜기는 바꾸지 않습니다.").font(.caption)}
            Text("등록 코드 \(CommunityEnrollmentCode.formatted(digest: review.digest) ?? "확인 불가")").font(.body.monospaced())
            Text(review.management.map { $0.administrator ? "이 모바일에 새 기기 등록 승인·해제 역할도 부여합니다. 전체 기능 선택과 별도의 관리 권한입니다." : "이 모바일의 등록 승인 역할과 알림 구독도 해제합니다." } ?? "선택 기능만 승인합니다. 기존 관리 역할을 보존하며 새 관리자는 자동으로 추가하지 않습니다.").font(.caption)
            if review.plan.kind == .mobile {
                Text("관리 역할 변경은 선택 사항입니다. 변경하면 새 검토의 코드를 다시 확인합니다. OS 권한은 포함되지 않습니다.").font(.caption)
                ForEach(CommunityManagementChoice.allCases, id: \.rawValue) { choice in
                    Button((model.managementChoice == choice ? "✓ " : "") + choice.title) { Task { await load(review.planId, choice) } }.disabled(working || model.busy)
                }
            }
            Toggle("상대 기기의 등록 코드와 같음을 확인했습니다", isOn: Binding(get: { model.confirmation.isConfirmed(for: review) }, set: { model.confirmRegistration(digest: review.digest, confirmed: $0) })).disabled(model.busy)
            Button(review.management == nil ? "한 번 인증하고 선택한 기능 승인" : "한 번 인증하고 기능·관리 역할 승인") { Task { await approve(review.digest) } }.disabled(working || model.busy || !model.confirmation.isConfirmed(for: review) || !model.ownerPolicyIsConfirmed(for: review))
            Button("목록으로") { cancel() }
        }
        .task(id: review.expiresAt) {
            try? await Task.sleep(for: .milliseconds(max(0, review.expiresAt - Int64(Date().timeIntervalSince1970 * 1000)) + 100))
            if !Task.isCancelled { model.expireReview() }
        }
    }
}
