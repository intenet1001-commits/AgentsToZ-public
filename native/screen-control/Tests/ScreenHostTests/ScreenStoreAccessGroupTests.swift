#if os(macOS)
import Foundation
import Security
@testable import ScreenControlCore
@testable import ScreenHost
import XCTest

/// Data-protection keychain semantics in memory (the same model as Control's CommunityTrustAnchorChecks): a query without
/// a group matches any entitled group, a query with one only that group. Never the person's keychain.
private final class GroupModel {
    let entitled: [String]
    var items: [[String: Any]] = []
    init(entitled: [String]) { self.entitled = entitled }
    func copy(_ query: [String: Any]) -> (status: OSStatus, value: CFTypeRef?) {
        let group = kSecAttrAccessGroup as String
        if let named = query[group] as? String, !entitled.contains(named) { return (errSecMissingEntitlement, nil) }
        let found = items.first { item in
            guard let itemGroup = item[group] as? String, entitled.contains(itemGroup) else { return false }
            if let named = query[group] as? String, named != itemGroup { return false }
            return [kSecClass, kSecAttrService, kSecAttrAccount].map { $0 as String }.allSatisfy { key in
                query[key] == nil || (query[key] as? String) == (item[key] as? String)
            }
        }
        guard let found else { return (errSecItemNotFound, nil) }
        if query[kSecReturnAttributes as String] as? Bool == true { return (errSecSuccess, found as CFDictionary) }
        return (errSecSuccess, (found[kSecValueData as String] as? Data).map { $0 as CFData })
    }
}

/// Every Screen item names Screen's own group in the data-protection keychain, never synchronized, so the shared
/// community group a runtime build is also entitled to can never stand in for one of Screen's items.
final class ScreenStoreAccessGroupTests: XCTestCase {
    static let accounts = ["identity", "devices", "networks", "controllers", "internet-route", "community-membership", "input-hold-v1",
                           "owner-recovery-v1", "community-anchor-pin-v1"]

    func testEveryQueryNamesScreensGroupInTheDataProtectionKeychain() {
        XCTAssertEqual(ScreenStore.accessGroup, "DA8QKAQ2C9.com.intenet.agentstozbycs.screen")
        for account in Self.accounts {
            let query = KeychainScreenStoreItems.query(account)
            XCTAssertEqual(query[kSecAttrAccessGroup as String] as? String, ScreenStore.accessGroup, account)
            XCTAssertEqual(query[kSecUseDataProtectionKeychain as String] as? Bool, true, account)
            XCTAssertEqual(query[kSecAttrSynchronizable as String] as? Bool, false, account)
            XCTAssertEqual(query[kSecAttrService as String] as? String, ScreenStore.service, account)
            XCTAssertEqual(query[kSecAttrAccount as String] as? String, account)
            XCTAssertEqual(query[kSecClass as String] as? String, kSecClassGenericPassword as String, account)
        }
        // The keychain store can remove an item (Slice C: the pin and membership on a tombstone); test stores need not.
        let store: any ScreenStoreItems = KeychainScreenStoreItems()
        XCTAssertNotNil(store as? any ScreenStoreDeletableItems)
    }

    func testAShadowItemInTheSharedGroupIsIgnored() {
        let model = GroupModel(entitled: [ScreenStore.accessGroup, ScreenCommunityAnchorKeychain.sharedGroup])
        for account in Self.accounts {
            model.items.append([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: ScreenStore.service,
                                kSecAttrAccount as String: account, kSecAttrAccessGroup as String: ScreenCommunityAnchorKeychain.sharedGroup,
                                kSecValueData as String: Data("shadow".utf8)])
        }
        for account in Self.accounts {
            var query = KeychainScreenStoreItems.query(account)
            query[kSecReturnData as String] = true
            XCTAssertEqual(model.copy(query).status, errSecItemNotFound, account)
            // Control row: the same lookup without its group reaches the planted item.
            query[kSecAttrAccessGroup as String] = nil
            XCTAssertEqual(model.copy(query).value as? Data, Data("shadow".utf8), account)
        }
    }
}
#endif
