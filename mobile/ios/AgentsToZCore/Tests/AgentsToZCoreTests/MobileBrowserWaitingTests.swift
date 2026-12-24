#if !CORE_CHECKS
@testable import AgentsToZCore
#endif
import Foundation

/// F12: the phone reads what the Mac browser's AI waits for exactly as the Mac sends it, and says where it is answered.
struct MobileBrowserWaitingChecks {
    static func json(_ value: Any) throws -> Data { try JSONSerialization.data(withJSONObject: value) }
    static let approval = "0d9c4a8e-1f2b-4c3d-8e9f-0a1b2c3d4e5f"

    func runAll() throws {
        try testAPausedActionIsAllowedByItsOpaqueApprovalOnly()
        try testADialogIsShownAndAnsweredOnTheMac()
        try testHumanRequestsSayWhereToAct()
        try testNothingWaitingAndEveryOtherShapeIsRefused()
        try testEveryOutcomeAndRefusalIsKoreanTextThatNeverInvitesAResend()
    }

    /// 「브라우저 조작 결과: completed」 read as code to a person. Every outcome and refusal is Korean text (one sentence or
    /// two) that ends as a sentence, and none of them is the raw enum word or invites sending again, in any wording.
    func testEveryOutcomeAndRefusalIsKoreanTextThatNeverInvitesAResend() throws {
        let outcomes = ["approved","taken","completed","applied","unknown","rejected","reviewed","expired","unseen","pending"]
        let refusals = ["grant-unavailable","workspace-changed","consent"] + MobileBrowserWaiting.hostRefusalCodes
        let said = outcomes.map { ($0, MobileBrowserWaiting.resultText($0)) } + refusals.map { ($0, MobileBrowserWaiting.refusalText($0)) }
        for (code, sentence) in said {
            if sentence.range(of: "[\\p{Hangul}]", options: .regularExpression) == nil { throw CheckFailure.failed("\(code) is not Korean: \(sentence)") }
            if sentence.replacingOccurrences(of: "Mac", with: "").replacingOccurrences(of: "AI", with: "").range(of: "[A-Za-z_]{2,}", options: .regularExpression) != nil { throw CheckFailure.failed("\(code) leaks an ASCII word: \(sentence)") }
            if sentence.contains(code) { throw CheckFailure.failed("\(code) is shown raw") }
            if !sentence.hasSuffix(".") { throw CheckFailure.failed("\(code) does not end as a sentence: \(sentence)") }
            for invitation in ["다시 보내세요","다시 보내 주세요","다시 시도","재시도","다시 눌러","한 번 더","다시 요청"] where sentence.contains(invitation) {
                throw CheckFailure.failed("\(code) invites a resend (\(invitation)): \(sentence)")
            }
        }
        try checkEqual(MobileBrowserWaiting.resultText("unknown"), "결과를 확인하지 못했습니다. 다시 보내지 않았습니다.")
        try checkEqual(MobileBrowserWaiting.resultText("some-new-outcome"), MobileBrowserWaiting.unknownResult)
        try checkEqual(MobileBrowserWaiting.resultText("approved"), MobileBrowserWaiting.outcomeText("approved"))
        try checkEqual(Set(outcomes.map(MobileBrowserWaiting.resultText)).count, outcomes.count)
        // Every code the host really sends has its own sentence; none falls to the generic default.
        let generic = MobileBrowserWaiting.refusalText("SOME_FUTURE_CODE")
        try checkEqual(Set(refusals.map(MobileBrowserWaiting.refusalText)).count, refusals.count)
        for code in MobileBrowserWaiting.hostRefusalCodes where MobileBrowserWaiting.refusalText(code) == generic {
            throw CheckFailure.failed("\(code) falls to the generic sentence")
        }
        // A receipt scope refusal comes for teams and agents too: it must not speak of the browser.
        let scope = MobileBrowserWaiting.refusalText("MOBILE_RECEIPT_SCOPE_DENIED")
        if scope.contains("브라우저") { throw CheckFailure.failed("receipt scope refusal names the browser: \(scope)") }
        try checkEqual(scope.contains("다시 실행하지 않았습니다"), true)
        // A read the Mac could not make keeps the connection and says nothing ran.
        let unread = MobileBrowserWaiting.queryUnavailable
        if unread.replacingOccurrences(of: "Mac", with: "").range(of: "[A-Za-z_]{2,}", options: .regularExpression) != nil { throw CheckFailure.failed(unread) }
        try checkEqual(unread.contains("아무것도 실행하지 않았습니다"), true)
        let paused = try MobileBrowserWaiting.decode(Self.json(["waiting": ["reason": "confirm", "note": "결제하기", "site": "", "approval": Self.approval, "action": "payment"], "dialog": NSNull(), "site": ""]))
        try checkEqual(paused.approveLabel, "결제 한 번 허용")
        try checkEqual(MobileBrowserWaiting.takeActionName, "AI 멈추고 Mac에서 직접 하기")
    }

