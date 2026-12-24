#if os(macOS)
import AppKit
import Foundation
import ScreenControlCore
import Security

/// Which installed Viewer Screen may open for its own community configuration. Pure, so every row of the seal matrix and
/// both install places are checked without a Viewer on disk (ScreenViewerLaunchDecisionTests).
enum ScreenViewerLaunchDecision {
    /// Screen's own configuration: its seal (or the QA build's fixed authority), its pinned runtime anchor, or nothing.
    enum Screen { case sealed(ScreenCommunityAuthority), anchored(digest: String), notConfigured }
    enum Outcome: Equatable { case open, notConfigured, installationRequired }
    enum Place: Equatable { case app(URL), missing, symlink }

    /// /Applications first (1호), then ~/Applications (3호); the first copy that exists is the one, and a link is refused.
    static func place(home: URL, exists: (URL) -> Bool, plain: (URL) -> Bool) -> Place {
        let names = [URL(fileURLWithPath: "/Applications/AgentsToZ Viewer.app"), home.appending(path: "Applications/AgentsToZ Viewer.app")]
        guard let app = names.first(where: exists) else { return .missing }
        return plain(app) ? .app(app) : .symlink
    }
    /// A sealed (or QA) Screen opens only a Viewer whose seal parses to the same origin, profile and key: today's field
    /// comparison, unchanged, except that a Viewer carrying both the seal and the runtime marker (malformed, so it would
    /// itself run unconfigured) is refused. An anchored Screen opens only a runtime-marked Viewer, which then checks its own
    /// pin. A sealed Viewer is never opened by an anchored Screen, nor a runtime one by a sealed Screen.
    static func decide(screen: Screen, viewerInfo: [String: Any]) -> Outcome {
        switch screen {
        case .notConfigured: return .notConfigured
        case .sealed(let authority):
            guard ScreenCommunityTrustAnchor.mode(info: viewerInfo) != .malformed,
                  let configuration = ScreenCommunityBundleConfiguration.parse(info: viewerInfo), configuration.origin == authority.origin,
                  configuration.profileID == authority.profileID,
                  configuration.issuer.x963Representation == authority.issuer.x963Representation else { return .installationRequired }
            return .open
        case .anchored:
            return ScreenCommunityTrustAnchor.mode(info: viewerInfo) == .runtime ? .open : .installationRequired
        }
    }
    /// This process's configuration. A sealed (or QA) build reads only its own Info.plist; a runtime one its resolution.
    static func current(info: [String: Any] = Bundle.main.infoDictionary ?? [:]) -> Screen {
        if ScreenCommunityTrustAnchor.mode(info: info) == .runtime {
            guard case let .anchored(_, digest, _) = ScreenCommunityTrust.resolution(info: info) else { return .notConfigured }
            return .anchored(digest: digest)
        }
        return ScreenCommunityAuthority.configured.map { .sealed($0) } ?? .notConfigured
    }
}

/// Presentation-only launch of an exact installed, same-authority Viewer. No arguments, URL command or session RPC.
@MainActor enum ScreenViewerLauncher {
    static func open(activate:Bool)async throws {
        let screen=ScreenViewerLaunchDecision.current()
        if case .notConfigured=screen {throw ScreenCommunityError.notConfigured}
        let place=ScreenViewerLaunchDecision.place(home:FileManager.default.homeDirectoryForCurrentUser,exists:{FileManager.default.fileExists(atPath:$0.path)},
                                                   plain:{$0.standardizedFileURL==$0.resolvingSymlinksInPath().standardizedFileURL})
        guard case .app(let app)=place,let bundle=Bundle(url:app),
              ScreenViewerLaunchDecision.decide(screen:screen,viewerInfo:bundle.infoDictionary ?? [:]) == .open else {throw ScreenCommunityError.service("VIEWER_INSTALLATION_REQUIRED")}
        var code:SecStaticCode?,requirement:SecRequirement?
        let rule="anchor apple generic and identifier \"com.intenet.agentstozbycs.viewer\" and certificate leaf[subject.OU] = \"DA8QKAQ2C9\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
        guard SecStaticCodeCreateWithPath(app as CFURL,[],&code)==errSecSuccess,let code,SecRequirementCreateWithString(rule as CFString,[],&requirement)==errSecSuccess,let requirement,SecStaticCodeCheckValidity(code,SecCSFlags(rawValue:kSecCSStrictValidate | kSecCSCheckAllArchitectures),requirement)==errSecSuccess else {throw ScreenCommunityError.invalidSignature}
        for running in NSRunningApplication.runningApplications(withBundleIdentifier:"com.intenet.agentstozbycs.viewer") where !running.isTerminated {
            guard running.bundleURL?.resolvingSymlinksInPath().standardizedFileURL==app.standardizedFileURL else {throw ScreenCommunityError.service("OTHER_VIEWER_INSTANCE")}
        }
        let launch=NSWorkspace.OpenConfiguration();launch.activates=activate;launch.createsNewApplicationInstance=false;launch.arguments=[];launch.promptsUserIfNeeded=false
        _=try await NSWorkspace.shared.openApplication(at:app,configuration:launch)
    }
}
#endif
