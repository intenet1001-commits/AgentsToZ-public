#if !CORE_CHECKS
import Foundation
import XCTest
#if os(macOS)
import CryptoKit
#endif
@testable import ScreenControlCore

final class CommunityLocalConsentChecks: XCTestCase {
    func testCommonGolden() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: root.appending(path: "tests/fixtures/community-local-consent-golden.json"))
        let golden = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let current = try binding(golden["binding"])
        let valid = try XCTUnwrap(golden["valid"])
        let body = try CommunityLocalConsent.verify(valid, expected: current)
        let payload = try CommunityLocalConsent.payload(body)
        XCTAssertEqual(String(decoding: payload, as: UTF8.self), golden["canonicalPayload"] as? String)
        XCTAssertEqual(ScreenCommunityRequest.base64(CommunityLocalConsent.signingBytes(payload)), golden["signingBytes"] as? String)

        for row in try XCTUnwrap(golden["invalid"] as? [[String: Any]]) {
            let name = try XCTUnwrap(row["name"] as? String)
            XCTAssertThrowsError(try CommunityLocalConsent.verify(XCTUnwrap(row["envelope"]), expected: current),
                                 name)
        }
        for row in try XCTUnwrap(golden["wrongBindings"] as? [[String: Any]]) {
            let foreign = try binding(row["binding"])
            let name = try XCTUnwrap(row["name"] as? String)
            XCTAssertThrowsError(try CommunityLocalConsent.verify(valid, expected: foreign), name)
        }
    }

    #if os(macOS)
    func testCombinedProofBindsLocalPlanAndOrdinaryPhoneToTheSameEnrollment() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .deletingLastPathComponent().appending(path: "Fixtures/community-desktop-trust-v1.json")
        let values = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let authorityFields = try XCTUnwrap(values["authority"] as? [String: String])
        var seed = Data(repeating: 0, count: 32); seed[31] = 7
        let key = try P256.Signing.PrivateKey(rawRepresentation: seed)
        let authority = try ScreenCommunityAuthority(origin: XCTUnwrap(URL(string: XCTUnwrap(authorityFields["origin"]))),
            issuer: key.publicKey, profileID: XCTUnwrap(authorityFields["profileId"]))
        let date = Date(timeIntervalSince1970: 1_795_000_000), now = Int64(date.timeIntervalSince1970 * 1000)
        var receiver = try XCTUnwrap(values["receiver"] as? [String: Any])
        receiver["issuedAt"] = now; receiver["expiresAt"] = now + 90_000
        let replyBytes = try JSONSerialization.data(withJSONObject: [2, "authorization", UUID().uuidString.lowercased(), now, receiver])
        let response = ScreenCommunityEnvelope(payload: ScreenCommunityRequest.base64(replyBytes), signature: ScreenCommunityRequest.base64(
            try key.signature(for: Data("agentstoz.community-access.response/v2\0".utf8) + replyBytes).rawRepresentation))
        let authorization = try CommunityAccessReply.verify(response, authority: authority, now: date).authorization(authority: authority, now: date)
        let binding = try CommunityLocalConsent.binding(for: authorization, earliestIssuedAt: now, now: now)
        let body = CommunityLocalConsent.Body(consentId: UUID().uuidString.lowercased(), communityId: binding.communityId,
            profileId: binding.profileId, deviceId: binding.deviceId, planDigest: binding.planDigest,
            keyEpoch: binding.keyEpoch, items: [.instructions, .trustedReceive], issuedAt: now)
        func invite(_ operation: CommunityAccessRequest.Operation = .approvePhoneInvite, actor: String? = nil,
                    firstAdmin: Bool = false, expiresAt: Int64? = nil) throws -> CommunityAccessRequest {
            let fields: [Any] = [binding.communityId, String(repeating: "a", count: 64),
                CommunityPhoneInvite.capabilities.map(\.rawValue), firstAdmin, expiresAt ?? now + 120_000]
            return try CommunityAccessRequest(operation: operation, actor: actor ?? authorization.body.enrollmentId,
                argumentsJSON: JSONSerialization.data(withJSONObject: fields), now: date)
        }
        let good = try invite()
        let prepared = try CommunityLocalSetupProofs(body: body, phoneInvite: good, authorization: authorization, now: now)
        XCTAssertEqual(prepared.localPayload, try CommunityLocalConsent.payload(body))
        XCTAssertEqual(prepared.phoneInvite.bytes, good.bytes)
        for bad in [try invite(.prepare), try invite(actor: UUID().uuidString.lowercased()),
                    try invite(firstAdmin: true), try invite(expiresAt: now + 120_001), try invite(expiresAt: now)] {
            XCTAssertThrowsError(try CommunityLocalSetupProofs(body: body, phoneInvite: bad, authorization: authorization, now: now))
        }
    }
    #endif

    private func binding(_ input: Any?) throws -> CommunityLocalConsent.Binding {
        let fields = try XCTUnwrap(input as? [String: Any])
        return try .init(communityId: XCTUnwrap(fields["communityId"] as? String),
                         profileId: XCTUnwrap(fields["profileId"] as? String),
                         deviceId: XCTUnwrap(fields["deviceId"] as? String),
                         planDigest: XCTUnwrap(fields["planDigest"] as? String),
                         keyEpoch: XCTUnwrap(fields["keyEpoch"] as? Int64),
                         biometricPublicKey: XCTUnwrap(fields["biometricPublicKey"] as? String),
                         earliestIssuedAt: XCTUnwrap(fields["earliestIssuedAt"] as? Int64),
                         now: XCTUnwrap(fields["now"] as? Int64))
    }
}
#endif
