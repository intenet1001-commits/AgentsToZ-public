import Foundation
import CryptoKit
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

/// Software keys and in-memory saves only. No Keychain, TCC, XPC, real issuer or production action is touched.
enum CommunityControlChecks {
    static func testOwnerPresencePolicyVersioning() throws {
        let f = Fixture(), legacy = try f.lease()
        try check(legacy.version == 1 && legacy.authenticationPolicy == nil, "V1 remains the implicit BIO-bound certificate")
        let owner = try f.lease(edit: { $0["version"] = 2; $0["authenticationPolicy"] = "macos-owner-presence-v1" })
        try check(owner.version == 2 && owner.authenticationPolicy == "macos-owner-presence-v1" && owner.policyDigest != legacy.policyDigest,
                  "V2 explicitly binds OS-owner verification without claiming biometric success")
        for edit: (inout [String: Any]) -> Void in [
            { $0["version"] = 2 },
            { $0["authenticationPolicy"] = "macos-owner-presence-v1" },
            { $0["version"] = 2; $0["authenticationPolicy"] = "unknown" },
            { $0["version"] = 3; $0["authenticationPolicy"] = "macos-owner-presence-v1" },
            { $0["version"] = 2; $0["authenticationPolicy"] = "macos-owner-presence-v1"; $0["deviceKind"] = "mobile" }
        ] { try rejected { _ = try f.lease(edit: edit) } }
        let path = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("screen-control/Tests/Fixtures/community-macos-owner-presence-v2.json")
        let vector = try JSONSerialization.jsonObject(with: Data(contentsOf: path)) as! [String: Any]
        let a = vector["authority"] as! [String: String]
        let authority = CommunityControlAuthority(issuer: try P256.Signing.PublicKey(x963Representation: CommunityControlLease.decodeURL(a["issuerPublicKey"]!)), profileID: a["profileId"]!)
        let verified = try CommunityControlLease.verify(envelope: vector["authorizationEnvelope"] as! [String: Any], authority: authority, now: vector["now"] as! Int64)
        try check(verified.policyDigest == vector["authorizationPolicyDigest"] as? String,
                  "V2 appends the policy after the unchanged identity/capability digest array across Swift and TypeScript")
    }
    static func testSharedSoftwareGolden() throws {
        let path = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("ControlContract/community-component-golden.json")
        guard let vector = try JSONSerialization.jsonObject(with: Data(contentsOf: path)) as? [String: Any],
              let now = vector["now"] as? Int64, let issuer = vector["issuerPublicKey"] as? String,
              let profile = vector["profileId"] as? String, let sender = vector["sender"] as? [String: Any],
              let receiver = vector["receiver"] as? [String: Any], let senderEnvelope = sender["envelope"] as? [String: Any],
              let receiverEnvelope = receiver["envelope"] as? [String: Any], let transcript = vector["transcript"] as? [String: Any] else { throw ApprovalError.invalidPayload }
        let authority = CommunityControlAuthority(issuer: try P256.Signing.PublicKey(x963Representation: CommunityControlLease.decodeURL(issuer)), profileID: profile)
        let own = try CommunityControlLease.verify(envelope: senderEnvelope, requestID: sender["requestId"] as? String, authority: authority, now: now)
        let peer = try CommunityControlLease.verify(envelope: receiverEnvelope, requestID: receiver["requestId"] as? String, authority: authority, now: now)
        try check(own.policyDigest == sender["expectedPolicyDigest"] as? String && peer.policyDigest == receiver["expectedPolicyDigest"] as? String, "Unicode/slash policy values match the shared TypeScript golden")
        for (role, lease, ownEnvelope, peerEnvelope) in [("sender", own, senderEnvelope, receiverEnvelope), ("receiver", peer, receiverEnvelope, senderEnvelope)] {
            let bytes = try CommunityComponentProof.handshakeMessage(["kind": "handshake", "role": role, "transcript": transcript,
                "ownAuthorization": ownEnvelope, "peerAuthorization": peerEnvelope], authority: authority, own: lease, purpose: "teams", now: now)
            let expected = vector[role == "sender" ? "expectedSenderMessage" : "expectedReceiverMessage"] as! String
            try check(CommunityControlLease.encodeURL(bytes) == expected, "19-field transcript order and role domain match shared golden")
            let signature = try P256.Signing.ECDSASignature(rawRepresentation: CommunityControlLease.decodeURL(vector[role + "Proof"] as! String))
            let key = try P256.Signing.PublicKey(x963Representation: CommunityControlLease.decodeURL(lease.controlKey))
            try check(key.isValidSignature(signature, for: bytes), "software P1363 proof verifies across runtimes")
        }
    }
    static func testMobileHostGoldenAndStrictPeers() throws {
        let path = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("screen-control/Tests/Fixtures/community-mobile-control-v2.json")
        let vector = try JSONSerialization.jsonObject(with: Data(contentsOf: path)) as! [String: Any], now = vector["now"] as! Int64
        let a = vector["authority"] as! [String: String], envelopes = vector["envelopes"] as! [String: [String: Any]], transcript = vector["transcript"] as! [String: Any]
        let authority = CommunityControlAuthority(issuer: try P256.Signing.PublicKey(x963Representation: CommunityControlLease.decodeURL(a["issuerPublicKey"]!)), profileID: a["profileId"]!, origin: URL(string: a["origin"]!))
        let own = try CommunityControlLease.verify(envelope: envelopes["receiver"]!, authority: authority, now: now)
        let payload: [String: Any] = ["kind": "mobile-host-handshake", "transcript": transcript, "ownAuthorization": envelopes["receiver"]!, "controllerAuthorization": envelopes["mobile"]!, "controllerUseSession": envelopes["use"]!]
        let bytes = try CommunityComponentProof.mobileHostHandshakeMessage(payload, authority: authority, own: own, purpose: "mobile-agent", now: now)
        try check(bytes.map { String(format: "%02x", $0) }.joined() == (vector["proofBytesHex"] as! [String: String])["host"], "24-field transcript and mobile/use policy match shared Swift/TS golden")
        let signature = try P256.Signing.ECDSASignature(rawRepresentation: CommunityControlLease.decodeURL((vector["signatures"] as! [String: String])["host"]!))
        let key = try P256.Signing.PublicKey(x963Representation: CommunityControlLease.decodeURL(own.controlKey))
        try check(key.isValidSignature(signature, for: bytes), "host software signature verifies without any native private key")

        // The Worker echoes the component-session request ID in the envelope, independently of the live session ID.
        let issuerScalar = (vector["softwareKeyScalars"] as! [String: UInt8])["issuer"]!
        let issuer = try P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 0, count: 31) + Data([issuerScalar]))
        var session = vector["useSession"] as! [String: Any]
        let requestID = "10000000-0000-4000-8000-000000000042"
        func controllerSessionEnvelope(_ session: [String: Any]) throws -> [String: String] {
            let encoded = try JSONSerialization.data(withJSONObject: [2, "session", requestID, now, session])
            let signature = try issuer.signature(for: Data("agentstoz.community-access.response/v2\0".utf8) + encoded)
            return ["payload": CommunityControlLease.encodeURL(encoded), "signature": CommunityControlLease.encodeURL(signature.rawRepresentation)]
        }
        var lookup = payload
        lookup["controllerUseSession"] = try controllerSessionEnvelope(session)
        let lookupBytes = try CommunityComponentProof.mobileHostHandshakeMessage(lookup, authority: authority, own: own, purpose: "mobile-agent", now: now)
        try check(lookupBytes == bytes, "a live component-session lookup signs the same transcript with an independent request ID")
        session["sessionId"] = "10000000-0000-4000-8000-000000000043"
        lookup["controllerUseSession"] = try controllerSessionEnvelope(session)
        try rejected { _ = try CommunityComponentProof.mobileHostHandshakeMessage(lookup, authority: authority, own: own, purpose: "mobile-agent", now: now) }

        for field in ["senderUsePublicKey", "senderPolicyDigest", "receiverPolicyDigest", "senderUsePolicyDigest", "receiverInstance", "senderConnectionId", "purpose", "senderKind"] {
            var t = transcript; t[field] = "changed"; var value = payload; value["transcript"] = t
            try rejected { _ = try CommunityComponentProof.mobileHostHandshakeMessage(value, authority: authority, own: own, purpose: "mobile-agent", now: now) }
        }
        for edit: (inout [String: Any]) -> Void in [{ $0["role"] = "client" }, { $0["controllerAuthorization"] = envelopes["receiver"]! }, { $0["controllerUseSession"] = envelopes["mobile"]! }] {
            var value = payload; edit(&value); try rejected { _ = try CommunityComponentProof.mobileHostHandshakeMessage(value, authority: authority, own: own, purpose: "mobile-agent", now: now) }
        }
        try rejected { _ = try CommunityComponentProof.mobileHostHandshakeMessage(payload, authority: authority, own: own, purpose: "agent", now: now) }
        try rejected { _ = try CommunityComponentProof.mobileHostHandshakeMessage(payload, authority: authority, own: own, purpose: "mobile-agent", now: now + 90_000) }
    }
    static func testIssuerNameParity() throws {
        let f = Fixture()
        for name in [String(repeating: "a", count: 64), String(repeating: "a", count: 65), String(repeating: "a", count: 120), String(repeating: "가", count: 40), "Mac / 회사"] { _ = try f.lease(edit: { $0["name"] = name }) }
        for name in [String(repeating: "a", count: 121), String(repeating: "가", count: 40) + "a", "a\u{0}", "a\u{85}", "a\u{7f}", "a\u{200b}", "a\u{200d}", "a\u{202e}"] { try rejected { _ = try f.lease(edit: { $0["name"] = name }) } }
    }
    struct Fixture {
        let now: Int64 = 1_793_622_000_000
        let issuer = P256.Signing.PrivateKey()
        let key = P256.Signing.PrivateKey()
        let host = P256.Signing.PrivateKey()
        let bio = P256.Signing.PrivateKey()
        let operation = P256.Signing.PrivateKey()
        let profile = "11111111-1111-4111-8111-111111111111"
        let device = "22222222-2222-4222-8222-222222222222"
        let agentDevice = "66666666-6666-4666-8666-666666666666"
        let id = "33333333-3333-4333-8333-333333333333"
        let owner = ControlOwner(pid: 100, start: 1)
        var authority: CommunityControlAuthority { CommunityControlAuthority(issuer: issuer.publicKey, profileID: profile) }
        var point: String { CommunityControlLease.encodeURL(key.publicKey.x963Representation) }
        var binding: CommunityControlBinding { CommunityControlBinding(profileID: profile, deviceID: device, publicKey: point, agentDeviceID: agentDevice) }
        func envelope(revision: Int64 = 1, epoch: Int64 = 1, at: Int64? = nil,
                      edit: (inout [String: Any]) -> Void = { _ in }, domain: String = "agentstoz.community-access.response/v2\0") throws -> [String: Any] {
            let clock = at ?? now
            var body: [String: Any] = ["version": 1, "communityId": "44444444-4444-4444-8444-444444444444", "profileId": profile,
                "enrollmentId": "55555555-5555-4555-8555-555555555555", "deviceId": device, "deviceKind": "desktop", "name": "Fixture Mac",
                "agentDeviceId": agentDevice, "hostPublicKey": CommunityControlLease.encodeURL(host.publicKey.x963Representation),
                "publicKey": CommunityControlLease.encodeURL(operation.publicKey.x963Representation),
                "biometricPublicKey": CommunityControlLease.encodeURL(bio.publicKey.x963Representation), "controlKey": point,
                "capabilities": ["agent.communicate", "computer-use.agent-settings"], "revision": revision, "keyEpoch": epoch,
                "issuedAt": clock, "expiresAt": clock + 90_000]
            edit(&body)
            let bytes = try JSONSerialization.data(withJSONObject: [2, "authorization", id, clock, body])
            return ["payload": CommunityControlLease.encodeURL(bytes),
                    "signature": CommunityControlLease.encodeURL(try issuer.signature(for: Data(domain.utf8) + bytes).rawRepresentation)]
        }
        func lease(revision: Int64 = 1, epoch: Int64 = 1, at: Int64? = nil,
                   edit: (inout [String: Any]) -> Void = { _ in }) throws -> CommunityControlLease {
            try CommunityControlLease.verify(envelope: envelope(revision: revision, epoch: epoch, at: at, edit: edit),
                requestID: id, authority: authority, now: at ?? now)
        }
    }
    static func rejected(_ body: () throws -> Void) throws {
        do { try body() } catch { return }
        throw CheckFailure(description: "untrusted community data was accepted")
    }
    static func testIssuerRequestAndDomain() throws {
        let f = Fixture(), envelope = try f.envelope()
        let lease = try CommunityControlLease.verify(envelope: envelope, requestID: f.id, authority: f.authority, now: f.now)
        try check(lease.controlKey == f.point && lease.capabilities == [.agentSettings, .agentCommunicate], "verified purposes stay distinct from desktop permissions")
        try rejected { _ = try CommunityControlLease.verify(envelope: envelope, requestID: f.device, authority: f.authority, now: f.now) }
        try rejected { _ = try CommunityControlLease.verify(envelope: envelope, requestID: f.id,
            authority: CommunityControlAuthority(issuer: P256.Signing.PrivateKey().publicKey, profileID: f.profile), now: f.now) }
        try rejected { _ = try CommunityControlLease.verify(envelope: f.envelope(domain: "agentstoz.screen-community.response/v1\0"), requestID: f.id, authority: f.authority, now: f.now) }
        try rejected { _ = try CommunityControlLease.verify(envelope: envelope.merging(["hostSignature": "extra"], uniquingKeysWith: { _, b in b }), requestID: f.id, authority: f.authority, now: f.now) }
    }
    static func testShapesAndLifetime() throws {
        let f = Fixture()
        let recognized=try f.lease { $0["capabilities"]=["screen.view","computer-use.agent-settings","screen.desktop-trust"] }
        try check(recognized.capabilities == [.agentSettings],"Screen trust recognition grants no general desktop, browser, Teams or agent capability")
        try rejected { _=try f.lease { $0["capabilities"]=["screen.desktop-trust"] } }
        let delegated=try f.lease { $0["capabilities"]=["screen.receive.view","screen.receive.control","computer-use.agent-settings","screen.desktop-trust","screen.owner-delegation"] }
        try check(delegated.capabilities == [.agentSettings],"Target-scoped owner delegation recognition adds no Computer Use or desktop grant")
        let screenOnly=try f.lease { $0["capabilities"]=["screen.receive.view","screen.receive.control","screen.desktop-trust","screen.owner-delegation"] }
        try check(screenOnly.capabilities.isEmpty,"Screen-only delegation has no Control component capability")
        try rejected { _=try f.lease { $0["capabilities"]=["screen.receive.view","screen.desktop-trust","screen.owner-delegation"] } }
        for edit: (inout [String: Any]) -> Void in [
            { $0["controlKey"] = NSNull() }, { $0["extra"] = true }, { $0["revision"] = true }, { $0["keyEpoch"] = 1.5 },
            { $0["deviceKind"] = "mobile" }, { $0["capabilities"] = ["computer-use.agent-settings", "agent.communicate"] },
            { $0["capabilities"] = ["screen.control"] }, { $0["capabilities"] = ["arbitrary.desktop"] },
            { $0["publicKey"] = $0["controlKey"] }, { $0["expiresAt"] = f.now }, { $0["expiresAt"] = f.now + 90_001 }
        ] { try rejected { _ = try f.lease(edit: edit) } }
        try rejected { _ = try CommunityControlLease.verify(envelope: f.envelope(), requestID: f.id, authority: f.authority, now: f.now + 90_001) }
    }
    static func testCandidateIsNotAuthorityAndLocalBinding() throws {
        let f = Fixture(), state = CommunityControlState(binding: Fixture().binding)
        try expectCode("community-not-authorized") { _ = try state.authorize(.agentSettings, owner: f.owner, now: f.now, tick: 10, personHoldsControl: false) }
        try expectCode("community-binding-refused") { try state.install(f.lease(), localPublicKey: f.point, owner: f.owner, now: f.now, tick: 10, save: { _ in }) }
        let own = CommunityControlState(binding: f.binding)
        try expectCode("community-binding-refused") { try own.install(f.lease(), localPublicKey: Fixture().point, owner: f.owner, now: f.now, tick: 10, save: { _ in }) }
    }
    static func testPurposeOwnerHoldAndDeadline() throws {
        let f = Fixture(), state = CommunityControlState(binding: f.binding)
        try state.install(f.lease(), localPublicKey: f.point, owner: f.owner, now: f.now, tick: 10, save: { _ in })
        _ = try state.authorize(.agentSettings, owner: f.owner, now: f.now, tick: 11, personHoldsControl: false)
        try expectCode("community-not-authorized") { _ = try state.authorize(.browser, owner: f.owner, now: f.now, tick: 11, personHoldsControl: false) }
        try expectCode("community-not-authorized") { _ = try state.authorize(.agentSettings, owner: ControlOwner(pid: 100, start: 2), now: f.now, tick: 11, personHoldsControl: false) }
        try expectCode("community-not-authorized") { _ = try state.authorize(.agentSettings, owner: f.owner, now: f.now, tick: 11, personHoldsControl: true) }
        try expectCode("community-not-authorized") { _ = try state.authorize(.agentSettings, owner: f.owner, now: f.now, tick: 9, personHoldsControl: false) }
        try expectCode("community-not-authorized") { _ = try state.authorize(.agentSettings, owner: f.owner, now: f.now, tick: 100, personHoldsControl: false) }
        try expectCode("community-not-authorized") { _ = try state.authorize(.agentSettings, owner: f.owner, now: f.now + 90_000, tick: 12, personHoldsControl: false) }
    }
    /// 2026-11-06, 3호 measured 0.38 s behind the issuer: a 90 s lease stamped by an issuer whose clock runs ahead of this
    /// Mac was refused on install whenever it came back faster than that lag. It installs now; local use stays ≤ 90 s.
    static func testIssuerClockAheadOfThisMacStillInstalls() throws {
        let f = Fixture(), state = CommunityControlState(binding: f.binding)
        // The issuer is 400 ms ahead and the reply took 20 ms: this Mac reads now = issuedAt - 380.
        let ahead = try CommunityControlLease.verify(envelope: f.envelope(at: f.now + 400), requestID: f.id, authority: f.authority, now: f.now + 20)
        try state.install(ahead, localPublicKey: f.point, owner: f.owner, now: f.now + 20, tick: 10, save: { _ in })
        _ = try state.authorize(.agentSettings, owner: f.owner, now: f.now + 20, tick: 99.9, personHoldsControl: false)
        try expectCode("community-not-authorized") { _ = try state.authorize(.agentSettings, owner: f.owner, now: f.now + 20, tick: 100, personHoldsControl: false) }
        // Still refused: a lease longer than 90 s from its own issuedAt, and one issued more than 60 s in this Mac's future.
        let long = try CommunityControlLease.verify(envelope: f.envelope(at: f.now), requestID: f.id, authority: f.authority, now: f.now)
        try check(long.expiresAt == long.issuedAt + 90_000, "the fixture lease is exactly 90 s from its issuedAt")
        let later = CommunityControlState(binding: f.binding)
        try expectCode("community-binding-refused") { try later.install(try f.lease(at: f.now + 60_001), localPublicKey: f.point, owner: f.owner, now: f.now, tick: 10, save: { _ in }) }
    }
    /// 2026-11-07: two refreshes raced and the older reply reached Control second. It is never installed, but a refresh
    /// carrying the installed policy is answered as superseded while the newer lease is usable; anything else still refuses.
    static func testOlderRefreshAfterNewerIsSupersededNotRefused() throws {
        let f = Fixture(), state = CommunityControlState(binding: f.binding)
        try state.install(f.lease(at: f.now + 1_000), localPublicKey: f.point, owner: f.owner, now: f.now + 1_000, tick: 10, save: { _ in })
        var saves = 0
        let older = try f.lease(at: f.now)
        try check(try state.install(older, localPublicKey: f.point, owner: f.owner, now: f.now + 1_000, tick: 11,
                                    allowSuperseded: true, save: { _ in saves += 1 }) == false, "an older refresh is answered as superseded")
        try check(saves == 0 && state.binding.newestIssuedAt == f.now + 1_000, "the older lease is neither saved nor installed")
        // The newer lease stays the active one, and the same refresh is accepted again at tick 12 (the control case for
        // the refusals below, which differ from it in one way each).
        _ = try state.authorize(.agentSettings, owner: f.owner, now: f.now + 1_000, tick: 11, personHoldsControl: false)
        try check(try state.install(older, localPublicKey: f.point, owner: f.owner, now: f.now + 1_000, tick: 12,
                                    allowSuperseded: true, save: { _ in }) == false, "the same refresh is superseded again")
        // Registration never answers superseded.
        try expectCode("community-binding-refused") { try state.install(older, localPublicKey: f.point, owner: f.owner, now: f.now + 1_000, tick: 12, save: { _ in }) }
        // A different policy, another owner, or a newer lease no longer usable: still refused.
        let otherPolicy = try f.lease(at: f.now, edit: { $0["capabilities"] = ["agent.communicate"] })
        try expectCode("community-binding-refused") { try state.install(otherPolicy, localPublicKey: f.point, owner: f.owner, now: f.now + 1_000, tick: 12, allowSuperseded: true, save: { _ in }) }
        try expectCode("community-binding-refused") { try state.install(older, localPublicKey: f.point, owner: ControlOwner(pid: 100, start: 2), now: f.now + 1_000, tick: 12, allowSuperseded: true, save: { _ in }) }
        try expectCode("community-binding-refused") { try state.install(older, localPublicKey: f.point, owner: f.owner, now: f.now + 1_000, tick: 100, allowSuperseded: true, save: { _ in }) }
        // After the person turns the connection off, an older refresh cannot claim the lease is fine.
        try state.disable { _ in }
        try expectCode("community-binding-refused") { try state.install(older, localPublicKey: f.point, owner: f.owner, now: f.now + 1_000, tick: 13, allowSuperseded: true, save: { _ in }) }
    }
    static func testRollbackAndLocalOffSurviveRestart() throws {
        let f = Fixture(), state = CommunityControlState(binding: f.binding)
        try state.install(f.lease(revision: 2, epoch: 2), localPublicKey: f.point, owner: f.owner, now: f.now, tick: 10, save: { _ in })
        try expectCode("community-binding-refused") { try state.install(f.lease(), localPublicKey: f.point, owner: f.owner, now: f.now, tick: 10, save: { _ in }) }
        try expectCode("community-binding-refused") { try state.install(f.lease(revision: 2, epoch: 2, edit: { $0["capabilities"] = ["computer-use.browser"] }), localPublicKey: f.point, owner: f.owner, now: f.now, tick: 10, save: { _ in }) }
        var record = state.binding
        try state.disable { record = $0 }
        let restarted = CommunityControlState(binding: try JSONDecoder().decode(CommunityControlBinding.self, from: JSONEncoder().encode(record)))
        try expectCode("community-binding-refused") { try restarted.install(f.lease(revision: 2, epoch: 2, at: f.now + 10_000), localPublicKey: f.point, owner: f.owner, now: f.now + 10_000, tick: 20, save: { _ in }) }
        try restarted.install(f.lease(revision: 3, epoch: 2, at: f.now + 10_000), localPublicKey: f.point, owner: f.owner, now: f.now + 10_000, tick: 20, save: { _ in })
        _ = try restarted.authorize(.agentSettings, owner: f.owner, now: f.now + 10_000, tick: 21, personHoldsControl: false)
    }
    /// 2026-11-06: 「커뮤니티 연결 끄기」 pressed in a second Control process (the settings window opened from Finder) reaches
    /// the process serving requests through the stored record. A stored record can raise the fence, never lower it, and
    /// only a new management-approved revision turns the connection back on.
    static func testStoredOffFenceIsAdoptedNeverLifted() throws {
        let f = Fixture(), serving = CommunityControlState(binding: f.binding)
        try serving.install(f.lease(), localPublicKey: f.point, owner: f.owner, now: f.now, tick: 10, save: { _ in })
        _ = try serving.authorize(.agentSettings, owner: f.owner, now: f.now, tick: 11, personHoldsControl: false)
        let before = serving.binding, window = CommunityControlState(binding: serving.binding)
        try check(before.matchesReceivingRegistration(window.binding), "current matching registration can receive")
        var stored = window.binding
        try window.disable { stored = $0 }
        try check(stored.locallyOff && !serving.binding.locallyOff, "the window's off is in the store until the serving process adopts it")
        try check(!before.matchesReceivingRegistration(stored), "a direct scope request must refuse an off written by another process")
        let foreign = CommunityControlState(binding: Fixture().binding)
        var other = foreign.binding
        try foreign.disable { other = $0 }
        serving.adoptOffFence(from: other)
        _ = try serving.authorize(.agentSettings, owner: f.owner, now: f.now, tick: 12, personHoldsControl: false)
        serving.adoptOffFence(from: stored)
        try check(serving.binding.locallyOff && serving.status["localOff"] as? Bool == true, "the serving process reports the adopted off")
        try expectCode("community-not-authorized") { _ = try serving.authorize(.agentSettings, owner: f.owner, now: f.now, tick: 13, personHoldsControl: false) }
        try check(!serving.mayRefresh(.agentCommunicate), "an adopted off blocks refresh like a local one")
        try expectCode("community-binding-refused") { try serving.install(f.lease(at: f.now + 1_000), localPublicKey: f.point, owner: f.owner, now: f.now + 1_000, tick: 14, save: { _ in }) }
        serving.adoptOffFence(from: before)
        try check(serving.binding.locallyOff, "an older stored record never lowers the fence")
        try serving.install(f.lease(revision: 2, at: f.now + 2_000), localPublicKey: f.point, owner: f.owner, now: f.now + 2_000, tick: 15, save: { _ in })
        try check(!serving.binding.locallyOff, "a new approved revision turns it back on")
        try check(!before.matchesReceivingRegistration(serving.binding), "an earlier revision cannot receive during re-enrollment")
        _ = try serving.authorize(.agentSettings, owner: f.owner, now: f.now + 2_000, tick: 16, personHoldsControl: false)
    }
    static func testRenewalAndStorageFailure() throws {
        let f = Fixture(), state = CommunityControlState(binding: f.binding)
        try rejected { try state.install(f.lease(), localPublicKey: f.point, owner: f.owner, now: f.now, tick: 1, save: { _ in throw CheckFailure(description: "write failed") }) }
        try expectCode("community-not-authorized") { _ = try state.authorize(.agentSettings, owner: f.owner, now: f.now, tick: 2, personHoldsControl: false) }
        try state.install(f.lease(), localPublicKey: f.point, owner: f.owner, now: f.now, tick: 3, save: { _ in })
        try state.install(f.lease(at: f.now + 20_000), localPublicKey: f.point, owner: f.owner, now: f.now + 20_000, tick: 23, save: { _ in })
        try expectCode("community-binding-refused") { try state.install(f.lease(), localPublicKey: f.point, owner: f.owner, now: f.now + 20_000, tick: 23, save: { _ in }) }
        try rejected { try state.disable(save: { _ in throw CheckFailure(description: "write failed") }) }
        try expectCode("community-not-authorized") { _ = try state.authorize(.agentSettings, owner: f.owner, now: f.now + 20_000, tick: 24, personHoldsControl: false) }
        let restarted = CommunityControlState(binding: state.binding)
        try expectCode("community-not-authorized") { _ = try restarted.authorize(.agentSettings, owner: f.owner, now: f.now + 20_000, tick: 24, personHoldsControl: false) }
    }
    static func testManagementProtocolIsClosed() throws {
        let f = Fixture()
        let samples: [[String: Any]] = [["op": "community-status"], ["op": "community-prepare", "profileId": f.profile, "deviceId": f.device, "agentDeviceId": f.agentDevice],
            ["op": "community-install", "requestId": f.id, "envelope": try f.envelope()], ["op": "community-authorize", "capability": "computer-use.browser"], ["op": "community-disable"]]
        for sample in samples {
            var request = sample; request["v"] = 3; request["channel"] = "management"
            _ = try CommunityControlRequest.decode(JSONSerialization.data(withJSONObject: request))
            for change in [["channel": "agent"], ["v": 2], ["extra": true]] as [[String: Any]] {
                try rejected { _ = try CommunityControlRequest.decode(JSONSerialization.data(withJSONObject: request.merging(change, uniquingKeysWith: { _, b in b }))) }
            }
        }
        try check(StandingAllowance.covers(.desktop), "legacy standing remains independent")
        try rejected { _ = try CommunityControlRequest.decode(JSONSerialization.data(withJSONObject: ["v": 3, "channel": "management", "op": "community-authorize", "capability": "screen.control"])) }
        // The phone-control purposes reach Control (they died as invalid-request until 2026-11-18); the kind stays paired.
        func sign(_ purpose: String, _ kind: String) throws -> Data {
            try JSONSerialization.data(withJSONObject: ["v": 3, "channel": "management", "op": "community-sign", "purpose": purpose, "payload": ["kind": kind]])
        }
        for purpose in ["mobile-agent", "mobile-teams", "mobile-agent-settings", "mobile-browser"] {
            for kind in ["access", "relay-bind", "mobile-host-handshake"] { _ = try CommunityControlRequest.decode(sign(purpose, kind)) }
            try rejected { _ = try CommunityControlRequest.decode(sign(purpose, "handshake")) }
        }
        for purpose in ["agent", "teams"] {
            for kind in ["access", "relay-bind", "handshake"] { _ = try CommunityControlRequest.decode(sign(purpose, kind)) }
            try rejected { _ = try CommunityControlRequest.decode(sign(purpose, "mobile-host-handshake")) }
        }
        try rejected { _ = try CommunityControlRequest.decode(sign("mobile-screen", "access")) }
        // 기기 간 결재: an approval challenge is signed for the phone OPS channel only.
        _ = try CommunityControlRequest.decode(sign("mobile-agent", "approval-challenge"))
        for purpose in ["agent", "teams", "mobile-teams", "mobile-agent-settings", "mobile-browser"] {
            try rejected { _ = try CommunityControlRequest.decode(sign(purpose, "approval-challenge")) }
        }
    }
    /// 기기 간 결재 (2026-12-11): Control rebuilds the receiving Mac's challenge bytes exactly as the Mac's golden file
    /// (tests/fixtures/cross-device-approval-v1.json) has them, and refuses a challenge for another Mac, a stale one, an
    /// AI-rooted irreversible step and any extra field — the control key never signs bytes the sidecar chose.
    static func testApprovalChallengeBytesMatchTheMacGoldenAndAreClosed() throws {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent(), fixture: URL?
        for _ in 0..<8 {
            let candidate = directory.appendingPathComponent("tests/fixtures/cross-device-approval-v1.json")
            if FileManager.default.fileExists(atPath: candidate.path) { fixture = candidate; break }
            directory = directory.deletingLastPathComponent()
        }
        let url = fixture ?? URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("tests/fixtures/cross-device-approval-v1.json")
        guard let file = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any],
              let challenge = file["challenge"] as? [String: Any], let golden = file["challengeHex"] as? String else { throw CheckFailure(description: "fixture") }
        let own = challenge["executorDeviceId"] as! String, now = CommunityControlLease.integer(challenge["issuedAt"])!
        let bytes = try CommunityComponentProof.approvalChallengeBytes(["kind": "approval-challenge", "challenge": challenge], ownDeviceID: own, now: now)
        try check(bytes.map { String(format: "%02x", $0) }.joined() == golden, "approval challenge bytes differ from the Mac's golden")
        let cases: [([String: Any], String, Int64)] = [
            (challenge, "00000000-0000-4000-8000-000000000099", now),
            (challenge, own, now + 120_000),
            (challenge.merging(["rootKind": "agent"]) { $1 }, own, now),
            (challenge.merging(["extra": 1]) { $1 }, own, now),
            (challenge.merging(["summary": "조용\u{202E}한"]) { $1 }, own, now),
            (challenge.merging(["expiresAt": now + 600_000]) { $1 }, own, now),
            (challenge.merging(["originDeviceId": own]) { $1 }, own, now),
        ]
        for (value, device, at) in cases {
            try rejected { _ = try CommunityComponentProof.approvalChallengeBytes(["kind": "approval-challenge", "challenge": value], ownDeviceID: device, now: at) }
        }
        try rejected { _ = try CommunityComponentProof.approvalChallengeBytes(["kind": "approval-challenge", "challenge": challenge, "bytes": "AA"], ownDeviceID: own, now: now) }
        try rejected { _ = try CommunityComponentProof.approvalChallengeBytes(["kind": "handshake", "challenge": challenge], ownDeviceID: own, now: now) }
    }
    static func testComponentSigningHasClosedPurposeAndSubject() throws {
        let f = Fixture(), lease = try f.lease(), state = CommunityControlState(binding: f.binding)
        try check(!state.mayRefresh(.agentCommunicate), "a prepared key cannot sign its own enrollment")
        try state.install(lease, localPublicKey: f.point, owner: f.owner, now: f.now, tick: 1, save: { _ in })
        try check(state.mayRefresh(.agentCommunicate) && !state.mayRefresh(.teamsRun), "only already selected component purpose may refresh")
        let nonce = CommunityControlLease.encodeURL(Data(repeating: 1, count: 32))
        let request: [String: Any] = ["operation": "component-status", "requestId": f.id, "observedAt": f.now, "nonce": nonce,
            "actor": lease.enrollmentID, "args": [lease.communityID]]
        let payload: [String: Any] = ["kind": "access", "request": request]
        let bytes = try CommunityComponentProof.accessBytes(payload, communityID: lease.communityID, enrollmentID: lease.enrollmentID, purpose: "agent", now: f.now)
        let fields = try JSONSerialization.jsonObject(with: bytes) as! [Any]
        try check(fields[1] as? String == "component-status" && fields[5] as? String == lease.enrollmentID, "typed signed envelope binds exact subject")
        for edit: (inout [String: Any]) -> Void in [{ $0["operation"] = "approve" }, { $0["actor"] = f.device },
            { $0["args"] = [f.profile] }, { $0["nonce"] = "arbitrary bytes" }, { $0["extra"] = true }] {
            var changed = request; edit(&changed)
            try rejected { _ = try CommunityComponentProof.accessBytes(["kind": "access", "request": changed], communityID: lease.communityID, enrollmentID: lease.enrollmentID, purpose: "agent", now: f.now) }
        }
        try rejected { _ = try CommunityComponentProof.capability("screen") }
        try state.disable(save: { _ in });try check(!state.mayRefresh(.agentCommunicate), "local off blocks even an expired-lease refresh")
    }
    static func testComponentHandshakeBindsBothCertificatesAndPortalIDs() throws {
        let f = Fixture(), g = Fixture(), own = try f.lease()
        let peerDevice = "77777777-7777-4777-8777-777777777777", peerAgent = "88888888-8888-4888-8888-888888888888", peerEnrollment = "99999999-9999-4999-8999-999999999999"
        let peerEnvelope = try f.envelope(edit: { $0["deviceId"] = peerDevice; $0["agentDeviceId"] = peerAgent; $0["enrollmentId"] = peerEnrollment; $0["controlKey"] = g.point })
        let peer = try CommunityControlLease.verify(envelope: peerEnvelope, authority: f.authority, now: f.now)
        let t: [String: Any] = ["version": 1, "purpose": "agent", "profileId": f.profile, "communityId": own.communityID,
            "senderDeviceId": own.deviceID, "receiverDeviceId": peer.deviceID, "senderAgentDeviceId": f.agentDevice, "receiverAgentDeviceId": peerAgent,
            "senderEnrollmentId": own.enrollmentID, "receiverEnrollmentId": peerEnrollment, "senderCertificateHash": own.policyDigest, "receiverCertificateHash": peer.policyDigest,
            "session": String(repeating: "a", count: 32), "instance": String(repeating: "b", count: 32), "receiverBootId": String(repeating: "c", count: 32),
            "senderEphemeral": CommunityControlLease.encodeURL(f.host.publicKey.x963Representation), "receiverEphemeral": CommunityControlLease.encodeURL(g.host.publicKey.x963Representation),
            "senderNonce": CommunityControlLease.encodeURL(Data(repeating: 1, count: 32)), "receiverNonce": CommunityControlLease.encodeURL(Data(repeating: 2, count: 32))]
        let p: [String: Any] = ["kind": "handshake", "role": "sender", "transcript": t, "ownAuthorization": try f.envelope(), "peerAuthorization": peerEnvelope]
        let bytes = try CommunityComponentProof.handshakeMessage(p, authority: f.authority, own: own, purpose: "agent", now: f.now)
        try check(bytes.starts(with: Data("agentstoz.community-component.handshake/v1\0sender\0".utf8)), "signer role is in the signature domain")
        for edit: (inout [String: Any]) -> Void in [{ $0["senderAgentDeviceId"] = peerAgent }, { $0["receiverCertificateHash"] = String(repeating: "0", count: 64) },
            { $0["senderEphemeral"] = $0["receiverEphemeral"] }, { $0["purpose"] = "teams" }, { $0["extra"] = "bytes" }] {
            var changed = t; edit(&changed);var payload = p;payload["transcript"] = changed
            try rejected { _ = try CommunityComponentProof.handshakeMessage(payload, authority: f.authority, own: own, purpose: "agent", now: f.now) }
        }
        var reflected = p;reflected["role"] = "receiver"
        try rejected { _ = try CommunityComponentProof.handshakeMessage(reflected, authority: f.authority, own: own, purpose: "agent", now: f.now) }
    }
}
