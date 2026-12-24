#if os(macOS)
import AppKit
import CryptoKit
import XCTest
import ScreenControlCore
@testable import AgentsToZViewer

private final class SummaryMemoryBackend: ViewerTargetsBackend, @unchecked Sendable {
    func read() throws -> Data? { nil }
    func write(_ data: Data) throws { XCTFail("Presentation must never write a key/account") }
}

/// The community sheet's first line (2026-11-06): one status, one next step, at most one action. 3호 showed 「등록 완료」 and six
/// 「등록됨」 rows while Control refused the registration, and its own request was a small grey button in the queue.
@MainActor
final class ViewerCommunitySummaryChecks: XCTestCase {
    private typealias Input = ViewerCommunitySummary.Input

    func testControlRefusalIsSaidAsOffWithOneWayBack() {
        let summary = ViewerCommunitySummary.make(Input(registered: true, needsControl: true, control: .refused))
        XCTAssertEqual(summary.line, "이 Mac · 커뮤니티 연결 꺼짐")
        XCTAssertFalse(summary.line.contains("등록 완료"))
        XCTAssertEqual(summary.action, .requestAgain); XCTAssertEqual(summary.actionTitle, "다시 켜기 요청")
        XCTAssertTrue(summary.next.contains("관리 기기에서 승인"))
    }

    func testAnUnreachableMainAppIsNotSentBackToTheApprovalLoop() {
        let summary = ViewerCommunitySummary.make(Input(registered: true, needsControl: true, control: .unreachable))
        XCTAssertEqual(summary.action, .none)
        XCTAssertTrue(summary.next.contains("AgentsToZ를 연 뒤"))
        XCTAssertEqual(ViewerControlInstall.failure(ScreenCommunitySocketError.unavailable), .unreachable)
        XCTAssertEqual(ViewerControlInstall.failure(ScreenCommunityError.service("CONTROL_INSTALL_NOT_READY")), .refused)
    }

    func testAManagementMacsOwnRequestIsTheOnePrimaryAction() {
        let own = ViewerCommunitySummary.make(Input(registered: true, waitingCode: "123-456", ownPendingPlanId: "plan-1",
                                                    needsControl: true, control: .refused, othersPending: 0))
        XCTAssertEqual(own.action, .reviewOwnRequest(planId: "plan-1")); XCTAssertEqual(own.actionTitle, "내 요청 검토·승인")
        XCTAssertTrue(own.line.contains("123-456")); XCTAssertTrue(own.next.contains("Touch ID"))
        let elsewhere = ViewerCommunitySummary.make(Input(registered: true, waitingCode: "123-456", needsControl: true))
        XCTAssertEqual(elsewhere.action, .none); XCTAssertTrue(elsewhere.next.contains("관리 기기"))
    }

    func testConnectedNamesTheOtherMacCountAndWhatToDoWhenItIsZero() {
        let none = ViewerCommunitySummary.make(Input(registered: true, needsControl: true, control: .installed, otherMacs: 0))
        XCTAssertEqual(none.line, "이 Mac · 커뮤니티 연결됨 · 연결할 다른 Mac 0대")
        XCTAssertTrue(none.next.contains("그 Mac의 Viewer에서 등록을 요청"))
        XCTAssertEqual(none.action, .none)
        let screenOnly = ViewerCommunitySummary.make(Input(registered: true, needsControl: false, control: .notAttempted, otherMacs: 2))
        XCTAssertEqual(screenOnly.line, "이 Mac · 커뮤니티 연결됨 · 연결할 다른 Mac 2대")
        let others = ViewerCommunitySummary.make(Input(registered: true, needsControl: true, control: .installed, othersPending: 2))
        XCTAssertTrue(others.next.hasSuffix("승인할 다른 기기 요청 2건이 아래에 있습니다."))
    }

