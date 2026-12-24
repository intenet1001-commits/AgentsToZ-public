#if !CORE_CHECKS
import Foundation
import CryptoKit
import XCTest
@testable import ScreenControlCore

final class CommunityPendingRegistrationPresentationChecks: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let expiry: Int64 = 1_800_000_600_000
    private let digest = "012345abcdef" + String(repeating: "0", count: 52)
    func testFreshV2PendingAndLegacyNotEnrolledRetainTheOriginalCodeWithoutGrantingAuthority() throws {
        let original = try XCTUnwrap(CommunityPendingRegistrationPresentation(digest: digest, expiresAt: expiry, waiting: true, at: now))
        XCTAssertEqual(original.code, "0123 45AB CDEF"); XCTAssertEqual(original.expiresAt, expiry)
        XCTAssertTrue(original.preservesPending(afterLegacyError: "NOT_ENROLLED", unifiedRefreshSucceeded: true, legacyCertificateLookupFailed: true, hasAuthorization: false))
        // Repeated legacy lookup failures neither change the comparison nor extend the original ten-minute request.
        let refreshed = try XCTUnwrap(CommunityPendingRegistrationPresentation(digest: digest, expiresAt: expiry, waiting: true, at: now.addingTimeInterval(30)))
        XCTAssertEqual(refreshed, original)
    }
    func testActualRevocationFailedV2OrExistingAuthorizationCannotUseThePendingException() throws {
        let original = try XCTUnwrap(CommunityPendingRegistrationPresentation(digest: digest, expiresAt: expiry, waiting: true, at: now))
        for code in ["REGISTRATION_REVOKED", "REVOKED_IDENTITY", "INVALID_PROOF", "OTHER_COMMUNITY", "DEVICE_KEY_MISSING", "COMMUNITY_NOT_READY"] {
            XCTAssertFalse(original.preservesPending(afterLegacyError: code, unifiedRefreshSucceeded: true, legacyCertificateLookupFailed: true, hasAuthorization: false))
        }
        XCTAssertFalse(original.preservesPending(afterLegacyError: "NOT_ENROLLED", unifiedRefreshSucceeded: false, legacyCertificateLookupFailed: true, hasAuthorization: false))
        XCTAssertFalse(original.preservesPending(afterLegacyError: "NOT_ENROLLED", unifiedRefreshSucceeded: true, legacyCertificateLookupFailed: false, hasAuthorization: false))
        XCTAssertFalse(original.preservesPending(afterLegacyError: "NOT_ENROLLED", unifiedRefreshSucceeded: true, legacyCertificateLookupFailed: true, hasAuthorization: true))
    }
    func testPendingCodeIsHiddenExactlyAtTheOriginalExpiryAndNeverInventedFromMissingState() {
        XCTAssertNotNil(CommunityPendingRegistrationPresentation(digest: digest, expiresAt: expiry, waiting: true, at: now.addingTimeInterval(599.999)))
        XCTAssertNil(CommunityPendingRegistrationPresentation(digest: digest, expiresAt: expiry, waiting: true, at: now.addingTimeInterval(600)))
        XCTAssertNil(CommunityPendingRegistrationPresentation(digest: digest, expiresAt: expiry, waiting: false, at: now))
        XCTAssertNil(CommunityPendingRegistrationPresentation(digest: nil, expiresAt: expiry, waiting: true, at: now))
        XCTAssertNil(CommunityPendingRegistrationPresentation(digest: digest, expiresAt: nil, waiting: true, at: now))
        XCTAssertNil(CommunityPendingRegistrationPresentation(digest: String(repeating: "g", count: 64), expiresAt: expiry, waiting: true, at: now))
    }
    private struct AbsenceFixture {
        let issuer = P256.Signing.PrivateKey(), host = P256.Signing.PrivateKey(), bio = P256.Signing.PrivateKey(), operation = P256.Signing.PrivateKey()
        let profile = UUID().uuidString.lowercased(), device = UUID().uuidString.lowercased(), community = UUID().uuidString.lowercased()
        func authority(origin: String = "https://absence-fixture.workers.dev", issuer: P256.Signing.PublicKey? = nil) throws -> ScreenCommunityAuthority {
            try .init(origin: URL(string: origin)!, issuer: issuer ?? self.issuer.publicKey, profileID: profile)
        }
        func plan(device: String? = nil, operation: Data? = nil) throws -> CommunityAccessPlan {
            try .init(profileId: profile, deviceId: device ?? self.device, name: "iPad / 조회", kind: .mobile,
                hostKey: host.publicKey.x963Representation, biometricKey: bio.publicKey.x963Representation,
                operationKey: operation ?? self.operation.publicKey.x963Representation, capabilities: [.screenView])
        }
        func envelope(at now: Date, request: String) throws -> ScreenCommunityEnvelope {
            let p = try plan(), at = Int64(now.timeIntervalSince1970 * 1000)
            let value: [String: Any] = ["communityId": community, "profileId": profile, "deviceId": device, "planDigest": try p.digest,
                "originalRequestId": NSNull(), "originalRequestHash": NSNull(), "originalIssuedAt": NSNull()]
            let bytes = try JSONSerialization.data(withJSONObject: [2, "registration-absent", request, at, value], options: .withoutEscapingSlashes)
            return .init(payload: ScreenCommunityRequest.base64(bytes), signature: ScreenCommunityRequest.base64(try issuer.signature(for: Data("agentstoz.community-access.response/v2\0".utf8) + bytes).rawRepresentation))
        }
        func proof(at now: Date, authority: ScreenCommunityAuthority? = nil) throws -> CommunityRegistrationAbsence {
            let a = try authority ?? self.authority(), id = UUID().uuidString.lowercased()
            let reply = try CommunityAccessReply.verify(envelope(at: now, request: id), authority: a, requestId: id, now: now)
            guard case .absent(let proof) = try CommunityRegistrationLookup.verify(reply, authority: a, plan: plan(), communityId: community, now: now) else { throw ScreenCommunityError.wrongRequest }
            return proof
        }
    }
    func testVerifiedOwnAbsenceMakesTheUnregisteredApprovalQueueInapplicableWithoutBecomingAManager() throws {
        let f = AbsenceFixture(), plan = try f.plan(), authority = try f.authority(), proof = try f.proof(at: now)
        XCTAssertTrue(CommunityAbsentRegistrationPresentation.confirmsNoMembership(proof, currentPlan: plan, authority: authority,
            afterLegacyError: "NOT_ENROLLED", unifiedRefreshSucceeded: true, legacyCertificateLookupFailed: true, hasAuthorization: false, now: now))
        XCTAssertEqual(CommunityAbsentRegistrationPresentation.approvalQueueMessage, "이 기기는 등록 전이므로 관리자 승인 요청 목록을 조회하지 않습니다.")
        XCTAssertFalse(CommunityAbsentRegistrationPresentation.approvalQueueMessage.contains("조회 실패"))
    }
    func testAbsenceCannotMaskRealFailuresOrAChangedPlanAuthorityOrExpiredObservation() throws {
        let f = AbsenceFixture(), plan = try f.plan(), authority = try f.authority(), proof = try f.proof(at: now)
        func permits(_ candidate: CommunityRegistrationAbsence?, plan candidatePlan: CommunityAccessPlan?, authority candidateAuthority: ScreenCommunityAuthority,
                     code: String = "NOT_ENROLLED", succeeded: Bool = true, lookup: Bool = true, authorized: Bool = false, at: Date? = nil) -> Bool {
            CommunityAbsentRegistrationPresentation.confirmsNoMembership(candidate, currentPlan: candidatePlan, authority: candidateAuthority,
                afterLegacyError: code, unifiedRefreshSucceeded: succeeded, legacyCertificateLookupFailed: lookup, hasAuthorization: authorized, now: at ?? now)
        }
        for code in ["REGISTRATION_REVOKED", "COMMUNITY_NOT_READY", "INVALID_SIGNATURE", "NOT_AUTHORIZED", "NETWORK_UNAVAILABLE", "REQUEST_STILL_POSSIBLE", "RECEIPT_NOT_FOUND"] { XCTAssertFalse(permits(proof, plan: plan, authority: authority, code: code), code) }
        XCTAssertFalse(permits(nil, plan: plan, authority: authority)); XCTAssertFalse(permits(proof, plan: nil, authority: authority))
        XCTAssertFalse(permits(proof, plan: plan, authority: authority, succeeded: false)); XCTAssertFalse(permits(proof, plan: plan, authority: authority, lookup: false)); XCTAssertFalse(permits(proof, plan: plan, authority: authority, authorized: true))
        XCTAssertTrue(permits(proof, plan: plan, authority: authority, at: now.addingTimeInterval(60)))
        XCTAssertFalse(permits(proof, plan: plan, authority: authority, at: now.addingTimeInterval(60.01)))
        XCTAssertTrue(permits(proof, plan: plan, authority: authority, at: now.addingTimeInterval(-5)))
        XCTAssertFalse(permits(proof, plan: plan, authority: authority, at: now.addingTimeInterval(-5.01)))
        XCTAssertFalse(permits(proof, plan: try f.plan(device: UUID().uuidString.lowercased()), authority: authority))
        XCTAssertFalse(permits(proof, plan: try f.plan(operation: P256.Signing.PrivateKey().publicKey.x963Representation), authority: authority))
        XCTAssertFalse(permits(proof, plan: plan, authority: try f.authority(origin: "https://other-fixture.workers.dev")))
        XCTAssertFalse(permits(proof, plan: plan, authority: try f.authority(issuer: P256.Signing.PrivateKey().publicKey)))
    }
    func testAnUnverifiedOrWrongRequestAbsenceCannotEnterTheDisplayOnlyException() throws {
        let f = AbsenceFixture(), id = UUID().uuidString.lowercased(), envelope = try f.envelope(at: now, request: id)
        XCTAssertThrowsError(try CommunityAccessReply.verify(envelope, authority: f.authority(), requestId: UUID().uuidString.lowercased(), now: now))
        let forged = ScreenCommunityEnvelope(payload: envelope.payload, signature: ScreenCommunityRequest.base64(Data(repeating: 0, count: 64)))
        XCTAssertThrowsError(try CommunityAccessReply.verify(forged, authority: f.authority(), requestId: id, now: now))
        // A proof checked under another canonical origin is still rejected by this origin's presentation decision.
        let foreign = try f.proof(at: now, authority: f.authority(origin: "https://other-fixture.workers.dev"))
        XCTAssertFalse(CommunityAbsentRegistrationPresentation.confirmsNoMembership(foreign, currentPlan: try f.plan(), authority: try f.authority(),
            afterLegacyError: "NOT_ENROLLED", unifiedRefreshSucceeded: true, legacyCertificateLookupFailed: true, hasAuthorization: false, now: now))
    }
    func testSamePlanNewRequestStartSuccessAndFailureSupersedeBothDelayedAbsenceBoundaries() throws {
        let f = AbsenceFixture(), plan = try f.plan(), authority = try f.authority(), proof = try f.proof(at: now)
        for boundary in ["own-status response", "legacy certificate response"] {
            for outcome in ["in-flight", "prepared", "failed", "unknown"] {
                var order = CommunityRegistrationPresentationRevision()
                let r1 = order.observation // R1 is suspended at either network boundary.
                let r2 = order.beginRequest() // The proposed plan/digest is deliberately identical.
                XCTAssertEqual(try f.plan().digest, try plan.digest)
                XCTAssertFalse(order.isCurrent(r1), "\(boundary) / \(outcome)")
                XCTAssertFalse(order.isCurrent(r2)) // A background read cannot compete with the request.
                XCTAssertTrue(order.isCurrent(r2, duringOwnRequest: true))
                if outcome != "in-flight" { order.finishRequest(r2) }
                // Completion, failure and unknown all retain R2's ordering; none revive R1.
                XCTAssertFalse(order.isCurrent(r1), "\(boundary) / \(outcome)")
                let decision = CommunityAbsentRegistrationPresentation.disposition(proof, currentPlan: plan, authority: authority,
                    afterLegacyError: "NOT_ENROLLED", unifiedRefreshSucceeded: true, legacyCertificateLookupFailed: true,
                    observationIsCurrent: order.isCurrent(r1), hasNewRegistrationState: outcome == "prepared", now: now)
                XCTAssertEqual(decision, .superseded, "\(boundary) / \(outcome)")
                // In particular this is neither absence cleanup nor the old generic negative cleanup.
                XCTAssertNotEqual(decision, .unregistered); XCTAssertNotEqual(decision, .failure)
            }
        }
    }
    func testCurrentAbsenceCannotClearPreparedJournalOrAcceptedStateFromAnotherRead() throws {
        let f = AbsenceFixture(), plan = try f.plan(), authority = try f.authority(), proof = try f.proof(at: now)
        for state in ["new prepared ID", "unresolved original journal", "accepted authorization"] {
            XCTAssertEqual(CommunityAbsentRegistrationPresentation.disposition(proof, currentPlan: plan, authority: authority,
                afterLegacyError: "NOT_ENROLLED", unifiedRefreshSucceeded: true, legacyCertificateLookupFailed: true,
                observationIsCurrent: true, hasNewRegistrationState: true, now: now), .superseded, state)
        }
        XCTAssertEqual(CommunityAbsentRegistrationPresentation.disposition(proof, currentPlan: plan, authority: authority,
            afterLegacyError: "NOT_ENROLLED", unifiedRefreshSucceeded: true, legacyCertificateLookupFailed: true,
            observationIsCurrent: true, hasNewRegistrationState: false, now: now), .unregistered)
    }
    func testSupersessionNeverReinterpretsNetworkRevocationInvalidIssuerOrMissingProofAsAbsence() throws {
        let f = AbsenceFixture(), plan = try f.plan(), authority = try f.authority(), proof = try f.proof(at: now)
        for code in ["REGISTRATION_REVOKED", "INVALID_SIGNATURE", "NOT_AUTHORIZED", "NETWORK_UNAVAILABLE", "REQUEST_STILL_POSSIBLE"] {
            XCTAssertEqual(CommunityAbsentRegistrationPresentation.disposition(proof, currentPlan: plan, authority: authority,
                afterLegacyError: code, unifiedRefreshSucceeded: true, legacyCertificateLookupFailed: true,
                observationIsCurrent: false, hasNewRegistrationState: true, now: now), .failure)
        }
        for verified in [false, true] {
            XCTAssertEqual(CommunityAbsentRegistrationPresentation.disposition(nil, currentPlan: plan, authority: authority,
                afterLegacyError: "NOT_ENROLLED", unifiedRefreshSucceeded: verified, legacyCertificateLookupFailed: true,
                observationIsCurrent: false, hasNewRegistrationState: true, now: now), .failure)
        }
        XCTAssertEqual(CommunityAbsentRegistrationPresentation.disposition(proof, currentPlan: plan, authority: try f.authority(issuer: P256.Signing.PrivateKey().publicKey),
            afterLegacyError: "NOT_ENROLLED", unifiedRefreshSucceeded: true, legacyCertificateLookupFailed: true,
            observationIsCurrent: true, hasNewRegistrationState: false, now: now), .failure)
    }
    func testLocalInvalidationAndAnOldRequestFinishCannotReleaseANewerRequest() {
        var order = CommunityRegistrationPresentationRevision()
        let old = order.beginRequest()
        order.invalidate()
        let newer = order.beginRequest()
        order.finishRequest(old)
        XCTAssertFalse(order.isCurrent(old, duringOwnRequest: true))
        XCTAssertFalse(order.isCurrent(newer)); XCTAssertTrue(order.isCurrent(newer, duringOwnRequest: true))
        order.finishRequest(newer)
        XCTAssertTrue(order.isCurrent(newer)); XCTAssertFalse(order.isCurrent(old))
    }

    // 1호 iPad (2026-11-07): the card said 「등록 승인을 기다리는 중」 and 「등록 요청 조회 실패」 while the sheet said the
    // request was gone. A "not a member" answer is a membership reply: show the state and the next step, never a wait or a failure.
    func testANotAMemberAnswerNamesTheNextStepAndNeverClaimsAWaitOrAFailedLookup() throws {
        typealias P = CommunityUnregisteredPresentation
        let none = try XCTUnwrap(P.display(afterLegacyError: "NOT_ENROLLED", ownRequestWaiting: false))
        XCTAssertEqual(none.message, P.notRequestedMessage); XCTAssertEqual(none.managementStatus, "이 기기 등록 전")
        XCTAssertEqual(none.approvalQueueStatus, CommunityAbsentRegistrationPresentation.approvalQueueMessage)
        XCTAssertTrue(none.message.contains("등록을 요청하세요")); XCTAssertFalse(none.message.contains("기다리는 중"))
        let unknown = try XCTUnwrap(P.display(afterLegacyError: "NOT_ENROLLED", ownRequestWaiting: nil))
        XCTAssertEqual(unknown.message, P.notEnrolledMessage); XCTAssertEqual(unknown.managementStatus, "이 기기 등록 전")
        XCTAssertTrue(unknown.message.contains("승인해 주세요")); XCTAssertTrue(unknown.message.contains("등록을 요청하세요"))
        XCTAssertFalse(unknown.message.contains("기다리는 중"))
        let waiting = try XCTUnwrap(P.display(afterLegacyError: "NOT_ENROLLED", ownRequestWaiting: true))
        XCTAssertEqual(waiting.message, P.waitingMessage); XCTAssertTrue(waiting.managementStatus.contains("승인 대기"))
        XCTAssertFalse(waiting.message.contains("등록을 요청하세요"))
        for open in [false, nil] as [Bool?] {
            let revoked = try XCTUnwrap(P.display(afterLegacyError: "REGISTRATION_REVOKED", ownRequestWaiting: open))
            XCTAssertEqual(revoked.message, P.revokedMessage); XCTAssertEqual(revoked.managementStatus, "등록 해제됨")
            XCTAssertEqual(revoked.approvalQueueStatus, P.revokedApprovalQueueMessage)
        }
        XCTAssertEqual(P.display(afterLegacyError: "REGISTRATION_REVOKED", ownRequestWaiting: true)?.message, P.revokedWaitingMessage)
        for display in [none, unknown, waiting] + [false, true, nil].compactMap({ P.display(afterLegacyError: "REGISTRATION_REVOKED", ownRequestWaiting: $0) }) {
            for text in [display.message, display.managementStatus, display.approvalQueueStatus] { XCTAssertFalse(text.contains("실패"), text) }
        }
    }
    func testOnlyAMembershipAnswerLeavesTheFailurePresentation() {
        for code in ["COMMUNITY_NOT_READY", "NETWORK_UNAVAILABLE", "INVALID_SIGNATURE", "REQUEST_STILL_POSSIBLE", "REVOKED_IDENTITY", "not_enrolled", ""] {
            for open in [false, true, nil] as [Bool?] { XCTAssertNil(CommunityUnregisteredPresentation.display(afterLegacyError: code, ownRequestWaiting: open), code) }
        }
    }
}
#endif
