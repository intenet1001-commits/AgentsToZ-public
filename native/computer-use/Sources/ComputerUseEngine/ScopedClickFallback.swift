import ComputerUseControlCore

/// Called only after no AX action was available. Never send pointer events for AX-only requests.
enum ScopedClickFallback {
    @MainActor
    static func perform(accessibilityOnly: Bool, pointer: @MainActor () async -> MutationResult) async -> MutationResult {
        guard !accessibilityOnly else { return .refused("ax-target-unavailable") }
        return await pointer()
    }
}

/// Which way a click goes first. A single left click tries Accessibility (background, no pointer) unless the agent asked
/// for the pointer: Grok Bot (3호, 2026-11-07) took an Accessibility press on its bot list (`dispatched-unverified`) and
/// changed nothing, and an accessible control never reached the pointer, so the click could not be done at all.
/// `pointer:true` goes straight to the pointer path with its human-activity guards and the aimed-app foreground rule.
enum ScopedClickRoute {
    static func tryAccessibility(button: String, count: Int, pointer: Bool) -> Bool {
        button == "left" && count == 1 && !pointer
    }
}
