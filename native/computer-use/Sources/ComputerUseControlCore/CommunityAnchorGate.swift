import Foundation
#if !CORE_CHECKS
import ComputerUseApproval
#endif

/// What the gate needs of this build's community trust (CommunityControlTrust): a seal, no configuration at all, a pinned
/// runtime anchor, or a runtime build whose anchor this Mac has not confirmed. A malformed marker has no configuration and
/// is gated like none: nothing can install without an authority.
public enum CommunityAnchorTrust: Equatable, Sendable {
    case sealed, none, anchored(digest: String, adoption: Int64), unconfirmed
    public init(_ resolution: CommunityControlTrustResolution) {
        switch resolution {
        case .sealed: self = .sealed
        case .none, .malformed: self = .none
        case let .anchored(_, digest, adoption): self = .anchored(digest: digest, adoption: adoption)
        case .unconfirmed: self = .unconfirmed
        }
    }
}

/// What a request may go on with. A sealed or unmarked build is never asked anything (`anchorDigest` nil); a runtime build's
/// binding must carry the pinned anchor's digest.
public struct CommunityAnchorAdmission: Equatable, Sendable {
    public let trust: CommunityAnchorTrust
    public var anchorDigest: String? { if case .anchored(let digest, _) = trust { digest } else { nil } }
    /// A runtime build refuses a binding prepared under another anchor, or before anchors existed.
    public func check(_ binding: CommunityControlBinding) throws {
        guard let anchorDigest else { return }
        guard binding.anchorDigest == anchorDigest else { throw ControlError.refuse("community-binding-refused") }
    }
}

/// The first statement of every community request (CommunityControlService.run and receiveContext). A sealed or unmarked
/// build proceeds with today's code and codes; a runtime build that has no pinned anchor answers status, turns off and
/// reads or narrows reception, and refuses everything that would register, install, authorize or sign.
public enum CommunityAnchorGate {
    /// `receiveContext` is not a request, so it is gated under this name.
    public static let receiveContext = "receive-context"
    /// The two anchor operations (C1) are how an unconfirmed build becomes confirmed: they read or propose, never install.
    public static let unconfirmedAllowed: Set<String> = ["community-status", "community-disable", "community-receive-status",
                                                         "community-receive-restrict", "community-receive-review-status",
                                                         "community-anchor-status", "community-anchor-propose"]
    public static func decide(op: String, trust: CommunityAnchorTrust) throws -> CommunityAnchorAdmission {
        if trust == .unconfirmed, !unconfirmedAllowed.contains(op) { throw ControlError.refuse("community-anchor-unconfirmed") }
        return CommunityAnchorAdmission(trust: trust)
    }
    /// `activate` (the one change rule) after a request: only a runtime build whose own pin is this adoption of this
    /// anchor, and only once an install, or a refresh that answered installed:true, committed a lease for a binding the gate
    /// checked against it. Best effort; it never changes the install's answer.
    public static func activation(op: String, admission: CommunityAnchorAdmission, installed: Bool) -> (digest: String, adoption: Int64)? {
        guard installed, ["community-install", "community-refresh"].contains(op), case let .anchored(digest, adoption) = admission.trust else { return nil }
        return (digest, adoption)
    }
}

/// `community-status` v3, exactly the keys and values it had before anchors: an older main app checks them strictly.
public enum CommunityStatusResponse {
    public static func make(authority: CommunityControlAuthority?, storeAvailable: Bool, binding: [String: Any]?) -> [String: Any] {
        let authority = authority.flatMap { $0.origin == nil ? nil : $0 }
        return ["communityProtocolVersion": 3,
            "configured": authority != nil, "storeAvailable": storeAvailable,
            "authority": authority.map { ["origin": $0.origin!.absoluteString, "profileId": $0.profileID,
                "issuerPublicKey": CommunityControlLease.encodeURL($0.issuer.x963Representation)] } as Any? ?? NSNull(),
            "binding": binding as Any? ?? NSNull()]
    }
}
