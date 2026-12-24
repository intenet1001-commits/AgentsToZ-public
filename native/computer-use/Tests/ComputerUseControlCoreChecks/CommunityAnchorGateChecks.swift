import Foundation
import CryptoKit
import Security
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

/// Slice B: which configuration a Control build runs with, what a runtime build without a pinned anchor may still do, and
/// that a sealed build's answers, codes and stored binding are what they were. Memory and spies only, never the keychain.
enum CommunityAnchorGateChecks {
    static let seal = CommunityControlBundleConfiguration.infoKey, marker = CommunityControlBundleConfiguration.runtimeTrustKey
    static var good: [String: Any] { CommunityTrustAnchorChecks.good }
    static let now = CommunityTrustAnchorChecks.now

    /// Counts every read the glue could make; the resolution it returns is never consulted in these rows.
    final class Spy: @unchecked Sendable {
        var generations = 0, resolves = 0, clock: TimeInterval = 100
        var generation: CommunityControlAnchorGenerationRead = .absent
        var resolved: CommunityControlTrustCache.Resolved = (0, .unconfirmed(.absent))
        lazy var cache = CommunityControlTrustCache(clock: { [unowned self] in self.clock },
            readGeneration: { [unowned self] in self.generations += 1; return self.generation },
            resolve: { [unowned self] in self.resolves += 1; return self.resolved })
    }
    static func summary(_ r: CommunityControlTrustResolution) -> String {
        switch r {
        case .sealed(let c): "sealed:\(c?.profileID ?? "nil")"
        case let .anchored(c, digest, adoption): "anchored:\(c.profileID):\(digest.prefix(8)):\(adoption)"
        case .unconfirmed(let state): "unconfirmed:\(state.rawValue)"
        case .none: "none"
        case .malformed: "malformed"
        }
    }

    /// Owner invariant 1: the effective configuration of a sealed, unmarked or malformed build touches no anchor, pin,
    /// generation or SecTask, through the same entry `CommunityControlAuthority.configured` uses.
    static func testSealMeansZeroAnchorReads() throws {
        let spy = Spy()
        for (info, expected) in [([seal: good], "sealed:51c574e8-2109-4065-92e0-66523c206fe8"), ([seal: "garbage"], "sealed:nil"),
                                 ([seal: good, marker: "runtime"], "malformed"), ([:], "none"), ([marker: "Runtime"], "malformed"),
                                 ([marker: 1], "malformed"), ([seal: [String: Any](), marker: "runtime"], "malformed")] as [([String: Any], String)] {
            let got = summary(CommunityControlTrust.resolution(info: info, cache: spy.cache))
            let config = CommunityControlTrust.configured(info: info, cache: spy.cache)
            try check(got == expected && spy.generations == 0 && spy.resolves == 0, "\(expected): got \(got), \(spy.generations)/\(spy.resolves) reads")
            // The seal itself, exactly as the seal parser reads it today.
            try check(config?.profileID == CommunityControlBundleConfiguration.parse(info: info)?.profileID || expected == "malformed", "\(expected) config")
            try check(expected != "malformed" || config == nil, "a malformed build has no configuration")
            try check(CommunityAnchorTrust(CommunityControlTrust.resolution(info: info, cache: spy.cache)) == (got.hasPrefix("sealed") ? .sealed : .none), "\(expected) gate trust")
        }
        try check(spy.generations == 0 && spy.resolves == 0, "no read at all")
        // The runtime glue does read: one generation read, then a full resolve, for the first request.
        _ = CommunityControlTrust.resolution(info: [marker: "runtime"], cache: spy.cache)
        try check(spy.resolves == 1, "a runtime build resolves")
        // The pure resolver's own entitlement closure: a runtime build that is not entitled to [own, shared] reads no record.
        let model = ControlKeychainModel(entitled: [CommunityTrustAnchorChecks.own, CommunityTrustAnchorChecks.shared])
        let resolved = CommunityControlTrustCache.resolveRuntime(keychain: CommunityControlAnchorKeychain(items: model), entitled: { false })
        try check(summary(resolved.resolution) == "unconfirmed:unavailable" && resolved.generation == nil && model.calls.isEmpty,
                  "a failed entitlement check gives unconfirmed(unavailable) with no keychain call")
    }

