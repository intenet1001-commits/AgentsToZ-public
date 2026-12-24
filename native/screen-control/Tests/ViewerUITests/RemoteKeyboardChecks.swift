#if os(macOS)
import AppKit
import XCTest
import ScreenControlCore
@testable import AgentsToZViewer

final class RemoteKeyboardChecks: XCTestCase {
    @MainActor
    func testPreparationAcceptsKoreanBeforeConnectionAndMovesItWithoutSending() throws {
        _ = NSApplication.shared
        var sent: [String] = []
        let preparation = RemoteKeyboardView(trustedDevice: false, draftOnly: true, makeButton: { title, _ in
            NSButton(title: title, target: nil, action: nil)
        }, sendText: { text, _ in sent.append(text); return true })
        let field = try XCTUnwrap(allViews(in: preparation).compactMap { $0 as? NSTextField }.first {
            $0.identifier?.rawValue == "viewer-remote-keyboard-compose"
        })
        XCTAssertTrue(field.isEnabled)
        XCTAssertFalse(try button("보내기", in: preparation).isEnabled)
        XCTAssertFalse(try button("⏎", in: preparation).isEnabled)
        field.stringValue = "정식 한글 확인"
        preparation.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: field))
        let connected = makeComposer(sendText: { text, _ in sent.append(text); return true })
        XCTAssertTrue(preparation.moveDraft(to: connected))
        XCTAssertTrue(field.stringValue.isEmpty)
        XCTAssertTrue(sent.isEmpty)
        connected.refresh(enabled: true)
        connected.setDirectKeys(true)
        XCTAssertFalse(try button("보내기", in: connected).isEnabled)
        connected.setDirectKeys(false)
        try button("보내기", in: connected).performClick(nil)
        XCTAssertEqual(sent, ["정식 한글 확인"])
    }

    @MainActor
    func testComposedTextIsKeptOnRefusalAndClearedAfterAdmission() throws {
        _ = NSApplication.shared
        var sent: [String] = []
        var admits = false
        let view = makeComposer(sendText: { text, _ in
            guard admits else { return false }
            sent.append(text)
            return true
        })
        let composer = try XCTUnwrap(allViews(in: view).compactMap { $0 as? NSTextField }.first {
            $0.identifier?.rawValue == "viewer-remote-keyboard-compose"
        })
        let send = try button("보내기", in: view)
        XCTAssertFalse(send.isEnabled)
        view.refresh(enabled: true)
        composer.stringValue = "정식 한글 확인"
        view.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: composer))
        send.performClick(nil)
        XCTAssertEqual(composer.stringValue, "정식 한글 확인")
        XCTAssertTrue(sent.isEmpty)

        admits = true
        send.performClick(nil)
        XCTAssertEqual(sent, ["정식 한글 확인"])
        XCTAssertTrue(composer.stringValue.isEmpty)
        XCTAssertFalse(send.isEnabled)
        XCTAssertFalse(allViews(in: view).compactMap { $0 as? NSButton }.contains { $0.title == "A" })
    }

    @MainActor
    func testCompactComposerGivesTheTextFieldMostOfTheRow() throws {
        _ = NSApplication.shared
        let view = makeComposer()
        view.frame = NSRect(x: 0, y: 0, width: 610, height: 150)
        view.layoutSubtreeIfNeeded()
        let field = try XCTUnwrap(allViews(in: view).first { $0.identifier?.rawValue == "viewer-remote-keyboard-compose" })
        let send = try button("보내기", in: view)
        let textRect = field.convert(field.bounds, to: view)
        let sendRect = send.convert(send.bounds, to: view)
        XCTAssertGreaterThan(textRect.width, 440)
        XCTAssertLessThanOrEqual(textRect.maxX, sendRect.minX)
        XCTAssertLessThanOrEqual(sendRect.maxX, view.bounds.maxX)
    }

    @MainActor
    func testSpecialKeyConsumesTheSelectedModifierOnceAndRespectsInputHold() throws {
        _ = NSApplication.shared
        var keys: [(UInt16, KeyModifiers)] = []
        let view = makeComposer(sendKey: { code, modifiers, _ in keys.append((code, modifiers)); return true })
        let command = try button("⌘", in: view)
        let tab = try button("⇥", in: view)
        XCTAssertFalse(tab.isEnabled)
        view.refresh(enabled: true)
        command.performClick(nil)
        XCTAssertEqual(command.state, .on)
        tab.performClick(nil)
        tab.performClick(nil)
        XCTAssertEqual(keys.map { $0.0 }, [0x30, 0x30])
        XCTAssertEqual(keys.map { $0.1 }, [.command, []])
        command.performClick(nil)
        view.refresh(enabled: false)
        XCTAssertEqual(command.state, .off)
        XCTAssertFalse(tab.isEnabled)
    }

    @MainActor
    func testInputHoldLetsThePersonKeepComposingAndRequiresExplicitSendAfterRelease() throws {
        _ = NSApplication.shared
        var sent: [String] = []
        let view = makeComposer(sendText: { text, _ in sent.append(text); return true })
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 520, height: 180), styleMask: .titled,
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = view
        defer { window.close() }
        view.refresh(enabled: true)
        view.focusComposer()
        let composer = try XCTUnwrap(allViews(in: view).compactMap { $0 as? NSTextField }.first {
            $0.identifier?.rawValue == "viewer-remote-keyboard-compose"
        })
        let editor = try XCTUnwrap(composer.currentEditor() as? NSTextView)
        editor.string = "한글 입력 확인"
        view.refresh(enabled: false, unavailableMessage: "보류 해제 후 ‘보내기’를 누르세요.")
        XCTAssertTrue(composer.isEnabled)
        XCTAssertTrue(composer.currentEditor() === editor)
        XCTAssertEqual(editor.string, "한글 입력 확인")
        editor.string += " 중"
        view.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: composer))
        let notice = try XCTUnwrap(allViews(in: view).compactMap { $0 as? NSTextField }.first {
            $0.identifier?.rawValue == "viewer-remote-keyboard-status"
        })
        XCTAssertEqual(notice.stringValue, "보류 해제 후 ‘보내기’를 누르세요.")
        let send = try button("보내기", in: view)
        XCTAssertFalse(send.isEnabled)
        XCTAssertFalse(view.setDirectKeys(true))
        view.refresh(enabled: true)
        XCTAssertTrue(send.isEnabled)
        XCTAssertTrue(sent.isEmpty)
        send.performClick(nil)
        XCTAssertEqual(sent, ["한글 입력 확인 중"])
    }

    @MainActor
    func testHoldRecoveryNamesTheReceivingMacAndKeepsRegistrationControlsOut() throws {
        _ = NSApplication.shared
        let sheet = ViewerInputRecoverySheet(account: ViewerCommunityAccount(authority: nil),
                                             targetEnrollmentID: "target-enrollment", targetName: "받는 Mac") { true }
        defer { sheet.window.close() }
        let view = try XCTUnwrap(sheet.window.contentView)
        view.layoutSubtreeIfNeeded()
        let guide = try XCTUnwrap(allViews(in: view).compactMap { $0 as? NSTextField }.first {
            $0.identifier?.rawValue == "viewer-input-recovery-guide"
        })
        XCTAssertTrue(guide.stringValue.contains("받는 Mac의 AgentsToZ Screen"))
        XCTAssertTrue(guide.stringValue.contains("입력 보류 · 계정 소유자 확인…"))
        XCTAssertGreaterThanOrEqual(guide.frame.height, guide.fittingSize.height)
        XCTAssertFalse(allViews(in: view).contains { $0.identifier?.rawValue == "community-registration-feedback" })
        XCTAssertTrue(try button("닫기", in: view).isEnabled)
    }

    @MainActor
    func testKeyboardStateButtonsFollowObservedStateAndInputPermission() throws {
        _ = NSApplication.shared
        var actions: [ScreenKeyboardAction] = []
        let view = makeComposer(changeKeyboard: { action, _ in actions.append(action) })
        view.refresh(enabled: true)
        XCTAssertFalse(try button("한/영", in: view).isEnabled)
        let observed = ScreenKeyboardState(language: .korean, capsLock: true, canSelectLatin: true, canSelectKorean: true)
        view.refresh(enabled: true, keyboardState: observed)
        try button("한/영 · Mac 한글", in: view).performClick(nil)
        try button("Caps Lock 켜짐", in: view).performClick(nil)
        XCTAssertEqual(actions, [.latin, .capsOff])

        view.refresh(enabled: false, keyboardState: observed)
        XCTAssertFalse(try button("한/영 · Mac 한글", in: view).isEnabled)
        XCTAssertFalse(try button("Caps Lock 켜짐", in: view).isEnabled)
    }

    @MainActor
    private func makeComposer(sendText: @escaping (String, HumanProof?) -> Bool = { _, _ in false },
                              changeKeyboard: @escaping (ScreenKeyboardAction, HumanProof?) -> Void = { _, _ in },
                              sendKey: @escaping (UInt16, KeyModifiers, HumanProof?) -> Bool = { _, _, _ in false }) -> RemoteKeyboardView {
        RemoteKeyboardView(trustedDevice: true, makeButton: { title, action in PresentationButton(title: title) { action(nil) } },
                           sendText: sendText, changeKeyboard: changeKeyboard, sendKey: sendKey)
    }

    @MainActor
    private func button(_ title: String, in view: NSView) throws -> NSButton {
        try XCTUnwrap(allViews(in: view).compactMap { $0 as? NSButton }.first { $0.title == title })
    }

    @MainActor
    private func allViews(in view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { allViews(in: $0) }
    }
}
#endif
