#if os(macOS)
import AppKit
import ScreenControlCore

/// A local input field for composing text before sending it to the connected Mac.
@MainActor
final class RemoteKeyboardView: ViewerFullWidthColumn, NSTextFieldDelegate {
    typealias MakeButton = (String, @escaping (HumanProof?) -> Void) -> NSButton

    private let composer = NSTextField()
    private let notice = NSTextField(wrappingLabelWithString: "")
    private var sendButton: NSButton?
    private var languageButton: NSButton?
    private var capsButton: NSButton?
    private var modifierButtons: [(KeyModifiers, NSButton)] = []
    private var specialButtons: [NSButton] = []
    private var latchedModifiers: KeyModifiers = []
    private var keyboardState: ScreenKeyboardState?
    private var unavailableMessage: String?
    private var inputEnabled = true
    private var directKeys = false
    private var committedDraft = ""
    private let trustedDevice: Bool
    private let draftOnly: Bool
    private let sendText: (String, HumanProof?) -> Bool
    private let sendKey: (UInt16, KeyModifiers, HumanProof?) -> Bool

    // ANSI positions for an ASCII character used as a shortcut, matching the mobile keyboard bar.
    private static let shortcutKeyCodes: [Character: UInt16] = [
        "a": 0x00, "b": 0x0B, "c": 0x08, "d": 0x02, "e": 0x0E, "f": 0x03, "g": 0x05, "h": 0x04, "i": 0x22,
        "j": 0x26, "k": 0x28, "l": 0x25, "m": 0x2E, "n": 0x2D, "o": 0x1F, "p": 0x23, "q": 0x0C, "r": 0x0F,
        "s": 0x01, "t": 0x11, "u": 0x20, "v": 0x09, "w": 0x0D, "x": 0x07, "y": 0x10, "z": 0x06,
        "0": 0x1D, "1": 0x12, "2": 0x13, "3": 0x14, "4": 0x15, "5": 0x17, "6": 0x16, "7": 0x1A, "8": 0x1C, "9": 0x19,
    ]

