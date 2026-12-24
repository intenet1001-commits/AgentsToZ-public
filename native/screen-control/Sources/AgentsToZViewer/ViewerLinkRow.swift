#if os(macOS)
import AppKit
import ScreenControlCore

/// The session window's link row (ScreenLinkQuality.swift, 2-V): one line about the route and the round trip, which
/// truncates before it pushes 「다시 연결」 past the window's edge, and the lines under 「자세히」. It only shows text; the
/// buttons come from the window, which decides what they do.
final class ViewerLinkRow: NSStackView {
    let line = NSTextField(labelWithString: "")
    let details = NSTextField(wrappingLabelWithString: "")
    let toggle: NSButton
    let reconnect: NSButton

    init(toggle: NSButton, reconnect: NSButton) {
        self.toggle = toggle
        self.reconnect = reconnect
        super.init(frame: .zero)
        let small = NSFont.systemFont(ofSize: NSFont.smallSystemFontSize)
        line.font = small
        line.textColor = .secondaryLabelColor
        line.lineBreakMode = .byTruncatingTail
        line.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        line.identifier = NSUserInterfaceItemIdentifier("viewer-link-line")
        for button in [toggle, reconnect] {
            button.controlSize = .small
            button.font = small
            button.setContentCompressionResistancePriority(.required, for: .horizontal)
        }
        toggle.identifier = NSUserInterfaceItemIdentifier("viewer-link-details-toggle")
        reconnect.identifier = NSUserInterfaceItemIdentifier("viewer-reconnect")
        reconnect.isHidden = true
        let top = NSStackView()
        top.setViews([line, toggle], in: .leading)
        top.addView(reconnect, in: .trailing)
        top.spacing = 8
        details.font = small
        details.textColor = .secondaryLabelColor
        details.identifier = NSUserInterfaceItemIdentifier("viewer-link-details")
        details.isHidden = true
        setViews([top, details], in: .leading)
        orientation = .vertical
        alignment = .leading
        spacing = 2
        edgeInsets = NSEdgeInsets(top: 4, left: 12, bottom: 0, right: 12)
        identifier = NSUserInterfaceItemIdentifier("viewer-link-section")
        top.widthAnchor.constraint(equalTo: widthAnchor, constant: -24).isActive = true
        details.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, constant: -24).isActive = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    /// The details are written only while they are shown.
    func show(line text: String, details lines: [String], reconnect offered: Bool) {
        line.stringValue = text
        line.toolTip = text
        if !details.isHidden { details.stringValue = lines.joined(separator: "\n") }
        reconnect.isHidden = !offered
    }
}
#endif
