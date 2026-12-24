#if os(macOS)
import Foundation
import ScreenControlCore

/// One community key/account per Viewer installation. It never persists peer rows in the pairwise ledger.
@MainActor
final class ViewerCommunityAccount {
    struct ViewerPhoneInvitePreparation {
        let request: CommunityAccessRequest
        fileprivate let token: String, communityId: String
        fileprivate let epoch: Int
        fileprivate let firstPhoneAdmin: Bool
    }
    private struct PhoneInviteMembership: Equatable {
        let profileID: String, communityID: String, enrollmentID: String
        let keyEpoch: Int64
        init(_ certificate: ScreenCommunityCertificate) {
            profileID = certificate.profileID; communityID = certificate.communityID
            enrollmentID = certificate.member.enrollmentID; keyEpoch = certificate.member.keyEpoch
        }
    }
    private var phoneInviteProbe: (membership: PhoneInviteMembership, started: ContinuousClock.Instant, ready: Bool)?
    private var phoneInviteProbeGeneration = 0
    struct Account: Codable, Sendable {
        let keyBlob: Data
        var displayName: String?
        var enrollment: ScreenCommunityEnrollmentState?
        // Optional for old accounts. This is native provisioning metadata, never proof of biometric approval.
        var biometricCandidate: CommunityBiometricKeyCandidate.Binding? = nil
        var authenticationPolicy: String? = nil
    }
    private let biometricPreparation = ViewerCommunityBiometricPreparation()
    private var biometricCandidate: CommunityBiometricKeyCandidate.Binding?
    private var model: ScreenCommunityEnrollment?
    private(set) var unified: ViewerUnifiedEnrollment?
    private(set) var controlInstall = ViewerControlInstall.notAttempted
    var controlReady: Bool { controlInstall == .installed }
    private var componentGeneration = 0
    init(unifiedStore: ViewerUnifiedStore = ViewerUnifiedStore(), authority: ScreenCommunityAuthority? = ScreenCommunityAuthority.configured) { unified = authority.map { ViewerUnifiedEnrollment(authority: $0, store: unifiedStore) }; unified?.changed = { [weak self] in self?.publish() }; if let known = unified?.knownRegistrationPolicy { registrationKeyPolicy = known }; if authority != nil { message = Self.configuredMessage } }
    var commonTargets: [ViewerTarget] { unified?.targets ?? [] }
    func commonPeer(_ id: String) -> CommunityAuthorization? { unified?.peerAuthorizations[id] }
    var selectedCapabilities: [CommunityCapability] { unified?.selected ?? [] }
    func selectAllFeatures() { unified?.selectAll(); publish() }
    func selectFeature(_ capability: CommunityCapability, selected: Bool) { unified?.set(capability, selected: selected); publish() }
    func featureStatus(_ capability: CommunityCapability) -> String {
        if [.communicate, .teams, .agentSettings, .browser].contains(capability), unified?.authorization?.body.capabilities.contains(capability) == true {
            switch controlInstall {
            case .installed: return "등록됨 · 기기 키 준비됨 · 기능 연결 확인 필요"
            case .refused: return "등록됨 · Control이 받지 않음(연결 꺼짐)"
            case .unreachable: return "등록됨 · AgentsToZ 앱에 닿지 못함"
            case .notAttempted: return "등록됨 · Control 연결 준비 필요"
            }
        }
        return unified?.status(for: capability) ?? "등록 서비스 설정 필요"
    }
    /// The sheet's first line (`ViewerCommunitySummary`). This Mac's own request appears in the queue only on a management device.
    var summary: ViewerCommunitySummary {
        let own = unified?.prepared?.planId
        let pending = certificate?.member.admin == true ? (unified?.pending ?? []) : []
        return .make(.init(registered: certificate != nil || unified?.authorization != nil,
            waitingCode: unified?.registrationCode,
            ownPendingPlanId: own.flatMap { id in pending.contains { $0.planId == id } ? id : nil },
            needsControl: unified?.authorization?.body.controlKey != nil, control: controlInstall,
            otherMacs: unified?.hasEnrollmentPlan == true ? commonTargets.count : targets.count,
            othersPending: pending.filter { $0.planId != own }.count + (certificate?.member.admin == true ? self.pending.count : 0),
            supported: supported, missing: missingFeatures))
    }
    /// The status a finished refresh leaves in 「현재 등록 동작」 and the main window. It names no count of other Macs: a number
    /// written here stays as it was while the list changes (a connection's or a desktop switch's own refresh, a lapsed 90-second
    /// lease), so on 3호 (2026-11-08) the main window listed 1호 while this said 「연결할 다른 Mac 0대」. The one count is the
    /// summary line's, read from the list whenever the sheet draws.
    static func registeredStatus(member: String, community: String) -> String {
        "\(member) 등록 완료 · \(community) · 기기마다 다시 등록하지 않습니다."
    }
    /// Desktop features the current approval leaves out (none before an approval; a waiting request is not counted twice).
    var missingFeatures: [String] {
        guard let granted = unified?.authorization?.body.capabilities, unified?.registrationCode == nil else { return [] }
        return CommunityCapability.allCases.filter { !granted.contains($0) }.map(\.title)
    }
    private var blob: Data?
    private var adminEpoch = 0
    private let reviewLifecycle = CommunityReviewLifecycle()
    private var actionMessageLocked = false
    let registrationFeedback = ViewerRegistrationFeedback()
    var presentationBusy: Bool { busy || registrationFeedback.isRefreshing }
    var requestedName = ""
    /// The name given to this Mac in AgentsToZ, offered before the macOS computer name (presentation only).
    var suggestedName: @MainActor () -> String? = { AgentsToZDeviceName.current() }
    private(set) var registrationKeyPolicy = CommunityOwnerVerificationPolicy.biometric
    private var keyPolicyExplicit = false
    var canChooseKeyPolicy: Bool { !presentationBusy && blob == nil && !biometricPreparation.hasPendingCandidate && unified?.hasEnrollmentPlan != true }
    var canPerformBiometricApproval: Bool { registrationKeyPolicy == .biometric && biometricCandidate?.ownerVerificationPolicy != .macOSOwnerPresence }
    var mayReviewLocalConsent: Bool { unified?.authorization != nil && !configurationChanged }
    var mayOfferScreenLocalConsent: Bool {
        guard let capabilities = unified?.authorization?.body.capabilities else { return false }
        return [.desktopTrust, .receiveView, .receiveControl].allSatisfy(capabilities.contains)
    }
    func selectRegistrationKeyPolicy(_ policy: CommunityOwnerVerificationPolicy) {
        guard canChooseKeyPolicy else { presentRegistrationStatus("기존 기기 키·정책과 원래 등록 요청을 유지합니다. 새 인증 방식으로 바꾸지 않았습니다."); return }
        registrationKeyPolicy = policy; keyPolicyExplicit = true; publish()
    }
    var prepareControlKey: (@MainActor () async throws -> CommunityEnrollmentTransport.ControlCandidate)? = {
        let identity = try await ScreenCommunityHostIdentity.load()
        return try await CommunityEnrollmentTransport.prepareControlKey(profileID: identity.profileID, deviceID: identity.deviceID)
    }

