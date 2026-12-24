import CryptoKit
import Foundation

/// Evidence from the Mac's existing entitlement-checked resolver and its current registration
/// record. Neither a sealed publisher anchor nor a provisional record can issue a public invitation.
public struct RegisteredCommunityInviteAnchor: Sendable, Equatable {
    public let anchor: ScreenCommunityAnchor
    public let adoption: Int64

#if os(macOS)
    public init?(resolution: ScreenCommunityTrustResolution, record: ScreenCommunityAnchorRecord,
                 expectedProfileID: String) {
        guard case let .anchored(config, digest, adoption) = resolution,
              record.state == .active, ScreenCommunityTrustAnchor.valid(record),
              record.adoption == adoption, record.digest == digest, let anchor = record.anchor,
              anchor.profileId == expectedProfileID, config.profileID == expectedProfileID,
              config.origin.absoluteString == anchor.origin,
              ScreenCommunityRequest.base64(config.issuer.x963Representation) == anchor.issuerPublicKey,
              ScreenCommunityTrustAnchor.digest(anchor) == digest else { return nil }
        self.anchor = anchor
        self.adoption = adoption
    }
#endif
    // Keep memberwise initialization private on every platform.
    private init(anchor: ScreenCommunityAnchor, adoption: Int64) { self.anchor = anchor; self.adoption = adoption }
}

/// Opt-in v4 proposal transport. A QR alone contains no trusted issuer, account, or permission.
/// Existing registration scanners do not accept this format, including for controller enrollment.
public struct CommunityRegistrationInvite: @unchecked Sendable {
    private static let version = UInt16(4).bigEndianData
    private static let capability = RegistrationInvite.Capabilities.communityAnchor.rawValue.bigEndianData
    private static let acknowledgementLabel = Data("agentstoz.screen-control/v4 community registration acknowledgement".utf8)
    private let nearby: RegistrationInvite
    public let anchorDigest: Data
    public var macFingerprint: Data { nearby.macFingerprint }
    public var macName: String { nearby.macName }
    public var nearbyRegistrationService: String? { nearby.nearbyRegistrationService }
    public var registrationRelay: ScreenRelayRoute? { nearby.registrationRelay }
    public var code: RegistrationCode { nearby.code }

    /// The issuer supplies the anchor already registered on this Mac. Only a native device-registration
    /// window may be upgraded; a LAN-v1 window or a Mac-controller window never changes meaning.
    public init(nearby: RegistrationInvite, registeredAnchor: RegisteredCommunityInviteAnchor) throws {
        guard nearby.nearbyRegistrationService != nil, nearby.capabilities.isEmpty else { throw RegistrationError.malformed }
        self.nearby = nearby
        anchorDigest = ScreenCommunityTrustAnchor.digestBytes(registeredAnchor.anchor)
        guard text.utf8.count <= 2048 else { throw RegistrationError.malformed }
    }

    /// Existing strict route/identifier validation is shared with the nearby v2/v3 parser.
    public init(text: String) throws {
        guard text.utf8.count <= 2048, text.hasPrefix(RegistrationInvite.prefix),
              let bytes = try? ScreenCommunityRequest.decodeBase64(String(text.dropFirst(RegistrationInvite.prefix.count)), max: 2048),
              let fields = try? LengthPrefixed.decode(bytes, count: 16), fields[0] == Self.version,
              fields[14] == Self.capability, fields[15].count == 32 else { throw RegistrationError.malformed }
        nearby = try RegistrationInvite(nearbyFields: Array(fields.prefix(14)), capabilities: [])
        anchorDigest = fields[15]
        guard self.text == text else { throw RegistrationError.malformed }
    }

    private var fields: [Data] {
        var fields = nearby.inviteFields
        fields[0] = Self.version
        return fields + [Self.capability, anchorDigest]
    }

    public var text: String { RegistrationInvite.encode(fields) }

    /// Commit to the exact QR, including all routes and display names. The secret is never part
    /// of the public transcript; the existing proof verifies possession of it independently.
    var binding: Data {
        var publicFields = fields
        publicFields[3] = Data()
        return sha256(LengthPrefixed.encode([Data("agentstoz.screen-control/v4 community registration invite".utf8)] + publicFields))
    }

    public var bindingDigest: Data { binding }

