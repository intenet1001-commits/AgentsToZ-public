import ComputerUseControlCore
import CoreGraphics
import XCTest
@testable import ComputerUseEngine

/// An in-process event sink only. No event reaches a PID, a session tap, the HID stream or a clipboard.
final class ScopedInputContentionTests: XCTestCase {
    private func requireEventSource() throws {
        try XCTSkipIf(CGEventSource(stateID: .privateState) == nil, "CoreGraphics event construction unavailable")
    }

    @MainActor func testInterventionDuringHitTestStopsDragBeforeMouseDown() async throws {
        try requireEventSource()
        let observed = [UInt32](repeating: 11, count: ScopedOSGuard.physicalEventTypes.count)
        var live = observed
        let move = try XCTUnwrap(ScopedOSGuard.physicalEventTypes.firstIndex(of: .mouseMoved))
        var delivered = [CGEventType]()
        let sink = ScopedSessionEventSink { e, _ in delivered.append(e.type) }
        let check: (Bool) throws -> Void = { _ in
            try ScopedOSGuard.requireSamePhysicalCounters(live.map(String.init).joined(separator: ","),
                                                          observed: observed.map(String.init).joined(separator: ","))
        }
        let dispatcher = ScopedEventDispatcher(sink: sink, checkInput: check, validate: check)
        let result = await dispatcher.drag(display: CGRect(x: 0, y: 0, width: 200, height: 200),
            x: 2, y: 2, endX: 180, endY: 150, validatePoint: { _ in live[move] += 1 })
        XCTAssertEqual(result, .refused("guard-refused"))
        XCTAssertTrue(delivered.isEmpty, "No down or up expected, got \(delivered.map(\.rawValue))")
    }

    /// The real dispatcher and contention policy, with *modeled* foreground and physical inputs.
    /// Window/AX, permission and HID attribution still require separate installed-device tests.
    @MainActor private final class Trial {
        let observedFront: pid_t = 101
        let background: pid_t = 102
        var front: pid_t? = 101
        var pointerHeld = false, keyHeld = false
        var counters = [UInt32](repeating: 23, count: ScopedOSGuard.physicalEventTypes.count)
        var delivered = [CGEventType]()
        var failAt: String?
        func touch(_ event: CGEventType, times: Int = 1) {
            counters[ScopedOSGuard.physicalEventTypes.firstIndex(of: event)!] += UInt32(times)
        }
        func dispatcher(target: pid_t?, before: @escaping (Trial, Bool) -> Void) -> ScopedEventDispatcher {
            let policy = ScopedInputGuard(foreground: observedFront, observed: counters.map(String.init).joined(separator: ","))
            let sink = ScopedSessionEventSink { [self] event, _ in
                // A modifier is a flagsChanged event on some macOS versions. In the
                // interrupted shortcut the only allowed modifier is Command, then its release.
                if event.type == .flagsChanged {
                    XCTAssertTrue(event.flags == .maskCommand || event.flags.isEmpty)
                    delivered.append(event.flags.contains(.maskCommand) ? .keyDown : .keyUp)
                } else { delivered.append(event.type) }
            }
            return ScopedEventDispatcher(sink: sink, checkInput: { [self] posted in
                do {
                    try policy.check(target: target, afterPost: posted, front: front,
                                     pointerHeld: pointerHeld, keyHeld: keyHeld, counters: counters)
                } catch let error as ControlError {
                    failAt = error.code
                    throw error
                }
            }, validate: { [self] posted in
                // The idle threshold and earlier check have passed. Model a person acting during
                // the expensive focus/window validation that precedes the final HID sample.
                if !posted && (target == nil || target == observedFront) { try ScopedOSGuard.requireIdleInputAge(2.0) }
                before(self, posted)
            })
        }
    }

