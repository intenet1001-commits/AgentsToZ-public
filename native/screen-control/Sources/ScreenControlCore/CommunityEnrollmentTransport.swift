#if os(macOS)
import Foundation
import CryptoKit
import Security
import Darwin

/// Management-only link to the signed Main app. It cannot open a screen session, sign bytes or submit input.
public enum CommunityEnrollmentTransport {
    public static var path: String { FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Application Support/AgentsToZ Enrollment/main.sock").path }
    private static let mainRequirement = "anchor apple generic and identifier \"com.intenet.agentstozbycs\" and certificate leaf[subject.OU] = \"DA8QKAQ2C9\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
    private static func checkMain(_ fd: Int32) throws {
        var uid: uid_t = 0, gid: gid_t = 0, token = audit_token_t(), length = socklen_t(MemoryLayout<audit_token_t>.size)
        guard getpeereid(fd, &uid, &gid) == 0, uid == getuid(),
              getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &length) == 0, length == MemoryLayout<audit_token_t>.size else { throw ScreenCommunitySocketError.wrongPeer }
        var code: SecCode?, requirement: SecRequirement?
        let audit = withUnsafeBytes(of: token) { Data($0) }
        guard SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributeAudit as String: audit] as CFDictionary, [], &code) == errSecSuccess,
              let code, SecRequirementCreateWithString(mainRequirement as CFString, [], &requirement) == errSecSuccess,
              let requirement, SecCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess else { throw ScreenCommunitySocketError.wrongPeer }
    }
    private static func call(_ request: Data, timeout: Int = 20) async throws -> Data {
        guard request.count <= 16_384 else { throw ScreenCommunityError.malformed }
        return try await Task.detached {
            let fd = socket(AF_UNIX, SOCK_STREAM, 0); guard fd >= 0 else { throw ScreenCommunitySocketError.unavailable }
            defer { Darwin.close(fd) }; ScreenCommunitySocket.configure(fd, seconds: timeout)
            var address = try ScreenCommunitySocket.address(path)
            let result = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
            guard result == 0 else { throw ScreenCommunitySocketError.unavailable }
            try checkMain(fd); try ScreenCommunitySocket.write(request, fd: fd)
            let response = try ScreenCommunitySocket.read(fd: fd)
            guard response.count <= 16_384 else { throw ScreenCommunityError.malformed }; return response
        }.value
    }
    private static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    private static func inviteRequest(_ fields: [String: String]) async throws -> [String: Any] {
        let encoded = try JSONSerialization.data(withJSONObject: fields)
        let response = try await call(encoded, timeout: 2)
        guard response.count <= 512, let reply = try JSONSerialization.jsonObject(with: response) as? [String: Any],
              let value = reply["ok"] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID(), value.boolValue
        else { throw RegistrationError.refused }
        return reply
    }

    /// Only the running, signed Main app may confirm a matching live Workroom has prepared this invitation.
    public static func openCommunityInvitation(_ invite: CommunityRegistrationInvite, profile: String) async throws {
        let reply = try await inviteRequest(["operation": "phone-invite-open", "inviteBinding": hex(invite.bindingDigest),
                                             "screenFingerprint": hex(invite.macFingerprint),
                                             "profileId": profile, "anchorDigest": hex(invite.anchorDigest)])
        guard reply.count == 1 else { throw RegistrationError.malformed }
    }

    public static func checkCommunityInvitation(_ invite: CommunityRegistrationInvite, record: RegistrationRecord, consume: Bool) async throws {
        let reply = try await inviteRequest(["operation": consume ? "phone-invite-consume" : "phone-invite-check",
                                             "inviteBinding": hex(invite.bindingDigest), "recordHash": hex(record.attestationClientDataHash),
                                             "devicePublicKey": ScreenCommunityRequest.base64(record.devicePublicKey.x963Representation)])
        try verifyCommunityDevice(receipt: reply, invite: invite, record: record)
    }

    static func verifyCommunityDevice(receipt reply: [String: Any], invite: CommunityRegistrationInvite, record: RegistrationRecord) throws {
        let payload = try invite.workroomDeviceBinding(for: record)
        guard reply.count == 2, let yes = reply["ok"] as? NSNumber, CFGetTypeID(yes) == CFBooleanGetTypeID(), yes.boolValue,
              let encoded = reply["deviceSignature"] as? String,
              let raw = try? ScreenCommunityRequest.decodeBase64(encoded, max: 86), raw.count == 64,
              let signature = try? P256.Signing.ECDSASignature(rawRepresentation: raw),
              record.devicePublicKey.isValidSignature(signature, for: payload) else { throw RegistrationError.invalidProof }
    }

    public static func closeCommunityInvitation(_ invite: CommunityRegistrationInvite) async {
        _ = try? await inviteRequest(["operation": "phone-invite-close", "inviteBinding": hex(invite.bindingDigest)])
    }

    public struct ControlCandidate: Sendable {
        public let publicKey: Data
        public let agentDeviceId: String
    }
    public static func prepareControlKey(profileID: String, deviceID: String) async throws -> ControlCandidate {
        _ = try AccessValue.id(profileID); _ = try AccessValue.id(deviceID)
        let bytes = try await call(JSONSerialization.data(withJSONObject: ["operation": "prepare", "profileId": profileID, "deviceId": deviceID]))
        let value = try JSONSerialization.jsonObject(with: bytes)
        guard let response = value as? [String: Any], response["success"] as? Bool == true else { throw ScreenCommunityError.service("CONTROL_KEY_NOT_READY") }
        let object = try AccessValue.object(value, ["success", "halted", "controlKey", "profileId", "deviceId", "agentDeviceId", "candidateOnly"])
        guard object["candidateOnly"] as? Bool == true, object["halted"] as? Bool == false,
              object["profileId"] as? String == profileID, object["deviceId"] as? String == deviceID,
              let key = object["controlKey"] as? String else { throw ScreenCommunityError.wrongCommunity }
        let agentDeviceId = try AccessValue.id(object["agentDeviceId"] as Any)
        return ControlCandidate(publicKey: try AccessValue.key(key), agentDeviceId: agentDeviceId)
    }
    /// Revision 6: the main app's backend key writes one ticket for exactly this profile, device and plan digest; only its id
    /// comes back. A refusal carries the main app's code (`not-configured`, `backend-missing`, …) as `JOIN_TICKET_<CODE>`.
    /// The ticket alone admits nothing: the Worker also needs this Mac's host proof and its own owner approval.
    public static func joinTicket(profileID: String, deviceID: String, digest: String) async throws -> String {
        _ = try AccessValue.id(profileID); _ = try AccessValue.id(deviceID)
        guard CommunityAutoJoin.isDigest(digest) else { throw ScreenCommunityError.malformed }
        let bytes = try await call(JSONSerialization.data(withJSONObject: ["operation": "join-ticket", "profileId": profileID, "deviceId": deviceID, "digest": digest]))
        return try joinTicketAnswer(bytes)
    }
    static func joinTicketAnswer(_ bytes: Data) throws -> String {
        let value = try JSONSerialization.jsonObject(with: bytes)
        guard let raw = value as? [String: Any] else { throw ScreenCommunityError.malformed }
        if raw["success"] as? Bool == true {
            let object = try AccessValue.object(value, ["success", "ticketId"])
            return try AccessValue.id(object["ticketId"] as Any)
        }
        let object = try AccessValue.object(value, ["success", "code"])
        guard let code = object["code"] as? String, code.utf8.count <= 32, code.utf8.allSatisfy({ (97...122).contains($0) || $0 == 45 }) else { throw ScreenCommunityError.malformed }
        throw ScreenCommunityError.service("JOIN_TICKET_" + code.uppercased().replacingOccurrences(of: "-", with: "_"))
    }
    /// These calls go only to the signed local Main application. The user signs the returned review ID in Viewer.
    public static func beginLocalConsent(_ authorization: CommunityAuthorization) async throws -> String {
        let answer = try await localConsentRequest(operation: "begin", authorization: authorization, receipt: nil)
        let checked = try AccessValue.object(answer, ["success", "consentId"])
        return try AccessValue.id(checked["consentId"] as Any)
    }
    public static func applyLocalConsent(_ receipt: CommunityLocalConsent.Envelope, _ authorization: CommunityAuthorization) async throws -> [String: String] {
        // Read the same receipt when an item is still running. The sidecar persists admission before applying settings.
        for attempt in 0..<5 {
            let answer = try await localConsentRequest(operation: "apply", authorization: authorization, receipt: receipt)
            let checked = try AccessValue.object(answer, ["success", "results"])
            guard let results = checked["results"] as? [String: String], !results.isEmpty, results.count <= 5,
                  results.allSatisfy({ ["agent.instructions", "agent.mcp.agy", "agent.mcp.claude", "agent.mcp.codex", "agent.mcp.hermes"].contains($0.key)
                    && ["applied", "conflict", "unavailable", "unconfirmed", "pending"].contains($0.value) }) else { throw ScreenCommunityError.malformed }
            if !results.values.contains("pending") || attempt == 4 { return results }
            try await Task.sleep(for: .milliseconds(650))
        }
        throw ScreenCommunityError.malformed
    }
    private static func localConsentRequest(operation: String, authorization: CommunityAuthorization, receipt: CommunityLocalConsent.Envelope?) async throws -> [String: Any] {
        let encoder = JSONEncoder()
        var intent: [String: Any] = ["operation": operation, "authorization": try JSONSerialization.jsonObject(with: encoder.encode(authorization.envelope))]
        if let receipt { intent["receipt"] = try JSONSerialization.jsonObject(with: encoder.encode(receipt)) }
        let data = try JSONSerialization.data(withJSONObject: ["operation": "local-consent", "intent": intent])
        let bytes = try await call(data)
        guard let answer = try JSONSerialization.jsonObject(with: bytes) as? [String: Any], answer["success"] as? Bool == true else {
            throw ScreenCommunityError.service("LOCAL_CONSENT_UNAVAILABLE")
        }
        return answer
    }
    /// Negative only. A Viewer cannot choose another identity/key or use this to create/restore authority.
    public static func disableControlAccess() async throws {
        let bytes = try await call(JSONSerialization.data(withJSONObject: ["operation": "disable"]))
        let value = try JSONSerialization.jsonObject(with: bytes)
        guard let raw = value as? [String: Any], raw["success"] as? Bool == true else { throw ScreenCommunityError.service("CONTROL_DISABLE_UNCONFIRMED") }
        let result = try AccessValue.object(value, ["success", "halted", "disabled"])
        guard result["halted"] as? Bool == false, result["disabled"] as? Bool == true else { throw ScreenCommunityError.service("CONTROL_DISABLE_UNCONFIRMED") }
    }
    public static func installControlAuthorization(_ authorization: CommunityAuthorization, authority: ScreenCommunityAuthority) async throws {
        let reply = try CommunityAccessReply.verify(authorization.envelope, authority: authority)
        let checked = try reply.authorization(authority: authority)
        guard checked.body == authorization.body, checked.body.deviceKind == .desktop, checked.body.controlKey != nil else { throw ScreenCommunityError.wrongCommunity }
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(authorization.envelope))
        let bytes = try await call(JSONSerialization.data(withJSONObject: ["operation": "install", "requestId": reply.requestId, "envelope": object]))
        guard let result = try JSONSerialization.jsonObject(with: bytes) as? [String: Any], result["success"] as? Bool == true,
              result["installed"] as? Bool == true, (result["revision"] as? NSNumber)?.int64Value == authorization.body.revision,
              (result["expiresAt"] as? NSNumber)?.int64Value == authorization.body.expiresAt else { throw ScreenCommunityError.service("CONTROL_INSTALL_NOT_READY") }
    }
}
#endif
