#if !CORE_CHECKS
#if os(macOS)
import Foundation
import Security
import XCTest
@testable import ScreenControlCore

/// The shared anchor record in memory, as `ScreenCommunityAnchorKeychain` reads it. Never the person's keychain.
final class AnchorRecordModel: @unchecked Sendable {
    var data: Data?, generation: String?, status = errSecSuccess
    private(set) var fullReads = 0, attributeReads = 0
    var keychain: ScreenCommunityAnchorKeychain {
        ScreenCommunityAnchorKeychain { [self] request in
            if request[kSecReturnData as String] as? Bool == true { fullReads += 1 } else { attributeReads += 1 }
            guard status == errSecSuccess else { return (status, nil) }
            guard let data, let generation else { return (errSecItemNotFound, nil) }
            return (errSecSuccess, [kSecAttrAccessGroup as String: ScreenCommunityAnchorKeychain.sharedGroup, kSecValueData as String: data,
                                    kSecAttrGeneric as String: Data(generation.utf8)] as CFDictionary)
        }
    }
    func store(_ record: ScreenCommunityAnchorRecord?) {
        data = record.flatMap(ScreenCommunityTrustAnchor.serialize); generation = record.map { String($0.generation) }
    }
    var reads: Int { fullReads + attributeReads }
}

/// A trust cache over the model with every read counted: the generation reads, the full resolutions and the pin reads.
final class AnchorTrustSpy: @unchecked Sendable {
    let model = AnchorRecordModel()
    var clock: TimeInterval = 100, entitled = true, pin: Data?, pinThrows = false
    private(set) var generationReads = 0, fullResolutions = 0, pinReads = 0, entitlementReads = 0
    lazy var cache: ScreenCommunityTrustCache = {
        let cache = ScreenCommunityTrustCache(clock: { [unowned self] in clock },
            readGeneration: { [unowned self] in generationReads += 1; return model.keychain.readGeneration() },
            resolve: { [unowned self] readPin in
                fullResolutions += 1
                return ScreenCommunityTrustCache.resolveRuntime(keychain: model.keychain, entitled: { self.entitlementReads += 1; return self.entitled },
                                                                 readPin: readPin)
            })
        cache.usePin { [unowned self] in
            pinReads += 1
            return ScreenCommunityTrustAnchor.pinRead { if pinThrows { throw CocoaError(.fileReadUnknown) }; return pin }
        }
        return cache
    }()
    var reads: Int { generationReads + fullResolutions + pinReads + entitlementReads + model.reads }
}

enum AnchorFixture {
    typealias T = ScreenCommunityTrustAnchor
    static let seal = ScreenCommunityBundleConfiguration.infoKey, marker = ScreenCommunityBundleConfiguration.runtimeTrustKey
    nonisolated(unsafe) static let good: [String: Any] = ["origin": "https://fixture.workers.dev", "issuerPublicKey": "BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8",
                                      "profileId": "51c574e8-2109-4065-92e0-66523c206fe8"]
    nonisolated(unsafe) static let other: [String: Any] = ["origin": "https://other.workers.dev", "issuerPublicKey": "BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8",
                                       "profileId": "51c574e8-2109-4065-92e0-66523c206fe8"]
    nonisolated(unsafe) static let runtime: [String: Any] = [marker: "runtime"]
    static func confirmed(_ anchor: [String: Any] = good, after record: ScreenCommunityAnchorRecord? = nil, now: Int64 = 1) throws -> ScreenCommunityAnchorRecord {
        guard case .write(_, let next) = T.transition(record, .confirm(anchor: anchor, now: now)) else { throw CocoaError(.coderInvalidValue) }
        return next
    }
    static func cleared(_ record: ScreenCommunityAnchorRecord) throws -> ScreenCommunityAnchorRecord {
        guard case .write(_, let next) = T.transition(record, .reset(now: record.setAt + 1)) else { throw CocoaError(.coderInvalidValue) }
        return next
    }
    static func pin(_ record: ScreenCommunityAnchorRecord, adoption: Int64? = nil, digest: String? = nil) -> Data? {
        T.serialize(ScreenCommunityAnchorPin(adoption: adoption ?? record.adoption, confirmedAt: 2, digest: digest ?? record.digest ?? ""))
    }
}

