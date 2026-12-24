#if os(macOS)
import CryptoKit
import Foundation
import LocalAuthentication
import os
import ScreenControlCore
import Security

/// A device the person approved at this Mac (DESIGN 「등록 목록」).
public struct RegisteredDevice: Codable, Sendable, Identifiable, Hashable, StoredRegistration {
    /// Hex of the device fingerprint: SHA-256 of its public key.
    public let id: String
    public let publicKey: Data
    public let name: String
    public let model: String
    public let attestationKeyID: Data
    public let registeredAt: Date
    public var lastConnectedAt: Date?
    /// The person's own name for it at this Mac; nil until renamed. Display only: the key, the record and every check
    /// stay the registration's. Stores written before it existed read as nil.
    public var alias: String?

    /// What this Mac shows, and tells the person's other devices: their name for it, else the one it registered with.
    public var displayName: String { alias ?? name }

    public enum AliasInput: Equatable, Sendable { case clear, name(String), invalid }

    /// What the person typed, as stored: spaces trimmed and collapsed, NFC. Empty or the registered name goes back to
    /// the registered name. Otherwise it follows the rule for a registered name, so every screen and push can show it.
    public func alias(from text: String) -> AliasInput {
        let typed = text.split(whereSeparator: \.isWhitespace).joined(separator: " ").precomposedStringWithCanonicalMapping
        if typed.isEmpty || typed == name { return .clear }
        return RegistrationInvite.isShowableName(typed) ? .name(typed) : .invalid
    }

    public init(record: RegistrationRecord, attestationKeyID: Data, at date: Date = Date()) {
        id = record.deviceID.map { String(format: "%02x", $0) }.joined()
        publicKey = record.devicePublicKey.x963Representation
        name = record.deviceName
        model = record.deviceModel
        self.attestationKeyID = attestationKeyID
        registeredAt = date
    }
    // No expiry: a registration lasts until the person revokes it at this Mac (D11, `RegistrationLifetime`).
}

public enum ScreenStoreError: Error, Sendable {
    case keychain(OSStatus), corrupt
}

/// Where the store's items live, one per account: the keychain in the app. Tests hand in memory and never reach the
/// person's keychain.
protocol ScreenStoreItems: Sendable {
    func read(_ account: String) throws -> Data?
    func write(_ account: String, _ data: Data) throws
}

/// A store that can also remove one of its items (the community anchor pin and membership on a tombstone). Separate from
/// `ScreenStoreItems` so the in-memory stores the tests hand in keep compiling unchanged.
protocol ScreenStoreDeletableItems: ScreenStoreItems {
    /// Nothing to delete is not an error.
    func delete(_ account: String) throws
}

/// The identity key and the registered devices, where only AgentsToZ Screen can reach them: data-protection keychain
/// items in the app's own access group, which its provisioning profile grants and no other app's signature can claim
/// (DESIGN 「보안 원칙」 2·3). Never a file: another process of the same user could put its own key in a file.
public struct ScreenStore: Sendable {
    static let accessGroup = "DA8QKAQ2C9.com.intenet.agentstozbycs.screen"
    static let service = "com.intenet.agentstozbycs.screen"
    private let items: any ScreenStoreItems

    public init() { items = KeychainScreenStoreItems() }

    init(items: any ScreenStoreItems) { self.items = items }

    func read(_ account: String) throws -> Data? { try items.read(account) }

    func write(_ account: String, _ data: Data) throws { try items.write(account, data) }

    /// Removes one item. Only a runtime Screen's tombstone uses it (Phase 1 C3: the anchor pin and `community-membership`);
    /// a store that cannot delete refuses rather than pretending.
    func delete(_ account: String) throws {
        guard let backend = items as? any ScreenStoreDeletableItems else { throw ScreenStoreError.corrupt }
        try backend.delete(account)
    }