    init(trustedDevice: Bool, draftOnly: Bool = false, makeButton: MakeButton, sendText: @escaping (String, HumanProof?) -> Bool,
         changeKeyboard: @escaping (ScreenKeyboardAction, HumanProof?) -> Void = { _, _ in },
         sendKey: @escaping (UInt16, KeyModifiers, HumanProof?) -> Bool = { _, _, _ in false }) {
        self.trustedDevice = trustedDevice
        self.draftOnly = draftOnly
        self.sendText = sendText
        self.sendKey = sendKey
        super.init(frame: .zero)
        identifier = NSUserInterfaceItemIdentifier("viewer-remote-keyboard")
        spacing = 10
        edgeInsets = draftOnly ? NSEdgeInsets(top: 2, left: 0, bottom: 2, right: 0)
            : NSEdgeInsets(top: 14, left: 16, bottom: 12, right: 16)

        let heading = NSTextField(labelWithString: "원격 키보드")
        heading.font = .systemFont(ofSize: 13, weight: .semibold)
        heading.alignment = .left
        heading.isHidden = draftOnly
        addArrangedSubview(heading)

        composer.placeholderString = "보낼 내용을 입력하세요"
        composer.setAccessibilityLabel("원격 Mac 텍스트 입력")
        composer.identifier = NSUserInterfaceItemIdentifier("viewer-remote-keyboard-compose")
        composer.font = .systemFont(ofSize: 16)
        composer.delegate = self
        composer.heightAnchor.constraint(greaterThanOrEqualToConstant: 36).isActive = true
        composer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        composer.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let send = makeButton("보내기") { [weak self] proof in self?.submitText(proof) }
        send.identifier = NSUserInterfaceItemIdentifier("viewer-remote-keyboard-send")
        send.bezelColor = .controlAccentColor
        send.controlSize = .large
        send.setContentHuggingPriority(.required, for: .horizontal)
        send.setContentCompressionResistancePriority(.required, for: .horizontal)
        sendButton = send
        let composeRow = NSStackView(views: [composer, send])
        composeRow.alignment = .centerY
        composeRow.distribution = .fill
        composeRow.spacing = 10
        addArrangedSubview(composeRow)
        composeRow.widthAnchor.constraint(equalTo: widthAnchor, constant: -(edgeInsets.left + edgeInsets.right)).isActive = true

        let language = makeButton("한/영") { [weak self] proof in
            guard let self, let state = self.keyboardState, self.inputEnabled, state.canSelectLatin, state.canSelectKorean else { return }
            changeKeyboard(state.language == .korean ? .latin : .korean, proof)
        }
        languageButton = language
        let caps = makeButton("Caps Lock") { [weak self] proof in
            guard let self, let state = self.keyboardState, self.inputEnabled else { return }
            changeKeyboard(state.capsLock ? .capsOff : .capsOn, proof)
        }
        capsButton = caps
        let keyboardStateRow = NSStackView(views: [language, caps, NSView()])
        keyboardStateRow.spacing = 6
        addArrangedSubview(keyboardStateRow)

        let keys = NSStackView()
        keys.spacing = 4
        for (symbol, label, flag) in [("⌘", "Command", KeyModifiers.command), ("⌥", "Option", .option),
                                     ("⌃", "Control", .control), ("⇧", "Shift", .shift)] {
            let button = PresentationButton(title: symbol) { [weak self] in
                guard let self, self.inputEnabled else { return }
                self.latchedModifiers.formSymmetricDifference(flag)
                self.refreshSpecialKeys()
                self.refreshCompose()
            }
            button.setButtonType(.toggle)
            button.setAccessibilityLabel(label)
            modifierButtons.append((flag, button))
            keys.addArrangedSubview(button)
        }
        let specialKeys: [(String, String, UInt16)] = [
            ("⏎", "Return", 0x24), ("⌫", "Delete", 0x33), ("⇥", "Tab", 0x30), ("Esc", "Escape", 0x35),
            ("␣", "Space", 0x31), ("←", "왼쪽 화살표", 0x7B), ("↑", "위쪽 화살표", 0x7E),
            ("↓", "아래쪽 화살표", 0x7D), ("→", "오른쪽 화살표", 0x7C),
        ]
        for (symbol, label, code) in specialKeys {
            let button = makeButton(symbol) { [weak self] proof in
                guard let self, self.inputEnabled, (self.composer.currentEditor() as? NSTextView)?.hasMarkedText() != true else { return }
                guard self.sendKey(code, self.latchedModifiers, proof) else { return }
                self.latchedModifiers = []
                self.refreshSpecialKeys()
                self.refreshCompose()
            }
            button.setAccessibilityLabel(label)
            specialButtons.append(button)
            keys.addArrangedSubview(button)
        }
        addArrangedSubview(keys)

        notice.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        notice.identifier = NSUserInterfaceItemIdentifier("viewer-remote-keyboard-status")
        notice.textColor = .secondaryLabelColor
        notice.alignment = .left
        notice.isHidden = draftOnly
        addArrangedSubview(notice)
        refresh(enabled: false)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    /// The window's local monitor must leave composition and modifier keys in the field editor.
    var composingHere: Bool { composer.currentEditor() != nil }

    func focusComposer() {
        if composer.isEnabled, !isHidden { window?.makeFirstResponder(composer) }
    }

    @discardableResult
    func setDirectKeys(_ enabled: Bool) -> Bool {
        guard directKeys != enabled else { return true }
        guard !enabled || inputEnabled else { return false }
        if enabled, (composer.currentEditor() as? NSTextView)?.hasMarkedText() == true {
            notice.stringValue = "글자 조합을 완료한 뒤 키 전송 모드로 바꾸세요."
            return false
        }
        directKeys = enabled
        if enabled {
            rememberCommittedEdit()
            window?.makeFirstResponder(nil)
        }
        composer.isEnabled = !enabled
        if !enabled { focusComposer() }
        refreshCompose()
        return true
    }

    func refresh(enabled: Bool, keyboardState: ScreenKeyboardState? = nil, unavailableMessage: String? = nil) {
        guard enabled != inputEnabled || keyboardState != self.keyboardState || unavailableMessage != self.unavailableMessage else { return }
        self.keyboardState = keyboardState
        self.unavailableMessage = unavailableMessage
        if inputEnabled, !enabled { latchedModifiers = [] }
        inputEnabled = enabled
        languageButton?.isEnabled = enabled && keyboardState?.canSelectLatin == true && keyboardState?.canSelectKorean == true
        languageButton?.title = switch keyboardState?.language {
        case .korean?: "한/영 · Mac 한글"
        case .latin?: "한/영 · Mac 영문"
        default: "한/영"
        }
        capsButton?.isEnabled = enabled && keyboardState != nil
        capsButton?.title = keyboardState?.capsLock == true ? "Caps Lock 켜짐" : "Caps Lock"
        refreshSpecialKeys()
        refreshCompose()
    }

    private func refreshSpecialKeys() {
        for (flag, button) in modifierButtons {
            button.isEnabled = inputEnabled
            button.state = latchedModifiers.contains(flag) ? .on : .off
        }
        for button in specialButtons { button.isEnabled = inputEnabled }
    }

    func clear() {
        committedDraft = ""
        composer.currentEditor()?.string = ""
        composer.stringValue = ""
        latchedModifiers = []
        refreshSpecialKeys()
        refreshCompose()
    }

    /// Move only committed text. This never sends, and never overwrites a different draft already in the session.
    func moveDraft(to destination: RemoteKeyboardView) -> Bool {
        guard (composer.currentEditor() as? NSTextView)?.hasMarkedText() != true else { return false }
        rememberCommittedEdit()
        guard !committedDraft.isEmpty else { return true }
        guard destination.draft.isEmpty else { return false }
        destination.committedDraft = committedDraft
        destination.composer.currentEditor()?.string = committedDraft
        destination.composer.stringValue = committedDraft
        destination.refreshCompose()
        clear()
        return true
    }

    func controlTextDidChange(_ notification: Notification) {
        rememberCommittedEdit()
        if composer.currentEditor() == nil { committedDraft = composer.stringValue }
        refreshCompose()
    }

    private func rememberCommittedEdit() {
        if let editor = composer.currentEditor() as? NSTextView, !editor.hasMarkedText() {
            committedDraft = editor.string
        }
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
        guard command == #selector(NSResponder.insertNewline(_:)), !textView.hasMarkedText() else { return false }
        if draftOnly { return true }
        guard let event = NSApp.currentEvent, event.type == .keyDown, event.window === window else { return true }
        if trustedDevice {
            let origin = ViewerEvent.read(event)
            if ViewerInputRoute.trustedAccepts(sourcePid: origin.sourcePid, ownPid: ViewerEvent.ownPid, screenPid: ViewerEvent.screenPid()) {
                submitText(nil)
            }
        } else if case .human(let proof) = HumanActions.forwardProof(for: event) {
            submitText(proof)
        }
        return true
    }

    private var draft: String { composer.currentEditor()?.string ?? committedDraft }

    private func refreshCompose() {
        let text = draft
        let tooLong = text.utf8.count > InputCodec.maxTextBytes
        composer.placeholderString = latchedModifiers.isEmpty ? "보낼 내용을 입력하세요" : "조합할 영문 또는 숫자 한 글자"
        sendButton?.isEnabled = !draftOnly && inputEnabled && !directKeys && !text.isEmpty && !tooLong
        notice.stringValue = draftOnly ? "아래에서 입력을 보낼 Mac을 선택하세요. 연결한 뒤 ‘보내기’를 누르면 전송됩니다."
            : !inputEnabled ? (unavailableMessage ?? "원격 입력을 보낼 수 있는지 확인 중입니다. 글은 미리 작성할 수 있습니다.")
            : directKeys ? "이 창에 포커스가 있는 동안 누른 키를 상대 Mac에 보냅니다."
            : tooLong ? "한 번에 \(InputCodec.maxTextBytes)바이트까지 보낼 수 있습니다."
            : "원격 Mac에서 입력할 곳을 선택하세요. Return 또는 ‘보내기’로 전송합니다."
    }

    private func submitText(_ proof: HumanProof?) {
        guard !draftOnly, inputEnabled, !directKeys, !isHidden, !draft.isEmpty else { return }
        guard (composer.currentEditor() as? NSTextView)?.hasMarkedText() != true else {
            notice.stringValue = "글자 조합을 완료한 뒤 보내세요."
            return
        }
        let sent: Bool
        if latchedModifiers.isEmpty {
            sent = sendText(draft, proof)
        } else {
            let character = draft.lowercased()
            guard character.count == 1, let key = character.first, let code = Self.shortcutKeyCodes[key] else {
                notice.stringValue = "조합 키와 함께 보낼 영문·숫자 한 글자 또는 특수키를 선택하세요."
                return
            }
            sent = sendKey(code, latchedModifiers, proof)
        }
        if sent {
            clear()
        } else {
            notice.stringValue = "원격 입력 상태와 작성한 글자를 확인한 뒤 다시 보내세요."
        }
    }
}
#endif
