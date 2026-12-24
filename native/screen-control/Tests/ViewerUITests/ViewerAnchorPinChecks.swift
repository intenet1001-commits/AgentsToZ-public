#if os(macOS)
import Foundation
import XCTest
@testable import ScreenControlCore
@testable import AgentsToZViewer

/// What one launch did: records read, pins read and written, questions asked of Screen.
private final class PinLaunch: @unchecked Sendable {
    let lock = NSLock()
    var record: ScreenCommunityAnchorRead = .absent, pin: Data?, answer: ScreenCommunityAnchorPinAnswer?, delay: Duration = .zero
    private(set) var recordReads = 0, pinReads = 0, asks = 0, written: [Data] = [], deletes = 0
    func readRecord() -> ScreenCommunityAnchorRead { lock.withLock { recordReads += 1; return record } }
    func readPin() -> Data? { lock.withLock { pinReads += 1; return pin } }
    func write(_ data: Data) { lock.withLock { written.append(data); pin = data } }
    func delete() { lock.withLock { deletes += 1; pin = nil } }
    func ask() async -> ScreenCommunityAnchorPinAnswer? {
        let (delay, answer) = lock.withLock { asks += 1; return (self.delay, self.answer) }
        if delay > .zero { try? await Task.sleep(for: delay) }
        return answer
    }
}

/// Phase 1 C4: the Viewer pins only when Screen's own answer is exactly the record's adoption, never waits longer than its
/// bound, and a sealed, unmarked or malformed Viewer never asks. In memory only: no socket, keychain or Screen.
@MainActor
final class ViewerAnchorPinChecks: XCTestCase {
    nonisolated(unsafe) private static let anchor: [String: Any] = ["origin": "https://fixture.workers.dev",
        "issuerPublicKey": "BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8",
        "profileId": "51c574e8-2109-4065-92e0-66523c206fe8"]
    private let runtimeInfo: [String: Any] = [ScreenCommunityBundleConfiguration.runtimeTrustKey: "runtime"]
    private func record() throws -> ScreenCommunityAnchorRecord {
        guard case .write(_, let next) = ScreenCommunityTrustAnchor.transition(nil, .confirm(anchor: Self.anchor, now: 1)) else { throw CocoaError(.coderInvalidValue) }
        return next
    }
    private func adopt(_ launch: PinLaunch, info: [String: Any]? = nil, bound: Duration = .seconds(2)) async -> ViewerAnchorPin.Outcome {
        await ViewerAnchorPin.adopt(info: info ?? runtimeInfo, readRecord: { launch.readRecord() }, readPin: { launch.readPin() },
                                    writePin: { launch.write($0) }, deletePin: { launch.delete() }, ask: { await launch.ask() }, bound: bound, now: { 42 })
    }

    /// Security review 2026-11-10 (finding 4): a leftover Viewer pin goes when the record is absent, cleared or names another
    /// adoption, so it can never match a later adoption that restarts at the same number. An unreadable record, a matching
    /// pin or no pin deletes nothing.
    func testALeftoverPinIsDeletedWhenTheRecordNoLongerNamesIt() async throws {
        let record = try record(), digest = try XCTUnwrap(record.digest)
        let pin = try XCTUnwrap(ScreenCommunityTrustAnchor.serialize(ScreenCommunityAnchorPin(adoption: 1, confirmedAt: 2, digest: digest)))
        guard case .write(_, let cleared) = ScreenCommunityTrustAnchor.transition(record, .reset(now: record.setAt + 1)),
              case .write(_, let again) = ScreenCommunityTrustAnchor.transition(cleared, .confirm(anchor: Self.anchor, now: record.setAt + 2)) else {
            return XCTFail("transitions")
        }
        for (name, read, deletes) in [("absent", ScreenCommunityAnchorRead.absent, 1), ("cleared", .record(cleared), 1),
                                      ("another adoption", .record(again), 1), ("unreadable", .unavailable, 0), ("matching", .record(record), 0)] {
            let launch = PinLaunch()
            launch.record = read; launch.pin = pin
            _ = await adopt(launch)
            XCTAssertEqual(launch.deletes, deletes, name)
            XCTAssertEqual(launch.asks, name == "another adoption" ? 1 : 0, name)
        }
        let none = PinLaunch()
        _ = await adopt(none)
        XCTAssertEqual(none.deletes, 0, "no pin: nothing to delete")
        let sealed = PinLaunch()
        sealed.pin = pin
        _ = await adopt(sealed, info: [:])
        XCTAssertEqual([sealed.deletes, sealed.recordReads, sealed.pinReads], [0, 0, 0], "an unmarked Viewer reads and deletes nothing")
    }

