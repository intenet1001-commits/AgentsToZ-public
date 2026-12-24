import Foundation

/// Declared key-creation policy, not attestation of the exact authentication method the OS used.
public enum CommunityOwnerVerificationPolicy: String, Codable, Sendable, CaseIterable {
    case biometric = "legacy-biometric-v1"
    case macOSOwnerPresence = "macos-owner-presence-v1"
    public var title: String {
        switch self {
        case .biometric: "기존 생체 인증"
        case .macOSOwnerPresence: "macOS 소유자 인증(암호 허용)"
        }
    }
    public static func checked(version: Int, authenticationPolicy: String?, kind: CommunityDeviceKind) throws -> Self {
        if version == 1, authenticationPolicy == nil { return .biometric }
        if version == 2, kind == .desktop, authenticationPolicy == Self.macOSOwnerPresence.rawValue { return .macOSOwnerPresence }
        throw ScreenCommunityError.malformed
    }
}
