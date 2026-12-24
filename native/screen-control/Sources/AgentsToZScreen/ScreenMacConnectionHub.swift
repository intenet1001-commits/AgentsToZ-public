#if os(macOS)
import AppKit
import SwiftUI

/// Display data only. A name or this snapshot never authorizes a connection; ScreenService revalidates the
/// exact enrollment selection when the person presses a button and Viewer verifies the resulting intent again.
struct ScreenMacConnectionSnapshot: Equatable {
    struct Mac: Equatable {
        let id: String
        let name: String
        let ready: Bool
        /// Why it cannot open yet and where to finish the entry; nil when ready.
        var hint: String? = nil
    }
    let notice: String
    let macs: [Mac]
}

/// A local presentation button: no HumanProof, signing, IPC payload or connection capability is manufactured.
@MainActor
final class ScreenMacConnectionButton: NSButton {
    private let pressed: @MainActor () -> Void
    init(_ title: String, pressed: @escaping @MainActor () -> Void) {
        self.pressed = pressed
        super.init(frame: .zero)
        self.title = title; bezelStyle = .rounded
        target = self; action = #selector(run)
        setAccessibilityLabel(title)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    @objc private func run() { guard isEnabled else { return }; pressed() }
}

/// Shared by the production SwiftUI window and the offscreen fixture. Showing/updating it performs no query,
/// app launch or key operation. Expired/replaced button objects cannot invoke a newer same-named target.
@MainActor
final class ScreenMacConnectionHubView: NSStackView {
    struct Actions {
        var registration: @MainActor () -> Void
        var reload: @MainActor () -> Void
        var open: @MainActor (String) -> Void
    }
    var actions: Actions
    private(set) var snapshot: ScreenMacConnectionSnapshot?
    private var measuredWidth: NSLayoutConstraint?
    init(actions: Actions) {
        self.actions = actions
        super.init(frame: .zero)
        orientation = .vertical; alignment = .leading; spacing = 9
        identifier = NSUserInterfaceItemIdentifier("mac-connection-hub")
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    func fittingHeight(width: CGFloat) -> CGFloat {
        if let measuredWidth { measuredWidth.constant = width }
        else {
            let constraint = widthAnchor.constraint(equalToConstant: width)
            constraint.isActive = true; measuredWidth = constraint
        }
        layoutSubtreeIfNeeded()
        return fittingSize.height
    }

    /// The community's desktops, each one click to open (2026-11-07, the person: 「이런것도 너무 지저분하고 복잡한거 보이지?」 —
    /// a registration section, three explanations and an empty list while 1호 and 2호 were in the community).
    func show(_ next: ScreenMacConnectionSnapshot) {
        guard snapshot != next else { return }
        snapshot = next
        for view in arrangedSubviews { removeArrangedSubview(view); view.removeFromSuperview() }
        label("커뮤니티 데스크톱", title: true)
        label(next.notice)
        for mac in next.macs {
            let button = ScreenMacConnectionButton("\(mac.name) 열기") { [weak self] in
                guard let self, self.snapshot?.macs.contains(where: { $0.id == mac.id && $0.ready }) == true else { return }
                self.actions.open(mac.id)
            }
            button.identifier = NSUserInterfaceItemIdentifier("mac-connection-peer-" + mac.id)
            button.isEnabled = mac.ready
            button.lineBreakMode = .byTruncatingTail
            addArrangedSubview(button)
            button.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor).isActive = true
            if !mac.ready, let hint = mac.hint { label(hint) }
        }
        let reload = ScreenMacConnectionButton("목록 새로 고침") { [weak self] in self?.actions.reload() }
        reload.identifier = NSUserInterfaceItemIdentifier("mac-connection-reload")
        addArrangedSubview(reload)
        let registration = ScreenMacConnectionButton("커뮤니티 등록·권한…") { [weak self] in self?.actions.registration() }
        registration.identifier = NSUserInterfaceItemIdentifier("mac-connection-registration")
        addArrangedSubview(registration)
    }

    private func label(_ text: String, title: Bool = false) {
        let field = NSTextField(wrappingLabelWithString: text)
        field.font = title ? .boldSystemFont(ofSize: 14) : .systemFont(ofSize: 12)
        field.textColor = title ? .labelColor : .secondaryLabelColor
        field.setContentCompressionResistancePriority(.required, for: .vertical)
        addArrangedSubview(field)
        field.widthAnchor.constraint(equalTo: widthAnchor).isActive = true
    }
}

struct ScreenMacConnectionHub: NSViewRepresentable {
    let snapshot: ScreenMacConnectionSnapshot
    let actions: ScreenMacConnectionHubView.Actions

    @MainActor final class Coordinator {
        // AppKit needs a layout pass to measure wrapped labels at the proposed width. Measuring the attached
        // representable reenters NSHostingView's render transaction on macOS 26. This one detached view is
        // reused for sizing only; it never hosts real actions, starts work or joins a window hierarchy.
        let measurement = ScreenMacConnectionHubView(actions: .init(registration: {}, reload: {}, open: { _ in }))
    }

    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeNSView(context: Context) -> ScreenMacConnectionHubView {
        let view = ScreenMacConnectionHubView(actions: actions)
        view.show(snapshot); return view
    }
    func updateNSView(_ view: ScreenMacConnectionHubView, context: Context) {
        view.actions = actions; view.show(snapshot)
    }
    func sizeThatFits(_ proposal: ProposedViewSize, nsView: ScreenMacConnectionHubView, context: Context) -> CGSize? {
        let width = proposal.width ?? 460
        let measurement = context.coordinator.measurement
        measurement.show(snapshot)
        return CGSize(width: width, height: measurement.fittingHeight(width: width))
    }
}
#endif
