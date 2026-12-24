#if !CORE_CHECKS
@testable import AgentsToZCore
#endif
import CryptoKit
import Foundation

/// 기기 간 결재 on the phone: the Mac's golden bytes, the pinned host key, names from the phone's own list, exact card shapes.
struct CrossDeviceApprovalChecks {
    /// The Mac's own golden file (tests/fixtures), found from this source file up, whether compiled with absolute paths
    /// (mobile/ios/scripts/check-native.ts) or relative ones, or from the repository root it runs in.
    static var fixtureURL: URL {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<8 {
            let candidate = directory.appendingPathComponent("tests/fixtures/cross-device-approval-v1.json")
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
            directory = directory.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: FileManager.default.currentDirectoryPath).appendingPathComponent("tests/fixtures/cross-device-approval-v1.json")
    }

    func runAll() throws {
        try testTheMacsGoldenBytes()
        try testTheMacSignatureNamesAndExpiry()
        try testStrictChallengeAndInboxShapes()
        try testOutcomeTextIsPlainKoreanAndNeverInvitesAResend()
        try testControlKeyDevicesAndCardPresentation()
    }

    static func fixture() throws -> [String: Any] {
        guard let value = try JSONSerialization.jsonObject(with: Data(contentsOf: fixtureURL)) as? [String: Any] else { throw CheckFailure.failed("fixture") }
        return value
    }
    static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    func testTheMacsGoldenBytes() throws {
        let f = try Self.fixture(), c = try CrossDeviceApprovalChallenge.parse(f["challenge"])
        try checkEqual(Self.hex(c.challengeBytes), f["challengeHex"] as? String ?? "")
        try checkEqual(Self.hex(c.decisionBytes(.approve)), f["approveHex"] as? String ?? "")
        try checkEqual(Self.hex(c.decisionBytes(.deny)), f["denyHex"] as? String ?? "")
    }

    func testTheMacSignatureNamesAndExpiry() throws {
        let f = try Self.fixture(), c = try CrossDeviceApprovalChallenge.parse(f["challenge"])
        let mac = P256.Signing.PrivateKey(), other = P256.Signing.PrivateKey()
        let signature = ScreenWorkroomDirect.base64URLEncode(try mac.signature(for: c.challengeBytes).rawRepresentation)
        let devices = [CrossDeviceApprovalKnownDevice(deviceId: c.executorDeviceId, name: "3호", hostKeyX963: mac.publicKey.x963Representation),
                       CrossDeviceApprovalKnownDevice(deviceId: c.originDeviceId, name: "1호", hostKeyX963: nil)]
        let review = try CrossDeviceApprovalReview.review(c, signature: signature, devices: devices, ownKeyFingerprint: c.approverKeyFingerprint, now: c.issuedAt)
        try checkEqual(review.headline, "3호가 1호 부탁으로 ShadowLoop에서 git push origin main · 커밋 3개 하려 합니다")
        try checkFalse(review.duplicateName)
        func refused(_ expected: CrossDeviceApprovalReview.Refusal, _ run: () throws -> CrossDeviceApprovalReview) throws {
            do { _ = try run(); throw CheckFailure.failed("accepted, expected \(expected)") } catch let refusal as CrossDeviceApprovalReview.Refusal { try checkEqual(refusal, expected) }
        }
        // Another key than the one pinned for that Mac, a Mac this phone does not know, another phone's row, an expired one.
        let forged = ScreenWorkroomDirect.base64URLEncode(try other.signature(for: c.challengeBytes).rawRepresentation)
        try refused(.badSignature) { try .review(c, signature: forged, devices: devices, ownKeyFingerprint: c.approverKeyFingerprint, now: c.issuedAt) }
        try refused(.unknownMac) { try .review(c, signature: signature, devices: [devices[1]], ownKeyFingerprint: c.approverKeyFingerprint, now: c.issuedAt) }
        try refused(.notMine) { try .review(c, signature: signature, devices: devices, ownKeyFingerprint: String(repeating: "a", count: 64), now: c.issuedAt) }
        try refused(.expired) { try .review(c, signature: signature, devices: devices, ownKeyFingerprint: c.approverKeyFingerprint, now: c.expiresAt) }
        // The name is this phone's, and a shared name is flagged rather than trusted.
        let twins = devices + [CrossDeviceApprovalKnownDevice(deviceId: "00000000-0000-4000-8000-000000000099", name: "3호", hostKeyX963: nil)]
        try checkTrue(try CrossDeviceApprovalReview.review(c, signature: signature, devices: twins, ownKeyFingerprint: c.approverKeyFingerprint, now: c.issuedAt).duplicateName)
        let unknownOrigin = try CrossDeviceApprovalReview.review(c, signature: signature, devices: [devices[0]], ownKeyFingerprint: c.approverKeyFingerprint, now: c.issuedAt)
        try checkTrue(unknownOrigin.headline.hasPrefix("3호가 등록되지 않은 기기 부탁으로"))
        try checkEqual(CrossDeviceApprovalReview.subject("사무실"), "이")
        try checkEqual(CrossDeviceApprovalReview.subject("MacBook"), "가")
        let command = review.decideCommand(.approve, signature: Data(repeating: 1, count: 64))
        try checkEqual(Set(command.keys), ["kind", "op", "decision"])
        try checkEqual(Set((command["decision"] as? [String: Any] ?? [:]).keys), ["approvalId", "nonce", "decision", "signature"])
    }

