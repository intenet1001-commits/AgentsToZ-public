import Foundation

/// What a text field's value shows after text was sent to it. Pure: the engine reads the field's value before and after
/// (in memory only — never logged, returned or kept past the action) and decides only from those strings.
///
/// Why this exists (2026-12-13, ChatGPT.app hosting Codex Desktop): web content in Chromium accepts a write of
/// `AXSelectedText` and drops it. `AXPlatformNodeCocoa.setAccessibilitySelectedText:` sends
/// `ax::mojom::Action::kReplaceSelectedText`, `BrowserAccessibility::AccessibilityPerformAction` has no case for it
/// (`default: return false`) and the renderer treats it as `NOTREACHED`. The AppKit setter returns void, so
/// `AXUIElementSetAttributeValue` answers success and the attribute even reports settable. Both `type-text` and
/// `act type` took that answer as dispatched and never tried anything else; the composer stayed empty.
///
/// So an insert is now judged by the value: proven to have had no effect, the same text may be sent once more as key
/// events to the same focused element. Anything else — the value unreadable, too long to compare, or changed in a way
/// that does not hold the text — is never retried.
public enum TextEntryEvidence: Equatable, Sendable {
    /// The value changed and now holds the text.
    case landed
    /// Readable before and at every read through the wait, and never different: nothing arrived.
    case noEffect
    /// It changed, but not to something holding the text (the person, the app, or a partial arrival).
    case changedOtherwise
    /// A value was unreadable or too long to compare: nothing can be said.
    case unreadable

    /// Longest value compared, in UTF-16 units. A longer document is not compared (and so never retried).
    public static let maxComparedLength = 100_000

    /// The value as compared, or nil when it cannot be. A web editor turns runs of spaces into no-break spaces; they
    /// count as spaces so the typed text still matches.
    public static func comparable(_ value: String?) -> String? {
        guard let value, value.utf16.count <= maxComparedLength else { return nil }
        return value.replacingOccurrences(of: "\u{00A0}", with: " ")
    }

    /// One read against the value before. `before` and `after` are raw reads; `text` is what was sent.
    public static func judge(before: String?, after: String?, text: String) -> TextEntryEvidence {
        guard let before = comparable(before), let after = comparable(after) else { return .unreadable }
        if after == before { return .noEffect }
        guard let wanted = comparable(text), !wanted.isEmpty else { return .changedOtherwise }
        return after.contains(wanted) ? .landed : .changedOtherwise
    }

    /// Only a proven no-effect insert may be followed by key events, and only once.
    public var keysMayFollow: Bool { self == .noEffect }

    /// The receipt for text that was sent: only a value holding the text is confirmed. A no-effect result here means
    /// the last route sent also showed nothing — still unverified, never refused (the events did leave).
    public var sentResult: MutationResult { self == .landed ? .confirmed : .dispatchedUnverified }
}
