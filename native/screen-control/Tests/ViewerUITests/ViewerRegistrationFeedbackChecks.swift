#if os(macOS)
import AppKit
import XCTest
import ScreenControlCore
@testable import AgentsToZViewer

private final class OwnerChoiceMemoryBackend: ViewerTargetsBackend, @unchecked Sendable {
    func read() throws -> Data? { nil }
    func write(_ data: Data) throws { XCTFail("Presentation must never write a key/account") }
}

/// Only presentation objects, memory stores, and deferred software observations. No native account or key calls.
@MainActor
final class ViewerRegistrationFeedbackChecks: XCTestCase {
    func testExplicitOwnerChoiceDisplaysItsPolicyAndDisablesFirstAdministratorWithoutAuthenticating() throws {
        let account = ViewerCommunityAccount(unifiedStore: ViewerUnifiedStore(backend: OwnerChoiceMemoryBackend()))
        let sheet = ViewerCommunitySheet(account: account); defer { sheet.close() }
        account.selectRegistrationKeyPolicy(.macOSOwnerPresence)
        func descendants(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(descendants) }
        try XCTUnwrap(descendants(try XCTUnwrap(sheet.window.contentView)).compactMap { $0 as? PresentationButton }.first { $0.identifier?.rawValue == "community-details-toggle" }).performClick(nil)
        var views = descendants(try XCTUnwrap(sheet.window.contentView))
        XCTAssertTrue(views.compactMap { $0 as? NSTextField }.contains { $0.stringValue.contains("macOS 소유자 인증(암호 허용)") })
        let expand = try XCTUnwrap(views.compactMap { $0 as? PresentationButton }.first { $0.title == "고급 · 첫 커뮤니티 만들기" })
        expand.performClick(nil)
        views = descendants(try XCTUnwrap(sheet.window.contentView))
        let bootstrap = try XCTUnwrap(views.compactMap { $0 as? HumanButton }.first { $0.title == "첫 관리 Mac으로 커뮤니티 만들기" })
        XCTAssertFalse(bootstrap.isEnabled); XCTAssertFalse(account.canPerformBiometricApproval)
        XCTAssertFalse(sheet.window.isVisible)
    }
    func testAuthenticationHelpOnlyOpensTheFixedSettingsDestinationAndDoesNotDiagnoseAvailability() {
        _ = NSApplication.shared
        var opened: [URL] = []
        let controls = ViewerCommunitySheet.authenticationHelpControls(open: { opened.append($0) })
        XCTAssertEqual(controls.1.title, "현재 Mac 인증 설정 열기")
        XCTAssertTrue(controls.0.stringValue.contains("직접 확인"))
        XCTAssertFalse(controls.0.stringValue.contains("미등록"))
        XCTAssertTrue(opened.isEmpty)
        controls.1.performClick(nil)
        XCTAssertEqual(opened.map(\.absoluteString), ["x-apple.systempreferences:com.apple.Touch-ID-Settings.extension"])
    }
    func testFirstCommunityAlternativeIsFoldedAndExpandingDoesNotAuthenticate() {
        var authenticated = 0
        let create = HumanButton(title: "첫 관리 Mac으로 커뮤니티 만들기") { _ in authenticated += 1 }
        let advanced = ViewerCommunityAdvancedSetup(create: create)
        let toggle = advanced.arrangedSubviews.compactMap { $0 as? PresentationButton }.first!
        XCTAssertNil(create.superview)
        toggle.performClick(nil); XCTAssertTrue(create.superview === advanced)
        toggle.performClick(nil); XCTAssertNil(create.superview)
        XCTAssertEqual(authenticated, 0)
    }
    func testNoLocalAccountIsAnExplicitReadResultAndPreservesTheLabelledPriorFailure() async {
        let feedback = ViewerRegistrationFeedback()
        let failure = ViewerCommunityAccount.describe(CommunityBiometricPreparationError(stage: .protectedKeyCreate,
            underlying: NSError(domain: "com.apple.LocalAuthentication", code: -1000)))
        let attempt = feedback.beginAttempt(); feedback.finishAttempt(attempt, failure: failure)
        var reads = 0, messages: [String] = []
        await feedback.refresh(observe: { reads += 1; return .noLocalAccount }, present: { messages.append($0) })
        XCTAssertEqual(reads, 1); XCTAssertFalse(feedback.isRefreshing)
        XCTAssertEqual(messages.first, "등록 상태를 조회하는 중…")
        XCTAssertEqual(messages.last, ViewerRegistrationFeedback.Observation.noLocalAccount.message)
        XCTAssertEqual(feedback.previousAttemptFailure, failure)
        let displayed = ViewerCommunitySheet.feedbackText(message: messages.last!, previousAttemptFailure: feedback.previousAttemptFailure, registration: "")
        XCTAssertTrue(displayed.hasPrefix("이 Mac에 조회할 로컬 등록 요청이 없습니다"))
        XCTAssertTrue(displayed.contains("이전 등록 시도 결과:")); XCTAssertTrue(displayed.contains("protectedKeyCreate"))
        XCTAssertTrue(displayed.contains("이번 동작의 새 등록 요청은 보내지 않았습니다"))
    }
    func testProgressPrecedesTheAwaitAndAnOlderRefreshCannotOverwriteANewerFailure() async {
        let feedback = ViewerRegistrationFeedback(), entered = AsyncStream<Void>.makeStream()
        var continuation: CheckedContinuation<ViewerRegistrationFeedback.Observation, Never>?
        var messages: [String] = []
        let task = Task { await feedback.refresh(observe: {
            await withCheckedContinuation { continuation = $0; entered.continuation.yield(()) }
        }, present: { messages.append($0) }) }
        var iterator = entered.stream.makeAsyncIterator(); _ = await iterator.next()
        XCTAssertTrue(feedback.isRefreshing); XCTAssertEqual(messages, ["등록 상태를 조회하는 중…"])
        let oldPoll = feedback.token, attempt = feedback.beginAttempt()
        let latest = "새 등록 시도 실패 · 이번 요청은 보내지 않았습니다"
        feedback.finishAttempt(attempt, failure: latest); messages.append(latest)
        XCTAssertFalse(feedback.isCurrent(oldPoll))
        continuation?.resume(returning: .updated("이전 조회의 준비 완료 문구")); await task.value
        XCTAssertEqual(messages.last, latest); XCTAssertEqual(messages.count, 2)
        await feedback.refresh(observe: { .noLocalAccount }, present: { messages.append($0) })
        XCTAssertEqual(feedback.previousAttemptFailure, latest)
    }
    func testRepeatedRefreshDoesNotStartAnotherReadAndLateFailureCannotReplaceRecovery() async {
        let feedback = ViewerRegistrationFeedback(), entered = AsyncStream<Void>.makeStream()
        var continuation: CheckedContinuation<ViewerRegistrationFeedback.Observation, Never>?
        var reads = 0, messages: [String] = []
        let old = Task { await feedback.refresh(observe: {
            reads += 1
            return await withCheckedContinuation { continuation = $0; entered.continuation.yield(()) }
        }, present: { messages.append($0) }) }
        var iterator = entered.stream.makeAsyncIterator(); _ = await iterator.next()
        await feedback.refresh(observe: { reads += 1; return .noLocalAccount }, present: { messages.append($0) })
        XCTAssertEqual(reads, 1)
        feedback.invalidateQuery()
        await feedback.refresh(observe: { reads += 1; return .updated("현재 등록 상태 확인 완료") }, present: { messages.append($0) })
        continuation?.resume(returning: .failed("오래된 조회 오류")); await old.value
        XCTAssertEqual(reads, 2); XCTAssertEqual(messages.last, "현재 등록 상태 확인 완료")
        XCTAssertFalse(feedback.isRefreshing)
    }
    func testScrollingAndFeedbackUpdatesKeepStatusVisibleAndPreserveTheLiveForm() throws {
        _ = NSApplication.shared
        let account = ViewerCommunityAccount(unifiedStore: ViewerUnifiedStore(backend: EmptyUnifiedStoreBackend()))
        let sheet = ViewerCommunitySheet(account: account); defer { sheet.close() }
        func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
        let content = try XCTUnwrap(sheet.window.contentView)
        try XCTUnwrap(all(content).compactMap { $0 as? PresentationButton }.first { $0.identifier?.rawValue == "community-details-toggle" }).performClick(nil)
        content.layoutSubtreeIfNeeded()
        let scroll = try XCTUnwrap(all(content).compactMap { $0 as? NSScrollView }.first)
        let document = try XCTUnwrap(scroll.documentView)
        let field = try XCTUnwrap(all(content).compactMap { $0 as? NSTextField }.first { $0.identifier?.rawValue == "community-registration-feedback" })
        let name = try XCTUnwrap(all(content).compactMap { $0 as? NSTextField }.first { $0.placeholderString?.contains("아젠투지 3호") == true })
        let body = try XCTUnwrap(all(content).compactMap { $0 as? ViewerCommunityStableBody }.first { name.isDescendant(of: $0) })
        let controls = body.arrangedSubviews
        XCTAssertTrue(name.isEditable)
        name.stringValue = "아젠투지 1호 · 입력 유지"
        account.presentRegistrationStatus("등록 요청 준비 중…")
        let failure = ViewerCommunityAccount.describe(CommunityBiometricPreparationError(stage: .protectedKeyCreate,
            underlying: NSError(domain: "com.apple.LocalAuthentication", code: -1000)))
        account.presentRegistrationStatus(failure); content.layoutSubtreeIfNeeded()
        XCTAssertFalse(field.isDescendant(of: document)); XCTAssertTrue(field.stringValue.contains("-1000"))
        let before = field.convert(field.bounds, to: content)
        XCTAssertGreaterThan(before.width, 0); XCTAssertGreaterThan(before.height, 0)
        print("REGISTRATION_STATUS_RECT=\(before)")
        scroll.contentView.scroll(to: NSPoint(x: 0, y: max(0, document.bounds.height - scroll.contentView.bounds.height)))
        scroll.reflectScrolledClipView(scroll.contentView); content.layoutSubtreeIfNeeded()
        XCTAssertEqual(field.convert(field.bounds, to: content), before)
        XCTAssertTrue(content.bounds.contains(before)); XCTAssertFalse(field.isHiddenOrHasHiddenAncestor)
        XCTAssertEqual(name.stringValue, "아젠투지 1호 · 입력 유지")
        XCTAssertEqual(body.arrangedSubviews.count, controls.count)
        XCTAssertTrue(zip(body.arrangedSubviews, controls).allSatisfy { pair in pair.0 === pair.1 })
        XCTAssertFalse(sheet.window.isVisible); XCTAssertNil(account.unified?.authorization)
    }
}
#endif
