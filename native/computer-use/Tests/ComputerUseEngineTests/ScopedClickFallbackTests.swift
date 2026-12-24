import XCTest
import ComputerUseControlCore
@testable import ComputerUseEngine

final class ScopedClickFallbackTests: XCTestCase {
    func testPointerProtectionAllowsOnlyThisControlsTaggedInput() {
        let tag = ScopedSyntheticEvents.tag
        XCTAssertTrue(ScopedPointerProtection.allows(source: 123, tag: tag, ownPid: 123))
        XCTAssertFalse(ScopedPointerProtection.allows(source: 0, tag: 0, ownPid: 123))
        XCTAssertFalse(ScopedPointerProtection.allows(source: 234, tag: tag, ownPid: 123))
        XCTAssertFalse(ScopedPointerProtection.allows(source: 123, tag: 0, ownPid: 123))
    }

    @MainActor
    func testAXOnlyNeverInvokesPointerAndReturnsRefusal() async {
        var pointerCalls = 0
        let result = await ScopedClickFallback.perform(accessibilityOnly: true) { pointerCalls += 1; return .confirmed }
        XCTAssertEqual(result, .refused("ax-target-unavailable")); XCTAssertEqual(pointerCalls, 0)
        let normal = await ScopedClickFallback.perform(accessibilityOnly: false) { pointerCalls += 1; return .confirmed }
        XCTAssertEqual(normal, .confirmed); XCTAssertEqual(pointerCalls, 1)
    }

    /// Grok Bot (2026-11-07): an accessible control whose app ignores the press must still be clickable — by the pointer
    /// when the agent asks for it. Only a plain single left click without pointer tries Accessibility first.
    func testPointerRequestSkipsAccessibilityAndOnlyASingleLeftClickTriesIt() {
        XCTAssertTrue(ScopedClickRoute.tryAccessibility(button: "left", count: 1, pointer: false))
        XCTAssertFalse(ScopedClickRoute.tryAccessibility(button: "left", count: 1, pointer: true))
        XCTAssertFalse(ScopedClickRoute.tryAccessibility(button: "left", count: 2, pointer: false))
        XCTAssertFalse(ScopedClickRoute.tryAccessibility(button: "right", count: 1, pointer: false))
    }

    /// The session decides the route from the request before any Accessibility lookup: pointer:true never reaches it.
    func testTheSessionAsksTheRouteBeforeTheAccessibilityLookup() throws {
        let source = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../Sources/ComputerUseEngine/ScopedNativeSession.swift").standardizedFileURL, encoding: .utf8)
        let route = try XCTUnwrap(source.range(of: "ScopedClickRoute.tryAccessibility(button: button, count: count, pointer: body[\"pointer\"] as? Bool == true)"))
        let lookup = try XCTUnwrap(source.range(of: "ScopedAccessibilityInput.click(at: point, pid: target.pid)"))
        XCTAssertLessThan(route.lowerBound, lookup.lowerBound)
        XCTAssertFalse(source.contains("if button == \"left\", count == 1, let point = initialPoint"), "the old route ignored pointer")
    }
}