    /// 2026-11-07, 1호: registered for the screen only — the sheet said 「연결됨」 while OPS refused. The one action asks for the rest.
    func testARegistrationMissingFeaturesHasOneRequestForTheRest() {
        let summary = ViewerCommunitySummary.make(Input(registered: true, needsControl: false, control: .notAttempted, otherMacs: 2,
                                                        missing: ["에이전트 통신", "기기 신뢰"]))
        XCTAssertEqual(summary.line, "이 Mac · 커뮤니티 연결됨 · 빠진 기능 2개")
        XCTAssertEqual(summary.action, .requestAll); XCTAssertEqual(summary.actionTitle, "모든 기능으로 등록 요청")
        XCTAssertTrue(summary.next.contains("에이전트 통신 · 기기 신뢰")); XCTAssertTrue(summary.next.contains("한 번 승인"))
        // A refused Control still says off first; nothing missing keeps the connected line.
        XCTAssertEqual(ViewerCommunitySummary.make(Input(registered: true, needsControl: true, control: .refused, missing: ["Teams"])).action, .requestAgain)
        XCTAssertEqual(ViewerCommunitySummary.make(Input(registered: true, needsControl: true, control: .installed, otherMacs: 1)).action, .none)
    }
    /// Revision 5 (2026-11-07): approval is one tap; no first-screen sentence asks the person to compare codes.
    func testNoSummaryAsksThePersonToCompareCodes() {
        for input in [Input(registered: false), Input(registered: false, waitingCode: "123-456"),
                      Input(registered: true, waitingCode: "123-456", ownPendingPlanId: "p")] {
            let summary = ViewerCommunitySummary.make(input)
            XCTAssertFalse(summary.next.contains("같은 코드인지")); XCTAssertFalse(summary.next.contains("같은 등록 코드인지"))
        }
    }

    func testEveryStateHasOneLineAndAtMostOneAction() {
        for control in [ViewerControlInstall.notAttempted, .installed, .unreachable, .refused] {
            for registered in [false, true] {
                for code in [nil, "111-222"] as [String?] {
                    let summary = ViewerCommunitySummary.make(Input(registered: registered, waitingCode: code, ownPendingPlanId: code == nil ? nil : "p",
                                                                    needsControl: true, control: control))
                    XCTAssertFalse(summary.line.contains("\n")); XCTAssertFalse(summary.line.isEmpty); XCTAssertFalse(summary.next.isEmpty)
                    XCTAssertTrue(summary.line.hasPrefix("이 Mac · "))
                }
            }
        }
    }

    /// 2026-11-06, 1호: the request button sat below the fold and the default selection left out 「에이전트 통신」.
    func testAnUnregisteredMacHasOneRequestForEveryFeature() {
        let summary = ViewerCommunitySummary.make(Input(registered: false))
        XCTAssertEqual(summary.line, "이 Mac · 아직 커뮤니티에 등록하지 않음")
        XCTAssertEqual(summary.action, .requestAll); XCTAssertEqual(summary.actionTitle, "모든 기능으로 등록 요청")
        XCTAssertTrue(summary.next.contains("에이전트 통신")); XCTAssertTrue(summary.next.contains("관리 기기"))
        let unsupported = ViewerCommunitySummary.make(Input(registered: false, supported: false))
        XCTAssertEqual(unsupported.action, .none); XCTAssertTrue(unsupported.line.hasPrefix("이 Mac · "))
        // A waiting request is not asked again from the summary.
        XCTAssertEqual(ViewerCommunitySummary.make(Input(registered: false, waitingCode: "123-456")).action, .none)
    }

