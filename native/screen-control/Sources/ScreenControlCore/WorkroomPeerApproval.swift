import CoreFoundation
import CryptoKit
import Foundation
import LocalAuthentication

public enum WorkroomPeerApprovalError: Error, Sendable {
    case malformed, expired, wrongHost, wrongApprover, invalidHostSignature
}

/// Bytes shared with src/workroomPeerApprovalProtocol.ts. The host and the approving device use different signature domains.
public struct WorkroomPeerApprovalChallenge: Equatable, Sendable {
    public let hostId: String
    public let hostBootId: String
    public let requestId: String
    public let nonce: String
    public let controllerSessionId: String
    public let requesterDeviceId: String
    public let requesterKeyFingerprint: String
    public let workroomSessionId: String
    public let approverKeyFingerprint: String
    public let grantRevision: Int64
    public let workroomLabel: String
    public let issuedAt: Int64
    public let expiresAt: Int64
    public let isAgentConfirmation: Bool
    /// Opening a Screen-registered Workroom on this device's approval (2026-12-17): the requesting phone could not use its own
    /// Face ID. `requesterDeviceId` is then its Screen device fingerprint and `controllerSessionId` the Mac's Screen Workroom id.
    public let isScreenOpen: Bool

    private static let fields: Set<String> = [
        "hostId", "hostBootId", "requestId", "nonce", "controllerSessionId", "requesterDeviceId", "requesterKeyFingerprint",
        "workroomSessionId", "approverKeyFingerprint", "grantRevision", "workroomLabel", "issuedAt", "expiresAt"
    ]
    private static let agentPurpose = "agent-mobile-confirmation"
    private static let screenPurpose = "screen-workroom-open"
    private static let screenLabelPrefix = "화면 등록 워크룸 열기 · "
    private static let ttl: Int64 = 90_000
    private static let clockSkew: Int64 = 30_000

    public init(json: Data) throws {
        guard let fields = try? CommunityMobileControlJSON.object(json, maximum: 4096),
              Set(fields.keys) == Self.fields ||
                (Set(fields.keys) == Self.fields.union(["purpose"]) &&
                    [Self.agentPurpose, Self.screenPurpose].contains(fields["purpose"] as? String ?? "")),
              let host = Self.uuid(fields["hostId"]), let boot = Self.uuid(fields["hostBootId"]),
              let request = Self.uuid(fields["requestId"]), let nonce = Self.fingerprint(fields["nonce"]),
              let controller = Self.uuid(fields["controllerSessionId"]),
              let requester = Self.uuid(fields["requesterDeviceId"]) ?? Self.fingerprint(fields["requesterDeviceId"]),
              let requesterKey = Self.fingerprint(fields["requesterKeyFingerprint"]),
              let session = Self.uuid(fields["workroomSessionId"]), let approver = Self.fingerprint(fields["approverKeyFingerprint"]),
              let revision = Self.integer(fields["grantRevision"]), revision >= 1,
              let label = fields["workroomLabel"] as? String, Self.safeLabel(label),
              let issued = Self.integer(fields["issuedAt"]), issued > 0,
              let expires = Self.integer(fields["expiresAt"]), expires - issued == Self.ttl
        else { throw WorkroomPeerApprovalError.malformed }
        let agent = fields["purpose"] as? String == Self.agentPurpose
        let screen = fields["purpose"] as? String == Self.screenPurpose
        guard !agent || label == "에이전트 작업 확인 · \(session.prefix(8))"
        else { throw WorkroomPeerApprovalError.malformed }
        guard !screen || (label.hasPrefix(Self.screenLabelPrefix) && Self.fingerprint(fields["requesterDeviceId"]) != nil)
        else { throw WorkroomPeerApprovalError.malformed }
        isAgentConfirmation = agent
        isScreenOpen = screen
        hostId = host
        hostBootId = boot
        requestId = request
        self.nonce = nonce
        controllerSessionId = controller
        requesterDeviceId = requester
        requesterKeyFingerprint = requesterKey
        workroomSessionId = session
        approverKeyFingerprint = approver
        grantRevision = revision
        workroomLabel = label
        issuedAt = issued
        expiresAt = expires
    }