    func applyLocalSetup(_ proof: HumanProof, items: [CommunityLocalConsent.Item], includePhone: Bool = false,
                         presentPhone: @MainActor (CommunityPhoneInvite) throws -> Void = { _ in }) async {
        guard !busy, !configurationChanged, !items.isEmpty, let unified,
              let original = unified.authorization, let blob else { return }
        // The same UI action is the only owner of this review. Preparation itself only reads a signed certificate.
        let phonePreparation: ViewerPhoneInvitePreparation?
        do { phonePreparation = includePhone ? try await preparePhoneInvite() : nil }
        catch {
            if !Task.isCancelled { presentRegistrationStatus("휴대폰 QR을 준비하지 못했습니다. \(Self.describe(error))") }
            return
        }
        guard !busy, !configurationChanged, !Task.isCancelled else { return }
        busy = true; actionMessageLocked = true
        message = "고른 설정의 현재 등록 상태를 확인하는 중…"; publish()
        defer { busy = false; publish() }
        do {
            let identity = try await ScreenCommunityHostIdentity.load()
            try await unified.refresh(identity: identity, legacy: certificate)
            try Task.checkCancellation()
            guard let authorization = unified.authorization, !configurationChanged,
                  try CommunityMobileControlPolicy.authorizationDigest(authorization) == CommunityMobileControlPolicy.authorizationDigest(original) else {
                throw ScreenCommunityError.staleRevision
            }
            let sidecar = items.contains { $0 != .trustedReceive }
            let screen = items.contains(.trustedReceive)
            let preferredId = sidecar ? try await CommunityEnrollmentTransport.beginLocalConsent(authorization) : nil
            let consentId: String
            if screen {
                let result = try await ScreenCommunityCommand(.localConsentBegin, [preferredId.map(ScreenCommunityValue.string) ?? .null]).call()
                guard result.values.count == 2, let id = result.values[0].string, preferredId == nil || preferredId == id else {
                    throw ScreenCommunityError.malformed
                }
                consentId = id
            } else {
                guard let preferredId else { throw ScreenCommunityError.malformed }
                consentId = preferredId
            }
            let now = Int64(Date().timeIntervalSince1970 * 1000)
            let binding = try CommunityLocalConsent.binding(for: authorization, earliestIssuedAt: now, now: now)
            let body = CommunityLocalConsent.Body(consentId: consentId, communityId: binding.communityId, profileId: binding.profileId,
                deviceId: binding.deviceId, planDigest: binding.planDigest, keyEpoch: binding.keyEpoch, items: items, issuedAt: now)
            try Task.checkCancellation()
            let receipt: CommunityLocalConsent.Envelope
            let signedInvite: ScreenCommunityEnvelope?
            if let phonePreparation {
                let proofs = try await FaceIDApprovedSigner.approveLocalSetupWithPhone(dataRepresentation: blob, body: body,
                    phoneInvite: phonePreparation.request, authorization: authorization)
                receipt = proofs.receipt; signedInvite = proofs.invite
            } else {
                let signer = try await FaceIDApprovedSigner.approve(dataRepresentation: blob, reason: "이 Mac에서 선택한 AgentsToZ 설정을 승인합니다",
                    authentication: authorization.body.authenticationPolicy == CommunityOwnerVerificationPolicy.macOSOwnerPresence.rawValue ? .deviceOwner : .biometricsOnly)
                guard ScreenCommunityRequest.base64(signer.publicKey.x963Representation) == binding.biometricPublicKey else { throw ScreenCommunityError.wrongCommunity }
                receipt = try await CommunityLocalConsent.sign(body, using: signer)
                signedInvite = nil
            }
            guard !configurationChanged, let current = unified.authorization,
                  try CommunityMobileControlPolicy.authorizationDigest(current) == CommunityMobileControlPolicy.authorizationDigest(authorization) else {
                throw ScreenCommunityError.staleRevision
            }
            var outcomes: [String] = []
            if let phonePreparation, let signedInvite {
                do {
                    let invite = try await submitPhoneInvite(phonePreparation, signed: signedInvite)
                    try Task.checkCancellation()
                    try presentPhone(invite)
                    outcomes.append("휴대폰 연결 QR 표시")
                } catch {
                    outcomes.append("휴대폰 연결 QR을 확인하지 못했습니다.")
                }
            }
            try Task.checkCancellation()
            if screen {
                do {
                    let payload = ScreenCommunityRequest.base64(try JSONEncoder().encode(receipt))
                    let result = try await ScreenCommunityCommand(.localConsentApply, [.string(payload)]).call()
                    guard let status = result.values.first?.string, ["saved", "already-consumed"].contains(status) else {
                        throw ScreenCommunityError.malformed
                    }
                    outcomes.append("이 Mac 화면 수신 동의 확인")
                } catch {
                    outcomes.append("이 Mac 화면 수신 결과를 확인하지 못했습니다. Screen에서 상태를 확인해 주세요.")
                }
            }
            if sidecar, !configurationChanged, !Task.isCancelled {
                do {
                    let result = try await CommunityEnrollmentTransport.applyLocalConsent(receipt, authorization)
                    outcomes.append(contentsOf: items.filter { $0 != .trustedReceive }.map { item in
                        let key = item == .englishTranslation ? CommunityLocalConsent.Item.instructions.rawValue : item.rawValue
                        return "\(ViewerLocalSetup.title(item)) · \(ViewerLocalSetup.result(result[key]))"
                    })
                } catch {
                    outcomes.append("공유 AI 설정 결과를 확인하지 못했습니다. AgentsToZ 앱에서 상태를 확인해 주세요.")
                }
            }
            presentRegistrationStatus(outcomes.joined(separator: "\n"))
        } catch {
            if !Task.isCancelled { presentRegistrationStatus("선택한 설정을 확인하지 못했습니다. \(Self.describe(error))") }
        }
    }
    /// The authority this account was made with (the build's own by default), so a test can draw the configured screen.
    var supported: Bool { unified != nil }
    func cancelAdministratorAction() { reviewLifecycle.cancel(); adminEpoch &+= 1; unified?.dismissReview();ownerRecovery?.cancel() }
    let ownerRecovery:ViewerOwnerRecovery?=ScreenCommunityAuthority.configured.map{ViewerOwnerRecovery(authority:$0)}
    func confirmUnifiedRegistration(digest: String, confirmed: Bool) { unified?.confirmRegistration(digest: digest, confirmed: confirmed); publish() }
    func refreshRegistration() async {
        guard !busy else { return }
        cancelAdministratorAction()
        await registrationFeedback.refresh(observe: { [self] in await refresh() }, present: { [self] text in
            actionMessageLocked = false; presentRegistrationStatus(text)
        })
    }
    private var polling: Task<Void, Never>?
    private var expiry: Task<Void, Never>?
    private let backend = KeychainTargets(account: "community-account-v1")
    private let routesBackend = KeychainTargets(account: "community-routes-v1")
    private(set) var targets: [ViewerTarget] = []
    private(set) var certificate: ScreenCommunityCertificate?
    private(set) var directory: ScreenCommunityDirectory?
    /// Revision 6: who joined by themselves this week (read with the operation key, at most once a minute).
    private(set) var joinNotices: CommunityJoinNotices?
    private var joinNoticesReadAt: Date?
    private(set) var removing: ScreenCommunityMember?
    private(set) var message = ScreenCommunityAuthority.configured == nil ? ViewerCommunityAccount.unconfiguredMessage() : ViewerCommunityAccount.configuredMessage {
        // Once the configuration moved (B7) that line stays until the Viewer is reopened; a sealed Viewer never sets it.
        didSet { if configurationChanged, message != Self.configurationChangedMessage { message = Self.configurationChangedMessage } }
    }
    /// B7: this Mac's community configuration moved while a runtime-marked Viewer ran (ViewerCommunityTrustLaunch).
    private(set) var configurationChanged = false
    static let configurationChangedMessage = "이 Mac의 커뮤니티 연결이 바뀌었습니다. Viewer를 다시 열어 주세요."
    /// Polling and the request watch stop and the person is asked to reopen the Viewer; nothing reconnects by itself.
    func communityConfigurationChanged() {
        configurationChanged = true
        stop()
        actionMessageLocked = true; message = Self.configurationChangedMessage; publish()
    }
    private static let configuredMessage = "커뮤니티에 기기를 한 번 등록하면 등록된 Mac들이 함께 표시됩니다."
    /// Today's line for a build without a community (a sealed build without its seal, an unmarked one).
    static let notDeployedMessage = "커뮤니티 등록 서비스의 배포 설정을 준비 중입니다. 기존 직접 등록은 계속 사용할 수 있습니다."
    /// Phase 1 C7: a runtime-marked Viewer whose Mac has not confirmed its own community yet, worded for the Viewer: the
    /// helpdesk step once, Screen's own confirmation, then a reopen (the Viewer pins only at launch, by asking Screen).
    static let notConnectedMessage = "이 Mac은 아직 내 커뮤니티에 연결되지 않았습니다. 헬프데스크 →「내 커뮤니티 만들기·연결」을 한 번 하고 Screen에서 「내 커뮤니티 연결 확인」을 누른 뒤 Viewer를 다시 여세요. 기존 직접 등록은 계속 사용할 수 있습니다."
    /// Which unconfigured line: only the bundle's own marker decides (an Info.plist read, never the keychain).
    static func unconfiguredMessage(info: [String: Any] = Bundle.main.infoDictionary ?? [:]) -> String {
        ScreenCommunityTrustAnchor.mode(info: info) == .runtime ? notConnectedMessage : notDeployedMessage
    }
    private(set) var review: ScreenCommunityReview?
    private(set) var pending: [(id: String, name: String, platform: String)] = []
    private(set) var busy = false { didSet { if busy { registrationFeedback.invalidateQuery() } } }
    var changed: () -> Void = {}
    var sheetChanged: () -> Void = {}
    private func publish() { changed(); sheetChanged() }
    /// Presentation only; a status label is never an enrollment or authorization result.
    func presentRegistrationStatus(_ text: String) { message = text; publish() }
    func inputRefused(_ reason: ScreenInputRefusal) {
        registrationFeedback.invalidateQuery()
        actionMessageLocked = true
        message = "인증을 시작하지 않았습니다. 이 Mac의 실제 입력을 확인하지 못했습니다(\(reason.rawValue)). 이 Mac의 마우스·트랙패드로 버튼을 누르거나, 버튼에 키보드 초점을 두고 Space를 눌러 주세요."
        publish()
    }