    /// The project-scoped device key proves possession to the already approved Workroom.
    /// The record hash also binds the App Attest request to this QR and this exact key.
    public func workroomDeviceBinding(for record: RegistrationRecord) throws -> Data {
        guard record.communityInviteBinding == binding, record.codeID == code.id,
              record.macFingerprint == macFingerprint else { throw RegistrationError.mismatch }
        return LengthPrefixed.encode([Data("agentstoz.screen-control/v4 workroom device binding".utf8),
                                      binding, record.attestationClientDataHash])
    }

    func matches(_ anchor: ScreenCommunityAnchor) -> Bool {
        guard let canonical = ScreenCommunityTrustAnchor.parseAnchor(anchor.fields) else { return false }
        return ScreenCommunityTrustAnchor.digestBytes(canonical) == anchorDigest
    }

    public func record(devicePublicKey: P256.Signing.PublicKey, deviceName: String, deviceModel: String) throws -> RegistrationRecord {
        try RegistrationRecord(macFingerprint: macFingerprint, codeID: code.id, devicePublicKey: devicePublicKey,
                               deviceName: deviceName, deviceModel: deviceModel, communityInviteBinding: binding)
    }

    private func signedData(_ record: RegistrationRecord, _ anchor: ScreenCommunityAnchor) -> Data {
        LengthPrefixed.encode([Self.acknowledgementLabel, sha256(record.encoded()), Data(anchor.origin.utf8),
                               Data(anchor.issuerPublicKey.utf8), Data(anchor.profileId.utf8)])
    }

    /// Called only by the one-use RegistrationWindow after possession, expiry, device key and App Attest checks.
    func acknowledge(_ record: RegistrationRecord, anchor: ScreenCommunityAnchor, signer: any TranscriptSigner) async throws -> Data {
        guard record.communityInviteBinding == binding, matches(anchor),
              ScreenControlIdentity.fingerprint(of: signer.publicKey) == macFingerprint else { throw RegistrationError.mismatch }
        let signature = try await signer.signature(for: signedData(record, anchor)).rawRepresentation
        return LengthPrefixed.encode([Self.version, signer.publicKey.x963Representation, Data(anchor.origin.utf8),
                                      Data(anchor.issuerPublicKey.utf8), Data(anchor.profileId.utf8), signature])
    }

    /// The caller supplies the independently selected account profile. A valid response gives only
    /// the proposal for SAS/host display. It does not adopt an anchor or create a membership.
    public func openAcknowledgement(_ data: Data, for record: RegistrationRecord,
                                    expectedProfileID: String) throws -> CommunityRegistrationProposal {
        guard record.codeID == code.id, record.macFingerprint == macFingerprint,
              record.communityInviteBinding == binding else { throw RegistrationError.mismatch }
        guard data.count <= 768, let f = try? LengthPrefixed.decode(data, count: 6), f[0] == Self.version,
              f[1].count == 65, f[1].first == 4, f[5].count == 64,
              let key = try? P256.Signing.PublicKey(x963Representation: f[1]),
              let sig = try? P256.Signing.ECDSASignature(rawRepresentation: f[5]),
              let origin = String(data: f[2], encoding: .utf8), let issuer = String(data: f[3], encoding: .utf8),
              let profile = String(data: f[4], encoding: .utf8),
              let anchor = ScreenCommunityTrustAnchor.parseAnchor(["origin": origin, "issuerPublicKey": issuer, "profileId": profile])
        else { throw RegistrationError.malformed }
        guard profile == expectedProfileID, matches(anchor),
              let mac = try? PinnedMac(publicKey: key, fingerprint: macFingerprint) else { throw RegistrationError.mismatch }
        guard key.isValidSignature(sig, for: signedData(record, anchor)) else { throw RegistrationError.badAcknowledgement }
        return CommunityRegistrationProposal(anchor: anchor, sas: RegistrationProof.sas(for: record, code: code), mac: mac, record: record)
    }
}

public struct CommunityRegistrationProposal: @unchecked Sendable {
    public let anchor: ScreenCommunityAnchor
    public let sas: String
    private let mac: PinnedMac
    private let record: RegistrationRecord

    fileprivate init(anchor: ScreenCommunityAnchor, sas: String, mac: PinnedMac, record: RegistrationRecord) {
        self.anchor = anchor; self.sas = sas; self.mac = mac; self.record = record
    }

    /// The Mac must still explicitly approve the exact v4 record. The phone's biometric approval
    /// and account-scoped storage are separate steps and are deliberately not available here.
    public func verifiesMacApproval(_ approval: Data) -> Bool {
        RegistrationApproval.isValid(approval, for: record, mac: mac)
    }
}
