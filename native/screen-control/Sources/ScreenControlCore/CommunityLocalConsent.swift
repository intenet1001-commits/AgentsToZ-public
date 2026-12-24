import CryptoKit
import Foundation

/// The local receipt authenticates a reviewed selection. Its consumers must check current policy and journal consumption.
public enum CommunityLocalConsent {
    private static let domain = Data("agentstoz.community-local-consent/v1\0".utf8)
    private static let maximumEncodedPayload = 1366  // ceil(1024 * 4 / 3)

    public struct Envelope: Codable, Equatable, Sendable {
        public let payload: String
        public let signature: String

        public init(payload: String, signature: String) {
            self.payload = payload
            self.signature = signature
        }

        var fields: [String: String] { ["payload": payload, "signature": signature] }
    }

    public enum Item: String, CaseIterable, Sendable {
        case opsReceive = "agent-dialogue.ops-receive"
        case instructions = "agent.instructions"
        case englishTranslation = "agent.instructions.english-translation"
        case agyMCP = "agent.mcp.agy"
        case claudeMCP = "agent.mcp.claude"
        case codexMCP = "agent.mcp.codex"
        case hermesMCP = "agent.mcp.hermes"
        case enroll = "community.enroll"
        case computerUseReceive = "computer-use.receive"
        case computerUseStanding = "computer-use.standing"
        case desktopTrust = "screen.desktop-trust"
        case trustedReceive = "screen.trusted-receive"
        case teamsReceive = "teams.receive"
    }

    public struct Body: Equatable, Sendable {
        public let consentId: String
        public let communityId: String
        public let profileId: String
        public let deviceId: String
        public let planDigest: String
        public let keyEpoch: Int64
        public let items: [Item]
        public let issuedAt: Int64

        public init(consentId: String, communityId: String, profileId: String, deviceId: String,
                    planDigest: String, keyEpoch: Int64, items: [Item], issuedAt: Int64) {
            self.consentId = consentId
            self.communityId = communityId
            self.profileId = profileId
            self.deviceId = deviceId
            self.planDigest = planDigest
            self.keyEpoch = keyEpoch
            self.items = items
            self.issuedAt = issuedAt
        }

        fileprivate var tuple: [Any] {
            [1, consentId, communityId, profileId, deviceId, planDigest, keyEpoch, items.map(\.rawValue), issuedAt]
        }
    }

    /// Values from the current, verified local enrollment and a trusted local clock.
    public struct Binding: Sendable {
        public let communityId: String
        public let profileId: String
        public let deviceId: String
        public let planDigest: String
        public let keyEpoch: Int64
        public let biometricPublicKey: String
        public let earliestIssuedAt: Int64
        public let now: Int64

        public init(communityId: String, profileId: String, deviceId: String, planDigest: String, keyEpoch: Int64,
                    biometricPublicKey: String, earliestIssuedAt: Int64, now: Int64) {
            self.communityId = communityId
            self.profileId = profileId
            self.deviceId = deviceId
            self.planDigest = planDigest
            self.keyEpoch = keyEpoch
            self.biometricPublicKey = biometricPublicKey
            self.earliestIssuedAt = earliestIssuedAt
            self.now = now
        }
    }

    private static func parse(_ value: Any) throws -> Body {
        guard let tuple = value as? [Any], tuple.count == 9, try AccessValue.integer(tuple[0]) == 1,
              let planDigest = tuple[5] as? String, planDigest.utf8.count == 64,
              planDigest.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              let rawItems = tuple[7] as? [String], !rawItems.isEmpty, rawItems.count <= Item.allCases.count else {
            throw ScreenCommunityError.malformed
        }
        let keyEpoch = try AccessValue.integer(tuple[6])
        let issuedAt = try AccessValue.integer(tuple[8])
        let items = Item.allCases.filter { rawItems.contains($0.rawValue) }
        guard keyEpoch > 0, issuedAt > 0, items.map(\.rawValue) == rawItems,
              !items.contains(.englishTranslation) || items.contains(.instructions) else {
            throw ScreenCommunityError.malformed
        }
        return try Body(consentId: AccessValue.id(tuple[1]), communityId: AccessValue.id(tuple[2]),
                        profileId: AccessValue.id(tuple[3]), deviceId: AccessValue.id(tuple[4]),
                        planDigest: planDigest, keyEpoch: keyEpoch, items: items, issuedAt: issuedAt)
    }

