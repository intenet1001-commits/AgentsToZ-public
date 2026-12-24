import Foundation

/// 「등록된 모든 Mac에 같은 질문」 (iOS `CommunityActionsView`, M3 · 2026-11-05) without the network: one existing
/// `mobile-agent` submit per selected Mac, each with its own operation id, and one answer card per Mac. No protocol change —
/// the shapes decoded here are the ones the Mac already sends (src/communityMobileAgent.ts), checked as strictly as
/// `CommunityActions.swift` checks them for one Mac.
///
/// What this type holds (FleetAskLedgerTests):
/// - **Fresh ids only.** A receiver refuses an id minted more than 30 s before (or 5 s after) its own clock, so each Mac's id
///   is minted right before that Mac's send, and checked against the same window here before it may leave.
/// - **One send per Mac per question.** Once a request may have left the phone it is never sent again under a new id: an
///   unknown outcome only re-reads the receipt of the same id. Only a send that provably never left (`markNotSent`) may be
///   tried again with a fresh id.
/// - **Each Mac on its own.** Every transition names one Mac; one Mac failing never changes another Mac's card. There is no
///   merged summary.
public struct FleetAskLedger: Sendable, Equatable {
    /// The receiver's admission window (`CommunityMobileControlOperation.isAdmissible`, native/screen-control).
    public static let admissionPastMs: Int64 = 30_000
    public static let admissionFutureMs: Int64 = 5_000
    /// Asked of at most four Macs at once (design Q11): each one is a separate OPS run on that Mac.
    public static let maximumMacs = 4
    /// The OPS request text limit on the Mac (`OPS_REQUEST_MAX_TEXT_BYTES`, src/opsRequestProtocol.ts).
    public static let maximumQuestionBytes = 10_000
    static let maximumEvidenceLines = 40

    public struct Mac: Sendable, Equatable {
        public let deviceID: String, name: String
        public init(deviceID: String, name: String) { self.deviceID = deviceID; self.name = name }
    }
    public enum State: String, Sendable, Equatable {
        /// Selected; nothing sent yet.
        case ready
        /// An id passed the freshness check and the request may be on its way.
        case sending
        /// The Mac took the request; its OPS has not finished.
        case accepted
        /// The OPS finished (completed or failed) and its answer was read.
        case answered
        /// It is not known whether the Mac took it. Only the original receipt may be read.
        case unknown
        /// The Mac refused it; nothing ran there.
        case refused
        /// Provably never left this phone (no connection, no OPS target). May be tried again.
        case notSent
    }
    public struct EvidenceLine: Sendable, Equatable {
        public let text: String
        /// `[미확인]` — something the answering OPS says it could not check.
        public let unverified: Bool
        public init(text: String, unverified: Bool) { self.text = text; self.unverified = unverified }
    }
    public struct Entry: Sendable, Equatable, Identifiable {
        public let deviceID: String, name: String
        public internal(set) var state: State = .ready
        public internal(set) var operationID: String?
        public internal(set) var createdAt: Int64?
        public internal(set) var context: String?
        /// The OPS request state on that Mac (`queued` … `completed`), as last read.
        public internal(set) var progress: String?
        public internal(set) var conclusion = ""
        public internal(set) var conclusionTruncated = false
        public internal(set) var evidence: [EvidenceLine] = []
        public internal(set) var evidenceTruncated = false
        /// The Mac's own message, or what this phone can say about the card.
        public internal(set) var note = ""
        public internal(set) var updatedAt: Int64?
        public var id: String { deviceID }
    }
    public enum FleetAskError: Error, Equatable {
        case invalidQuestion, invalidMacs, unknownMac, stale, notAllowed, mismatch, malformed
    }
    public enum SubmitOutcome: Sendable, Equatable {
        case accepted(ref: String, createdAt: Int64)
        case undetermined(outcome: String, operationID: String, createdAt: Int64, code: String?)
        /// A receipt only: the original request was accepted and its result already acknowledged.
        case consumed(operationID: String, createdAt: Int64)
        case refused(code: String)
    }
    public struct Page: Sendable, Equatable {
        public let text: String, nextOffset: Int?, totalChars: Int
    }
    public struct Status: Sendable, Equatable {
        public let ref: String, state: String, createdAt: Int64, updatedAt: Int64
        public let result: Page, evidence: Page, message: Page
    }