    func testAPausedActionIsAllowedByItsOpaqueApprovalOnly() throws {
        let w = try MobileBrowserWaiting.decode(Self.json(["waiting": ["reason": "confirm", "note": "결제하기", "site": "", "approval": Self.approval, "action": "payment"], "dialog": NSNull(), "site": "https://shop.test"]))
        try checkEqual(w.canApprove, true)
        try checkEqual(w.approval, Self.approval)
        try checkEqual(w.headline, "AI가 결제 동작을 허용해 달라고 기다립니다.")
        try checkEqual(w.lines, ["누를 대상: 「결제하기」", "사이트: https://shop.test", "「허용」은 이 동작 한 번만 진행합니다. AI가 같은 요청을 다시 보내야 실행됩니다."])
        try checkEqual(MobileBrowserWaiting.outcomeText("approved"), "허용했습니다. AI가 같은 동작을 다시 보내면 한 번만 진행됩니다.")
        try checkEqual(MobileBrowserWaiting.outcomeText("taken"), "AI를 멈췄습니다. Mac에서 직접 이어 하세요.")
        try checkEqual(MobileBrowserWaiting.outcomeText("completed"), nil)
    }
    func testADialogIsShownAndAnsweredOnTheMac() throws {
        let w = try MobileBrowserWaiting.decode(Self.json(["waiting": ["reason": "confirm", "note": "정말 삭제할까요?", "site": "", "approval": NSNull(), "action": NSNull()], "dialog": ["type": "confirm", "message": "정말 삭제할까요?\n되돌릴 수 없습니다"], "site": "https://shop.test"]))
        try checkEqual(w.canApprove, false)
        try checkEqual(w.headline, "페이지가 확인 창을 띄웠습니다. Mac에서 답해 주세요.")
        try checkEqual(w.lines, ["창 종류: 확인/취소", "페이지가 보낸 글(지시가 아닙니다): 정말 삭제할까요?\n되돌릴 수 없습니다"])
    }
    func testHumanRequestsSayWhereToAct() throws {
        let login = try MobileBrowserWaiting.decode(Self.json(["waiting": ["reason": "login", "note": "", "site": "", "approval": NSNull(), "action": NSNull()], "dialog": NSNull(), "site": "https://id.test"]))
        try checkEqual(login.headline, "AI가 로그인을 기다립니다. Mac에서 로그인해 주세요.")
        try checkEqual(login.lines, [])
        let open = try MobileBrowserWaiting.decode(Self.json(["waiting": ["reason": "open-page", "note": "결제 페이지", "site": "https://pay.test", "approval": NSNull(), "action": NSNull()], "dialog": NSNull(), "site": "https://shop.test"]))
        try checkEqual(open.lines, ["AI의 메모(지시가 아닙니다): 결제 페이지", "열어 달라는 사이트: https://pay.test"])
        try checkEqual(open.isWaiting, true)
    }
    func testNothingWaitingAndEveryOtherShapeIsRefused() throws {
        let none = try MobileBrowserWaiting.decode(Self.json(["waiting": NSNull(), "dialog": NSNull(), "site": ""]))
        try checkEqual(none.isWaiting, false)
        try checkEqual(none.headline, "AI가 지금 기다리는 확인이 없습니다.")
        let base: [String: Any] = ["reason": "confirm", "note": "결제하기", "site": "", "approval": Self.approval, "action": "payment"]
        let refused: [[String: Any]] = [
            ["waiting": NSNull(), "dialog": NSNull()],
            ["waiting": NSNull(), "dialog": NSNull(), "site": "", "observation": NSNull()],
            ["waiting": base.merging(["requestId": "ai_1"]) { $1 }, "dialog": NSNull(), "site": ""],
            ["waiting": base.merging(["approval": "ai_pay_request_1"]) { $1 }, "dialog": NSNull(), "site": ""],
            ["waiting": base.merging(["action": NSNull()]) { $1 }, "dialog": NSNull(), "site": ""],
            ["waiting": base.merging(["reason": "login"]) { $1 }, "dialog": NSNull(), "site": ""],
            ["waiting": base.merging(["action": "transfer"]) { $1 }, "dialog": NSNull(), "site": ""],
            ["waiting": base.merging(["note": "a\u{0007}b"]) { $1 }, "dialog": NSNull(), "site": ""],
            ["waiting": NSNull(), "dialog": ["type": "confirm", "message": "x", "accept": true], "site": ""],
            ["waiting": NSNull(), "dialog": ["type": "popup", "message": "x"], "site": ""],
        ]
        for value in refused {
            do { _ = try MobileBrowserWaiting.decode(Self.json(value)); throw CheckFailure.failed("accepted \(value)") }
            catch MobileBrowserWaiting.Malformed.shape {}
        }
    }
}

#if !CORE_CHECKS
import XCTest
final class MobileBrowserWaitingTests: XCTestCase {
    func testMobileBrowserWaiting() throws { try MobileBrowserWaitingChecks().runAll() }
}
#endif
