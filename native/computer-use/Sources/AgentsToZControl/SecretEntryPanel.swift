import AppKit
import Carbon.HIToolbox
import ComputerUseControlCore
import ComputerUseEngine
import Foundation

/// 「입력」: an NSButton whose action runs only for this Mac's own click on it. The action reads the mouse-up that ran it
/// (SecretEntryActuation.clickRefusal); an Accessibility press or a programmatic click never runs it.
final class SecretEntryEnterButton: NSButton {
    /// True only while this button handles its own mouse-down, so a press cannot reuse another click.
    private(set) var tracksOwnMouseDown = false
    var refused: () -> Void = {}
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        tracksOwnMouseDown = true
        defer { tracksOwnMouseDown = false }
        super.mouseDown(with: event)
    }
    override func accessibilityPerformPress() -> Bool { refused(); return false }
    override func performClick(_ sender: Any?) { refused() }
}

/// The password field of the window. Another process cannot set its value through Accessibility (the attempt empties it),
/// and it does not tell other Accessibility clients how many characters it holds: no value, count or selection. The field
/// editor AppKit puts in it while the person types is AppKit's own and may still report a length (a live-test question).
final class SecretEntryField: NSSecureTextField {
    var refusedChange: () -> Void = {}
    override func setAccessibilityValue(_ accessibilityValue: Any?) { refusedChange() }
    override func isAccessibilitySelectorAllowed(_ selector: Selector) -> Bool {
        selector == #selector(setAccessibilityValue(_:)) ? false : super.isAccessibilitySelectorAllowed(selector)
    }
    override func accessibilityValue() -> String? { "" }
    override func accessibilityNumberOfCharacters() -> Int { 0 }
    override func accessibilitySelectedText() -> String? { nil }
    override func accessibilitySelectedTextRange() -> NSRange { NSRange(location: 0, length: 0) }
    override func accessibilityVisibleCharacterRange() -> NSRange { NSRange(location: 0, length: 0) }
}

/// The person's secret entry window (ComputerUseControlCore/SecretEntry.swift; docs/design/secret-entry-window-2026-11-22.md).
///
/// Control's own always-on-top panel. It names the receiver Control read itself — the web page's origin, or the app's
/// code signer, never the app's own name — and below it, labelled as such, what the app says about itself (its name, its
/// window title) and what the AI said it needs it for; one password field and 「입력」·「취소」·「직접 하기」. It is a
/// nonactivating panel (S3), so the target app stays the active app while the person types here. Its note says what it
/// does not prevent: an AI that prepared that page or app beforehand can read the value there.
///
/// The person may be typing elsewhere when it appears: it takes the keyboard by itself only after two idle seconds
/// (SecretEntryFocus). Only then it drops keys for a second, restarted by every dropped key, and empties the field when a
/// character was dropped (SecretEntryKeyGuard); the person's own click into it drops nothing. 「입력」 counts only once it
/// has been on screen a second and the person typed or pasted into it. It takes this Mac's keyboard only: a key or click that another process
/// posted, or the engine's own, never reaches it, and 「입력」 runs only for the person's own click or Return. Paste is the
/// person's own ⌘V; a password manager's copy is then cleared from the pasteboard (SecretEntryClipboard). What the person
/// typed leaves the field once, as bytes, when 「입력」 is accepted; the field is emptied at the same moment and whenever the
/// window closes.
@MainActor
final class SecretEntryPanel: NSObject, NSWindowDelegate, NSTextFieldDelegate {
    enum Choice { case enter(SecretValue, submit: Bool), cancel, direct }

    private final class Window: NSPanel {
        /// Whether an event may reach the window's views (false: dropped here).
        var admit: (NSEvent) -> Bool = { _ in false }
        /// True only while an admitted event of the person is dispatched; a field change outside it is not theirs.
        private(set) var personDispatch = false
        override var canBecomeKey: Bool { true }
        override var canBecomeMain: Bool { false }
        override func sendEvent(_ event: NSEvent) {
            guard admit(event) else { return }
            personDispatch = true
            defer { personDispatch = false }
            super.sendEvent(event)
        }
        /// Runs `body` as part of the person's own event (their ⌘V or ⌘A, which this window performs itself).
        func asPerson(_ body: () -> Void) {
            personDispatch = true
            defer { personDispatch = false }
            body()
        }
    }

