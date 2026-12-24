#if os(macOS)
import CryptoKit
import Foundation
import ScreenControlCore

/// Native recent intent. OFF, a policy replacement, or a restarted Screen cannot revive an unused receipt.
struct ScreenLocalConsent {
    struct Intent {
        let id: String
        let policy: String
        let issuedAt: Int64
        let expiresAt: Int64
    }
    struct Consumption: Codable, Equatable {
        let id: String
        let digest: Data
    }

    private var intent: Intent?

    mutating func begin(preferredId: String?, authorization: CommunityAuthorization,
                        consumed: [Consumption] = [], at now: Int64) throws -> Intent {
        let id = preferredId ?? UUID().uuidString.lowercased()
        guard UUID(uuidString: id)?.uuidString.lowercased() == id else { throw ScreenCommunityError.malformed }
        guard !consumed.contains(where: { $0.id == id }) else { throw ScreenCommunityError.wrongRequest }
        let next = try Intent(id: id, policy: CommunityMobileControlPolicy.authorizationDigest(authorization),
                              issuedAt: now, expiresAt: now + 90_000)
        intent = next
        return next
    }

    mutating func cancel() { intent = nil }

    /// A newly requested action must own this challenge. A spent ID can only identify its original stored result.
    func verify(_ receipt: CommunityLocalConsent.Envelope, authorization: CommunityAuthorization,
                consumed: [Consumption], at now: Int64) throws -> (consumption: Consumption, replay: Bool) {
        let binding = try CommunityLocalConsent.binding(for: authorization, earliestIssuedAt: 1, now: now)
        let body = try CommunityLocalConsent.verify(receipt, expected: binding)
        guard body.items.contains(.trustedReceive) else { throw ScreenCommunityError.wrongRequest }
        let consumption = Consumption(id: body.consentId, digest: Data(SHA256.hash(data: Data(receipt.payload.utf8))))
        if let stored = consumed.first(where: { $0.id == body.consentId }) {
            guard stored == consumption else { throw ScreenCommunityError.wrongRequest }
            return (consumption, true)
        }
        guard let intent, intent.id == body.consentId, body.issuedAt >= intent.issuedAt,
              now < intent.expiresAt, try CommunityMobileControlPolicy.authorizationDigest(authorization) == intent.policy else {
            throw ScreenCommunityError.expired
        }
        return (consumption, false)
    }
}
#endif
