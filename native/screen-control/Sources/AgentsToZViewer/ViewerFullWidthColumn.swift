#if os(macOS)
import AppKit

/// A vertical stack whose rows always span its width, inside its edge insets.
///
/// `NSStackView.alignment = .width` reads like that but adds no horizontal constraint at all: every row's position was
/// ambiguous and AppKit parked rows wherever the solver left them. Measured on the live session window (2026-11-21,
/// v2979): the toolbar shrank to 505 pt at the left, the hint and lock notices sat at the right, and the shortcut row
/// was 1280 pt wide but 493 pt to the right, so 「다른 Mac 선택…」「화면 캡처…」「파일 보내기…」 were drawn past the
/// window's edge — the 「파일 보내기 메뉴가 사라졌다」 report.
///
/// A hidden row is detached from the stack and loses its constraints, so each row is pinned again whenever it is added
/// back; changing `edgeInsets` moves the existing pins.
class ViewerFullWidthColumn: NSStackView {
    static let pinIdentifier = "viewer-full-width-pin"

    override init(frame: NSRect) {
        super.init(frame: frame)
        orientation = .vertical
        alignment = .leading
    }

    convenience init(rows: [NSView]) {
        self.init(frame: .zero)
        for row in rows { addArrangedSubview(row) }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    override var edgeInsets: NSEdgeInsets {
        didSet {
            for pin in constraints where pin.identifier == Self.pinIdentifier {
                pin.constant = pin.firstAttribute == .leading ? edgeInsets.left : -edgeInsets.right
            }
        }
    }

    override func didAddSubview(_ subview: NSView) {
        super.didAddSubview(subview)
        let leading = subview.leadingAnchor.constraint(equalTo: leadingAnchor, constant: edgeInsets.left)
        let trailing = subview.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -edgeInsets.right)
        for pin in [leading, trailing] { pin.identifier = Self.pinIdentifier }
        NSLayoutConstraint.activate([leading, trailing])
    }
}
#endif
