#if !CORE_CHECKS
import XCTest
import Foundation
import CryptoKit
@testable import ScreenControlCore

/// Software issuers/keys only. No LAContext, SE, keychain, IPC, network or installed apps.
final class CommunityOwnerVerificationPolicyChecks: XCTestCase {
    private func fixture() throws -> [String: Any] {
        let path = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Fixtures/community-macos-owner-presence-v2.json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: path)) as? [String: Any])
    }
    private func authority(_ fixture: [String: Any]) throws -> ScreenCommunityAuthority {
        let value = try XCTUnwrap(fixture["authority"] as? [String: String])
        return try .init(origin: URL(string: value["origin"]!)!,
            issuer: P256.Signing.PublicKey(x963Representation: AccessValue.key(value["issuerPublicKey"]!)), profileID: value["profileId"]!)
    }
    func testSharedV2PlanAuthorizationAndDirectoryBindTheExplicitPolicy() throws {
        let f = try fixture(), plan = try CommunityAccessPlan.checked(f["plan"]!), authority = try authority(f)
        let now = Date(timeIntervalSince1970: (f["now"] as! Double) / 1000)
        XCTAssertEqual(plan.version, 2); XCTAssertEqual(plan.authenticationPolicy, "macos-owner-presence-v1")
        XCTAssertEqual(plan.ownerVerificationPolicy, .macOSOwnerPresence)
        XCTAssertEqual(plan.ownerVerificationKey, plan.biometricKey)
        XCTAssertEqual(try plan.digest, f["planDigest"] as? String)
        let envelope = try JSONDecoder().decode(ScreenCommunityEnvelope.self, from: JSONSerialization.data(withJSONObject: f["authorizationEnvelope"]!))
        let auth = try CommunityAccessReply.verify(envelope, authority: authority, now: now).authorization(authority: authority, now: now)
        XCTAssertEqual(auth.body.version, 2); XCTAssertEqual(auth.body.authenticationPolicy, plan.authenticationPolicy)
        XCTAssertEqual(auth.body.ownerVerificationKey, auth.body.biometricPublicKey)
        XCTAssertEqual(try CommunityMobileControlPolicy.authorizationDigest(auth), f["authorizationPolicyDigest"] as? String)
        let directory = try JSONDecoder().decode(ScreenCommunityEnvelope.self, from: JSONSerialization.data(withJSONObject: f["directoryEnvelope"]!))
        XCTAssertEqual(try CommunityAccessReply.verify(directory, authority: authority, now: now).directory(authority: authority, communityId: auth.body.communityId, now: now).first?.body, auth.body)
    }
    func testV2PlanRejectsMissingUnknownAndMobilePoliciesAndV1ExtraField() throws {
        let f = try fixture(), original = try XCTUnwrap(f["plan"] as? [String: Any])
        for change in [0, 1, 2, 3, 4] {
            var value = original
            switch change {
            case 0: value.removeValue(forKey: "authenticationPolicy")
            case 1: value["authenticationPolicy"] = "password-verified-by-js"
            case 2: value["kind"] = "mobile"
            case 3: value["version"] = 1
            default: value["version"] = 3
            }
            XCTAssertThrowsError(try CommunityAccessPlan.checked(value))
        }
        var legacy = original; legacy.removeValue(forKey: "authenticationPolicy"); legacy["version"] = 1
        let checked = try CommunityAccessPlan.checked(legacy)
        XCTAssertEqual(checked.ownerVerificationPolicy, .biometric)
        XCTAssertNil(try JSONSerialization.jsonObject(with: JSONEncoder().encode(checked)) as? NSNull)
        let encoded = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(checked)) as? [String: Any])
        XCTAssertNil(encoded["authenticationPolicy"]); XCTAssertEqual(encoded.count, 11)
        XCTAssertNotEqual(try checked.digest, f["planDigest"] as? String)
    }
    func testIssuerSignatureDoesNotExcuseAnInvalidOwnerPolicyClaim() throws {
        let f = try fixture(), original = try XCTUnwrap(f["authorization"] as? [String: Any])
        let issuer = P256.Signing.PrivateKey(), profile = original["profileId"] as! String
        let authority = try ScreenCommunityAuthority(origin: URL(string: "https://software.workers.dev")!, issuer: issuer.publicKey, profileID: profile)
        let at = f["now"] as! Double, now = Date(timeIntervalSince1970: at / 1000)
        func reply(_ body: [String: Any]) throws -> CommunityAccessReply {
            let bytes = try JSONSerialization.data(withJSONObject: [2, "authorization", UUID().uuidString.lowercased(), at, body])
            let signed = try issuer.signature(for: Data("agentstoz.community-access.response/v2\0".utf8) + bytes)
            let envelope = ScreenCommunityEnvelope(payload: ScreenCommunityRequest.base64(bytes), signature: ScreenCommunityRequest.base64(signed.rawRepresentation))
            return try .verify(envelope, authority: authority, now: now)
        }
        for change in [0, 1, 2, 3] {
            var body = original
            switch change {
            case 0: body.removeValue(forKey: "authenticationPolicy")
            case 1: body["authenticationPolicy"] = "unknown"
            case 2: body["deviceKind"] = "mobile"
            default: body["version"] = 1
            }
            XCTAssertThrowsError(try reply(body).authorization(authority: authority, now: now))
        }
        XCTAssertEqual(try reply(original).authorization(authority: authority, now: now).body.ownerVerificationPolicy, .macOSOwnerPresence)
        let plan = try CommunityAccessPlan.checked(f["plan"]!)
        if case .registered(let found) = try CommunityRegistrationLookup.verify(reply(original), authority: authority, plan: plan, now: now) {
            XCTAssertEqual(found.body.authenticationPolicy, plan.authenticationPolicy)
        } else { XCTFail("Exact V2 lookup must restore its own registration") }
        var legacy = original; legacy["version"] = 1; legacy.removeValue(forKey: "authenticationPolicy")
        XCTAssertEqual(try reply(legacy).authorization(authority: authority, now: now).body.ownerVerificationPolicy, .biometric)
        XCTAssertThrowsError(try CommunityRegistrationLookup.verify(reply(legacy), authority: authority, plan: plan, now: now), "Issuer-signed same-key V1 is not the staged V2 policy")
    }
}
#endif
