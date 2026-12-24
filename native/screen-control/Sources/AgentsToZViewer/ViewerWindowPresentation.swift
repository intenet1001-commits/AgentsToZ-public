#if os(macOS)
import AppKit

/// Where a window the Viewer opens or brings back goes. AgentsToZ Use (computer use) presses the Viewer's buttons through
/// Accessibility while the person keeps working in another app, and the Viewer does not become the active app for that.
/// Then nothing comes over their work: the window goes behind every other window, the Viewer stays inactive and the
/// keyboard stays where it was. On 3호 (2026-11-21) a connection the AI started opened a 1280×852 session window over Orca.
/// A person working in the Viewer has made it the active app (a click on one of its windows activates it, and so do the
/// main app's and Screen's 「화면 보기」, which open it), so their windows come forward as before. Accessibility reaches a
/// covered window, and the AI brings the Viewer forward only through computer use's focus-app, refused while the person
/// is using this Mac.
@MainActor enum ViewerWindowPresentation {
    static func present(_ window: NSWindow) {
        if NSApp.isActive { window.makeKeyAndOrderFront(nil) } else { window.orderBack(nil) }
    }
}
#endif
