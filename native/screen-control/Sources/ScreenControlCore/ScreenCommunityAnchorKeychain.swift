#if os(macOS)
import Foundation
import Security

public enum ScreenCommunityAnchorGenerationRead: Equatable, Sendable { case absent, generation(Int64), unavailable }

/// The shared anchor record as Screen and the Viewer see it: read only. Control alone writes it (a code convention the
/// keychain cannot enforce inside the group), so nothing here adds, updates or deletes. Each component's pin stays in its
/// own group (ScreenStore, the Viewer's KeychainTargets). The copy function is injected so checks use an in-memory model.
public struct ScreenCommunityAnchorKeychain: Sendable {
    public typealias Copy = @Sendable ([String: Any]) -> (status: OSStatus, value: CFTypeRef?)
    static let sharedGroup = "DA8QKAQ2C9.com.intenet.agentstozbycs.community"
    static let service = "com.intenet.agentstozbycs.community-anchor.v1"
    static let account = "anchor"
    private let copy: Copy
    public init(copy: @escaping Copy = { query in
        var value: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &value)
        return (status, value)
    }) { self.copy = copy }

    static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account,
         kSecAttrAccessGroup as String: sharedGroup, kSecUseDataProtectionKeychain as String: true, kSecAttrSynchronizable as String: false]
    }

    public func readRecord() -> ScreenCommunityAnchorRead {
        var request = Self.query
        request[kSecReturnData as String] = true; request[kSecReturnAttributes as String] = true; request[kSecMatchLimit as String] = kSecMatchLimitOne
        let found = copy(request)
        if found.status == errSecItemNotFound { return .absent }
        guard found.status == errSecSuccess, let attributes = found.value as? [String: Any],
              let data = attributes[kSecValueData as String] as? Data, data.count <= ScreenCommunityTrustAnchor.recordMaxBytes,
              let generic = Self.generation(attributes[kSecAttrGeneric as String]),
              let record = ScreenCommunityTrustAnchor.parseRecord(data, generation: generic) else { return .unavailable }
        return .record(record)
    }
    /// Attributes only: what the 1-second cache compares before it reads the record again.
    public func readGeneration() -> ScreenCommunityAnchorGenerationRead {
        var request = Self.query
        request[kSecReturnAttributes as String] = true; request[kSecMatchLimit as String] = kSecMatchLimitOne
        let found = copy(request)
        if found.status == errSecItemNotFound { return .absent }
        guard found.status == errSecSuccess, let attributes = found.value as? [String: Any],
              let text = Self.generation(attributes[kSecAttrGeneric as String]), let value = Int64(text), value >= 1,
              String(value) == text else { return .unavailable }
        return .generation(value)
    }

    /// This process's own `keychain-access-groups`, in signed order. Called only in runtime mode (`resolve`'s `entitled`).
    public static func entitledGroups() -> [String]? {
        guard let task = SecTaskCreateFromSelf(nil),
              let value = SecTaskCopyValueForEntitlement(task, "keychain-access-groups" as CFString, nil) else { return nil }
        return value as? [String]
    }
    private static func generation(_ value: Any?) -> String? {
        guard let data = value as? Data, data.count <= 16, let text = String(data: data, encoding: .ascii), !text.isEmpty,
              text.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
        return text
    }
}
#endif
