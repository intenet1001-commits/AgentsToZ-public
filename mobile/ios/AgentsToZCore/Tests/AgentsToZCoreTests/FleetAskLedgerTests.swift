#if !CORE_CHECKS
@testable import AgentsToZCore
#endif
import Foundation

/// 「등록된 모든 Mac에 같은 질문」 (M3): per-Mac ids under the receiver's 30 s rule, receipt-only recovery of an unknown
/// outcome, and one Mac's failure leaving the other cards as they are.
struct FleetAskLedgerChecks {
    static let t0: Int64 = 1_793_000_000_000
    /// A UUIDv7 stamped with `at`, as `CommunityMobileControlOperation.make` mints it.
    static func uuid7(_ at: Int64, tail: UInt8 = 1) -> String {
        var bytes = [UInt8](repeating: tail, count: 16)
        for index in 0..<6 { bytes[index] = UInt8(truncatingIfNeeded: at >> ((5 - index) * 8)) }
        bytes[6] = (bytes[6] & 15) | 0x70; bytes[8] = (bytes[8] & 63) | 0x80
        return UUID(uuid: (bytes[0],bytes[1],bytes[2],bytes[3],bytes[4],bytes[5],bytes[6],bytes[7],bytes[8],bytes[9],bytes[10],bytes[11],bytes[12],bytes[13],bytes[14],bytes[15])).uuidString.lowercased()
    }
    static let macs = [FleetAskLedger.Mac(deviceID: "mac-1", name: "아젠투지 1호"), .init(deviceID: "mac-2", name: "아젠투지 2호"), .init(deviceID: "mac-3", name: "아젠투지 3호")]
    static func json(_ value: Any) throws -> Data { try JSONSerialization.data(withJSONObject: value) }
    static func page(_ text: String, next: Any = NSNull(), total: Int? = nil) -> [String: Any] { ["text": text, "nextOffset": next, "totalChars": total ?? text.count] }

    func runAll() throws {
        try testQuestionAndMacLimits()
        try testIdsFollowTheThirtySecondRule()
        try testUnknownOnlyReadsTheSameReceipt()
        try testOneMacFailingLeavesTheOthers()
        try testStatusFillsOneCardWithConclusionAndEvidenceLines()
        try testDecodersAcceptOnlyTheExistingShapes()
        try testEffortLabelIsReadOnlyWording()
    }

    /// M5: the other Mac's effort setting in its own words, with the level the host chose; a legacy Mac reports on/off only.
    func testEffortLabelIsReadOnlyWording() throws {
        try checkEqual(MacEffortLabel.text(mode: "auto", auto: true, level: "high"), "에포트 자동 · high")
        try checkEqual(MacEffortLabel.text(mode: "recommend", auto: false, level: nil), "에포트 추천만")
        try checkEqual(MacEffortLabel.text(mode: "off", auto: false, level: ""), "에포트 자동 꺼짐")
        try checkEqual(MacEffortLabel.text(mode: nil, auto: true, level: "medium"), "에포트 자동 · medium")
        try checkEqual(MacEffortLabel.text(mode: nil, auto: false, level: nil), "에포트 자동 꺼짐")
        try checkEqual(MacEffortLabel.text(mode: "기존 설정", auto: false, level: nil), "에포트 기존 설정")
        try checkEqual(MacEffortLabel.changesOnThatMac.contains("그 기기 화면에서만"), true)
    }

    func testQuestionAndMacLimits() throws {
        try checkThrows(try FleetAskLedger(question: "  \n", macs: Self.macs), "empty question")
        try checkThrows(try FleetAskLedger(question: "질문", macs: []), "no Mac")
        try checkThrows(try FleetAskLedger(question: "질문", macs: Self.macs + Self.macs.prefix(1)), "a Mac twice")
        let five = (1...5).map { FleetAskLedger.Mac(deviceID: "m\($0)", name: "\($0)호") }
        try checkThrows(try FleetAskLedger(question: "질문", macs: five), "more than four Macs")
        try checkThrows(try FleetAskLedger(question: String(repeating: "가", count: 3_400), macs: Self.macs), "over 10,000 bytes")
        let ledger = try FleetAskLedger(question: "지금 막힌 일이 있나요?", macs: Self.macs)
        try checkEqual(ledger.unsent, ["mac-1", "mac-2", "mac-3"])
        try checkEqual(ledger.entries.map(\.state), [.ready, .ready, .ready])
    }

