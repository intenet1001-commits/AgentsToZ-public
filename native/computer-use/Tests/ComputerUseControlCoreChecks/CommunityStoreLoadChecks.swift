import Foundation
import Security
import CryptoKit
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

/// The in-memory keychain model (ControlKeychainModel) behind a lock switch, the way a locked Mac answers Control:
/// errSecInteractionNotAllowed for every call.
final class LockableKeychain: ControlKeychainItems, @unchecked Sendable {
    let inner: ControlKeychainModel
    var locked = false
    private(set) var copies = 0
    init(_ inner: ControlKeychainModel) { self.inner = inner }
    func copyMatching(_ query: [String: Any]) -> (status: OSStatus, value: CFTypeRef?) {
        copies += 1
        return locked ? (errSecInteractionNotAllowed, nil) : inner.copyMatching(query)
    }
    func add(_ attributes: [String: Any]) -> OSStatus { locked ? errSecInteractionNotAllowed : inner.add(attributes) }
    func update(_ query: [String: Any], _ changes: [String: Any]) -> OSStatus { locked ? errSecInteractionNotAllowed : inner.update(query, changes) }
    func delete(_ query: [String: Any]) -> OSStatus { locked ? errSecInteractionNotAllowed : inner.delete(query) }
}

/// R2 (1호, 2026-11-10): a Control process whose first community read met a locked keychain answered
/// `storeAvailable:false` until it was restarted.
enum CommunityStoreLoadChecks {
    static let own = ControlKeychainQuery.ownGroup
    static let profile = "51c574e8-2109-4065-92e0-66523c206fe8", device = "0f8fad5b-d9cb-469f-a165-70867728950e"
    static func binding() -> CommunityControlBinding {
        CommunityControlBinding(profileID: profile, deviceID: device,
            publicKey: CommunityControlLease.encodeURL(P256.Signing.PrivateKey().publicKey.x963Representation), agentDeviceID: device)
    }
    static func keychain(storing value: Data?) -> LockableKeychain {
        let model = ControlKeychainModel(entitled: [own])
        if let value {
            var item = ControlKeychainQuery.binding; item[kSecValueData as String] = value
            model.items.append(item)
        }
        return LockableKeychain(model)
    }

    static func testALockedLoadRecoversOnTheNextRequest() throws {
        try check(CommunityStoreReadFailure(status: errSecInteractionNotAllowed) == .locked, "-25308 is a lock")
        for status in [errSecMissingEntitlement, errSecDecode, errSecAuthFailed, errSecNotAvailable, errSecParam] {
            try check(CommunityStoreReadFailure(status: status) == .unavailable, "\(status) is not a lock")
        }
        let stored = binding(), keychain = keychain(storing: try JSONEncoder().encode(stored))
        keychain.locked = true
        var load = CommunityStoreLoad(), found: CommunityControlBinding?
        let read = { if let b = try CommunityBindingStore.read(items: keychain) { found = b } }
        try check(!load.load(tick: 100, read), "a locked first read loads nothing")
        try check(load.phase == .unread(lastAttempt: 100) && !load.loaded && !load.failed && found == nil, "a locked first read stays unread, not failed")
        keychain.locked = false
        try check(!load.load(tick: 101, read) && keychain.copies == 1, "the unlock is seen on the next attempt, not inside the interval")
        try check(load.load(tick: 102, read), "the next request after the interval reads it")
        try check(load.loaded && found == stored, "the stored registration is the one read: nothing was lost")
        try check(!load.load(tick: 200, read) && keychain.copies == 2, "a loaded store is not loaded again")
        // The status reply keeps its exact v3 shape: false while unread, true once read.
        let unread = CommunityStatusResponse.make(authority: nil, storeAvailable: CommunityStoreLoad().loaded, binding: nil)
        try check(Set(unread.keys) == ["communityProtocolVersion", "configured", "storeAvailable", "authority", "binding"]
                  && unread["storeAvailable"] as? Bool == false, "status while unread says storeAvailable:false with no new key")
        try check(CommunityStatusResponse.make(authority: nil, storeAvailable: load.loaded, binding: nil)["storeAvailable"] as? Bool == true, "and true once read")

    }

