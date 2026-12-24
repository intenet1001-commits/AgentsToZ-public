import Foundation
import Security

public enum CommunityControlAnchorKeychainError: Error, Equatable { case keychain(OSStatus), invalid }
public enum CommunityControlAnchorGenerationRead: Equatable, Sendable { case absent, generation(Int64), unavailable }
/// When the last accepted anchor proposals were accepted (ms, oldest first, at most three): the rolling hourly limit,
/// kept across a restart. No item is an empty list; an item that is not canonical is unavailable, never empty.
public enum CommunityControlAnchorProposalsRead: Equatable, Sendable { case list([Int64]), unavailable }

/// `{"at":[ms…≤3],"v":1}`: sorted keys, no whitespace, the times in order. Pure, beside the item that holds it.
public enum CommunityControlAnchorProposals {
    public static let limit = 3
    public static let maxBytes = 128
    public static func parse(_ data: Data) -> [Int64]? {
        guard data.count <= maxBytes, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == ["at", "v"], CommunityControlTrustAnchor.counter(object["v"], min: 1) == 1,
              let raw = object["at"] as? [Any], raw.count <= limit else { return nil }
        var at: [Int64] = []
        for value in raw { guard let time = CommunityControlTrustAnchor.counter(value, min: 0) else { return nil }; at.append(time) }
        return serialize(at) == data ? at : nil
    }
    public static func serialize(_ at: [Int64]) -> Data? {
        guard at.count <= limit, at.allSatisfy({ (0...CommunityControlTrustAnchor.maxCounter).contains($0) }), at == at.sorted() else { return nil }
        return Data("{\"at\":[\(at.map(String.init).joined(separator: ","))],\"v\":1}".utf8)
    }
}

/// The shared anchor record and Control's own pin. Only Control writes the record, and only by compare-and-swap on its
/// generation (kSecAttrGeneric, ASCII decimal), the pattern of ScreenStore's fixed items: an add that finds an item and a
/// replace that finds another generation write nothing and report false. Nothing here deletes the record.
public struct CommunityControlAnchorKeychain: Sendable {
    private let items: any ControlKeychainItems
    public init(items: any ControlKeychainItems = SystemControlKeychainItems()) { self.items = items }

