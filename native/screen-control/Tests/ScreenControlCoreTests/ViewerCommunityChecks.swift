#if !CORE_CHECKS
import Foundation
import XCTest
import Darwin
@testable import ScreenControlCore

final class ViewerCommunityChecks: XCTestCase {
    private let time = Date(timeIntervalSince1970: 1_700_000_000)
    private var document: [String: Any] {
        ["schemaVersion": 1, "generatedAt": 1_700_000_000_000, "expiresAt": 1_700_000_090_000,
         "inside": true, "devices": [["ref": "0123456789abcdef", "name": "아젠투지 1호", "lastSeenAt": NSNull()]]]
    }
    private func decode(_ value: [String: Any], now: Date? = nil) throws -> ViewerCommunityDirectory {
        try .decode(JSONSerialization.data(withJSONObject: value), now: now ?? time)
    }
    func testOnlyFreshStrictDiscoveryIsShown() throws {
        let parsed = try decode(document)
        XCTAssertTrue(parsed.inside); XCTAssertEqual(parsed.devices.first?.name, "아젠투지 1호")
        XCTAssertThrowsError(try decode(document, now: time.addingTimeInterval(91)))
        XCTAssertThrowsError(try decode(document, now: time.addingTimeInterval(-6)))
        for field in ["address", "grant", "hostPublicKey", "command"] {
            var doc = document; doc[field] = "untrusted"
            XCTAssertThrowsError(try decode(doc))
        }
        var outside = document; outside["inside"] = false
        XCTAssertThrowsError(try decode(outside))
        outside["devices"] = []
        XCTAssertFalse(try decode(outside).inside)
    }
    func testAmbiguousOrOversizedRowsAreRejected() throws {
        let row = (document["devices"] as! [[String: Any]])[0]
        for rows in [[row, row], Array(repeating: row, count: 65),
                     [["ref": "0123456789abcdef", "name": "Mac\u{202e}1", "lastSeenAt": NSNull()]],
                     [["ref": "0123456789abcdef", "name": "Mac", "lastSeenAt": true]]] {
            var doc = document; doc["devices"] = rows
            XCTAssertThrowsError(try decode(doc))
        }
        XCTAssertThrowsError(try ViewerCommunityDirectory.decode(Data(repeating: 0, count: 32_769), now: time))
        var doc = document; doc["schemaVersion"] = true
        XCTAssertThrowsError(try decode(doc))
    }
    func testReaderRejectsLinksSharedFilesPipesAndOversizedFiles() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "viewer-catalog-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appending(path: "catalog.json"), link = root.appending(path: "link.json")
        try JSONSerialization.data(withJSONObject: document).write(to: file)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        XCTAssertEqual(try ViewerCommunityDirectory.read(at: file, now: time).devices.count, 1)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: file)
        XCTAssertThrowsError(try ViewerCommunityDirectory.read(at: link, now: time))
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: file.path)
        XCTAssertThrowsError(try ViewerCommunityDirectory.read(at: file, now: time))
        let pipe = root.appending(path: "pipe")
        XCTAssertEqual(mkfifo(pipe.path, 0o600), 0)
        XCTAssertThrowsError(try ViewerCommunityDirectory.read(at: pipe, now: time))
        try Data(repeating: 0, count: 32_769).write(to: file)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        XCTAssertThrowsError(try ViewerCommunityDirectory.read(at: file, now: time))
    }
}

