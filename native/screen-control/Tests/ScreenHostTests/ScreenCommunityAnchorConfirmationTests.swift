#if os(macOS) && !CORE_CHECKS
import Foundation
import LocalAuthentication
import Security
import XCTest
@testable import ScreenControlCore
@testable import ScreenHost

/// The in-memory store can delete, as the keychain one does (the C3 tombstone).
extension HostTestItems: ScreenStoreDeletableItems {
    func delete(_ account: String) throws {
        if failing.withLock({ $0.contains(account) }) { throw ScreenStoreError.keychain(errSecInteractionNotAllowed) }
        _ = items.withLock { $0.removeValue(forKey: account) }
    }
}

/// The shared record in memory, read through the real `ScreenCommunityAnchorKeychain`, with every read counted. Screen's
/// own pin is read from the rig's ScreenStore, as `ScreenServiceEnvironment.runtimeCommunityTrust` installs it.
private final class AnchorRecords: @unchecked Sendable {
    var data: Data?, generation: String?, clock: TimeInterval = 100
    private(set) var reads = 0
    lazy var keychain = ScreenCommunityAnchorKeychain { [unowned self] _ in
        reads += 1
        guard let data, let generation else { return (errSecItemNotFound, nil) }
        return (errSecSuccess, [kSecValueData as String: data, kSecAttrGeneric as String: Data(generation.utf8)] as CFDictionary)
    }
    func cache(store: ScreenStore) -> ScreenCommunityTrustCache {
        let keychain = keychain
        // The cache holds this rig strongly (the service keeps the cache), so a test may drop its own reference.
        let cache = ScreenCommunityTrustCache(clock: { self.clock }, readGeneration: { keychain.readGeneration() },
            resolve: { readPin in ScreenCommunityTrustCache.resolveRuntime(keychain: keychain, entitled: { true }, readPin: readPin) })
        cache.usePin { ScreenCommunityTrustAnchor.pinRead { try store.read(ScreenService.communityAnchorPinAccount) } }
        return cache
    }
    func store(_ record: ScreenCommunityAnchorRecord?) {
        data = record.flatMap(ScreenCommunityTrustAnchor.serialize); generation = record.map { String($0.generation) }; clock += 1.1
    }
    nonisolated(unsafe) static let anchor: [String: Any] = ["origin": "https://fixture.workers.dev",
        "issuerPublicKey": "BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8",
        "profileId": "51c574e8-2109-4065-92e0-66523c206fe8"]
    nonisolated(unsafe) static let other: [String: Any] = ["origin": "https://other.workers.dev",
        "issuerPublicKey": "BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8",
        "profileId": "51c574e8-2109-4065-92e0-66523c206fe8"]
    static func record(_ anchor: [String: Any] = anchor, after previous: ScreenCommunityAnchorRecord? = nil, now: Int64 = 1) -> ScreenCommunityAnchorRecord {
        guard case .write(_, let next) = ScreenCommunityTrustAnchor.transition(previous, .confirm(anchor: anchor, now: now)) else { fatalError("confirm") }
        return next
    }
    static func cleared(_ record: ScreenCommunityAnchorRecord) -> ScreenCommunityAnchorRecord {
        guard case .write(_, let next) = ScreenCommunityTrustAnchor.transition(record, .reset(now: record.setAt + 1)) else { fatalError("reset") }
        return next
    }
    static func pin(_ record: ScreenCommunityAnchorRecord) -> Data {
        ScreenCommunityTrustAnchor.serialize(ScreenCommunityAnchorPin(adoption: record.adoption, confirmedAt: 2, digest: record.digest!))!
    }
}

/// Phase 1 C3: Screen's own 「내 커뮤니티 연결 확인」 and the tombstone, against an in-memory record and store. Nothing here
/// shows a prompt, opens the Viewer socket or reaches the person's keychain.
@MainActor
final class ScreenCommunityAnchorConfirmationTests: XCTestCase {
    private let pinAccount = ScreenService.communityAnchorPinAccount

    private func runtime(_ record: ScreenCommunityAnchorRecord?, rig: HostRig) -> (AnchorRecords, ScreenService, () -> Int) {
        let records = AnchorRecords()
        records.store(record)
        let service = rig.makeService(communityTrust: records.cache(store: rig.store), communityAnchorRecords: records.keychain)
        var opened = 0
        service.communityRegistrationOpener = { opened += 1; return true }
        return (records, service, { opened })
    }