    /// The runtime table against an in-memory keychain: only Control's own pin on this adoption of this anchor anchors.
    static func testRuntimeResolutionTable() throws {
        let own = CommunityTrustAnchorChecks.own, shared = CommunityTrustAnchorChecks.shared
        let model = ControlKeychainModel(entitled: [own, shared])
        let keychain = CommunityControlAnchorKeychain(items: model)
        func resolve() -> (Int64?, String) { let r = CommunityControlTrustCache.resolveRuntime(keychain: keychain, entitled: { true }); return (r.generation, summary(r.resolution)) }
        try check(resolve() == (0, "unconfirmed:absent"), "absent")
        guard case let .write(_, provisional) = CommunityControlTrustAnchor.transition(nil, .confirm(anchor: good, now: now)) else { throw CheckFailure(description: "confirm") }
        try check(try keychain.commit(.write(expectedGeneration: nil, record: provisional)), "record")
        try check(resolve() == (1, "unconfirmed:provisional"), "unpinned")
        let digest = provisional.digest!
        try keychain.writePin(CommunityControlAnchorPin(adoption: 2, confirmedAt: now, digest: digest))
        try check(resolve() == (1, "unconfirmed:provisional"), "adoption mismatch")
        try keychain.writePin(CommunityControlAnchorPin(adoption: 1, confirmedAt: now, digest: String(repeating: "a", count: 64)))
        try check(resolve() == (1, "unconfirmed:provisional"), "digest mismatch")
        try keychain.writePin(CommunityControlAnchorPin(adoption: 1, confirmedAt: now, digest: digest))
        try check(resolve() == (1, "anchored:51c574e8-2109-4065-92e0-66523c206fe8:\(digest.prefix(8)):1"), "pinned")
        let reset = CommunityControlTrustAnchor.transition(provisional, .reset(now: now))
        try check(try keychain.commit(reset), "reset")
        try check(resolve() == (2, "unconfirmed:cleared"), "cleared, whatever the pin")
        model.items[0][kSecAttrGeneric as String] = Data("9".utf8)
        try check(resolve() == (nil, "unconfirmed:unavailable"), "unreadable record")
        // A pin in the shared group is not Control's pin.
        let planted = ControlKeychainModel(entitled: [own, shared])
        let plantedKeychain = CommunityControlAnchorKeychain(items: planted)
        _ = try plantedKeychain.commit(.write(expectedGeneration: nil, record: provisional))
        planted.items.append([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: ControlKeychainQuery.anchorPinService,
                              kSecAttrAccount as String: "pin", kSecAttrAccessGroup as String: shared,
                              kSecValueData as String: CommunityControlTrustAnchor.serialize(CommunityControlAnchorPin(adoption: 1, confirmedAt: now, digest: digest))!])
        try check(summary(CommunityControlTrustCache.resolveRuntime(keychain: plantedKeychain, entitled: { true }).resolution) == "unconfirmed:provisional",
                  "a shadow pin does not anchor")
    }