    func testAnUnregisteredMacSeesTheSummaryWithTheFormFoldedUnderDetails() throws {
        let account = ViewerCommunityAccount(unifiedStore: ViewerUnifiedStore(backend: SummaryMemoryBackend()))
        let sheet = ViewerCommunitySheet(account: account); defer { sheet.close() }
        func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
        var views = descendants(try XCTUnwrap(sheet.window.contentView))
        let line = try XCTUnwrap(views.compactMap { $0 as? NSTextField }.first { $0.identifier?.rawValue == "community-summary-line" })
        XCTAssertEqual(line.stringValue, account.summary.line)
        XCTAssertFalse(line.stringValue.isEmpty)
        XCTAssertEqual(views.first { $0.identifier?.rawValue == "community-summary-action" } != nil, account.summary.action != .none)
        XCTAssertFalse(views.compactMap { $0 as? HumanButton }.contains { $0.title == "선택한 기능 한 번에 등록 요청" }, "the per-feature form is folded")
        XCTAssertFalse(views.contains { ($0 as? NSTextField)?.placeholderString?.contains("아젠투지 3호") == true && !$0.isHiddenOrHasHiddenAncestor })
        let toggle = try XCTUnwrap(views.compactMap { $0 as? PresentationButton }.first { $0.identifier?.rawValue == "community-details-toggle" })
        toggle.performClick(nil)
        views = descendants(try XCTUnwrap(sheet.window.contentView))
        XCTAssertTrue(views.compactMap { $0 as? HumanButton }.contains { $0.title == "선택한 기능 한 번에 등록 요청" })
        XCTAssertEqual(views.compactMap { $0 as? PresentationButton }.first { $0.identifier?.rawValue == "community-details-toggle" }?.title, "자세히 접기")
        XCTAssertFalse(sheet.window.isVisible)
    }
    /// 1호 (2026-11-06) carries the community configuration: the first screen is one line, one enabled 「모든 기능으로 등록 요청」 and one
    /// next sentence; the name, auth choice, delegation and per-feature list stay under 「자세히」. Drawing only, nothing is sent.
    func testAConfiguredUnregisteredMacShowsOneEnabledRequestForEveryFeature() throws {
        _ = NSApplication.shared
        let authority = try ScreenCommunityAuthority(origin: URL(string: "https://fixture.workers.dev")!, issuer: P256.Signing.PrivateKey().publicKey, profileID: UUID().uuidString.lowercased())
        let account = ViewerCommunityAccount(unifiedStore: ViewerUnifiedStore(backend: SummaryMemoryBackend()), authority: authority)
        XCTAssertTrue(account.supported)
        XCTAssertEqual(account.summary.action, .requestAll)
        let sheet = ViewerCommunitySheet(account: account); defer { sheet.close() }
        let content = try XCTUnwrap(sheet.window.contentView)
        func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
        let views = descendants(content)
        let action = try XCTUnwrap(views.compactMap { $0 as? HumanButton }.first { $0.identifier?.rawValue == "community-summary-action" })
        XCTAssertEqual(action.title, "모든 기능으로 등록 요청"); XCTAssertTrue(action.isEnabled); XCTAssertFalse(action.isHiddenOrHasHiddenAncestor)
        let visibleButtons = views.compactMap { $0 as? NSButton }.filter { !$0.isHiddenOrHasHiddenAncestor && $0.title.contains("등록 요청") }
        XCTAssertEqual(visibleButtons.map(\.title), ["모든 기능으로 등록 요청"], "one request button on the first screen")
        XCTAssertTrue(account.summary.next.contains("에이전트 통신"))
        let root = FileManager.default.temporaryDirectory.appending(path: "agentstoz-community-unregistered-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        sheet.window.appearance = NSAppearance(named: .aqua)
        content.layoutSubtreeIfNeeded()
        var rendered: Data?
        sheet.window.appearance?.performAsCurrentDrawingAppearance {
            content.wantsLayer = true; content.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
            if let bitmap = content.bitmapImageRepForCachingDisplay(in: content.bounds) { content.cacheDisplay(in: content.bounds, to: bitmap); rendered = bitmap.representation(using: .png, properties: [:]) }
        }
        try XCTUnwrap(rendered).write(to: root.appending(path: "community-unregistered-light.png"))
        print("COMMUNITY_UNREGISTERED_RENDER_DIR=\(root.path)")
        XCTAssertFalse(sheet.window.isVisible); XCTAssertNil(account.unified?.authorization)
    }
    /// Revision 9 (2026-11-14): opening 「자세히」 on a configured, unregistered Mac shows every feature ticked — the same list the
    /// summary button sends. Drawing only, nothing is sent or written.
    func testDetailsOpenWithEveryFeatureTickedLikeTheSummaryButton() throws {
        _ = NSApplication.shared
        let authority = try ScreenCommunityAuthority(origin: URL(string: "https://fixture.workers.dev")!, issuer: P256.Signing.PrivateKey().publicKey, profileID: UUID().uuidString.lowercased())
        let account = ViewerCommunityAccount(unifiedStore: ViewerUnifiedStore(backend: SummaryMemoryBackend()), authority: authority)
        XCTAssertEqual(account.summary.action, .requestAll)
        XCTAssertEqual(account.selectedCapabilities, CommunityCapability.allCases)
        let sheet = ViewerCommunitySheet(account: account); defer { sheet.close() }
        func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
        try XCTUnwrap(descendants(try XCTUnwrap(sheet.window.contentView)).compactMap { $0 as? PresentationButton }.first { $0.identifier?.rawValue == "community-details-toggle" }).performClick(nil)
        let toggles = descendants(try XCTUnwrap(sheet.window.contentView)).compactMap { $0 as? PresentationButton }.filter { $0.title.hasPrefix("☐") || $0.title.hasPrefix("☑") }
        XCTAssertEqual(toggles.map(\.title), CommunityCapability.allCases.map { "☑ \($0.title)" })
        XCTAssertTrue(toggles.allSatisfy { ($0.accessibilityValue() as? String) == "선택됨" })
        XCTAssertFalse(sheet.window.isVisible); XCTAssertNil(account.unified?.authorization)
    }
}
#endif
