#if os(macOS)
import AppKit
import AVFoundation
import ScreenControlCore
import UniformTypeIdentifiers

// The session window (docs/design/mac-to-mac-2026-11-01/DESIGN.md 5.1): B's picture in an AVSampleBufferDisplayLayer,
// a toolbar above it and a band below it, outside the picture, for what B said (SR-15) and what this Mac limits. The
// keeps legacy sessions out of other apps' screen capture. A trusted desktop session supports Computer Use capture.
// AgentsToZ Screen excludes Viewer windows independently to avoid recursion. Closing the window ends the session.
//
// While B's picture is on screen, this Mac's display does not dim or sleep from idleness (a ProcessInfo activity with
// `.idleDisplaySleepDisabled`), so watching without touching A does not end the session through A's display sleep or
// the lock that follows it (DESIGN 0절: a connection lasts until B's limit). A's lock, system sleep, a display put to
// sleep on purpose and a user switch still end it at once (ViewerApp.swift). Unattended, A stays awake at most until B's
// limit ends the session: 60 minutes from the start for view, 60 minutes without input for control. A hidden or
// minimised window holds nothing awake.

/// B's picture, decoded in hardware, letterboxed into the view.
@MainActor
final class VideoView: NSView {
    let displayLayer = AVSampleBufferDisplayLayer()
    private(set) var videoSize: CGSize?

    override init(frame: NSRect) {
        super.init(frame: frame)
        displayLayer.videoGravity = .resizeAspect
        displayLayer.backgroundColor = NSColor.black.cgColor
        wantsLayer = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    override func makeBackingLayer() -> CALayer { displayLayer }

    /// B's pointer in B's shape, drawn here while this Mac's pointer is over the picture (ScreenCursorShape.swift); nil is
    /// this Mac's arrow, with B's pointer in the picture.
    var macCursor: NSCursor? {
        didSet {
            guard macCursor !== oldValue else { return }
            guard let window else { return }
            window.invalidateCursorRects(for: self)
            // At once, not at the next move; the arrow only while the pointer is still over this view.
            if window.isKeyWindow, let shown = macCursor ?? (bounds.contains(convert(window.mouseLocationOutsideOfEventStream, from: nil))
                                                            ? NSCursor.arrow : nil) { shown.set() }
        }
    }
    /// This Mac's pointer left the view (the forwarder only sees it move while it is inside the window).
    var pointerLeft: () -> Void = {}

    override func resetCursorRects() {
        if let macCursor { addCursorRect(bounds, cursor: macCursor) }
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if trackingAreas.isEmpty {
            addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
                                           owner: self))
        }
    }

    override func mouseExited(with event: NSEvent) { pointerLeft() }

    // Files dropped on the picture go to B (ScreenFileTransfer.swift). Only file URLs from the drag itself are read: never
    // the general pasteboard, text or images (SR-17 stays closed for the clipboard).
    var acceptsFileDrops: () -> Bool = { false }
    var droppedFiles: ([URL]) -> Void = { _ in }

    func enableFileDrops() { registerForDraggedTypes([.fileURL]) }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        acceptsFileDrops() && !dropped(sender).isEmpty ? .copy : []
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let files = dropped(sender)
        guard acceptsFileDrops(), !files.isEmpty else { return false }
        droppedFiles(files)
        return true
    }

    private func dropped(_ sender: NSDraggingInfo) -> [URL] {
        (sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
    }

    /// Where the picture is drawn, in this view's coordinates.
    var videoRect: CGRect {
        guard let size = videoSize, size.width > 0, size.height > 0, bounds.width > 0, bounds.height > 0 else { return .zero }
        let scale = min(bounds.width / size.width, bounds.height / size.height)
        let width = size.width * scale, height = size.height * scale
        return CGRect(x: (bounds.width - width) / 2, y: (bounds.height - height) / 2, width: width, height: height)
    }

    /// Shows one picture; returns false when the layer failed and needs a keyframe to start again.
    func show(_ picture: ScreenPicture) -> Bool {
        if let format = CMSampleBufferGetFormatDescription(picture.sample) {
            let size = CMVideoFormatDescriptionGetDimensions(format)
            videoSize = CGSize(width: Int(size.width), height: Int(size.height))
        }
        let renderer = displayLayer.sampleBufferRenderer
        if renderer.status == .failed {
            renderer.flush()
            return false
        }
        renderer.enqueue(picture.sample)
        return true
    }

    @available(macOS 14.4, *)
    func captureDisplayedFrame() -> CGImage? {
        let renderer = displayLayer.sampleBufferRenderer
        guard !isHidden, !renderer.requiresFlushToResumeDecoding, renderer.status != .failed,
              let pixels = renderer.displayedPixelBuffer() else { return nil }
        return ViewerFrameCapture.snapshot(pixels)
    }
}