    /// One generation read per request, none in a held request after the first, a full read only when the generation
    /// moved or a pin changed, and a failed read never raising trust.
    static func testCache() throws {
        let spy = Spy()
        let anchored = CommunityControlTrustResolution.anchored(CommunityControlBundleConfiguration.parse(info: [seal: good])!, digest: String(repeating: "b", count: 64), adoption: 1)
        spy.resolved = (3, anchored); spy.generation = .generation(3)
        func request(_ reads: Int) -> String {
            spy.cache.beginRequest(); defer { spy.cache.endRequest() }
            var last = ""
            for _ in 0..<reads { last = summary(spy.cache.current()); spy.clock += 2 }
            return last
        }
        try check(request(3).hasPrefix("anchored") && spy.resolves == 1 && spy.generations == 0, "first request: one full read, held for the rest")
        try check(request(3).hasPrefix("anchored") && spy.resolves == 1 && spy.generations == 1, "next request: one generation read, no full read")
        try check(request(1).hasPrefix("anchored") && spy.resolves == 1 && spy.generations == 2, "each request asks once")
        // Outside a request the 1-second window answers without a read.
        _ = spy.cache.current(); let before = spy.generations
        spy.clock += 0.5; _ = spy.cache.current()
        try check(spy.generations == before, "inside the window: no read")
        spy.clock += 0.6; _ = spy.cache.current()
        try check(spy.generations == before + 1 && spy.resolves == 1, "after the window: one generation read")
        // A failed generation read keeps the anchored result it holds, and asks again next time.
        spy.generation = .unavailable; spy.clock += 2
        try check(summary(spy.cache.current()).hasPrefix("anchored") && spy.resolves == 1, "kept for its generation")
        _ = spy.cache.current()
        try check(spy.generations == before + 3, "a failed read is not a check")
        // Inside a request a failed read answers the rest of that request; it is still not a check, so the next read after the
        // request, even within the second, asks again (tests review 2026-11-10).
        spy.cache.beginRequest()
        _ = spy.cache.current(); _ = spy.cache.current()
        try check(spy.generations == before + 4, "one generation read per request, failed or not")
        spy.cache.endRequest()
        spy.clock += 0.1; _ = spy.cache.current()
        try check(spy.generations == before + 5 && spy.resolves == 1, "a failed read inside a request is not a check either")
        // Another generation resolves in full.
        spy.generation = .generation(4); spy.resolved = (4, .unconfirmed(.cleared)); spy.clock += 2
        try check(summary(spy.cache.current()) == "unconfirmed:cleared" && spy.resolves == 2, "the generation moved")
        // A failed read never turns that into anchored, even when a full read would say so.
        spy.generation = .unavailable; spy.resolved = (4, anchored)
        for _ in 0..<3 { spy.clock += 2; try check(summary(spy.cache.current()) == "unconfirmed:cleared", "never upgrades") }
        try check(spy.resolves == 2, "a failed read never resolves")
        // A pin written or deleted (same generation) is seen at once.
        spy.generation = .generation(4); spy.cache.forget()
        try check(summary(spy.cache.current()).hasPrefix("anchored") && spy.resolves == 3, "forget resolves in full")
        // No record: generation 0 matches only "absent".
        spy.generation = .absent; spy.resolved = (0, .unconfirmed(.absent)); spy.clock += 2
        try check(summary(spy.cache.current()) == "unconfirmed:absent" && spy.resolves == 4, "the record went away")
        spy.clock += 2; _ = spy.cache.current()
        try check(spy.resolves == 4, "still absent: no full read")
        // An unknown generation (the full read failed) is never "unchanged".
        spy.generation = .generation(5); spy.resolved = (nil, .unconfirmed(.unavailable)); spy.clock += 2
        _ = spy.cache.current(); spy.clock += 2; _ = spy.cache.current()
        try check(spy.resolves == 6, "an unreadable record is read again")
        // A clock that went backwards is not inside the window.
        spy.resolved = (5, anchored); spy.clock += 2; _ = spy.cache.current(); let resolves = spy.resolves, generations = spy.generations
        spy.clock -= 10; _ = spy.cache.current()
        try check(spy.generations == generations + 1 && spy.resolves == resolves, "backwards: asks again")
    }

