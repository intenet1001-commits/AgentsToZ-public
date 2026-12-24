#if os(macOS)
@testable import ScreenControlCore
@testable import ScreenHost
import XCTest

/// Which iOS builds a Mac lets register directly (real-device QA 2026-12-20: the development install was refused).
@MainActor
final class AttestationAppIDTests: XCTestCase {
    private var appIDs: [(String, AppAttestEnvironment)] {
        ScreenService.attestationVerifiers.compactMap { ($0 as? AppAttestVerifier).map { ($0.appID, $0.environment) } }
    }

    func testTheDevelopmentInstallRegistersInEitherEnvironment() {
        for bundle in ["com.intenet.agentstoz.mobile.testflight", "com.intenet.agentstoz.mobile", "com.intenet.agentstoz.mobile.dev"] {
            let environments = appIDs.filter { $0.0 == "DA8QKAQ2C9.\(bundle)" }.map(\.1)
            XCTAssertEqual(environments.count, 2, bundle)
            XCTAssertTrue(environments.contains(.production) && environments.contains(.development), bundle)
        }
    }

    func testTheUSBQAHostIsNotARegistrableApp() {
        XCTAssertFalse(appIDs.contains { $0.0.hasSuffix(".uitesthost") })
        XCTAssertEqual(appIDs.count, ScreenService.attestationAppBundleIDs.count * 2)
    }
}
#endif
