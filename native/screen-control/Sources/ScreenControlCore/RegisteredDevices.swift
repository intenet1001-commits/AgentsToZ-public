import CryptoKit
import Foundation
import os

// How long a registration lives: until the person revokes it at this Mac (owner decision D11, 2026-11-14 「매번 인증은
// 의미가 없으니 제거하자」, which replaced SR-13's 「90일 무사용 등록은 만료」). The device list and its 「등록 해지」 are the off
// switch, and every connection still notifies the person's phones. No clock is read here: a registration is either stored
// (its key exchange may run) or revoked (refused like an unknown device).
// The 90-day rule shipped on 2026-10-25, so no registration made under it had run out when it was removed: dropping it
// brings back nothing a Mac had already refused.

public enum RegistrationLifetime {
    /// When the registration was last used: its approval at the Mac or its last completed connection, whichever is later.
    /// Ordering only (which phones a push names first); it never ends a registration.
    public static func lastUse(registeredAt: Date, lastConnectedAt: Date?) -> Date {
        max(registeredAt, lastConnectedAt ?? registeredAt)
    }
}

/// A stored registration as the merge below needs it: whose it is, its approval at the Mac, its last connection.
public protocol StoredRegistration: Identifiable {
    var registeredAt: Date { get }
    var lastConnectedAt: Date? { get set }
}

extension Array where Element: StoredRegistration {
    /// One row per device. A store written before re-registering replaced the row can hold two for one key, and readers
    /// that took the first or the last of them disagreed on which row it was. Merged, they all see one registration: the
    /// row of the latest approval, with the latest connection any of the rows saw, where that row stood.
    public func oneRowPerDevice() -> [Element] {
        var latest: [Element.ID: Int] = [:]
        var connected: [Element.ID: Date] = [:]
        for (index, row) in enumerated() {
            if let date = row.lastConnectedAt { connected[row.id] = Swift.max(connected[row.id] ?? date, date) }
            if let kept = latest[row.id], self[kept].registeredAt > row.registeredAt { continue }
            latest[row.id] = index
        }
        return enumerated().compactMap { index, row in
            guard latest[row.id] == index else { return nil }
            var row = row
            row.lastConnectedAt = connected[row.id]
            return row
        }
    }
}

/// The registered device keys as the key exchange asks for them, off the main actor. A device that is not in the set —
/// never registered, or revoked at this Mac — gets no key, so `MacHandshake` refuses it as unknown. A stored registration
/// lasts until it is revoked (D11): no lookup refuses one for its age.
public final class RegisteredDeviceKeys: Sendable {
    public struct Entry: Sendable, StoredRegistration {
        public let publicKey: P256.Signing.PublicKey
        public let registeredAt: Date
        public var lastConnectedAt: Date?

        /// The device ID: the fingerprint of its key.
        public var id: Data { ScreenControlIdentity.fingerprint(of: publicKey) }

        public init(publicKey: P256.Signing.PublicKey, registeredAt: Date, lastConnectedAt: Date?) {
            self.publicKey = publicKey
            self.registeredAt = registeredAt
            self.lastConnectedAt = lastConnectedAt
        }
    }

    private let entries = OSAllocatedUnfairLock(initialState: [Data: Entry]())

    public init() {}

    /// Replaces the whole set. Keyed by the fingerprint of each key, never by a stored ID. Entries for the same key are
    /// one registration (`oneRowPerDevice`), never whichever came last.
    public func set(_ list: [Entry]) {
        let map = Dictionary(uniqueKeysWithValues: list.oneRowPerDevice().map { ($0.id, $0) })
        entries.withLock { $0 = map }
    }

    /// The key for `deviceID` while it is registered; nil when unknown or revoked.
    public func key(for deviceID: Data) -> P256.Signing.PublicKey? {
        entries.withLock { $0[deviceID] }?.publicKey
    }
}