/// Screen's and the Viewer's effective community configuration (Phase 1 B1, B7): the same spy and table as Control's
/// core checks. A seal (valid or not), a seal beside the marker and no marker at all read nothing; only a runtime build
/// reads the shared record and its own pin, and only a pin for the record's adoption anchors it.
final class ScreenCommunityTrustResolutionChecks: XCTestCase {
    typealias F = AnchorFixture
    private func summary(_ resolution: ScreenCommunityTrustResolution) -> String {
        switch resolution {
        case .sealed(let config): "sealed:\(config?.profileID ?? "nil")"
        case let .anchored(config, digest, adoption): "anchored:\(config.origin.absoluteString):\(digest.prefix(8)):\(adoption)"
        case .unconfirmed(let why): "unconfirmed:\(why.rawValue)"
        case .none: "none"
        case .malformed: "malformed"
        }
    }

    func testASealMeansZeroAnchorReads() throws {
        let spy = AnchorTrustSpy()
        let sealed = try ScreenCommunityAuthority(origin: URL(string: "https://fixture.workers.dev")!,
                                                  issuer: try XCTUnwrap(ScreenCommunityBundleConfiguration.parse(info: [F.seal: F.good])).issuer,
                                                  profileID: "51c574e8-2109-4065-92e0-66523c206fe8")
        let rows: [([String: Any], String, Bool)] = [([F.seal: F.good], "sealed:51c574e8-2109-4065-92e0-66523c206fe8", true),
                                                     ([F.seal: "garbage"], "sealed:nil", true),
                                                     ([F.seal: F.good, F.marker: "runtime"], "malformed", false),
                                                     ([:], "none", false), ([F.marker: "Runtime"], "malformed", false), ([F.marker: 1], "malformed", false)]
        for (info, expected, answersSeal) in rows {
            XCTAssertEqual(summary(ScreenCommunityTrust.resolution(info: info, cache: spy.cache)), expected, "\(info)")
            let configured = ScreenCommunityTrust.configured(sealed: sealed, info: info, cache: spy.cache)
            XCTAssertEqual(configured?.profileID, answersSeal ? sealed.profileID : nil, "a seal answers the seal itself, nothing else: \(info)")
            XCTAssertNil(ScreenCommunityTrust.runtimeCache(info: info, cache: spy.cache), "no watcher: \(info)")
        }
        XCTAssertEqual(spy.reads, 0, "no generation, record, pin or entitlement read without the runtime marker")
        // The test process is itself an unmarked build: today's answer, nil, with nothing read.
        XCTAssertNil(ScreenCommunityAuthority.configured)
        XCTAssertNotNil(ScreenCommunityTrust.runtimeCache(info: F.runtime, cache: spy.cache))
        XCTAssertEqual(spy.reads, 0, "handing out the cache reads nothing either")
    }