    /// Each Mac's id is minted right before its own send. Sending to three Macs one after another, each taking 20 s to
    /// connect, an id minted once up front would be 40 s old by the third Mac — refused here before it can leave.
    func testIdsFollowTheThirtySecondRule() throws {
        var ledger = try FleetAskLedger(question: "질문", macs: Self.macs)
        let upFront = Self.uuid7(Self.t0)
        try ledger.beginSend("mac-1", operationID: upFront, createdAt: Self.t0, context: "ctx-1", now: Self.t0 + 100)
        try checkThrows(try ledger.beginSend("mac-3", operationID: Self.uuid7(Self.t0, tail: 2), createdAt: Self.t0, context: "ctx-3", now: Self.t0 + 40_000), "an id 40 s old") {
            try checkEqual($0 as? FleetAskLedger.FleetAskError, .stale)
        }
        // A stale id changed nothing: still unsent, no id kept.
        try checkEqual(ledger.entry("mac-3")?.state, .ready)
        try checkEqual(ledger.entry("mac-3")?.operationID, nil)
        let fresh = Self.uuid7(Self.t0 + 39_900, tail: 3)
        try ledger.beginSend("mac-3", operationID: fresh, createdAt: Self.t0 + 39_900, context: "ctx-3", now: Self.t0 + 40_000)
        try checkEqual(ledger.entry("mac-3")?.state, .sending)
        // The window's edges: 30 s back and 5 s ahead are admissible, one millisecond more is not.
        try checkTrue(FleetAskLedger.isAdmissible(operationID: Self.uuid7(Self.t0), createdAt: Self.t0, now: Self.t0 + 30_000))
        try checkFalse(FleetAskLedger.isAdmissible(operationID: Self.uuid7(Self.t0), createdAt: Self.t0, now: Self.t0 + 30_001))
        try checkTrue(FleetAskLedger.isAdmissible(operationID: Self.uuid7(Self.t0 + 5_000), createdAt: Self.t0 + 5_000, now: Self.t0))
        try checkFalse(FleetAskLedger.isAdmissible(operationID: Self.uuid7(Self.t0 + 5_001), createdAt: Self.t0 + 5_001, now: Self.t0))
        // The stamp must be the id's own first 48 bits, and only a v7 id counts.
        try checkFalse(FleetAskLedger.isAdmissible(operationID: Self.uuid7(Self.t0), createdAt: Self.t0 + 1, now: Self.t0))
        try checkFalse(FleetAskLedger.isAdmissible(operationID: UUID().uuidString.lowercased(), createdAt: Self.t0, now: Self.t0))
        // A Mac already sent to is not sent to again, fresh id or not.
        try checkThrows(try ledger.beginSend("mac-1", operationID: Self.uuid7(Self.t0 + 1_000, tail: 4), createdAt: Self.t0 + 1_000, context: "ctx-1", now: Self.t0 + 1_000), "second send") {
            try checkEqual($0 as? FleetAskLedger.FleetAskError, .notAllowed)
        }
    }