    /// 2026-12-11: the Mac signs with its issuer-certified controlKey; a start's task text is folded as unverified.
    func testControlKeyDevicesAndCardPresentation() throws {
        let f = try Self.fixture(), base = f["challenge"] as! [String: Any]
        let mac = P256.Signing.PrivateKey(), phone = P256.Signing.PrivateKey()
        let controlKey = ScreenWorkroomDirect.base64URLEncode(mac.publicKey.x963Representation)
        guard let own = CrossDeviceApprovalPresentation.keyFingerprint(biometricPublicKey: ScreenWorkroomDirect.base64URLEncode(phone.publicKey.x963Representation)) else { throw CheckFailure.failed("fingerprint") }
        try checkEqual(own, Self.hex(Data(SHA256.hash(data: phone.publicKey.x963Representation))))
        try checkEqual(CrossDeviceApprovalPresentation.registrationCode(fingerprint: "abcdef0123"), "ABCD-EF01")
        try checkTrue(CrossDeviceApprovalPresentation.keyFingerprint(biometricPublicKey: "AAAA") == nil)
        let start = try CrossDeviceApprovalChallenge.parse(base.merging(["kind": "start", "action": "start", "tier": "T1", "rootKind": "agent",
            "summary": "ShadowLoop 배포 스크립트를 정리해 주세요", "approverKeyFingerprint": own, "expiresAt": 1_800_000_600_000]) { $1 })
        let signature = ScreenWorkroomDirect.base64URLEncode(try mac.signature(for: start.challengeBytes).rawRepresentation)
        let devices = [CrossDeviceApprovalKnownDevice(deviceId: start.executorDeviceId, name: "3호", controlKey: controlKey),
                       CrossDeviceApprovalKnownDevice(deviceId: start.originDeviceId, name: "1호", controlKey: nil)]
        try checkTrue(devices[0].hostKeyX963 == mac.publicKey.x963Representation)
        try checkTrue(CrossDeviceApprovalKnownDevice(deviceId: "x", name: "x", controlKey: "AAAA").hostKeyX963 == nil)
        let shown = CrossDeviceApprovalPresentation.present(.approve(challenge: start, signature: signature), devices: devices,
                                                            ownKeyFingerprint: own, executorDeviceId: start.executorDeviceId, now: start.issuedAt)
        try checkEqual(shown.kind, .approve)
        try checkEqual(shown.title, "허락할까요?")
        try checkEqual(shown.headline, "3호가 1호 부탁으로 ShadowLoop에서 일을 시작하려 합니다")
        // The sender's words never enter the headline; they are the folded, unverified text.
        try checkFalse(shown.headline.contains("배포 스크립트"))
        try checkEqual(shown.aiText, "ShadowLoop 배포 스크립트를 정리해 주세요")
        try checkTrue(shown.review != nil && shown.refusal == nil)
        try checkEqual(shown.detail, "되돌릴 수 있는 일 · 10분 안에 결정하지 않으면 아무것도 하지 않아요.")
        // Signed by another key than that Mac's controlKey (its Screen host key, say): no buttons.
        let other = ScreenWorkroomDirect.base64URLEncode(try phone.signature(for: start.challengeBytes).rawRepresentation)
        let forged = CrossDeviceApprovalPresentation.present(.approve(challenge: start, signature: other), devices: devices, ownKeyFingerprint: own,
                                                             executorDeviceId: start.executorDeviceId, now: start.issuedAt)
        try checkTrue(forged.review == nil && forged.refusal == .badSignature && forged.aiText == nil)
        // A card for another Mac than the one this phone is connected to is refused even with a valid signature.
        let elsewhere = CrossDeviceApprovalPresentation.present(.approve(challenge: start, signature: signature), devices: devices, ownKeyFingerprint: own,
                                                                executorDeviceId: start.originDeviceId, now: start.issuedAt)
        try checkTrue(elsewhere.review == nil && elsewhere.refusal == .unknownMac)
        let expired = CrossDeviceApprovalPresentation.present(.approve(challenge: start, signature: signature), devices: devices, ownKeyFingerprint: own,
                                                              executorDeviceId: start.executorDeviceId, now: start.expiresAt)
        try checkTrue(expired.review == nil && expired.refusal == .expired)
        // An action card states the Mac's own command in the headline; nothing is folded.
        let action = try CrossDeviceApprovalChallenge.parse(base.merging(["approverKeyFingerprint": own]) { $1 })
        let actionShown = CrossDeviceApprovalPresentation.present(.approve(challenge: action, signature: ScreenWorkroomDirect.base64URLEncode(try mac.signature(for: action.challengeBytes).rawRepresentation)),
                                                                  devices: devices, ownKeyFingerprint: own, executorDeviceId: action.executorDeviceId, now: action.issuedAt)
        try checkTrue(actionShown.aiText == nil && actionShown.headline.contains("git push origin main"))
        let onDevice = CrossDeviceApprovalPresentation.present(.onDevice(approvalId: start.approvalId, taskId: start.taskId, projectLabel: "OPS", summary: "rm -rf build",
            tier: "T3", reason: "truncated", expiresAt: start.expiresAt), devices: devices, ownKeyFingerprint: own, executorDeviceId: start.executorDeviceId, now: start.issuedAt)
        try checkEqual(onDevice.title, "그 기기에서 직접 하셔야 합니다")
        try checkEqual(onDevice.headline, "3호 · OPS")
        try checkEqual(onDevice.aiText, "rm -rf build")
        try checkTrue(onDevice.review == nil && onDevice.detail.contains("그 기기에서 직접"))
        let result = CrossDeviceApprovalPresentation.present(.result(approvalId: start.approvalId, taskId: start.taskId, projectLabel: "OPS", summary: "정리",
            state: "denied", decidedHere: false, at: start.issuedAt), devices: devices, ownKeyFingerprint: own, executorDeviceId: start.executorDeviceId, now: start.issuedAt)
        try checkEqual(result.title, "처리 결과")
        try checkEqual(result.detail, "다른 기기에서 이미 거절했어요.")
        try checkEqual(CrossDeviceApprovalPresentation.aiDisclosureTitle, "AI가 쓴 설명 — 확인되지 않음")
    }

