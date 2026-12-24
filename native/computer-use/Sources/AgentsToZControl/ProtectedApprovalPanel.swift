import AppKit
import ComputerUseControlCore
import ComputerUseEngine
import Foundation

/// 「누르기」: an NSButton whose action runs only for this Mac's own click on it (ProtectedApprovalActuation). An
/// Accessibility press or a programmatic click never runs it, so no AI on this Mac can approve its own request here.
final class ProtectedApproveButton: NSButton {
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

/// The person's protected approval window (ComputerUseControlCore/ProtectedApproval.swift, 2026-12-13).
///
/// Control's own always-on-top, nonactivating panel: which connection asked, the picture of the macOS alert as Control
/// captured it (or a note that macOS gave none), the alert's text labelled as the alert's, and the one button Control will
/// press. 「거절」, Escape and closing the window decline; 「「단추」 누르기」 counts only for the person's own click, a second after
/// the window appeared. It never takes the keyboard: Return does nothing here.
@MainActor
final class ProtectedApprovalPanel: NSObject, NSWindowDelegate {
    enum Choice { case approve, decline }

    private final class Window: NSPanel {
        var escape: () -> Void = {}
        override var canBecomeKey: Bool { true }
        override var canBecomeMain: Bool { false }
        override func cancelOperation(_ sender: Any?) { escape() }
    }

    private let window: Window
    private let approve = ProtectedApproveButton()
    private let message = NSTextField(wrappingLabelWithString: "")
    private let choose: (Choice) -> Void
    private var chosen = false
    private var shownAt = Double.infinity

    init(connection: String, image: CGImage?, text: [String], button: String, choose: @escaping (Choice) -> Void) {
        self.choose = choose
        window = Window(contentRect: NSRect(x: 0, y: 0, width: 460, height: 360),
                        styleMask: [.titled, .closable, .nonactivatingPanel], backing: .buffered, defer: false)
        super.init()
        window.isFloatingPanel = true
        window.level = .statusBar
        window.hidesOnDeactivate = false
        window.becomesKeyOnlyIfNeeded = true
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        window.title = ProtectedApprovalText.title + " · AgentsToZ Control"
        window.delegate = self
        window.escape = { [weak self] in self?.finish(.decline) }

        let heading = NSTextField(wrappingLabelWithString: ProtectedApprovalText.lead)
        heading.font = .boldSystemFont(ofSize: 13)
        let who = NSTextField(wrappingLabelWithString: ProtectedApprovalText.connection(connection))
        who.textColor = .secondaryLabelColor
        var views: [NSView] = [heading, who]
        if let image {
            let view = NSImageView(image: NSImage(cgImage: image, size: NSSize(width: image.width, height: image.height)))
            view.imageScaling = .scaleProportionallyDown
            let ratio = CGFloat(image.height) / CGFloat(max(1, image.width))
            view.widthAnchor.constraint(lessThanOrEqualToConstant: 412).isActive = true
            view.heightAnchor.constraint(equalTo: view.widthAnchor, multiplier: ratio).isActive = true
            view.heightAnchor.constraint(lessThanOrEqualToConstant: 300).isActive = true
            view.wantsLayer = true
            view.layer?.borderWidth = 1
            view.layer?.borderColor = NSColor.separatorColor.cgColor
            views.append(view)
        } else {
            let none = NSTextField(wrappingLabelWithString: ProtectedApprovalText.noImage)
            none.textColor = .secondaryLabelColor
            views.append(none)
        }
        let label = NSTextField(labelWithString: ProtectedApprovalText.alertText)
        label.textColor = .secondaryLabelColor
        let quoted = NSTextField(wrappingLabelWithString: text.joined(separator: "\n"))
        quoted.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        let target = NSTextField(wrappingLabelWithString: ProtectedApprovalText.button(button))
        target.font = .boldSystemFont(ofSize: 15)
        let note = NSTextField(wrappingLabelWithString: ProtectedApprovalText.note)
        note.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        note.textColor = .secondaryLabelColor
        message.textColor = .systemRed
        message.isHidden = true

        approve.title = ProtectedApprovalText.approve(button)
        approve.bezelStyle = .rounded
        approve.target = self
        approve.action = #selector(approvePressed)
        approve.refused = { [weak self] in self?.show(ProtectedApprovalText.clickRefused) }
        let decline = NSButton(title: ProtectedApprovalText.decline, target: self, action: #selector(declinePressed))
        let spacer = NSView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        let buttons = NSStackView(views: [spacer, decline, approve])
        buttons.widthAnchor.constraint(equalToConstant: 412).isActive = true
        for field in [heading, who, label, quoted, target, note, message] { field.preferredMaxLayoutWidth = 412 }

        let content = NSStackView(views: views + [label, quoted, target, note, message, buttons])
        content.orientation = .vertical
        content.alignment = .leading
        content.spacing = 10
        content.edgeInsets = NSEdgeInsets(top: 18, left: 24, bottom: 18, right: 24)
        window.contentView = content
        window.setAccessibilityLabel("AgentsToZ Control 시스템 권한 창 승인")
    }

    /// In front of everything at the top right of the main screen (clear of a centred alert), without taking the keyboard
    /// or making Control the active app.
    func show() {
        window.layoutIfNeeded()
        if let screen = NSScreen.main?.visibleFrame {
            let size = window.frame.size
            window.setFrameOrigin(NSPoint(x: screen.maxX - size.width - 24, y: screen.maxY - size.height - 24))
        } else { window.center() }
        shownAt = ProcessInfo.processInfo.systemUptime
        window.orderFrontRegardless()
    }
    func close() {
        chosen = true
        window.orderOut(nil)
    }

    @objc private func approvePressed() {
        guard let event = NSApp.currentEvent, let cg = event.cgEvent else { show(ProtectedApprovalText.clickRefused); return }
        let now = ProcessInfo.processInfo.systemUptime
        let refusal = ProtectedApprovalActuation.approveRefusal(now: now, shownAt: shownAt, isMouseUp: event.type == .leftMouseUp,
            inPanel: event.window === window, ownMouseDown: approve.tracksOwnMouseDown,
            inButton: approve.bounds.contains(approve.convert(event.locationInWindow, from: nil)), clickCount: event.clickCount,
            ageSeconds: now - event.timestamp, sourcePid: cg.getIntegerValueField(.eventSourceUnixProcessID),
            userData: cg.getIntegerValueField(.eventSourceUserData), ownPid: Int64(ProcessInfo.processInfo.processIdentifier),
            syntheticTag: ScopedSyntheticEvents.tag)
        guard refusal == nil else { show(refusal == "too-soon" ? ProtectedApprovalText.tooSoon : ProtectedApprovalText.clickRefused); return }
        finish(.approve)
    }
    @objc private func declinePressed() { finish(.decline) }
    func windowShouldClose(_ sender: NSWindow) -> Bool { finish(.decline); return false }

    private func finish(_ choice: Choice) {
        guard !chosen else { return }
        chosen = true
        choose(choice)
    }
    private func show(_ text: String) {
        message.stringValue = text
        message.isHidden = false
    }
}