    func testRuntimeResolutionTable() throws {
        let model = AnchorRecordModel()
        func resolve(pin: Data?, entitled: Bool = true, pinThrows: Bool = false) -> (Int64?, String) {
            let resolved = ScreenCommunityTrustCache.resolveRuntime(keychain: model.keychain, entitled: { entitled }, readPin: {
                ScreenCommunityTrustAnchor.pinRead { if pinThrows { throw CocoaError(.fileReadUnknown) }; return pin }
            })
            return (resolved.generation, summary(resolved.resolution))
        }
        XCTAssertTrue(resolve(pin: nil) == (0, "unconfirmed:absent"))
        let record = try F.confirmed()
        model.store(record)
        let digest = String(try XCTUnwrap(record.digest).prefix(8))
        XCTAssertTrue(resolve(pin: nil) == (record.generation, "unconfirmed:provisional"), "unpinned")
        XCTAssertTrue(resolve(pin: F.pin(record, adoption: record.adoption + 1)) == (record.generation, "unconfirmed:provisional"), "adoption mismatch")
        XCTAssertTrue(resolve(pin: F.pin(record, digest: String(repeating: "a", count: 64))) == (record.generation, "unconfirmed:provisional"), "digest mismatch")
        XCTAssertTrue(resolve(pin: Data("garbage".utf8)) == (record.generation, "unconfirmed:provisional"), "an unreadable pin")
        XCTAssertTrue(resolve(pin: nil, pinThrows: true) == (record.generation, "unconfirmed:provisional"), "a pin read that failed")
        XCTAssertTrue(resolve(pin: F.pin(record)) == (record.generation, "anchored:https://fixture.workers.dev:\(digest):\(record.adoption)"))
        let before = model.reads
        XCTAssertTrue(resolve(pin: F.pin(record), entitled: false) == (nil, "unconfirmed:unavailable"), "a failed entitlement check")
        XCTAssertEqual(model.reads, before, "and no keychain call after it")
        let cleared = try F.cleared(record)
        model.store(cleared)
        XCTAssertTrue(resolve(pin: F.pin(record)) == (cleared.generation, "unconfirmed:cleared"), "a tombstone")
        model.status = errSecInteractionNotAllowed
        XCTAssertTrue(resolve(pin: F.pin(record)) == (nil, "unconfirmed:unavailable"), "locked or unreadable is never absent")
        // The runtime answer of `configured`: the pinned anchor's authority, nothing while unconfirmed.
        let spy = AnchorTrustSpy()
        spy.model.store(record)
        XCTAssertNil(ScreenCommunityTrust.configured(sealed: nil, info: F.runtime, cache: spy.cache))
        spy.pin = F.pin(record); spy.cache.forget()
        let authority = try XCTUnwrap(ScreenCommunityTrust.configured(sealed: nil, info: F.runtime, cache: spy.cache))
        XCTAssertEqual([authority.origin.absoluteString, authority.profileID], ["https://fixture.workers.dev", "51c574e8-2109-4065-92e0-66523c206fe8"])
        XCTAssertEqual(authority.issuer.x963Representation, try XCTUnwrap(ScreenCommunityBundleConfiguration.parse(info: [F.seal: F.good])).issuer.x963Representation)
    }

    func testCacheReadsOneGenerationPerSecondAndNeverUpgradesOnAFailedRead() throws {
        let spy = AnchorTrustSpy(), record = try F.confirmed()
        spy.model.store(record)
        XCTAssertEqual(summary(spy.cache.current()), "unconfirmed:provisional")
        XCTAssertEqual([spy.fullResolutions, spy.generationReads, spy.pinReads], [1, 0, 1])
        _ = spy.cache.current(); spy.clock += 0.9; _ = spy.cache.current()
        XCTAssertEqual([spy.fullResolutions, spy.generationReads], [1, 0], "under a second: the held answer, nothing read")
        spy.clock += 0.2; _ = spy.cache.current()
        XCTAssertEqual([spy.fullResolutions, spy.generationReads], [1, 1], "after a second: one attributes-only read")
        XCTAssertEqual(spy.model.fullReads, 1, "the generation read never asks for the record's bytes")
        // A pin written elsewhere does not move the generation: still the held answer until `forget()`.
        spy.pin = F.pin(record)
        spy.clock += 1.1
        XCTAssertEqual(summary(spy.cache.current()), "unconfirmed:provisional")
        XCTAssertEqual(spy.fullResolutions, 1)
        // A failed generation read keeps what is held and never resolves: it cannot turn unconfirmed into anchored.
        spy.model.status = errSecInteractionNotAllowed
        spy.clock += 1.1
        XCTAssertEqual(summary(spy.cache.current()), "unconfirmed:provisional")
        XCTAssertEqual(spy.fullResolutions, 1)
        spy.model.status = errSecSuccess
        spy.cache.forget()
        XCTAssertTrue(summary(spy.cache.current()).hasPrefix("anchored:"), "a pin write forgets, then resolves in full")
        XCTAssertEqual(spy.fullResolutions, 2)
        // Another generation resolves again in full; `invalidate()` asks within the second; a clock that went back asks too.
        spy.model.store(try F.cleared(record))
        spy.clock += 1.1
        XCTAssertEqual(summary(spy.cache.current()), "unconfirmed:cleared")
        XCTAssertEqual(spy.fullResolutions, 3)
        let generations = spy.generationReads
        spy.cache.invalidate(); _ = spy.cache.current()
        XCTAssertEqual(spy.generationReads, generations + 1)
        spy.clock -= 10; _ = spy.cache.current()
        XCTAssertEqual(spy.generationReads, generations + 2)
        // A failed read while it held an anchor keeps the anchor only for its generation: the next good read decides.
        let again = try F.confirmed(after: try F.cleared(record), now: 5)
        spy.model.store(again); spy.pin = F.pin(again); spy.cache.forget()
        XCTAssertTrue(summary(spy.cache.current()).hasPrefix("anchored:"))
        spy.model.store(try F.cleared(again)); spy.clock += 1.1
        XCTAssertEqual(summary(spy.cache.current()), "unconfirmed:cleared", "the tombstone is seen on the next look")
        // Installing a pin reader forgets what was resolved without it.
        let resolutions = spy.fullResolutions
        spy.cache.usePin { .absent }; _ = spy.cache.current()
        XCTAssertEqual(spy.fullResolutions, resolutions + 1)
    }

