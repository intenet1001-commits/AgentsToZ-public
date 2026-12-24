import XCTest
import ComputerUseApproval
@testable import ComputerUseEngine

/// Input aimed at an app (applicationId) never collides with the person: it lands only in that app, and never through a
/// pointer that would raise it over the app the person is using (2026-11-07, Grok Bot behind the person's terminal).
final class ScopedAimTests: XCTestCase {
    private func app(_ bundle: String, pid: Int32) -> ScopeApplicationIdentity {
        ScopeApplicationIdentity(bundleId: bundle, teamId: "TEAM123456", codeHash: String(repeating: "a", count: 64), pid: pid, processStart: "100")
    }

    func testAnAimedClickLandsOnlyInTheAimedApp() {
        let grok = app("com.anysphere.sand", pid: 10), terminal = app("com.stablyai.orca", pid: 11)
        XCTAssertTrue(ScopedAim.pointMatches(aimed: grok, pointTarget: grok))
        // The aimed app is covered at that point by the person's app: refused, never pressed in the person's app.
        XCTAssertFalse(ScopedAim.pointMatches(aimed: grok, pointTarget: terminal))
        // The same bundle restarted is another process: not the observed one.
        XCTAssertFalse(ScopedAim.pointMatches(aimed: grok, pointTarget: app("com.anysphere.sand", pid: 12)))
        // Without an aim the old rule stands: whatever app in scope is under the point.
        XCTAssertTrue(ScopedAim.pointMatches(aimed: nil, pointTarget: terminal))
    }

    func testThePointerServesAnAimedAppOnlyWhileItIsInFront() {
        let grok = app("com.anysphere.sand", pid: 10), terminal = app("com.stablyai.orca", pid: 11)
        XCTAssertTrue(ScopedAim.pointerAllowed(aimed: grok, foreground: grok))
        XCTAssertFalse(ScopedAim.pointerAllowed(aimed: grok, foreground: terminal))
        XCTAssertFalse(ScopedAim.pointerAllowed(aimed: grok, foreground: nil))
        XCTAssertTrue(ScopedAim.pointerAllowed(aimed: nil, foreground: terminal))
        XCTAssertEqual(ScopedAim.backgroundPointerRefusal, "ax-target-unavailable")
    }

    /// The session wires the rule in: an aim is read only for click, key and text, a left click turns an Electron app's
    /// tree on before its hit test, and keys go to the aimed app before the observed foreground.
    func testTheSessionAimsKeysAndClicksAndPreparesElectronBeforeAClick() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/ComputerUseEngine/ScopedNativeSession.swift")
        let source = try String(contentsOf: url, encoding: .utf8)
        XCTAssertTrue(source.contains(#"if ["scope-click", "scope-type-text", "scope-key"].contains(operation), let appId = body["applicationId"] as? String {"#))
        XCTAssertTrue(source.contains("guard let target = aimed ?? approved ?? snap.foreground, self.scopeAllows(target) else {"))
        let click = try XCTUnwrap(source.range(of: "case \"scope-click\":"))
        let prepare = try XCTUnwrap(source.range(of: "await ElectronAccessibility.prepare(pid: target.pid)", range: click.upperBound..<source.endIndex))
        let hit = try XCTUnwrap(source.range(of: "ScopedAccessibilityInput.click(at: point, pid: target.pid)", range: click.upperBound..<source.endIndex))
        XCTAssertLessThan(prepare.lowerBound, hit.lowerBound)
        let pointer = try XCTUnwrap(source.range(of: "ScopedClickFallback.perform(", range: click.upperBound..<source.endIndex))
        let refusal = try XCTUnwrap(source.range(of: "ScopedAim.pointerAllowed(aimed: aimed, foreground: front)", range: click.upperBound..<source.endIndex))
        XCTAssertLessThan(refusal.lowerBound, pointer.lowerBound)
    }
}
