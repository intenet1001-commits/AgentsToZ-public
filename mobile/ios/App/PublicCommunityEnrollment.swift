import AgentsToZCore
import CryptoKit
import DeviceCheck
import Foundation
import LocalAuthentication
import ScreenControlCore
import Security
import SwiftUI
import UIKit

private struct AdoptedMobileCommunity: Codable {
    let fields: [String: String]
    let identity: MobileCommunityAccount
    func authority(for scope: PublicEnrollmentScope) throws -> ScreenCommunityAuthority {
        guard let anchor = ScreenCommunityTrustAnchor.parseAnchor(fields),
              anchor.profileId == scope.profile, ScreenCommunityTrustAnchor.digestBytes(anchor) == scope.digest,
              let config = ScreenCommunityBundleConfiguration.parse(info: [ScreenCommunityBundleConfiguration.infoKey: fields])
        else { throw RegistrationError.mismatch }
        return try ScreenCommunityAuthority(origin: config.origin, issuer: config.issuer, profileID: config.profileID)
    }
}

/// No legacy-account lookups and no update/delete. Concurrent or repeated adoption can only reopen
/// the winner under the exact scope after the live account and issuer have been verified again.
private enum PublicAnchorVault {
    static func item(_ scope: PublicEnrollmentScope) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: scope.keychainService,
         kSecAttrAccount as String: "adopted-mobile-v1", kSecAttrSynchronizable as String: false]
    }
    static func load(_ scope: PublicEnrollmentScope) throws -> AdoptedMobileCommunity? {
        var query = item(scope)
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var attrs: CFTypeRef?
        let metadata = SecItemCopyMatching(query as CFDictionary, &attrs)
        if metadata == errSecItemNotFound { return nil }
        guard metadata == errSecSuccess,
              let att = attrs as? [String: Any], let marker = att[kSecAttrGeneric as String] as? Data,
              let fields = try? JSONDecoder().decode([String: String].self, from: marker),
              let anchor = ScreenCommunityTrustAnchor.parseAnchor(fields),
              anchor.profileId == scope.profile, ScreenCommunityTrustAnchor.digestBytes(anchor) == scope.digest
        else { throw RegistrationError.mismatch }
        query.removeValue(forKey: kSecReturnAttributes as String)
        query[kSecReturnData as String] = true
        query[kSecAttrGeneric as String] = marker
        var value: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let raw = value as? Data else { throw ScreenCommunityError.service("REGISTRATION_STORE_UNAVAILABLE") }
        let adopted = try JSONDecoder().decode(AdoptedMobileCommunity.self, from: raw)
        _ = try adopted.authority(for: scope)
        return adopted
    }
    static func install(_ adopted: AdoptedMobileCommunity, for scope: PublicEnrollmentScope) throws -> AdoptedMobileCommunity {
        _ = try adopted.authority(for: scope)
        var q = item(scope); q[kSecAttrGeneric as String] = try JSONEncoder().encode(adopted.fields)
        q[kSecValueData as String] = try JSONEncoder().encode(adopted)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let result = SecItemAdd(q as CFDictionary, nil)
        if result == errSecDuplicateItem, let existing = try load(scope) { return existing }
        guard result == errSecSuccess else { throw ScreenCommunityError.service("REGISTRATION_STORE_UNAVAILABLE") }
        return adopted
    }
}

/// Local tap admission for the selected data project. Contains display/routing data and a token digest, never an APNs token.
@MainActor enum PublicWorkroomPushPins {
    private struct Pin: Codable {
        let project: String, portal: String, fields: [String: String]
        let mac: String, macKey: Data, name: String, tokenDigest: Data
        let enabledAt: Int64, expiresAt: Int64
        let storeIdentifier: UUID?

        var scope: PublicEnrollmentScope? { PublicEnrollmentScope(project: project, portal: portal, fields: fields) }
    }

    private static let key = "agentstoz.public.workroom-push.pins.v1"
    private static func pins(now: Date) -> [Pin] {
        guard let data = UserDefaults.standard.data(forKey: key), data.count <= 128_000,
              let rows = try? JSONDecoder().decode([Pin].self, from: data) else { return [] }
        let time = Int64(now.timeIntervalSince1970 * 1000)
        return rows.filter { $0.expiresAt > time }
    }