    static func testLockedRequestsRefuse() throws {
        let keychain = keychain(storing: try JSONEncoder().encode(binding()))
        keychain.locked = true
        var load = CommunityStoreLoad()
        load.load(tick: 0) { _ = try CommunityBindingStore.read(items: keychain) }
        for code in ["community-store-unavailable", "community-not-configured", "community-not-prepared", "community-not-authorized", "community-not-enrolled"] {
            try expectCode(code, notDispatched: true) { try load.require(code) }
        }
        var failed = CommunityStoreLoad(); failed.fail()
        try expectCode("community-store-unavailable") { try failed.require("community-store-unavailable") }
        var loaded = CommunityStoreLoad(); loaded.load(tick: 0) {}
        try loaded.require("community-store-unavailable")

    }

    static func testPermanentFailuresStayPermanent() throws {
        // A record that does not decode, an oversized one and a status that is not a lock fail for good, unlock or not.
        for (name, data) in [("garbage", Data("not json".utf8)), ("oversized", Data(repeating: 0x20, count: 8193)),
                             ("invalid", try JSONEncoder().encode(CommunityControlBinding(profileID: "x", deviceID: device, publicKey: "x")))] {
            let keychain = keychain(storing: data)
            var load = CommunityStoreLoad()
            try check(!load.load(tick: 0, { _ = try CommunityBindingStore.read(items: keychain) }) && load.failed, "\(name) is permanent")
            try check(!load.load(tick: 1_000, { _ = try CommunityBindingStore.read(items: keychain) }) && keychain.copies == 1, "\(name) is never read again")
        }
        var refused = CommunityStoreLoad()
        refused.load(tick: 0) { throw CommunityStoreReadFailure(status: errSecMissingEntitlement) }
        try check(refused.failed, "an entitlement refusal is permanent")
        refused.load(tick: 10) { throw CheckFailure(description: "a failed store was read again") }
        // The deliberate fail-closed fences (disable that did not commit, a receive write the keychain refused).
        var fenced = CommunityStoreLoad(); fenced.load(tick: 0) {}
        fenced.fail()
        try check(fenced.failed && !fenced.loaded, "fail() after a load is permanent")
        fenced.load(tick: 100) { throw CheckFailure(description: "a fenced store was read again") }
        try check(fenced.failed, "and stays failed")
        var reset = CommunityStoreLoad(); reset.fail(); reset.settle(failed: false)
        try check(reset.loaded, "a reset that removed the record leaves an empty, loaded store")
        reset.settle(failed: true)
        try check(reset.failed, "one that could not remove it fails for good")
        // A permanent failure of the first read still says storeAvailable:false.
        try check(CommunityStatusResponse.make(authority: nil, storeAvailable: refused.loaded, binding: nil)["storeAvailable"] as? Bool == false, "status")
    }

    static func testRetriesAreBounded() throws {
        let keychain = keychain(storing: try JSONEncoder().encode(binding()))
        keychain.locked = true
        var load = CommunityStoreLoad()
        // A status read every 100 ms for 10 s on a locked Mac: one keychain read per retry interval, never more.
        for step in 0..<100 { load.load(tick: 50 + Double(step) / 10) { _ = try CommunityBindingStore.read(items: keychain) } }
        try check(keychain.copies == 5 && !load.failed && !load.loaded, "100 requests in 10 s made \(keychain.copies) reads, 5 expected")
        // A clock that moved backwards does not hold the next attempt off forever.
        load.load(tick: 1) { _ = try CommunityBindingStore.read(items: keychain) }
        try check(keychain.copies == 6, "an earlier tick reads again")
        try check(CommunityStoreLoad.retryInterval > 0 && CommunityStoreLoad.retryInterval <= 5, "the retry interval is short and non-zero")
    }
}
