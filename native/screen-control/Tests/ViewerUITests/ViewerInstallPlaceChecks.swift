#if os(macOS)
import AppKit
import XCTest
@testable import AgentsToZViewer

/// 2026-11-09: 3호 ran two Viewers, the installed ~/Applications copy and the one carried inside
/// /Applications/AgentsToZ_byCS.app/Contents/Helpers. The carried copy now hands over to a signed installed copy instead of
/// running as a second Viewer; with no installed copy it still runs (a first run before the main app installed it).
final class ViewerInstallPlaceChecks: XCTestCase {
    private let home = URL(fileURLWithPath: "/Users/me")
    private let carried = URL(fileURLWithPath: "/Applications/AgentsToZ_byCS.app/Contents/Helpers/AgentsToZ Viewer.app")

    func testOnlyACopyInsideAnAppsHelpersIsCarried() {
        XCTAssertTrue(ViewerInstallPlace.isCarried(carried))
        XCTAssertTrue(ViewerInstallPlace.isCarried(URL(fileURLWithPath: "/QA/Other.app/Contents/Helpers/AgentsToZ Viewer.app")))
        XCTAssertFalse(ViewerInstallPlace.isCarried(URL(fileURLWithPath: "/Applications/AgentsToZ Viewer.app")))
        XCTAssertFalse(ViewerInstallPlace.isCarried(URL(fileURLWithPath: "/Users/me/Applications/AgentsToZ Viewer.app")))
        XCTAssertFalse(ViewerInstallPlace.isCarried(URL(fileURLWithPath: "/Users/me/Helpers/AgentsToZ Viewer.app")))
        XCTAssertFalse(ViewerInstallPlace.isCarried(URL(fileURLWithPath: "/Users/me/Contents/Applications/AgentsToZ Viewer.app")))
    }

    func testACarriedCopyHandsOverOnlyToASignedInstalledCopy() {
        let system = URL(fileURLWithPath: "/Applications/AgentsToZ Viewer.app"), user = home.appending(path: "Applications/AgentsToZ Viewer.app")
        XCTAssertEqual(ViewerInstallPlace.places(home: home), [system, user], "the order the main app looks in")
        XCTAssertEqual(ViewerInstallPlace.handOff(bundle: carried, home: home, exists: { $0 == user }, signed: { _ in true }), user)
        XCTAssertEqual(ViewerInstallPlace.handOff(bundle: carried, home: home, exists: { _ in true }, signed: { _ in true }), system)
        XCTAssertEqual(ViewerInstallPlace.handOff(bundle: carried, home: home, exists: { _ in true }, signed: { $0 == user }), user,
                       "an unsigned copy in one place does not stop the signed one in the other")
        XCTAssertNil(ViewerInstallPlace.handOff(bundle: carried, home: home, exists: { _ in false }, signed: { _ in true }),
                     "no installed copy yet: the carried copy runs as before")
        XCTAssertNil(ViewerInstallPlace.handOff(bundle: carried, home: home, exists: { _ in true }, signed: { _ in false }),
                     "an installed copy that fails the signature check is not the one Viewer")
        XCTAssertNil(ViewerInstallPlace.handOff(bundle: user, home: home, exists: { _ in true }, signed: { _ in XCTFail("the installed copy checks nothing"); return true }))
    }