    static func isEnabled(scope: PublicEnrollmentScope, mac: String, workspace: WorkroomPushWorkspaceScope) -> Bool {
        let digest = ScreenPushCenter.shared.currentTokenDigest
        return pins(now: Date()).contains {
            $0.scope == scope && $0.mac == mac && workspace.admitsSubscription(generation: $0.storeIdentifier)
                && (digest == nil || $0.tokenDigest == digest)
        }
    }

    static var needsTokenRefresh: Bool { !pins(now: Date()).isEmpty }

    static func save(scope: PublicEnrollmentScope, target: MobileCommunityScreenTarget, receipt: MobileWorkroomPushReceipt,
                     token: Data?, workspace: WorkroomPushWorkspaceScope) throws {
        var rows = pins(now: Date()).filter { !($0.project == scope.project && $0.portal == scope.portal && $0.mac == target.id) }
        if let token, let enabledAt = receipt.enabledAt, let expiresAt = receipt.expiresAt {
            guard rows.count < 64 else { throw ScreenCommunityError.malformed }
            rows.append(Pin(project: scope.project, portal: scope.portal, fields: scope.publicFields,
                            mac: target.id, macKey: target.mac.macPublicKey, name: target.mac.macName,
                            tokenDigest: Data(SHA256.hash(data: token)), enabledAt: enabledAt, expiresAt: expiresAt,
                            storeIdentifier: workspace.storeIdentifier))
        }
        UserDefaults.standard.set(try JSONEncoder().encode(rows), forKey: key)
    }

    static func forget(_ bundled: BundledPortalConfig) {
        let remaining = pins(now: Date()).filter { $0.project != bundled.supabaseUrl || $0.portal != bundled.portalOrigin }
        if remaining.isEmpty {
            UserDefaults.standard.removeObject(forKey: key)
        } else if let encoded = try? JSONEncoder().encode(remaining) {
            UserDefaults.standard.set(encoded, forKey: key)
        }
    }

    static func tap(_ signed: SignedPushMessage, now: Date, tokenDigest: Data?) -> TappedWorkroomActivity? {
        guard ScreenPushConfig.publicWorkroomEnabled,
              let bundled = LANWorkroomSession.savedBundledConfig,
              let workspace = LANWorkroomSession.currentPublicWorkroomPushScope(for: .bundled(bundled)),
              let decoded = try? WorkroomActivityEvent.decode(signed.message) else { return nil }
        let mac = WorkroomPushTap.macFingerprint(x963PublicKey: decoded.macKey)
        for pin in pins(now: now) where pin.project == bundled.supabaseUrl && pin.portal == bundled.portalOrigin && pin.mac == mac {
            guard workspace.admitsSubscription(generation: pin.storeIdentifier),
                  tokenDigest == nil || tokenDigest == pin.tokenDigest, pin.enabledAt > 0,
                  decoded.issuedAt >= UInt64(pin.enabledAt), let scope = pin.scope,
                  let adopted = try? PublicAnchorVault.load(scope),
                  let phone = try? SecureEnclaveTranscriptSigner(dataRepresentation: adopted.identity.viewerBlob),
                  let key = try? P256.Signing.PublicKey(x963Representation: pin.macKey),
                  let pinned = try? PinnedMac(publicKey: key, fingerprint: decoded.macFingerprint),
                  let event = WorkroomActivityEvent.open(signed, mac: pinned, device: ScreenControlIdentity.fingerprint(of: phone.publicKey), now: now)
            else { continue }
            return TappedWorkroomActivity(event: event, macName: pin.name, receivedAt: now, publicWorkspaceScope: workspace)
        }
        return nil
    }
}

@MainActor private enum PublicEnrollmentWindows {
    static var owners: [String: UUID] = [:]
    static func reserve(_ scope: PublicEnrollmentScope, for owner: UUID) -> Bool {
        guard owners[scope.id] == nil || owners[scope.id] == owner else { return false }
        owners[scope.id] = owner
        return true
    }
    static func release(_ scope: PublicEnrollmentScope, for owner: UUID) {
        if owners[scope.id] == owner { owners[scope.id] = nil }
    }
}

