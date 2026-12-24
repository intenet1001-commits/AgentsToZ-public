#if os(macOS)
import CryptoKit
import Foundation
import os
import ScreenControlCore

/// The running broker supplies only its verified own registration. Its live updates, expiry and
/// the Screen/Control keychain pins must all still agree when a v4 request is signed.
final class ScreenCommunityInviteIssuer: Sendable {
    private let own = OSAllocatedUnfairLock(initialState: Optional<CommunityAuthorization>.none)

    func update(_ authorization: CommunityAuthorization?, held: Bool) {
        own.withLock { $0 = held ? nil : authorization }
    }

    func reader(for hostKey: P256.Signing.PublicKey, now: @escaping @Sendable () -> Date,
                runtime: @escaping @Sendable () -> ScreenCommunityTrustResolution,
                record: @escaping @Sendable () -> ScreenCommunityAnchorRead) throws -> @Sendable () -> RegisteredCommunityInviteAnchor? {
        guard let first = own.withLock({ $0 }) else { throw RegistrationError.mismatch }
        let enrollment = first.body.enrollmentId, community = first.body.communityId
        let device = first.body.deviceId, revision = first.body.revision, keyEpoch = first.body.keyEpoch
        let profile = first.body.profileId, key = ScreenCommunityRequest.base64(hostKey.x963Representation)
        let read: @Sendable () -> RegisteredCommunityInviteAnchor? = { [own] in
            let resolved = runtime()
            guard case let .anchored(config, _, _) = resolved, config.profileID == profile,
                  case .record(let row) = record(),
                  let anchor = RegisteredCommunityInviteAnchor(resolution: resolved, record: row, expectedProfileID: profile),
                  let live = own.withLock({ $0 }), live.body.enrollmentId == enrollment,
                  live.body.communityId == community, live.body.deviceId == device,
                  live.body.revision == revision, live.body.keyEpoch == keyEpoch, live.body.hostPublicKey == key,
                  let authority = try? ScreenCommunityAuthority(origin: config.origin, issuer: config.issuer, profileID: profile),
                  let verified = try? CommunityAccessReply.verify(live.envelope, authority: authority, now: now()).authorization(authority: authority, now: now()),
                  verified.body == live.body, verified.body.deviceKind == .desktop, verified.body.capabilities.contains(.receiveView)
            else { return nil }
            return anchor
        }
        guard read() != nil else { throw RegistrationError.mismatch }
        return read
    }
}
#endif