    /// A request that may have left is never sent again under a new id: an unknown outcome offers only the receipt of the
    /// same id, and an answer for another id is refused.
    func testUnknownOnlyReadsTheSameReceipt() throws {
        var ledger = try FleetAskLedger(question: "질문", macs: Self.macs)
        let id = Self.uuid7(Self.t0)
        try ledger.beginSend("mac-1", operationID: id, createdAt: Self.t0, context: "ctx-1", now: Self.t0)
        try checkEqual(ledger.receiptRequest("mac-1")?.operationID, nil) // Not unknown yet: no receipt offered.
        try ledger.markUnknown("mac-1")
        try checkEqual(ledger.entry("mac-1")?.state, .unknown)
        try checkEqual(ledger.receiptRequest("mac-1")?.operationID, id)
        try checkEqual(ledger.receiptRequest("mac-1")?.createdAt, Self.t0)
        try checkEqual(ledger.unsent, ["mac-2", "mac-3"])
        // No path back to sending: not a new id, not the same id, and not by calling it 「not sent」.
        for later in [Self.uuid7(Self.t0 + 31_000, tail: 9), id] {
            try checkThrows(try ledger.beginSend("mac-1", operationID: later, createdAt: later == id ? Self.t0 : Self.t0 + 31_000, context: "ctx-1", now: Self.t0 + 31_000), "resend") {
                try checkEqual($0 as? FleetAskLedger.FleetAskError, .notAllowed)
            }
        }
        try checkThrows(try ledger.markNotSent("mac-1", reason: "x"), "unknown is not 「not sent」")
        try checkEqual(ledger.statusRequest("mac-1")?.ref, nil) // An answer is not read before the receipt says accepted.
        // A receipt still pending keeps it unknown; one for another id is refused and changes nothing.
        try ledger.receiveReceipt("mac-1", .undetermined(outcome: "pending", operationID: id, createdAt: Self.t0, code: nil))
        try checkEqual(ledger.entry("mac-1")?.state, .unknown)
        try checkThrows(try ledger.receiveReceipt("mac-1", .accepted(ref: Self.uuid7(Self.t0, tail: 7), createdAt: Self.t0)), "other id") {
            try checkEqual($0 as? FleetAskLedger.FleetAskError, .mismatch)
        }
        try checkEqual(ledger.entry("mac-1")?.state, .unknown)
        try ledger.receiveReceipt("mac-1", .accepted(ref: id, createdAt: Self.t0))
        try checkEqual(ledger.entry("mac-1")?.state, .accepted)
        try checkEqual(ledger.receiptRequest("mac-1")?.operationID, nil)
        try checkEqual(ledger.statusRequest("mac-1")?.ref, id)
        try checkEqual(ledger.statusRequest("mac-1")?.context, "ctx-1")
        // An undetermined first answer is unknown too (same id), and a consumed receipt counts as accepted.
        try ledger.beginSend("mac-2", operationID: Self.uuid7(Self.t0, tail: 2), createdAt: Self.t0, context: "ctx-2", now: Self.t0)
        try ledger.receiveSubmit("mac-2", .undetermined(outcome: "unseen", operationID: Self.uuid7(Self.t0, tail: 2), createdAt: Self.t0, code: "BUSY"))
        try checkEqual(ledger.entry("mac-2")?.state, .unknown)
        try ledger.receiveReceipt("mac-2", .consumed(operationID: Self.uuid7(Self.t0, tail: 2), createdAt: Self.t0))
        try checkEqual(ledger.entry("mac-2")?.state, .accepted)
    }

    func testOneMacFailingLeavesTheOthers() throws {
        var ledger = try FleetAskLedger(question: "질문", macs: Self.macs)
        let one = Self.uuid7(Self.t0, tail: 1), three = Self.uuid7(Self.t0 + 5_000, tail: 3)
        try ledger.beginSend("mac-1", operationID: one, createdAt: Self.t0, context: "ctx-1", now: Self.t0)
        try ledger.receiveSubmit("mac-1", .accepted(ref: one, createdAt: Self.t0))
        // Mac 2 could not be reached: nothing left the phone for it.
        try ledger.markNotSent("mac-2", reason: "Mac 2호에 연결하지 못해 보내지 않았습니다.")
        try ledger.beginSend("mac-3", operationID: three, createdAt: Self.t0 + 5_000, context: "ctx-3", now: Self.t0 + 5_000)
        try ledger.receiveSubmit("mac-3", .refused(code: "MOBILE_AGENT_UNAVAILABLE"))
        try checkEqual(ledger.entries.map(\.state), [.accepted, .notSent, .refused])
        try checkEqual(ledger.entry("mac-1")?.operationID, one)
        try checkEqual(ledger.entry("mac-2")?.operationID, nil)
        try checkEqual(ledger.unsent, ["mac-2"])
        // A refused Mac stays refused for this question; the not-sent one may be tried again with a fresh id.
        try checkThrows(try ledger.beginSend("mac-3", operationID: Self.uuid7(Self.t0 + 6_000), createdAt: Self.t0 + 6_000, context: "ctx-3", now: Self.t0 + 6_000), "refused resend")
        let two = Self.uuid7(Self.t0 + 60_000, tail: 2)
        try ledger.beginSend("mac-2", operationID: two, createdAt: Self.t0 + 60_000, context: "ctx-2", now: Self.t0 + 60_000)
        try ledger.markUnknown("mac-2")
        // Mac 2 going unknown left Mac 1 accepted and Mac 3 refused.
        try checkEqual(ledger.entries.map(\.state), [.accepted, .unknown, .refused])
        // A status for Mac 1 never lands on another Mac's card.
        let status = FleetAskLedger.Status(ref: one, state: "completed", createdAt: Self.t0, updatedAt: Self.t0 + 90_000,
            result: .init(text: "막힌 일 없음", nextOffset: nil, totalChars: 6), evidence: .init(text: "", nextOffset: nil, totalChars: 0), message: .init(text: "", nextOffset: nil, totalChars: 0))
        try checkThrows(try ledger.receiveStatus("mac-2", status), "status on an unknown card")
        try ledger.receiveStatus("mac-1", status)
        try checkEqual(ledger.entries.map(\.state), [.answered, .unknown, .refused])
        try checkEqual(ledger.entry("mac-2")?.conclusion, "")
        try checkEqual(ledger.entry("mac-3")?.conclusion, "")
    }

