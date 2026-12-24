#if !CORE_CHECKS
import CryptoKit
import XCTest
@testable import ScreenControlCore

final class CommunityEnrollmentConfirmationTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func plan(name: String = "Mac3", capabilities: [CommunityCapability] = [.screenView]) throws -> CommunityAccessPlan {
        try CommunityAccessPlan(profileId: UUID().uuidString.lowercased(), deviceId: UUID().uuidString.lowercased(), name: name, kind: .desktop,
            hostKey: P256.Signing.PrivateKey().publicKey.x963Representation, biometricKey: P256.Signing.PrivateKey().publicKey.x963Representation,
            operationKey: P256.Signing.PrivateKey().publicKey.x963Representation, capabilities: capabilities)
    }
    private func review(_ plan: CommunityAccessPlan, id: String = UUID().uuidString.lowercased(), admin: String = UUID().uuidString.lowercased(), challenge: String = "challenge-a", revision: Int64 = 1, digest: String? = nil, expiresAt: Int64 = 1_800_000_060_000) throws -> CommunityAccessReview {
        CommunityAccessReview(plan: plan, planId: id, admin: admin, digest: try digest ?? plan.digest, challenge: challenge, revision: revision, expiresAt: expiresAt)
    }
    func testBothSidesFormatExactly48BitsFromTheCompleteDigest() {
        let digest = "012345abcdef" + String(repeating: "0", count: 52)
        XCTAssertEqual(CommunityEnrollmentCode.formatted(digest: digest), "0123 45AB CDEF")
        XCTAssertNil(CommunityEnrollmentCode.formatted(digest: String(digest.prefix(12))))
        XCTAssertNil(CommunityEnrollmentCode.formatted(digest: digest.uppercased()))
        XCTAssertNil(CommunityEnrollmentCode.formatted(digest: String(repeating: "g", count: 64)))
    }
    func testConfirmationCannotMoveToAnotherPlanChallengeRevisionOrAdministrator() throws {
        let plan = try plan(), first = try review(plan)
        var confirmation = CommunityEnrollmentConfirmation()
        XCTAssertFalse(confirmation.isConfirmed(for: first, now: now))
        confirmation.setConfirmed(true, for: first, now: now)
        XCTAssertTrue(confirmation.isConfirmed(for: first, now: now))
        for replacement in [
            try review(plan, admin: first.admin, challenge: first.challenge),
            try review(plan, id: first.planId, admin: first.admin, challenge: "challenge-b"),
            try review(plan, id: first.planId, admin: first.admin, challenge: first.challenge, revision: 2),
            try review(plan, id: first.planId, challenge: first.challenge),
            try review(plan, id: first.planId, admin: first.admin, challenge: first.challenge, expiresAt: first.expiresAt + 1)
        ] { XCTAssertFalse(confirmation.isConfirmed(for: replacement, now: now)) }
        confirmation.reset(); XCTAssertFalse(confirmation.isConfirmed(for: first, now: now))
        confirmation.setConfirmed(true, for: first, now: now); confirmation.setConfirmed(false, for: first, now: now)
        XCTAssertFalse(confirmation.isConfirmed(for: first, now: now))
    }
    func testExpiryAndSameDisplayCodeDoNotAuthorizeAChangedFullDigest() throws {
        let plan = try plan(), first = try review(plan)
        var confirmation = CommunityEnrollmentConfirmation()
        confirmation.setConfirmed(true, for: first, now: now)
        XCTAssertFalse(confirmation.isConfirmed(for: first, now: now.addingTimeInterval(60)))
        let replacementDigest = String(first.digest.prefix(12)) + String(repeating: first.digest.suffix(52) == String(repeating: "0", count: 52) ? "1" : "0", count: 52)
        let impostor = try review(plan, id: first.planId, admin: first.admin, challenge: first.challenge, digest: replacementDigest)
        XCTAssertEqual(CommunityEnrollmentCode.formatted(digest: impostor.digest), CommunityEnrollmentCode.formatted(digest: first.digest))
        XCTAssertFalse(confirmation.isConfirmed(for: impostor, now: now))
        confirmation.setConfirmed(true, for: impostor, now: now)
        XCTAssertFalse(confirmation.isConfirmed(for: impostor, now: now))
        let changed = try review(self.plan(name: "Mac3", capabilities: [.screenView, .screenControl]), id: first.planId, admin: first.admin, challenge: first.challenge)
        XCTAssertFalse(confirmation.isConfirmed(for: changed, now: now))
    }
    // Revision 5 (2026-11-07, the person chose 「One tap」): the code comparison only when the name could point at two devices.
    func testOneTapUnlessTheNameIsAmbiguousOrManagementChanges() throws {
        let host = P256.Signing.PrivateKey().publicKey.x963Representation
        let own = try CommunityAccessPlan(profileId: UUID().uuidString.lowercased(), deviceId: UUID().uuidString.lowercased(), name: "1호", kind: .desktop,
            hostKey: host, biometricKey: P256.Signing.PrivateKey().publicKey.x963Representation,
            operationKey: P256.Signing.PrivateKey().publicKey.x963Representation, capabilities: [.screenView, .screenControl])
        let plain = try review(own)
        let other = CommunityEnrollmentComparison.Member(name: "2호", hostKey: P256.Signing.PrivateKey().publicKey.x963Representation)
        // A new name, or the same device asking again (its own key), is one tap.
        XCTAssertEqual(CommunityEnrollmentComparison.judge(review: plain, pendingNames: ["1호"], members: [other]), .notNeeded)
        XCTAssertEqual(CommunityEnrollmentComparison.judge(review: plain, pendingNames: ["1호"], members: [other, .init(name: "1호", hostKey: host)]), .notNeeded)
        XCTAssertTrue(CommunityEnrollmentConfirmation.isApprovable(plain, now: now))
        XCTAssertFalse(CommunityEnrollmentConfirmation.isApprovable(plain, now: now.addingTimeInterval(60)), "an expired review is never approvable")
        // A look-alike: a member already named like it (spaces and letter case ignored) with another key, or two such requests.
        let lookAlike = CommunityEnrollmentComparison.Member(name: " 1 호", hostKey: P256.Signing.PrivateKey().publicKey.x963Representation)
        XCTAssertEqual(CommunityEnrollmentComparison.judge(review: plain, pendingNames: ["1호"], members: [other, lookAlike]), .nameMatchesOtherDevice)
        XCTAssertEqual(CommunityEnrollmentComparison.judge(review: plain, pendingNames: ["1호", "1 호"], members: [other]), .duplicatePending)
        // No member list read: compare (fail closed). A management-role change always compares.
        XCTAssertEqual(CommunityEnrollmentComparison.judge(review: plain, pendingNames: ["1호"], members: nil), .membersUnknown)
        for verdict in [CommunityEnrollmentComparison.nameMatchesOtherDevice, .duplicatePending, .membersUnknown, .managementChange] {
            XCTAssertTrue(verdict.required); XCTAssertNotNil(verdict.reason)
        }
        XCTAssertFalse(CommunityEnrollmentComparison.notNeeded.required); XCTAssertNil(CommunityEnrollmentComparison.notNeeded.reason)
    }
}
#endif
