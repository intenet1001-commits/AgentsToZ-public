import Foundation
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

/// 2026-11-09: Control's 「AgentsToZ Viewer 열기」 asked LaunchServices for the Viewer by bundle id, which can answer with the
/// copy carried inside AgentsToZ_byCS.app. It opens only the installed, signed copy at its fixed place (ControlViewerLaunch).
struct ControlViewerLaunchChecks {
    static let home = URL(fileURLWithPath: "/Users/person")
    static let system = URL(fileURLWithPath: "/Applications/AgentsToZ Viewer.app")
    static let user = URL(fileURLWithPath: "/Users/person/Applications/AgentsToZ Viewer.app")
    static let carried = URL(fileURLWithPath: "/Applications/AgentsToZ_byCS.app/Contents/Helpers/AgentsToZ Viewer.app")

    static func decide(present: Set<URL>, links: Set<URL> = [], signed: Set<URL>, running: [URL?] = []) -> ControlViewerLaunch.Decision {
        ControlViewerLaunch.decide(home: home, exists: { present.contains($0) }, plain: { !links.contains($0) },
                                   signed: { signed.contains($0) }, running: running)
    }

    static func testOnlyTheInstalledSignedCopyAtAFixedPlaceOpens() throws {
        try check(ControlViewerLaunch.places(home: home) == [system, user], "the main app's places, in its order")
        try check(!ControlViewerLaunch.places(home: home).contains(carried), "the copy inside the main app is never a place")
        try check(decide(present: [system, user, carried], signed: [system, user, carried]) == .open(system), "/Applications first")
        try check(decide(present: [user, carried], signed: [user, carried]) == .open(user), "then ~/Applications")
        try check(decide(present: [system, user], signed: [user]) == .open(user), "an unsigned copy is passed over")
        try check(decide(present: [system, user], links: [system], signed: [system, user]) == .open(user), "a link is passed over")
        try check(decide(present: [carried], signed: [carried]) == .notInstalled, "only a carried copy: nothing opens")
        try check(decide(present: [], signed: []) == .notInstalled, "nothing installed")
        try check(decide(present: [system], signed: [system], running: [system]) == .open(system), "the installed one running comes forward")
        try check(decide(present: [system], signed: [system], running: [carried]) == .otherRunning, "the carried copy running: refused")
        try check(decide(present: [system], signed: [system], running: [nil]) == .otherRunning, "a running Viewer with no location: refused")
        try check(decide(present: [system], signed: [system], running: [system, user]) == .otherRunning, "two places running: refused")
        try check(decide(present: [], signed: [], running: [carried]) == .notInstalled, "no installed copy says so first")
    }

    static func testTheRuleIsTheViewersAndTheButtonSaysOneSentence() throws {
        let package = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let literal = "\"" + ControlViewerLaunch.requirement.replacingOccurrences(of: "\"", with: "\\\"") + "\""
        let viewer = try String(contentsOf: package.appendingPathComponent("../screen-control/Sources/AgentsToZViewer/ViewerInstallPlace.swift"), encoding: .utf8)
        try check(viewer.contains("static let requirement = " + literal), "the Viewer's own signature rule")
        let screen = try String(contentsOf: package.appendingPathComponent("../screen-control/Sources/ScreenHost/ScreenViewerLauncher.swift"), encoding: .utf8)
        try check(screen.contains("let rule=" + literal), "Screen's launcher's signature rule")
        try check(ControlViewerLaunch.installedName == "AgentsToZ Viewer.app" && viewer.contains("static let installedName = \"AgentsToZ Viewer.app\""), "one name")

        let service = try String(contentsOf: package.appendingPathComponent("Sources/AgentsToZControl/CommunityControlService.swift"), encoding: .utf8)
        guard let start = service.range(of: "func openViewer() {"), let end = service.range(of: "private func run(", range: start.upperBound..<service.endIndex) else {
            throw CheckFailure(description: "openViewer is where the check expects it")
        }
        let open = String(service[start.lowerBound..<end.lowerBound])
        try check(!service.contains("urlForApplication(withBundleIdentifier"), "never the copy LaunchServices names for the bundle id")
        for line in ["ControlViewerLaunch.decide(", "signed: { HelperSigning.bundle(at: $0, satisfies: ControlViewerLaunch.requirement) }",
                     "launch.createsNewApplicationInstance = false", "launch.arguments = []", "launch.promptsUserIfNeeded = false",
                     "NSWorkspace.shared.openApplication(at: app, configuration: launch)"] {
            try check(open.contains(line), line)
        }
        for never in ["terminate(", "forceTerminate", "kill("] { try check(!open.contains(never), "nothing is quit: \(never)") }

        let app = try String(contentsOf: package.appendingPathComponent("Sources/AgentsToZControl/ControlApp.swift"), encoding: .utf8)
        try check(app.contains("Button(\"\(ControlViewerLaunch.action)\")"), "the sentences name the button Control draws")
        for line in [ControlViewerLaunch.notInstalledLine, ControlViewerLaunch.otherRunningLine, ControlViewerLaunch.failedLine] {
            try check(!line.contains("\n") && line.contains(" · "), "one status line and one next step: \(line)")
        }
        try check(ControlViewerLaunch.otherRunningLine.contains("「AgentsToZ Viewer 열기」"), "names the button to press again")
        // 2026-11-09 review: the menu bar item runs the same openViewer, but a refusal is drawn only in the settings window
        // (under that button), so a refusal from the menu opened nothing and said nothing. The menu brings that window forward.
        try check(app.contains("if let problem = service.problem { Text(problem)"), "the settings window draws the refusal")
        guard let menuStart = app.range(of: "@objc private func openViewer() {"),
              let menuEnd = app.range(of: "@objc private func turnCommunityOff()", range: menuStart.upperBound..<app.endIndex) else {
            throw CheckFailure(description: "the menu's openViewer is where the check expects it")
        }
        let menu = String(app[menuStart.lowerBound..<menuEnd.lowerBound])
        try check(menu.contains("community.openViewer()") && menu.contains("if community.problem != nil { show(\"settings\") }"),
                  "a refusal from the menu shows the settings window that says it")
    }
}