    func testStatusFillsOneCardWithConclusionAndEvidenceLines() throws {
        var ledger = try FleetAskLedger(question: "질문", macs: Self.macs)
        let id = Self.uuid7(Self.t0)
        try ledger.beginSend("mac-1", operationID: id, createdAt: Self.t0, context: "ctx-1", now: Self.t0)
        try ledger.receiveSubmit("mac-1", .accepted(ref: id, createdAt: Self.t0))
        let running = try FleetAskLedger.decodeStatus(try Self.json(["ref": id, "state": "running", "createdAt": Self.t0, "updatedAt": Self.t0 + 1_000,
            "result": Self.page(""), "evidence": Self.page(""), "message": Self.page("")]))
        try ledger.receiveStatus("mac-1", running)
        try checkEqual(ledger.entry("mac-1")?.state, .accepted)
        try checkEqual(FleetAskLedger.progressLabel(ledger.entry("mac-1")?.progress), "답을 쓰는 중")
        let evidence = "[근거]\n- 기억: 기기 · 「배포 절차」 · id:1a2b3c4d5e6f7a8b9c0d1e2f\n- git: ShadowLoop · main · 9f3e2c1 · 변경 0 · ahead 0/behind 2\n\n[미확인] 2호의 테스트 결과"
        let done = try FleetAskLedger.decodeStatus(try Self.json(["ref": id, "state": "completed", "createdAt": Self.t0, "updatedAt": Self.t0 + 5_000,
            "result": Self.page("배포는 막힌 일이 없습니다.", next: 6000, total: 7200), "evidence": Self.page(evidence), "message": Self.page("")]))
        try ledger.receiveStatus("mac-1", done)
        let card = ledger.entry("mac-1")!
        try checkEqual(card.state, .answered)
        try checkEqual(card.conclusion, "배포는 막힌 일이 없습니다.")
        try checkTrue(card.conclusionTruncated)
        try checkEqual(card.evidence, [
            .init(text: "기억: 기기 · 「배포 절차」 · id:1a2b3c4d5e6f7a8b9c0d1e2f", unverified: false),
            .init(text: "git: ShadowLoop · main · 9f3e2c1 · 변경 0 · ahead 0/behind 2", unverified: false),
            .init(text: "2호의 테스트 결과", unverified: true),
        ])
        // An older status read late does not replace the newer answer.
        try ledger.receiveStatus("mac-1", running)
        try checkEqual(ledger.entry("mac-1")?.state, .answered)
        // A status for another ref is refused.
        let other = FleetAskLedger.Status(ref: Self.uuid7(Self.t0, tail: 8), state: "completed", createdAt: Self.t0, updatedAt: Self.t0 + 9_000,
            result: done.result, evidence: done.evidence, message: done.message)
        try checkThrows(try ledger.receiveStatus("mac-1", other), "other ref") { try checkEqual($0 as? FleetAskLedger.FleetAskError, .mismatch) }
        try checkEqual(FleetAskLedger.evidenceLines("").count, 0)
        try checkEqual(FleetAskLedger.evidenceLines(String(repeating: "- 줄\n", count: 60)).count, 40)
    }