    func testOneConfirmationIsOneAnchorPromptAndWritesOnlyScreensPin() async throws {
        let rig = try HostRig(), record = AnchorRecords.record()
        let (_, service, opened) = runtime(record, rig: rig)
        service.communityAnchorTick()
        let offer = try XCTUnwrap(service.communityAnchorOffer, "provisional and unpinned: the row is offered")
        XCTAssertEqual(offer.host, "fixture.workers.dev")
        XCTAssertEqual(offer.fingerprint, ScreenCommunityTrustAnchor.fingerprint(digest: record.digest!))
        XCTAssertEqual([offer.generation, offer.adoption], [1, 1])
        let before = rig.items.items.withLock { $0 }
        await service.confirmCommunityAnchor()
        XCTAssertEqual(rig.prompts.count, 1)
        XCTAssertEqual(rig.prompts.first?.reason, "AgentsToZ Screen을 내 커뮤니티(fixture.workers.dev)에 연결합니다. 확인 코드 \(offer.fingerprint)")
        XCTAssertEqual(rig.prompts.first?.policy, ScreenAuthentication.anchorConfirm)
        XCTAssertEqual(ScreenAuthentication.anchorConfirm, .deviceOwnerAuthenticationWithBiometricsOrWatch)
        // Only the pin was written, and it is exactly this adoption of this anchor.
        let after = rig.items.items.withLock { $0 }
        XCTAssertEqual(Set(after.keys).subtracting(before.keys), [pinAccount])
        let pin = try XCTUnwrap(ScreenCommunityTrustAnchor.parsePin(try XCTUnwrap(after[pinAccount])))
        XCTAssertEqual([pin.digest], [record.digest!]); XCTAssertEqual(pin.adoption, 1)
        XCTAssertTrue(ScreenCommunityTrustAnchor.pinned(record: record, pin: pin))
        // nil→A ran: the registration opened under that adoption, and remote allow stayed off.
        XCTAssertEqual(opened(), 1)
        XCTAssertTrue(service.communityRegistrationOpen)
        XCTAssertEqual(service.communityAnchorRunning, record.digest! + ":1")
        XCTAssertNotNil(service.communityDirectoryAuthority)
        guard case .off = service.power else { return XCTFail("the confirmation never turns remote allow on") }
        XCTAssertNil(service.communityAnchorOffer)
        // Pinned now: the next look offers nothing and prompts nothing.
        service.communityAnchorTick()
        XCTAssertNil(service.communityAnchorOffer)
        await service.confirmCommunityAnchor()
        XCTAssertEqual(rig.prompts.count, 1)
    }

    func testACancelledPromptWritesNothing() async throws {
        let rig = try HostRig()
        rig.authenticates = false
        let (_, service, opened) = runtime(AnchorRecords.record(), rig: rig)
        service.communityAnchorTick()
        XCTAssertNotNil(service.communityAnchorOffer)
        await service.confirmCommunityAnchor()
        XCTAssertEqual(rig.prompts.count, 1)
        XCTAssertNil(try rig.store.read(pinAccount))
        XCTAssertEqual(opened(), 0)
        XCTAssertFalse(service.communityRegistrationOpen)
        XCTAssertNotNil(service.communityAnchorOffer, "still offered")
        XCTAssertNil(service.communityAnchorNotice, "a cancel is not a problem")
    }

    func testAChangeDuringThePromptWritesNoPin() async throws {
        for change in ["generation", "anchor", "cleared"] {
            let rig = try HostRig(), record = AnchorRecords.record()
            let (records, service, opened) = runtime(record, rig: rig)
            service.communityAnchorTick()
            rig.authenticationReply = { _ in
                switch change {
                case "generation": // the same anchor, activated by another component during the prompt
                    guard case .write(_, let next) = ScreenCommunityTrustAnchor.transition(record, .activate(digest: record.digest!, adoption: 1, now: 5)) else { return false }
                    records.store(next)
                case "anchor": records.store(AnchorRecords.record(AnchorRecords.other, after: AnchorRecords.cleared(record), now: 6))
                default: records.store(AnchorRecords.cleared(record))
                }
                return true
            }
            await service.confirmCommunityAnchor()
            XCTAssertNil(try rig.store.read(pinAccount), change)
            XCTAssertEqual(opened(), 0, change)
            XCTAssertNotNil(service.communityAnchorNotice, change)
            XCTAssertEqual(rig.prompts.count, 1, change)
        }
    }

