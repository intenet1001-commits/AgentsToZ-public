import AppKit

/// A local hardware gesture can open Apple's fixed Screen Sharing app, where macOS handles the user's authentication.
@MainActor
enum ViewerSystemScreenSharing {
    private static let systemPaths: Set<String> = [
        "/System/Applications/Utilities/Screen Sharing.app",
        "/System/Library/CoreServices/Applications/Screen Sharing.app",
    ]

    private static var application: URL? {
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.ScreenSharing"),
              systemPaths.contains(url.standardizedFileURL.path) else { return nil }
        return url
    }

    static var available: Bool { application != nil }

    static func open(_: HumanProof) {
        guard let app = application else { return }
        NSWorkspace.shared.openApplication(at: app, configuration: .init())
    }
}