    func testStrictChallengeAndInboxShapes() throws {
        let f = try Self.fixture(), base = f["challenge"] as! [String: Any]
        let refused: [[String: Any]] = [
            base.merging(["extra": 1]) { $1 }, base.merging(["rootKind": "agent"]) { $1 }, base.merging(["expiresAt": 1_800_001_800_001]) { $1 },
            base.merging(["kind": "start"]) { $1 }, base.merging(["summary": "조용\u{202E}한 변경"]) { $1 }, base.merging(["summary": "Cafe\u{0301}"]) { $1 },
            base.merging(["grantRevision": true]) { $1 }, base.merging(["action": "shell"]) { $1 }, base.merging(["originDeviceId": base["executorDeviceId"]!]) { $1 },
        ]
        for value in refused {
            do { _ = try CrossDeviceApprovalChallenge.parse(value); throw CheckFailure.failed("accepted \(value)") } catch CrossDeviceApprovalChallenge.Malformed.shape {}
        }
        let signature = String(repeating: "A", count: 86)
        let inbox: [String: Any] = ["registered": true, "approvals": [
            ["card": "approve", "approvalId": base["approvalId"]!, "nonce": base["nonce"]!, "challenge": base, "signature": signature],
            ["card": "on-device", "approvalId": base["approvalId"]!, "taskId": base["taskId"]!, "projectLabel": "P", "summary": "S", "tier": "T3", "reason": "truncated", "expiresAt": 1],
            ["card": "result", "approvalId": base["approvalId"]!, "taskId": base["taskId"]!, "projectLabel": "P", "summary": "S", "state": "approved", "decidedHere": false, "at": 1],
        ]]
        let decoded = try CrossDeviceApprovalCard.decodeInbox(try JSONSerialization.data(withJSONObject: inbox))
        try checkTrue(decoded.registered)
        try checkEqual(decoded.cards.count, 3)
        for bad in [["registered": false, "approvals": inbox["approvals"]!], ["registered": true, "approvals": [["card": "grant"]]],
                    inbox.merging(["more": 1]) { $1 }, ["registered": true, "approvals": [["card": "approve", "approvalId": base["approvalId"]!, "nonce": base["nonce"]!, "challenge": base, "signature": "x"]]]] as [[String: Any]] {
            do { _ = try CrossDeviceApprovalCard.decodeInbox(try JSONSerialization.data(withJSONObject: bad)); throw CheckFailure.failed("accepted \(bad)") }
            catch CrossDeviceApprovalChallenge.Malformed.shape {}
        }
    }