    public func readRecord() -> CommunityControlAnchorRead {
        var query = ControlKeychainQuery.anchorRecord
        query[kSecReturnData as String] = true; query[kSecReturnAttributes as String] = true; query[kSecMatchLimit as String] = kSecMatchLimitOne
        let found = items.copyMatching(query)
        if found.status == errSecItemNotFound { return .absent }
        guard found.status == errSecSuccess, let attributes = found.value as? [String: Any],
              let data = attributes[kSecValueData as String] as? Data, data.count <= CommunityControlTrustAnchor.recordMaxBytes,
              let generic = Self.generation(attributes[kSecAttrGeneric as String]),
              let record = CommunityControlTrustAnchor.parseRecord(data, generation: generic) else { return .unavailable }
        return .record(record)
    }
    /// Attributes only: what the 1-second cache compares before it reads the record again.
    public func readGeneration() -> CommunityControlAnchorGenerationRead {
        var query = ControlKeychainQuery.anchorRecord
        query[kSecReturnAttributes as String] = true; query[kSecMatchLimit as String] = kSecMatchLimitOne
        let found = items.copyMatching(query)
        if found.status == errSecItemNotFound { return .absent }
        guard found.status == errSecSuccess, let attributes = found.value as? [String: Any],
              let text = Self.generation(attributes[kSecAttrGeneric as String]), let value = Int64(text), value >= 1,
              String(value) == text else { return .unavailable }
        return .generation(value)
    }
    /// Writes what `transition` decided. False: another writer got there first; read again and decide again.
    public func commit(_ decision: CommunityControlAnchorDecision) throws -> Bool {
        guard case let .write(expected, record) = decision, let data = CommunityControlTrustAnchor.serialize(record) else {
            throw CommunityControlAnchorKeychainError.invalid
        }
        if let expected { return try replace(expectedGeneration: expected, data: data, generation: record.generation) }
        return try add(data: data, generation: record.generation)
    }
    public func add(data: Data, generation: Int64) throws -> Bool {
        guard CommunityControlTrustAnchor.parseRecord(data, generation: String(generation)) != nil else { throw CommunityControlAnchorKeychainError.invalid }
        var item = ControlKeychainQuery.anchorRecord
        item[kSecValueData as String] = data; item[kSecAttrGeneric as String] = Data(String(generation).utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = items.add(item)
        if status == errSecDuplicateItem { return false }
        guard status == errSecSuccess else { throw CommunityControlAnchorKeychainError.keychain(status) }
        return true
    }
    public func replace(expectedGeneration: Int64, data: Data, generation: Int64) throws -> Bool {
        guard generation == expectedGeneration + 1,
              CommunityControlTrustAnchor.parseRecord(data, generation: String(generation)) != nil else { throw CommunityControlAnchorKeychainError.invalid }
        var query = ControlKeychainQuery.anchorRecord
        query[kSecAttrGeneric as String] = Data(String(expectedGeneration).utf8)
        let status = items.update(query, [kSecValueData as String: data, kSecAttrGeneric as String: Data(String(generation).utf8)])
        if status == errSecItemNotFound { return false }
        guard status == errSecSuccess else { throw CommunityControlAnchorKeychainError.keychain(status) }
        return true
    }

    public func readPin() -> CommunityControlAnchorPinRead {
        var query = ControlKeychainQuery.anchorPin
        query[kSecReturnData as String] = true; query[kSecMatchLimit as String] = kSecMatchLimitOne
        let found = items.copyMatching(query)
        if found.status == errSecItemNotFound { return .absent }
        guard found.status == errSecSuccess, let data = found.value as? Data,
              let pin = CommunityControlTrustAnchor.parsePin(data) else { return .unavailable }
        return .pin(pin)
    }
    public func writePin(_ pin: CommunityControlAnchorPin) throws {
        guard let data = CommunityControlTrustAnchor.serialize(pin) else { throw CommunityControlAnchorKeychainError.invalid }
        let status = items.update(ControlKeychainQuery.anchorPin, [kSecValueData as String: data])
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw CommunityControlAnchorKeychainError.keychain(status) }
        var item = ControlKeychainQuery.anchorPin
        item[kSecValueData as String] = data; item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let added = items.add(item)
        guard added == errSecSuccess else { throw CommunityControlAnchorKeychainError.keychain(added) }
    }
    /// Control's own pin only; the shared record has no delete.
    public func deletePin() throws {
        let status = items.delete(ControlKeychainQuery.anchorPin)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw CommunityControlAnchorKeychainError.keychain(status) }
    }

    /// The accepted-proposal times in Control's own group. Never deleted: the limit outlives a reset.
    public func readProposals() -> CommunityControlAnchorProposalsRead {
        var query = ControlKeychainQuery.anchorProposals
        query[kSecReturnData as String] = true; query[kSecMatchLimit as String] = kSecMatchLimitOne
        let found = items.copyMatching(query)
        if found.status == errSecItemNotFound { return .list([]) }
        guard found.status == errSecSuccess, let data = found.value as? Data,
              let at = CommunityControlAnchorProposals.parse(data) else { return .unavailable }
        return .list(at)
    }
    public func writeProposals(_ at: [Int64]) throws {
        guard let data = CommunityControlAnchorProposals.serialize(at) else { throw CommunityControlAnchorKeychainError.invalid }
        let status = items.update(ControlKeychainQuery.anchorProposals, [kSecValueData as String: data])
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw CommunityControlAnchorKeychainError.keychain(status) }
        var item = ControlKeychainQuery.anchorProposals
        item[kSecValueData as String] = data; item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let added = items.add(item)
        guard added == errSecSuccess else { throw CommunityControlAnchorKeychainError.keychain(added) }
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