    /// The item order must match the canonical order in the contract.
    public static func payload(_ body: Body) throws -> Data {
        let tuple = body.tuple
        _ = try parse(tuple)
        return try JSONSerialization.data(withJSONObject: tuple, options: .withoutEscapingSlashes)
    }

    public static func signingBytes(_ payload: Data) -> Data { domain + payload }

    /// Each field of the plan digest was verified as part of the issuer's signed enrollment authorization.
    public static func binding(for authorization: CommunityAuthorization, earliestIssuedAt: Int64, now: Int64) throws -> Binding {
        let body = authorization.body
        guard body.deviceKind == .desktop, authorization.isCurrent(at: Date(timeIntervalSince1970: Double(now) / 1000)) else {
            throw ScreenCommunityError.expired
        }
        let plan = try CommunityAccessPlan(profileId: body.profileId, deviceId: body.deviceId, name: body.name, kind: body.deviceKind,
            hostKey: AccessValue.key(body.hostPublicKey), biometricKey: AccessValue.key(body.biometricPublicKey),
            operationKey: AccessValue.key(body.publicKey), controlKey: body.controlKey.map(AccessValue.key),
            agentDeviceId: body.agentDeviceId, capabilities: body.capabilities, authenticationPolicy: body.authenticationPolicy)
        return try Binding(communityId: body.communityId, profileId: body.profileId, deviceId: body.deviceId,
                           planDigest: plan.digest, keyEpoch: body.keyEpoch, biometricPublicKey: body.biometricPublicKey,
                           earliestIssuedAt: earliestIssuedAt, now: now)
    }

    public static func sign(_ body: Body, using signer: any TranscriptSigner) async throws -> Envelope {
        let payload = try payload(body)
        try Task.checkCancellation()
        let signature = try await signer.signature(for: signingBytes(payload))
        try Task.checkCancellation()
        return Envelope(payload: ScreenCommunityRequest.base64(payload),
                        signature: ScreenCommunityRequest.base64(signature.rawRepresentation))
    }

    public static func verify(_ envelope: Envelope, expected: Binding) throws -> Body {
        try verify(envelope.fields, expected: expected)
    }

    /// Strict decoding for small native command payloads.
    public static func decodeEnvelope(_ bytes: Data) throws -> Envelope {
        guard bytes.count <= 2048 else { throw ScreenCommunityError.malformed }
        let fields = try AccessValue.object(JSONSerialization.jsonObject(with: bytes), ["payload", "signature"])
        guard let payload = fields["payload"] as? String, let signature = fields["signature"] as? String else {
            throw ScreenCommunityError.malformed
        }
        return Envelope(payload: payload, signature: signature)
    }

    public static func verify(_ envelope: Any, expected: Binding) throws -> Body {
        let fields = try AccessValue.object(envelope, ["payload", "signature"])
        guard let encodedPayload = fields["payload"] as? String, let encodedSignature = fields["signature"] as? String else {
            throw ScreenCommunityError.malformed
        }
        let bytes = try ScreenCommunityRequest.decodeBase64(encodedPayload, max: maximumEncodedPayload)
        let signature = try ScreenCommunityRequest.decodeBase64(encodedSignature, max: 86)
        guard bytes.count <= 1024, signature.count == 64 else { throw ScreenCommunityError.malformed }
        let body = try parse(JSONSerialization.jsonObject(with: bytes))
        guard try payload(body) == bytes else { throw ScreenCommunityError.malformed }
        guard body.communityId == expected.communityId, body.profileId == expected.profileId,
              body.deviceId == expected.deviceId, body.planDigest == expected.planDigest, body.keyEpoch == expected.keyEpoch else {
            throw ScreenCommunityError.wrongCommunity
        }
        guard expected.earliestIssuedAt > 0, expected.now <= 9_007_199_254_740_991,
              body.issuedAt >= expected.earliestIssuedAt, body.issuedAt <= expected.now else {
            throw ScreenCommunityError.expired
        }
        let publicKey = try AccessValue.key(expected.biometricPublicKey)
        guard publicKey.first == 4 else { throw ScreenCommunityError.malformed }
        let key = try P256.Signing.PublicKey(x963Representation: publicKey)
        guard key.isValidSignature(try .init(rawRepresentation: signature), for: signingBytes(bytes)) else {
            throw ScreenCommunityError.invalidSignature
        }
        return body
    }
}