    func testConfirmationAsksNoRaisingOrTurningOnPromptAndTurningOnWritesNoPin() async throws {
        let rig = try HostRig()
        let (_, service, _) = runtime(AnchorRecords.record(), rig: rig)
        service.communityAnchorTick()
        // 「원격 허용 켜기」 in runtime-unconfirmed mode: whatever it asks, it never writes the anchor pin.
        await service.turnOnFromCommunity(click: nil)
        XCTAssertNil(try rig.store.read(pinAccount))
        XCTAssertFalse(rig.prompts.contains { $0.reason.contains("내 커뮤니티") }, "turning on never asks the anchor question")
        service.turnOff()
        let asked = rig.prompts.count
        await service.confirmCommunityAnchor()
        XCTAssertEqual(rig.prompts.count, asked + 1, "one prompt, the anchor's")
        XCTAssertTrue(rig.prompts.last!.reason.hasPrefix("AgentsToZ Screen을 내 커뮤니티("))
        XCTAssertEqual(rig.prompts.last!.policy, ScreenAuthentication.anchorConfirm)
        XCTAssertNotNil(try rig.store.read(pinAccount))
        guard case .off = service.power else { return XCTFail("remote allow is unchanged by the confirmation") }
        // The source: confirmation never calls the turning-on paths, and only it writes the pin.
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let source = try String(contentsOf: root.appending(path: "Sources/ScreenHost/ScreenService.swift"), encoding: .utf8)
        let start = try XCTUnwrap(source.range(of: "    public func confirmCommunityAnchor() async {"))
        let end = try XCTUnwrap(source.range(of: "\n    }\n", range: start.upperBound..<source.endIndex))
        let body = String(source[start.upperBound..<end.lowerBound])
        for forbidden in ["turnOn", "allowTrustedReceiving", "ScreenAuthentication.raising", "ScreenAuthentication.turningOn"] {
            XCTAssertFalse(body.contains(forbidden), forbidden)
        }
        XCTAssertEqual(source.components(separatedBy: "ScreenAuthentication.anchorConfirm").count - 1, 1, "one anchor prompt in the service")
        XCTAssertEqual(source.components(separatedBy: "write(Self.communityAnchorPinAccount").count - 1, 1, "one pin write, in the confirmation")
        XCTAssertTrue(body.contains("write(Self.communityAnchorPinAccount"))
        let app = try String(contentsOf: root.appending(path: "Sources/AgentsToZScreen/ScreenApp.swift"), encoding: .utf8)
        XCTAssertEqual(app.components(separatedBy: "service.confirmCommunityAnchor()").count - 1, 1)
        XCTAssertTrue(app.contains("Button(\"내 커뮤니티 연결 확인\")"))
    }

    func testTheTombstoneForgetsThePinAndMembershipOnlyWhenPreviousIsScreensOwn() async throws {
        // Screen's own anchor was reset: pin and membership go, the registration closes, owner recovery stays.
        let rig = try HostRig(), record = AnchorRecords.record()
        try rig.store.write(pinAccount, AnchorRecords.pin(record))
        try rig.store.write("community-membership", Data("membership".utf8))
        try rig.store.write("owner-recovery-v1", Data("kept".utf8))
        let (records, service, _) = runtime(record, rig: rig)
        service.communityAnchorConfirmed()
        XCTAssertTrue(service.communityRegistrationOpen)
        records.store(AnchorRecords.cleared(record))
        service.communityAnchorTick()
        XCTAssertFalse(service.communityRegistrationOpen, "A→nil")
        XCTAssertNil(try rig.store.read(pinAccount))
        XCTAssertNil(try rig.store.read("community-membership"))
        XCTAssertEqual(try rig.store.read("owner-recovery-v1"), Data("kept".utf8))
        // The same tombstone is read in full once.
        let reads = records.reads
        service.communityAnchorTick(); service.communityAnchorTick()
        XCTAssertLessThanOrEqual(records.reads - reads, 4, "generation reads only")

        // Another anchor's tombstone (Screen pinned to a different digest), or no pin at all: nothing is deleted.
        for pinned in [true, false] {
            let rig = try HostRig(), mine = AnchorRecords.record(AnchorRecords.other)
            let theirs = AnchorRecords.cleared(AnchorRecords.record())
            if pinned { try rig.store.write(pinAccount, AnchorRecords.pin(mine)) }
            try rig.store.write("community-membership", Data("membership".utf8))
            let (_, service, _) = runtime(theirs, rig: rig)
            service.communityAnchorTick()
            XCTAssertEqual(try rig.store.read(pinAccount) != nil, pinned)
            XCTAssertEqual(try rig.store.read("community-membership"), Data("membership".utf8))
        }

        // A locked keychain keeps both and tries again on the next look.
        let locked = try HostRig(), first = AnchorRecords.record()
        try locked.store.write(pinAccount, AnchorRecords.pin(first))
        try locked.store.write("community-membership", Data("membership".utf8))
        let (lockedRecords, lockedService, _) = runtime(AnchorRecords.cleared(first), rig: locked)
        locked.items.fail([pinAccount])
        lockedService.communityAnchorTick()
        XCTAssertNotNil(try locked.store.read(pinAccount))
        locked.items.fail([])
        lockedRecords.clock += 1.1
        lockedService.communityAnchorTick()
        XCTAssertNil(try locked.store.read(pinAccount))
        XCTAssertNil(try locked.store.read("community-membership"))
        XCTAssertTrue(ScreenCommunityAnchorLifecycle.forgets(after: AnchorRecords.cleared(first), pin: ScreenCommunityTrustAnchor.parsePin(AnchorRecords.pin(first))))
        XCTAssertFalse(ScreenCommunityAnchorLifecycle.forgets(after: first, pin: ScreenCommunityTrustAnchor.parsePin(AnchorRecords.pin(first))), "not cleared")
    }

