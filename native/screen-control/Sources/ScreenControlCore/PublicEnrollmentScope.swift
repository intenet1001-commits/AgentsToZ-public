import Foundation

/// The project origin comes from the native workspace. The signed bundled page rechecks membership
/// online and fetches these public values from the selected, SAS-approved direct Mac.
public struct PublicEnrollmentScope: Equatable, Sendable, Identifiable {
    public let project: String, portal: String, subject: String, host: String, controller: String, profile: String
    public let mac: Data, digest: Data

    public static func available(in info: [String: Any], bundleID: String?) -> Bool {
        bundleID == "com.intenet.agentstoz.mobile" &&
        info[ScreenCommunityBundleConfiguration.infoKey] == nil &&
        info["AgentsToZCommunityQA"] == nil && info["AgentsToZScreenCommunityQA"] == nil &&
        info["AgentsToZCommunityTrustV1"] as? String == "runtime"
    }

    public init?(project: String, portal: String, fields: [String: String]) {
        guard [project, portal].allSatisfy(Self.isHTTPSOrigin), Set(fields.keys) == ["subject", "host", "controller", "profileId", "screenFingerprint", "anchorDigest"],
              let subject = fields["subject"], let host = fields["host"], let controller = fields["controller"],
              let profile = fields["profileId"],
              [subject, host, controller, profile].allSatisfy({ UUID(uuidString: $0)?.uuidString.lowercased() == $0 }),
              let mac = Self.hash(fields["screenFingerprint"]), let digest = Self.hash(fields["anchorDigest"]) else { return nil }
        self.project = project; self.portal = portal; self.subject = subject; self.host = host; self.controller = controller
        self.profile = profile; self.mac = mac; self.digest = digest
    }

    public var id: String { keychainService }
    public var publicFields: [String: String] {
        ["subject": subject, "host": host, "controller": controller, "profileId": profile,
         "screenFingerprint": mac.map { String(format: "%02x", $0) }.joined(),
         "anchorDigest": digest.map { String(format: "%02x", $0) }.joined()]
    }

    private static func isHTTPSOrigin(_ origin: String) -> Bool {
        guard origin.utf8.count <= 256, let parts = URLComponents(string: origin), parts.scheme == "https", let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.port == nil, parts.percentEncodedQuery == nil,
              parts.percentEncodedFragment == nil, parts.percentEncodedPath.isEmpty,
              host.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) || $0 == 45 || $0 == 46 }) else { return false }
        return origin == "https://" + host
    }

    private static func hash(_ string: String?) -> Data? {
        guard let string, string.utf8.count == 64,
              string.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
        return Data(stride(from: 0, to: 64, by: 2).map { UInt8(string.dropFirst($0).prefix(2), radix: 16)! })
    }

    /// The direct device grant and the user's data project are part of the namespace. A later
    /// pairing never inherits an earlier controller's private keys.
    public var keychainService: String {
        let digestText = digest.map { String(format: "%02x", $0) }.joined()
        let macText = mac.map { String(format: "%02x", $0) }.joined()
        let suffix = ScreenCommunityTrustAnchor.lpDigest(["agentstoz.mobile.community-scope/v1", project, portal, subject, host, controller, macText, profile, digestText])
        return "com.intenet.agentstoz.mobile.community.scope.v1." + suffix
    }

    public func accepts(_ invite: CommunityRegistrationInvite) -> Bool { mac == invite.macFingerprint && digest == invite.anchorDigest }
}
