#if !CORE_CHECKS
#if os(macOS)
import Foundation
import Security
import XCTest
@testable import ScreenControlCore

/// Screen's copy of the anchor core against tests/fixtures/community-anchor-golden.json (the same rows Control's core and
/// TypeScript answer), and the read-only shared-record reader against an in-memory keychain. Never the person's keychain.
final class ScreenCommunityTrustAnchorChecks: XCTestCase {
    typealias T = ScreenCommunityTrustAnchor
    private func golden() throws -> [String: Any] {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: root.appending(path: "tests/fixtures/community-anchor-golden.json"))) as? [String: Any])
    }
    private func bytes(_ row: [String: Any]) -> Data {
        guard let hex = row["hex"] as? String else { return Data((row["text"] as? String ?? "").utf8) }
        return Data(stride(from: 0, to: hex.count, by: 2).map { UInt8(hex.dropFirst($0).prefix(2), radix: 16)! })
    }
    private func text(_ data: Data?) -> String? { data.map { String(decoding: $0, as: UTF8.self) } }

    func testGoldenLayoutAnchorsAndInvalidInputs() throws {
        let golden = try golden()
        XCTAssertEqual(golden["domain"] as? String, T.digestDomain)
        for row in golden["layout"] as? [[String: Any]] ?? [] {
            let fields = row["fields"] as? [String] ?? []
            XCTAssertEqual(T.lpPreimage(fields).map { String(format: "%02x", $0) }.joined(), row["preimage"] as? String)
            XCTAssertEqual(T.lpDigest(fields), row["digest"] as? String)
        }
        for row in golden["anchors"] as? [[String: Any]] ?? [] {
            let digest = T.parseAnchor(row["anchor"]).map(T.digest)
            XCTAssertEqual(digest, row["digest"] as? String)
            XCTAssertEqual(digest.flatMap(T.fingerprint), row["fingerprint"] as? String)
        }
        for value in golden["invalid"] as? [Any] ?? [] { XCTAssertNil(T.parseAnchor(value), "\(value)") }
        for row in golden["fingerprints"] as? [[String: Any]] ?? [] {
            XCTAssertEqual(T.fingerprint(digest: row["digest"] as? String ?? ""), row["fingerprint"] as? String)
        }
        for row in golden["modes"] as? [[String: Any]] ?? [] {
            let info = row["info"] as? [String: Any] ?? [:]
            XCTAssertEqual(T.mode(info: info).rawValue, row["mode"] as? String, "\(info)")
            XCTAssertEqual(ScreenCommunityBundleConfiguration.parse(info: info) != nil, row["sealParses"] as? Bool)
        }
        for row in golden["entitlements"] as? [[String: Any]] ?? [] {
            XCTAssertEqual(T.entitlementValid(groups: row["groups"] as? [String], own: row["own"] as? String ?? "", shared: row["shared"] as? String ?? ""),
                           row["valid"] as? Bool)
        }
    }

    func testGoldenRecordsPinsAndTransitions() throws {
        let golden = try golden()
        let records = golden["records"] as? [String: Any] ?? [:], pins = golden["pins"] as? [String: Any] ?? [:]
        for row in records["valid"] as? [[String: Any]] ?? [] {
            XCTAssertEqual(text(T.parseRecord(bytes(row), generation: row["generation"] as? String).flatMap(T.serialize)), row["text"] as? String)
        }
        for row in records["invalid"] as? [[String: Any]] ?? [] {
            XCTAssertNil(T.parseRecord(bytes(row), generation: row["generation"] as? String), "\(row["name"] ?? "")")
        }
        for pin in pins["valid"] as? [String] ?? [] { XCTAssertEqual(text(T.parsePin(Data(pin.utf8)).flatMap(T.serialize)), pin) }
        for row in pins["invalid"] as? [[String: Any]] ?? [] { XCTAssertNil(T.parsePin(bytes(row)), "\(row["name"] ?? "")") }
        for row in golden["pinned"] as? [[String: Any]] ?? [] {
            let record = (row["record"] as? String).flatMap { T.parseRecord(Data($0.utf8)) }, pin = (row["pin"] as? String).flatMap { T.parsePin(Data($0.utf8)) }
            XCTAssertEqual(T.pinned(record: record, pin: pin), row["pinned"] as? Bool)
        }
        for row in golden["transitions"] as? [[String: Any]] ?? [] {
            let name = row["name"] as? String ?? ""
            let record = (row["record"] as? String).flatMap { T.parseRecord(Data($0.utf8)) }
            let event = row["event"] as? [String: Any] ?? [:], now = (event["now"] as? NSNumber)?.int64Value ?? -1
            let decoded: ScreenCommunityAnchorEvent = switch event["type"] as? String {
            case "confirm": .confirm(anchor: event["anchor"] as? [String: Any] ?? [:], now: now)
            case "activate": .activate(digest: event["digest"] as? String ?? "", adoption: (event["adoption"] as? NSNumber)?.int64Value ?? -1, now: now)
            default: .reset(now: now)
            }
            let expected = row["expected"] as? [String: Any] ?? [:]
            switch T.transition(record, decoded) {
            case let .write(generation, next):
                XCTAssertEqual(expected["result"] as? String, "write", name)
                XCTAssertEqual(text(T.serialize(next)), expected["record"] as? String, name)
                XCTAssertEqual(generation, (expected["expectedGeneration"] as? NSNumber)?.int64Value, name)
            case .noWrite: XCTAssertEqual(expected["result"] as? String, "no-write", name)
            case .refuse(let code):
                XCTAssertEqual(expected["result"] as? String, "refuse", name)
                XCTAssertEqual(expected["code"] as? String, code, name)
            }
        }
    }

    /// The shared record as Screen reads it: the shared group only, generation attribute and bytes in agreement, and an
    /// item of the same name in another group is not the anchor.
    func testTheSharedRecordReaderIsReadOnlyAndClosed() throws {
        let query = ScreenCommunityAnchorKeychain.query
        XCTAssertEqual(query[kSecAttrAccessGroup as String] as? String, "DA8QKAQ2C9.com.intenet.agentstozbycs.community")
        XCTAssertEqual(query[kSecUseDataProtectionKeychain as String] as? Bool, true)
        XCTAssertEqual(query[kSecAttrSynchronizable as String] as? Bool, false)
        XCTAssertEqual(query[kSecAttrService as String] as? String, "com.intenet.agentstozbycs.community-anchor.v1")
        XCTAssertEqual(query[kSecAttrAccount as String] as? String, "anchor")
        let golden = try golden()
        let valid = try XCTUnwrap(((golden["records"] as? [String: Any])?["valid"] as? [[String: Any]])?.first)
        let data = Data(try XCTUnwrap(valid["text"] as? String).utf8), generation = try XCTUnwrap(valid["generation"] as? String)
        let record = try XCTUnwrap(T.parseRecord(data, generation: generation))
        final class Stored: @unchecked Sendable { var item: [String: Any]?; var status = errSecSuccess; var queries: [[String: Any]] = [] }
        let stored = Stored()
        let reader = ScreenCommunityAnchorKeychain { request in
            stored.queries.append(request)
            guard stored.status == errSecSuccess else { return (stored.status, nil) }
            guard let item = stored.item, item[kSecAttrAccessGroup as String] as? String == request[kSecAttrAccessGroup as String] as? String else {
                return (errSecItemNotFound, nil)
            }
            return (errSecSuccess, item as CFDictionary)
        }
        XCTAssertEqual(reader.readRecord(), .absent); XCTAssertEqual(reader.readGeneration(), .absent)
        let item: [String: Any] = [kSecAttrAccessGroup as String: "DA8QKAQ2C9.com.intenet.agentstozbycs.community", kSecValueData as String: data,
                                   kSecAttrGeneric as String: Data(generation.utf8)]
        stored.item = item
        XCTAssertEqual(reader.readRecord(), .record(record)); XCTAssertEqual(reader.readGeneration(), .generation(record.generation))
        for generic in ["7", "01", "", "x"] {
            stored.item = item.merging([kSecAttrGeneric as String: Data(generic.utf8)]) { $1 }
            XCTAssertEqual(reader.readRecord(), .unavailable, generic)
        }
        stored.item = item.merging([kSecValueData as String: Data((String(decoding: data, as: UTF8.self) + " ").utf8)]) { $1 }
        XCTAssertEqual(reader.readRecord(), .unavailable)
        // The same item in Screen's own group is not the shared anchor.
        stored.item = item.merging([kSecAttrAccessGroup as String: "DA8QKAQ2C9.com.intenet.agentstozbycs.screen"]) { $1 }
        XCTAssertEqual(reader.readRecord(), .absent)
        // Locked, missing entitlement or anything else is never "absent".
        stored.status = errSecInteractionNotAllowed
        XCTAssertEqual(reader.readRecord(), .unavailable); XCTAssertEqual(reader.readGeneration(), .unavailable)
        XCTAssertTrue(stored.queries.allSatisfy { $0[kSecReturnData as String] == nil || $0[kSecReturnAttributes as String] as? Bool == true })
    }

    /// The same closed resolver as Control: a seal or no runtime marker returns before any closure is called.
    func testTheResolverReadsNothingForASeal() throws {
        let seal = ScreenCommunityBundleConfiguration.infoKey, marker = ScreenCommunityBundleConfiguration.runtimeTrustKey
        let good: [String: Any] = ["origin": "https://fixture.workers.dev", "issuerPublicKey": "BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8",
                                   "profileId": "51c574e8-2109-4065-92e0-66523c206fe8"]
        var reads = 0
        for info in [[seal: good], [seal: "garbage"], [seal: good, marker: "runtime"], [:], [marker: "Runtime"], [marker: 1]] as [[String: Any]] {
            _ = T.resolve(info: info, entitled: { reads += 1; return true }, readRecord: { reads += 1; return .unavailable }, readPin: { reads += 1; return .unavailable })
        }
        XCTAssertEqual(reads, 0)
        guard case .sealed(let config) = T.resolve(info: [seal: good], entitled: { true }, readRecord: { .absent }, readPin: { .absent }) else {
            return XCTFail("sealed")
        }
        XCTAssertEqual(config?.profileID, "51c574e8-2109-4065-92e0-66523c206fe8")
        guard case .write(_, let record) = T.transition(nil, .confirm(anchor: good, now: 1)) else { return XCTFail("confirm") }
        let pin = ScreenCommunityAnchorPin(adoption: 1, confirmedAt: 1, digest: record.digest!)
        guard case let .anchored(anchored, digest, adoption) = T.resolve(info: [marker: "runtime"], entitled: { true },
                                                                         readRecord: { .record(record) }, readPin: { .pin(pin) }) else { return XCTFail("anchored") }
        XCTAssertEqual([anchored.origin.absoluteString, anchored.profileID, digest, String(adoption)],
                       ["https://fixture.workers.dev", "51c574e8-2109-4065-92e0-66523c206fe8", record.digest!, "1"])
        guard case .unconfirmed(.provisional) = T.resolve(info: [marker: "runtime"], entitled: { true }, readRecord: { .record(record) },
                                                           readPin: { .absent }) else { return XCTFail("unpinned") }
        guard case .unconfirmed(.unavailable) = T.resolve(info: [marker: "runtime"], entitled: { false }, readRecord: { .record(record) },
                                                           readPin: { .pin(pin) }) else { return XCTFail("entitlement") }
    }
}
#endif
#endif
