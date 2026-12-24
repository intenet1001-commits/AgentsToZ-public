import AppKit
import ComputerUseApproval
import ComputerUseControlCore
import XCTest
@testable import ComputerUseEngine

final class HandsBackgroundTests: XCTestCase {
    func testOnlyNamedBackgroundAXActionsCanLeaveLiveCallInFront() {
        func identity(_ bundle: String, _ pid: Int32, team: String = "LAB1234567") -> ScopeApplicationIdentity {
            ScopeApplicationIdentity(bundleId: bundle, teamId: team, codeHash: String(repeating: "a", count: 40),
                                     pid: pid, processStart: "1234")
        }
        let host = "com.intenet.agentstozbycs", front = identity(host, 11, team: HelperSigning.team), app = identity("dev.local.atzbench", 13)
        func admit(_ action: String, _ role: String, operation: String = "scope-act", observed: ScopeApplicationIdentity? = nil,
                   current: ScopeApplicationIdentity? = nil, target: ScopeApplicationIdentity? = nil, dialog: Bool = false, empty: Bool = true) -> Bool {
            ScopedOSGuard.allowsBackgroundElement(observed: observed ?? front, front: current ?? front, target: target ?? app,
                operation: operation, action: action, role: role, dialog: dialog, empty: empty)
        }
        XCTAssertTrue(admit("press", "AXButton"))
        XCTAssertTrue(admit("press", "AXRow"))
        XCTAssertTrue(admit("set-value", "AXTextArea"))
        XCTAssertFalse(admit("set-value", "AXTextField", empty: false))
        XCTAssertFalse(admit("press", "AXButton", dialog: true))
        XCTAssertFalse(admit("press", "AXButton", observed: identity(host, 14)))
        XCTAssertFalse(admit("press", "AXButton", target: front))
        XCTAssertFalse(admit("press", "AXButton", target: identity("com.apple.Terminal", 15)))
        for other in [identity(host, 11, team: ""), identity(host, 11, team: "OTHERTEAM1"), identity(host + ".control", 11, team: HelperSigning.team), identity("com.apple.Terminal", 11)] {
            XCTAssertFalse(admit("press", "AXButton", observed: other, current: other))
        }
        for op in ["scope-click", "scope-key", "scope-type-text", "scope-focus-app", "scope-scroll", "scope-drag"] {
            XCTAssertFalse(admit("press", "AXButton", operation: op))
        }
        for action in ["type", "clear", "focus", "show-menu", "menu", "press"] {
            XCTAssertFalse(admit(action, "AXTextArea"))
        }
    }
    func testBackgroundClickOrScrollWithoutForegroundSwitchIsHumanActivity() {
        let events = ScopedOSGuard.physicalEventTypes
        let initial = events.map { _ in "1" }.joined(separator: ",")
        for event in events {
            let changed = events.map { $0 == event ? "2" : "1" }.joined(separator: ",")
            if [.keyDown, .keyUp, .flagsChanged, .mouseMoved].contains(event) {
                XCTAssertNoThrow(try ScopedOSGuard.requireNoPointerInteraction(changed, observed: initial))
            } else {
                XCTAssertThrowsError(try ScopedOSGuard.requireNoPointerInteraction(changed, observed: initial))
            }
        }
        XCTAssertThrowsError(try ScopedOSGuard.requireNoPointerInteraction("", observed: initial))
    }
    func testTransientMissingBundleOnlyRechecksMetadataForTheSameGeneration() throws {
        var reads = 0
        var starts: [UInt64?] = []
        var bundles: [String?] = []
        func sample() throws -> String? {
            try ScopedOSGuard.runningBundle(start: 11, generation: { starts.removeFirst() }) {
                reads += 1
                return bundles.removeFirst()
            }
        }
        bundles = ["first"]
        XCTAssertEqual(try sample(), "first")
        XCTAssertEqual(reads, 1)
        for missing: String? in [nil, ""] {
            reads = 0
            starts = [11, 11]
            bundles = [missing, "fresh"]
            XCTAssertEqual(try sample(), "fresh")
            XCTAssertEqual(reads, 2)
            XCTAssertTrue(starts.isEmpty)
        }
        for (timeline, expected) in [([nil], 1), ([12], 1), ([11, nil], 2), ([11, 12], 2)] as [([UInt64?], Int)] {
            reads = 0
            starts = timeline
            bundles = [nil, "other"]
            XCTAssertThrowsError(try sample())
            XCTAssertEqual(reads, expected)
        }
        reads = 0
        starts = [11, 11]
        bundles = [nil, nil]
        XCTAssertNil(try sample())
        XCTAssertEqual(reads, 2)
        reads = 0
        XCTAssertThrowsError(try ScopedOSGuard.runningBundle(start: 11, generation: { 11 }) {
            reads += 1
            throw ControlError.refuse("scope-app-unverifiable")
        })
        XCTAssertEqual(reads, 1)
    }
    /// Opt-in on this Mac only, for the isolated ATZBench --fresh-field process with its own state file.
    @MainActor func testRealBackgroundElements() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let raw = env["ATZ_BACKGROUND_LAB_PID"], let pid = Int32(raw),
              let root = env["ATZ_BACKGROUND_LAB_ROOT"] else { return }
        let dir = URL(fileURLWithPath: root).resolvingSymlinksInPath()
        let app = try ScopedApplicationCatalog.identity(pid: pid)
        let observed = try ScopedOSGuard.currentForegroundIdentity()
        guard app.bundleId == "dev.local.atzbench", observed.bundleId == "com.intenet.agentstozbycs",
              NSRunningApplication(processIdentifier: pid)?.executableURL?.resolvingSymlinksInPath().path
                == dir.appendingPathComponent("ATZBench.app/Contents/MacOS/ATZBench").path
        else { return XCTFail("Expected the test fixture behind AgentsToZ") }
        let session = ScopedNativeSession(scope: .application(app), validateGrant: {
            guard try ScopedOSGuard.currentForegroundIdentity() == observed else { throw ControlError("lab-foreground-changed") }
        }, presentTarget: { _ in })
        func truth(_ count: Int, _ text: String) throws -> Bool {
            let data = try Data(contentsOf: dir.appendingPathComponent("state.json"))
            let state = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String:Any])
            return state["count"] as? Int == count && state["text"] as? String == text
        }
        guard try truth(0, "") else { return XCTFail("Fixture was not fresh") }
        var samples = [Int]()
        let initial = ScopedOSGuard.physicalCounters()
        for i in 1...30 {
            let start = ProcessInfo.processInfo.systemUptime
            let text = "작업 \(i)"
            for (action, name) in [("press", "Increment"), ("set-value", "Bench input")] {
                let view = try await session.observe(elements: true, bundleId: app.bundleId)
                let rows = try XCTUnwrap(view["elements"] as? [[String:Any]])
                let matches = rows.filter { $0["name"] as? String == name }
                guard matches.count == 1, let row = matches.first, let ref = row["ref"] as? String,
                      let id = view["snapshotId"] as? String else { return XCTFail("Unique fixture control unavailable") }
                var body = ["snapshotId":id, "ref":ref, "action":action]
                if action == "set-value" {
                    guard row["empty"] as? Bool == true else { return XCTFail("Missing empty value proof") }
                    body["text"] = text
                }
                let result = try await session.act(operation: "scope-act", body: body)
                guard result == (action == "press" ? .dispatchedUnverified : .confirmed) else {
                    return XCTFail("Held at \(i) \(action): \(result), \(session.actionFailureCode ?? "-")")
                }
            }
            for _ in 0..<20 {
                if try truth(i, text) { break }
                try await Task.sleep(nanoseconds: 10_000_000)
            }
            guard try truth(i, text), try ScopedOSGuard.currentForegroundIdentity() == observed else {
                return XCTFail("Unexpected result or foreground switch")
            }
            samples.append(Int((ProcessInfo.processInfo.systemUptime - start) * 1000))
        }
        print("ATZ_BACKGROUND verified=\(samples.count) elapsedMs=\(samples) physicalUnchanged=\(initial == ScopedOSGuard.physicalCounters())")
    }
}