    public let question: String
    public private(set) var entries: [Entry]

    public init(question: String, macs: [Mac]) throws {
        let trimmed = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, question.utf8.count <= Self.maximumQuestionBytes, Self.plainText(question) else { throw FleetAskError.invalidQuestion }
        guard !macs.isEmpty, macs.count <= Self.maximumMacs, Set(macs.map(\.deviceID)).count == macs.count,
              macs.allSatisfy({ !$0.deviceID.isEmpty && !$0.name.isEmpty }) else { throw FleetAskError.invalidMacs }
        self.question = question
        entries = macs.map { Entry(deviceID: $0.deviceID, name: $0.name) }
    }

    public func entry(_ deviceID: String) -> Entry? { entries.first { $0.deviceID == deviceID } }
    /// Macs still to send to, in the order they were chosen.
    public var unsent: [String] { entries.filter { $0.state == .ready || $0.state == .notSent }.map(\.deviceID) }

    /// The receiver's rule, restated: a UUIDv7 whose first 48 bits are `createdAt`, minted at most 30 s before `now`.
    public static func isAdmissible(operationID: String, createdAt: Int64, now: Int64) -> Bool {
        guard wellFormed(operationID: operationID, createdAt: createdAt) else { return false }
        return createdAt >= now - admissionPastMs && createdAt <= now + admissionFutureMs
    }
    static func wellFormed(operationID: String, createdAt: Int64) -> Bool {
        guard operationID.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", options: .regularExpression) != nil,
              let stamp = Int64(operationID.replacingOccurrences(of: "-", with: "").prefix(12), radix: 16) else { return false }
        return stamp == createdAt
    }

    /// Right before dispatch: the id just minted for this Mac. A stale id changes nothing (mint another; nothing left).
    public mutating func beginSend(_ deviceID: String, operationID: String, createdAt: Int64, context: String, now: Int64) throws {
        let index = try position(deviceID)
        guard entries[index].state == .ready || entries[index].state == .notSent else { throw FleetAskError.notAllowed }
        guard !context.isEmpty else { throw FleetAskError.malformed }
        guard Self.isAdmissible(operationID: operationID, createdAt: createdAt, now: now) else { throw FleetAskError.stale }
        entries[index].state = .sending
        entries[index].operationID = operationID
        entries[index].createdAt = createdAt
        entries[index].context = context
        entries[index].note = ""
    }
    /// Nothing left the phone for this Mac (before the journal entry and the dispatch). It may be tried again later.
    public mutating func markNotSent(_ deviceID: String, reason: String) throws {
        let index = try position(deviceID)
        guard [.ready, .notSent, .sending].contains(entries[index].state) else { throw FleetAskError.notAllowed }
        entries[index].state = .notSent
        entries[index].operationID = nil
        entries[index].createdAt = nil
        entries[index].note = reason
    }
    /// The request may have left and no answer came. From here only `receiptRequest` is offered.
    public mutating func markUnknown(_ deviceID: String) throws {
        let index = try position(deviceID)
        guard entries[index].state == .sending else { throw FleetAskError.notAllowed }
        entries[index].state = .unknown
        entries[index].note = "결과를 확정하지 못했습니다 · 다시 보내지 않고 원래 요청의 결과만 조회합니다."
    }
    public mutating func receiveSubmit(_ deviceID: String, _ outcome: SubmitOutcome) throws {
        let index = try position(deviceID)
        guard entries[index].state == .sending else { throw FleetAskError.notAllowed }
        try apply(outcome, at: index)
    }
    /// The only thing an unknown card may do: read the receipt of the same id. Nil for every other state.
    public func receiptRequest(_ deviceID: String) -> (operationID: String, createdAt: Int64)? {
        guard let entry = entry(deviceID), entry.state == .unknown, let id = entry.operationID, let at = entry.createdAt else { return nil }
        return (id, at)
    }
    public mutating func receiveReceipt(_ deviceID: String, _ outcome: SubmitOutcome) throws {
        let index = try position(deviceID)
        guard entries[index].state == .unknown else { throw FleetAskError.notAllowed }
        try apply(outcome, at: index)
    }
    /// What the status query names: that Mac's OPS context and the original id (the Mac's `ref`).
    public func statusRequest(_ deviceID: String) -> (context: String, ref: String)? {
        guard let entry = entry(deviceID), entry.state == .accepted || entry.state == .answered,
              let ref = entry.operationID, let context = entry.context else { return nil }
        return (context, ref)
    }
    public mutating func receiveStatus(_ deviceID: String, _ status: Status) throws {
        let index = try position(deviceID)
        guard entries[index].state == .accepted || entries[index].state == .answered else { throw FleetAskError.notAllowed }
        guard status.ref == entries[index].operationID else { throw FleetAskError.mismatch }
        if let seen = entries[index].updatedAt, status.updatedAt < seen { return } // An older answer never replaces a newer one.
        entries[index].progress = status.state
        entries[index].updatedAt = status.updatedAt
        entries[index].conclusion = status.result.text
        entries[index].conclusionTruncated = status.result.nextOffset != nil
        let lines = Self.evidenceLines(status.evidence.text)
        entries[index].evidence = lines
        entries[index].evidenceTruncated = status.evidence.nextOffset != nil || lines.count >= Self.maximumEvidenceLines
        entries[index].note = status.message.text
        entries[index].state = ["completed", "failed"].contains(status.state) ? .answered : .accepted
    }