@MainActor struct PublicCommunityEnrollmentSheet: View {
    let owner: LANWorkroomSession
    let initial: PublicEnrollmentScope
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var windowID = UUID()
    @State private var confirmationDeadline: ContinuousClock.Instant?
    @State private var scanner = false
    @State private var working = false
    @State private var notice = ""
    @State private var verifiedMacName: String?
    @State private var reviewed: CommunityRegistrationProposal?
    @State private var accepted: CommunityRegistrationProposal?
    @State private var freshDeviceKey: Data?
    @State private var newBiometricKey: Data?
    @State private var model: MobileUnifiedEnrollment?
    @State private var identity: MobileCommunityAccount?
    @State private var membership: ScreenCommunityEnrollment?
    @State private var approvalCertificate: ScreenCommunityCertificate?
    @State private var task: Task<Void, Never>?
    @State private var active = true

    var body: some View {
        NavigationStack {
            List {
                Section("데이터 프로젝트") { Text(URL(string: initial.project)?.host ?? initial.project) }
                if let model, let identity {
                    Section("이 프로젝트의 커뮤니티 등록") {
                        Text(model.message)
                        if let code = model.registrationCode { Text(code).font(.title2.monospacedDigit()) }
                        if model.authorization != nil {
                            Text("등록됨").accessibilityIdentifier("runtimeCommunityRegistered")
                            Button("생체 인증으로 커뮤니티 사용 시작") {
                                run { try await recheck(); await model.startUse(account: identity); try await recheck() }
                            }
                            if model.useSession.isUsable {
                                Text("이 프로젝트의 커뮤니티 사용 중")
                                ForEach(model.screenTargets) { target in workroomPushRow(target, model: model) }
                            }
                        } else if !model.isWaitingForApproval {
                            ForEach(MobileUnifiedEnrollment.available, id: \.self) { cap in
                                Toggle(cap.title, isOn: Binding(get: { model.capabilities.contains(cap) }, set: { model.set(cap, selected: $0) }))
                            }
                            Button("선택한 기능 등록 요청") { run { try await recheck(); await model.request(account: identity) } }
                        }
                        Button("등록 상태 새로 고침") { run { try await refreshRegistration(model, identity: identity) } }
                    }.disabled(working)
                    approvalSection(model, identity: identity)
                    if let review = model.review, approvalCertificate?.member.admin == true {
                        ScreenCommunityRequestReview(model: model, review: review, working: working,
                            load: { id, choice in reviewRequest(id, choice: choice, model: model, identity: identity) },
                            approve: { digest in approveRequest(digest, model: model, identity: identity) },
                            cancel: { model.cancelReview() })
                    }
                } else if let reviewed {
                    Section("Mac에서 확인할 내용") {
                        if let verifiedMacName { Text(verifiedMacName) }
                        Text(URL(string: reviewed.anchor.origin)?.host ?? reviewed.anchor.origin)
                        Text(reviewed.sas).font(.title2.monospacedDigit())
                        if accepted != nil {
                            Button("코드가 같습니다 · 생체 인증으로 연결") { run { try await adopt() } }
                        } else {
                            Text("Mac에 표시된 코드와 같으면 Mac에서 승인하세요.")
                        }
                    }
                } else {
                    Section {
                        Text("이 작업 공간에 연결한 Mac의 Screen에서 ‘iPhone 커뮤니티 연결 확인 · QR…’을 열고 2분 안에 스캔하세요.")
                        Button("커뮤니티 등록 QR 스캔") { scanner = true }.disabled(working || !active)
                    }
                }
                if !notice.isEmpty { Text(notice).foregroundStyle(.secondary) }
            }
            .navigationTitle("내 커뮤니티 등록")
            .toolbar { Button("닫기") { cancel(); dismiss() } }
            .sheet(isPresented: $scanner) {
                QRScannerSheet(accepts: { (try? CommunityRegistrationInvite(text: $0)).map(initial.accepts) ?? false },
                    rejectedHint: "이 작업 공간에 연결한 Mac의 커뮤니티 등록 QR을 스캔하세요.") { text in
                        scanner = false
                        run { try await register(text) }
                    }
            }
            .onAppear {
                guard PublicEnrollmentWindows.reserve(initial, for: windowID) else {
                    active = false; notice = "이미 이 계정의 등록 화면이 열려 있습니다. 그 창에서 계속하세요."; return
                }
                run { try await recheck(); if let existing = try PublicAnchorVault.load(initial) { try await open(existing) } }
            }
            .onChange(of: phase) { _, next in if next == .background { cancel(); dismiss() } }
            .onDisappear { cancel() }
        }
    }