    /// Every operation in every trust state: sealed and unmarked builds proceed exactly as before; an unconfirmed runtime
    /// build keeps status, off and reception reads and refuses the rest before any other check.
    static func testGateTable() throws {
        let ops = ["community-status", "community-prepare", "community-install", "community-refresh", "community-sign", "community-authorize",
                   "community-disable", "community-receive-status", "community-receive-restrict", "community-receive-review",
                   "community-receive-review-status", "community-anchor-status", "community-anchor-propose", CommunityAnchorGate.receiveContext]
        // Slice C: the anchor's own status and propose are how an unconfirmed build gets confirmed; they never install.
        let allowed: Set<String> = ["community-status", "community-disable", "community-receive-status", "community-receive-restrict",
                                    "community-receive-review-status", "community-anchor-status", "community-anchor-propose"]
        let digest = String(repeating: "c", count: 64)
        func decide(_ op: String, _ trust: CommunityAnchorTrust) -> String {
            do { return "proceed:\(try CommunityAnchorGate.decide(op: op, trust: trust).anchorDigest ?? "-")" }
            catch let error as ControlError { return "refuse:\(error.code):\(error.notDispatched)" }
            catch { return "other" }
        }
        for op in ops {
            try check(decide(op, .sealed) == "proceed:-" && decide(op, .none) == "proceed:-", "\(op): sealed and none proceed unchanged")
            try check(decide(op, .anchored(digest: digest, adoption: 1)) == "proceed:\(digest)", "\(op): anchored proceeds with its digest")
            try check(decide(op, .unconfirmed) == (allowed.contains(op) ? "proceed:-" : "refuse:community-anchor-unconfirmed:true"), "\(op): unconfirmed")
        }
        try check(CommunityAnchorGate.unconfirmedAllowed == allowed, "allow list")
        // Every request shape Control accepts is in the table.
        let decodable = ["community-status", "community-prepare", "community-install", "community-refresh", "community-sign", "community-authorize",
                         "community-disable", "community-receive-status", "community-receive-restrict", "community-receive-review", "community-receive-review-status",
                         "community-anchor-status", "community-anchor-propose"]
        try check(Set(decodable).isSubset(of: Set(ops)), "every op")
        // Activation follows an installed lease of a pinned anchor only.
        let anchored = CommunityAnchorTrust.anchored(digest: digest, adoption: 2)
        func activation(_ op: String, _ trust: CommunityAnchorTrust, _ installed: Bool) -> (digest: String, adoption: Int64)? {
            CommunityAnchorGate.activation(op: op, admission: CommunityAnchorAdmission(trust: trust), installed: installed)
        }
        try check(activation("community-install", anchored, true)! == (digest, 2), "install activates")
        try check(activation("community-refresh", anchored, true) != nil, "refresh installed:true activates")
        for (op, trust, installed) in [("community-refresh", anchored, false), ("community-install", CommunityAnchorTrust.sealed, true),
                                       ("community-install", .none, true), ("community-install", .unconfirmed, true), ("community-authorize", anchored, true)] {
            try check(activation(op, trust, installed) == nil, "\(op) \(trust) \(installed): no activation")
        }
        // The trust each resolution maps to; a malformed build is gated like none and has no authority.
        let config = CommunityControlBundleConfiguration.parse(info: [seal: good])!
        for (resolution, trust) in [(CommunityControlTrustResolution.sealed(config), CommunityAnchorTrust.sealed), (.sealed(nil), .sealed),
                                    (.none, .none), (.malformed, .none), (.anchored(config, digest: digest, adoption: 3), .anchored(digest: digest, adoption: 3)),
                                    (.unconfirmed(.absent), .unconfirmed), (.unconfirmed(.unavailable), .unconfirmed), (.unconfirmed(.active), .unconfirmed)] {
            try check(CommunityAnchorTrust(resolution) == trust, "\(summary(resolution)) → \(trust)")
        }
    }

