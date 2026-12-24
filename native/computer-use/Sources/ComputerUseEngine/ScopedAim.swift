import ComputerUseApproval

/// Input aimed at one observed app (`applicationId` on click, key and type-text). The person may keep working in another
/// app: keys and text go to the aimed process's own queue, and a click is an Accessibility action on the aimed app's
/// control under the point. Nothing aimed raises a window or moves the person's pointer, so their activity is no reason
/// to refuse it — only Control's stop ends it. Pure, so the rule is checked without a screen.
enum ScopedAim {
    /// An aimed click must land in the aimed app: it has to be the app under the point (not covered there). Without an
    /// aim the old rule stands — whatever app in scope is under the point.
    static func pointMatches(aimed: ScopeApplicationIdentity?, pointTarget: ScopeApplicationIdentity) -> Bool {
        aimed == nil || aimed == pointTarget
    }
    /// The real pointer may serve an aimed app only while it is in front. Otherwise the click would raise it over the
    /// person's work and take their focus — exactly the collision aiming avoids. Without an aim the pointer keeps its
    /// own guards (idle person, unchanged counters).
    static func pointerAllowed(aimed: ScopeApplicationIdentity?, foreground: ScopeApplicationIdentity?) -> Bool {
        aimed == nil || aimed == foreground
    }
    /// The refusal for an aimed click that has no Accessibility control at the point and whose app is not in front.
    static let backgroundPointerRefusal = "ax-target-unavailable"
}
