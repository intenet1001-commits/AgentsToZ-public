#if os(macOS)
import AppKit
import CryptoKit
import XCTest
import ScreenControlCore
@testable import AgentsToZViewer

/// Pure in-memory fixture; presentation checks never read an installed account or Keychain item.
final class EmptyUnifiedStoreBackend: ViewerTargetsBackend, @unchecked Sendable {
    func read() throws -> Data? { nil }
    func write(_ data: Data) throws { XCTFail("Rendering must not persist or create a device key") }
}
final class UnifiedEnrollmentChecks: XCTestCase {
    /// Revision 9 (2026-11-14): 「자세히」 starts with what 「모든 기능으로 등록 요청」 sends. Before, it started at screen view and
    /// control only, so a request sent from 「자세히」 left out 에이전트 통신·Teams·기기 신뢰 without saying so.
    func testDetailsStartWithEveryDesktopFeatureTheEntryRequestSends() throws {
        let initial = ViewerFeatureSelection()
        XCTAssertEqual(initial.capabilities, CommunityCapability.allCases)
        var all = ViewerFeatureSelection(); all.selectAll()
        XCTAssertEqual(initial, all, "the default and 「모든 기능으로 등록 요청」 are one set")
        XCTAssertEqual(try CommunityCapability.normalized(initial.capabilities, kind: .desktop), initial.capabilities)
        for capability in [CommunityCapability.desktopTrust, .ownerDelegation, .communicate, .teams, .agentSettings, .browser, .receiveView, .receiveControl] {
            XCTAssertTrue(initial.capabilities.contains(capability), "\(capability.rawValue) is in the default")
        }
        XCTAssertThrowsError(try CommunityCapability.normalized(initial.capabilities, kind: .mobile), "the desktop default never fits a phone plan")
        // A part is still chosen by unticking, and the dependency rules still hold from the full list.
        var part = ViewerFeatureSelection()
        part.set(.desktopTrust, selected: false)
        XCTAssertFalse(part.capabilities.contains(.desktopTrust)); XCTAssertFalse(part.capabilities.contains(.ownerDelegation))
        XCTAssertTrue(part.capabilities.contains(.teams))
    }
    @MainActor func testCancellingAnEditWithNoPlanReturnsToTheFullDefault() throws {
        let authority = try ScreenCommunityAuthority(origin: URL(string: "https://fixture.workers.dev")!, issuer: P256.Signing.PrivateKey().publicKey, profileID: UUID().uuidString.lowercased())
        let ui = ViewerUnifiedEnrollment(authority: authority, store: ViewerUnifiedStore(backend: EmptyUnifiedStoreBackend()))
        XCTAssertEqual(ui.selected, CommunityCapability.allCases)
        ui.set(.teams, selected: false); ui.set(.desktopTrust, selected: false)
        XCTAssertFalse(ui.selected.contains(.teams))
        ui.cancelSelectionChanges()
        XCTAssertEqual(ui.selected, CommunityCapability.allCases, "cancel never leaves a smaller list than the one first shown")
    }
    func testDependenciesFollowViewChoiceWithoutGrantingUnselectedFeatures() {
        var selection = ViewerFeatureSelection()
        // From a narrow choice (what an older registration may hold), adding a dependent feature grants nothing unselected.
        selection.restore([.screenView, .screenControl])
        selection.set(.screenView, selected: false)
        XCTAssertFalse(selection.capabilities.contains(.screenControl))
        selection.set(.receiveControl, selected: true)
        XCTAssertTrue(selection.capabilities.contains(.receiveView))
        XCTAssertFalse(selection.capabilities.contains(.teams))
        selection.selectAll()
        // Revision 5 (2026-11-07): the one entry request asks for everything, device trust and owner delegation included.
        XCTAssertEqual(selection.capabilities, CommunityCapability.allCases)
        XCTAssertNoThrow(try CommunityCapability.normalized(selection.capabilities, kind: .desktop))
        selection.set(.receiveView, selected: false)
        XCTAssertFalse(selection.capabilities.contains(.receiveControl))
    }
    func testStagedEnrollmentStopsPollingAtItsDeadline() {
        let receipt = ViewerPreparedEnrollment(planId: UUID().uuidString.lowercased(), communityId: UUID().uuidString.lowercased(), digest: "unused", expiresAt: 1_800_000_600_000)
        XCTAssertTrue(receipt.isCurrent(at: Date(timeIntervalSince1970: 1_800_000_599.999)))
        XCTAssertFalse(receipt.isCurrent(at: Date(timeIntervalSince1970: 1_800_000_600)))
    }
    @MainActor func testGrantMustMatchEverySelectedSubjectAndKey() throws {
        let issuer = P256.Signing.PrivateKey(), host = P256.Signing.PrivateKey(), bio = P256.Signing.PrivateKey(), operation = P256.Signing.PrivateKey()
        let profile = UUID().uuidString.lowercased(), device = UUID().uuidString.lowercased(), enrollment = UUID().uuidString.lowercased()
        let authority = try ScreenCommunityAuthority(origin: URL(string: "https://fixture.workers.dev")!, issuer: issuer.publicKey, profileID: profile)
        let plan = try CommunityAccessPlan(profileId: profile, deviceId: device, name: "Mac3", kind: .desktop,
            hostKey: host.publicKey.x963Representation, biometricKey: bio.publicKey.x963Representation,
            operationKey: operation.publicKey.x963Representation, capabilities: [.screenView])
        let issued = Date(timeIntervalSince1970: 1_800_000_000), at = Int64(issued.timeIntervalSince1970 * 1000)
        var body: [String: Any] = ["version": 1, "communityId": UUID().uuidString.lowercased(), "profileId": profile,
            "enrollmentId": enrollment, "deviceId": device, "deviceKind": "desktop", "name": "Mac3",
            "hostPublicKey": plan.hostKey, "publicKey": plan.operationKey, "biometricPublicKey": plan.biometricKey,
            "controlKey": NSNull(), "agentDeviceId": NSNull(), "capabilities": ["screen.view"], "revision": 1, "keyEpoch": 1, "issuedAt": at, "expiresAt": at + 90_000]
        func signed(_ object: [String: Any]) throws -> ScreenCommunityEnvelope {
            let bytes = try JSONSerialization.data(withJSONObject: [2, "authorization", UUID().uuidString.lowercased(), at, object])
            return ScreenCommunityEnvelope(payload: ScreenCommunityRequest.base64(bytes), signature: ScreenCommunityRequest.base64(try issuer.signature(for: Data("agentstoz.community-access.response/v2\0".utf8) + bytes).rawRepresentation))
        }
        let envelope = try signed(body)
        let reply = try CommunityAccessReply.verify(envelope, authority: authority, now: issued.addingTimeInterval(100))
        XCTAssertThrowsError(try reply.authorization(authority: authority, now: issued.addingTimeInterval(100)))
        let historical = try reply.authorization(authority: authority, now: issued)
        XCTAssertNoThrow(try ViewerUnifiedEnrollment.validate(historical, plan: plan, expectedEnrollment: enrollment))
        XCTAssertFalse(historical.isCurrent(at: issued.addingTimeInterval(100)))
        body["deviceId"] = UUID().uuidString.lowercased()
        let other = try CommunityAccessReply.verify(signed(body), authority: authority, now: issued).authorization(authority: authority, now: issued)
        XCTAssertThrowsError(try ViewerUnifiedEnrollment.validate(other, plan: plan))
        body["deviceId"] = device; body["capabilities"] = ["screen.view", "screen.control"]
        let escalated = try CommunityAccessReply.verify(signed(body), authority: authority, now: issued).authorization(authority: authority, now: issued)
        XCTAssertThrowsError(try ViewerUnifiedEnrollment.validate(escalated, plan: plan))
    }
    func testNativeOnlySelectionsPreserveTheActualMainCandidateIdentity() throws {
        let host = P256.Signing.PrivateKey(), bio = P256.Signing.PrivateKey(), operation = P256.Signing.PrivateKey(), control = P256.Signing.PrivateKey()
        let profile = UUID().uuidString.lowercased(), device = UUID().uuidString.lowercased(), portalDevice = UUID().uuidString.lowercased()
        for capability in [CommunityCapability.browser,.agentSettings,.communicate,.teams] {
            let plan = try CommunityAccessPlan(profileId:profile,deviceId:device,name:"Mac",kind:.desktop,
                hostKey:host.publicKey.x963Representation,biometricKey:bio.publicKey.x963Representation,
                operationKey:operation.publicKey.x963Representation,controlKey:control.publicKey.x963Representation,
                agentDeviceId:portalDevice,capabilities:[capability])
            XCTAssertEqual(plan.agentDeviceId,portalDevice)
            XCTAssertEqual(plan.controlKey,ScreenCommunityRequest.base64(control.publicKey.x963Representation))
            let decoded = try JSONDecoder().decode(CommunityAccessPlan.self,from:JSONEncoder().encode(plan))
            XCTAssertEqual(decoded.agentDeviceId,portalDevice); XCTAssertEqual(try plan.digest,try decoded.digest)
            XCTAssertEqual(plan.capabilities,[capability])
        }
    }
    @MainActor func testUnifiedSheetIsPresentationOnlyUntilActualOwnerApproval() throws {
        _ = NSApplication.shared
        let account = ViewerCommunityAccount(unifiedStore: ViewerUnifiedStore(backend: EmptyUnifiedStoreBackend())), sheet = ViewerCommunitySheet(account: ViewerCommunityAccount(unifiedStore: ViewerUnifiedStore(backend: EmptyUnifiedStoreBackend())))
        defer { sheet.close() }
        func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
        // Folded under 「자세히」 since 2026-11-06; opening it is presentation only.
        try XCTUnwrap(descendants(try XCTUnwrap(sheet.window.contentView)).compactMap { $0 as? PresentationButton }.first { $0.identifier?.rawValue == "community-details-toggle" }).performClick(nil)
        let views = descendants(try XCTUnwrap(sheet.window.contentView))
        XCTAssertTrue(views.contains { ($0 as? PresentationButton)?.title == "전체 선택" })
        let request = try XCTUnwrap(views.compactMap { $0 as? HumanButton }.first { $0.title == "선택한 기능 한 번에 등록 요청" })
        XCTAssertFalse(request.accessibilityPerformPress(), "outside input cannot start the protected enrollment")
        XCTAssertFalse(views.compactMap { $0 as? HumanButton }.contains { $0.title == "첫 관리 Mac으로 커뮤니티 만들기" },
                       "a new first community is a folded alternative")
        let advanced = try XCTUnwrap(views.compactMap { $0 as? PresentationButton }.first { $0.title == "고급 · 첫 커뮤니티 만들기" })
        advanced.performClick(nil)
        XCTAssertTrue(descendants(try XCTUnwrap(sheet.window.contentView)).compactMap { $0 as? HumanButton }
            .contains { $0.title == "첫 관리 Mac으로 커뮤니티 만들기" })
        XCTAssertEqual(views.compactMap { $0 as? PresentationButton }.filter { $0.title.hasPrefix("☐") || $0.title.hasPrefix("☑") }.count, CommunityCapability.allCases.count)
        XCTAssertFalse(sheet.window.isVisible)
        XCTAssertNil(account.unified?.authorization)
    }
    @MainActor func testStatusPollingPreservesFormObjectsTextAndComparisonUntilSemanticContextChanges() throws {
        _ = NSApplication.shared
        let body = ViewerCommunityStableBody()
        XCTAssertTrue(body.beginUpdate(key: "same-plan-same-role-same-revision"))
        let text = NSTextField(string: "아젠투지 3호 / 입력 중"), comparison = NSButton(checkboxWithTitle: "코드 확인", target: nil, action: nil)
        comparison.state = .on; body.addArrangedSubview(text); body.addArrangedSubview(comparison)
        for _ in 0..<10 { XCTAssertFalse(body.beginUpdate(key: "same-plan-same-role-same-revision")) }
        XCTAssertTrue(body.arrangedSubviews.first === text); XCTAssertTrue(body.arrangedSubviews.last === comparison)
        XCTAssertEqual(text.stringValue, "아젠투지 3호 / 입력 중"); XCTAssertEqual(comparison.state, .on)
        XCTAssertTrue(body.beginUpdate(key: "new-role-new-management-digest")); XCTAssertTrue(body.arrangedSubviews.isEmpty)
    }
    @MainActor func testApprovalQueueAndRefreshPrecedeFeatureSelectionWithoutStartingAnySession() throws {
        _ = NSApplication.shared
        let account = ViewerCommunityAccount(unifiedStore: ViewerUnifiedStore(backend: EmptyUnifiedStoreBackend()))
        let sheet = ViewerCommunitySheet(account: account); defer { sheet.close() }
        let content = try XCTUnwrap(sheet.window.contentView)
        func descendants(_ view:NSView)->[NSView] { [view]+view.subviews.flatMap(descendants) }
        try XCTUnwrap(descendants(content).compactMap { $0 as? PresentationButton }.first { $0.identifier?.rawValue == "community-details-toggle" }).performClick(nil)
        content.layoutSubtreeIfNeeded()
        let scroll = try XCTUnwrap(descendants(content).compactMap { $0 as? NSScrollView }.first)
        scroll.layoutSubtreeIfNeeded()
        let views=descendants(content)
        let queue=try XCTUnwrap(views.compactMap { $0 as? NSTextField }.first { $0.stringValue=="관리 역할·승인 요청" })
        let features=try XCTUnwrap(views.compactMap { $0 as? NSTextField }.first { $0.stringValue=="이 기기에서 사용할 기능" })
        // The queue still comes before the form; an unregistered Mac has no queue to show (2026-11-06).
        let root=try XCTUnwrap(queue.superview?.superview as? NSStackView)
        let queueIndex=try XCTUnwrap(root.arrangedSubviews.firstIndex { queue.isDescendant(of: $0) }),formIndex=try XCTUnwrap(root.arrangedSubviews.firstIndex { features.isDescendant(of: $0) })
        XCTAssertLessThan(queueIndex,formIndex)
        XCTAssertTrue(queue.isHiddenOrHasHiddenAncestor); XCTAssertFalse(features.isHiddenOrHasHiddenAncestor)
        XCTAssertTrue(views.contains { ($0 as? PresentationButton)?.title=="등록 상태 새로 고침" })
        XCTAssertFalse(sheet.window.isVisible);XCTAssertNil(account.unified?.authorization)
        XCTAssertEqual(CommunityManagementChoice.allCases.first,.unchanged)
    }

}
#endif
