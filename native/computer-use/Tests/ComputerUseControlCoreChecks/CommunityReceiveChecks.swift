import Foundation
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

enum CommunityReceiveChecks {
    static let device = "11111111-1111-4111-8111-111111111111", instance = String(repeating: "a", count: 32), binding = String(repeating: "b", count: 64)
    static let now: Int64 = 1_793_622_000_000
    static var peer: CommunityReceivePeer { CommunityReceivePeer.parse(sessionID: "rcu_\(device)_\(instance)_22222222-2222-4222-8222-222222222222")! }
    static func testStrictChangesAndSubject() throws {
        try check(peer.deviceID == device && peer.instance == instance, "the Main-supplied remote caller carries the authenticated portal subject")
        try check(CommunityReceivePeer.parse(sessionID: "rcu_opaque") == nil, "an unbound legacy caller does not bypass Native receive policy")
        for value: [String: Any] in [["allowRemote": true], ["unblockDevices": [device]], ["allowRemote": 0], ["block": ["deviceId": device, "connection": instance, "minutes": 9_007_199_254_000_000]], ["block": ["deviceId": device, "connection": instance, "minutes": "30"]]] {
            try CommunityControlChecks.rejected { _ = try CommunityReceiveChange.decode(value, restoring: false, now: now) }
        }
        try CommunityControlChecks.rejected { _ = try CommunityReceiveChange.decode(["allowRemote": false], restoring: true, now: now) }
        try CommunityControlChecks.rejected { _ = try CommunityReceiveChange.decode(["allowRemote": 1], restoring: true, now: now) }
    }
    static func testBootstrapAndDurableOff() throws {
        let state = try CommunityReceiveState(policy: nil)
        try state.bootstrap(bindingKey: binding, legacyRestricted: false, save: { _ in })
        try check(state.policy!.allows(peer, bindingKey: binding, now: now), "existing standing plus fresh common policy can bootstrap once without another BIO")
        let off = try CommunityReceiveChange.decode(["allowRemote": false], restoring: false, now: now)
        try state.restrict(off, bindingKey: binding, now: now, save: { _ in })
        let encoded = try JSONEncoder().encode(state.policy!), reopened = try CommunityReceiveState(policy: JSONDecoder().decode(CommunityReceivePolicy.self, from: encoded))
        try reopened.bootstrap(bindingKey: binding, legacyRestricted: false, save: { _ in throw CheckFailure(description: "bootstrap replay tried to write") })
        try check(!reopened.policy!.allows(peer, bindingKey: binding, now: now), "restart and a fresh cert never undo a persisted off fence")
        try check(!reopened.policy!.allows(peer, bindingKey: String(repeating: "c", count: 64), now: now), "another enrollment/epoch inherits no positive permission")
    }
    static func testReviewCASAndBlocks() throws {
        let state = try CommunityReceiveState(policy: nil)
        try state.bootstrap(bindingKey: binding, legacyRestricted: false, save: { _ in })
        let before = state.policy!.revision
        try state.restrict(CommunityReceiveChange.decode(["block": ["deviceId": device]], restoring: false, now: now), bindingKey: binding, now: now, save: { _ in })
        let restore = try CommunityReceiveChange.decode(["allowRemote": true, "unblockDevices": [device]], restoring: true, now: now)
        try CommunityControlChecks.rejected { try state.approve(restore, expectedRevision: before, bindingKey: binding, now: now, save: { _ in }) }
        try check(!state.policy!.allows(peer, bindingKey: binding, now: now), "a late authentication callback cannot override a newer block")
        try state.approve(restore, expectedRevision: state.policy!.revision, bindingKey: binding, now: now, save: { _ in })
        try check(state.policy!.allows(peer, bindingKey: binding, now: now), "only the Native App's authenticated approval commit restores the exact current revision")
    }
    static func testMigrationAndStorageFailure() throws {
        let state = try CommunityReceiveState(policy: nil)
        try state.bootstrap(bindingKey: binding, legacyRestricted: true, save: { _ in })
        try check(!state.policy!.allowRemote, "existing legacy off/block is migrated negatively, never silently reopened")
        try CommunityControlChecks.rejected { try state.restrict(CommunityReceiveChange.decode(["allowRemote": false], restoring: false, now: now), bindingKey: binding, now: now, save: { _ in throw CheckFailure(description: "storage refused") }) }
        try check(state.failed && state.policy?.allowRemote == false, "a storage failure leaves no active receive authority in RAM")
        try CommunityControlChecks.rejected { try state.approve(CommunityReceiveChange.decode(["allowRemote": true], restoring: true, now: now), expectedRevision: state.policy!.revision, bindingKey: binding, now: now, save: { _ in }) }
        let bytes = try JSONEncoder().encode(state.policy!)
        let reopened = try CommunityReceiveStorage.decode(policy: bytes, marker: CommunityReceiveStorage.marker)
        try check(reopened == state.policy, "a ready private policy survives an ordinary reopen")
        try CommunityControlChecks.rejected { _ = try CommunityReceiveStorage.decode(policy: nil, marker: CommunityReceiveStorage.marker) }
        try CommunityControlChecks.rejected { _ = try CommunityReceiveStorage.decode(policy: bytes, marker: nil) }
    }
    static func context(_ key: String) -> CommunityReceiveContext {
        CommunityReceiveContext(bindingKey: key, communityID: device, profileID: device, deviceID: device, revision: 3, expiresAt: now + 60_000)
    }
    /// S2 (2026-11-14): after this Mac registers again the stored policy names the old binding. It must be rebindable through
    /// the person's approval only, keep every block, and never come back on by itself.
    static func testRebindKeepsBlocksAndNeedsApproval() throws {
        let other = "33333333-3333-4333-8333-333333333333", second = String(repeating: "c", count: 64), third = String(repeating: "d", count: 64)
        let otherPeer = CommunityReceivePeer.parse(sessionID: "rcu_\(other)_\(instance)_22222222-2222-4222-8222-222222222222")!
        let freshPeer = CommunityReceivePeer.parse(sessionID: "rcu_\(device)_\(String(repeating: "e", count: 32))_22222222-2222-4222-8222-222222222222")!
        let state = try CommunityReceiveState(policy: nil)
        try state.bootstrap(bindingKey: binding, legacyRestricted: false, save: { _ in })
        try state.restrict(CommunityReceiveChange.decode(["block": ["deviceId": other]], restoring: false, now: now), bindingKey: binding, now: now, save: { _ in })
        try state.restrict(CommunityReceiveChange.decode(["block": ["deviceId": device, "connection": instance, "minutes": 30]], restoring: false, now: now), bindingKey: binding, now: now, save: { _ in })
        let old = state.policy!
        try check(!CommunityReceiveStatus.rebindable(configured: true, context: context(binding), policy: old), "the same registration is not a rebind")
        try check(CommunityReceiveStatus.rebindable(configured: true, context: context(second), policy: old), "a new registration with a stored policy is rebindable")
        try check(!CommunityReceiveStatus.rebindable(configured: false, context: context(second), policy: old)
            && !CommunityReceiveStatus.rebindable(configured: true, context: nil, policy: old)
            && !CommunityReceiveStatus.rebindable(configured: true, context: context(second), policy: nil), "no community, no current lease or no policy is never a rebind")
        try check(!old.allows(freshPeer, bindingKey: second, now: now), "the new registration inherits no positive allowance")
        try state.bootstrap(bindingKey: second, legacyRestricted: false, save: { _ in throw CheckFailure(description: "a rebind bootstrapped by itself") })
        try check(state.policy == old, "status never re-bootstraps an existing policy for a new registration")
        let enable = try CommunityReceiveChange.decode(["allowRemote": true], restoring: true, now: now)
        try CommunityControlChecks.rejected { try state.approve(enable, expectedRevision: old.revision - 1, bindingKey: second, now: now, save: { _ in }) }
        try state.approve(enable, expectedRevision: old.revision, bindingKey: second, now: now, save: { _ in })
        let rebound = state.policy!
        try check(rebound.allows(freshPeer, bindingKey: second, now: now) && !rebound.allows(freshPeer, bindingKey: binding, now: now),
                  "the person's approval enables the new registration only")
        try check(rebound.blockedDevices == old.blockedDevices && rebound.blockedConnections == old.blockedConnections
            && !rebound.allows(otherPeer, bindingKey: second, now: now) && !rebound.allows(peer, bindingKey: second, now: now),
                  "a rebind keeps the blocked device and the cut connection")
        try check(!CommunityReceiveStatus.rebindable(configured: true, context: context(second), policy: rebound), "an approved rebind is current again")
        // An unblock alone on yet another registration rebinds without turning receiving on.
        try state.approve(CommunityReceiveChange.decode(["unblockDevices": [other]], restoring: true, now: now), expectedRevision: rebound.revision, bindingKey: third, now: now, save: { _ in })
        try check(state.policy!.bindingKey == third && !state.policy!.allowRemote && !state.policy!.blockedDevices.contains(other), "an unblock never enables a new registration")
        // A block or off on a new registration binds it negatively, and turning it back on is a new consent.
        let fourth = String(repeating: "f", count: 64)
        try state.restrict(CommunityReceiveChange.decode(["allowRemote": false], restoring: false, now: now), bindingKey: fourth, now: now, save: { _ in })
        try check(state.policy!.bindingKey == fourth && !state.policy!.allowRemote && state.policy!.blockedConnections == old.blockedConnections,
                  "off on a new registration keeps the blocks and allows nothing")
        try check(!CommunityReceiveStatus.rebindable(configured: true, context: context(fourth), policy: state.policy), "after the person's off it is a restore, not a rebind")
    }
    /// Control and the main app update apart: version 1 stays the exact shape an older app reads; version 2 adds one key.
    static func testStatusShapesForOldAndNewMainApps() throws {
        let state = try CommunityReceiveState(policy: nil)
        try state.bootstrap(bindingKey: binding, legacyRestricted: false, save: { _ in })
        let v1Keys: Set<String> = ["receiveProtocolVersion", "configured", "authorized", "communityId", "profileId", "deviceId", "issuerRevision",
                                   "expiresAt", "policy", "restorationRequiresAuthentication"]
        let renewed = String(repeating: "c", count: 64)
        for (key, authorized) in [(binding, true), (renewed, false)] {
            let one = CommunityReceiveStatus.body(version: 1, configured: true, available: true, context: context(key), policy: state.policy, now: now)
            try check(Set(one.keys) == v1Keys && one["receiveProtocolVersion"] as? Int == 1 && one["authorized"] as? Bool == authorized
                && JSONSerialization.isValidJSONObject(one), "version 1 is exactly the shape an older main app reads")
            let two = CommunityReceiveStatus.body(version: 2, configured: true, available: true, context: context(key), policy: state.policy, now: now)
            try check(Set(two.keys) == v1Keys.union(["rebindable"]) && two["receiveProtocolVersion"] as? Int == 2
                && two["authorized"] as? Bool == authorized && two["rebindable"] as? Bool == !authorized && JSONSerialization.isValidJSONObject(two),
                      "version 2 adds only rebindable")
            try check((two["expiresAt"] as? Int64) == now + 5_000 && (two["issuerRevision"] as? Int64) == 3, "the current evidence still lives 5 seconds")
        }
        let none = CommunityReceiveStatus.body(version: 2, configured: true, available: true, context: nil, policy: state.policy, now: now)
        try check(none["rebindable"] as? Bool == false && none["authorized"] as? Bool == false && none["communityId"] is NSNull, "no current lease is never a rebind")
        let failed = CommunityReceiveStatus.body(version: 2, configured: true, available: false, context: context(renewed), policy: state.policy, now: now)
        try check(failed["rebindable"] as? Bool == false && failed["authorized"] as? Bool == false, "an unavailable store offers nothing")
        let empty = CommunityReceiveStatus.body(version: 2, configured: true, available: true, context: nil, policy: nil, now: now)
        try check((empty["policy"] as? [String: Any])?["revision"] as? Int == 0 && JSONSerialization.isValidJSONObject(empty), "no policy reads as revision 0")
        try check(CommunityReceiveStatus.reviewReason(rebinding: true) != CommunityReceiveStatus.reviewReason(rebinding: false)
            && CommunityReceiveStatus.reviewReason(rebinding: true).contains("다시 등록") && CommunityReceiveStatus.reviewReason(rebinding: true).contains("막아 둔 기기"),
                  "the rebind prompt says it is the new registration and that blocks stay")
        // The request: an older main app's exact shape is version 1; only a named 2 asks for version 2.
        func request(_ extra: [String: Any], op: String = "community-receive-status") throws -> CommunityControlRequest {
            var body: [String: Any] = ["v": 3, "channel": "management", "op": op]
            if op == "community-receive-status" { body["legacyRestricted"] = false }
            if op == "community-receive-review-status" { body["reviewId"] = device }
            return try CommunityControlRequest.decode(JSONSerialization.data(withJSONObject: body.merging(extra, uniquingKeysWith: { _, b in b })))
        }
        try check(try request([:]).receiveStatusVersion == 1 && request(["receiveProtocolVersion": 2]).receiveStatusVersion == 2, "both main apps are answered")
        for value: Any in [1, 3, "2", true, NSNull(), 2.5] {
            try CommunityControlChecks.rejected { _ = try request(["receiveProtocolVersion": value]) }
        }
        try CommunityControlChecks.rejected { _ = try request(["receiveProtocolVersion": 2, "extra": true]) }
        try CommunityControlChecks.rejected { _ = try request(["receiveProtocolVersion": 2], op: "community-receive-review-status") }
        try CommunityControlChecks.rejected { _ = try request(["legacyRestricted": NSNull(), "receiveProtocolVersion": 2]) }
    }
    static func testTimedConnectionBlock() throws {
        let state = try CommunityReceiveState(policy: nil)
        try state.bootstrap(bindingKey: binding, legacyRestricted: false, save: { _ in })
        try state.restrict(CommunityReceiveChange.decode(["block": ["deviceId": device, "connection": instance, "minutes": 1]], restoring: false, now: now), bindingKey: binding, now: now, save: { _ in })
        try check(!state.policy!.allows(peer, bindingKey: binding, now: now + 59_999) && state.policy!.allows(peer, bindingKey: binding, now: now + 60_000), "only the person's explicit connection-block duration expires automatically")
    }
}
