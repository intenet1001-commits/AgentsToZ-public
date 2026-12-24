import CryptoKit
import Foundation

public struct CommunityPhoneInvite: Codable, Equatable, Sendable, Identifiable {
    public static let capabilities: [CommunityCapability] = [.screenView, .screenControl, .communicate, .teams]
    public struct Approval: Codable, Equatable, Sendable {
        public let communityId: String, profileId: String, inviteHash: String
        public let capabilities: [CommunityCapability]
        public let firstPhoneAdmin: Bool
        public let expiresAt: Int64
    }

    public let token: String
    public let envelope: ScreenCommunityEnvelope
    public var id: String { digest }
    public var digest: String { Self.sha(Data(token.utf8)) }

    public static func newToken() -> (value: String, digest: String) {
        let token = ScreenCommunityRequest.base64(SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) })
        return (token, sha(Data(token.utf8)))
    }

    public init(token: String, envelope: ScreenCommunityEnvelope) {
        self.token = token; self.envelope = envelope
    }

    /// The token stays in the URL fragment; the OS hands the full URL to the receiving app.
    public func url() throws -> URL {
        var url = URLComponents(); url.scheme = "agentstoz"; url.host = "community-phone"
        url.fragment = ScreenCommunityRequest.base64(try JSONEncoder().encode(self))
        guard let components = url.url else { throw ScreenCommunityError.malformed }
        return components
    }

    public static func read(_ text: String) throws -> Self? {
        guard text.lowercased().hasPrefix("agentstoz://community-phone") else { return nil }
        guard let url = URLComponents(string: text), url.scheme == "agentstoz", url.host == "community-phone", url.path.isEmpty,
              url.user == nil, url.password == nil, url.port == nil, url.query == nil, let fragment = url.fragment,
              fragment == url.percentEncodedFragment else { throw ScreenCommunityError.malformed }
        let invite = try JSONDecoder().decode(Self.self, from: ScreenCommunityRequest.decodeBase64(fragment, max: 3_000))
        guard try ScreenCommunityRequest.decodeBase64(invite.token, max: 43).count == 32 else { throw ScreenCommunityError.malformed }
        return invite
    }

    public func verify(authority: ScreenCommunityAuthority, now: Date = Date()) throws -> Approval {
        let reply = try CommunityAccessReply.verify(envelope, authority: authority, now: now)
        guard reply.kind == "phone-invite-approved" else { throw ScreenCommunityError.wrongRequest }
        let approval = try JSONDecoder().decode(Approval.self, from: reply.encodedValue())
        guard approval.profileId == authority.profileID, approval.inviteHash == digest,
              UUID(uuidString: approval.communityId)?.uuidString.lowercased() == approval.communityId,
              Self.capabilities.filter(approval.capabilities.contains) == approval.capabilities,
              approval.capabilities.contains(.screenView) else { throw ScreenCommunityError.wrongCommunity }
        guard approval.expiresAt > Int64(now.timeIntervalSince1970 * 1000),
              approval.expiresAt > reply.issuedAt, approval.expiresAt <= reply.issuedAt + 120_000 else { throw ScreenCommunityError.expired }
        return approval
    }

    public func binding(approval: Approval, plan: CommunityAccessPlan, administrator: Bool, sessionPublicKey: String) throws -> Data {
        try JSONSerialization.data(withJSONObject: [1, approval.communityId, approval.profileId, digest, administrator, plan.digest, sessionPublicKey],
                                   options: .withoutEscapingSlashes)
    }

    public static func redemption(_ reply: CommunityAccessReply, authority: ScreenCommunityAuthority) throws -> (CommunityAccessReply, CommunityAccessReply) {
        guard reply.kind == "phone-invite-redeemed" else { throw ScreenCommunityError.wrongRequest }
        let values = try AccessValue.object(reply.value, ["authorization", "session"])
        let decoder = JSONDecoder()
        let checkedAt = Date(timeIntervalSince1970: Double(reply.issuedAt) / 1000)
        func verify(_ field: String, kind: String) throws -> CommunityAccessReply {
            let bytes = try JSONSerialization.data(withJSONObject: values[field] as Any)
            let envelope = try decoder.decode(ScreenCommunityEnvelope.self, from: bytes)
            let nested = try CommunityAccessReply.verify(envelope, authority: authority, requestId: reply.requestId, now: checkedAt)
            guard nested.kind == kind, nested.issuedAt == reply.issuedAt else { throw ScreenCommunityError.wrongRequest }
            return nested
        }
        return (try verify("authorization", kind: "authorization"), try verify("session", kind: "session"))
    }

    public static func proofBytes(_ binding: Data) -> Data {
        Data("agentstoz.community-access.phone-invite-proof/v1\0".utf8) + binding
    }
    public static func attestationHash(binding: Data, proof: Data) -> Data {
        Data(SHA256.hash(data: Data("agentstoz.community-access.phone-invite-attestation/v1\0".utf8) + binding + proof))
    }
    private static func sha(_ bytes: Data) -> String {
        SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}
