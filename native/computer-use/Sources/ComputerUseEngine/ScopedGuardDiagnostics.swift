import OSLog

/// Content-free refusal location only. Never accepts identities, window metadata, AX values or request text.
enum ScopedGuardStep: String, CaseIterable {
    case scopeIdentity = "scope-identity"
    case observationApplication = "observation-application"
    case captureOwner = "capture-owner"
    case inputForeground = "input-foreground"
    case inputScope = "input-scope"
    case focusForeground = "focus-foreground"
    case focusProtection = "focus-protection"
    case backgroundIdentity = "background-identity"
    case backgroundScope = "background-scope"
    case keyboardTarget = "keyboard-target"
    case focusTarget = "focus-target"
    case focusRecheck = "focus-recheck"
    case foregroundIdentity = "foreground-identity"
    case backgroundGeneration = "background-generation"
    case pointerWindows = "pointer-windows"
    case pointerHit = "pointer-hit"
    case pointerGeneration = "pointer-generation"
    case pointerDockGeneration = "pointer-dock-generation"
    case pointerCompositorGeneration = "pointer-compositor-generation"
    /// The source of this engine's own drag, whose drag image was looked through, changed process during the check.
    case pointerDragGeneration = "pointer-drag-generation"
    case overlayWindows = "overlay-windows"
    case overlayGeneration = "overlay-generation"
    case overlayCompositorGeneration = "overlay-compositor-generation"
    /// An aimed input (applicationId) named an app this observation does not hold or the scope does not allow.
    case aimTarget = "aim-target"
    /// An aimed click's point is over another app (the aimed one is covered there or absent).
    case aimPoint = "aim-point"
    /// A pointer action's point is over a different app than when the action began (checked again before and after input).
    case pointerTarget = "pointer-target"
    /// Text sent as keys to a named field: the app's focus is no longer that same element.
    case typeField = "type-field"
}

enum ScopedGuardDiagnostics {
    private static let logger = Logger(subsystem: "com.intenet.agentstozbycs.control", category: "scoped-guard")

    static func record(_ step: ScopedGuardStep) {
        logger.notice("Guard refused step=\(step.rawValue, privacy: .public)")
    }

    /// The original predicate is evaluated exactly once by the caller. Its value and guard short-circuiting remain intact.
    static func unchanged(_ matches: Bool, at step: ScopedGuardStep) -> Bool {
        if !matches { record(step) }
        return matches
    }
}
