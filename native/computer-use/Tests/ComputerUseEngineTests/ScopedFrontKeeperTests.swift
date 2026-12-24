import XCTest
@testable import ComputerUseEngine

final class ScopedFrontKeeperTests: XCTestCase {
    @MainActor func testAnInterventionDuringWindowLookupOrAnExpiredWatchCancelsRestoration() {
        XCTAssertTrue(ScopedFrontKeeper.quiet(elapsed: 0.5, idle: 4))
        XCTAssertFalse(ScopedFrontKeeper.quiet(elapsed: 0.7, idle: 0.1))
        XCTAssertFalse(ScopedFrontKeeper.quiet(elapsed: ScopedFrontKeeper.watchSeconds, idle: 4))
        for invalid: Double in [-1, .infinity, .nan] {
            XCTAssertFalse(ScopedFrontKeeper.quiet(elapsed: invalid, idle: 4))
            XCTAssertFalse(ScopedFrontKeeper.quiet(elapsed: 0.7, idle: invalid))
        }
    }

    @MainActor func testTheFrontReturnsOnlyWhenTheActionMovedItAndThePersonDidNothing() {
        XCTAssertTrue(ScopedFrontKeeper.shouldGiveBack(before: 10, now: 20, personActedSince: false), "the acted app took the front")
        XCTAssertFalse(ScopedFrontKeeper.shouldGiveBack(before: 10, now: 20, personActedSince: true), "the person switched apps")
        XCTAssertFalse(ScopedFrontKeeper.shouldGiveBack(before: 10, now: 10, personActedSince: false), "nothing moved")
        XCTAssertFalse(ScopedFrontKeeper.shouldGiveBack(before: nil, now: 20, personActedSince: false), "no front to give back")
        XCTAssertFalse(ScopedFrontKeeper.shouldGiveBack(before: 10, now: nil, personActedSince: false))
        // The person's app stays in front but another window now lies over theirs.
        XCTAssertTrue(ScopedFrontKeeper.shouldGiveBack(before: 10, now: 10, topBefore: 10, topNow: 20, personActedSince: false))
        XCTAssertFalse(ScopedFrontKeeper.shouldGiveBack(before: 10, now: 10, topBefore: 10, topNow: 20, personActedSince: true))
        XCTAssertFalse(ScopedFrontKeeper.shouldGiveBack(before: 10, now: 10, topBefore: 30, topNow: 20, personActedSince: false),
                       "their window was not on top to begin with")
        XCTAssertFalse(ScopedFrontKeeper.shouldGiveBack(before: 10, now: 10, topBefore: 10, topNow: 10, personActedSince: false))
    }
}