    func inputHoldData() throws -> Data? {
        let data=try read("input-hold-v1");guard data==nil || data!.count<=4096 else { throw ScreenStoreError.corrupt };return data
    }
    func replaceInputHold(expectedGeneration:String?,data:Data,generation:String)throws->Bool {
        guard data.count<=4096,UUID(uuidString:generation)?.uuidString.lowercased()==generation,
              let backend=items as? any ScreenInputHoldAtomicItems else { throw ScreenStoreError.corrupt }
        return try backend.replaceInputHold(expectedGeneration:expectedGeneration,data:data,generation:generation)
    }
    func ownerRecoveryData()throws->Data? { let data=try read("owner-recovery-v1");guard data==nil || data!.count<=524_288 else {throw ScreenStoreError.corrupt};return data }
    func replaceOwnerRecovery(expectedGeneration:String?,data:Data,generation:String)throws->Bool {
        guard data.count<=524_288,UUID(uuidString:generation)?.uuidString.lowercased()==generation,let backend=items as? any ScreenOwnerRecoveryAtomicItems else {throw ScreenStoreError.corrupt}
        return try backend.replaceOwnerRecovery(expectedGeneration:expectedGeneration,data:data,generation:generation)
    }
    /// The Mac identity key, made once in the Secure Enclave. Only its blob is stored; it works on this Mac only.
    public func identity() throws -> SecureEnclaveTranscriptSigner {
        if let blob = try read("identity") { return try SecureEnclaveTranscriptSigner(dataRepresentation: blob) }
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
                                                           .privateKeyUsage, &error) else {
            throw error.map { $0.takeRetainedValue() as Error } ?? ScreenStoreError.corrupt
        }
        let blob = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access).dataRepresentation
        try write("identity", blob)
        return try SecureEnclaveTranscriptSigner(dataRepresentation: blob)
    }

    /// A read-only identity hint. The Viewer still authenticates the pinned key on connection.
    public func existingIdentityFingerprint() throws -> Data? {
        guard let keychain = items as? KeychainScreenStoreItems,
              let blob = try keychain.read("identity", interactionAllowed: false) else { return nil }
        let signer = try SecureEnclaveTranscriptSigner(dataRepresentation: blob)
        return ScreenControlIdentity.fingerprint(of: signer.publicKey)
    }

    /// One row per device, also from a store that holds two for one key (re-registering appended a row before it
    /// replaced one), so the menu, each connection and the key exchange agree on its expiry. The next save stores it so.
    public func devices() throws -> [RegisteredDevice] {
        guard let data = try read("devices") else { return [] }
        guard let devices = try? JSONDecoder().decode([RegisteredDevice].self, from: data) else { throw ScreenStoreError.corrupt }
        return devices.oneRowPerDevice()
    }

    public func save(_ devices: [RegisteredDevice]) throws {
        try write("devices", try JSONEncoder().encode(devices))
    }

    /// The networks approved at this Mac (결정 4), one row per network and at most `NetworkApproval.limit`. A row that
    /// names no valid router is discarded without losing the other approvals. Only its count is reported.
    public func networks(onDiscarded: (Int) -> Void = { _ in }) throws -> [ApprovedNetwork] {
        guard let data = try read("networks") else { return [] }
        let loaded = try Self.decodeNetworks(data)
        if loaded.discardedCount > 0 { onDiscarded(loaded.discardedCount) }
        return loaded.networks
    }

    static func decodeNetworks(_ data: Data) throws -> (networks: [ApprovedNetwork], discardedCount: Int) {
        guard let rows = try? JSONDecoder().decode(NetworkRows.self, from: data) else { throw ScreenStoreError.corrupt }
        return (NetworkApproval.normalized(rows.networks), rows.discardedCount)
    }

    private struct NetworkRows: Decodable {
        var networks: [ApprovedNetwork] = []
        var discardedCount = 0
        init(from decoder: Decoder) throws {
            var rows = try decoder.unkeyedContainer()
            while !rows.isAtEnd {
                let row = try rows.superDecoder()
                do { networks.append(try ApprovedNetwork(from: row)) }
                catch { discardedCount += 1 }
            }
        }
    }

    public func saveNetworks(_ networks: [ApprovedNetwork]) throws {
        try write("networks", try JSONEncoder().encode(NetworkApproval.normalized(networks)))
    }
}

