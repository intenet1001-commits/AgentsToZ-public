#if os(macOS) && !CORE_CHECKS
import CryptoKit
import Foundation
import XCTest
@testable import ScreenControlCore
@testable import ScreenHost

/// Which installed Viewer Screen opens (Phase 1 B8). A sealed Screen keeps today's comparison of origin, profile and key;
/// an anchored one opens only a runtime-marked Viewer; mixed builds never open; the install places are unchanged.
final class ScreenViewerLaunchDecisionTests: XCTestCase {
    typealias D = ScreenViewerLaunchDecision
    private static let seal = ScreenCommunityBundleConfiguration.infoKey, marker = ScreenCommunityBundleConfiguration.runtimeTrustKey
    private static let key = "BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8"
    private static func encoded(_ key: P256.Signing.PublicKey) -> String {
        key.x963Representation.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
    private static let otherKey = encoded(P256.Signing.PrivateKey().publicKey)
    private static func fields(origin: String = "https://fixture.workers.dev", key: String = key,
                               profile: String = "51c574e8-2109-4065-92e0-66523c206fe8") -> [String: Any] {
        ["origin": origin, "issuerPublicKey": key, "profileId": profile]
    }
    /// The seal values of the matrix: one, and the same with each value changed in turn.
    nonisolated(unsafe) private static let seals: [[String: Any]] = [fields(), fields(origin: "https://other.workers.dev"),
                                                 fields(profile: "0f1e2d3c-4b5a-4968-8776-655443322110"), fields(key: otherKey)]
    private func authority(_ fields: [String: Any]) throws -> ScreenCommunityAuthority {
        let config = try XCTUnwrap(ScreenCommunityBundleConfiguration.parse(info: [Self.seal: fields]))
        return try ScreenCommunityAuthority(origin: config.origin, issuer: config.issuer, profileID: config.profileID)
    }
    /// Today's comparison, as ScreenViewerLauncher.swift had it before Phase 1.
    private func today(_ authority: ScreenCommunityAuthority, viewerInfo: [String: Any]) -> Bool {
        guard let configuration = ScreenCommunityBundleConfiguration.parse(info: viewerInfo) else { return false }
        return configuration.origin == authority.origin && configuration.profileID == authority.profileID
            && configuration.issuer.x963Representation == authority.issuer.x963Representation
    }

    func testASealedViewerWithTheSameSealOpensAndAnyDifferentValueDoesNot() throws {
        let screen = D.Screen.sealed(try authority(Self.fields()))
        XCTAssertEqual(D.decide(screen: screen, viewerInfo: [Self.seal: Self.fields()]), .open)
        for (name, viewer) in [("origin", Self.seals[1]), ("profileId", Self.seals[2]), ("issuer", Self.seals[3])] {
            XCTAssertEqual(D.decide(screen: screen, viewerInfo: [Self.seal: viewer]), .installationRequired, name)
        }
    }

    func testEveryRowOfTheSealMatrixDecidesAsTodaysFieldComparison() throws {
        let viewers: [[String: Any]] = Self.seals.map { [Self.seal: $0] } + [[Self.seal: "garbage"], [Self.seal: Self.fields(origin: "https://fixture.workers.dev/")], [:]]
        for screenSeal in Self.seals {
            let authority = try authority(screenSeal)
            for viewer in viewers {
                let decided = D.decide(screen: .sealed(authority), viewerInfo: viewer) == .open
                XCTAssertEqual(decided, today(authority, viewerInfo: viewer), "\(screenSeal) × \(viewer)")
                // The same as "the Viewer is sealed and its seal's digest is the Screen's".
                let digest = ScreenCommunityTrustAnchor.parseAnchor(viewer[Self.seal]).map(ScreenCommunityTrustAnchor.digest)
                XCTAssertEqual(decided, digest != nil && digest == ScreenCommunityTrustAnchor.parseAnchor(screenSeal).map(ScreenCommunityTrustAnchor.digest))
            }
        }
        // A Viewer carrying both the seal and the marker is malformed (it would run unconfigured itself): refused, where
        // today's comparison, which never saw a marker, would have opened it. No sealed owner build carries the marker.
        let malformed: [String: Any] = [Self.seal: Self.fields(), Self.marker: "runtime"]
        XCTAssertTrue(today(try authority(Self.fields()), viewerInfo: malformed))
        XCTAssertEqual(D.decide(screen: .sealed(try authority(Self.fields())), viewerInfo: malformed), .installationRequired)
    }

    func testAnAnchoredScreenOpensOnlyARuntimeViewerAndMixedBuildsNeverOpen() throws {
        let digest = String(repeating: "a", count: 64)
        XCTAssertEqual(D.decide(screen: .anchored(digest: digest), viewerInfo: [Self.marker: "runtime"]), .open)
        for viewer: [String: Any] in [[Self.seal: Self.fields()], [:], [Self.seal: Self.fields(), Self.marker: "runtime"], [Self.marker: "Runtime"]] {
            XCTAssertEqual(D.decide(screen: .anchored(digest: digest), viewerInfo: viewer), .installationRequired, "\(viewer)")
        }
        XCTAssertEqual(D.decide(screen: .sealed(try authority(Self.fields())), viewerInfo: [Self.marker: "runtime"]), .installationRequired,
                       "a sealed Screen never opens a runtime Viewer")
        for viewer: [String: Any] in [[Self.seal: Self.fields()], [Self.marker: "runtime"], [:]] {
            XCTAssertEqual(D.decide(screen: .notConfigured, viewerInfo: viewer), .notConfigured)
        }
        // This test process is an unmarked build: not configured, as `ScreenCommunityAuthority.configured` is nil today.
        guard case .notConfigured = D.current(info: [:]) else { return XCTFail("an unmarked build is not configured") }
    }

    func testTheInstallPlacesAreUnchanged() {
        let home = URL(fileURLWithPath: "/Users/someone"), system = URL(fileURLWithPath: "/Applications/AgentsToZ Viewer.app")
        let user = home.appending(path: "Applications/AgentsToZ Viewer.app")
        func place(_ present: Set<String>, links: Set<String> = []) -> D.Place {
            D.place(home: home, exists: { present.contains($0.path) }, plain: { !links.contains($0.path) })
        }
        XCTAssertEqual(place([system.path]), .app(system), "only /Applications (1호)")
        XCTAssertEqual(place([user.path]), .app(user), "only ~/Applications (3호)")
        XCTAssertEqual(place([system.path, user.path]), .app(system), "both: /Applications first")
        XCTAssertEqual(place([system.path], links: [system.path]), .symlink, "a link is refused")
        XCTAssertEqual(place([system.path, user.path], links: [system.path]), .symlink, "the first copy decides; no fallback past a link")
        XCTAssertEqual(place([]), .missing)
    }

    /// The launcher still checks the plist through the decision, the signature and another running Viewer, in that order.
    func testTheLauncherKeepsItsSignatureAndInstanceChecks() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let source = try String(contentsOf: root.appending(path: "Sources/ScreenHost/ScreenViewerLauncher.swift"), encoding: .utf8)
        let order = ["ScreenViewerLaunchDecision.place(", "ScreenViewerLaunchDecision.decide(screen:screen,viewerInfo:bundle.infoDictionary ?? [:]) == .open",
                     "\"VIEWER_INSTALLATION_REQUIRED\"",
                     "let rule=\"anchor apple generic and identifier \\\"com.intenet.agentstozbycs.viewer\\\" and certificate leaf[subject.OU] = \\\"DA8QKAQ2C9\\\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists\"",
                     "SecStaticCodeCheckValidity(code,SecCSFlags(rawValue:kSecCSStrictValidate | kSecCSCheckAllArchitectures),requirement)",
                     "\"OTHER_VIEWER_INSTANCE\"", "NSWorkspace.shared.openApplication("]
        var from = source.startIndex
        for part in order {
            let found = try XCTUnwrap(source.range(of: part, range: from..<source.endIndex), part)
            from = found.upperBound
        }
        XCTAssertFalse(source.contains("configuration.origin==authority.origin"), "the field comparison lives in the decision now")
    }
}
#endif