    /// The Viewer (B7): the launch value until its own resolution moves, then nothing, and it stays moved.
    func testAFrozenLaunchAnswersItsLaunchValueUntilItMoves() throws {
        let spy = AnchorTrustSpy(), record = try F.confirmed()
        spy.model.store(record); spy.pin = F.pin(record)
        XCTAssertFalse(spy.cache.movedSinceLaunch(), "nothing frozen: nothing to move from")
        XCTAssertTrue(summary(spy.cache.freezeAtLaunch()).hasPrefix("anchored:"))
        XCTAssertTrue(summary(spy.cache.freezeAtLaunch()).hasPrefix("anchored:"), "freezing twice keeps the first value")
        XCTAssertNotNil(ScreenCommunityTrust.configured(sealed: nil, info: F.runtime, cache: spy.cache))
        spy.clock += 1.1
        XCTAssertFalse(spy.cache.movedSinceLaunch(), "the same generation: not moved")
        // A→nil: the record is cleared. The very next read answers nothing, and the watch says moved.
        spy.model.store(try F.cleared(record)); spy.clock += 1.1
        XCTAssertNil(ScreenCommunityTrust.configured(sealed: nil, info: F.runtime, cache: spy.cache))
        XCTAssertTrue(spy.cache.movedSinceLaunch())
        // Anchored again while it runs: still moved; only a reopen picks it up.
        let again = try F.confirmed(after: try F.cleared(record), now: 5)
        spy.model.store(again); spy.pin = F.pin(again); spy.cache.forget()
        XCTAssertTrue(spy.cache.movedSinceLaunch())
        XCTAssertNil(ScreenCommunityTrust.configured(sealed: nil, info: F.runtime, cache: spy.cache))

        // nil→A: a Viewer opened unconfirmed is moved once this Mac is anchored, and still answers nothing.
        let late = AnchorTrustSpy()
        late.model.store(record)
        XCTAssertEqual(summary(late.cache.freezeAtLaunch()), "unconfirmed:provisional")
        late.pin = F.pin(record); late.cache.forget()
        XCTAssertTrue(late.cache.movedSinceLaunch())
        XCTAssertNil(ScreenCommunityTrust.configured(sealed: nil, info: F.runtime, cache: late.cache))
        // Another anchor in place of the launch one is a move too.
        let swapped = AnchorTrustSpy()
        swapped.model.store(record); swapped.pin = F.pin(record)
        swapped.cache.freezeAtLaunch()
        let replaced = try F.confirmed(F.other, after: try F.cleared(record), now: 3)
        swapped.model.store(replaced); swapped.pin = F.pin(replaced); swapped.cache.forget()
        XCTAssertTrue(swapped.cache.movedSinceLaunch())
    }
}
#endif
#endif