/// The app's keychain items: generic passwords of `ScreenStore.service` in its access group, never synchronized.
struct KeychainScreenStoreItems: ScreenStoreDeletableItems,ScreenInputHoldAtomicItems,ScreenOwnerRecoveryAtomicItems {
    /// Every item names Screen's own group: once a runtime Screen is also entitled to the shared community group, a
    /// query without one would match an item another component planted there (ScreenStoreAccessGroupTests).
    static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: ScreenStore.service,
         kSecAttrAccount as String: account,
         kSecAttrAccessGroup as String: ScreenStore.accessGroup,
         kSecUseDataProtectionKeychain as String: true,
         kSecAttrSynchronizable as String: false]
    }

    func replaceInputHold(expectedGeneration:String?,data:Data,generation:String)throws->Bool {
        try replaceFixed("input-hold-v1",expectedGeneration:expectedGeneration,data:data,generation:generation)
    }
    func replaceOwnerRecovery(expectedGeneration:String?,data:Data,generation:String)throws->Bool {
        try replaceFixed("owner-recovery-v1",expectedGeneration:expectedGeneration,data:data,generation:generation)
    }
    private func replaceFixed(_ account:String,expectedGeneration:String?,data:Data,generation:String)throws->Bool {
        var request=Self.query(account)
        if let expectedGeneration {
            request[kSecAttrGeneric as String]=Data(expectedGeneration.utf8)
            let result=SecItemUpdate(request as CFDictionary,[kSecValueData as String:data,kSecAttrGeneric as String:Data(generation.utf8)] as CFDictionary)
            if result==errSecItemNotFound { return false };guard result==errSecSuccess else { throw ScreenStoreError.keychain(result) };return true
        }
        request[kSecValueData as String]=data;request[kSecAttrGeneric as String]=Data(generation.utf8)
        request[kSecAttrAccessible as String]=kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let result=SecItemAdd(request as CFDictionary,nil)
        if result==errSecDuplicateItem { return false };guard result==errSecSuccess else { throw ScreenStoreError.keychain(result) };return true
    }
    func read(_ account: String) throws -> Data? { try read(account, interactionAllowed: true) }

    func read(_ account: String, interactionAllowed: Bool) throws -> Data? {
        var request = Self.query(account)
        if !interactionAllowed {
            let context = LAContext()
            context.interactionNotAllowed = true
            request[kSecUseAuthenticationContext as String] = context
        }
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw ScreenStoreError.keychain(status) }
        return data
    }

    func write(_ account: String, _ data: Data) throws {
        let status = SecItemUpdate(Self.query(account) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecSuccess { return }
        guard status == errSecItemNotFound else { throw ScreenStoreError.keychain(status) }
        var request = Self.query(account)
        request[kSecValueData as String] = data
        // Readable after the first unlock, so a locked Mac can still answer a registered phone (DESIGN S0-2).
        request[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let added = SecItemAdd(request as CFDictionary, nil)
        guard added == errSecSuccess else { throw ScreenStoreError.keychain(added) }
    }

    func delete(_ account: String) throws {
        let status = SecItemDelete(Self.query(account) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw ScreenStoreError.keychain(status) }
    }
}

extension RegisteredDeviceKeys {
    /// The registry as the key exchange sees it: each device's key with the dates its expiry follows from. A row whose
    /// key does not parse is left out, so it can never connect.
    func set(_ devices: [RegisteredDevice]) {
        set(devices.compactMap { device in
            (try? P256.Signing.PublicKey(x963Representation: device.publicKey)).map {
                Entry(publicKey: $0, registeredAt: device.registeredAt, lastConnectedAt: device.lastConnectedAt)
            }
        })
    }
}
#endif
