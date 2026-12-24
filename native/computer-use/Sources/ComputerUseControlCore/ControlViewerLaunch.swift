import Foundation

/// AgentsToZ Control's 「AgentsToZ Viewer 열기」 (2026-11-09). It asked LaunchServices for the Viewer by bundle id, which answers
/// with the newest registered copy: the one carried inside AgentsToZ_byCS.app (`Contents/Helpers`) while the installed copy's
/// update waits for the running Viewer to close. That carried copy only hands over to the installed one
/// (screen-control ViewerInstallPlace.swift), so the button opened 「앱 안의 Viewer 사본이 열렸습니다」 instead of the Viewer.
///
/// Control now opens only the installed copy, by the rule the main app and Screen use (screen_helper.rs
/// `installation_places`, ScreenViewerLauncher.swift): the first fixed place holding a plain (not linked) bundle whose signature
/// passes, and never while a Viewer from another place runs (opening would only bring that one forward).
///
/// Pure decisions only: the file checks, the signature check and the launch stay in the app (CommunityControlService.swift).
public enum ControlViewerLaunch {
    public static let bundleIdentifier = "com.intenet.agentstozbycs.viewer"
    public static let installedName = "AgentsToZ Viewer.app"
    /// The installed Viewer's signature, character for character the Viewer's own (`ViewerInstallPlace.requirement`) and
    /// Screen's launcher's.
    public static let requirement = "anchor apple generic and identifier \"com.intenet.agentstozbycs.viewer\" and certificate leaf[subject.OU] = \"DA8QKAQ2C9\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"

    /// The installed places, in the order the main app looks.
    public static func places(home: URL) -> [URL] {
        [URL(fileURLWithPath: "/Applications").appendingPathComponent(installedName),
         home.appendingPathComponent("Applications").appendingPathComponent(installedName)]
    }

    public enum Decision: Equatable {
        case open(URL)
        /// No fixed place holds a plain, signed Viewer.
        case notInstalled
        /// A Viewer from another place (the carried copy, or one with no readable location) is running.
        case otherRunning
    }

    /// `running`: where each running Viewer was launched from, links resolved (nil when the system gives none).
    public static func decide(home: URL, exists: (URL) -> Bool, plain: (URL) -> Bool, signed: (URL) -> Bool,
                              running: [URL?]) -> Decision {
        guard let app = places(home: home).first(where: { exists($0) && plain($0) && signed($0) }) else { return .notInstalled }
        let installed = app.standardizedFileURL
        if running.contains(where: { $0?.standardizedFileURL != installed }) { return .otherRunning }
        return .open(app)
    }

    /// The one sentence under the button for each refusal, naming the button as Control draws it.
    public static let action = "AgentsToZ Viewer 열기"
    public static let notInstalledLine = "설치된 AgentsToZ Viewer를 찾지 못했습니다 · AgentsToZ 앱을 한 번 열면 Viewer가 함께 설치됩니다."
    public static let otherRunningLine = "다른 위치의 AgentsToZ Viewer가 열려 있어 열지 않았습니다 · 그 Viewer를 ⌘Q로 끝낸 뒤 「\(action)」를 다시 누르세요."
    public static let failedLine = "AgentsToZ Viewer를 열지 못했습니다 · 잠시 뒤 「\(action)」를 다시 누르세요."
}
