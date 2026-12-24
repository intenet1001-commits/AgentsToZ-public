#if !CORE_CHECKS
import XCTest
import Foundation
import CryptoKit
@testable import ScreenControlCore

/// Fixed-byte community protocol 6 vector shared with the Windows implementation
/// (src-tauri/screen-community/tests/v6_vector.rs, tests/community-screen-v6-vector.test.ts). CryptoKit and the
/// production key schedule must reproduce every byte, so the Windows Viewer/Screen interoperate with this Mac.
final class CommunityScreenV6VectorChecks: XCTestCase {
    private func vector() throws -> [String: Any] {
        let path = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Fixtures/community-screen-v6-vector.json")
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: path)) as? [String: Any])
    }

    func testKeyScheduleAndRecordsMatchTheSharedVector() throws {
        let v = try vector()
        func h(_ key: String) -> Data { hex(v[key] as? String ?? "") }
        func list(_ key: String) -> [Data] { (v[key] as? [String] ?? []).map(hex) }

        XCTAssertEqual(LengthPrefixed.encode(list("helloFields")), h("hello"))
        XCTAssertEqual(list("helloFields").first, Data("agentstoz.screen-control/v6/hello".utf8))
        XCTAssertEqual(LengthPrefixed.encode(list("answerHeaderFields")), h("answerHeader"))
        XCTAssertEqual(list("answerHeaderFields").last, sha256(h("hello")))

        let transcript = sha256(LengthPrefixed.encode([Data(ScreenControlProtocol.name.utf8), UInt16(6).bigEndianData, h("hello"), h("answerHeader")]))
        XCTAssertEqual(transcript, h("transcriptHash"))

        let client = try P256.KeyAgreement.PrivateKey(rawRepresentation: h("clientEphemeralPrivate"))
        let host = try P256.KeyAgreement.PrivateKey(rawRepresentation: h("hostEphemeralPrivate"))
        XCTAssertEqual(client.publicKey.x963Representation, h("clientEphemeralPublic"))
        XCTAssertEqual(host.publicKey.x963Representation, h("hostEphemeralPublic"))
        let secret = try client.sharedSecretFromKeyAgreement(with: ephemeralKey(h("hostEphemeralPublic")))
        XCTAssertEqual(secret.withUnsafeBytes { Data($0) }, h("sharedSecret"))

        let labels = HandshakeLabels(version: 6)
        let keys = SessionKeys(secret: secret, transcriptHash: transcript, labels: labels)
        let expected = try XCTUnwrap(v["keys"] as? [String: String])
        XCTAssertEqual(keyBytes(keys.macToDevice), hex(expected["macToDevice"] ?? ""))
        XCTAssertEqual(keyBytes(keys.deviceToMac), hex(expected["deviceToMac"] ?? ""))
        XCTAssertEqual(keyBytes(keys.macConfirm), hex(expected["macConfirm"] ?? ""))
        XCTAssertEqual(keyBytes(keys.deviceConfirm), hex(expected["deviceConfirm"] ?? ""))

        XCTAssertEqual(confirmation(keys.macConfirm, transcript, h("macSignature")), h("macConfirmation"))
        XCTAssertEqual(confirmation(keys.deviceConfirm, transcript, h("deviceSignature")), h("deviceConfirmation"))
        XCTAssertEqual(LengthPrefixed.encode([h("answerHeader"), h("macSignature"), h("macConfirmation")]), h("answer"))
        XCTAssertEqual(LengthPrefixed.encode([Data("agentstoz.screen-control/v6/finish".utf8), h("deviceSignature"), h("deviceConfirmation")]), h("finish"))

        let mac = SecureChannel(role: .mac, sendKey: keys.macToDevice, receiveKey: keys.deviceToMac, version: 6)
        let device = SecureChannel(role: .device, sendKey: keys.deviceToMac, receiveKey: keys.macToDevice, version: 6)
        for (channel, peer, key) in [(mac, device, "macRecords"), (device, mac, "deviceRecords")] {
            for record in try XCTUnwrap(v[key] as? [[String: Any]]) {
                let type = try XCTUnwrap(RecordType(rawValue: UInt8(try XCTUnwrap(record["type"] as? Int))))
                let payload = hex(record["payload"] as? String ?? "")
                let sealed = try channel.seal(type, payload)
                XCTAssertEqual(sealed, hex(record["record"] as? String ?? ""))
                let opened = try peer.open(sealed)
                XCTAssertEqual(opened.type, type)
                XCTAssertEqual(opened.payload, payload)
            }
        }
    }
}
#endif