    /// Owner invariant 2: community-status keeps v3's five keys and three authority keys in every mode; a sealed answer is
    /// today's bytes.
    static func testStatusKeys() throws {
        let config = CommunityControlBundleConfiguration.parse(info: [seal: good])!
        let authority = CommunityControlAuthority(issuer: config.issuer, profileID: config.profileID, origin: config.origin)
        let binding: [String: Any] = ["candidatePrepared": true, "profileId": "51c574e8-2109-4065-92e0-66523c206fe8"]
        for (name, value, configured) in [("sealed or anchored", authority as CommunityControlAuthority?, true), ("unconfirmed or none", nil, false),
                                          ("no origin", CommunityControlAuthority(issuer: config.issuer, profileID: config.profileID), false)]
                as [(String, CommunityControlAuthority?, Bool)] {
            for (storeAvailable, stored) in [(true, binding as [String: Any]?), (false, nil)] {
                let body = CommunityStatusResponse.make(authority: value, storeAvailable: storeAvailable, binding: stored)
                try check(Set(body.keys) == ["communityProtocolVersion", "configured", "storeAvailable", "authority", "binding"], "\(name) keys")
                try check(body["communityProtocolVersion"] as? Int == 3 && body["configured"] as? Bool == configured
                          && body["storeAvailable"] as? Bool == storeAvailable, "\(name) values")
                if configured {
                    let shown = body["authority"] as? [String: Any]
                    try check(Set(shown.map { Array($0.keys) } ?? []) == ["origin", "profileId", "issuerPublicKey"], "\(name) authority keys")
                } else { try check(body["authority"] is NSNull, "\(name) has no authority") }
                try check(stored == nil ? body["binding"] is NSNull : body["binding"] as? [String: Any] != nil, "\(name) binding")
            }
        }
        // Today's sealed answer, byte for byte (sorted keys, as ControlResponse writes).
        let sealed = ControlResponse.success(CommunityStatusResponse.make(authority: authority, storeAvailable: true, binding: nil))
        let golden = #"{"authority":{"issuerPublicKey":"BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8","origin":"https:\/\/fixture.workers.dev","profileId":"51c574e8-2109-4065-92e0-66523c206fe8"},"binding":null,"communityProtocolVersion":3,"configured":true,"halted":false,"storeAvailable":true,"success":true}"#
        try check(String(decoding: sealed, as: UTF8.self) == golden, "sealed status bytes: \(String(decoding: sealed, as: UTF8.self))")
        let unconfigured = ControlResponse.success(CommunityStatusResponse.make(authority: nil, storeAvailable: true, binding: nil))
        try check(String(decoding: unconfigured, as: UTF8.self) == #"{"authority":null,"binding":null,"communityProtocolVersion":3,"configured":false,"halted":false,"storeAvailable":true,"success":true}"#,
                  "unconfigured status bytes")
        // An anchored build's answer for an installed binding prepared under the anchor: exactly the bytes of
        // tests/fixtures/community-anchored-status.json, which tests/authenticated-community-transport.test.ts runs through
        // the main app's strict component and mobile parsers. The binding's anchorDigest never reaches the status.
        let anchor = try unwrap(CommunityControlTrustAnchor.parseAnchor(good))
        let installed: [String: Any] = ["profileID": "51c574e8-2109-4065-92e0-66523c206fe8", "deviceID": "0f8fad5b-d9cb-469f-a165-70867728950e",
            "publicKey": "BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8",
            "agentDeviceID": "7c9e6679-7425-40de-944b-e07fc1f90ae7", "communityID": "16fd2706-8baf-433b-82eb-8c7fada847da",
            "enrollmentID": "886313e1-3b8a-4372-9b90-0c9aee199e5d", "capabilities": ["teams.run", "agent.communicate"], "revision": 3, "keyEpoch": 1,
            "newestIssuedAt": now, "disabledThroughRevision": 0, "policyDigest": String(repeating: "c", count: 64),
            "anchorDigest": CommunityControlTrustAnchor.digest(anchor)]
        let prepared = try JSONDecoder().decode(CommunityControlBinding.self, from: JSONSerialization.data(withJSONObject: installed))
        try check(prepared.valid && prepared.anchorDigest == CommunityControlTrustAnchor.digest(anchor), "the anchored binding decodes")
        let anchored = ControlResponse.success(CommunityStatusResponse.make(authority: authority, storeAvailable: true,
                                                                            binding: CommunityControlState(binding: prepared).status))
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("tests/fixtures/community-anchored-status.json")
        let expected = String(decoding: try Data(contentsOf: fixture), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        try check(String(decoding: anchored, as: UTF8.self) == expected, "anchored status bytes: \(String(decoding: anchored, as: UTF8.self))")
        try check(!String(decoding: anchored, as: UTF8.self).contains("anchorDigest"), "the anchor digest stays in Control")
    }
    static func unwrap<T>(_ value: T?) throws -> T { guard let value else { throw ApprovalError.invalidPayload }; return value }

    /// Owner invariant 6: a binding without an anchor stores what it stored before, and an older record decodes.
    static func testBindingEncodingUnchanged() throws {
        let profile = "51c574e8-2109-4065-92e0-66523c206fe8", device = "0f8fad5b-d9cb-469f-a165-70867728950e", key = "BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8"
        let sorted = JSONEncoder(); sorted.outputFormatting = [.sortedKeys]
        let fresh = CommunityControlBinding(profileID: profile, deviceID: device, publicKey: key, agentDeviceID: device)
        // JSONEncoder's default key order differs run to run, so "the same bytes" is the same keys and values; sorted, it is exact.
        let golden = #"{"agentDeviceID":"0f8fad5b-d9cb-469f-a165-70867728950e","deviceID":"0f8fad5b-d9cb-469f-a165-70867728950e","disabledThroughRevision":0,"keyEpoch":0,"newestIssuedAt":0,"profileID":"51c574e8-2109-4065-92e0-66523c206fe8","publicKey":"BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8","revision":0}"#
        let freshText = String(decoding: try sorted.encode(fresh), as: UTF8.self)
        try check(freshText == golden, "a fresh binding: \(freshText)")
        let plain = try JSONSerialization.jsonObject(with: JSONEncoder().encode(fresh)) as? NSDictionary
        try check(plain == (try JSONSerialization.jsonObject(with: Data(golden.utf8)) as? NSDictionary), "the stored JSON has the same keys and values")
        // An installed record from before anchors: decodes, re-encodes to itself, and has no anchor.
        let old = #"{"agentDeviceID":"0f8fad5b-d9cb-469f-a165-70867728950e","capabilities":["agent.communicate"],"communityID":"6f9619ff-8b86-4d01-b42d-00cf4fc964ff","deviceID":"0f8fad5b-d9cb-469f-a165-70867728950e","disabledThroughRevision":1,"enrollmentID":"7c9e6679-7425-40de-944b-e07fc1f90ae7","keyEpoch":2,"newestIssuedAt":1793000000000,"policyDigest":"\#(String(repeating: "d", count: 64))","profileID":"51c574e8-2109-4065-92e0-66523c206fe8","publicKey":"\#(key)","revision":3}"#
        let decoded = try JSONDecoder().decode(CommunityControlBinding.self, from: Data(old.utf8))
        try check(decoded.valid && decoded.anchorDigest == nil && decoded.revision == 3 && decoded.locallyOff == false, "an older record decodes")
        try check(String(decoding: try sorted.encode(decoded), as: UTF8.self) == old, "and stores the same bytes back")
        try check(!String(decoding: try JSONEncoder().encode(decoded), as: UTF8.self).contains("anchorDigest"), "no anchor key")
        // An anchored binding round-trips and is a different registration from the same identity without one.
        let digest = String(repeating: "e", count: 64)
        let anchored = CommunityControlBinding(profileID: profile, deviceID: device, publicKey: key, agentDeviceID: device, anchorDigest: digest)
        let back = try JSONDecoder().decode(CommunityControlBinding.self, from: JSONEncoder().encode(anchored))
        try check(back == anchored && back.anchorDigest == digest && anchored.valid, "anchorDigest round-trips")
        try check(!anchored.sameRegistration(fresh) && !fresh.sameRegistration(anchored) && anchored.sameRegistration(back) && fresh.sameRegistration(fresh),
                  "the anchor is part of the registration")
    }

    /// A runtime build's binding must name the pinned anchor; a sealed build never looks.
    static func testAnchorDigestValidationAndRefusal() throws {
        let profile = "51c574e8-2109-4065-92e0-66523c206fe8", device = "0f8fad5b-d9cb-469f-a165-70867728950e", key = "k"
        for bad in ["", String(repeating: "E", count: 64), String(repeating: "e", count: 63), String(repeating: "e", count: 65), String(repeating: "g", count: 64),
                    String(repeating: "e", count: 63) + " "] {
            try check(!CommunityControlBinding(profileID: profile, deviceID: device, publicKey: key, anchorDigest: bad).valid, "\(bad.count) chars refused")
        }
        let digest = String(repeating: "e", count: 64), other = String(repeating: "f", count: 64)
        let none = CommunityControlBinding(profileID: profile, deviceID: device, publicKey: key)
        let mine = CommunityControlBinding(profileID: profile, deviceID: device, publicKey: key, anchorDigest: digest)
        let theirs = CommunityControlBinding(profileID: profile, deviceID: device, publicKey: key, anchorDigest: other)
        try check(none.valid && mine.valid && theirs.valid, "valid shapes")
        let runtime = try CommunityAnchorGate.decide(op: "community-install", trust: .anchored(digest: digest, adoption: 1))
        try runtime.check(mine)
        for refused in [none, theirs] { try expectCode("community-binding-refused", notDispatched: true) { try runtime.check(refused) } }
        for trust in [CommunityAnchorTrust.sealed, .none] {
            let admission = try CommunityAnchorGate.decide(op: "community-install", trust: trust)
            for binding in [none, mine, theirs] { try admission.check(binding) }
        }
    }
}