    @MainActor func testOneHundredModeledInputConflicts() async throws {
        try requireEventSource()
        let display = CGRect(x: 0, y: 0, width: 480, height: 320)
        let pointerEvents: [CGEventType] = [.leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp,
            .otherMouseDown, .otherMouseUp, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged, .scrollWheel]
        let keyEvents: [CGEventType] = [.keyDown, .keyUp, .flagsChanged]
        var refusals = 0, interruptions = 0
        for index in 0..<100 {
            let trial = Trial(), variant = index / 10
            let pointEvent = pointerEvents[variant], keyEvent = keyEvents[variant % keyEvents.count]
            let text = String(repeating: "한글 123 🌙 ", count: variant + 5)
            var expected: [CGEventType] = []
            var reason = "human-active-events"
            let result: MutationResult
            switch index % 10 {
            case 0: // Held before observation, even with no new input for more than 1.5 seconds.
                trial.keyHeld = true
                reason = "human-active"
                result = trial.dispatcher(target: trial.observedFront) { _, _ in }.typeText(text)
            case 1:
                trial.pointerHeld = true
                reason = "human-active"
                result = trial.dispatcher(target: trial.background) { _, _ in }.key("a", modifiers: ["cmd"])
            case 2:
                result = trial.dispatcher(target: trial.background) { os, _ in os.touch(pointEvent) }.typeText(text)
            case 3:
                result = trial.dispatcher(target: nil) { os, _ in os.touch(keyEvent) }
                    .click(display: display, x: 12, y: 26, right: variant.isMultiple(of: 2), count: 1)
            case 4:
                result = trial.dispatcher(target: nil) { os, _ in os.touch(.mouseMoved, times: variant + 1) }
                    .scroll(display: display, x: 27, y: 9, deltaX: 0, deltaY: 42)
            case 5: // A target losing focus must never downgrade a shared-input check to a background check.
                reason = "target-changed"
                result = trial.dispatcher(target: trial.observedFront) { os, _ in os.front = os.background }
                    .key("Enter", modifiers: [])
            case 6:
                result = await trial.dispatcher(target: nil) { _, _ in }
                    .drag(display: display, x: 10, y: 20, endX: 380, endY: 222, validatePoint: { _ in trial.touch(pointEvent) })
            case 7: // A new press is blocked, but an already-pressed modifier is released.
                expected = [.keyDown, .keyUp]
                result = trial.dispatcher(target: trial.observedFront) { os, posted in if posted { os.touch(keyEvent) } }
                    .key("a", modifiers: ["cmd", "shift"])
            case 8: // Do not send the next Unicode chunk into a field a person has just clicked.
                expected = [.keyDown, .keyUp]
                result = trial.dispatcher(target: trial.background) { os, posted in if posted { os.touch(pointEvent) } }
                    .typeText(text)
            default:
                expected = [.leftMouseDown] + Array(repeating: .leftMouseDragged, count: variant) + [.leftMouseUp]
                var hitChecks = 0
                result = await trial.dispatcher(target: nil) { _, _ in }
                    .drag(display: display, x: 1, y: 1, endX: 140, endY: 132, validatePoint: { _ in
                        hitChecks += 1
                        if hitChecks == variant + 2 { trial.touch(.mouseMoved) }
                    })
            }
            let expectedResult: MutationResult = expected.isEmpty ? .refused("guard-refused") :
                (index % 10 == 8 ? .unknown : .humanTakeover)
            XCTAssertEqual(trial.delivered, expected, "Trial \(index)")
            XCTAssertEqual(trial.failAt, reason, "Trial \(index)")
            XCTAssertEqual(result, expectedResult, "Trial \(index)")
            if result == expectedResult && trial.delivered == expected && trial.failAt == reason {
                if expected.isEmpty { refusals += 1 } else { interruptions += 1 }
            }
        }
        XCTAssertEqual(refusals, 70)
        XCTAssertEqual(interruptions, 30)
        print("ATZ_MODELED_INPUT conflicts=100 heldBeforePost=\(refusals) stoppedAfterPartial=\(interruptions) osPosts=0")
    }

    @MainActor func testSeparateTypingAndFreePointerMotionStayIndependent() throws {
        try requireEventSource()
        let trial = Trial()
        let result = trial.dispatcher(target: trial.background) { os, _ in
            os.keyHeld = true
            os.touch(.keyDown)
            os.touch(.flagsChanged)
            os.touch(.mouseMoved)
        }.typeText("안녕하세요")
        XCTAssertEqual(result, .dispatchedUnverified)
        XCTAssertEqual(trial.delivered, [.keyDown, .keyUp])
    }

    @MainActor func testMissingLiveEvidenceOrAnActivatedBackgroundTargetRefusesInput() {
        let counters = [UInt32](repeating: 42, count: ScopedOSGuard.physicalEventTypes.count)
        let guardInput = ScopedInputGuard(foreground: 101, observed: counters.map(String.init).joined(separator: ","))
        for (front, readings) in [(nil, counters), (102, counters), (101, []), (101, Array(repeating: 0, count: counters.count))]
             as [(pid_t?, [UInt32])] {
            XCTAssertThrowsError(try guardInput.check(target: 102, afterPost: false, front: front,
                                                       pointerHeld: false, keyHeld: false, counters: readings))
        }
        // A pointer down can itself bring the target app to the front. Its gesture can finish.
        XCTAssertNoThrow(try guardInput.check(target: nil, afterPost: true, front: 102,
                                              pointerHeld: true, keyHeld: false, counters: counters))
    }
}
