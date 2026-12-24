#if !CORE_CHECKS
@testable import AgentsToZCore
#endif

struct CommunityOwnerPolicyReviewChecks {
    func runAll() throws {
        let owner = CommunityOwnerPolicyReview.requirement(version: 2, deviceKind: "desktop", authenticationPolicy: "macos-owner-presence-v1")
        try checkEqual(owner, .macOSOwnerPresence)
        var consent = CommunityOwnerPolicyReview()
        try checkEqual(consent.isConfirmed(digest: "first", requirement: owner), false)
        consent.setConfirmed(true, digest: "first", requirement: owner)
        try checkEqual(consent.isConfirmed(digest: "first", requirement: owner), true)
        try checkEqual(consent.isConfirmed(digest: "changed-policy-or-keys", requirement: owner), false)
        consent.reset()
        try checkEqual(consent.isConfirmed(digest: "first", requirement: owner), false)
        consent.setConfirmed(true, digest: "first", requirement: owner)
        consent.setConfirmed(false, digest: "first", requirement: owner)
        try checkEqual(consent.isConfirmed(digest: "first", requirement: owner), false)
        for (version, kind, policy) in [(2, "mobile", "macos-owner-presence-v1" as String?), (2, "desktop", nil),
            (2, "desktop", "unknown"), (1, "desktop", "macos-owner-presence-v1"), (3, "desktop", "macos-owner-presence-v1")] {
            let invalid = CommunityOwnerPolicyReview.requirement(version: version, deviceKind: kind, authenticationPolicy: policy)
            try checkEqual(invalid, .unsupported)
            consent.setConfirmed(true, digest: "first", requirement: invalid)
            try checkEqual(consent.isConfirmed(digest: "first", requirement: invalid), false)
        }
        for kind in ["desktop", "mobile"] {
            let legacy = CommunityOwnerPolicyReview.requirement(version: 1, deviceKind: kind, authenticationPolicy: nil)
            try checkEqual(legacy, .legacyBiometric)
            try checkEqual(consent.isConfirmed(digest: "legacy", requirement: legacy), true)
        }
    }
}

#if !CORE_CHECKS
import XCTest
final class CommunityOwnerPolicyReviewTests: XCTestCase {
    func testExplicitSignedDesktopPolicyAndFreshReviewConsent() throws { try CommunityOwnerPolicyReviewChecks().runAll() }
}
#endif
