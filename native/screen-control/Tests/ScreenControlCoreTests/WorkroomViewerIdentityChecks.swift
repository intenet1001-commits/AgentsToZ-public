#if !CORE_CHECKS
import CryptoKit
import ScreenControlCore
import XCTest

final class WorkroomViewerIdentityChecks: XCTestCase {
    func testHintMustMatchTheRegisteredKeyAndRecord() {
        let mac = P256.Signing.PrivateKey().publicKey
        let other = P256.Signing.PrivateKey().publicKey
        let hint = ScreenControlIdentity.fingerprint(of: mac).map { String(format: "%02x", $0) }.joined()
        XCTAssertTrue(ScreenControlIdentity.matchesRegisteredFingerprint(hint, id: hint, publicKey: mac.x963Representation))
        XCTAssertFalse(ScreenControlIdentity.matchesRegisteredFingerprint(hint, id: hint, publicKey: other.x963Representation))
        XCTAssertFalse(ScreenControlIdentity.matchesRegisteredFingerprint(hint, id: "Mac A", publicKey: mac.x963Representation))
        XCTAssertFalse(ScreenControlIdentity.matchesRegisteredFingerprint(hint.uppercased(), id: hint.uppercased(), publicKey: mac.x963Representation))
        XCTAssertFalse(ScreenControlIdentity.matchesRegisteredFingerprint(hint, id: hint, publicKey: Data()))
    }
}
#endif
