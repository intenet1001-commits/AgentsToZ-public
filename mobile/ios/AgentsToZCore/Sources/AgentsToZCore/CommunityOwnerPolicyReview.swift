/// Presentation consent only. Issuer verification and all wire parsing remain in ScreenControlCore.
/// This value never creates an authorization, signs a request or starts local authentication.
public struct CommunityOwnerPolicyReview: Sendable {
    public enum Requirement: Equatable, Sendable { case legacyBiometric, macOSOwnerPresence, unsupported }
    private var confirmedDigest: String?
    public init() {}
    public static func requirement(version: Int, deviceKind: String, authenticationPolicy: String?) -> Requirement {
        if version == 1 && ["desktop", "mobile"].contains(deviceKind) && authenticationPolicy == nil { return .legacyBiometric }
        if version == 2 && deviceKind == "desktop" && authenticationPolicy == "macos-owner-presence-v1" { return .macOSOwnerPresence }
        return .unsupported
    }
    public mutating func reset() { confirmedDigest = nil }
    public mutating func setConfirmed(_ confirmed: Bool, digest: String, requirement: Requirement) {
        confirmedDigest = confirmed && requirement == .macOSOwnerPresence ? digest : nil
    }
    public func isConfirmed(digest: String, requirement: Requirement) -> Bool {
        switch requirement {
        case .legacyBiometric: return true
        case .macOSOwnerPresence: return confirmedDigest == digest
        case .unsupported: return false
        }
    }
}
