#if os(macOS)
import AppKit
import Security

/// Which copy is the one Viewer (2026-11-09). The main app carries a Viewer inside itself
/// (`AgentsToZ_byCS.app/Contents/Helpers/AgentsToZ Viewer.app`) only to install it: the installed copy in /Applications or
/// ~/Applications is the one the main app, Screen's list and 「화면 보기」 open. Whatever opens the Viewer by bundle id
/// (AgentsToZ Control's 「AgentsToZ Viewer 열기」: LaunchServices answers with the newest registered copy, which is the carried
/// one while the installed copy's update waits for it to close), Finder, the Dock or a login restore could still start the
/// carried copy, and 3호 then ran two Viewers with two lists and two queues while the main app refused to open either.
///
/// So a carried copy that finds a signed installed copy does not run as a second Viewer: it opens no list, account, key or
/// session and reads no choice. One window says so, and its one button leaves the main app's reopen request and quits; the
/// main app then opens the installed copy (screen_helper.rs `take_handoff_request`). The carried copy never opens another app
/// itself. With no signed installed copy (before the main app first installed it) it runs as before.
enum ViewerInstallPlace {
    static let installedName = "AgentsToZ Viewer.app"
    /// The installed Viewer's signature, as Screen's launcher (ScreenViewerLauncher.swift) checks it.
    static let requirement = "anchor apple generic and identifier \"com.intenet.agentstozbycs.viewer\" and certificate leaf[subject.OU] = \"DA8QKAQ2C9\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"

    /// Inside some app's `Contents/Helpers`, the rule screen_helper.rs `classify_instances` names a copy 「앱 안의 사본」 by.
    static func isCarried(_ bundle: URL) -> Bool {
        let parts = bundle.standardizedFileURL.pathComponents
        return zip(parts, parts.dropFirst()).contains { $0 == "Contents" && $1 == "Helpers" }
    }

    /// The installed places, in the order the main app looks (screen_helper.rs `installation_places`).
    static func places(home: URL) -> [URL] {
        [URL(fileURLWithPath: "/Applications").appending(path: installedName), home.appending(path: "Applications").appending(path: installedName)]
    }

    /// The installed copy this carried `bundle` hands over to: the first place holding a plain (not linked) bundle that passes
    /// the signature check. Nil when this copy is not carried or no such installed copy is there.
    static func handOff(bundle: URL, home: URL, exists: (URL) -> Bool, signed: (URL) -> Bool) -> URL? {
        guard isCarried(bundle) else { return nil }
        return places(home: home).first { place in
            exists(place) && place.standardizedFileURL == place.resolvingSymlinksInPath().standardizedFileURL && signed(place)
        }
    }

    static func current() -> URL? {
        handOff(bundle: Bundle.main.bundleURL, home: FileManager.default.homeDirectoryForCurrentUser,
                exists: { FileManager.default.fileExists(atPath: $0.path) }, signed: isSigned)
    }

    static func isSigned(_ app: URL) -> Bool {
        var code: SecStaticCode?, rule: SecRequirement?
        guard SecStaticCodeCreateWithPath(app as CFURL, [], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString(requirement as CFString, [], &rule) == errSecSuccess, let rule else { return false }
        return SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures), rule) == errSecSuccess
    }

    /// The main app that would answer the request is running.
    static func mainAppRunning() -> Bool {
        !NSRunningApplication.runningApplications(withBundleIdentifier: ViewerUpdateCheck.mainBundleIdentifier).isEmpty
    }
}

/// The carried copy's one window: one line, one button, one next step.
struct ViewerHandOffCopy: Equatable {
    let line: String, action: String, next: String
    static let line = "앱 안의 Viewer 사본이 열렸습니다 · 설치된 Viewer를 씁니다"
    static func make(mainAppRunning: Bool) -> ViewerHandOffCopy {
        mainAppRunning
            ? ViewerHandOffCopy(line: line, action: "설치된 Viewer 열기", next: "누르면 이 사본이 닫히고 AgentsToZ가 몇 초 뒤 설치된 Viewer를 엽니다.")
            : ViewerHandOffCopy(line: line, action: "이 사본 닫기", next: "닫은 뒤 AgentsToZ를 열고 「다른 Mac 화면 보기」를 누르세요.")
    }
}

@MainActor
final class ViewerHandOffWindow {
    let window: NSWindow
    let copy: ViewerHandOffCopy

    init(mainAppRunning: Bool) {
        copy = ViewerHandOffCopy.make(mainAppRunning: mainAppRunning)
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 460, height: 150), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.title = "AgentsToZ Viewer"
        window.isReleasedWhenClosed = false
        let line = NSTextField(wrappingLabelWithString: copy.line)
        line.font = .boldSystemFont(ofSize: 14)
        line.identifier = NSUserInterfaceItemIdentifier("viewer-handoff-line")
        let next = NSTextField(wrappingLabelWithString: copy.next)
        next.textColor = .secondaryLabelColor
        next.identifier = NSUserInterfaceItemIdentifier("viewer-handoff-next")
        // Presentation only: quitting this copy needs no proof, and it opens nothing itself.
        let action = PresentationButton(title: copy.action) {
            if mainAppRunning { ViewerUpdateCheck.requestUpdateAndQuit() } else { NSApp.terminate(nil) }
        }
        action.identifier = NSUserInterfaceItemIdentifier("viewer-handoff-action")
        let column = NSStackView(views: [line, action, next])
        column.orientation = .vertical
        column.alignment = .leading
        column.spacing = 10
        column.edgeInsets = NSEdgeInsets(top: 18, left: 18, bottom: 18, right: 18)
        line.widthAnchor.constraint(equalToConstant: 424).isActive = true
        next.widthAnchor.constraint(equalToConstant: 424).isActive = true
        window.contentView = column
        window.center()
    }

    func show() { window.makeKeyAndOrderFront(nil) }
}
#endif