    func resume() {
        guard polling == nil, ScreenCommunityAuthority.configured != nil,
              let data = try? backend.read(), let saved = try? JSONDecoder().decode(Account.self, from: data),
              (saved.enrollment?.automaticRefreshInterval() != nil || unified?.hasEnrollmentPlan == true) else { return }
        polling = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                if !self.presentationBusy { await self.refresh() }
                guard let model = self.model else { self.polling = nil; return }
                let interval = (await model.snapshot()).automaticRefreshInterval() ?? (self.unified?.isWaitingForApproval == true ? 3 : nil)
                guard let interval else { self.polling = nil; return }
                try? await Task.sleep(for: .seconds(interval))
            }
        }
    }
    func stop() { polling?.cancel(); polling = nil; expiry?.cancel(); requestWatch?.cancel(); requestWatch = nil }

    // MARK: Registration requests on a management Mac (CommunityApprovalGuide, 2026-11-08)
    // A phone's request reached 3호 but showed only inside the community sheet, so it waited unseen until it expired.
    // While the Viewer runs (Screen keeps it open in the background), a management Mac reads its queue once a minute.
    // Each new request is announced once, and the main window shows them. This only reads and tells: approving still
    // takes the sheet's HumanButton and Touch ID.
    private var requestWatch: Task<Void, Never>?
    private var announcer = CommunityRequestAnnouncer()
    /// Set by the app to bounce the Dock icon once per new request. Left empty in tests.
    var announceRequests: @MainActor ([CommunityRequestNotice]) -> Void = { _ in }
    static let requestWatchInterval: Duration = .seconds(60)
    /// What a person at this management Mac can approve now. This Mac's own request has its own button in the sheet.
    var waitingRequests: [CommunityRequestNotice] {
        guard certificate?.member.admin == true else { return [] }
        let own = unified?.prepared?.planId
        return (unified?.pending ?? []).filter { $0.planId != own }.map { CommunityRequestNotice(planId: $0.planId, name: $0.name) }
            + pending.map { CommunityRequestNotice(planId: $0.id, name: $0.name) }
    }
    func watchRegistrationRequests() {
        guard requestWatch == nil, ScreenCommunityAuthority.configured != nil else { return }
        requestWatch = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                if self.certificate == nil {
                    // Learn this Mac's role first. A Viewer with no community account has nothing to watch.
                    if !self.presentationBusy, case .noLocalAccount = await self.refresh() { break }
                } else if self.certificate?.member.admin == true {
                    if !self.presentationBusy { await self.pollRegistrationRequests() }
                } else { break }
                self.noteWaitingRequests()
                try? await Task.sleep(for: self.certificate == nil ? .seconds(300) : Self.requestWatchInterval)
            }
            self?.requestWatch = nil
        }
    }
    private func pollRegistrationRequests() async {
        guard let certificate, certificate.member.admin, let unified else { return }
        do { try await unified.pollPending(identity: try await ScreenCommunityHostIdentity.load(), legacy: certificate) }
        catch { /* The sheet's queue line already says the lookup failed; the next minute tries again. */ }
        publish()
    }
    /// Tells the person once about each request that is new since the last look.
    func noteWaitingRequests() {
        let fresh = announcer.fresh(waitingRequests)
        if !fresh.isEmpty { announceRequests(fresh) }
    }
    private func prepare(create: Bool, makeFreshBiometric: (@MainActor (CommunityBiometricKeyCandidate.Context) async throws -> CommunityBiometricKeyCandidate.Material)? = nil) async throws -> ScreenCommunityEnrollment? {
        if let model { return model }
        guard let authority = ScreenCommunityAuthority.configured else { throw ScreenCommunityError.notConfigured }
        if !create, !biometricPreparation.hasPendingCandidate {
            do { if try backend.read() == nil { return nil } }
            catch { throw CommunityBiometricPreparationError(stage: .accountRead, underlying: error) }
        }
        let identity = try await ScreenCommunityHostIdentity.load()
        guard identity.profileID == authority.profileID else { throw ScreenCommunityError.wrongCommunity }
        let chosen = requestedName.trimmingCharacters(in: .whitespacesAndNewlines)
        let name = chosen.isEmpty ? (suggestedName() ?? identity.name) : chosen
        guard RegistrationInvite.isShowableName(name) else { throw ScreenCommunityError.malformed }
        let context = CommunityBiometricKeyCandidate.Context(profileId: identity.profileID, deviceId: identity.deviceID,
                                                             hostPublicKey: identity.publicKey.x963Representation)
        guard let account = try await biometricPreparation.prepare(backend: backend, context: context,
            boundViewerKey: identity.boundViewerKey, name: name, create: create,
            policy: create && keyPolicyExplicit ? registrationKeyPolicy : unified?.knownRegistrationPolicy,
            makeFreshBiometric: makeFreshBiometric), let candidate = account.biometricCandidate else { return nil }
        guard let keyPolicy = candidate.ownerVerificationPolicy else { throw CommunityBiometricPreparationError.invalid(.publicBindingValidate) }
        registrationKeyPolicy = keyPolicy; keyPolicyExplicit = false
        let publicKey = try candidate.checkedPublicKey(blob: account.keyBlob, context: context, boundViewerKey: identity.boundViewerKey)
        _ = try await ScreenCommunityCommand(.bind, [.string(ScreenCommunityRequest.base64(publicKey))]).call()
        let backend = backend, keyBlob = account.keyBlob, displayName = account.displayName ?? identity.name
        let model = try ScreenCommunityEnrollment(authority: authority,
            device: ScreenCommunityDevice(id: identity.deviceID, name: displayName, platform: "mac", grant: .control),
            identity: identity.signer, viewerKey: publicKey, state: account.enrollment,
            save: { try backend.write(JSONEncoder().encode(Account(keyBlob: keyBlob, displayName: displayName, enrollment: $0, biometricCandidate: candidate, authenticationPolicy: candidate.authenticationPolicy))) })
        self.model = model; blob = keyBlob; biometricCandidate = candidate; return model
    }
    /// A single intent covers the exact selected feature set; staging itself grants no authority.
    func requestUnifiedMembership(_ proof: HumanProof) async {
        guard !busy else { return }; busy = true; actionMessageLocked = false
        let attempt = registrationFeedback.beginAttempt()
        message = "이 Mac의 등록 요청을 준비하는 중…"; publish()
        defer { busy = false; publish() }
        do {
            var fresh: CommunityBiometricKeyCandidate.AutoJoinCandidate?
            guard try await prepare(create: true, makeFreshBiometric: { context in
                let candidate = try await CommunityBiometricKeyCandidate.makeForAutoJoin(context: context)
                fresh = candidate
                return candidate.material
            }) != nil, let blob, let unified else { throw ScreenCommunityError.service("REGISTRATION_PREPARATION_UNAVAILABLE") }
            let identity = try await ScreenCommunityHostIdentity.load()
            let context = CommunityBiometricKeyCandidate.Context(profileId: identity.profileID, deviceId: identity.deviceID,
                                                                 hostPublicKey: identity.publicKey.x963Representation)
            guard let biometricCandidate else { throw CommunityBiometricPreparationError.invalid(.publicBindingValidate) }
            let biometricKey = try biometricCandidate.checkedPublicKey(blob: blob, context: context, boundViewerKey: identity.boundViewerKey)
            let saved = try backend.read().map { try JSONDecoder().decode(Account.self, from: $0) }
            let controlKey: Data?, agentDeviceId: String?
            var verifiedControlCandidate:CommunityEnrollmentTransport.ControlCandidate?
            if unified.selected.contains(where: { $0 == .communicate || $0 == .teams || $0 == .agentSettings || $0 == .browser }) {
                guard let prepareControlKey else { throw ScreenCommunityError.service("CONTROL_KEY_NOT_READY") }
                do { let candidate = try await prepareControlKey();verifiedControlCandidate=candidate;controlKey = candidate.publicKey; agentDeviceId = candidate.agentDeviceId }
                catch { throw ScreenCommunityError.service("CONTROL_KEY_NOT_READY") }
            } else { controlKey = nil; agentDeviceId = nil }
            let outcome = try await unified.request(identity: identity, biometricKey: biometricKey, name: saved?.displayName ?? identity.name, controlKey: controlKey, agentDeviceId: agentDeviceId,controlCandidate:verifiedControlCandidate, authenticationPolicy:biometricCandidate.authenticationPolicy,
                autoJoin: Self.autoJoin(blob: blob, fresh: fresh))
            if registrationFeedback.isCurrent(attempt) {
                registrationFeedback.finishAttempt(attempt, failure: nil)
                message = Self.registrationCopy(outcome, fallback: unified.autoJoinFallback)
            }
            resume()
        } catch {
            if registrationFeedback.isCurrent(attempt) {
                actionMessageLocked = true; message = Self.describe(error)
                registrationFeedback.finishAttempt(attempt, failure: message)
            }
        }
    }
    /// Revision 6: the signed main app issues the one-use ticket; this Mac's own key approval (Touch ID, or the Mac password
    /// for an owner-presence key) is the owner's consent. Nothing here can approve another device.
    static func autoJoin(blob: Data, fresh: CommunityBiometricKeyCandidate.AutoJoinCandidate? = nil) -> ViewerAutoJoin {
        var join = ViewerAutoJoin(ticket: { profile, device, digest in try await CommunityEnrollmentTransport.joinTicket(profileID: profile, deviceID: device, digest: digest) },
            approve: { policy in try await FaceIDApprovedSigner.approve(dataRepresentation: blob, reason: "이 Mac을 AgentsToZ 커뮤니티에 바로 등록합니다",
                authentication: policy == .macOSOwnerPresence ? .deviceOwner : .biometricsOnly) })
        if let fresh { join.prepareFresh = { plan, ticket in try await fresh.prepare(plan: plan, ticketId: ticket) } }
        return join
    }
    static func registrationCopy(_ outcome: ViewerRegistrationOutcome, fallback: String?) -> String {
        switch outcome {
        case .joinedByItself: return "이 Mac이 커뮤니티에 들어왔습니다. 다른 기기와 휴대폰에 알림이 가며, 모르는 기기라면 그쪽에서 바로 해제할 수 있습니다."
        case .alreadyRegistered: return "등록 상태를 확인했습니다. 새 요청은 보내지 않았습니다."
        case .awaitingApproval:
            let reason = ViewerRegistrationOutcome.fallbackCopy(fallback).map { "\($0) 관리 기기 승인을 요청했습니다. " } ?? "선택한 기능을 한 번에 등록 요청했습니다. "
            return reason + "관리 기기에서 선택 목록을 확인하고 한 번 승인해 주세요."
        }
    }
    func loadUnifiedReview(_ id: String, choice: CommunityManagementChoice = .unchanged) async {
        guard !busy, let certificate, certificate.member.admin, let unified else { return }
        busy = true; publish(); defer { busy = false; publish() }
        do {
            guard let model else { throw ScreenCommunityError.service("NOT_ENROLLED") }
            let (current, identity) = try await reviewLifecycle.prepare {
                let current = try await model.refreshSelfCertificate()
                let identity = try await ScreenCommunityHostIdentity.load()
                return (current, identity)
            }
            guard identity.profileID == current.profileID, identity.deviceID == current.member.deviceID,
                  identity.publicKey.x963Representation == current.member.hostKey, identity.boundViewerKey == current.member.viewerKey,
                  current.communityID == certificate.communityID, current.member.enrollmentID == certificate.member.enrollmentID,
                  current.member.hostKey == certificate.member.hostKey, current.member.viewerKey == certificate.member.viewerKey,
                  current.member.keyEpoch == certificate.member.keyEpoch else { throw ScreenCommunityError.service("REVIEW_CONTEXT_CHANGED") }
            self.certificate = current
            try await unified.loadReview(id, identity: identity, legacy: current, choice: choice,
                members: directory?.members.map(CommunityEnrollmentComparison.Member.init))
        }
        catch { message = Self.describe(error) }
    }
    func reloadExpiredUnifiedReview(_ expected: ViewerEnrollmentReviewPresentation.Expired) async {
        guard let unified, unified.expiredReview == expected,
              expected.requestExpiresAt > Int64(Date().timeIntervalSince1970 * 1000),
              unified.pending.contains(where: { $0.planId == expected.planId && $0.expiresAt == expected.requestExpiresAt }) else { return }
        await loadUnifiedReview(expected.planId, choice: expected.choice)
    }
    func approveUnified(_ proof: HumanProof, confirmedDigest: String) async {
        guard !busy, let certificate, let blob, let unified, let review = unified.review,
              confirmedDigest == review.digest, unified.approvalReady(for: review) else { return }
        busy = true; publish(); defer { busy = false; publish() }
        adminEpoch &+= 1; let epoch = adminEpoch
        do {
            guard !unified.hasPendingMutation else { throw ScreenCommunityError.service("RECOVER_EXISTING_REQUEST") }
            guard canPerformBiometricApproval else { throw ScreenCommunityError.service("BIOMETRIC_ADMINISTRATOR_REQUIRED") }
            let signer = try await FaceIDApprovedSigner.approve(dataRepresentation: blob, reason: "‘\(review.plan.name)’의 선택 기능과 \(unified.managementChoice.title)을 함께 확인합니다")
            guard epoch == adminEpoch, unified.review?.digest == confirmedDigest, unified.approvalReady(for: review), !Task.isCancelled else { return }
            try await unified.approve(signer: signer, legacy: certificate, confirmedDigest: confirmedDigest)
            message = "선택한 기능 등록을 승인했습니다. 각 기기의 OS 권한과 기능 준비 상태를 확인하세요."
            await refresh()
        } catch { actionMessageLocked = true; message = Self.describe(error) }
    }
    func dismissUnifiedReview() { cancelAdministratorAction(); unified?.dismissReview(); publish() }
    func currentAuthorization() async throws -> CommunityAuthorization {
        guard let unified, let model = try await prepare(create: false) else { throw ScreenCommunityError.notConfigured }
        guard (await model.snapshot()).locallyLeft != true else { throw ScreenCommunityError.service("LOCALLY_LEFT") }
        let identity = try await ScreenCommunityHostIdentity.load()
        for attempt in 0...5 {
            do {
                try await unified.refresh(identity: identity, legacy: certificate)
                break
            } catch ScreenCommunityError.service("BUSY") where attempt < 5 {
                // A periodic membership read can already be using the coordinator.
                // Wait for that read without starting another connection or prompting for consent.
                try await Task.sleep(for: .milliseconds(200))
            }
        }
        guard (await model.snapshot()).locallyLeft != true else {
            unified.endLocally(); _ = try? await ScreenCommunityCommand(.withdraw).call()
            throw ScreenCommunityError.service("LOCALLY_LEFT")
        }
        await syncNativeComponents()
        guard let grant = unified.authorization, grant.isCurrent() else { throw ScreenCommunityError.service("NOT_ENROLLED") }
        return grant
    }
    func operationSigner(for capability: CommunityCapability) async throws -> any TranscriptSigner {
        _ = try await currentAuthorization()
        guard let unified else { throw ScreenCommunityError.notConfigured }
        return try unified.operationSigner(for: capability)
    }
    func accessDirectory() async throws -> [CommunityAuthorization] {
        _ = try await currentAuthorization()
        guard let unified else { throw ScreenCommunityError.notConfigured }
        return try await unified.accessDirectory()
    }
    /// Installing the separately signed component lease is independent of legacy discovery/Screen power.
    private func syncNativeComponents() async {
        controlInstall = .notAttempted; let epoch = componentGeneration
        guard let unified, let authorization = unified.authorization, authorization.body.controlKey != nil else { return }
        do {
            try await CommunityEnrollmentTransport.installControlAuthorization(authorization, authority: unified.authority)
            guard epoch == componentGeneration else { try? await CommunityEnrollmentTransport.disableControlAccess(); return }
            controlInstall = .installed
        } catch { controlInstall = ViewerControlInstall.failure(error) } // Said in the sheet's first line, not swallowed.
    }
    func screenRelayTicket(connectionID: String) async throws -> CommunityRelayTicket {
        let own = try await currentAuthorization()
        guard let unified else { throw ScreenCommunityError.notConfigured }
        let signer = try unified.operationSigner(for: .screenView)
        let request = try CommunityAccessRequest(operation: .relayTicket, actor: own.body.enrollmentId,
            argumentsJSON: JSONSerialization.data(withJSONObject: [own.body.communityId, "screen", connectionID, "client", NSNull()]))
        let reply = try await CommunityAccessHTTP(authority: unified.authority).send(request.signed(by: signer), requestId: request.id)
        return try reply.relayTicket(for: own, connectionId: connectionID, purpose: .screen, role: .client)
    }
    func requestMembership() async {
        guard canPerformBiometricApproval else { presentRegistrationStatus("macOS 소유자 인증 기기는 선택 기능 일괄 등록을 사용해 주세요. 기존 생체 등록 경로로 전송하지 않았습니다."); return }
        guard !busy else { return }; busy = true; actionMessageLocked = false; message = "이 Mac의 등록 요청을 준비하는 중…"; publish()
        defer { busy = false; publish() }
        do {
            guard let model = try await prepare(create: true) else { return }
            guard canPerformBiometricApproval else { throw ScreenCommunityError.service("OWNER_POLICY_REQUIRES_UNIFIED_REGISTRATION") }
            let state = await model.snapshot()
            if state.submittedID != nil { try await model.recover() }
            else { try await model.join(communityID: model.discover()) }
            message = "등록 요청을 보냈습니다. 기존 관리 기기의 모바일 알림 또는 커뮤니티 기기 목록에서 승인해 주세요."
            resume()
        } catch { actionMessageLocked = true; message = Self.describe(error) }
    }
    func refreshOwnerRecovery()async {
        guard let ownerRecovery,let unified,let own=unified.authorization else {return}
        ownerRecovery.changed={ [weak self] in self?.publish() }
        do {let identity=try await ScreenCommunityHostIdentity.load();await ownerRecovery.refresh(own:own,peers:Array(unified.peerAuthorizations.values),operation:try? unified.ownerOperationSigner(),host:identity.signer)}
        catch {ownerRecovery.failed("원래 위임 상태 조회가 필요합니다. 새 승인을 자동으로 보내지 않습니다.")}
    }
    private func ownerBiometricSigner(_ reason:String,expected:CommunityAuthorization)async throws->any TranscriptSigner {
        guard let blob else {throw ScreenCommunityError.service("DEVICE_KEY_MISSING")}
        guard canPerformBiometricApproval else {throw ScreenCommunityError.service("BIOMETRIC_APPROVAL_REQUIRED")}
        let signer=try await FaceIDApprovedSigner.approve(dataRepresentation:blob,reason:reason)
        let fresh=try await currentAuthorization()
        guard try CommunityMobileControlPolicy.authorizationDigest(fresh)==CommunityMobileControlPolicy.authorizationDigest(expected),ScreenCommunityRequest.base64(signer.publicKey.x963Representation)==fresh.body.biometricPublicKey else {throw ScreenCommunityError.staleRevision}
        return signer
    }
    func requestInputRecovery(_ targetId:String, whileCurrent: @MainActor () -> Bool = { true })async {
        guard canPerformBiometricApproval else { ownerRecovery?.failed("다른 Mac의 요청별 생체 승인은 기존 생체 승인 기기에서 사용하세요. 새 요청을 보내지 않았습니다."); publish(); return }
        guard whileCurrent(),!busy,let ownerRecovery,let unified else {return}
        do {
            let own=try await currentAuthorization()
            guard let target=unified.peerAuthorizations.values.first(where:{$0.body.enrollmentId==targetId}) else {throw ScreenCommunityError.expired}
            await ownerRecovery.request(target:target,own:own,signer:try unified.ownerOperationSigner(),whileCurrent:whileCurrent)
        } catch {ownerRecovery.failed("대상 Mac·현재 기기 신뢰를 확인하지 못했습니다. 원래 요청은 보존합니다.")}
        publish()
    }
    func enableInputDelegation()async {
        guard !busy,let ownerRecovery else {return}
        do {
            let own=try await currentAuthorization();await refreshOwnerRecovery()
            await ownerRecovery.enable(own:own,biometric:{ [weak self] reason in guard let self else {throw ScreenCommunityError.expired};return try await self.ownerBiometricSigner(reason,expected:own) })
        } catch {ownerRecovery.failed("위임 설정을 시작하지 못했습니다. 이 Mac에서 등록한 생체 키를 확인해 주세요.")}
        publish()
    }
    func approveInputRecovery(_ id:String, whileCurrent: @MainActor () -> Bool = { true })async {
        guard whileCurrent(),!busy,let ownerRecovery,let selected=ownerRecovery.records.first(where:{$0.body.requestId==id}) else {return}
        do {
            let own=try await currentAuthorization();await refreshOwnerRecovery()
            guard whileCurrent(),ownerRecovery.records.contains(where:{$0.reviewBinding==selected.reviewBinding}) else {throw ScreenCommunityError.staleRevision}
            await ownerRecovery.approve(selected,own:own,biometric:{ [weak self] reason in guard let self else {throw ScreenCommunityError.expired};return try await self.ownerBiometricSigner(reason,expected:own) },whileCurrent:whileCurrent)
        } catch {ownerRecovery.failed("검토할 요청·권한이 바뀌었습니다. 최신 대상과 범위를 다시 확인해 주세요.")}
        publish()
    }
    func disableInputDelegation()async {
        ownerRecovery?.cancel()
        do {_ = try await ScreenCommunityCommand(.ownerDelegationDisable).call();ownerRecovery?.failed("이 Mac의 입력 보류 해제 위임을 껐습니다. 이미 열린 화면·OS 권한은 바꾸지 않았습니다.")}
        catch {ownerRecovery?.failed("이 실행의 위임 승인은 차단합니다. 지속 저장·서버 해제 결과는 조회가 필요합니다.")}
        await refreshOwnerRecovery();publish()
    }

    /// Root provisioning asks for a fresh local biometric approval; never invoked by polling or discovery.
    func createCommunity(_ proof: HumanProof) async {
        guard canPerformBiometricApproval else { presentRegistrationStatus("이 인증 방식은 기존 관리 기기의 승인을 받는 새 Mac 등록용입니다. 첫 관리자 만들기는 기존 생체 인증 방식이 필요합니다."); return }
        guard !busy else { return }; busy = true; actionMessageLocked = false; message = "관리 Mac 등록을 준비하는 중…"; publish()
        let attempt = registrationFeedback.beginAttempt()
        defer { busy = false; publish() }
        adminEpoch &+= 1; let epoch = adminEpoch
        do {
            guard let model = try await prepare(create: true), let blob else { throw ScreenCommunityError.service("REGISTRATION_PREPARATION_UNAVAILABLE") }
            guard canPerformBiometricApproval else { throw ScreenCommunityError.service("BIOMETRIC_ADMINISTRATOR_REQUIRED") }
            let existing = await model.snapshot()
            if existing.submittedID != nil || existing.certificate != nil {
                message = "이전 등록 요청의 결과를 확인하는 중…"; publish()
                try await model.recover(); await refresh(); resume(); return
            }
            message = "이 Mac의 기기 키를 Touch ID 또는 Apple Watch로 인증하는 중…"; publish()
            let signer = try await FaceIDApprovedSigner.approve(dataRepresentation: blob, reason: "이 Mac을 AgentsToZ 커뮤니티 관리 기기로 등록합니다")
            guard adminEpoch == epoch, !Task.isCancelled else { return }
            try await model.createCommunity(name: "내 AgentsToZ 커뮤니티", approvedSigner: signer)
            await refresh(); resume()
        } catch {
            if registrationFeedback.isCurrent(attempt) {
                actionMessageLocked = true; message = Self.describe(error)
                registrationFeedback.finishAttempt(attempt, failure: message)
            }
        }
    }
    @discardableResult
    func refresh() async -> ViewerRegistrationFeedback.Observation {
        let observation = registrationFeedback.token
        defer { resume(); publish() }
        do {
            guard let model = try await prepare(create: false), let blob else { return .noLocalAccount }
            let identity = try await ScreenCommunityHostIdentity.load()
            let original = await model.snapshot()
            if original.uncertainMutation { try await model.recover() }
            do { certificate = try await model.refreshSelfCertificate() }
            catch ScreenCommunityError.service(let code) where ["NOT_ENROLLED", "COMMUNITY_NOT_READY"].contains(code) { certificate = nil }
            unified?.validateReviewContext(certificate: certificate)
            if let recovered = try? await model.certificate() { certificate = recovered }
            do { try await unified?.refresh(identity: identity, legacy: certificate) }
            catch { if unified?.prepared != nil || unified?.hasPendingMutation == true { throw error } }
            guard (await model.snapshot()).locallyLeft != true else {
                unified?.endLocally(); _ = try? await ScreenCommunityCommand(.withdraw).call()
                throw ScreenCommunityError.service("LOCALLY_LEFT")
            }
            await syncNativeComponents()
            await refreshOwnerRecovery()
            await refreshJoinNotices()
            let snapshot = await model.snapshot()
            if (try? await model.certificate()) == nil { certificate = try await model.refreshSelfCertificate() }
            if snapshot.uncertainMutation { try await model.recover() }
            let directory = try await model.directory(prepareHost: { certificate in
                _ = try await ScreenCommunityCommand(.commit, certificate: certificate.envelope).call()
            }), certificate = try await model.certificate()
            let signer = try SecureEnclaveTranscriptSigner(dataRepresentation: blob)
            let preferences = try routePreferences()
            let targets = try directory.viewerTargets(controllerKeyBlob: blob, controllerPublicKey: signer.publicKey).map {
                try preferences.applying(to: $0, communityID: directory.communityID)
            }
            guard directory.members.first(where: { $0.enrollmentID == directory.selfEnrollmentID })?.admin == certificate.member.admin else { throw ScreenCommunityError.staleRevision }
            unified?.validateReviewContext(certificate: certificate, revision: directory.revision)
            self.certificate = certificate; self.directory = directory; self.targets = targets
            let status = Self.registeredStatus(member: certificate.member.name, community: directory.name)
            if registrationFeedback.isCurrent(observation), !actionMessageLocked { message = status }
            expiry?.cancel()
            expiry = Task { [weak self] in
                try? await Task.sleep(for: .seconds(max(0, directory.expiresAt.timeIntervalSinceNow)))
                guard !Task.isCancelled, let self else { return }
                self.targets = []; self.directory = nil; self.removing = nil
                if self.registrationFeedback.isCurrent(observation), !self.registrationFeedback.isRefreshing, !self.actionMessageLocked {
                    self.message = "커뮤니티 연결 확인이 만료됐습니다. 다시 연결되면 목록을 갱신합니다."
                }
                self.publish()
            }
            if certificate.member.admin {
                let response = try await model.pendingRequests()
                let a = try response.enrollmentFields(expectedKind: "pending-list", count: 7)
                guard a[4].string == certificate.communityID else { throw ScreenCommunityError.wrongCommunity }
                pending = (a[6].array ?? []).compactMap { row in
                    guard let r = row.array, r.count == 8, let id = r[0].string, UUID(uuidString: id)?.uuidString.lowercased() == id,
                          let name = r[1].string, RegistrationInvite.isShowableName(name), let platform = r[5].string else { return nil }
                    return (id, name, platform)
                }
            } else { pending = [] }
            _ = await refreshPhoneInviteReadiness(certificate: certificate, identity: identity)
            return .updated(status)
        } catch {
            unified?.validateReviewContext(certificate: nil)
            unified?.pendingUnavailable()
            if case ScreenCommunityError.service(let code) = error, ["NOT_ENROLLED", "REGISTRATION_REVOKED"].contains(code) {
                // A journaled request's outcome is unknown; a prepared one is this Mac's own open request.
                let ownRequestWaiting: Bool? = unified.flatMap { $0.hasPendingMutation ? nil : $0.isWaitingForApproval }
                targets = []; certificate = nil; directory = nil; removing = nil; pending = []; expiry?.cancel(); unified?.endLocally()
                // A membership answer, not a failed lookup: say what this device is and what to press next.
                if let display = CommunityUnregisteredPresentation.display(afterLegacyError: code, ownRequestWaiting: ownRequestWaiting) {
                    unified?.registrationNotMember(display.approvalQueueStatus)
                    if !actionMessageLocked, !busy, registrationFeedback.isCurrent(observation) { message = display.message }
                    return .failed(display.message)
                }
            }
            if targets.isEmpty, !actionMessageLocked, !busy, registrationFeedback.isCurrent(observation) { message = Self.describe(error) }
            return .failed(Self.describe(error))
        }
    }
    func loadReview(_ id: String) async {
        guard !busy, let model else { return }; busy = true; publish()
        defer { busy = false; publish() }
        do { review = try await model.review(pendingID: id) }
        catch { message = Self.describe(error) }
    }
    func approve(_ proof: HumanProof) async {
        guard !busy, let model, let review, let blob else { return }; busy = true; publish()
        defer { busy = false; publish() }
        adminEpoch &+= 1; let epoch = adminEpoch
        do {
            let snapshot = await model.snapshot()
            guard !snapshot.uncertainMutation else { message = Self.describe(ScreenCommunityError.service("RECOVER_EXISTING_REQUEST")); return }
            guard canPerformBiometricApproval else { throw ScreenCommunityError.service("BIOMETRIC_ADMINISTRATOR_REQUIRED") }
            let signer = try await FaceIDApprovedSigner.approve(dataRepresentation: blob, reason: "‘\(review.device.name)’의 커뮤니티 원격 접근 등록을 승인합니다")
            guard adminEpoch == epoch, !Task.isCancelled else { return }
            // A phone/pad chosen here becomes the owner's approval device; the button explicitly says so.
            try await model.approve(review, grant: review.device.grant, administrator: review.device.platform == "ios", approvedSigner: signer)
            self.review = nil; message = "기기를 등록했습니다. 모든 커뮤니티 Mac에서 같은 등록을 사용합니다."; await refresh()
        } catch { message = Self.describe(error) }
    }
    func dismissReview() { review = nil; publish() }
    func reviewRemoval(_ member: ScreenCommunityMember?) { cancelAdministratorAction(); removing = member; publish() }
    private func routePreferences() throws -> ScreenCommunityRoutePreferences {
        guard let data = try routesBackend.read() else { return ScreenCommunityRoutePreferences() }
        return try JSONDecoder().decode(ScreenCommunityRoutePreferences.self, from: data)
    }
    func saveRoute(for target: ViewerTarget, address: ScreenPrivateNetworkRoute?, selection: ViewerTarget.Route? = nil, _ proof: HumanProof) throws {
        guard let directory, directory.isCurrent(at: Date()), targets.contains(where: { $0.id == target.id && $0.hostPublicKey == target.hostPublicKey }) else { throw ScreenCommunityError.wrongCommunity }
        var preferences = try routePreferences()
        try preferences.save(address: address, selection: selection, communityID: directory.communityID, hostKey: target.hostPublicKey)
        try routesBackend.write(JSONEncoder().encode(preferences))
        targets = try targets.map { try preferences.applying(to: $0, communityID: directory.communityID) }; publish()
    }
    private var phoneInviteMembership: PhoneInviteMembership? {
        guard let certificate, certificate.member.admin, certificate.expiresAt > Date(), !configurationChanged,
              canPerformBiometricApproval, let authorization = unified?.authorization, authorization.isCurrent(),
              authorization.body.communityId == certificate.communityID,
              authorization.body.profileId == certificate.profileID,
              authorization.body.enrollmentId == certificate.member.enrollmentID,
              authorization.body.keyEpoch == certificate.member.keyEpoch else { return nil }
        return PhoneInviteMembership(certificate)
    }
    var phoneInviteServiceReady: Bool {
        guard let probe = phoneInviteProbe, probe.membership == phoneInviteMembership else { return false }
        return probe.ready && probe.started.duration(to: .now) < .seconds(90)
    }
    var canApprovePhoneInvite: Bool { phoneInviteServiceReady && !presentationBusy }

    private func refreshPhoneInviteReadiness(certificate: ScreenCommunityCertificate, identity: ScreenCommunityHostIdentity,
                                             force: Bool = false) async -> Bool {
        let membership = PhoneInviteMembership(certificate), started = ContinuousClock.now
        guard phoneInviteMembership == membership, let unified else { return false }
        if !force, let previous = phoneInviteProbe, previous.membership == membership,
           previous.started.duration(to: started) < .seconds(45) { return previous.ready }
        phoneInviteProbeGeneration &+= 1
        let generation = phoneInviteProbeGeneration
        let ready: Bool
        do {
            let request = try CommunityAccessRequest(operation: .phoneInviteStatus, actor: membership.enrollmentID,
                argumentsJSON: JSONSerialization.data(withJSONObject: [membership.communityID]))
            let reply = try await CommunityAccessHTTP(authority: unified.authority)
                .send(request.signed(by: identity.signer), requestId: request.id)
            try reply.verifyPhoneInviteReadiness(profileID: membership.profileID, communityID: membership.communityID,
                enrollmentID: membership.enrollmentID, keyEpoch: membership.keyEpoch)
            ready = true
        } catch { ready = false }
        guard generation == phoneInviteProbeGeneration, phoneInviteMembership == membership, !Task.isCancelled else { return false }
        phoneInviteProbe = (membership, started, ready)
        return ready
    }
    func preparePhoneInvite(firstPhoneAdmin: Bool = false) async throws -> ViewerPhoneInvitePreparation {
        guard canApprovePhoneInvite, let expected = certificate, let model else { throw ScreenCommunityError.service("PHONE_INVITE_APPROVER_REQUIRED") }
        let epoch = adminEpoch
        let current = try await model.refreshSelfCertificate()
        guard epoch == adminEpoch, current.member.enrollmentID == expected.member.enrollmentID, current.member.admin,
              current.communityID == expected.communityID, current.member.viewerKey == expected.member.viewerKey,
              current.member.keyEpoch == expected.member.keyEpoch else { throw ScreenCommunityError.wrongCommunity }
        guard try await refreshPhoneInviteReadiness(certificate: current, identity: ScreenCommunityHostIdentity.load(), force: true),
              epoch == adminEpoch, !Task.isCancelled else {
            publish()
            throw ScreenCommunityError.service("PHONE_INVITE_UNAVAILABLE")
        }
        let (token, digest) = CommunityPhoneInvite.newToken()
        let now = Date(), expiresAt = Int64(now.timeIntervalSince1970 * 1000) + 120_000
        let args = try JSONSerialization.data(withJSONObject: [current.communityID, digest, CommunityPhoneInvite.capabilities.map(\.rawValue), firstPhoneAdmin, expiresAt] as [Any])
        let request = try CommunityAccessRequest(operation: .approvePhoneInvite, actor: current.member.enrollmentID, argumentsJSON: args, now: now)
        return .init(request: request, token: token, communityId: current.communityID, epoch: epoch, firstPhoneAdmin: firstPhoneAdmin)
    }
    func submitPhoneInvite(_ preparation: ViewerPhoneInvitePreparation, signed: ScreenCommunityEnvelope) async throws -> CommunityPhoneInvite {
        guard preparation.epoch == adminEpoch, signed.payload == ScreenCommunityRequest.base64(preparation.request.bytes),
              let authority = ScreenCommunityAuthority.configured else { throw ScreenCommunityError.wrongCommunity }
        let request = preparation.request
        let reply = try await CommunityAccessHTTP(authority: authority).send(signed, requestId: request.id)
        guard preparation.epoch == adminEpoch else { throw ScreenCommunityError.wrongCommunity }
        let invite = CommunityPhoneInvite(token: preparation.token, envelope: reply.envelope)
        let approval = try invite.verify(authority: authority)
        guard approval.communityId == preparation.communityId, approval.capabilities == CommunityPhoneInvite.capabilities,
              approval.firstPhoneAdmin == preparation.firstPhoneAdmin else { throw ScreenCommunityError.wrongCommunity }
        return invite
    }
    func approvePhoneInvite(_ proof: HumanProof, firstPhoneAdmin: Bool) async throws -> CommunityPhoneInvite {
        guard let blob, let expected = certificate else { throw ScreenCommunityError.service("PHONE_INVITE_APPROVER_REQUIRED") }
        let preparation = try await preparePhoneInvite(firstPhoneAdmin: firstPhoneAdmin)
        busy = true; publish(); defer { busy = false; publish() }
        let signer = try await FaceIDApprovedSigner.approve(dataRepresentation: blob, reason: "휴대폰 한 대가 커뮤니티에 들어오도록 승인합니다")
        guard signer.publicKey.x963Representation == expected.member.viewerKey else { throw ScreenCommunityError.wrongCommunity }
        return try await submitPhoneInvite(preparation, signed: preparation.request.signed(by: signer))
    }
    func refreshJoinNotices(force: Bool = false) async {
        guard let unified, unified.authorization?.isCurrent() == true else { joinNotices = nil; joinNoticesReadAt = nil; return }
        if !force, let at = joinNoticesReadAt, Date().timeIntervalSince(at) < 60 { return }
        joinNoticesReadAt = Date()
        // A failed read keeps the last list: the Worker checks every undo again, so a stale row can only be refused.
        if let fresh = try? await unified.joinNotices() { joinNotices = fresh; if force { publish() } }
    }
    /// Undo a Mac that joined by itself: this Mac's own Touch ID (or Mac password), then the Worker removes it and pauses auto-join.
    func revokeJoin(_ notice: CommunityJoinNotices.Notice, _ proof: HumanProof) async {
        guard !busy, let unified, let blob, notice.revocable else { return }
        busy = true; actionMessageLocked = false; publish(); defer { busy = false; publish() }
        do {
            let owner = unified.knownRegistrationPolicy == .macOSOwnerPresence ? ScreenDeviceAuthentication.deviceOwner : .biometricsOnly
            let signer = try await FaceIDApprovedSigner.approve(dataRepresentation: blob, reason: "‘\(notice.name)’ 기기를 커뮤니티에서 해제합니다", authentication: owner)
            let mode = try await unified.revokeJoin(notice.enrollmentId, signer: signer)
            message = ViewerJoinNoticeCopy.revoked(name: notice.name, autoJoin: mode)
        } catch { actionMessageLocked = true; message = Self.describe(error) }
        await refreshJoinNotices(force: true)
    }
    func revoke(_ proof: HumanProof) async {
        guard !busy, let model, let removing, let directory, let blob else { return }
        busy = true; publish(); defer { busy = false; publish() }
        adminEpoch &+= 1; let epoch = adminEpoch
        do {
            guard canPerformBiometricApproval else { throw ScreenCommunityError.service("BIOMETRIC_ADMINISTRATOR_REQUIRED") }
            let signer = try await FaceIDApprovedSigner.approve(dataRepresentation: blob, reason: "‘\(removing.name)’의 모든 커뮤니티 Mac 접근 권한을 해제합니다")
            guard adminEpoch == epoch, self.removing == removing, self.directory?.revision == directory.revision, !Task.isCancelled else { return }
            try await model.revoke(removing, directory: directory, approvedSigner: signer)
            self.removing = nil; await refresh()
        } catch { message = Self.describe(error) }
    }
    func leave() async {
        guard !busy, let model else { return }; busy = true; publish(); defer { busy = false; publish() }
        do { try await model.leave(); unified?.endLocally(); targets = []; certificate = nil; directory = nil; pending = []; expiry?.cancel(); message = "이 Mac의 커뮤니티 원격 접근 등록을 해제했습니다." }
        catch { message = Self.describe(error) }
        if (await model.snapshot()).locallyLeft == true {
            componentGeneration &+= 1; unified?.endLocally(); controlInstall = .notAttempted
            targets = []; directory = nil; expiry?.cancel()
            do { try await CommunityEnrollmentTransport.disableControlAccess() }
            catch { message += " Control의 즉시 중단을 확인하지 못했습니다. 새 갱신은 중단했으며, 이미 전달된 권한은 최대 90초 남을 수 있습니다. Control에서도 직접 중단 상태를 확인하세요." }
            // Only lowers this host's authority, including when the central leave reply was lost.
            do { _ = try await ScreenCommunityCommand(.withdraw).call() }
            catch { message += " Screen의 커뮤니티 수신 상태도 확인해 주세요." }
        }
    }
    static func describe(_ error: Error) -> String {
        if case ScreenCommunityError.notConfigured = error { return unconfiguredMessage() }
        if case ScreenCommunitySocketError.unavailable = error { return "커뮤니티 등록을 지원하는 AgentsToZ Screen을 먼저 열어 주세요." }
        if case ScreenCommunityError.service(let code) = error {
            switch code {
            case "EXISTING_KEY_POLICY_PRESERVED", "AUTHENTICATION_POLICY_IMMUTABLE", "OWNER_KEYS_IMMUTABLE": return "기존 기기 키와 인증 정책을 유지합니다. 새 방식으로 바꾸거나 키를 다시 만들지 않았습니다. 원래 등록 상태를 조회해 주세요."
            case "INVALID_AUTHENTICATION_POLICY": return "등록 서비스가 이 Mac의 인증 정책을 지원하지 않습니다. 업데이트 상태를 확인해 주세요. 기존 생체 방식으로 자동 전환하지 않습니다."
            case "BIOMETRIC_POLICY_REQUIRED", "BIOMETRIC_ADMINISTRATOR_REQUIRED", "BIOMETRIC_APPROVAL_REQUIRED": return "이 승인은 기존 생체 인증 관리 기기에서 처리해 주세요. 이 Mac의 일반 기능 등록과 화면 연결은 별개로 사용할 수 있습니다."
            case "OWNER_POLICY_REQUIRES_UNIFIED_REGISTRATION": return "macOS 소유자 인증 기기는 선택 기능 일괄 등록을 사용해 주세요. 기존 등록 요청은 유지합니다."
            case "CONTROL_KEY_NOT_READY": return "통신·Teams·에포트·브라우저 등록을 준비하지 못했습니다. 최신 AgentsToZ와 Control을 열고 다시 요청하세요. 해당 기능을 빼고 먼저 등록할 수도 있습니다."
            case "REGISTRATION_CODE_CONFIRMATION_REQUIRED": return "상대 기기의 등록 코드가 같은지 다시 확인한 뒤 승인해 주세요."
            case "NOT_ENROLLED": return CommunityUnregisteredPresentation.notEnrolledMessage
            case "REGISTRATION_REVOKED": return CommunityUnregisteredPresentation.revokedMessage
            case "ENROLLMENT_INVITE_REQUIRED", "ENROLLMENT_INVITE_INVALID": return CommunityEnrollmentInvitePresentation.message(for: code) ?? code
            case "COMMUNITY_NOT_READY": return "첫 관리 Mac을 아직 등록하지 않았습니다. 이 Mac에서 커뮤니티를 만들거나 기존 관리 기기의 등록을 마쳐 주세요."
            case "BOOTSTRAP_REQUIRES_DEVICE_BINDING": return "관리 Mac의 공개키 설정을 확인해야 합니다. 준비된 기기 키를 서비스에 연결한 뒤 다시 시도하세요."
            case "RECOVER_EXISTING_REQUEST": return "이전 등록 요청의 결과를 확인 중입니다. 새 요청을 중복해서 보내지 않습니다."
            case "OWNER_APPROVAL_CANCELLED": return "Mac 인증을 취소해 등록 요청을 보내지 않았습니다. 준비되면 다시 눌러 주세요."
            case "JOIN_NOT_FOUND", "JOIN_NOT_REVOCABLE": return "이미 해제되었거나 이 Mac에서 해제할 수 없는 기기입니다. 목록을 다시 읽었습니다."
            case "REQUEST_STILL_POSSIBLE": return "이전 요청이 아직 도착할 수 있어 결과를 확인 중입니다. 새 요청을 보내지 않습니다."
            case "REVIEW_CONTEXT_CHANGED": return "검토 정보가 바뀌었습니다. 요청과 관리 역할을 다시 선택해 주세요."
            case "BUSY": return "현재 등록 요청을 처리 중입니다. 잠시 뒤 다시 확인합니다."
            case "LAST_ADMIN": return "마지막 관리 기기는 나갈 수 없습니다. 다른 승인 기기를 먼저 등록해 주세요."
            case "LOCALLY_LEFT": return "이 기기의 접근을 중단했습니다. 이전 나가기 요청의 결과를 먼저 확인해 주세요."
            case "REQUEST_EXPIRED", "CODE_EXPIRED_OR_USED", "STALE_APPROVAL", "STALE_REGISTRATION": return "승인 정보가 만료되었거나 바뀌었습니다. 목록을 갱신한 뒤 다시 검토해 주세요."
            default: return "커뮤니티 등록을 확인하지 못했습니다(\(code)). 연결 상태를 확인한 뒤 다시 조회하세요."
            }
        }
        if let preparation = error as? CommunityBiometricPreparationError {
            return "Mac 등록용 키 준비를 완료하지 못했습니다(단계: \(preparation.stage.rawValue), \(preparation.domain):\(preparation.code)). 이번 동작의 새 등록 요청은 보내지 않았습니다. 기존 기기 키와 등록 정보는 유지합니다."
        }
        let detail = error as NSError
        if ["NSOSStatusErrorDomain", "com.apple.LocalAuthentication"].contains(detail.domain) {
            return "Mac 기기 인증을 시작하거나 완료하지 못했습니다(\(detail.domain):\(detail.code)). 현재 Mac의 잠금과 macOS 인증 가능 상태를 확인해 주세요."
        }
        return "커뮤니티 등록을 확인하지 못했습니다. Screen 실행과 인터넷 연결을 확인해 주세요."
    }
}
#endif
