#if os(macOS)
import Foundation
import Security
import XCTest
@testable import ScreenControlCore
@testable import AgentsToZViewer

/// The shared anchor record and the Viewer's own pin in memory, every read counted. Never the person's keychain.
private final class ViewerTrustModel: @unchecked Sendable {
    var data: Data?, generation: String?, pin: Data?, clock: TimeInterval = 100
    private(set) var recordReads = 0, pinReads = 0
    lazy var cache: ScreenCommunityTrustCache = {
        let keychain = ScreenCommunityAnchorKeychain { [unowned self] _ in
            recordReads += 1
            guard let data, let generation else { return (errSecItemNotFound, nil) }
            return (errSecSuccess, [kSecValueData as String: data, kSecAttrGeneric as String: Data(generation.utf8)] as CFDictionary)
        }
        return ScreenCommunityTrustCache(clock: { [unowned self] in clock }, readGeneration: { keychain.readGeneration() },
            resolve: { readPin in ScreenCommunityTrustCache.resolveRuntime(keychain: keychain, entitled: { true }, readPin: readPin) })
    }()
    var readPin: @Sendable () throws -> Data? { { [unowned self] in pinReads += 1; return pin } }
    func store(_ record: ScreenCommunityAnchorRecord?) {
        data = record.flatMap(ScreenCommunityTrustAnchor.serialize); generation = record.map { String($0.generation) }; clock += 1.1
    }
}

/// A runtime-marked Viewer fixes its community configuration when it opens (Phase 1 B7); a sealed or unmarked one reads
/// nothing and has no watch. When the configuration moves while it runs, polling and the request watch stop and the
/// person is asked to reopen, whatever else the account says afterwards.
@MainActor
final class ViewerCommunityTrustLaunchChecks: XCTestCase {
    nonisolated(unsafe) private static let anchor: [String: Any] = ["origin": "https://fixture.workers.dev",
        "issuerPublicKey": "BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8",
        "profileId": "51c574e8-2109-4065-92e0-66523c206fe8"]
    private func confirmed(after previous: ScreenCommunityAnchorRecord? = nil, now: Int64 = 1) throws -> ScreenCommunityAnchorRecord {
        guard case .write(_, let next) = ScreenCommunityTrustAnchor.transition(previous, .confirm(anchor: Self.anchor, now: now)) else { throw CocoaError(.coderInvalidValue) }
        return next
    }
    private func cleared(_ record: ScreenCommunityAnchorRecord) throws -> ScreenCommunityAnchorRecord {
        guard case .write(_, let next) = ScreenCommunityTrustAnchor.transition(record, .reset(now: record.setAt + 1)) else { throw CocoaError(.coderInvalidValue) }
        return next
    }
    private func pin(_ record: ScreenCommunityAnchorRecord) -> Data? {
        ScreenCommunityTrustAnchor.serialize(ScreenCommunityAnchorPin(adoption: record.adoption, confirmedAt: 2, digest: record.digest ?? ""))
    }

    func testASealedOrUnmarkedViewerReadsNothingAndHasNoWatch() {
        let model = ViewerTrustModel()
        let seal = ScreenCommunityBundleConfiguration.infoKey, marker = ScreenCommunityBundleConfiguration.runtimeTrustKey
        for info: [String: Any] in [[seal: Self.anchor], [seal: "garbage"], [seal: Self.anchor, marker: "runtime"], [:], [marker: "Runtime"]] {
            XCTAssertNil(ViewerCommunityTrustLaunch.freeze(info: info, cache: model.cache, readPin: model.readPin), "\(info)")
        }
        XCTAssertEqual([model.recordReads, model.pinReads], [0, 0])
        XCTAssertEqual(ScreenCommunityTrust.ownGroup(bundle: "com.intenet.agentstozbycs.viewer"), KeychainTargets.accessGroup,
                       "the entitlement check's own group is the Viewer's keychain group")
    }

    func testTheLaunchValueHoldsUntilItMovesThenTheAccountStopsAndAsksForAReopen() throws {
        let model = ViewerTrustModel(), record = try confirmed()
        model.store(record); model.pin = pin(record)
        let trust = try XCTUnwrap(ViewerCommunityTrustLaunch.freeze(info: [ScreenCommunityBundleConfiguration.runtimeTrustKey: "runtime"],
                                                                    cache: model.cache, readPin: model.readPin))
        XCTAssertEqual(model.pinReads, 1, "the Viewer's own pin, read at launch")
        guard case .anchored = trust.effective() else { return XCTFail("anchored at launch") }
        let account = ViewerCommunityAccount(unifiedStore: ViewerUnifiedStore(backend: EmptyUnifiedStoreBackend()), authority: nil)
        model.clock += 1.1
        XCTAssertFalse(ViewerCommunityTrustLaunch.check(trust, account: account))
        XCTAssertFalse(account.configurationChanged)
        // A→nil while it runs.
        model.store(try cleared(record))
        XCTAssertTrue(ViewerCommunityTrustLaunch.check(trust, account: account))
        XCTAssertTrue(account.configurationChanged)
        XCTAssertEqual(account.message, "이 Mac의 커뮤니티 연결이 바뀌었습니다. Viewer를 다시 열어 주세요.")
        account.presentRegistrationStatus("다른 문장")
        XCTAssertEqual(account.message, ViewerCommunityAccount.configurationChangedMessage, "the line stays until the Viewer is reopened")
        guard case .unconfirmed = trust.effective() else { return XCTFail("nothing is configured after the move") }

        // nil→A while it runs: the same line; only a reopen picks the anchor up.
        let late = ViewerTrustModel()
        late.store(record)
        let frozen = try XCTUnwrap(ViewerCommunityTrustLaunch.freeze(info: [ScreenCommunityBundleConfiguration.runtimeTrustKey: "runtime"],
                                                                     cache: late.cache, readPin: late.readPin))
        let other = ViewerCommunityAccount(unifiedStore: ViewerUnifiedStore(backend: EmptyUnifiedStoreBackend()), authority: nil)
        XCTAssertFalse(ViewerCommunityTrustLaunch.check(frozen, account: other))
        late.pin = pin(record); frozen.forget()
        XCTAssertTrue(ViewerCommunityTrustLaunch.check(frozen, account: other))
        XCTAssertEqual(other.message, ViewerCommunityAccount.configurationChangedMessage)
        guard case .unconfirmed = frozen.effective() else { return XCTFail("still not configured in this run") }
    }

    /// The app freezes before the account is built (it reads the authority as it is built) and cancels the watch on quit.
    func testTheAppFreezesBeforeBuildingTheAccount() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let source = try String(contentsOf: root.appending(path: "Sources/AgentsToZViewer/ViewerApp.swift"), encoding: .utf8)
        let freeze = try XCTUnwrap(source.range(of: "let communityTrust = ViewerCommunityTrustLaunch.freeze()"))
        let build = try XCTUnwrap(source.range(of: "let community = ViewerCommunityAccount()"))
        XCTAssertLessThan(freeze.lowerBound, build.lowerBound)
        XCTAssertTrue(source.contains("if let communityTrust { communityTrustWatch = ViewerCommunityTrustLaunch.watch(communityTrust, account: community) }"))
        XCTAssertTrue(source.contains("communityTrustWatch?.cancel()"))
        let account = try String(contentsOf: root.appending(path: "Sources/AgentsToZViewer/ViewerCommunityAccount.swift"), encoding: .utf8)
        XCTAssertTrue(account.contains("configurationChanged = true\n        stop()"), "polling and the request watch stop")
    }
}
#endif
