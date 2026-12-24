#if os(macOS)
import Foundation
import XCTest
@testable import ScreenControlCore
@testable import ScreenHost

/// Revision 7 (2026-11-08): Screen's list hands the Viewer several picks, first in, first out. Before it a second pick replaced
/// the first while the Viewer was still opening, so only the last Mac opened. An extension of DesktopTrustHostTests so the
/// existing `swift test --filter` in scripts/check-screen-control.ts runs it.
extension DesktopTrustHostTests {
    private func hint(_ target: String, nonce: String = UUID().uuidString.lowercased(), expiresAt: Int64 = 9_000_000_000_000) throws -> CommunityViewerHandoff {
        let object: [String: Any] = ["version": 1, "nonce": nonce, "ownEnrollmentId": "a0000000-0000-4000-8000-000000000001",
                                     "targetEnrollmentId": target, "targetDeviceId": "d0000000-0000-4000-8000-000000000001",
                                     "ownPolicyDigest": "own", "targetPolicyDigest": "target", "issuedAt": expiresAt - 30_000, "expiresAt": expiresAt]
        return try JSONDecoder().decode(CommunityViewerHandoff.self, from: JSONSerialization.data(withJSONObject: object))
    }

    func testViewerTargetPicksWaitInOrderOnePerMacAndAtMostFour() throws {
        var queue = ViewerTargetQueue()
        let one = try hint("10000000-0000-4000-8000-000000000001"), two = try hint("20000000-0000-4000-8000-000000000002")
        queue.add(one); queue.add(two)
        XCTAssertEqual(queue.next(now: 0)?.nonce, one.nonce, "the first pick is not replaced by the second")
        XCTAssertEqual(queue.next(now: 0)?.nonce, two.nonce)
        XCTAssertNil(queue.next(now: 0), "each pick is taken once")

        let again = try hint("10000000-0000-4000-8000-000000000001")
        queue.add(one); queue.add(two); queue.add(again)
        XCTAssertEqual(queue.waiting.map(\.nonce), [two.nonce, again.nonce], "picking a Mac again only renews it")

        queue.clear()
        let picks = try (1...5).map { try hint("3000000\($0)-0000-4000-8000-00000000000\($0)") }
        picks.forEach { queue.add($0) }
        XCTAssertEqual(queue.waiting.count, ViewerTargetQueue.maximum)
        XCTAssertEqual(queue.waiting.map(\.nonce), picks.dropFirst().map(\.nonce), "a fifth drops the oldest")
    }

    func testViewerTargetPicksExpireAndCancelOneByOneOrAllAtOnce() throws {
        var queue = ViewerTargetQueue()
        let stale = try hint("10000000-0000-4000-8000-000000000001", expiresAt: 1_000)
        let alive = try hint("20000000-0000-4000-8000-000000000002", expiresAt: 5_000)
        let cancelled = try hint("30000000-0000-4000-8000-000000000003", expiresAt: 5_000)
        queue.add(stale); queue.add(cancelled); queue.add(alive)
        queue.cancel(cancelled.nonce)
        XCTAssertEqual(queue.next(now: 2_000)?.nonce, alive.nonce, "an expired pick is skipped, a cancelled one is gone")
        XCTAssertNil(queue.next(now: 2_000))
        queue.add(alive); queue.clear()
        XCTAssertNil(queue.next(now: 0), "membership withdrawn or a policy change clears every pick")
    }

    /// The broker keeps the single-value reply a pre-Revision-7 Viewer reads, and every place that dropped the one handoff
    /// now clears the whole queue.
    func testTheBrokerUsesTheQueueEverywhereItDroppedTheHandoff() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/ScreenHost/ScreenCommunityBroker.swift")
        let source = try String(contentsOf: file, encoding: .utf8)
        XCTAssertFalse(source.contains("viewerTargetHandoff"))
        XCTAssertEqual(source.components(separatedBy: "viewerTargets.clear()").count - 1, 3)
        XCTAssertTrue(source.contains("ScreenCommunityBrokerReply(values:[.string(ScreenCommunityRequest.base64(try JSONEncoder().encode(hint)))])"))
        XCTAssertTrue(source.contains("_=try CommunityDesktopScreenTrust.verified(authority:authority,controller:own,receiver:peer)\n        let hint=try CommunityViewerHandoff(selection:selection)\n        viewerTargets.add(hint)"))
    }
}
#endif