    private mutating func apply(_ outcome: SubmitOutcome, at index: Int) throws {
        guard let id = entries[index].operationID, let at = entries[index].createdAt else { throw FleetAskError.notAllowed }
        switch outcome {
        case let .accepted(ref, createdAt), let .consumed(ref, createdAt):
            guard ref == id, createdAt == at else { throw FleetAskError.mismatch }
            entries[index].state = .accepted
            entries[index].note = "Mac의 OPS가 질문을 받았습니다. 답은 「답 확인」으로 읽습니다."
        case let .undetermined(outcome, operationID, createdAt, _):
            guard operationID == id, createdAt == at else { throw FleetAskError.mismatch }
            entries[index].state = .unknown
            entries[index].note = "작업 상태: \(outcome) · 원래 요청의 결과만 조회할 수 있습니다."
        case .refused:
            entries[index].state = .refused
            entries[index].note = "Mac이 이 질문을 받지 않았습니다. 그 Mac의 기능 허용과 OPS를 확인하세요."
        }
    }
    private func position(_ deviceID: String) throws -> Int {
        guard let index = entries.firstIndex(where: { $0.deviceID == deviceID }) else { throw FleetAskError.unknownMac }
        return index
    }

    // MARK: Reading what a Mac answers (the existing mobile-agent shapes, nothing added)

