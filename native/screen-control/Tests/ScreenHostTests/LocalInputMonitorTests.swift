#if os(macOS)
import CoreGraphics
import Foundation
@testable import ScreenHost
import XCTest

final class LocalInputMonitorTests: XCTestCase {
    func testOwnTagsDoNotMaskSimultaneousPhysicalInputOrReleaseIt() {
        let now = ContinuousClock.now
        var ledger = LocalInputLedger()
        ledger.record(.mouseMoved, marker: LocalInputMonitor.injectionMarker, at: now)
        XCTAssertNil(ledger.lastEvent)
        ledger.record(.mouseMoved, at: now)
        XCTAssertEqual(ledger.lastEvent, now)
        ledger.record(.leftMouseDown, at: now)
        ledger.record(.leftMouseUp, marker: LocalInputMonitor.injectionMarker, at: now)
        XCTAssertEqual(ledger.buttons, [0], "remote cleanup never releases the person's physical hold in the ledger")
        ledger.record(.leftMouseUp, at: now + .seconds(30))
        XCTAssertTrue(ledger.buttons.isEmpty)
        XCTAssertEqual(ledger.lastEvent, now + .seconds(30))
    }

    func testSecureInputGapRequiresFreshSessionAndExtendedKeyCodesRemainObserved() {
        let now = ContinuousClock.now
        var ledger = LocalInputLedger()
        ledger.record(.keyDown, code: 160, at: now)
        XCTAssertTrue(ledger.available)
        XCTAssertEqual(ledger.keys, [160])
        ledger.record(.keyUp, code: 160, at: now)
        XCTAssertTrue(ledger.keys.isEmpty)
        ledger.secureInputChanged(true, at: now)
        XCTAssertTrue(ledger.wasSecureInput)
        ledger.secureInputChanged(false, at: now + .seconds(30))
        XCTAssertFalse(ledger.available, "unobserved secure key releases cannot be guessed")
        ledger.record(.mouseMoved, at: now + .seconds(40))
        XCTAssertFalse(ledger.available)
    }

    func testPhysicalModifiersAndMonitorLossAreRetainedWithoutText() {
        let now = ContinuousClock.now
        var ledger = LocalInputLedger()
        ledger.record(.keyDown, code: 0, at: now)
        ledger.record(.keyUp, code: 0, marker: LocalInputMonitor.injectionMarker, at: now)
        XCTAssertEqual(ledger.keys, [0])
        ledger.record(.keyUp, code: 0, at: now)
        ledger.record(.flagsChanged, code: 56, flags: CGEventFlags.maskShift.rawValue, at: now)
        ledger.record(.flagsChanged, code: 60, flags: CGEventFlags.maskShift.rawValue, at: now)
        ledger.record(.flagsChanged, code: 56, flags: CGEventFlags.maskShift.rawValue, at: now)
        XCTAssertFalse(ledger.keys.isEmpty)
        ledger.record(.flagsChanged, code: 60, at: now)
        XCTAssertTrue(ledger.keys.isEmpty)
        ledger.record(.tapDisabledByTimeout, at: now)
        XCTAssertFalse(ledger.available)
        ledger.record(.mouseMoved, at: now + .seconds(10))
        XCTAssertFalse(ledger.available, "a later event cannot silently restore a disabled monitor")
    }

