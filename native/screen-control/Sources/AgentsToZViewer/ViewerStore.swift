#if os(macOS)
import Foundation
import ScreenControlCore
import Security

/// The Viewer's `targets` item (docs/design/mac-to-mac-2026-11-01/DESIGN.md 7.4): one generic password in the Viewer's
/// own data-protection keychain group, readable only while this Mac is unlocked, on this Mac only, never synchronised.
/// No file holds any of it. `ViewerTargetsLedger` decides what may be written; this only moves bytes.
struct KeychainTargets: ViewerTargetsBackend {
    static let accessGroup = "DA8QKAQ2C9.com.intenet.agentstozbycs.viewer"
    static let service = "com.intenet.agentstozbycs.viewer"
    static let account = "targets"
    private let itemAccount: String
    /// `targets` is readable only while unlocked; the community anchor pin (spec 4.5) after the first unlock, as Control's.
    private let afterFirstUnlock: Bool
    init(account: String = Self.account) { itemAccount = account; afterFirstUnlock = false }
    private init(account: String, afterFirstUnlock: Bool) { itemAccount = account; self.afterFirstUnlock = afterFirstUnlock }
    /// The Viewer's community anchor pin item (Phase 1 C4).
    static func anchorPin(account: String) -> KeychainTargets { KeychainTargets(account: account, afterFirstUnlock: true) }
    var accessible: CFString { afterFirstUnlock ? kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly : kSecAttrAccessibleWhenUnlockedThisDeviceOnly }

    struct KeychainError: Error, CustomStringConvertible {
        let status: OSStatus
        var description: String { "keychain \(status): \(SecCopyErrorMessageString(status, nil) as String? ?? "")" }
    }

    /// Names the Viewer's own group: a query without one would also match an item in any other group the Viewer is
    /// entitled to (ViewerStoreAccessGroupChecks).
    static func query(account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: Self.service,
         kSecAttrAccount as String: account,
         kSecAttrAccessGroup as String: Self.accessGroup,
         kSecAttrSynchronizable as String: false,
         kSecUseDataProtectionKeychain as String: true]
    }
    private func query() -> [String: Any] { Self.query(account: itemAccount) }

    func read() throws -> Data? {
        var query = query()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecSuccess:
            guard let data = result as? Data else { throw KeychainError(status: errSecDecode) }
            return data
        case errSecItemNotFound:
            return nil
        default:
            // Locked, a missing entitlement, anything else: never "nothing stored".
            throw KeychainError(status: status)
        }
    }

    /// What a write stores besides the query (internal for checks).
    func writeAttributes(_ data: Data) -> [String: Any] {
        [kSecValueData as String: data, kSecAttrAccessible as String: accessible]
    }
    /// An existing value wins, including when two Viewer processes enroll at the same time.
    func insert(_ data: Data) throws -> Bool {
        let status = SecItemAdd(query().merging(writeAttributes(data)) { $1 } as CFDictionary, nil)
        if status == errSecDuplicateItem { return false }
        guard status == errSecSuccess else { throw KeychainError(status: status) }
        return true
    }
    func write(_ data: Data) throws {
        let status = SecItemUpdate(query() as CFDictionary, writeAttributes(data) as CFDictionary)
        if status == errSecItemNotFound {
            guard try insert(data) else { throw KeychainError(status: errSecDuplicateItem) }
            return
        }
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }
    /// Only the community anchor pin is ever deleted (ViewerAnchorPin); an absent item is already deleted.
    func delete() throws {
        let status = SecItemDelete(query() as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainError(status: status) }
    }
}
#endif