    private func approvalSection(_ model: MobileUnifiedEnrollment, identity: MobileCommunityAccount) -> some View {
        Section(CommunityApprovalGuide.mobileApprovalAction) {
            if let notice = model.reviewNotice { Text(notice).font(.subheadline) }
            if approvalCertificate?.member.admin == true {
                Text("등록 승인 기기").accessibilityIdentifier("runtimeCommunityApprover")
                Text(model.pendingStatus).font(.caption)
                ForEach(model.pending, id: \.id) { item in
                    Button("\(item.name) · 선택 기능 검토") { reviewRequest(item.id, choice: .unchanged, model: model, identity: identity) }
                }
            } else {
                Text(CommunityApprovalGuide.mobileRoleHandoff).font(.caption)
                if model.authorization != nil, approvalCertificate != nil, !model.isWaitingForApproval {
                    Button(CommunityApprovalGuide.mobileRoleRequest) {
                        run {
                            try await recheck()
                            guard let current = try await readMembership(model), !current.member.admin else { return }
                            await model.requestManagement(account: identity)
                        }
                    }.accessibilityIdentifier("runtimeCommunityRequestManagement")
                }
            }
        }.disabled(working || model.busy)
    }

    private func readMembership(_ model: MobileUnifiedEnrollment) async throws -> ScreenCommunityCertificate? {
        do {
            try await recheck()
            guard let membership else { throw RegistrationError.mismatch }
            let current = try await membership.refreshSelfCertificate()
            try await recheck()
            guard current.communityID == model.authorization?.body.communityId,
                  current.member.enrollmentID == model.authorization?.body.enrollmentId else { throw RegistrationError.mismatch }
            model.validateReviewContext(certificate: current)
            approvalCertificate = current
            return current
        } catch {
            approvalCertificate = nil
            model.validateReviewContext(certificate: nil)
            model.pendingUnavailable()
            switch error {
            case ScreenCommunityError.service("NOT_ENROLLED"), ScreenCommunityError.service("REGISTRATION_REVOKED"),
                 ScreenCommunityError.service("COMMUNITY_NOT_READY"):
                return nil
            default: throw error
            }
        }
    }

    private func refreshRegistration(_ model: MobileUnifiedEnrollment, identity: MobileCommunityAccount) async throws {
        try await recheck()
        try await model.refresh(account: identity)
        if model.authorization == nil {
            approvalCertificate = nil
            model.validateReviewContext(certificate: nil)
            return
        }
        if let current = try await readMembership(model) {
            try await model.refreshPending(account: identity, certificate: current)
            try await recheck()
        }
    }

    private func reviewRequest(_ id: String, choice: CommunityManagementChoice, model: MobileUnifiedEnrollment, identity: MobileCommunityAccount) {
        run {
            guard let current = try await readMembership(model), current.member.admin else { return }
            await model.loadReview(id, account: identity, certificate: current, choice: choice)
            try await recheck()
        }
    }

    private func approveRequest(_ digest: String, model: MobileUnifiedEnrollment, identity: MobileCommunityAccount) {
        run {
            guard let current = try await readMembership(model), current.member.admin else { return }
            await model.approve(account: identity, certificate: current, confirmedDigest: digest, verifyContext: { try await recheck() })
            try await refreshRegistration(model, identity: identity)
        }
    }