    func testOutcomeTextIsPlainKoreanAndNeverInvitesAResend() throws {
        let said = CrossDeviceApprovalCard.states.flatMap { state in [true, false, nil].map { CrossDeviceApprovalText.result(state, decidedHere: $0) } }
            + ["truncated", "irreversible"].map(CrossDeviceApprovalText.onDevice)
            + [.unknownMac, .badSignature, .notMine, .expired].map(CrossDeviceApprovalText.refusal)
        for sentence in said {
            if sentence.range(of: "[\\p{Hangul}]", options: .regularExpression) == nil { throw CheckFailure.failed("not Korean: \(sentence)") }
            if sentence.replacingOccurrences(of: "Mac", with: "").range(of: "[A-Za-z_]{2,}", options: .regularExpression) != nil { throw CheckFailure.failed("ASCII word: \(sentence)") }
            for invitation in ["다시 보내", "다시 시도", "재시도", "한 번 더", "다시 요청"] where sentence.contains(invitation) { throw CheckFailure.failed("invites a resend: \(sentence)") }
        }
        try checkEqual(CrossDeviceApprovalText.result("approved", decidedHere: false), "다른 기기에서 이미 승인했어요.")
    }
}

#if !CORE_CHECKS
import XCTest
final class CrossDeviceApprovalTests: XCTestCase {
    func testCrossDeviceApproval() throws { try CrossDeviceApprovalChecks().runAll() }
}
#endif