    public static func decodeSubmit(_ data: Data) throws -> SubmitOutcome {
        let value = try object(data)
        if value["accepted"] != nil {
            try exact(value, ["accepted", "ref", "createdAt"])
            guard try bool(value["accepted"]) else { throw FleetAskError.malformed }
            let ref = try id(value["ref"]), createdAt = try integer(value["createdAt"])
            guard wellFormed(operationID: ref, createdAt: createdAt) else { throw FleetAskError.malformed }
            return .accepted(ref: ref, createdAt: createdAt)
        }
        guard let outcome = value["outcome"] as? String else { throw FleetAskError.malformed }
        switch outcome {
        case "pending", "unknown", "expired", "unseen":
            try exact(value, value["code"] == nil ? ["outcome", "operationId", "createdAt"] : ["outcome", "operationId", "createdAt", "code"])
            let code = try value["code"].map { try text($0, maximum: 80) }
            return .undetermined(outcome: outcome, operationID: try id(value["operationId"]), createdAt: try integer(value["createdAt"]), code: code)
        case "consumed":
            try exact(value, ["outcome", "operationId", "createdAt"])
            return .consumed(operationID: try id(value["operationId"]), createdAt: try integer(value["createdAt"]))
        case "refused":
            try exact(value, ["outcome", "code"])
            return .refused(code: try text(value["code"], maximum: 80))
        default: throw FleetAskError.malformed
        }
    }
    public static func decodeStatus(_ data: Data) throws -> Status {
        let value = try object(data)
        try exact(value, ["ref", "state", "createdAt", "updatedAt", "result", "evidence", "message"])
        return Status(ref: try id(value["ref"]), state: try text(value["state"], maximum: 80), createdAt: try integer(value["createdAt"]),
                      updatedAt: try integer(value["updatedAt"]), result: try page(value["result"]), evidence: try page(value["evidence"]),
                      message: try page(value["message"]))
    }
    /// The §4.2 citation block, one line each: the `[근거]` header dropped, a leading 「- 」 removed, `[미확인]` flagged.
    /// Only the shape is read; whether a cited entry or commit is real is not judged here.
    public static func evidenceLines(_ text: String) -> [EvidenceLine] {
        var lines: [EvidenceLine] = []
        for raw in text.split(whereSeparator: \.isNewline) {
            var line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line == "[근거]" { continue }
            if line.hasPrefix("[미확인]") {
                let rest = line.dropFirst("[미확인]".count).trimmingCharacters(in: .whitespaces)
                lines.append(.init(text: rest.isEmpty ? "확인하지 못한 것이 있습니다" : rest, unverified: true))
            } else {
                if line.hasPrefix("- ") || line.hasPrefix("• ") { line = String(line.dropFirst(2)) }
                lines.append(.init(text: line, unverified: false))
            }
            if lines.count >= maximumEvidenceLines { break }
        }
        return lines
    }
    /// The OPS request state, in the phone's words.
    public static func progressLabel(_ state: String?) -> String {
        switch state {
        case "queued": "대기 중"
        case "starting": "시작하는 중"
        case "running": "답을 쓰는 중"
        case "needs-attention": "그 Mac에서 확인 필요"
        case "completed": "완료"
        case "failed": "실패"
        case "unknown": "상태를 알 수 없음"
        case nil: "아직 읽지 않음"
        default: "상태 확인 필요"
        }
    }

    static func plainText(_ value: String) -> Bool {
        !value.unicodeScalars.contains { $0.value < 32 && $0.value != 9 && $0.value != 10 && $0.value != 13 }
    }
    private static func object(_ data: Data) throws -> [String: Any] {
        guard data.count <= 16_000, let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw FleetAskError.malformed }
        return value
    }
    private static func exact(_ value: [String: Any], _ keys: Set<String>) throws { guard Set(value.keys) == keys else { throw FleetAskError.malformed } }
    private static func text(_ value: Any?, maximum: Int) throws -> String {
        guard let string = value as? String, string.utf8.count <= maximum, plainText(string) else { throw FleetAskError.malformed }
        return string
    }
    private static func bool(_ value: Any?) throws -> Bool {
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { throw FleetAskError.malformed }
        return number.boolValue
    }
    private static func integer(_ value: Any?) throws -> Int64 {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue >= 0,
              number.doubleValue <= 9_007_199_254_740_991, floor(number.doubleValue) == number.doubleValue else { throw FleetAskError.malformed }
        return number.int64Value
    }
    private static func id(_ value: Any?) throws -> String {
        let string = try text(value, maximum: 36)
        guard UUID(uuidString: string)?.uuidString.lowercased() == string else { throw FleetAskError.malformed }
        return string
    }
    private static func page(_ value: Any?) throws -> Page {
        guard let page = value as? [String: Any] else { throw FleetAskError.malformed }
        try exact(page, ["text", "nextOffset", "totalChars"])
        let total = try integer(page["totalChars"])
        let next: Int64? = page["nextOffset"] is NSNull ? nil : try integer(page["nextOffset"])
        guard next == nil || next! <= total else { throw FleetAskError.malformed }
        return Page(text: try text(page["text"], maximum: 16_000), nextOffset: next.map(Int.init), totalChars: Int(total))
    }
}