    func testTheViewerPinsOnlyWhenScreensAnswerIsTheRecordsAdoption() async throws {
        let record = try record(), digest = try XCTUnwrap(record.digest)
        let launch = PinLaunch()
        launch.record = .record(record); launch.answer = ScreenCommunityAnchorPinAnswer(digest: digest, adoption: 1)
        let outcome = await adopt(launch)
        XCTAssertEqual(outcome, .pinned)
        XCTAssertEqual(launch.asks, 1)
        let pin = try XCTUnwrap(ScreenCommunityTrustAnchor.parsePin(try XCTUnwrap(launch.written.first)))
        XCTAssertEqual(pin, ScreenCommunityAnchorPin(adoption: 1, confirmedAt: 42, digest: digest))
        XCTAssertTrue(ScreenCommunityTrustAnchor.pinned(record: record, pin: pin))
        // The next launch is already pinned: it asks Screen nothing.
        let again = await adopt(launch)
        XCTAssertEqual(again, .alreadyPinned)
        XCTAssertEqual(launch.asks, 1)
        XCTAssertEqual(launch.written.count, 1)

        // Another adoption, another digest, a refusal or no record: nothing is written.
        for answer in [ScreenCommunityAnchorPinAnswer(digest: digest, adoption: 2), ScreenCommunityAnchorPinAnswer(digest: String(repeating: "a", count: 64), adoption: 1), nil] {
            let other = PinLaunch()
            other.record = .record(record); other.answer = answer
            let result = await adopt(other)
            XCTAssertEqual(result, .unconfirmed, "\(String(describing: answer))")
            XCTAssertEqual([other.asks, other.written.count], [1, 0])
        }
        for read in [ScreenCommunityAnchorRead.absent, .unavailable] {
            let none = PinLaunch()
            none.record = read; none.answer = ScreenCommunityAnchorPinAnswer(digest: digest, adoption: 1)
            let result = await adopt(none)
            XCTAssertEqual(result, .nothingToPin)
            XCTAssertEqual([none.asks, none.written.count], [0, 0], "no record: Screen is not asked")
        }
        // Screen's reply bytes are read exactly: two values, a digest and an adoption of at least 1.
        XCTAssertNil(ScreenCommunityAnchorPinAnswer.parse(ScreenCommunityBrokerReply(values: [.string(digest)])))
        XCTAssertNil(ScreenCommunityAnchorPinAnswer.parse(ScreenCommunityBrokerReply(values: [.string(digest), .number(0)])))
        XCTAssertNil(ScreenCommunityAnchorPinAnswer.parse(ScreenCommunityBrokerReply(values: [.string("zz"), .number(1)])))
        XCTAssertNil(ScreenCommunityAnchorPinAnswer.parse(ScreenCommunityBrokerReply(values: [.string(digest), .number(1)], error: "X")))
        XCTAssertEqual(ScreenCommunityAnchorPinAnswer.parse(ScreenCommunityBrokerReply(values: [.string(digest), .number(1)])),
                       ScreenCommunityAnchorPinAnswer(digest: digest, adoption: 1))
    }

    func testATimeoutLeavesTheViewerUnconfirmed() async throws {
        let record = try record()
        let launch = PinLaunch()
        launch.record = .record(record); launch.answer = ScreenCommunityAnchorPinAnswer(digest: record.digest!, adoption: 1); launch.delay = .seconds(5)
        let started = ContinuousClock.now
        let outcome = await adopt(launch, bound: .milliseconds(150))
        XCTAssertEqual(outcome, .unconfirmed)
        XCTAssertLessThan(ContinuousClock.now - started, .seconds(2), "the launch never waits for a slow Screen")
        XCTAssertTrue(launch.written.isEmpty)
        XCTAssertEqual(ViewerAnchorPin.launchBound, .seconds(2))
    }

    func testASealedOrUnmarkedViewerNeverAsks() async throws {
        let launch = PinLaunch()
        launch.record = .record(try record()); launch.answer = ScreenCommunityAnchorPinAnswer(digest: try record().digest!, adoption: 1)
        let seal = ScreenCommunityBundleConfiguration.infoKey, marker = ScreenCommunityBundleConfiguration.runtimeTrustKey
        for info: [String: Any] in [[seal: Self.anchor], [seal: "garbage"], [seal: Self.anchor, marker: "runtime"], [:], [marker: "Runtime"]] {
            let outcome = await adopt(launch, info: info)
            XCTAssertEqual(outcome, .notRuntime, "\(info)")
            XCTAssertFalse(ViewerAnchorPin.runtime(info: info))
        }
        XCTAssertEqual([launch.recordReads, launch.pinReads, launch.asks, launch.written.count], [0, 0, 0, 0])
        // The app: a non-runtime Viewer finishes launching at once; a runtime one adopts before it freezes.
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let app = try String(contentsOf: root.appending(path: "Sources/AgentsToZViewer/ViewerApp.swift"), encoding: .utf8)
        XCTAssertTrue(app.contains("guard ViewerAnchorPin.runtime() else { return finishLaunching() }"))
        let adopt = try XCTUnwrap(app.range(of: "_ = await ViewerAnchorPin.adopt()"))
        let freeze = try XCTUnwrap(app.range(of: "let communityTrust = ViewerCommunityTrustLaunch.freeze()"))
        XCTAssertLessThan(adopt.lowerBound, freeze.lowerBound)
        XCTAssertEqual(app.components(separatedBy: "ViewerAnchorPin.adopt(").count - 1, 1)
    }

    func testTheUnconfiguredLineSaysNotConnectedOnlyInARuntimeViewer() {
        XCTAssertEqual(ViewerCommunityAccount.unconfiguredMessage(info: [:]), ViewerCommunityAccount.notDeployedMessage)
        XCTAssertEqual(ViewerCommunityAccount.notDeployedMessage, "커뮤니티 등록 서비스의 배포 설정을 준비 중입니다. 기존 직접 등록은 계속 사용할 수 있습니다.")
        XCTAssertEqual(ViewerCommunityAccount.unconfiguredMessage(info: [ScreenCommunityBundleConfiguration.infoKey: Self.anchor]),
                       ViewerCommunityAccount.notDeployedMessage)
        XCTAssertEqual(ViewerCommunityAccount.unconfiguredMessage(info: runtimeInfo), ViewerCommunityAccount.notConnectedMessage)
        XCTAssertTrue(ViewerCommunityAccount.notConnectedMessage.hasPrefix("이 Mac은 아직 내 커뮤니티에 연결되지 않았습니다. 헬프데스크 →「내 커뮤니티 만들기·연결」을 한 번 하고"))
        XCTAssertEqual(ViewerCommunityAccount.describe(ScreenCommunityError.notConfigured), ViewerCommunityAccount.notDeployedMessage,
                       "the test process itself is unmarked")
    }
}
#endif