    func testDecodersAcceptOnlyTheExistingShapes() throws {
        let id = Self.uuid7(Self.t0)
        try checkEqual(try FleetAskLedger.decodeSubmit(try Self.json(["accepted": true, "ref": id, "createdAt": Self.t0])), .accepted(ref: id, createdAt: Self.t0))
        try checkEqual(try FleetAskLedger.decodeSubmit(try Self.json(["outcome": "pending", "operationId": id, "createdAt": Self.t0])),
                       .undetermined(outcome: "pending", operationID: id, createdAt: Self.t0, code: nil))
        try checkEqual(try FleetAskLedger.decodeSubmit(try Self.json(["outcome": "expired", "operationId": id, "createdAt": Self.t0, "code": "EXPIRED"])),
                       .undetermined(outcome: "expired", operationID: id, createdAt: Self.t0, code: "EXPIRED"))
        try checkEqual(try FleetAskLedger.decodeSubmit(try Self.json(["outcome": "refused", "code": "MOBILE_AGENT_UNAVAILABLE"])), .refused(code: "MOBILE_AGENT_UNAVAILABLE"))
        try checkEqual(try FleetAskLedger.decodeSubmit(try Self.json(["outcome": "consumed", "operationId": id, "createdAt": Self.t0])), .consumed(operationID: id, createdAt: Self.t0))
        // Unknown keys, a false accept, a string time, an upper-case id, a merged summary field: all refused.
        for bad: [String: Any] in [
            ["accepted": true, "ref": id, "createdAt": Self.t0, "summary": "모두 괜찮음"],
            ["accepted": false, "ref": id, "createdAt": Self.t0],
            ["accepted": true, "ref": id, "createdAt": "\(Self.t0)"],
            ["accepted": true, "ref": id.uppercased(), "createdAt": Self.t0],
            ["outcome": "refused", "code": "X", "operationId": id],
            ["outcome": "completed", "operationId": id, "createdAt": Self.t0],
        ] { try checkThrows(try FleetAskLedger.decodeSubmit(try Self.json(bad)), "\(bad)") }
        try checkThrows(try FleetAskLedger.decodeStatus(try Self.json(["ref": id, "state": "completed", "createdAt": Self.t0, "updatedAt": Self.t0,
            "result": Self.page("x"), "evidence": Self.page(""), "message": Self.page(""), "devices": []])), "extra status key")
        try checkThrows(try FleetAskLedger.decodeStatus(try Self.json(["ref": id, "state": "completed", "createdAt": Self.t0, "updatedAt": Self.t0,
            "result": ["text": "x", "nextOffset": 9, "totalChars": 1], "evidence": Self.page(""), "message": Self.page("")])), "offset past the end")
        try checkThrows(try FleetAskLedger.decodeSubmit(Data(repeating: 32, count: 16_001)), "oversized")
    }
}

#if !CORE_CHECKS
import XCTest
final class FleetAskLedgerTests: XCTestCase {
    func testQuestionAndMacLimits() throws { try FleetAskLedgerChecks().testQuestionAndMacLimits() }
    func testIdsFollowTheThirtySecondRule() throws { try FleetAskLedgerChecks().testIdsFollowTheThirtySecondRule() }
    func testUnknownOnlyReadsTheSameReceipt() throws { try FleetAskLedgerChecks().testUnknownOnlyReadsTheSameReceipt() }
    func testOneMacFailingLeavesTheOthers() throws { try FleetAskLedgerChecks().testOneMacFailingLeavesTheOthers() }
    func testStatusFillsOneCardWithConclusionAndEvidenceLines() throws { try FleetAskLedgerChecks().testStatusFillsOneCardWithConclusionAndEvidenceLines() }
    func testDecodersAcceptOnlyTheExistingShapes() throws { try FleetAskLedgerChecks().testDecodersAcceptOnlyTheExistingShapes() }
    func testEffortLabelIsReadOnlyWording() throws { try FleetAskLedgerChecks().testEffortLabelIsReadOnlyWording() }
}
#endif