    private func workroomPushRow(_ target: MobileCommunityScreenTarget, model: MobileUnifiedEnrollment) -> some View {
        let enabled = owner.publicWorkroomPushScope.map {
            PublicWorkroomPushPins.isEnabled(scope: initial, mac: target.id, workspace: $0)
        } ?? false
        return VStack(alignment: .leading, spacing: 6) {
            Text(target.mac.macName)
            if ScreenPushConfig.publicWorkroomEnabled {
                Button(enabled ? "워크룸 알림 끄기 · Face ID" : "워크룸 알림 받기 · Face ID") {
                    run {
                        try await recheck()
                        guard let workspace = owner.publicWorkroomPushScope else { throw RegistrationError.mismatch }
                        let (receipt, token) = try await model.setPublicWorkroomPush(target, enabled: !enabled)
                        try await recheck()
                        guard owner.publicWorkroomPushScope == workspace else { throw RegistrationError.mismatch }
                        try PublicWorkroomPushPins.save(scope: initial, target: target, receipt: receipt, token: token, workspace: workspace)
                        notice = enabled ? "이 Mac의 워크룸 알림을 껐습니다." : "이 Mac의 워크룸 알림을 켰습니다. Mac 도크에서도 ‘워크룸 알림’을 켜세요."
                    }
                }.accessibilityIdentifier("runtimeCommunityWorkroomAlerts")
            }
        }
    }

    private func run(_ op: @escaping @MainActor () async throws -> Void) {
        guard !working, active else { return }
        working = true; notice = ""
        task = Task { @MainActor in
            defer { working = false }
            do { try await op() }
            catch {
                if !Task.isCancelled, active {
                    if let local = error as? LAError, [.userCancel, .appCancel, .systemCancel].contains(local.code) {
                        notice = "생체 인증이 취소됐습니다. 이 기기에서 다시 시작할 수 있습니다."
                    } else if let reason = error as? RegistrationError, reason == .expired {
                        notice = "확인 시간이 지났습니다. 같은 Mac에서 새 커뮤니티 연결 QR을 여세요."
                    } else if let reason = error as? ScreenCommunityError, reason == .service("PHONE_ATTESTATION_UNAVAILABLE") {
                        notice = "이 기기에서는 앱 인증을 사용할 수 없습니다. 지원하는 실제 iPhone에서 등록하세요."
                    } else {
                        notice = "현재 계정과 Mac 연결을 확인하세요. 다른 네트워크에서는 인터넷 등록 경로가 포함된 QR이 필요합니다."
                    }
                    model?.validateReviewContext(certificate: nil)
                    model?.pendingUnavailable()
                    approvalCertificate = nil
                    verifiedMacName = nil; reviewed = nil; accepted = nil; freshDeviceKey = nil; newBiometricKey = nil
                }
            }
        }
    }

