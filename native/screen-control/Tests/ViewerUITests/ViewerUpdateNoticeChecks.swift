#if os(macOS)
import AppKit
import XCTest
import ScreenControlCore
@testable import AgentsToZViewer

private final class NoTargets: ViewerTargetsBackend, @unchecked Sendable {
    func read() throws -> Data? { nil }
    func write(_ data: Data) throws { XCTFail("The update notice never writes a key or account") }
}

/// 2026-11-06: 1호 kept the 2320 Viewer under the 2366 app because the Viewer never said an update was waiting for it.
final class ViewerUpdateNoticeChecks: XCTestCase {
    func testOnlyANewerCarriedViewerIsAnnounced() {
        XCTAssertNil(ViewerUpdateNotice.make(own: "2366.0.0", carried: "2366.0.0"))
        XCTAssertNil(ViewerUpdateNotice.make(own: "2366.0.0", carried: "2320.0.0"), "an older main app never offers a downgrade")
        XCTAssertNil(ViewerUpdateNotice.make(own: nil, carried: "2366.0.0"))
        XCTAssertNil(ViewerUpdateNotice.make(own: "2320.0.0", carried: nil), "no running main app, nothing can install it")
        XCTAssertNil(ViewerUpdateNotice.make(own: "2320.0.0", carried: "2366.0.0-beta"))
        let notice = ViewerUpdateNotice.make(own: "2320.0.0", carried: "2366.0.0")
        XCTAssertEqual(notice?.line, "새 Viewer 2366 준비됨 · 지금 2320")
        XCTAssertTrue(notice?.next.contains(ViewerUpdateNotice.actionTitle) == true)
        XCTAssertTrue(notice?.next.contains("화면 연결은 끝납니다") == true)
    }

    func testVersionsCompareAsNumbers() {
        XCTAssertTrue(ViewerUpdateNotice.isNewer("10.0.0", than: "9.9.9"))
        XCTAssertTrue(ViewerUpdateNotice.isNewer("2366.0.1", than: "2366.0"))
        XCTAssertFalse(ViewerUpdateNotice.isNewer("2366", than: "2366.0.0"))
        for bad in ["", "1..2", "a.b", "1.2.3.4.5", "-1.0", " 1.0"] { XCTAssertFalse(ViewerUpdateNotice.isNewer(bad, than: "0")) }
    }

    @MainActor func testTheMainWindowShowsTheNoticeOnlyWhenThereIsOne() throws {
        _ = NSApplication.shared
        var notice: ViewerUpdateNotice? = nil
        let directory = try ViewerCommunityDirectory.decode(Data(#"{"schemaVersion":1,"generatedAt":1700000000000,"expiresAt":1700000090000,"inside":true,"devices":[]}"#.utf8),
                                                           now: Date(timeIntervalSince1970: 1_700_000_000))
        let controller = TargetListController(ledger: ViewerTargetsLedger(backend: NoTargets()), communityDirectory: { directory }, readUpdate: { notice })
        func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
        func find(_ id: String) throws -> NSView { try XCTUnwrap(all(try XCTUnwrap(controller.window.contentView)).first { $0.identifier?.rawValue == id }) }
        controller.refreshUpdateNotice()
        XCTAssertTrue(try find("viewer-update-line").superview?.isHidden == true)
        notice = ViewerUpdateNotice.make(own: "2320.0.0", carried: "2366.0.0")
        controller.refreshUpdateNotice()
        XCTAssertFalse(try find("viewer-update-line").superview?.isHidden ?? true)
        XCTAssertEqual((try find("viewer-update-line") as? NSTextField)?.stringValue, "새 Viewer 2366 준비됨 · 지금 2320")
        XCTAssertEqual((try find("viewer-update-action") as? PresentationButton)?.title, "업데이트하고 다시 열기")
        XCTAssertFalse(controller.window.isVisible)
    }

    func testTheRequestPathMatchesTheMainApp() throws {
        let rust = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../src-tauri/src/screen_helper.rs").standardized, encoding: .utf8)
        XCTAssertTrue(rust.contains("\"\(ViewerUpdateCheck.requestRelativePath)\""))
    }
}
#endif

#if os(macOS)
/// 2026-11-08: iPhone 17's request reached 3호 (a management Mac) but only the community sheet listed it, so the person
/// found nowhere to approve it. The Dock icon now counts them, and the main window says how many wait and opens the sheet.
final class ViewerRequestBannerChecks: XCTestCase {
    @MainActor func testTheMainWindowShowsWaitingRequestsOnlyWhenThereAreSome() throws {
        _ = NSApplication.shared
        var waiting: [CommunityRequestNotice] = []
        let directory = try ViewerCommunityDirectory.decode(Data(#"{"schemaVersion":1,"generatedAt":1700000000000,"expiresAt":1700000090000,"inside":true,"devices":[]}"#.utf8),
                                                           now: Date(timeIntervalSince1970: 1_700_000_000))
        let controller = TargetListController(ledger: ViewerTargetsLedger(backend: RequestBannerTargets()), communityDirectory: { directory },
                                              readUpdate: { nil }, readRequests: { waiting })
        func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
        func find(_ id: String) throws -> NSView { try XCTUnwrap(all(try XCTUnwrap(controller.window.contentView)).first { $0.identifier?.rawValue == id }) }
        controller.refreshRequestBanner()
        XCTAssertTrue(try find("viewer-request-line").superview?.isHidden == true)
        waiting = [CommunityRequestNotice(planId: "a", name: "iPhone")]
        controller.refreshRequestBanner()
        XCTAssertFalse(try find("viewer-request-line").superview?.isHidden ?? true)
        XCTAssertEqual((try find("viewer-request-line") as? NSTextField)?.stringValue, "승인할 기기 등록 요청 1건")
        XCTAssertEqual(NSApp.dockTile.badgeLabel, "1", "counted on the Dock icon while the window is closed")
        XCTAssertTrue((try find("viewer-request-next") as? NSTextField)?.stringValue.hasPrefix("iPhone · ") == true)
        // A presentation button: it opens the sheet and can never make the approval's HumanProof.
        XCTAssertEqual((try find("viewer-request-action") as? PresentationButton)?.title, CommunityApprovalGuide.bannerAction)
        waiting = []
        controller.refreshRequestBanner()
        XCTAssertTrue(try find("viewer-request-line").superview?.isHidden == true)
        XCTAssertNil(NSApp.dockTile.badgeLabel)
        XCTAssertFalse(controller.window.isVisible)
    }

    /// An account that is not a management Mac lists nothing, so no banner, badge or bounce.
    @MainActor func testANonManagementAccountHasNothingToAnnounce() {
        let account = ViewerCommunityAccount(unifiedStore: ViewerUnifiedStore(backend: EmptyUnifiedStoreBackend()))
        var announced: [CommunityRequestNotice] = []
        account.announceRequests = { announced += $0 }
        XCTAssertEqual(account.waitingRequests, [])
        account.noteWaitingRequests()
        XCTAssertEqual(announced, [])
    }
}

private final class RequestBannerTargets: ViewerTargetsBackend, @unchecked Sendable {
    func read() throws -> Data? { nil }
    func write(_ data: Data) throws { XCTFail("The request banner never writes a key or account") }
}
#endif