@MainActor
final class SessionWindowController: NSObject, NSWindowDelegate {
    let window: NSWindow
    let session: ViewerSession
    private let video = VideoView()
    private let remoteInputHint = NSStackView()
    private let band = NSTextField(wrappingLabelWithString: "")
    private let inputHoldBanner = NSStackView()
    private var inputRecoveryButton: NSButton?
    private let offerLabel = NSTextField(wrappingLabelWithString: "")
    private let entry = SecureEntryView()
    private var savedUnlockButton: NSButton?
    private var rememberButton: NSButton?
    private var forgetPasswordButton: NSButton?
    private let unlockNoteLabel = NSTextField(wrappingLabelWithString: "")
    private let entryNote = NSTextField(wrappingLabelWithString: "")
    private var systemScreenSharingButton: NSButton?
    private var offerRow = NSStackView()
    /// The entry's label, field and 「보내기」: shown together or not at all.
    private var entryControls = NSStackView()
    private var entryRow = NSStackView()
    private var keyboard: RemoteKeyboardView?
    private var keyboardToggle: NSButton?
    private var compactKeyboardToggle: NSButton?
    private var directKeysToggle: NSButton?
    private var openSentButton: PresentationButton?
    private var pullButton: PresentationButton?
    private var revealPulledButton: PresentationButton?
    private var shortcutBar: NSStackView?
    private var compactActions: NSStackView?
    private var shortcutToggle: NSButton?
    /// The link under the picture (ScreenLinkQuality.swift): one line, 「자세히」 for a few more, and 「다시 연결」 while B
    /// has stopped answering.
    private var linkRow: ViewerLinkRow?
    private var videoTargetToggle: NSButton?
    private var captureButton: NSButton?
    private var capturePanel: NSSavePanel?
    private var captureDisplay = 0
    private let captureStatus = NSTextField(wrappingLabelWithString: "")
    private var directKeys = false
    private var videoWindowFrame: NSRect?
    private var awake: NSObjectProtocol?
    private var occlusionObserver: NSObjectProtocol?
    private var inputButtons: [NSButton] = []
    private var pauseButton: NSButton?
    private var forwarder: InputForwarder?
    private var closing = false
    private var receivedPicture = false
    var firstPicture: () -> Void = {}
    /// The window closed or the session ended; the list takes over.
    var closed: (String) -> Void = { _ in }
    var showInputRecovery: (() -> Void)?
    var inputRecoveryChanged: (() -> Void)?
    /// 「다시 연결」: the list ends this session and opens a new one to the same Mac through its ordinary connect path, with
    /// the click's proof for a session that needs one (nil for device trust). Nil: not offered from this window.
    var reconnect: ((HumanProof?) -> Void)? { didSet { refreshLink() } }
    var chooseKeyboardTarget: (() -> Void)?