    /// 1호 at load 12 (2026-11-21): the tap was disabled mid-session and remote input stayed off until the Viewer
    /// reconnected. A resync restores it from the system's held state, with a fresh quiet window, and only after a gap.
    func testResyncAfterAGapRestoresProtectionFromTheSystemsHeldState() {
        let now = ContinuousClock.now
        var ledger = LocalInputLedger()
        ledger.resynced(keys: [12], buttons: [], at: now)
        XCTAssertTrue(ledger.keys.isEmpty, "no gap, no resync: the ledger keeps what it observed")
        ledger.record(.keyDown, code: 0, at: now)
        ledger.record(.tapDisabledByTimeout, at: now)
        XCTAssertFalse(ledger.available)
        XCTAssertTrue(ledger.needsResync)
        ledger.record(.keyUp, code: 0, at: now + .seconds(1))
        XCTAssertFalse(ledger.available, "an event alone never restores it")
        ledger.resynced(keys: [56], buttons: [1], at: now + .seconds(5))
        XCTAssertTrue(ledger.available)
        XCTAssertFalse(ledger.needsResync)
        XCTAssertEqual(ledger.keys, [56], "held keys come from the system, not from the missed events")
        XCTAssertEqual(ledger.buttons, [1])
        XCTAssertEqual(ledger.lastEvent, now + .seconds(5), "the gap counts as the person's activity")

        ledger.secureInputChanged(true, at: now + .seconds(6))
        ledger.secureInputChanged(false, at: now + .seconds(9))
        XCTAssertFalse(ledger.available)
        ledger.resynced(keys: [], buttons: [], at: now + .seconds(10))
        XCTAssertTrue(ledger.available, "after secure input ends, the same resync applies")
        XCTAssertTrue(ledger.keys.isEmpty)
    }

    /// A remote title-bar drag (2026-11-14): the press, every drag while it is held and its release carry one mouse event
    /// number, a new press a new one, and a plain move none. Every injected event used to read number 0.
    func testInjectedPressDragsAndReleaseShareOneEventNumber() {
        var fields = InjectedMouseFields()
        XCTAssertNil(fields.drag(.left), "a move with nothing held is not a drag")
        let first = fields.press(.left)
        XCTAssertGreaterThan(first, 0, "0 is what an unnumbered event reads")
        XCTAssertEqual(fields.drag(.left), first)
        XCTAssertEqual(fields.drag(.left), first, "every drag of the press, not only the first")
        XCTAssertEqual(fields.release(.left), first)
        XCTAssertNil(fields.drag(.left), "after the release a move is a plain move again")
        let second = fields.press(.left)
        XCTAssertNotEqual(second, first, "the next press is a new press")
        // A right press during a left drag keeps each release with its own press.
        let right = fields.press(.right)
        XCTAssertEqual(fields.release(.right), right)
        XCTAssertEqual(fields.drag(.left), second)
        XCTAssertEqual(fields.release(.left), second)
        XCTAssertEqual(fields.release(.middle), fields.lastNumber, "a release with no press here still carries a number")
    }

    /// Moves carry whole-point deltas that add up to the distance moved, so a slow drag of fractions still moves.
    func testInjectedMovesCarryDeltasThatAddUpToTheDistance() {
        var fields = InjectedMouseFields()
        let first = fields.delta(from: CGPoint(x: 100, y: 100), to: CGPoint(x: 120.5, y: 90))
        XCTAssertEqual(first.dx, 21); XCTAssertEqual(first.dy, -10)
        var x = 120.5, total: Int64 = first.dx
        for _ in 0..<10 {
            let step = fields.delta(from: CGPoint(x: x, y: 90), to: CGPoint(x: x + 0.3, y: 90))
            XCTAssertEqual(step.dy, 0)
            total += step.dx; x += 0.3
        }
        total += fields.delta(from: CGPoint(x: x, y: 90), to: CGPoint(x: x + 0.5, y: 90)).dx
        // 20.5 + ten 0.3-point steps + 0.5 = 24 points, however the floating-point sums fall.
        XCTAssertEqual(total, 24)
        let back = fields.delta(from: CGPoint(x: 10, y: 10), to: CGPoint(x: 7.4, y: 13.6))
        XCTAssertEqual(back.dx, -3); XCTAssertEqual(back.dy, 4)

        func step(_ dx: Double) -> Int64 { fields.delta(from: .zero, to: CGPoint(x: dx, y: 0)).dx }
        fields.jumped()
        XCTAssertEqual(step(1.4), 1)
        XCTAssertEqual(step(0.2), 1, "the 0.4 carried makes 0.6")
        XCTAssertEqual(step(1.4), 1)
        XCTAssertEqual(step(1.4), 1)
        // A jump (display change, reconciling with the real cursor) drops what was carried.
        fields.jumped()
        XCTAssertEqual(step(0.2), 0, "a jump drops the 0.4 carried")
    }
}
#endif
