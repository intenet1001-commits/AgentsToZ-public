import Foundation
import Security
import CryptoKit
#if !CORE_CHECKS
import ComputerUseApproval
#endif

// R2 (1호, 2026-11-10): Control restarted itself into an update while the Mac was locked. Its first community request
// read the binding item, the keychain answered errSecInteractionNotAllowed (-25308, "keychain is locked"), and the
// service marked its store unavailable for good: it made no keychain call for three hours after the unlock and kept
// answering `storeAvailable:false`, which the sidecar said as "register this device". The registration was intact.
// A locked read is now only "not read yet": the next request reads again, at most once per `retryInterval`.

/// How one read of an item in Control's own community store failed.
public enum CommunityStoreReadFailure: Error, Equatable, Sendable {
    /// The keychain is locked (errSecInteractionNotAllowed). The item may be fine: read it again later.
    case locked
    /// Anything else: a status that is not a lock, or an item that is oversized, not data or does not decode. Permanent.
    case unavailable
    public init(status: OSStatus) { self = status == errSecInteractionNotAllowed ? .locked : .unavailable }
}

/// One copy of a store item's bytes. Nil only when there is no such item.
public enum CommunityStoreItem {
    public static func data(_ query: [String: Any], limit: Int, items: any ControlKeychainItems) throws -> Data? {
        var q = query; q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        let (status, value) = items.copyMatching(q)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw CommunityStoreReadFailure(status: status) }
        guard let data = value as? Data, data.count <= limit else { throw CommunityStoreReadFailure.unavailable }
        return data
    }
}

/// Control's binding item (ControlKeychainQuery.binding). A record that does not decode, is not valid or names no P-256
/// point is `.unavailable`, never "not registered".
public enum CommunityBindingStore {
    public static func read(items: any ControlKeychainItems = SystemControlKeychainItems()) throws -> CommunityControlBinding? {
        guard let data = try CommunityStoreItem.data(ControlKeychainQuery.binding, limit: 8192, items: items) else { return nil }
        guard let binding = try? JSONDecoder().decode(CommunityControlBinding.self, from: data), binding.valid,
              let bytes = try? CommunityControlLease.decodeURL(binding.publicKey),
              (try? P256.Signing.PublicKey(x963Representation: bytes)) != nil else { throw CommunityStoreReadFailure.unavailable }
        return binding
    }
}

/// Whether this process has read one of its community store items. `unread` is the only state that reads again: a
/// locked first read leaves it unread, and the next request (status, handle or sync) tries once more, never more often
/// than `retryInterval`. A read that fails for any other reason, and every deliberate fail-closed `fail()`, is permanent.
public struct CommunityStoreLoad: Equatable, Sendable {
    public enum Phase: Equatable, Sendable { case unread(lastAttempt: TimeInterval?), loaded, failed }
    /// The main app reads status every few seconds; a locked Mac costs at most one keychain read per interval.
    public static let retryInterval: TimeInterval = 2
    public private(set) var phase: Phase = .unread(lastAttempt: nil)
    public init() {}
    public var loaded: Bool { phase == .loaded }
    public var failed: Bool { phase == .failed }
    /// At most one attempt. `read` runs only while unread and the last attempt is at least `retryInterval` old (`tick`
    /// is monotonic seconds, ProcessInfo.systemUptime). True only when this call loaded the store.
    @discardableResult
    public mutating func load(tick: TimeInterval, _ read: () throws -> Void) -> Bool {
        guard case .unread(let last) = phase else { return false }
        if let last, tick >= last, tick - last < Self.retryInterval { return false }
        do { try read(); phase = .loaded; return true }
        catch CommunityStoreReadFailure.locked { phase = .unread(lastAttempt: tick); return false }
        catch { phase = .failed; return false }
    }
    /// A deliberate fail-closed fence: never read again in this process.
    public mutating func fail() { phase = .failed }
    /// After 「내 커뮤니티 연결 해제」: the record is gone (loaded, nothing in it) or could not be removed (failed).
    public mutating func settle(failed: Bool) { phase = failed ? .failed : .loaded }
    /// Every operation that needs the store refuses until it is loaded, with its own code.
    public func require(_ code: String) throws { guard loaded else { throw ControlError.refuse(code) } }
}
