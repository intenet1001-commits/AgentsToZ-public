#if os(macOS)
import Foundation
import LocalAuthentication
import Security

/// B's login password, kept only to unlock B's own lock screen (DESIGN D-3), like the phone's `ScreenMacPasswordVault`.
/// One item per target in the Viewer's own data-protection keychain group, on this Mac only, never synchronised, and
/// readable only after Touch ID with the fingers enrolled now (`biometryCurrentSet`): no account-password fallback, so
/// no script on this Mac can read it without a finger. Saved only after B itself said the password unlocked it.
enum ViewerMacPasswordVault {
    static let service = "com.intenet.agentstozbycs.viewer-mac-password"

    enum VaultError: Error { case notSaved, cancelled, failed(OSStatus) }

    private static func base(_ targetID: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: targetID,
         kSecAttrAccessGroup as String: KeychainTargets.accessGroup,
         kSecAttrSynchronizable as String: false,
         kSecUseDataProtectionKeychain as String: true]
    }

    /// Whether a password is saved for this target, asked without showing Touch ID.
    static func hasPassword(for targetID: String) -> Bool {
        let context = LAContext()
        context.interactionNotAllowed = true
        var query = base(targetID)
        query[kSecUseAuthenticationContext as String] = context
        query[kSecReturnAttributes as String] = true
        let status = SecItemCopyMatching(query as CFDictionary, nil)
        return status == errSecSuccess || status == errSecInteractionNotAllowed
    }

    static func save(_ password: String, for targetID: String) throws {
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                           .biometryCurrentSet, &error) else { throw VaultError.failed(errSecParam) }
        SecItemDelete(base(targetID) as CFDictionary)
        var item = base(targetID)
        item[kSecValueData as String] = Data(password.utf8)
        item[kSecAttrAccessControl as String] = access
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else { throw VaultError.failed(status) }
    }

    /// Reads it after Touch ID shows `reason`; off the main thread, since the keychain waits for the finger.
    static func read(for targetID: String, reason: String) async throws -> String {
        let query = base(targetID)
        return try await Task.detached(priority: .userInitiated) {
            let context = LAContext()
            context.localizedReason = reason
            context.localizedFallbackTitle = ""
            defer { context.invalidate() }
            var request = query
            request[kSecUseAuthenticationContext as String] = context
            request[kSecReturnData as String] = true
            request[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: CFTypeRef?
            let status = SecItemCopyMatching(request as CFDictionary, &result)
            switch status {
            case errSecSuccess:
                guard let data = result as? Data, let password = String(data: data, encoding: .utf8) else { throw VaultError.failed(status) }
                return password
            case errSecItemNotFound: throw VaultError.notSaved
            case errSecUserCanceled, errSecAuthFailed: throw VaultError.cancelled
            default: throw VaultError.failed(status)
            }
        }.value
    }

    static func delete(for targetID: String) { SecItemDelete(base(targetID) as CFDictionary) }
}
#endif
