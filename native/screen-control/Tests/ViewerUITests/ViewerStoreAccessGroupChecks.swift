#if os(macOS)
import Foundation
import Security
import XCTest
@testable import AgentsToZViewer

/// The Viewer's items name the Viewer's own group in the data-protection keychain, never synchronized, so a runtime Viewer
/// that may also read the shared community group never takes an item from there for one of its own. Queries only; nothing
/// here reaches the keychain.
final class ViewerStoreAccessGroupChecks: XCTestCase {
    func testTargetsAndPinQueriesNameTheViewersGroup() {
        XCTAssertEqual(KeychainTargets.accessGroup, "DA8QKAQ2C9.com.intenet.agentstozbycs.viewer")
        for account in [KeychainTargets.account, "community-anchor-pin-v1",
                        WorkroomMacPeerApprovalStore.keyAccount("fixture"), WorkroomMacPeerApprovalStore.pinAccount("fixture")] {
            let query = KeychainTargets.query(account: account)
            XCTAssertEqual(query[kSecAttrAccessGroup as String] as? String, KeychainTargets.accessGroup, account)
            XCTAssertEqual(query[kSecUseDataProtectionKeychain as String] as? Bool, true, account)
            XCTAssertEqual(query[kSecAttrSynchronizable as String] as? Bool, false, account)
            XCTAssertEqual(query[kSecAttrService as String] as? String, KeychainTargets.service, account)
            XCTAssertEqual(query[kSecAttrAccount as String] as? String, account)
            XCTAssertEqual(query[kSecClass as String] as? String, kSecClassGenericPassword as String, account)
        }
    }

    /// Tests review 2026-11-10 (finding 4): the anchor pin is stored after the first unlock (spec 4.5, as Control's record and
    /// pin), `targets` and the other items only while unlocked, as before; and every pin call site uses the pin item.
    func testThePinIsReadableAfterTheFirstUnlockAndTargetsOnlyWhileUnlocked() throws {
        let data = Data("x".utf8)
        XCTAssertEqual(KeychainTargets.anchorPin(account: "community-anchor-pin-v1").writeAttributes(data)[kSecAttrAccessible as String] as? String,
                       kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        for targets in [KeychainTargets(), KeychainTargets(account: "community-account-v1")] {
            XCTAssertEqual(targets.writeAttributes(data)[kSecAttrAccessible as String] as? String, kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String)
        }
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        for file in ["ViewerAnchorPin.swift", "ViewerCommunityTrustLaunch.swift"] {
            let source = try String(contentsOf: root.appending(path: "Sources/AgentsToZViewer/\(file)"), encoding: .utf8)
            XCTAssertFalse(source.contains("try KeychainTargets(account:"), file)
            XCTAssertTrue(source.contains("KeychainTargets.anchorPin(account:"), file)
        }
    }
}
#endif