    /// Security review 2026-11-10 (finding 1): a 「원격 허용 켜기」 consent kept from before is not carried into a new adoption,
    /// so the first remote allow under the newly confirmed anchor asks its own turning-on prompt.
    func testAConfirmationReleasesAKeptRemoteAllowConsent() async throws {
        let rig = try HostRig()
        try rig.store.saveTrustedReceiveConsent(Date(timeIntervalSince1970: 1_700_000_000))
        let (_, service, opened) = runtime(AnchorRecords.record(), rig: rig)
        XCTAssertTrue(service.keepsTrustedReceiving, "the consent kept under the earlier community")
        service.communityAnchorTick()
        await service.confirmCommunityAnchor()
        XCTAssertEqual(opened(), 1)
        XCTAssertFalse(service.keepsTrustedReceiving, "the new adoption starts without it")
        XCTAssertNil(rig.store.trustedReceiveConsent().since, "and it is saved off")
        XCTAssertEqual(rig.prompts.map(\.policy), [ScreenAuthentication.anchorConfirm], "no turning-on prompt was joined to it")
        guard case .off = service.power else { return XCTFail("remote allow stays off") }
    }

    /// Security review 2026-11-10 (finding 3): Control reset A and adopted B while Screen never saw `cleared`. A pin that names
    /// another (digest, adoption), or one left with no record, goes with A's membership and the kept consent; a matching pin,
    /// an unreadable pin or no pin deletes nothing.
    func testAStalePinIsForgottenEvenWhenTheTombstoneWasNeverSeen() async throws {
        let a = AnchorRecords.record()
        let b = AnchorRecords.record(AnchorRecords.other, after: AnchorRecords.cleared(a), now: 7)
        for (name, current) in [("another anchor", Optional(b)), ("the same anchor, adopted again", Optional(AnchorRecords.record(after: AnchorRecords.cleared(a), now: 7))),
                                ("no record", nil)] as [(String, ScreenCommunityAnchorRecord?)] {
            let rig = try HostRig()
            try rig.store.write(pinAccount, AnchorRecords.pin(a))
            try rig.store.write("community-membership", Data("membership".utf8))
            try rig.store.write("owner-recovery-v1", Data("kept".utf8))
            try rig.store.saveTrustedReceiveConsent(Date(timeIntervalSince1970: 1_700_000_000))
            let (_, service, opened) = runtime(current, rig: rig)
            service.communityAnchorTick()
            XCTAssertNil(try rig.store.read(pinAccount), name)
            XCTAssertNil(try rig.store.read("community-membership"), name)
            XCTAssertEqual(try rig.store.read("owner-recovery-v1"), Data("kept".utf8), name)
            XCTAssertFalse(service.keepsTrustedReceiving, name)
            XCTAssertEqual(opened(), 0, name)
            XCTAssertEqual(service.communityAnchorOffer != nil, current != nil, "\(name): the new record is offered for Screen's own confirmation")
        }
        // A matching pin stays; no pin, or an unreadable one, deletes nothing.
        let pinA = try XCTUnwrap(ScreenCommunityTrustAnchor.parsePin(AnchorRecords.pin(a)))
        XCTAssertFalse(ScreenCommunityAnchorLifecycle.stale(record: a, pin: pinA))
        XCTAssertTrue(ScreenCommunityAnchorLifecycle.stale(record: b, pin: pinA))
        XCTAssertTrue(ScreenCommunityAnchorLifecycle.stale(record: nil, pin: pinA))
        XCTAssertFalse(ScreenCommunityAnchorLifecycle.stale(record: AnchorRecords.cleared(a), pin: pinA), "cleared stays with the tombstone rule")
        XCTAssertFalse(ScreenCommunityAnchorLifecycle.stale(record: b, pin: nil))
        let locked = try HostRig()
        try locked.store.write(pinAccount, AnchorRecords.pin(a))
        try locked.store.write("community-membership", Data("membership".utf8))
        locked.items.fail([pinAccount])
        let (lockedRecords, lockedService, _) = runtime(b, rig: locked)
        lockedService.communityAnchorTick()
        locked.items.fail([])
        XCTAssertNotNil(try locked.store.read(pinAccount), "a locked keychain deletes nothing")
        XCTAssertNotNil(try locked.store.read("community-membership"))
        lockedRecords.clock += 1.1
        lockedService.communityAnchorTick()
        XCTAssertNil(try locked.store.read(pinAccount), "and is tried again on the next look")
    }