    private func cancel() {
        active = false; task?.cancel(); task = nil
        confirmationDeadline = nil; PublicEnrollmentWindows.release(initial, for: windowID)
        model?.endLocally(); model = nil; identity = nil
        membership = nil; approvalCertificate = nil
        freshDeviceKey = nil; newBiometricKey = nil; reviewed = nil; accepted = nil
    }
    private func recheck() async throws {
        try Task.checkCancellation()
        guard active, let actual = try await owner.liveCommunityScope(), actual == initial else { throw RegistrationError.mismatch }
        try Task.checkCancellation()
        guard active, UIApplication.shared.applicationState == .active else { throw CancellationError() }
    }
    private func open(_ adopted: AdoptedMobileCommunity) async throws {
        let authority = try adopted.authority(for: initial)
        identity = adopted.identity
        let enrollment = MobileUnifiedEnrollment(authority: authority, scope: initial)
        model = enrollment
        let account = adopted.identity
        let host = try SecureEnclaveTranscriptSigner(dataRepresentation: account.identityBlob)
        let viewer = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: account.viewerBlob).publicKey
        let device = try ScreenCommunityDevice(id: account.deviceID,
            name: MobileDeviceName.requestName(assigned: UIDevice.current.name, generic: UIDevice.current.model, machine: MobileDeviceName.machineIdentifier()),
            platform: "ios", grant: .none)
        // The scoped account owns the keys. This read-only client keeps its signed member certificate in memory.
        membership = try ScreenCommunityEnrollment(authority: authority, device: device, identity: host,
            viewerKey: viewer.x963Representation, state: nil, save: { _ in })
        try await refreshRegistration(enrollment, identity: account)
    }
    private func register(_ text: String) async throws {
        let qrDeadline = ContinuousClock.now.advanced(by: .seconds(120))
        let invite = try CommunityRegistrationInvite(text: text)
        guard initial.accepts(invite) else { throw RegistrationError.mismatch }
        try await recheck()
        let attest = DCAppAttestService.shared
        guard attest.isSupported else { throw ScreenCommunityError.service("PHONE_ATTESTATION_UNAVAILABLE") }
        guard let service = invite.nearbyRegistrationService else { throw RegistrationError.refused }
        var accessError: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, &accessError)
        else { throw RegistrationError.refused }
        let device = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
        let key = device.dataRepresentation, pub = device.publicKey
        let name = MobileDeviceName.requestName(assigned: UIDevice.current.name, generic: UIDevice.current.model, machine: MobileDeviceName.machineIdentifier())
        let record = try invite.record(devicePublicKey: pub, deviceName: name, deviceModel: UIDevice.current.model)
        let keyID = try await attest.generateKey()
        guard let id = Data(base64Encoded: keyID) else { throw RegistrationError.malformed }
        let assertion = try await attest.attestKey(keyID, clientDataHash: record.attestationClientDataHash)
        try await recheck()
        let proof = try device.signature(for: invite.workroomDeviceBinding(for: record))
        let bound = try await owner.bindCommunityDevice(initial, fields: [
            "inviteBinding": invite.bindingDigest.map { String(format: "%02x", $0) }.joined(),
            "recordHash": record.attestationClientDataHash.map { String(format: "%02x", $0) }.joined(),
            "devicePublicKey": ScreenCommunityRequest.base64(pub.x963Representation),
            "deviceSignature": ScreenCommunityRequest.base64(proof.rawRepresentation)])
        guard bound else { throw RegistrationError.refused }
        try await recheck()
        let raw: any ScreenFrameTransport
        do { raw = try await ScreenNearby.open(serviceName: service, maxFrame: 16 * 1024) }
        catch {
            try Task.checkCancellation()
            guard let relay = invite.registrationRelay else { throw error }
            raw = try await ScreenRelayTransport.open(route: relay, purpose: .registration)
        }
        let framed = RegistrationPrivacyTransport(over: raw, code: invite.code, role: .device)
        let proposal = try await RegistrationClient.registerCommunity(over: framed, record: record, invite: invite,
            expectedMac: initial.mac, expectedDigest: initial.digest, expectedProfileID: initial.profile,
            attestation: assertion, attestationKeyID: id, review: { value in
                try await MainActor.run { guard active else { throw CancellationError() }; verifiedMacName = invite.macName; reviewed = value }
            })
        try await recheck()
        newBiometricKey = try FaceIDApprovedSigner.createDeviceKey(authentication: .biometricsOnly)
        confirmationDeadline = min(qrDeadline, ContinuousClock.now.advanced(by: .seconds(60)))
        accepted = proposal; freshDeviceKey = key
    }
    private func adopt() async throws {
        guard let accepted, let key = freshDeviceKey, let biometric = newBiometricKey,
              let deadline = confirmationDeadline, ContinuousClock.now < deadline else { throw RegistrationError.refused }
        try await recheck()
        let signer = try await FaceIDApprovedSigner.approve(dataRepresentation: biometric, reason: "확인한 Mac의 커뮤니티를 이 계정에 연결합니다",
                                                            authentication: .biometricsOnly, policy: .deviceOwnerAuthenticationWithBiometrics)
        let data = Data(("agentstoz.mobile.community-adoption/v1\u{0}" + initial.keychainService + "\u{0}" + accepted.sas).utf8)
        let signature = try await signer.signature(for: data)
        guard signer.publicKey.isValidSignature(signature, for: data) else { throw RegistrationError.refused }
        try await recheck()
        guard ContinuousClock.now < deadline else { throw RegistrationError.expired }
        let identity = MobileCommunityAccount(deviceID: UUID().uuidString.lowercased(),
            identityBlob: key, viewerBlob: biometric, enrollment: nil)
        let adopted = try PublicAnchorVault.install(.init(fields: accepted.anchor.fields, identity: identity), for: initial)
        try await open(adopted); self.accepted = nil; reviewed = nil; freshDeviceKey = nil; newBiometricKey = nil
    }
}
