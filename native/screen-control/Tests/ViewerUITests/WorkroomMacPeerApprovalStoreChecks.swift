#if os(macOS)
import CryptoKit
import Foundation
import ScreenControlCore
import XCTest
@testable import AgentsToZViewer

@MainActor
final class WorkroomMacPeerApprovalStoreChecks: XCTestCase {
    private let device = "10000000-0000-4000-8000-000000000001"
    private let host = "10000000-0000-4000-8000-000000000002"

    @MainActor
    private final class Keychain {
        var items = [String: Data]()
        var created = 0
        var readable = true
        var competingPin: Data?

        func store() -> WorkroomMacPeerApprovalStore {
            WorkroomMacPeerApprovalStore(read: {
                guard self.readable else { throw WorkroomPeerApprovalError.malformed }
                return self.items[$0]
            }, insert: { account, data in
                guard self.items[account] == nil else { return false }
                if account.hasPrefix("workroom-approval-pin"), let competingPin = self.competingPin {
                    self.items[account] = competingPin
                    self.competingPin = nil
                    return false
                }
                self.items[account] = data
                return true
            }, makeKey: {
                self.created += 1
                // Fixture only. The production initializer uses the Secure Enclave.
                return P256.Signing.PrivateKey().rawRepresentation
            }, readPublicKey: { try P256.Signing.PrivateKey(rawRepresentation: $0).publicKey.x963Representation })
        }
    }

    func testMacSigningEnrollmentIsScopedToOnePeerAndOneHost() throws {
        let keychain = Keychain(), first = keychain.store(), second = keychain.store()
        let nomination = try first.prepare(deviceID: device, hostID: host)
        XCTAssertEqual(try second.prepare(deviceID: device, hostID: host), nomination)
        XCTAssertEqual(keychain.created, 1)
        XCTAssertThrowsError(try second.prepare(deviceID: device, hostID: "10000000-0000-4000-8000-000000000003"))
        XCTAssertEqual(keychain.created, 1)

        let anotherDevice = "10000000-0000-4000-8000-000000000004"
        XCTAssertNotEqual(try second.prepare(deviceID: anotherDevice, hostID: host), nomination)
        XCTAssertEqual(keychain.created, 2)
    }

    func testWrongFingerprintCannotPinAndAnExistingHostPinCannotBeSwapped() throws {
        let keychain = Keychain(), store = keychain.store()
        let key = P256.Signing.PrivateKey().publicKey.x963Representation
        let otherKey = P256.Signing.PrivateKey().publicKey.x963Representation
        let nomination = try store.prepare(deviceID: device, hostID: host)
        XCTAssertThrowsError(try store.pin(deviceID: device, hostID: host, hostPublicKey: key,
                                           approverFingerprint: String(repeating: "0", count: 64)))
        XCTAssertNil(keychain.items[WorkroomMacPeerApprovalStore.pinAccount(device)])
        try store.pin(deviceID: device, hostID: host, hostPublicKey: key, approverFingerprint: nomination.fingerprint)
        try store.pin(deviceID: device, hostID: host, hostPublicKey: key, approverFingerprint: nomination.fingerprint)
        XCTAssertThrowsError(try store.pin(deviceID: device, hostID: host, hostPublicKey: otherKey,
                                           approverFingerprint: nomination.fingerprint))
        XCTAssertEqual(try store.prepare(deviceID: device, hostID: host), nomination)
    }

    func testReviewRequiresThePinnedHostAndTheExactMacKey() throws {
        let keychain = Keychain(), store = keychain.store()
        let hostKey = P256.Signing.PrivateKey(), untrusted = P256.Signing.PrivateKey()
        let nomination = try store.prepare(deviceID: device, hostID: host)
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let request = try WorkroomPeerApprovalChallenge(json: JSONSerialization.data(withJSONObject: [
            "hostId": host, "hostBootId": device, "requestId": device, "nonce": String(repeating: "a", count: 64),
            "controllerSessionId": device, "requesterDeviceId": device,
            "requesterKeyFingerprint": String(repeating: "b", count: 64),
            "workroomSessionId": device, "approverKeyFingerprint": nomination.fingerprint,
            "grantRevision": 1, "workroomLabel": "Codex 워크룸", "issuedAt": now, "expiresAt": now + 90_000,
        ]))
        let signature = ScreenCommunityRequest.base64(try hostKey.signature(for: request.challengeBytes).rawRepresentation)
        XCTAssertThrowsError(try store.verifyForReview(deviceID: device, request: request, hostSignature: signature))
        try store.pin(deviceID: device, hostID: host, hostPublicKey: hostKey.publicKey.x963Representation,
                      approverFingerprint: nomination.fingerprint)
        try store.verifyForReview(deviceID: device, request: request, hostSignature: signature)
        XCTAssertThrowsError(try store.verifyForReview(deviceID: "10000000-0000-4000-8000-000000000003",
                                                        request: request, hostSignature: signature))
        let forged = ScreenCommunityRequest.base64(try untrusted.signature(for: request.challengeBytes).rawRepresentation)
        XCTAssertThrowsError(try store.verifyForReview(deviceID: device, request: request, hostSignature: forged))
    }

    func testSeparateProcessesDoNotReplaceAWinningPinOrResetAnUnreadableKey() throws {
        let keychain = Keychain(), store = keychain.store()
        let key = P256.Signing.PrivateKey().publicKey.x963Representation
        let replacement = P256.Signing.PrivateKey().publicKey.x963Representation
        let nomination = try store.prepare(deviceID: device, hostID: host)
        let account = WorkroomMacPeerApprovalStore.pinAccount(device)
        keychain.competingPin = try JSONSerialization.data(withJSONObject: [
            "hostID": host, "hostPublicKey": key.base64EncodedString(), "approverFingerprint": nomination.fingerprint,
        ])
        XCTAssertThrowsError(try store.pin(deviceID: device, hostID: host, hostPublicKey: replacement,
                                           approverFingerprint: nomination.fingerprint))
        XCTAssertNotNil(keychain.items[account])
        try store.pin(deviceID: device, hostID: host, hostPublicKey: key, approverFingerprint: nomination.fingerprint)
        keychain.readable = false
        XCTAssertThrowsError(try store.prepare(deviceID: device, hostID: host))
        keychain.readable = true
        keychain.items[WorkroomMacPeerApprovalStore.keyAccount(device)] = nil
        XCTAssertThrowsError(try store.prepare(deviceID: device, hostID: host))
        XCTAssertEqual(keychain.created, 1)
    }
}
#endif