/// 2026-11-07: an empty registration name used to become the macOS computer name, so three Macs showed up as the same
/// «… MacBook Pro» on the phone. The name the person gave the Mac in AgentsToZ comes first now.
final class AgentsToZDeviceNameChecks: XCTestCase {
    private func parse(_ value: Any?) throws -> String? {
        var portal: [String: Any] = ["deviceId": "a2f1", "supabaseUrl": "https://example.invalid"]
        if let value { portal["deviceName"] = value }
        return AgentsToZDeviceName.parse(try JSONSerialization.data(withJSONObject: portal))
    }
    func testTheChosenNameIsOfferedAsTheAppStoresIt() throws {
        XCTAssertEqual(try parse("아젠투지3호-회사"), "아젠투지3호-회사")
        XCTAssertEqual(try parse("  아젠투지 1호 \n"), "아젠투지 1호")
        XCTAssertEqual(try parse("\u{1100}\u{1161}"), "가")   // the app stores NFC; a decomposed value is composed the same way
        XCTAssertEqual(try parse(String(repeating: "가", count: 21)), String(repeating: "가", count: 21))   // 63 of the 64 registration bytes
    }
    func testNoNameOrOneNobodyChoseFallsBackToTheMacName() throws {
        for value: Any? in [nil, 3, true, "", "   ", "이 Mac의 AgentsToZ", String(repeating: "가", count: 41),
                            String(repeating: "가", count: 22), "3호\n회사", "3호\u{202e}", "3호\u{200f}", "3\u{2028}호"] {
            XCTAssertNil(try parse(value), "\(String(describing: value))")
        }
        XCTAssertNil(AgentsToZDeviceName.parse(Data("[\"아젠투지 1호\"]".utf8)))
        XCTAssertNil(AgentsToZDeviceName.parse(Data("not json".utf8)))
    }
    func testItReadsOnlyTheMainAppsPortalFile() throws {
        let support = FileManager.default.temporaryDirectory.appending(path: "agentstoz-device-name-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: support) }
        XCTAssertNil(AgentsToZDeviceName.current(applicationSupport: support))
        let folder = support.appending(path: "com.portmanager.portmanager")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appending(path: "portal.json")
        try JSONSerialization.data(withJSONObject: ["deviceName": "아젠투지 2호"]).write(to: file)
        XCTAssertEqual(AgentsToZDeviceName.current(applicationSupport: support), "아젠투지 2호")
        let handle = try FileHandle(forWritingTo: file); try handle.truncate(atOffset: UInt64(8 * 1024 * 1024 + 1)); try handle.close()
        XCTAssertNil(AgentsToZDeviceName.current(applicationSupport: support))
    }
    // 1호 iPad (2026-11-07) listed 1호 as 「최천성’s MacBook Pro」: Screen's QR invite, notifications and pairing used the computer name.
    func testOtherDevicesSeeTheChosenNameBeforeTheComputerName() throws {
        let support = FileManager.default.temporaryDirectory.appending(path: "agentstoz-device-name-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: support) }
        XCTAssertEqual(AgentsToZDeviceName.preferred(over: "최천성’s MacBook Pro", applicationSupport: support), "최천성’s MacBook Pro")
        XCTAssertEqual(AgentsToZDeviceName.preferred(over: nil, applicationSupport: support), "Mac")
        XCTAssertEqual(AgentsToZDeviceName.preferred(over: String(repeating: "가", count: 22), applicationSupport: support), "Mac")
        let folder = support.appending(path: "com.portmanager.portmanager"), file = folder.appending(path: "portal.json")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: ["deviceName": "이 Mac의 AgentsToZ"]).write(to: file)
        XCTAssertEqual(AgentsToZDeviceName.preferred(over: "최천성’s MacBook Pro", applicationSupport: support), "최천성’s MacBook Pro")
        try JSONSerialization.data(withJSONObject: ["deviceName": "아젠투지 1호"]).write(to: file)
        XCTAssertEqual(AgentsToZDeviceName.preferred(over: "최천성’s MacBook Pro", applicationSupport: support), "아젠투지 1호")
        XCTAssertEqual(AgentsToZDeviceName.preferred(over: nil, applicationSupport: support), "아젠투지 1호")
        // A rename in AgentsToZ reaches the next invite without restarting Screen.
        try JSONSerialization.data(withJSONObject: ["deviceName": "아젠투지 1호-집"]).write(to: file)
        XCTAssertEqual(AgentsToZDeviceName.preferred(over: "최천성’s MacBook Pro", applicationSupport: support), "아젠투지 1호-집")
    }
}
#endif