    func testALinkedInstalledPlaceIsNotTrusted() throws {
        let scratch = FileManager.default.temporaryDirectory.appending(path: "viewer-install-place-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: scratch) }
        let elsewhere = scratch.appending(path: "Elsewhere.app"), applications = scratch.appending(path: "Applications")
        try FileManager.default.createDirectory(at: elsewhere, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: applications, withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: applications.appending(path: "AgentsToZ Viewer.app"), withDestinationURL: elsewhere)
        let exists: (URL) -> Bool = { $0.path.hasPrefix(scratch.path) && FileManager.default.fileExists(atPath: $0.path) }
        XCTAssertNil(ViewerInstallPlace.handOff(bundle: carried, home: scratch, exists: exists, signed: { _ in true }))
        try FileManager.default.removeItem(at: applications.appending(path: "AgentsToZ Viewer.app"))
        try FileManager.default.createDirectory(at: applications.appending(path: "AgentsToZ Viewer.app"), withIntermediateDirectories: true)
        XCTAssertEqual(ViewerInstallPlace.handOff(bundle: carried, home: scratch, exists: exists, signed: { _ in true })?.standardizedFileURL,
                       applications.appending(path: "AgentsToZ Viewer.app").standardizedFileURL)
        XCTAssertFalse(ViewerInstallPlace.isSigned(applications.appending(path: "AgentsToZ Viewer.app")), "an empty folder is no signed Viewer")
    }

    func testOneLineOneButtonOneNextStep() throws {
        let running = ViewerHandOffCopy.make(mainAppRunning: true), closed = ViewerHandOffCopy.make(mainAppRunning: false)
        XCTAssertEqual(running.line, "앱 안의 Viewer 사본이 열렸습니다 · 설치된 Viewer를 씁니다")
        XCTAssertEqual(running.action, "설치된 Viewer 열기")
        XCTAssertTrue(running.next.contains("설치된 Viewer를 엽니다"))
        XCTAssertEqual(closed.action, "이 사본 닫기")
        // The next step names the main app's button exactly as its panel spells it.
        let i18n = try String(contentsOf: repository().appending(path: "src/i18n.ts"), encoding: .utf8)
        XCTAssertTrue(i18n.contains("viewerOpen:'다른 Mac 화면 보기'"))
        XCTAssertTrue(closed.next.contains("「다른 Mac 화면 보기」"))
    }

    @MainActor func testTheWindowRendersOffscreenWithItsOneButton() throws {
        _ = NSApplication.shared
        let handOff = ViewerHandOffWindow(mainAppRunning: true)
        func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
        func find(_ id: String) throws -> NSView { try XCTUnwrap(all(try XCTUnwrap(handOff.window.contentView)).first { $0.identifier?.rawValue == id }) }
        XCTAssertEqual((try find("viewer-handoff-line") as? NSTextField)?.stringValue, ViewerHandOffCopy.line)
        XCTAssertEqual((try find("viewer-handoff-action") as? PresentationButton)?.title, "설치된 Viewer 열기")
        XCTAssertEqual(all(try XCTUnwrap(handOff.window.contentView)).filter { $0 is NSButton }.count, 1, "one button")
        XCTAssertFalse(handOff.window.isVisible)
    }

    /// The wiring: the carried copy's check runs before any account, list, key or session, and its window closing quits it.
    func testTheCarriedCopyStartsNothingElse() throws {
        let app = try String(contentsOf: viewerSources().appending(path: "ViewerApp.swift"), encoding: .utf8)
        let launch = try XCTUnwrap(app.range(of: "func applicationDidFinishLaunching("))
        let rest = String(app[launch.upperBound...])
        let check = try XCTUnwrap(rest.range(of: "if ViewerInstallPlace.current() != nil {"))
        for later in ["ViewerCommunityAccount()", "TargetListController(", "watchSessionGuards()", "watchRegistrationRequests()"] {
            XCTAssertLessThan(check.lowerBound, try XCTUnwrap(rest.range(of: later), later).lowerBound, later)
        }
        let early = String(rest[check.upperBound...].prefix(240))
        XCTAssertTrue(early.contains("window.show()") && early.contains("return"), "the hand-off window, then nothing else")
        XCTAssertTrue(app.contains("func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { handOff != nil }"))
        XCTAssertFalse(app.contains("private let community = ViewerCommunityAccount()"), "no account is made before the check")
        let place = try String(contentsOf: viewerSources().appending(path: "ViewerInstallPlace.swift"), encoding: .utf8)
        XCTAssertFalse(place.contains("NSWorkspace"), "the carried copy never opens another app itself")
        XCTAssertTrue(place.contains("ViewerUpdateCheck.requestUpdateAndQuit()"), "the main app's reopen request is the only hand-over")
        // Screen opens the installed Viewer under the same signature rule.
        let launcher = try String(contentsOf: repository().appending(path: "native/screen-control/Sources/ScreenHost/ScreenViewerLauncher.swift"), encoding: .utf8)
        XCTAssertTrue(launcher.contains("let rule=\"\(ViewerInstallPlace.requirement.replacingOccurrences(of: "\"", with: "\\\""))\""))
    }

    private func repository() -> URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
    }
    private func viewerSources() -> URL { repository().appending(path: "native/screen-control/Sources/AgentsToZViewer") }
}
#endif