    private static func uuid(_ value: Any?) -> String? {
        guard let s = value as? String, s.utf8.count == 36,
              s.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
                      options: .regularExpression) != nil else { return nil }
        return s
    }

    private static func fingerprint(_ value: Any?) -> String? {
        guard let s = value as? String, s.utf8.count == 64,
              s.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
        return s
    }

    private static func integer(_ value: Any?) -> Int64? {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
              let exact = Int64(exactly: n.doubleValue), exact.magnitude <= 9_007_199_254_740_991 else { return nil }
        return exact
    }

    private static func safeLabel(_ label: String) -> Bool {
        !label.isEmpty && label.utf8.count <= 240 && label.trimmingCharacters(in: .whitespacesAndNewlines) == label &&
            label.utf8.elementsEqual(label.precomposedStringWithCanonicalMapping.utf8) &&
            !label.unicodeScalars.contains {
                switch $0.properties.generalCategory {
                case .control, .format, .surrogate, .privateUse, .lineSeparator, .paragraphSeparator: true
                default: false
                }
            }
    }

    public var challengeBytes: Data {
        LengthPrefixed.encode([
            isAgentConfirmation ? "AgentsToZ agent mobile confirmation challenge v1" :
                isScreenOpen ? "AgentsToZ Screen workroom open via peer v1" :
                "AgentsToZ Workroom peer reauth challenge v1", hostId, hostBootId, requestId, nonce, controllerSessionId,
            requesterDeviceId, requesterKeyFingerprint, workroomSessionId, approverKeyFingerprint,
            String(grantRevision), workroomLabel, String(issuedAt), String(expiresAt)
        ].map { Data($0.utf8) })
    }

    public var approvalBytes: Data {
        let domain = isAgentConfirmation ? "AgentsToZ agent mobile confirmation approval v1" :
            isScreenOpen ? "AgentsToZ Screen workroom open via peer approval v1" :
            "AgentsToZ Workroom peer reauth approval v1"
        return LengthPrefixed.encode([Data(domain.utf8), challengeBytes])
    }

    fileprivate func checkTime(_ now: Int64) throws {
        guard now > 0, now < expiresAt, now >= issuedAt - Self.clockSkew else { throw WorkroomPeerApprovalError.expired }
    }

    /// The key and ID come from the native app's local enrollment, independently of the request transport.
    public func verifyHost(signature: String, enrolledHostId: String, hostPublicKey: Data, now: Int64) throws {
        guard hostId == enrolledHostId else { throw WorkroomPeerApprovalError.wrongHost }
        try checkTime(now)
        guard signature.utf8.count == 86, let raw = try? ScreenCommunityRequest.decodeBase64(signature, max: 86),
              let proof = try? P256.Signing.ECDSASignature(rawRepresentation: raw),
              let key = try? P256.Signing.PublicKey(x963Representation: hostPublicKey),
              key.isValidSignature(proof, for: challengeBytes) else { throw WorkroomPeerApprovalError.invalidHostSignature }
    }
}

public struct WorkroomPeerApprovalProof: Equatable, Sendable {
    public let nonce: String
    public let signature: String
}

/// Used by the native approval surface after the person selects this exact request. No relay or WebView gets its key blob.
public enum WorkroomPeerBiometricApproval {
    public static func createKey() throws -> Data {
        try FaceIDApprovedSigner.createDeviceKey(authentication: .biometricsOnly)
    }

    public static func publicKey(for registeredKey: Data) throws -> Data {
        try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: registeredKey).publicKey.x963Representation
    }

    public static func approve(_ request: WorkroomPeerApprovalChallenge, hostSignature: String,
                               enrolledHostId: String, hostPublicKey: Data, enrolledKey: Data,
                               hostDisplayName: String? = nil) async throws -> WorkroomPeerApprovalProof {
        try request.verifyHost(signature: hostSignature, enrolledHostId: enrolledHostId, hostPublicKey: hostPublicKey, now: now())
        let approverKey = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: enrolledKey).publicKey
        let fingerprint = ScreenControlIdentity.fingerprint(of: approverKey).map { String(format: "%02x", $0) }.joined()
        guard fingerprint == request.approverKeyFingerprint else {
            throw WorkroomPeerApprovalError.wrongApprover
        }
        let destination = hostDisplayName.map { "\($0) · \(request.workroomLabel)" } ?? request.workroomLabel
        let reason = request.isAgentConfirmation ? "‘\(destination)’ 요청을 승인합니다."
            : request.isScreenOpen ? "다른 기기에서 ‘\(destination)’을(를) 여는 것을 승인합니다."
            : "‘\(destination)’ 다시 열기를 승인합니다."
        let signer = try await FaceIDApprovedSigner.approve(
            dataRepresentation: enrolledKey, reason: reason,
            authentication: .biometricsOnly, policy: .deviceOwnerAuthenticationWithBiometrics
        )
        try Task.checkCancellation()
        try request.checkTime(now())
        let signature = try await signer.signature(for: request.approvalBytes)
        try Task.checkCancellation()
        try request.checkTime(now())
        return WorkroomPeerApprovalProof(nonce: request.nonce, signature: ScreenCommunityRequest.base64(signature.rawRepresentation))
    }

    private static func now() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
}
