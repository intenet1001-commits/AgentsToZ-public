import Foundation
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

struct ScopeProtocolChecks {
    static func testProtectedTargets() throws {
        try check(ScopedProtectedTargets.refuses(bundleId: nil), "unidentified targets are refused")
        try check(ScopedProtectedTargets.refuses(bundleId: "com.intenet.agentstozbycs.control"), "Control is protected")
        try check(ScopedProtectedTargets.refuses(bundleId: "com.intenet.agentstozbycs.screen"), "Screen is protected")
        try check(ScopedProtectedTargets.refuses(bundleId: "com.intenet.agentstozbycs.viewer.helper"), "only the exact Viewer bundle is admitted")
        for bundle in ["com.p5sys.jump.mac.viewer", "COM.P5SYS.JUMP.MAC.VIEWER.WEB", "COM.INTENET.AGENTSTOZBYCS.VIEWER"] {
            try check(!ScopedProtectedTargets.refuses(bundleId: bundle), "\(bundle) is a v2 target")
        }
        try check(ScopedProtectedTargets.refuses(bundleId: "com.apple.SecurityAgent"), "OS authentication is protected")
        try check(ScopedProtectedTargets.refuses(bundleId: "com.apple.systempreferences"), "OS permission settings are protected")
        try check(!ScopedProtectedTargets.refuses(bundleId: "com.stablyai.orca"), "v2 can admit Orca subject to other guards")
        try check(!ScopedProtectedTargets.refuses(bundleId: "com.nousresearch.hermes"), "v2 can admit Hermes subject to other guards")
        for prompt in ["com.apple.UserNotificationCenter", "com.apple.coreservices.uiagent", "com.apple.LocalAuthentication.UIAgent",
                       "com.apple.authorizationhost", "com.apple.SecurityAgentHelper.arm64", "com.apple.loginwindow"] {
            try check(ScopedProtectedTargets.refuses(bundleId: prompt), "\(prompt) is never a target")
            try check(ScopedProtectedTargets.blocksWhileVisible(bundleId: prompt), "a visible \(prompt) window blocks everything")
        }
        try check(ScopedProtectedTargets.blocksWhileVisible(bundleId: nil), "an unidentified owner blocks")
        try check(!ScopedProtectedTargets.blocksWhileVisible(bundleId: "com.intenet.agentstozbycs"),
                  "an ordinary AgentsToZ window behind the target is excluded from capture, not a global block")
        try check(!ScopedProtectedTargets.blocksWhileVisible(bundleId: "com.apple.dock"), "the Dock is not a security surface")
    }
    /// Both Swift lists equal the golden file that src/computerUseProtocol.ts and src/computerUseScopeProtocol.ts are
    /// compared with too (tests/computer-use-scope.test.ts), so a list changed on one side alone fails on both.
    static func testProtectedTargetsMatchGolden(fixturePath: String) throws {
        let url = URL(fileURLWithPath: fixturePath).deletingLastPathComponent().appendingPathComponent("protected-targets.json")
        guard let golden = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any],
              let scope = golden["scope"] as? [String: Any], let window = golden["window"] as? [String: Any] else {
            throw CheckFailure(description: "protected-targets.json is unreadable")
        }
        func list(_ section: [String: Any], _ key: String, lower: Bool = true) throws -> Set<String> {
            guard let values = section[key] as? [String], !values.isEmpty, Set(values).count == values.count else {
                throw CheckFailure(description: "\(key) is not a unique, non-empty string list")
            }
            return Set(values.map { lower ? $0.lowercased() : $0 })
        }
        let lowered = { (values: [String]) in Set(values.map { $0.lowercased() }) }
        try check(ScopedProtectedTargets.bundles == list(scope, "bundles"), "scope bundles equal the golden list")
        try check(ScopedProtectedTargets.remoteDesktopClients == list(scope, "remoteDesktopClients"), "remote desktop clients equal the golden list")
        try check(ScopedProtectedTargets.viewerBundle == scope["viewerBundle"] as? String, "Viewer exception equals the golden bundle")
        try check(ScopedProtectedTargets.securitySurfaces == list(scope, "securitySurfaces"), "scope security surfaces equal the golden list")
        try check(Set(ScopedProtectedTargets.prefixes) == list(scope, "prefixes"), "scope prefixes equal the golden list")
        try check(lowered(Array(RefusedTargets.bundles)) == list(window, "bundles"), "window bundles equal the golden list")
        try check(RefusedTargets.bundles.count == lowered(Array(RefusedTargets.bundles)).count, "window bundles differ by more than case")
        try check(lowered(RefusedTargets.prefixes) == list(window, "prefixes"), "window prefixes equal the golden list")
        try check(RefusedTargets.teams == list(window, "teams", lower: false), "window teams equal the golden list")
        for bundle in ScopedProtectedTargets.bundles.union(ScopedProtectedTargets.remoteDesktopClients).union(ScopedProtectedTargets.securitySurfaces) {
            try check(RefusedTargets.refuses(bundle: bundle), "window mode also refuses \(bundle)")
            try check(ScopedProtectedTargets.refuses(bundleId: bundle), "\(bundle) is refused by the scope")
        }
        for prefix in ScopedProtectedTargets.prefixes {
            try check(RefusedTargets.refuses(bundle: prefix + "x"), "window mode also refuses the prefix \(prefix)")
        }
    }
    static func testStrictV2Shapes() throws {
        let caller: [String: Any] = ["sessionId": "session_1", "lane": "leader", "generation": String(repeating: "a", count: 32)]
        let app: [String: Any] = ["bundleId": "com.example.Editor", "teamId": "ABCDE12345",
                                  "codeHash": String(repeating: "b", count: 40), "pid": 42, "processStart": "1000"]
        let application: [String: Any] = ["kind": "application", "application": app]
        let desktop: [String: Any] = ["kind": "desktop"]
        let approval = String(repeating: "c", count: 64), grant = String(repeating: "d", count: 32)
        let base: [String: Any] = ["grant": grant, "caller": caller, "requestId": "request_123", "snapshotId": "snap-1"]
        func merged(_ extra: [String: Any]) -> [String: Any] { base.merging(extra) { _, b in b } }
        let requests: [String: [String: Any]] = [
            "scope-status": [:], "scope-request-approval": ["approvalId": approval, "scope": desktop, "caller": caller, "label": "test", "expiresAt": 1000],
            "scope-approval-status": ["approvalId": approval, "caller": caller],
            "scope-open-grant": ["approvalId": approval, "scope": application, "caller": caller],
            "scope-observe": ["grant": grant, "caller": caller],
            "scope-capture": ["grant": grant, "caller": caller, "snapshotId": "snap-1", "displayId": "display-1"],
            "scope-click": merged(["displayId": "display-1", "x": 12.5, "y": 1, "button": "left", "clickCount": 2]),
            "scope-type-text": merged(["text": "검증"]), "scope-key": merged(["key": "Enter", "modifiers": ["cmd", "shift"]]),
            "scope-scroll": merged(["displayId": "display-1", "x": 0, "y": 1, "deltaX": -1200, "deltaY": 1200]),
            "scope-drag": merged(["displayId": "display-1", "x": 0, "y": 1, "endX": 50, "endY": 50]),
            "scope-focus-app": merged(["applicationId": "app-1"]),
            "scope-act": merged(["ref": "e12", "action": "press"]),
            "scope-receipt": ["grant": grant, "caller": caller, "requestId": "request_123"],
            "scope-request-secret": ["grant": grant, "caller": caller, "requestId": "request_123", "purpose": "GitHub 로그인",
                                     "targetPid": 500, "targetProcessStart": "500001"],
            "scope-secret-status": ["grant": grant, "caller": caller, "requestId": "request_123"],
            "scope-protected-inspect": ["grant": grant, "caller": caller, "hostBundles": ["com.googlecode.iterm2"]],
            "scope-protected-press": ["grant": grant, "caller": caller, "requestId": "request_123", "dialogId": String(repeating: "e", count: 32),
                                      "button": "Allow", "hostBundles": [String]()],
            "scope-protected-status": ["grant": grant, "caller": caller, "requestId": "request_123"],
            "scope-revoke": ["grant": grant, "caller": caller], "scope-revoke-session": ["sessionId": "session_1"],
            "scope-disconnect-owner": [:], "scope-standing-off": [:],
            "scope-release-application": ["occupancyId": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "takeBack": true]]
        try check(Set(requests.keys) == ScopeControlRequest.agentOperations, "all supported agent shapes have fixtures")
        func decode(_ op: String, _ fields: [String: Any], channel: String = "agent", version: Any = 2) throws -> ScopeControlRequest {
            let envelope = fields.merging(["v": version, "channel": channel, "op": op]) { _, b in b }
            return try ScopeControlRequest.decode(JSONSerialization.data(withJSONObject: envelope))
        }
        for (op, fields) in requests { let decoded = try decode(op, fields); try check(decoded.operation == op, "valid v2 shape \(op)") }
        let occupancyId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
        var retireFields = requests["scope-revoke"]!
        retireFields["occupancyId"] = occupancyId
        _ = try decode("scope-revoke", retireFields)
        try expectCode("invalid-request") { _ = try decode("scope-revoke", retireFields, channel: "management") }
        try expectCode("invalid-request") {
            _ = try decode("scope-release-application", ["occupancyId": occupancyId, "takeBack": 1])
        }
        let catalog = try decode("scope-catalog", [:], channel: "management")
        try check(catalog.operation == "scope-catalog", "management catalog")
        try expectCode("invalid-request") { _ = try decode("scope-catalog", [:]) }
        try expectCode("invalid-request") { _ = try decode("scope-observe", requests["scope-observe"]!, channel: "management") }
        try expectCode("invalid-request") { _ = try decode("scope-status", [:], version: 1) }
        try expectCode("invalid-request") { _ = try decode("scope-status", [:], version: true) }
        try expectCode("invalid-request") { _ = try decode("scope-status", ["extra": true]) }
        try expectCode("invalid-request") { _ = try decode("scope-open-grant", ["approvalId": approval, "scope": ["kind": "desktop", "pid": 42], "caller": caller]) }
        try expectCode("invalid-request") { _ = try decode("scope-click", merged(["displayId": "display-1", "x": -1, "y": 1, "button": "left", "clickCount": 1])) }
        _ = try decode("scope-click", merged(["displayId": "display-1", "x": 1, "y": 1, "button": "left", "clickCount": 1, "axOnly": true]))
        try expectCode("invalid-request") { _ = try decode("scope-click", merged(["displayId": "display-1", "x": 1, "y": 1, "button": "right", "clickCount": 1, "axOnly": true])) }
        try expectCode("invalid-request") { _ = try decode("scope-click", merged(["displayId": "display-1", "x": 1, "y": 1, "button": "left", "clickCount": 1, "axOnly": 1])) }
        // pointer takes the real pointer even on an accessible control; a boolean, never together with axOnly:true.
        _ = try decode("scope-click", merged(["displayId": "display-1", "x": 1, "y": 1, "button": "left", "clickCount": 1, "pointer": true]))
        _ = try decode("scope-click", merged(["displayId": "display-1", "x": 1, "y": 1, "button": "left", "clickCount": 1, "pointer": true, "applicationId": "app-1"]))
        try expectCode("invalid-request") { _ = try decode("scope-click", merged(["displayId": "display-1", "x": 1, "y": 1, "button": "left", "clickCount": 1, "pointer": 1])) }
        try expectCode("invalid-request") { _ = try decode("scope-click", merged(["displayId": "display-1", "x": 1, "y": 1, "button": "left", "clickCount": 1, "pointer": true, "axOnly": true])) }
        try expectCode("invalid-request") { _ = try decode("scope-key", merged(["key": "a", "modifiers": [String](), "pointer": true])) }
        // applicationId aims a click, key or text at one observed app in the background; nothing else takes it as optional.
        let aim: [String: Any] = ["applicationId": "app-1"]
        for op in ["scope-click", "scope-type-text", "scope-key"] {
            let fields = requests[op]!.merging(aim) { _, b in b }
            try check(try decode(op, fields).operation == op, "\(op) takes an optional applicationId")
            for bad: Any in ["", 7, true, String(repeating: "a", count: ControlLimits.snapshotBytes + 1)] {
                try expectCode("invalid-request") { _ = try decode(op, requests[op]!.merging(["applicationId": bad]) { _, b in b }) }
            }
        }
        for op in ["scope-scroll", "scope-drag", "scope-capture", "scope-observe", "scope-receipt"] {
            try expectCode("invalid-request") { _ = try decode(op, requests[op]!.merging(aim) { _, b in b }) }
        }
        // The secret entry: purpose is shown to the person (1…120, no control characters); no value, no snapshot, no text.
        let secret = requests["scope-request-secret"]!
        _ = try decode("scope-request-secret", secret.merging(["purpose": String(repeating: "가", count: 120)]) { _, b in b })
        for bad: Any in ["", "   ", String(repeating: "x", count: 121), "a\nb", "a\u{200B}b", 7, true] {
            try expectCode("invalid-request") { _ = try decode("scope-request-secret", secret.merging(["purpose": bad]) { _, b in b }) }
        }
        for extra: [String: Any] in [["text": "hunter2"], ["value": "hunter2"], ["snapshotId": "snap-1"], ["submit": true], ["applicationId": "app-1"]] {
            try expectCode("invalid-request") { _ = try decode("scope-request-secret", secret.merging(extra) { _, b in b }) }
        }
        try expectCode("invalid-request") { _ = try decode("scope-request-secret", ["grant": grant, "caller": caller, "requestId": "request_123"]) }
        // The observed front app names the target: a positive pid and a kernel start time, both required.
        for bad: [String: Any] in [["targetPid": 0], ["targetPid": -1], ["targetPid": 2_147_483_648], ["targetPid": true], ["targetPid": 1.5],
                                   ["targetPid": "500"], ["targetProcessStart": ""], ["targetProcessStart": "0123"], ["targetProcessStart": 500001],
                                   ["targetProcessStart": "12a"], ["targetProcessStart": String(repeating: "1", count: 21)]] {
            try expectCode("invalid-request") { _ = try decode("scope-request-secret", secret.merging(bad) { _, b in b }) }
        }
        for missing in ["targetPid", "targetProcessStart"] {
            var fields = secret; fields[missing] = nil
            try expectCode("invalid-request") { _ = try decode("scope-request-secret", fields) }
        }
        try expectCode("invalid-request") { _ = try decode("scope-secret-status", requests["scope-secret-status"]!.merging(["purpose": "x"]) { _, b in b }) }
        try expectCode("invalid-request") { _ = try decode("scope-request-secret", secret, channel: "management") }
        // The protected approval: a closed shape, a hex dialogId, a button title, at most 16 host bundles; no field an AI could
        // use to stand for the person's click.
        let press = requests["scope-protected-press"]!
        _ = try decode("scope-protected-press", press.merging(["button": "허용 안 함"]) { _, b in b })
        for bad: [String: Any] in [["dialogId": "E" + String(repeating: "e", count: 31)], ["dialogId": "abc"], ["button": ""], ["button": "a\nb"],
                                   ["button": String(repeating: "x", count: 61)], ["button": 1], ["hostBundles": ["bad bundle"]],
                                   ["hostBundles": Array(repeating: "com.a", count: 17)], ["hostBundles": "com.a"],
                                   ["approved": true], ["confirm": true], ["snapshotId": "snap-1"], ["x": 1]] {
            try expectCode("invalid-request") { _ = try decode("scope-protected-press", press.merging(bad) { _, b in b }) }
        }
        try expectCode("invalid-request") { _ = try decode("scope-protected-press", ["grant": grant, "caller": caller, "requestId": "request_123"]) }
        try expectCode("invalid-request") { _ = try decode("scope-protected-inspect", ["grant": grant, "caller": caller]) }
        try expectCode("invalid-request") { _ = try decode("scope-protected-inspect", requests["scope-protected-inspect"]!.merging(["button": "Allow"]) { _, b in b }) }
        try expectCode("invalid-request") { _ = try decode("scope-protected-status", requests["scope-protected-status"]!.merging(["button": "Allow"]) { _, b in b }) }
        try expectCode("invalid-request") { _ = try decode("scope-protected-press", press, channel: "management") }
        let capture = requests["scope-capture"]!
        _ = try decode("scope-capture", capture.merging(["maxBytes": 1024]) { _, b in b })
        for bad: Any in [1023, 240001, true, 1.5] {
            try expectCode("invalid-request") { _ = try decode("scope-capture", capture.merging(["maxBytes": bad]) { _, b in b }) }
        }
        try expectCode("invalid-request") { _ = try decode("scope-key", merged(["key": "Enter", "modifiers": ["cmd", "cmd"]])) }
        try expectCode("invalid-request") { _ = try decode("scope-scroll", merged(["displayId": "display-1", "x": 1, "y": 1, "deltaX": 1201, "deltaY": 0])) }
        try expectCode("invalid-request") { _ = try decode("scope-type-text", merged(["text": String(repeating: "x", count: 4001)])) }
        try expectCode("invalid-request") { _ = try decode("scope-type-text", merged(["text": "a\u{0}b"])) }
        // observe elements (and bundleId with it) reads one app's Accessibility elements; act names one by ref.
        let observe = requests["scope-observe"]!
        _ = try decode("scope-observe", observe.merging(["elements": true]) { _, b in b })
        _ = try decode("scope-observe", observe.merging(["elements": true, "bundleId": "com.example.Editor"]) { _, b in b })
        _ = try decode("scope-observe", observe.merging(["elements": true, "find": "저장", "waitMs": 1500, "gone": true]) { _, b in b })
        _ = try decode("scope-observe", observe.merging(["elements": true, "windows": true]) { _, b in b })
        _ = try decode("scope-observe", observe.merging(["elements": true, "windows": true, "windowOnly": true]) { _, b in b })
        // mark: the host's own Hands reading of one app, which Control outlines as the window the AI works in.
        _ = try decode("scope-observe", observe.merging(["elements": true, "bundleId": "com.kakao.KakaoTalkMac", "mark": true]) { _, b in b })
        for bad: [String: Any] in [["mark": true], ["elements": true, "mark": true], ["elements": true, "bundleId": "com.example.Editor", "mark": false],
                                   ["elements": true, "bundleId": "com.example.Editor", "mark": 1]] {
            try expectCode("invalid-request") { _ = try decode("scope-observe", observe.merging(bad) { _, b in b }) }
        }
        for bad: [String: Any] in [["elements": false], ["elements": 1], ["bundleId": "com.example.Editor"],
                                   ["elements": true, "bundleId": "com example"], ["elements": true, "bundleId": ""],
                                   ["find": "Save"], ["elements": true, "find": ""], ["elements": true, "find": "   "], ["elements": true, "find": "a\nb"],
                                   ["elements": true, "find": String(repeating: "x", count: 101)], ["elements": true, "waitMs": 500],
                                   ["elements": true, "find": "a", "waitMs": 99], ["elements": true, "find": "a", "waitMs": 5001],
                                   ["elements": true, "find": "a", "gone": true], ["elements": true, "find": "a", "waitMs": 500, "gone": false],
                                   ["windows": true], ["elements": true, "windows": false], ["elements": true, "windows": 1], ["claudeCode": true],
                                   ["elements": true, "claudeCode": false], ["elements": true, "claudeCode": 1],
                                   ["elements": true, "windowOnly": true],
                                   ["elements": true, "windows": true, "windowOnly": false],
                                   ["elements": true, "windows": true, "windowOnly": true, "find": "Close"],
                                   ["elements": true, "windows": true, "windowOnly": true, "claudeCode": true]] {
            try expectCode("invalid-request") { _ = try decode("scope-observe", observe.merging(bad) { _, b in b }) }
        }
        for action in ScopeControlRequest.actOperations {
            let text: [String: Any] = ScopeControlRequest.actTextOperations.contains(action) ? ["text": action == "menu" ? "File>Save" : "값"] : [:]
            let geometry: [String: Any] = action == "move" ? ["x": -1440, "y": 25] : action == "resize" ? ["width": 800, "height": 600] : [:]
            try check(try decode("scope-act", merged(["ref": "e1", "action": action]).merging(text) { _, b in b }.merging(geometry) { _, b in b })
                .operation == "scope-act", "act \(action)")
        }
        try check(try decode("scope-observe", observe.merging(["elements": true, "claudeCode": true]) { _, b in b }).operation == "scope-observe", "Claude Code draft observation")
        try check(ScopeControlRequest.elementFeatures == ["windows", "claude-code-draft", "window-close", "page-context", "mark"], "elements features")
        for bad: [String: Any] in [["ref": "e0", "action": "press"], ["ref": "ax_1", "action": "press"], ["ref": "e1", "action": "delete"],
                                   ["ref": "e1", "action": "press", "text": "x"], ["ref": "e1", "action": "type"],
                                   ["ref": "e1", "action": "set-value", "text": ""], ["ref": "e1", "action": "type", "text": "a\u{0}b"],
                                   ["ref": "e1", "action": "press", "applicationId": "app-1"], ["ref": "e1", "action": "raise", "text": "x"],
                                   ["ref": "e1", "action": "choose"], ["ref": "e1", "action": "menu"],
                                   // Geometry exactly for move (x, y) and resize (width, height): whole points, sizes from 1.
                                   ["ref": "e1", "action": "move"], ["ref": "e1", "action": "move", "x": 10],
                                   ["ref": "e1", "action": "move", "x": 10, "y": 10, "width": 5],
                                   ["ref": "e1", "action": "move", "x": 10.5, "y": 10], ["ref": "e1", "action": "move", "x": 100_001, "y": 0],
                                   ["ref": "e1", "action": "move", "x": true, "y": 0],
                                   ["ref": "e1", "action": "resize", "width": 0, "height": 10], ["ref": "e1", "action": "resize", "width": 10],
                                   ["ref": "e1", "action": "resize", "x": 1, "y": 1], ["ref": "e1", "action": "maximize", "width": 10, "height": 10],
                                   ["ref": "e1", "action": "press", "x": 1, "y": 1], ["ref": "e1", "action": "restore", "text": "x"]] {
            try expectCode("invalid-request") { _ = try decode("scope-act", merged(bad)) }
        }
        try expectCode("invalid-request") { _ = try decode("scope-act", merged(["ref": "e1", "action": "press"]), channel: "management") }
        // Turning the standing allowance off carries nothing; nothing in the protocol turns it on.
        try expectCode("invalid-request") { _ = try decode("scope-standing-off", ["since": 1]) }
        try check(!ScopeControlRequest.shapes.keys.contains { $0.contains("standing") && $0 != "scope-standing-off" },
                  "no operation turns the standing allowance on")
    }
    /// The allowance's key label is the only record of it: exact, desktop only, no leading zero or overflow.
    static func testStandingAllowanceLabel() throws {
        let on = StandingAllowance(since: 1_793_400_000_000)
        try check(on.label == "agentstoz-standing scope=desktop since=1793400000000", "label format")
        try check(StandingAllowance.parse(on.label) == on, "label round trip")
        for bad in ["", "agentstoz-standing scope=desktop since=", "agentstoz-standing scope=desktop since=0123",
                    "agentstoz-standing scope=application since=1", "agentstoz-standing scope=desktop since=1x",
                    "agentstoz-standing scope=desktop since=99999999999999999", "agentstoz-standing scope=desktop since=-1"] {
            try check(StandingAllowance.parse(bad) == nil, "label \(bad) is refused")
        }
        try check(StandingAllowance.covers(.desktop), "desktop is covered")
        // 2026-11-14 (D1): one consent covers a named app too; the app's identity is still checked before signing.
        func app(_ bundle: String) -> ScopeApplicationIdentity {
            ScopeApplicationIdentity(bundleId: bundle, teamId: "", codeHash: String(repeating: "a", count: 40), pid: 42, processStart: "1")
        }
        try check(StandingAllowance.covers(.application(app("com.example.app"))), "an ordinary named app is covered")
        // Never widened to a protected target: AgentsToZ and Control, OS security surfaces, remote-desktop clients, no bundle.
        for bundle in ["com.intenet.agentstozbycs", "com.intenet.agentstozbycs.control", "COM.INTENET.AGENTSTOZBYCS",
                       "com.apple.systempreferences", "com.apple.keychainaccess", "com.apple.securityagent", "com.apple.loginwindow",
                       "com.apple.screensharing", "com.teamviewer.teamviewer", ""] {
            try check(!StandingAllowance.covers(.application(app(bundle))), "\(bundle) is never covered")
        }
        let expanded = StandingAllowance(since: 1_793_400_000_001, applicationConsent: true)
        try check(StandingAllowance.parse(expanded.label) == expanded, "expanded consent label round trip")
        try check(on.scopeKinds == ["desktop"] && !on.allows(.application(app("com.example.app"))),
                  "a key approved under the old wording stays desktop-only")
        try check(expanded.scopeKinds == ["application", "desktop"] && expanded.allows(.application(app("com.example.app"))),
                  "explicit expanded consent advertises and allows named applications")
        let json = StandingAllowance(since: 5).json
        try check((json["scope"] as? [String: String]) == ["kind": "desktop"] && (json["since"] as? Int64) == 5 && json.count == 2,
                  "the standing JSON the main app reads is unchanged")
    }

    /// The person's 「중단」 under the allowance (2026-11-14, D3): 10 minutes, never shortened by a bad or moved record.
    static func testStandingPause() throws {
        let now: Int64 = 1_793_400_000_000
        let pause = StandingPause.starting(now: now)
        try check(pause.until == now + 600_000 && StandingPause.durationMs == 600_000, "a pause is 10 minutes")
        try check(pause.active(now: now) && pause.active(now: now + 599_999) && !pause.active(now: now + 600_000), "active until it ends")
        try check(pause.secondsLeft(now: now) == 600 && pause.secondsLeft(now: now + 599_001) == 1 && pause.secondsLeft(now: now + 700_000) == 0,
                  "seconds left round up and stop at zero")
        try check(String(decoding: pause.data, as: UTF8.self) == "{\"until\":\(now + 600_000),\"v\":1}", "stored bytes are exact")
        try check(StandingRestriction.stored(pause.data, now: now + 1) == .paused(pause), "round trip")
        try check(StandingRestriction.stored(nil, now: now) == .none, "nothing stored is no pause")
        try check(StandingRestriction.stored(pause.data, now: now + 600_000) == .none, "an ended pause reads as none")
        let disabled = StandingRestriction.disabledData()
        try check(StandingRestriction.stored(disabled, now: now + 86_400_000) == .disabled, "off never expires")
        // An unrecognized record is not a timed, hardware-resumable pause.
        for bad in ["", "{}", "not json", "{\"until\":1}", "{\"until\":true,\"v\":1}", "{\"until\":1.5,\"v\":1}",
                    "{\"until\":\(now),\"v\":2}", "{\"until\":\(now),\"v\":1,\"x\":0}", "{\"until\":-5,\"v\":1}",
                    String(repeating: " ", count: 65)] {
            try check(StandingRestriction.stored(Data(bad.utf8), now: now) == .unreadable, "bad record \(bad.prefix(20)) stays closed")
        }
        // A clock moved back cannot stretch it beyond 10 minutes from now.
        let far = StandingPause(until: now + 86_400_000)
        try check(StandingRestriction.stored(far.data, now: now) == .paused(StandingPause.starting(now: now)), "a far deadline is cut to 10 minutes")
        let items = ControlKeychainModel(entitled: [ControlKeychainQuery.ownGroup])
        try ComputerUseApproval.writeStandingPause(pause.data, items: items)
        try ComputerUseApproval.writeStandingDisabled(disabled, items: items)
        do {
            try ComputerUseApproval.deleteStandingPause(expected: pause.data, items: items)
            throw CheckFailure(description: "a stale resume erased off")
        } catch ApprovalError.secureEnclave {}
        do {
            try ComputerUseApproval.writeStandingPause(far.data, expected: pause.data, items: items)
            throw CheckFailure(description: "a stale pause overwrote off")
        } catch ApprovalError.secureEnclave {}
        try check(items.stored(inGroup: ControlKeychainQuery.ownGroup, service: ControlKeychainQuery.standingPauseService).count == 1,
                  "the disabled item remains in the original slot")
        let newerOff = StandingRestriction.disabledData()
        try ComputerUseApproval.writeStandingDisabled(newerOff, items: items)
        do {
            try ComputerUseApproval.deleteStandingPause(expected: disabled, items: items)
            throw CheckFailure(description: "an earlier approval erased the next off")
        } catch ApprovalError.secureEnclave {}
        try ComputerUseApproval.deleteStandingPause(expected: newerOff, items: items)
        try check(items.stored(inGroup: ControlKeychainQuery.ownGroup, service: ControlKeychainQuery.standingPauseService).isEmpty,
                  "explicit recovery clears the exact disabled item")
        try check(ControlBarText.pausedTitle == "자동 승인 멈춤" && ControlBarText.resume == "다시 맡기기", "the paused bar's words")
        try check(ControlBarText.pausedDetail(secondsLeft: 125) == "2분 5초 남음 · 그동안 AI 요청은 기다립니다", "the paused bar's countdown")
        try check(ControlConsentText.standingPaused(secondsLeft: 30).contains("다시 맡기기"), "the menu and settings name the bar's resume")
        for text in [ControlConsentText.standingOffer, ControlConsentText.standingOn(since: Date(timeIntervalSince1970: 0))] {
            try check(text.contains("고른 앱") && text.contains("10분") && !text.contains("매번 승인"), "standing copy names the app scope and the pause")
        }
    }
}
