import Foundation
import CryptoKit

/// Revision 6 of docs/design/community-desktop-trust-2026-11-03.md: a Mac set up with this AgentsToZ backend joins the
/// community by itself. Three proofs travel together and the Worker checks each (cloud/screen-community/src/accessProtocol.ts):
/// the outer request is the Screen host's automatic proof, the owner proof is this Mac's own BIO key (Touch ID, or the Mac
/// password for an owner-presence key) over the exact request id, nonce and ticket, and the ticket is the one-use row this
/// Mac's backend key wrote for exactly this plan digest. None of them alone admits a Mac.
public enum CommunityAutoJoin {
    public static let ownerDomain = Data("agentstoz.community-access.auto-join/v1\0".utf8)
    /// `[1,requestId,nonce,profileId,digest,ticketId]`, byte for byte what `JSON.stringify` writes on the Worker.
    public static func ownerBytes(requestId: String, nonce: String, profileId: String, digest: String, ticketId: String) throws -> Data {
        _ = try AccessValue.id(requestId); _ = try AccessValue.id(profileId); _ = try AccessValue.id(ticketId)
        guard isDigest(digest), try ScreenCommunityRequest.decodeBase64(nonce, max: 43).count == 32 else { throw ScreenCommunityError.malformed }
        return try JSONSerialization.data(withJSONObject: [1, requestId, nonce, profileId, digest, ticketId], options: .withoutEscapingSlashes)
    }
    /// The request arguments `[plan, ticketId, ownerSignature]`.
    public static func arguments(plan: CommunityAccessPlan, ticketId: String, ownerSignature: Data) throws -> Data {
        _ = try AccessValue.id(ticketId)
        guard ownerSignature.count == 64 else { throw ScreenCommunityError.malformed }
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(plan))
        return try JSONSerialization.data(withJSONObject: [object, ticketId, ScreenCommunityRequest.base64(ownerSignature)], options: .withoutEscapingSlashes)
    }
    /// One request's identity and arguments. The owner signs the exact id and nonce the request will carry, so they are chosen
    /// here, before the request exists; the Viewer passes them unchanged to `CommunityAccessCoordinator.request(..., id:, nonce:)`.
    public struct Prepared: Sendable { public let id: UUID; public let nonce: Data; public let values: Data }
    public static func prepare(plan: CommunityAccessPlan, ticketId: String, owner: any TranscriptSigner) async throws -> Prepared {
        let id = UUID(), nonce = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        let bytes = try ownerBytes(requestId: id.uuidString.lowercased(), nonce: ScreenCommunityRequest.base64(nonce), profileId: plan.profileId,
                                   digest: plan.digest, ticketId: ticketId)
        let signature = try await owner.signature(for: ownerDomain + bytes)
        return Prepared(id: id, nonce: nonce, values: try arguments(plan: plan, ticketId: ticketId, ownerSignature: signature.rawRepresentation))
    }
    /// The Screen host signs an auto-join only when this Mac's bound BIO key already approved that exact request.
    public static func checkOwner(requestId: String, nonce: String, profileId: String, digest: String, ticketId: Any,
                                  signature: Any, biometricKey: Data) throws {
        guard let ticketId = ticketId as? String, let signature = signature as? String else { throw ScreenCommunityError.malformed }
        let bytes = try ownerBytes(requestId: requestId, nonce: nonce, profileId: profileId, digest: digest, ticketId: ticketId)
        let raw = try ScreenCommunityRequest.decodeBase64(signature, max: 86)
        guard raw.count == 64, try P256.Signing.PublicKey(x963Representation: biometricKey)
            .isValidSignature(P256.Signing.ECDSASignature(rawRepresentation: raw), for: ownerDomain + bytes) else { throw ScreenCommunityError.invalidSignature }
    }
    static func isDigest(_ value: String) -> Bool { value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) } }
}

/// Members' view of who joined by themselves (`join-notices`), newest first. A member may undo a join that came after its own.
public struct CommunityJoinNotices: Equatable, Sendable {
    public enum AutoJoin: String, Sendable { case off, on, suspended }
    public struct Notice: Equatable, Sendable {
        public let joinId: String, enrollmentId: String, name: String, change: String, at: Int64
        public let removed: Bool, isSelf: Bool, revocable: Bool
    }
    public let communityId: String, autoJoin: AutoJoin, notices: [Notice]
    public static func checked(_ reply: CommunityAccessReply, communityId: String) throws -> Self {
        guard reply.kind == "join-notices" else { throw ScreenCommunityError.wrongRequest }
        let object = try AccessValue.object(reply.value, ["communityId", "autoJoin", "notices"])
        guard object["communityId"] as? String == communityId, let mode = (object["autoJoin"] as? String).flatMap(AutoJoin.init(rawValue:)),
              let rows = object["notices"] as? [Any], rows.count <= 64 else { throw ScreenCommunityError.wrongCommunity }
        let notices = try rows.map { row -> Notice in
            let value = try AccessValue.object(row, ["joinId", "enrollmentId", "name", "change", "at", "removed", "self", "revocable"])
            guard let name = value["name"] as? String, CommunityAccessName.isValid(name), let change = value["change"] as? String, ["joined", "updated"].contains(change),
                  let removed = flag(value["removed"]), let isSelf = flag(value["self"]), let revocable = flag(value["revocable"]) else { throw ScreenCommunityError.malformed }
            return Notice(joinId: try AccessValue.id(value["joinId"] as Any), enrollmentId: try AccessValue.id(value["enrollmentId"] as Any), name: name,
                          change: change, at: try AccessValue.integer(value["at"] as Any), removed: removed, isSelf: isSelf, revocable: revocable && !removed && !isSelf)
        }
        return Self(communityId: communityId, autoJoin: mode, notices: notices)
    }
    /// The `join-revoke` answer for exactly that Mac in this community; returns the community's auto-join state after it.
    public static func revoked(_ reply: CommunityAccessReply, communityId: String, enrollmentId: String) throws -> AutoJoin {
        guard reply.kind == "join-revoked" else { throw ScreenCommunityError.wrongRequest }
        let value = try AccessValue.object(reply.value, ["communityId", "enrollmentId", "revision", "autoJoin"])
        _ = try AccessValue.integer(value["revision"] as Any)
        guard value["communityId"] as? String == communityId, value["enrollmentId"] as? String == enrollmentId,
              let mode = (value["autoJoin"] as? String).flatMap(AutoJoin.init(rawValue:)) else { throw ScreenCommunityError.wrongCommunity }
        return mode
    }
    private static func flag(_ value: Any?) -> Bool? {
        guard let value = value as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }; return value.boolValue
    }
}