    private let window: Window
    private let field = SecretEntryField()
    private let enter = SecretEntryEnterButton()
    private let submitBox = NSButton(checkboxWithTitle: SecretEntryText.submitToggle, target: nil, action: nil)
    private let message = NSTextField(wrappingLabelWithString: "")
    private let keys: SecretEntryKeys
    private let choose: (Choice) -> Void
    private var chosen = false
    private var secureInputOn = false
    /// Uptime when it was put on screen, which keys it drops (only after it took the keyboard by itself), and how many
    /// keystrokes or pastes of the person went into what the field holds now.
    private var shownAt = Double.infinity
    private var keyGuard = SecretEntryKeyGuard()
    private var personInputs = 0

    init(destination: SecretEntryDestinationView, purpose: String, icon: NSImage?, keys: SecretEntryKeys,
         choose: @escaping (Choice) -> Void) {
        self.keys = keys
        self.choose = choose
        window = Window(contentRect: NSRect(x: 0, y: 0, width: 480, height: 280),
                        styleMask: [.titled, .closable, .nonactivatingPanel], backing: .buffered, defer: false)
        super.init()
        // Above other apps' floating panels, as the control bar (the level comes after isFloatingPanel, which resets it).
        window.isFloatingPanel = true
        window.level = .statusBar
        window.hidesOnDeactivate = false
        window.becomesKeyOnlyIfNeeded = false
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        window.title = SecretEntryText.title + " · AgentsToZ Control"
        window.delegate = self
        window.admit = { [weak self] event in self?.admit(event) ?? false }

        let iconView = NSImageView(image: icon ?? NSImage(systemSymbolName: "key.fill", accessibilityDescription: nil) ?? NSImage())
        iconView.imageScaling = .scaleProportionallyUpOrDown
        iconView.widthAnchor.constraint(equalToConstant: 40).isActive = true
        iconView.heightAnchor.constraint(equalToConstant: 40).isActive = true
        let heading = NSTextField(labelWithString: SecretEntryText.title + " · " + SecretEntryText.destinationLabel)
        heading.font = .boldSystemFont(ofSize: 13)
        heading.textColor = .secondaryLabelColor
        // The receiver, as Control read it: the web origin, or the app's signer (never the app's own name). The largest text.
        let receiver = NSTextField(wrappingLabelWithString: destination.receiver)
        receiver.font = .boldSystemFont(ofSize: 17)
        let header = NSStackView(views: [iconView, NSStackView(views: [heading, receiver])])
        (header.views.last as? NSStackView)?.orientation = .vertical
        (header.views.last as? NSStackView)?.alignment = .leading
        header.alignment = .centerY
        header.spacing = 12

        let signer = NSTextField(wrappingLabelWithString: SecretEntryText.signer(destination))
        let claim = NSTextField(wrappingLabelWithString: SecretEntryText.claim(destination) ?? "")
        claim.isHidden = SecretEntryText.claim(destination) == nil
        let reason = NSTextField(wrappingLabelWithString: SecretEntryText.purpose(purpose))
        for label in [claim, reason] { label.textColor = .secondaryLabelColor }
        // What Control sends and where the value goes, and what it does not prevent (a page or app the AI prepared).
        let note = NSTextField(wrappingLabelWithString: SecretEntryText.note(destination))
        let clipboard = NSTextField(wrappingLabelWithString: SecretEntryText.clipboard)
        clipboard.textColor = .secondaryLabelColor
        clipboard.font = .systemFont(ofSize: NSFont.smallSystemFontSize)

        field.placeholderString = SecretEntryText.fieldPlaceholder
        field.delegate = self
        field.refusedChange = { [weak self] in self?.refuseChange() }
        field.widthAnchor.constraint(equalToConstant: 432).isActive = true
        message.textColor = .systemRed
        message.isHidden = true
        submitBox.state = .off

        enter.title = SecretEntryText.enter
        enter.bezelStyle = .rounded
        enter.target = self
        enter.action = #selector(enterPressed)
        enter.refused = { [weak self] in self?.show(SecretEntryText.clickRefused) }
        let cancel = NSButton(title: SecretEntryText.cancel, target: self, action: #selector(cancelPressed))
        let direct = NSButton(title: SecretEntryText.direct, target: self, action: #selector(directPressed))
        let spacer = NSView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        let buttons = NSStackView(views: [direct, spacer, cancel, enter])
        buttons.widthAnchor.constraint(equalToConstant: 432).isActive = true

        let content = NSStackView(views: [header, signer, claim, reason, note, field, message, clipboard, submitBox, buttons])
        content.orientation = .vertical
        content.alignment = .leading
        content.spacing = 10
        content.edgeInsets = NSEdgeInsets(top: 18, left: 24, bottom: 18, right: 24)
        window.contentView = content
        window.setAccessibilityLabel("AgentsToZ Control 암호 입력 창")
    }

    /// In front of everything with the field ready, without making Control the active app. It takes the keyboard only
    /// when the person has not used any input device for two seconds; otherwise it waits for their click.
    func show() {
        window.center()
        shownAt = ProcessInfo.processInfo.systemUptime
        if SecretEntryFocus.takesKeyAtShow(idleSeconds: ComputerUseEngine.secondsSinceHumanInput()) {
            window.makeKeyAndOrderFront(nil)
        } else {
            window.orderFrontRegardless()
            show(SecretEntryText.clickToType)
        }
        window.makeFirstResponder(field)
    }
    /// Closes the window and empties the field; the window never comes back.
    func close() {
        chosen = true
        field.stringValue = ""
        endSecureInput()
        window.orderOut(nil)
    }

    // MARK: The person's input only

    private func admit(_ event: NSEvent) -> Bool {
        let input: Set<NSEvent.EventType> = [.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .leftMouseUp, .leftMouseDragged,
                                             .rightMouseDown, .rightMouseUp, .rightMouseDragged, .otherMouseDown, .otherMouseUp]
        guard input.contains(event.type) else { return true }
        guard !chosen, let cg = event.cgEvent,
              SecretEntryActuation.keyAccepted(sourcePid: cg.getIntegerValueField(.eventSourceUnixProcessID),
                                               userData: cg.getIntegerValueField(.eventSourceUserData),
                                               syntheticTag: ScopedSyntheticEvents.tag) else {
            if event.type == .keyDown || event.type == .leftMouseDown { show(SecretEntryText.notHardware) }
            return false
        }
        // The person's own click into the window: from now on their keys are for it.
        if event.type == .leftMouseDown { keyGuard.personClicked() }
        // Right after the window took the keyboard by itself, keys were meant for the window before it (SecretEntryKeyGuard).
        if [.keyDown, .keyUp, .flagsChanged].contains(event.type),
           !keyGuard.admits(eventTime: event.timestamp, isKeyDown: event.type == .keyDown) {
            if event.type == .keyDown { dropped(event) }
            return false
        }
        guard event.type == .keyDown else { return true }
        switch Int(event.keyCode) {
        case kVK_Return, kVK_ANSI_KeypadEnter:
            returnPressed(event, cg: cg); return false
        case kVK_Escape:
            finish(.cancel); return false
        default: break
        }
        let command = event.modifierFlags.intersection(.deviceIndependentFlagsMask).contains(.command)
        guard command else { personInputs += 1; return true }
        // The window performs the person's own paste and select-all itself (Control is not the active app, so no menu
        // does); every other shortcut is dropped. Nothing is ever copied out; the one pasteboard write is clearing a
        // password manager's copy once it is pasted here.
        switch event.charactersIgnoringModifiers?.lowercased() {
        case "v":
            if window.firstResponder !== field.currentEditor() { window.makeFirstResponder(field) }
            let board = NSPasteboard.general
            let atPaste = board.changeCount
            // What the pasteboard says about itself (its types, the nspasteboard.org source marker), never its contents.
            let manager = SecretEntryClipboard.fromPasswordManager(types: board.types?.map(\.rawValue) ?? [],
                                                                   source: board.string(forType: NSPasteboard.PasteboardType(SecretEntryClipboard.sourceType)))
            window.asPerson { field.currentEditor()?.paste(nil) }
            personInputs += 1
            // A password manager's copy leaves the pasteboard once it is in this window, unless something new was copied.
            DispatchQueue.main.async {
                if SecretEntryClipboard.shouldClear(changeCountAtPaste: atPaste, changeCountNow: board.changeCount, fromPasswordManager: manager) {
                    board.clearContents()
                }
            }
        case "a":
            window.asPerson { field.currentEditor()?.selectAll(nil) }
        default: break
        }
        return false
    }

    /// A dropped key press. A dropped character means the field cannot hold the whole value: it is emptied and the person
    /// types it again (never the end of a value, typed and submitted as if it were all of it).
    private func dropped(_ event: NSEvent) {
        let command = event.modifierFlags.intersection(.deviceIndependentFlagsMask).contains(.command)
        guard SecretEntryFocus.printable(characters: event.characters, command: command) else {
            if message.stringValue != SecretEntryText.droppedKeys || message.isHidden { show(SecretEntryText.tooSoon) }
            return
        }
        empty()
        show(SecretEntryText.droppedKeys)
    }
    /// Empties the field; the next 「입력」 needs the person's input again.
    private func empty() {
        field.stringValue = ""
        field.currentEditor()?.string = ""
        personInputs = 0
    }

    func controlTextDidChange(_ obj: Notification) {
        // A change that no admitted key, click or paste of the person made (Accessibility, another process) empties it.
        // The notice about dropped characters stays until 「입력」: the person must see that the start was not kept.
        if !window.personDispatch { refuseChange() } else if message.stringValue != SecretEntryText.droppedKeys { message.isHidden = true }
    }
    private func refuseChange() {
        empty()
        show(SecretEntryText.changedByOther)
    }

    private func returnPressed(_ event: NSEvent, cg: CGEvent) {
        let refusal = SecretEntryActuation.returnRefusal(isKeyDown: event.type == .keyDown, inPanel: event.window === window,
            repeated: event.isARepeat, ageSeconds: ProcessInfo.processInfo.systemUptime - event.timestamp,
            sourcePid: cg.getIntegerValueField(.eventSourceUnixProcessID), userData: cg.getIntegerValueField(.eventSourceUserData),
            syntheticTag: ScopedSyntheticEvents.tag)
        guard refusal == nil else { show(SecretEntryText.notHardware); return }
        guard enterCounts() else { return }
        take()
    }
    @objc private func enterPressed() {
        guard let event = NSApp.currentEvent, let cg = event.cgEvent else { show(SecretEntryText.clickRefused); return }
        let refusal = SecretEntryActuation.clickRefusal(isMouseUp: event.type == .leftMouseUp, inPanel: event.window === window,
            ownMouseDown: enter.tracksOwnMouseDown, inButton: enter.bounds.contains(enter.convert(event.locationInWindow, from: nil)),
            clickCount: event.clickCount, ageSeconds: ProcessInfo.processInfo.systemUptime - event.timestamp,
            sourcePid: cg.getIntegerValueField(.eventSourceUnixProcessID), userData: cg.getIntegerValueField(.eventSourceUserData),
            ownPid: Int64(ProcessInfo.processInfo.processIdentifier), syntheticTag: ScopedSyntheticEvents.tag)
        guard refusal == nil else { show(SecretEntryText.clickRefused); return }
        guard enterCounts() else { return }
        take()
    }
    /// 「입력」 counts once the window has been on screen a second, is not dropping keys, and took a keystroke or paste of the
    /// person into what the field holds.
    private func enterCounts() -> Bool {
        let now = ProcessInfo.processInfo.systemUptime
        guard SecretEntryFocus.enterRefusal(now: now, shownAt: shownAt, guarded: keyGuard.guarded(at: now),
                                            personInputs: personInputs) == nil else {
            show(SecretEntryText.enterNotYet); return false
        }
        return true
    }
    @objc private func cancelPressed() { finish(.cancel) }
    @objc private func directPressed() { finish(.direct) }
    func windowShouldClose(_ sender: NSWindow) -> Bool { finish(.cancel); return false }

    /// Takes what the person typed once, as bytes, and empties the field. A value that cannot be typed as key codes is
    /// wiped at once and the window stays, naming the kind of character only.
    private func take() {
        guard !chosen else { return }
        let value = SecretValue(bytes: Data(field.stringValue.utf8))
        empty()
        if let kind = keys.untypable(value) {
            value.wipe()
            show(SecretEntryText.untypable(kind))
            return
        }
        finish(.enter(value, submit: submitBox.state == .on))
    }
    private func finish(_ choice: Choice) {
        guard !chosen else { return }
        chosen = true
        field.stringValue = ""
        choose(choice)
    }
    private func show(_ text: String) {
        message.stringValue = text
        message.isHidden = false
    }

    // MARK: Secure Event Input while the field can take keys

    func windowDidBecomeKey(_ notification: Notification) {
        // By the person's own click (the admitted mouse-down being dispatched now), or by itself (show()).
        let click = window.personDispatch
            && NSApp.currentEvent.map { [.leftMouseDown, .rightMouseDown, .otherMouseDown].contains($0.type) } == true
        keyGuard.becameKey(at: ProcessInfo.processInfo.systemUptime, byPersonClick: click)
        if !secureInputOn { EnableSecureEventInput(); secureInputOn = true }
    }
    func windowDidResignKey(_ notification: Notification) { endSecureInput() }
    private func endSecureInput() {
        if secureInputOn { DisableSecureEventInput(); secureInputOn = false }
    }
}
