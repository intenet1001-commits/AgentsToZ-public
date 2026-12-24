#if !CORE_CHECKS
import Foundation
import ScreenControlCore
import XCTest

final class PublicEnrollmentScopeTests: XCTestCase {
    private let project = "https://example-project.supabase.co"
    private let portal = "https://portal.example.test"
    private let fields = [
        "subject": "00000000-0000-4000-8000-000000000001", "host": "00000000-0000-4000-8000-000000000002",
        "controller": "00000000-0000-4000-8000-000000000003", "profileId": "00000000-0000-4000-8000-000000000004",
        "screenFingerprint": String(repeating:"b",count:64), "anchorDigest": String(repeating:"a",count:64)
    ]
    func testReopenSameProjectAndIsolateEveryIndependentCoordinate() throws {
        let original = try XCTUnwrap(PublicEnrollmentScope(project:project,portal:portal,fields:fields))
        XCTAssertEqual(original.publicFields,fields)
        XCTAssertEqual(original,PublicEnrollmentScope(project:project,portal:portal,fields:original.publicFields))
        var ids = Set([original.id])
        for key in fields.keys {
            var changed = fields
            changed[key] = (key == "anchorDigest" || key == "screenFingerprint") ? String(repeating:"c",count:64) : UUID().uuidString.lowercased()
            XCTAssertTrue(ids.insert(try XCTUnwrap(PublicEnrollmentScope(project:project,portal:portal,fields:changed)).id).inserted)
        }
        XCTAssertTrue(ids.insert(try XCTUnwrap(PublicEnrollmentScope(project:"https://other.example.test",portal:portal,fields:fields)).id).inserted)
        XCTAssertTrue(ids.insert(try XCTUnwrap(PublicEnrollmentScope(project:project,portal:"https://elsewhere.example.test",fields:fields)).id).inserted)
        XCTAssertNotEqual(original.keychainService,"com.intenet.agentstoz.mobile.screen-community")
    }

    func testBuildGateAndRejectedPartialOrNonCanonicalReceipts() {
        let bundle = "com.intenet.agentstoz.mobile"
        let runtime = ["AgentsToZCommunityTrustV1":"runtime"]
        XCTAssertTrue(PublicEnrollmentScope.available(in:runtime,bundleID:bundle))
        for key in ["AgentsToZCommunityQA", "AgentsToZScreenCommunityQA", ScreenCommunityBundleConfiguration.infoKey] {
            XCTAssertFalse(PublicEnrollmentScope.available(in:runtime.merging([key:"malformed"]) { $1 },bundleID:bundle))
        }
        XCTAssertFalse(PublicEnrollmentScope.available(in:runtime,bundleID:bundle+".testflight"))
        XCTAssertFalse(PublicEnrollmentScope.available(in:[:],bundleID:bundle))
        for bad in ["http://local.test","https://other.test/path","https://a:b@example.test","https://example.test?key=y"] {
            XCTAssertNil(PublicEnrollmentScope(project:bad,portal:portal,fields:fields))
        }
        var malformed=fields; malformed["anchorDigest"]=String(repeating:"A",count:64)
        XCTAssertNil(PublicEnrollmentScope(project:project,portal:portal,fields:malformed))
        malformed=fields;malformed["subject"]=nil
        XCTAssertNil(PublicEnrollmentScope(project:project,portal:portal,fields:malformed))
    }
}
#endif