    init(session: ViewerSession) {
        self.session = session
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        super.init()
        window.title = "\(session.target.displayName) — AgentsToZ Viewer"
        window.isReleasedWhenClosed = false
        // One window per Mac (Revision 7): never merged into tabs, so each Mac's picture and its keyboard focus stay apart.
        window.tabbingMode = .disallowed
        window.sharingType = session.isTrustedDeviceSession ? .readOnly : .none
        // Hover reaches B too (the forwarder's `.mouseMoved`).
        window.acceptsMouseMovedEvents = true
        window.delegate = self
        window.contentView = makeContent()

        let forwarder = InputForwarder(window: window, video: video, session: session)
        forwarder.entryHasFocus = { [weak self] in
            guard let self else { return false }
            return self.capturePanel != nil || self.window.firstResponder === self.entry || self.keyboard?.composingHere == true
        }
        self.forwarder = forwarder
        entry.submit = { [weak self] proof in self?.sendEntry(proof) }
        entry.refused = { [weak self] _ in self?.showNotInFront() }

        session.changed = { [weak self] in self?.refresh() }
        session.linkChanged = { [weak self] in self?.refreshLink() }
        session.cursor = { [weak self] cursor in self?.video.macCursor = cursor }
        video.pointerLeft = { [weak session] in session?.pointer(overPicture: false) }
        session.picture = { [weak self] picture in
            guard let self else { return }
            let firstPicture = self.video.videoSize == nil
            if !self.video.show(picture) {
                self.session.requestKeyframe()
            } else if !self.receivedPicture {
                self.receivedPicture = true
                self.refresh()
                self.firstPicture()
            }
            if firstPicture { self.refreshRemoteInputHint() }
        }
        session.finished = { [weak self] text in
            guard let self else { return }
            self.wrapUp()
            self.window.delegate = nil
            if !self.closing { self.closing = true; self.window.close() }
            self.closed(text)
        }
        occlusionObserver = NotificationCenter.default.addObserver(forName: NSWindow.didChangeOcclusionStateNotification,
                                                                   object: window, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.followVisibility() }
        }
        refresh()
    }

    /// The first window is centred; each next one steps down and right from the last one open, so several Macs do not cover
    /// each other exactly. No frame autosave: a Mac's name is never written to preferences.
    func place(after previous: NSWindow?) {
        guard let previous, previous.isVisible else { window.center(); return }
        let frame = previous.frame
        window.setFrameTopLeftPoint(NSPoint(x: frame.minX + 28, y: frame.maxY - 28))
    }

    func show() {
        ViewerWindowPresentation.present(window)
        forwarder?.start()
        session.start()
        followVisibility()
    }

    /// Keeps this Mac's display from idle sleep while the picture is visible and the session runs; lets it go otherwise.
    private func followVisibility() {
        if !session.isOver, window.occlusionState.contains(.visible) {
            guard awake == nil else { return }
            awake = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleDisplaySleepDisabled],
                                                          reason: "AgentsToZ Viewer: B의 화면을 보는 중")
        } else if let awake {
            ProcessInfo.processInfo.endActivity(awake)
            self.awake = nil
        }
    }

    /// The session is over: nothing forwarded, the entry closed with Secure Event Input off, and A may sleep again.
    private func wrapUp() {
        forwarder?.stop()
        cancelCapture()
        window.makeFirstResponder(nil)
        entry.endEntry()
        keyboard?.clear()
        if let occlusionObserver { NotificationCenter.default.removeObserver(occlusionObserver) }
        occlusionObserver = nil
        if let awake { ProcessInfo.processInfo.endActivity(awake) }
        awake = nil
    }

    // MARK: Layout

    private func makeContent() -> NSView {
        // Which Mac this window's keys go to, at the leading edge, so typing into the wrong one of several is visible.
        let target = NSTextField(labelWithString: "입력 대상: \(session.target.displayName) · Mac")
        target.font = .boldSystemFont(ofSize: 13)
        target.identifier = NSUserInterfaceItemIdentifier("viewer-session-target")
        let toolbar = NSStackView(views: [target])
        let shortcuts = NSStackView(views: [
            inputButton("⌘Tab",trusted:.chord([0x30],.command)) { [weak self] proof in self?.session.sendChord([0x30], modifiers: .command, proof: proof) },
            inputButton("⌘Space",trusted:.chord([0x31],.command)) { [weak self] proof in self?.session.sendChord([0x31], modifiers: .command, proof: proof) },
            inputButton("Mission Control",trusted:.navigate(.missionControl)) { [weak self] proof in self?.session.navigate(.missionControl, proof: proof) },
            inputButton("◀ Spaces",trusted:.navigate(.previous)) { [weak self] proof in self?.session.navigate(.previous, proof: proof) },
            inputButton("Spaces ▶",trusted:.navigate(.next)) { [weak self] proof in self?.session.navigate(.next, proof: proof) },
        ])
        shortcuts.edgeInsets = NSEdgeInsets(top: 0, left: 12, bottom: 8, right: 12)
        let chooseTarget = PresentationButton(title: "다른 Mac 선택…") { [weak self] in self?.chooseKeyboardTarget?() }
        shortcuts.addView(chooseTarget, in: .trailing)
        videoTargetToggle = chooseTarget
        if #available(macOS 14.4, *) {
            let capture: NSButton
            if session.isTrustedDeviceSession {
                capture = PresentationButton(title: "화면 캡처…") { [weak self] in self?.saveScreenCapture() }
            } else {
                capture = HumanButton(title: "화면 캡처…") { [weak self] _ in self?.saveScreenCapture() }
            }
            capture.identifier = NSUserInterfaceItemIdentifier("viewer-screen-capture")
            capture.toolTip = "현재 원격 화면을 PNG 파일로 저장합니다."
            shortcuts.addView(capture, in: .trailing)
            captureButton = capture
        }
        if session.acceptsFiles {
            let sendFiles = PresentationButton(title: "파일 보내기…") { [weak self] in self?.chooseFilesToSend() }
            sendFiles.identifier = NSUserInterfaceItemIdentifier("viewer-send-files")
            sendFiles.toolTip = "\(ViewerFileText.dropHint) 상대 Mac의 \(ViewerFileText.folder) 폴더에 저장됩니다."
            shortcuts.addView(sendFiles, in: .trailing)
            let openSent = PresentationButton(title: ViewerFileText.openOnMac) { [weak self] in self?.session.openSentFilesOnMac() }
            openSent.identifier = NSUserInterfaceItemIdentifier("viewer-open-sent-files")
            openSent.toolTip = "방금 보낸 파일 하나는 상대 Mac에서 바로 열고, 여러 개면 Finder에서 보여 줍니다. 앱·스크립트는 열지 않고 보여 주기만 합니다."
            openSent.isHidden = true
            shortcuts.addView(openSent, in: .trailing)
            openSentButton = openSent
            // 가져오기: only where B agreed to it. The panel opens on B and is worked through the picture.
            if session.pullsFiles {
                let pull = PresentationButton(title: ViewerPullText.button) { [weak self] in self?.togglePull() }
                pull.identifier = NSUserInterfaceItemIdentifier("viewer-pull-files")
                pull.toolTip = ViewerPullText.help
                shortcuts.addView(pull, in: .trailing)
                pullButton = pull
            }
            video.acceptsFileDrops = { [weak self] in self?.session.acceptsFiles == true }
            video.droppedFiles = { [weak self] urls in self?.session.sendFiles(urls) }
            video.enableFileDrops()
        }
        shortcutBar = shortcuts
        let showShortcuts = PresentationButton(title: "단축키 보기") { [weak self] in self?.toggleKeyboardShortcuts() }
        showShortcuts.identifier = NSUserInterfaceItemIdentifier("viewer-compact-shortcuts")
        shortcutToggle = showShortcuts
        let chooseCompactTarget = PresentationButton(title: "다른 Mac 선택…") { [weak self] in self?.chooseKeyboardTarget?() }
        let minimizeKeyboard = PresentationButton(title: "입력창 접기") { [weak self] in self?.window.miniaturize(nil) }
        minimizeKeyboard.toolTip = "연결을 유지한 채 입력창을 접습니다. 키보드 버튼으로 다시 열 수 있습니다."
        let compactActions = NSStackView(views: [showShortcuts, chooseCompactTarget, minimizeKeyboard])
        compactActions.spacing = 8
        compactActions.edgeInsets = NSEdgeInsets(top: 0, left: 16, bottom: 8, right: 16)
        compactActions.isHidden = true
        self.compactActions = compactActions
        let pause:NSButton
        if session.isTrustedDeviceSession {
            pause=PresentationButton(title:"입력 일시 정지") { [weak self] in guard let self else { return };self.session.performTrusted(.pause(!self.session.pausedHere)) }
        } else { pause = HumanButton(title: "입력 일시 정지", guarded: { [weak self] in self?.session.pausedHere ?? true }) { [weak self] proof in
            guard let self else { return }
            self.session.setPausedHere(!self.session.pausedHere, proof: proof)
        } }
        pauseButton = pause
        let end:NSButton = session.isTrustedDeviceSession ? PresentationButton(title:"끊기") { [weak self] in self?.session.end(.here) } : HumanButton(title: "끊기", guarded: { false }) { [weak self] _ in self?.session.end(.here) }
        let keyboardButton = PresentationButton(title: "텍스트 입력") { [weak self] in self?.toggleKeyboard() }
        keyboardButton.identifier = NSUserInterfaceItemIdentifier("viewer-remote-keyboard-toggle")
        keyboardToggle = keyboardButton
        let compactButton = PresentationButton(title: "입력창만") { [weak self] in self?.toggleCompactKeyboard() }
        compactButton.identifier = NSUserInterfaceItemIdentifier("viewer-remote-keyboard-compact")
        compactButton.isHidden = true
        compactKeyboardToggle = compactButton
        let direct = PresentationButton(title: "키 직접 보내기") { [weak self] in self?.toggleDirectKeys() }
        direct.identifier = NSUserInterfaceItemIdentifier("viewer-direct-keys")
        direct.isHidden = true
        directKeysToggle = direct
        toolbar.addView(keyboardButton, in: .trailing)
        toolbar.addView(compactButton, in: .trailing)
        toolbar.addView(direct, in: .trailing)
        toolbar.addView(pause, in: .trailing)
        toolbar.addView(end, in: .trailing)
        toolbar.edgeInsets = NSEdgeInsets(top: 8, left: 12, bottom: 8, right: 12)

        let inputHint = NSTextField(labelWithString: "원격 화면을 직접 조작할 수 있습니다. 이 창에서 클릭하거나 입력하세요.")
        inputHint.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        inputHint.textColor = .secondaryLabelColor
        remoteInputHint.setViews([inputHint], in: .leading)
        remoteInputHint.edgeInsets = NSEdgeInsets(top: 0, left: 12, bottom: 8, right: 12)

        let holdTitle = NSTextField(wrappingLabelWithString: session.inputHeldHelp)
        holdTitle.identifier = NSUserInterfaceItemIdentifier("viewer-input-held-at-mac")
        holdTitle.textColor = .systemOrange
        let recovery = PresentationButton(title: "입력 보류 해제 옵션…") { [weak self] in self?.showInputRecovery?() }
        recovery.identifier = NSUserInterfaceItemIdentifier("viewer-input-recovery-options")
        recovery.isHidden = true
        inputRecoveryButton = recovery
        inputHoldBanner.setViews([holdTitle, recovery], in: .leading)
        inputHoldBanner.orientation = .vertical
        inputHoldBanner.alignment = .leading
        inputHoldBanner.edgeInsets = NSEdgeInsets(top: 4, left: 12, bottom: 8, right: 12)
        holdTitle.widthAnchor.constraint(lessThanOrEqualTo: inputHoldBanner.widthAnchor, constant: -24).isActive = true
        inputHoldBanner.isHidden = true

        let save = HumanButton(title: "주소 저장") { [weak self] proof in self?.session.saveOfferedAddress(proof: proof) }
        offerRow = NSStackView(views: [offerLabel, save])
        let send = HumanButton(title: "잠금 해제") { [weak self] proof in self?.sendEntry(proof) }
        let saved = HumanButton(title: "Touch ID로 잠금 해제") { [weak self] proof in
            guard let self else { return }
            Task { @MainActor in await self.session.unlockWithSavedPassword(proof: proof) }
        }
        saved.identifier = NSUserInterfaceItemIdentifier("viewer-unlock-saved")
        savedUnlockButton = saved
        func rememberTitle(_ on: Bool) -> String { on ? "다음에 Touch ID로 해제: 켬" : "다음에 Touch ID로 해제: 끔" }
        let remember = PresentationButton(title: rememberTitle(session.remembersLockedEntry)) { [weak self] in
            guard let self else { return }
            self.session.remembersLockedEntry.toggle()
            self.rememberButton?.title = rememberTitle(self.session.remembersLockedEntry)
        }
        rememberButton = remember
        remember.identifier = NSUserInterfaceItemIdentifier("viewer-unlock-remember")
        let forget = PresentationButton(title: "저장된 암호 지우기") { [weak self] in self?.session.forgetSavedPassword() }
        forget.identifier = NSUserInterfaceItemIdentifier("viewer-unlock-forget")
        forgetPasswordButton = forget
        unlockNoteLabel.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        unlockNoteLabel.isHidden = true
        entryControls = NSStackView(views: [NSTextField(labelWithString: "B 잠금 암호"), entry, send, saved, remember, forget])
                let screenSharing = HumanButton(title: "macOS 화면 공유 열기") { [weak self] proof in
            guard self?.session.waitingForRemoteUnlock == true else { return }
            ViewerSystemScreenSharing.open(proof)
        }
        systemScreenSharingButton = screenSharing
        screenSharing.isHidden = true
        entryRow = NSStackView(views: [entryControls, entryNote, unlockNoteLabel, screenSharing])

        band.maximumNumberOfLines = 0
        captureStatus.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        captureStatus.isHidden = true
        // After a pull: the files it saved here, selected in Finder; never opened (ScreenFilePull.swift).
        let revealPulled = PresentationButton(title: ViewerPullText.reveal) { [weak self] in self?.session.revealPulledFiles() }
        revealPulled.identifier = NSUserInterfaceItemIdentifier("viewer-reveal-pulled-files")
        revealPulled.toolTip = ViewerPullText.revealHelp
        revealPulled.isHidden = true
        revealPulledButton = revealPulled
        let bandStack = NSStackView(views: [band, captureStatus, revealPulled, offerRow, entryRow])
        bandStack.orientation = .vertical
        bandStack.alignment = .leading
        bandStack.edgeInsets = NSEdgeInsets(top: 8, left: 12, bottom: 8, right: 12)
        bandStack.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true

        video.translatesAutoresizingMaskIntoConstraints = false
        let keyboard = RemoteKeyboardView(trustedDevice: session.isTrustedDeviceSession, makeButton: { [isTrusted = session.isTrustedDeviceSession] title, action in
            if isTrusted { return PresentationButton(title: title) { action(nil) } }
            return HumanButton(title: title) { action($0) }
        }, sendText: { [weak self] text, proof in
            self?.session.sendComposedText(text, proof: proof) ?? false
        }, changeKeyboard: { [weak self] action, proof in
            self?.session.changeVirtualKeyboard(action, proof: proof)
        }, sendKey: { [weak self] code, modifiers, proof in
            self?.session.sendVirtualKey(code, modifiers: modifiers, proof: proof) ?? false
        })
        keyboard.isHidden = true
        self.keyboard = keyboard
        let column = ViewerFullWidthColumn(rows: [toolbar, remoteInputHint, inputHoldBanner, shortcuts, video, keyboard, compactActions,
                                                  makeLinkSection(), bandStack])
        column.spacing = 0
        video.setContentHuggingPriority(.defaultLow, for: .vertical)
        video.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
        return column
    }

    /// The link row (ScreenLinkQuality.swift): what it shows is read from the session; nothing here sends to B. 「다시 연결」
    /// is the list's ordinary connect path, so approval, B's input hold and the keys are checked again.
    private func makeLinkSection() -> NSView {
        let toggle = PresentationButton(title: ScreenLinkText.details) { [weak self] in self?.toggleLinkDetails() }
        let again: NSButton
        if session.isTrustedDeviceSession {
            again = PresentationButton(title: ScreenLinkText.reconnect) { [weak self] in self?.reconnect?(nil) }
        } else {
            again = HumanButton(title: ScreenLinkText.reconnect) { [weak self] proof in self?.reconnect?(proof) }
        }
        again.toolTip = ScreenLinkText.reconnectHelp
        let row = ViewerLinkRow(toggle: toggle, reconnect: again)
        linkRow = row
        refreshLink()
        return row
    }

    private func toggleLinkDetails() {
        guard let linkRow else { return }
        linkRow.details.isHidden.toggle()
        linkRow.toggle.title = linkRow.details.isHidden ? ScreenLinkText.details : ScreenLinkText.hideDetails
        refreshLink()
    }

    private func refreshLink() {
        linkRow?.show(line: session.linkLine, details: session.linkDetails, reconnect: reconnect != nil && session.offersReconnect)
    }

    /// Reveals the existing session's local composer without starting it again or forwarding text.
    @discardableResult
    func showKeyboardOnly(draft: RemoteKeyboardView? = nil) -> Bool {
        guard !closing, !session.isOver, let keyboard else { return false }
        let moved = draft?.moveDraft(to: keyboard) ?? true
        if window.isMiniaturized { window.deminiaturize(nil) }
        if keyboard.isHidden { toggleKeyboard() }
        if videoWindowFrame == nil { toggleCompactKeyboard() }
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        keyboard.focusComposer()
        return moved
    }

    private func toggleKeyboard() {
        guard let keyboard else { return }
        keyboard.isHidden.toggle()
        compactKeyboardToggle?.isHidden = keyboard.isHidden
        directKeysToggle?.isHidden = keyboard.isHidden
        keyboardToggle?.title = keyboard.isHidden ? "텍스트 입력" : "입력창 닫기"
        if keyboard.isHidden {
            if directKeys { toggleDirectKeys() }
            if videoWindowFrame != nil { toggleCompactKeyboard() }
            if keyboard.composingHere { window.makeFirstResponder(nil) }
        } else {
            keyboard.focusComposer()
        }
    }

    private func toggleDirectKeys() {
        guard let keyboard, keyboard.setDirectKeys(!directKeys) else { return }
        directKeys.toggle()
        session.releaseHeld()
        directKeysToggle?.title = directKeys ? "텍스트 조합" : "키 직접 보내기"
    }

    private func toggleCompactKeyboard() {
        if let frame = videoWindowFrame {
            videoWindowFrame = nil
            video.isHidden = false
            refreshRemoteInputHint()
            shortcutBar?.isHidden = false
            compactActions?.isHidden = true
            keyboardToggle?.isHidden = false
            videoTargetToggle?.isHidden = false
            captureButton?.isHidden = false
            window.level = .normal
            window.collectionBehavior.subtract([.canJoinAllSpaces, .fullScreenAuxiliary])
            compactKeyboardToggle?.title = "입력창만"
            window.setFrame(frame, display: true)
        } else {
            videoWindowFrame = window.frame
            session.releaseHeld()
            video.isHidden = true
            refreshRemoteInputHint()
            shortcutBar?.isHidden = true
            compactActions?.isHidden = false
            shortcutToggle?.title = "단축키 보기"
            keyboardToggle?.isHidden = true
            videoTargetToggle?.isHidden = true
            captureButton?.isHidden = true
            window.level = .floating
            window.collectionBehavior.formUnion([.canJoinAllSpaces, .fullScreenAuxiliary])
            compactKeyboardToggle?.title = "화면 함께 보기"
            resizeCompactKeyboard(width: 610)
        }
        keyboard?.focusComposer()
    }

    private func toggleKeyboardShortcuts() {
        guard videoWindowFrame != nil, let shortcutBar else { return }
        shortcutBar.isHidden.toggle()
        shortcutToggle?.title = shortcutBar.isHidden ? "단축키 보기" : "단축키 숨기기"
        resizeCompactKeyboard(width: window.contentLayoutRect.width)
    }

    private func resizeCompactKeyboard(width: CGFloat) {
        let frame = window.frame
        let size = window.contentView?.fittingSize ?? .zero
        window.setContentSize(NSSize(width: max(width, size.width), height: max(170, size.height)))
        window.setFrameTopLeftPoint(NSPoint(x: frame.minX, y: frame.maxY))
    }

    private func inputButton(_ title: String,trusted:ViewerSession.TrustedAction, _ handler: @escaping (HumanProof) -> Void) -> NSButton {
        let button:NSButton = session.isTrustedDeviceSession ? PresentationButton(title:title) { [weak self] in self?.session.performTrusted(trusted) } : HumanButton(title: title, handler: handler)
        inputButtons.append(button)
        return button
    }

    // MARK: State

    func refresh() {
        openSentButton?.isHidden = session.savedOnMac.isEmpty || !session.acceptsFiles
        pullButton?.isHidden = !session.pullsFiles
        pullButton?.title = session.isPulling ? ViewerPullText.cancel : ViewerPullText.button
        revealPulledButton?.isHidden = session.pulledHere.isEmpty
        let display = session.model.state.currentDisplay
        if captureDisplay != display || !session.canSaveScreenCapture {
            captureDisplay = display
            if capturePanel != nil {
                cancelCapture()
                showCaptureStatus("원격 화면 상태가 바뀌어 캡처를 저장하지 않았습니다.")
            }
        }
        let sendsInput = session.sendsInput
        refreshRemoteInputHint()
        let keyboardEnabled = session.canUseVirtualKeyboard
        if directKeys, !keyboardEnabled { toggleDirectKeys() }
        keyboard?.refresh(enabled: keyboardEnabled, keyboardState: session.keyboardState,
                          unavailableMessage: session.virtualKeyboardUnavailableMessage)
        directKeysToggle?.isEnabled = keyboardEnabled
        for button in inputButtons { button.isEnabled = sendsInput }
        pauseButton?.title = session.pausedHere ? "입력 재개" : "입력 일시 정지"
        let changedHoldBanner = inputHoldBanner.isHidden == session.inputHeldAtMac
        inputHoldBanner.isHidden = !session.inputHeldAtMac
        inputRecoveryButton?.isHidden = showInputRecovery == nil
        inputRecoveryChanged?()
        if changedHoldBanner, videoWindowFrame != nil { resizeCompactKeyboard(width: window.contentLayoutRect.width) }
        let progress = receivedPicture ? [] : [ScreenConnectionPhase.firstFrame.progressMessage]
        band.stringValue = (progress + session.bandLines.filter { $0 != ScreenTargetText.inputHeldAtMac }).joined(separator: "\n")

        switch session.addressOffer {
        case .none:
            offerRow.isHidden = true
        case .save(let route):
            offerRow.isHidden = false
            offerLabel.stringValue = "\(ScreenTargetText.addressSave) (\(route.address))"
        case .changed(let old, let new):
            offerRow.isHidden = false
            offerLabel.stringValue = "\(ScreenTargetText.addressChanged): \(old.address) → \(new.address)"
        }

        // The entry exists only while B itself says it is locked and control is allowed; otherwise the words alone say
        // why not, or warn that a lock screen in the picture may be fake while keys go to an unlocked B.
        let lockedEntry = session.lockedEntry
        entryRow.isHidden = lockedEntry == .hidden
        entryControls.isHidden = lockedEntry != .open
        entryNote.isHidden = lockedEntry == .open || lockedEntry == .hidden
        entryNote.stringValue = switch lockedEntry {
        case .unavailable: ScreenTargetText.lockedEntryUnavailable
        case .notLockedWarning: ScreenTargetText.notLockedWarning
        case .open, .hidden: ""
        }
        // A closed entry keeps nothing typed, focused or not.
        if lockedEntry != .open { entry.endEntry() }
        let saved = lockedEntry == .open && session.hasSavedPassword
        savedUnlockButton?.isHidden = !saved
        forgetPasswordButton?.isHidden = !saved
        unlockNoteLabel.stringValue = session.unlockNotice ?? ""
        unlockNoteLabel.isHidden = session.unlockNotice == nil
        if session.unlockNotice != nil { entryRow.isHidden = false }
        // A locked Mac sends no picture. Its password entry stays usable; Apple's Screen Sharing is a second way in.
        let parked = session.waitingForRemoteUnlock
        systemScreenSharingButton?.isHidden = !parked || !ViewerSystemScreenSharing.available
        if parked {
            entryRow.isHidden = false
            if lockedEntry != .open {
                entryControls.isHidden = true
                entryNote.isHidden = false
                entryNote.stringValue = "잠긴 Mac에 연결했습니다. 잠금을 풀면 화면이 열립니다. 화면 공유가 켜진 Mac은 Apple의 화면 공유에서 인증할 수 있습니다."
            }
        }
    }

    /// The person picks files; nothing else chooses what is sent.
    private func chooseFilesToSend() {
        guard session.acceptsFiles else { return }
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.prompt = "보내기"
        panel.message = "상대 Mac의 \(ViewerFileText.folder) 폴더로 보냅니다."
        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK else { return }
            self?.session.sendFiles(panel.urls)
        }
    }

    /// Asks B for files, or stops the pull running now. What arrives is only ever shown in Finder here.
    private func togglePull() {
        if session.isPulling { session.cancelPull() } else { session.pullFiles() }
    }

    private func refreshRemoteInputHint() {
        remoteInputHint.isHidden = !session.canUseVirtualKeyboard || video.isHidden || video.videoSize == nil
    }

    private func sendEntry(_ proof: HumanProof) {
        entry.withBuffer { buffer in session.sendLockedEntry(&buffer, proof: proof) }
    }

    @available(macOS 14.4, *)
    private func saveScreenCapture() {
        guard !closing, !video.isHidden, window.attachedSheet == nil, capturePanel == nil else { return }
        guard session.canSaveScreenCapture else {
            showCaptureStatus("원격 Mac의 잠금이 해제된 상태에서 화면을 캡처할 수 있습니다.")
            return
        }
        guard let image = video.captureDisplayedFrame() else {
            showCaptureStatus("저장할 화면이 없습니다. 원격 화면이 보이면 다시 시도하세요.")
            return
        }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.png]
        panel.nameFieldStringValue = "원격 화면.png"
        panel.canCreateDirectories = true
        capturePanel = panel
        showCaptureStatus(nil)
        session.releaseHeld()
        panel.beginSheetModal(for: window) { [weak self, weak panel] response in
            guard let self, let panel, self.capturePanel === panel else { return }
            self.capturePanel = nil
            guard response == .OK, let url = panel.url else { return }
            guard !self.closing, self.session.canSaveScreenCapture else {
                self.showCaptureStatus("원격 화면 상태가 바뀌어 캡처를 저장하지 않았습니다.")
                return
            }
            do {
                try ViewerFrameCapture.save(image, to: url)
                self.showCaptureStatus("원격 화면을 저장했습니다.")
            } catch {
                self.showCaptureStatus("원격 화면을 저장하지 못했습니다. 다른 위치를 선택해 다시 시도하세요.")
            }
        }
    }

    private func cancelCapture() {
        guard let panel = capturePanel else { return }
        capturePanel = nil
        panel.cancel(nil)
    }

    private func showCaptureStatus(_ message: String?) {
        captureStatus.stringValue = message ?? ""
        captureStatus.isHidden = message == nil
    }

    func showNotInFront() {
        band.stringValue = ([ScreenInputOriginText.notInFront] + session.bandLines).joined(separator: "\n")
    }

    // MARK: NSWindowDelegate

    func windowWillClose(_ notification: Notification) {
        closing = true
        wrapUp()
        session.end(.here)
    }
}
#endif