    func testASealedOrUnmarkedScreenMakesZeroAnchorReads() async throws {
        let records = AnchorRecords(), rig = try HostRig()
        records.store(AnchorRecords.record())
        let cache = records.cache(store: rig.store)
        let seal = ScreenCommunityBundleConfiguration.infoKey
        for info: [String: Any] in [[seal: AnchorRecords.anchor], [:], [seal: AnchorRecords.anchor, ScreenCommunityBundleConfiguration.runtimeTrustKey: "runtime"]] {
            XCTAssertNil(ScreenServiceEnvironment.runtimeCommunityTrust(info: info, cache: cache, store: rig.store))
        }
        // What `system()` builds for such a build: neither the cache nor the records reader.
        let service = rig.makeService()
        service.communityAnchorTick(); service.communityAnchorConfirmed()
        await service.confirmCommunityAnchor()
        XCTAssertNil(service.communityAnchorOffer)
        XCTAssertTrue(rig.prompts.isEmpty)
        // The Viewer's anchor-pin question is refused without any resolution.
        let request = try JSONEncoder().encode(ScreenCommunityCommand(.anchorPin))
        let reply = try JSONDecoder().decode(ScreenCommunityBrokerReply.self, from: try XCTUnwrap(ScreenCommunityAnchorPinAnswer.reply(to: request, resolution: nil)))
        XCTAssertEqual(reply.error, ScreenCommunityAnchorPinAnswer.notPinned)
        XCTAssertEqual(records.reads, 0)
        // The environment builds the records reader exactly when it builds the cache.
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let source = try String(contentsOf: root.appending(path: "Sources/ScreenHost/ScreenServiceEnvironment.swift"), encoding: .utf8)
        XCTAssertTrue(source.contains("communityAnchorRecords: communityTrust == nil ? nil : ScreenCommunityAnchorKeychain()"))
    }

    func testScreenAnswersAnchorPinOnlyWhenItIsItselfAnchored() throws {
        let record = AnchorRecords.record(), rig = try HostRig()
        let records = AnchorRecords()
        records.store(record)
        let cache = records.cache(store: rig.store)
        let request = try JSONEncoder().encode(ScreenCommunityCommand(.anchorPin))
        func answer(_ data: Data = request) throws -> ScreenCommunityBrokerReply? {
            try ScreenCommunityAnchorPinAnswer.reply(to: data, resolution: { cache.current() }).map { try JSONDecoder().decode(ScreenCommunityBrokerReply.self, from: $0) }
        }
        XCTAssertEqual(try answer()?.error, ScreenCommunityAnchorPinAnswer.notPinned, "unpinned: refused")
        try rig.store.write(pinAccount, AnchorRecords.pin(record)); cache.forget()
        let pinned = try XCTUnwrap(try answer())
        XCTAssertEqual(pinned.values, [.string(record.digest!), .number(1)])
        XCTAssertEqual(ScreenCommunityAnchorPinAnswer.parse(pinned), ScreenCommunityAnchorPinAnswer(digest: record.digest!, adoption: 1))
        // Arguments or a certificate are refused; every other operation goes to the broker untouched.
        XCTAssertEqual(try answer(try JSONEncoder().encode(ScreenCommunityCommand(.anchorPin, [.string("x")])))?.error, ScreenCommunityAnchorPinAnswer.notPinned)
        XCTAssertNil(try answer(try JSONEncoder().encode(ScreenCommunityCommand(.identity))))
        XCTAssertNil(try answer(Data("garbage".utf8)))
        XCTAssertEqual(ScreenCommunityCommand.Operation.anchorPin.rawValue, "anchor-pin")
    }
}
#endif
