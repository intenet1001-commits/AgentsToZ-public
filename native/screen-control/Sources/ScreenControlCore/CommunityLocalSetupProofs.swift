#if os(macOS)
import Foundation
import CoreFoundation

/// The two exact byte strings that one existing Mac owner can approve together.
struct CommunityLocalSetupProofs {
    static let inviteDomain = Data("agentstoz.community-access.request/v2\0".utf8)
    let localPayload: Data
    let phoneInvite: CommunityAccessRequest

    init(body: CommunityLocalConsent.Body, phoneInvite: CommunityAccessRequest,
         authorization: CommunityAuthorization, now: Int64) throws {
        let current = authorization.body
        let binding = try CommunityLocalConsent.binding(for: authorization, earliestIssuedAt: now - 60_000, now: now)
        guard current.authenticationPolicy == nil, phoneInvite.operation == .approvePhoneInvite,
              body.communityId == binding.communityId, body.profileId == binding.profileId,
              body.deviceId == binding.deviceId, body.planDigest == binding.planDigest, body.keyEpoch == binding.keyEpoch,
              body.issuedAt >= binding.earliestIssuedAt, body.issuedAt <= now,
              body.items.allSatisfy(Self.supports) else {
            throw ScreenCommunityError.wrongCommunity
        }
        guard let fields = try JSONSerialization.jsonObject(with: phoneInvite.bytes) as? [Any], fields.count == 7,
              fields[5] as? String == current.enrollmentId, let arguments = fields[6] as? [Any], arguments.count == 5,
              arguments[0] as? String == current.communityId, let hash = arguments[1] as? String,
              CommunityAutoJoin.isDigest(hash),
              let caps = arguments[2] as? [String], caps == CommunityPhoneInvite.capabilities.map(\.rawValue),
              let admin = arguments[3] as? NSNumber, CFGetTypeID(admin) == CFBooleanGetTypeID(), !admin.boolValue else {
            throw ScreenCommunityError.wrongRequest
        }
        let issuedAt = try AccessValue.integer(fields[3])
        let expiresAt = try AccessValue.integer(arguments[4])
        guard issuedAt <= now, now < expiresAt, expiresAt <= issuedAt + 120_000 else { throw ScreenCommunityError.expired }
        self.localPayload = try CommunityLocalConsent.payload(body)
        self.phoneInvite = phoneInvite
    }

    private static func supports(_ item: CommunityLocalConsent.Item) -> Bool {
        switch item {
        case .trustedReceive, .instructions, .englishTranslation, .agyMCP, .claudeMCP, .codexMCP, .hermesMCP: true
        default: false
        }
    }
}
#endif
