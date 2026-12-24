import CryptoKit
import Foundation

/// 기기 간 결재 (docs/plans/cross-device-mobile-approval-2026-12-11.md, P3 phone model). The phone side of
/// src/crossDeviceApprovalProtocol.ts: the same length-prefixed bytes (the golden vector in
/// tests/fixtures/cross-device-approval-v1.json), the receiving Mac's challenge signature checked against the host key this
/// phone pinned for that Mac, and the device names taken from this phone's own device list — never from the request, a
/// sender or an AI. Face ID signs `decisionBytes` for exactly one decision; the view keeps the record before it sends.
public struct CrossDeviceApprovalChallenge: Equatable, Sendable {
    public enum Malformed: Error, Equatable { case shape }
    public enum Decision: String, Sendable { case approve, deny }

    public static let challengeDomain = "AgentsToZ cross-device approval challenge v1"
    public static let decisionDomain = "AgentsToZ cross-device approval decision v1"
    static let ttl: [String: Int64] = ["T1": 600_000, "T2": 1_800_000]
    static let actions: Set<String> = ["start", "git-push", "merge", "deploy", "delete", "account", "create-project", "ops-memory", "redelegate", "command"]
    static let fields = ["hostId", "hostBootId", "approvalId", "nonce", "taskId", "originDeviceId", "executorDeviceId", "rootKind", "kind", "tier",
                         "action", "projectLabel", "summary", "factsDigest", "approverKeyFingerprint", "grantRevision", "issuedAt", "expiresAt"]

    public let hostId, hostBootId, approvalId, nonce, taskId, originDeviceId, executorDeviceId: String
    public let rootKind, kind, tier, action, projectLabel, summary, factsDigest, approverKeyFingerprint: String
    public let grantRevision: Int, issuedAt: Int64, expiresAt: Int64

    /// Exactly the Mac's challenge object: the same keys, the same rules as the Mac's parser. Anything else is refused.
    public static func parse(_ raw: Any?) throws -> CrossDeviceApprovalChallenge {
        guard let v = raw as? [String: Any], Set(v.keys) == Set(fields) else { throw Malformed.shape }
        func s(_ key: String) throws -> String { guard let text = v[key] as? String else { throw Malformed.shape }; return text }
        func n(_ key: String) throws -> Int64 {
            guard let number = v[key] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), number.doubleValue == Double(number.int64Value),
                  number.int64Value > 0 else { throw Malformed.shape }
            return number.int64Value
        }
        let c = CrossDeviceApprovalChallenge(
            hostId: try s("hostId"), hostBootId: try s("hostBootId"), approvalId: try s("approvalId"), nonce: try s("nonce"), taskId: try s("taskId"),
            originDeviceId: try s("originDeviceId"), executorDeviceId: try s("executorDeviceId"), rootKind: try s("rootKind"), kind: try s("kind"),
            tier: try s("tier"), action: try s("action"), projectLabel: try s("projectLabel"), summary: try s("summary"), factsDigest: try s("factsDigest"),
            approverKeyFingerprint: try s("approverKeyFingerprint"), grantRevision: Int(try n("grantRevision")), issuedAt: try n("issuedAt"), expiresAt: try n("expiresAt"))
        guard [c.hostId, c.hostBootId, c.approvalId, c.taskId, c.executorDeviceId].allSatisfy(uuid),
              uuid(c.originDeviceId) || digest(c.originDeviceId), c.originDeviceId != c.executorDeviceId, c.hostId != c.hostBootId,
              digest(c.nonce), digest(c.factsDigest), digest(c.approverKeyFingerprint), c.grantRevision >= 1,
              ["human", "agent"].contains(c.rootKind), actions.contains(c.action), label(c.projectLabel), label(c.summary) else { throw Malformed.shape }
        if c.kind == "start" { guard c.tier == "T1", c.action == "start" else { throw Malformed.shape } }
        else { guard c.kind == "action", c.tier == "T2", c.action != "start" else { throw Malformed.shape } }
        // Principle 5: an irreversible step no person started is never approved on a phone.
        guard !(c.tier == "T2" && c.rootKind != "human"), c.expiresAt - c.issuedAt == ttl[c.tier] else { throw Malformed.shape }
        return c
    }

    static func uuid(_ value: String) -> Bool {
        value.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", options: .regularExpression) != nil
    }
    static func digest(_ value: String) -> Bool { value.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil }
    /// The Mac's label rule: no control/format/private/surrogate/line separators, NFC, trimmed, at most 240 UTF-8 bytes.
    static func label(_ value: String) -> Bool {
        // Swift's String == is canonical equivalence, so NFC is compared scalar by scalar (Cafe + U+0301 is not NFC).
        guard !value.isEmpty, value.utf8.count <= 240, value.utf8.elementsEqual(value.trimmingCharacters(in: .whitespaces).utf8),
              value.unicodeScalars.elementsEqual(value.precomposedStringWithCanonicalMapping.unicodeScalars) else { return false }
        return !value.unicodeScalars.contains { scalar in
            switch scalar.properties.generalCategory {
            case .control, .format, .privateUse, .surrogate, .lineSeparator, .paragraphSeparator: true
            default: false
            }
        }
    }

    /// What the receiving Mac signed with the host key this phone pinned for it.
    public var challengeBytes: Data {
        ScreenWorkroomDirect.lengthPrefixed([Self.challengeDomain, hostId, hostBootId, approvalId, nonce, taskId, originDeviceId, executorDeviceId,
                                             rootKind, kind, tier, action, projectLabel, summary, factsDigest, approverKeyFingerprint,
                                             String(grantRevision), String(issuedAt), String(expiresAt)].map { Data($0.utf8) })
    }
    /// What Face ID signs: the decision word is inside, so an approval is never a denial.
    public func decisionBytes(_ decision: Decision) -> Data {
        ScreenWorkroomDirect.lengthPrefixed([Data(Self.decisionDomain.utf8), Data(decision.rawValue.utf8), challengeBytes])
    }
}

/// One card of the phone's 결재함, as the Mac's `approvals` query returns it (src/crossDeviceApprovalHost.ts `inbox`).
public enum CrossDeviceApprovalCard: Equatable, Sendable {
    case approve(challenge: CrossDeviceApprovalChallenge, signature: String)
    case onDevice(approvalId: String, taskId: String, projectLabel: String, summary: String, tier: String, reason: String, expiresAt: Int64)
    case result(approvalId: String, taskId: String, projectLabel: String, summary: String, state: String, decidedHere: Bool?, at: Int64)

    static let states: Set<String> = ["pending", "approved", "consumed", "denied", "expired", "cancelled", "superseded", "unknown"]

    /// `{registered, approvals}` with exact card shapes. Anything else is refused whole.
    public static func decodeInbox(_ bytes: Data) throws -> (registered: Bool, cards: [CrossDeviceApprovalCard]) {
        typealias M = CrossDeviceApprovalChallenge.Malformed
        guard bytes.count <= 16_000, let value = try JSONSerialization.jsonObject(with: bytes) as? [String: Any], Set(value.keys) == ["registered", "approvals"],
              let registered = value["registered"] as? Bool, let rows = value["approvals"] as? [[String: Any]], rows.count <= 32,
              registered || rows.isEmpty else { throw M.shape }
        func text(_ row: [String: Any], _ key: String) throws -> String {
            guard let s = row[key] as? String, CrossDeviceApprovalChallenge.label(s) else { throw M.shape }; return s
        }
        func time(_ row: [String: Any], _ key: String) throws -> Int64 {
            guard let n = row[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.int64Value > 0 else { throw M.shape }; return n.int64Value
        }
        return (registered, try rows.map { row in
            switch row["card"] as? String {
            case "approve":
                guard Set(row.keys) == ["card", "approvalId", "nonce", "challenge", "signature"] else { throw M.shape }
                let challenge = try CrossDeviceApprovalChallenge.parse(row["challenge"])
                guard row["approvalId"] as? String == challenge.approvalId, row["nonce"] as? String == challenge.nonce,
                      let signature = row["signature"] as? String, let raw = ScreenWorkroomDirect.base64URLDecode(signature), raw.count == 64 else { throw M.shape }
                return .approve(challenge: challenge, signature: signature)
            case "on-device":
                guard Set(row.keys) == ["card", "approvalId", "taskId", "projectLabel", "summary", "tier", "reason", "expiresAt"],
                      ["T1", "T2", "T3"].contains(row["tier"] as? String ?? "") else { throw M.shape }
                let approvalId = try text(row, "approvalId"), taskId = try text(row, "taskId")
                guard CrossDeviceApprovalChallenge.uuid(approvalId), CrossDeviceApprovalChallenge.uuid(taskId) else { throw M.shape }
                return .onDevice(approvalId: approvalId, taskId: taskId, projectLabel: try text(row, "projectLabel"), summary: try text(row, "summary"),
                                 tier: row["tier"] as! String, reason: try text(row, "reason"), expiresAt: try time(row, "expiresAt"))
            case "result":
                guard Set(row.keys) == ["card", "approvalId", "taskId", "projectLabel", "summary", "state", "decidedHere", "at"],
                      states.contains(row["state"] as? String ?? ""), row["decidedHere"] is NSNull || row["decidedHere"] is Bool else { throw M.shape }
                let approvalId = try text(row, "approvalId"), taskId = try text(row, "taskId")
                guard CrossDeviceApprovalChallenge.uuid(approvalId), CrossDeviceApprovalChallenge.uuid(taskId) else { throw M.shape }
                return .result(approvalId: approvalId, taskId: taskId, projectLabel: try text(row, "projectLabel"), summary: try text(row, "summary"),
                               state: row["state"] as! String, decidedHere: row["decidedHere"] as? Bool, at: try time(row, "at"))
            default: throw M.shape
            }
        })
    }
}

/// A device this phone knows from its own community list: the only source of a name shown on a card.
public struct CrossDeviceApprovalKnownDevice: Equatable, Sendable {
    public let deviceId: String, name: String
    /// The key a Mac signs its challenges with: its issuer-certified community `controlKey` (X9.63), the one this phone
    /// already checks that Mac's mobile-agent channel with (2026-12-11). Nil for a device that cannot ask this phone.
    public let hostKeyX963: Data?
    public init(deviceId: String, name: String, hostKeyX963: Data?) { self.deviceId = deviceId; self.name = name; self.hostKeyX963 = hostKeyX963 }
    /// From this phone's own directory row (`CommunityAuthorization.body`): the `controlKey` as the issuer signed it, or none.
    public init(deviceId: String, name: String, controlKey: String?) {
        let key = controlKey.flatMap(ScreenWorkroomDirect.base64URLDecode)
        self.init(deviceId: deviceId, name: name, hostKeyX963: key.flatMap { $0.count == 65 && $0.first == 4 ? $0 : nil })
    }
}

/// What the 결재함 shows for one card: the Mac's facts plainly, anything a sender or its AI wrote folded and labelled.
public struct CrossDeviceApprovalPresentation: Equatable, Sendable {
    public enum Kind: Equatable, Sendable { case approve, onDevice, result }
    public static let approveTitle = "허락할까요?"
    public static let onDeviceTitle = "그 기기에서 직접 하셔야 합니다"
    public static let resultTitle = "처리 결과"
    public static let aiDisclosureTitle = "AI가 쓴 설명 — 확인되지 않음"
    public let kind: Kind, title: String, approvalId: String, taskId: String
    /// Names from this phone's own list and the Mac-computed facts.
    public let headline: String
    /// The sender's words (a start's task text, an on-device or result summary): never shown as a fact.
    public let aiText: String?
    public let detail: String
    /// Present only for an approve card this phone checked; the Face ID buttons exist only then.
    public let review: CrossDeviceApprovalReview?
    public let refusal: CrossDeviceApprovalReview.Refusal?

    /// `executorDeviceId` is the Mac this phone is connected to: an approve card from any other Mac is refused.
    public static func present(_ card: CrossDeviceApprovalCard, devices: [CrossDeviceApprovalKnownDevice], ownKeyFingerprint: String,
                               executorDeviceId: String, now: Int64) -> CrossDeviceApprovalPresentation {
        let mac = devices.first(where: { $0.deviceId == executorDeviceId })?.name ?? "연결한 Mac"
        switch card {
        case let .approve(challenge, signature):
            do {
                guard challenge.executorDeviceId == executorDeviceId else { throw CrossDeviceApprovalReview.Refusal.unknownMac }
                let review = try CrossDeviceApprovalReview.review(challenge, signature: signature, devices: devices, ownKeyFingerprint: ownKeyFingerprint, now: now)
                let start = challenge.kind == "start"
                let tier = challenge.tier == "T1" ? "되돌릴 수 있는 일" : "되돌리기 어려운 일"
                let minutes = max(0, (challenge.expiresAt - now + 59_999) / 60_000)
                return .init(kind: .approve, title: approveTitle, approvalId: challenge.approvalId, taskId: challenge.taskId,
                             headline: review.headline + (review.duplicateName ? " (같은 이름의 기기가 있어요)" : ""),
                             aiText: start ? challenge.summary : nil, detail: "\(tier) · \(minutes)분 안에 결정하지 않으면 아무것도 하지 않아요.",
                             review: review, refusal: nil)
            } catch {
                let refusal = error as? CrossDeviceApprovalReview.Refusal ?? .badSignature
                return .init(kind: .approve, title: approveTitle, approvalId: challenge.approvalId, taskId: challenge.taskId, headline: mac,
                             aiText: nil, detail: CrossDeviceApprovalText.refusal(refusal), review: nil, refusal: refusal)
            }
        case let .onDevice(approvalId, taskId, projectLabel, summary, _, reason, _):
            return .init(kind: .onDevice, title: onDeviceTitle, approvalId: approvalId, taskId: taskId, headline: "\(mac) · \(projectLabel)",
                         aiText: summary, detail: CrossDeviceApprovalText.onDevice(reason), review: nil, refusal: nil)
        case let .result(approvalId, taskId, projectLabel, summary, state, decidedHere, _):
            return .init(kind: .result, title: resultTitle, approvalId: approvalId, taskId: taskId, headline: "\(mac) · \(projectLabel)",
                         aiText: summary, detail: CrossDeviceApprovalText.result(state, decidedHere: decidedHere), review: nil, refusal: nil)
        }
    }

    /// SHA-256 hex of this phone's own community biometric key, as the Mac's registry names it.
    public static func keyFingerprint(biometricPublicKey: String) -> String? {
        guard let key = ScreenWorkroomDirect.base64URLDecode(biometricPublicKey), key.count == 65, key.first == 4 else { return nil }
        return SHA256.hash(data: key).map { String(format: "%02x", $0) }.joined()
    }
    /// The code the Mac shows next to this phone in its 「결재할 휴대폰」 list (src/crossDeviceApproverRegistry.ts).
    public static func registrationCode(fingerprint: String) -> String {
        let chars = Array(fingerprint)
        guard chars.count >= 8 else { return "" }
        return (String(chars[0..<4]) + "-" + String(chars[4..<8])).uppercased()
    }
}

/// An approve card the phone checked before it may show the Face ID button.
public struct CrossDeviceApprovalReview: Equatable, Sendable {
    public enum Refusal: Error, Equatable { case unknownMac, badSignature, notMine, expired }
    public let challenge: CrossDeviceApprovalChallenge
    /// "3호가 1호 부탁으로 ShadowLoop에서 git push origin main 하려 합니다" — every name from this phone's own list.
    public let headline: String
    /// Two devices in this phone's list share a name: the card says so instead of letting the name stand for one of them.
    public let duplicateName: Bool

    /// The Mac signed it with the key this phone pinned, it asks this phone's own key, and it is still open.
    public static func review(_ challenge: CrossDeviceApprovalChallenge, signature: String, devices: [CrossDeviceApprovalKnownDevice],
                              ownKeyFingerprint: String, now: Int64) throws -> CrossDeviceApprovalReview {
        guard let mac = devices.first(where: { $0.deviceId == challenge.executorDeviceId }), let key = mac.hostKeyX963 else { throw Refusal.unknownMac }
        guard let raw = ScreenWorkroomDirect.base64URLDecode(signature),
              ScreenWorkroomDirect.verify(signature: raw, publicKeyX963: key, data: challenge.challengeBytes) else { throw Refusal.badSignature }
        guard challenge.approverKeyFingerprint == ownKeyFingerprint else { throw Refusal.notMine }
        guard now < challenge.expiresAt else { throw Refusal.expired }
        let origin = devices.first(where: { $0.deviceId == challenge.originDeviceId })?.name ?? "등록되지 않은 기기"
        let names = devices.map(\.name)
        let duplicate = [mac.name, origin].contains { name in names.filter { $0 == name }.count > 1 }
        let doing = challenge.kind == "start" ? "일을 시작하려 합니다" : "\(challenge.summary) 하려 합니다"
        return .init(challenge: challenge, headline: "\(mac.name)\(subject(mac.name)) \(origin) 부탁으로 \(challenge.projectLabel)에서 \(doing)", duplicateName: duplicate)
    }

    /// 이/가 after a name: 이 after a Hangul syllable with a final consonant, 가 otherwise.
    static func subject(_ name: String) -> String {
        guard let last = name.unicodeScalars.last, (0xAC00...0xD7A3).contains(last.value) else { return "가" }
        return (last.value - 0xAC00) % 28 == 0 ? "가" : "이"
    }

    /// The `decide` command body for one signed decision. The caller records it before sending and never resends it on an
    /// unknown result (CommunityActions' journal rule); the Mac answers a repeat with the recorded receipt only.
    public func decideCommand(_ decision: CrossDeviceApprovalChallenge.Decision, signature: Data) -> [String: Any] {
        ["kind": "agent", "op": "decide", "decision": ["approvalId": challenge.approvalId, "nonce": challenge.nonce, "decision": decision.rawValue,
                                                       "signature": ScreenWorkroomDirect.base64URLEncode(signature)]]
    }
}

/// Card 3 「처리 결과」 and refusals in plain Korean; no internal word, and never an invitation to send again.
public enum CrossDeviceApprovalText {
    public static func result(_ state: String, decidedHere: Bool?) -> String {
        switch state {
        case "approved", "consumed": decidedHere == false ? "다른 기기에서 이미 승인했어요." : "승인했어요."
        case "denied": decidedHere == false ? "다른 기기에서 이미 거절했어요." : "거절했어요."
        case "expired": "시간이 지나 아무것도 하지 않았어요."
        case "cancelled": "요청이 닫혀 아무것도 하지 않았어요."
        case "superseded": "내용이 바뀌어 아무것도 하지 않았어요."
        case "unknown": "결과를 확인하고 있어요. 그 Mac에서 확인해 주세요."
        default: "결재를 기다리고 있어요."
        }
    }
    public static func onDevice(_ reason: String) -> String {
        switch reason {
        case "truncated", "redacted", "unreadable": "명령 일부가 가려지거나 잘려 있어요. 그 기기에서 직접 하셔야 합니다."
        default: "이 일은 그 기기에서 직접 하셔야 합니다."
        }
    }
    public static func refusal(_ refusal: CrossDeviceApprovalReview.Refusal) -> String {
        switch refusal {
        case .unknownMac: "이 기기에 등록된 Mac이 보낸 결재가 아니에요."
        case .badSignature: "Mac의 서명을 확인하지 못해 아무것도 하지 않았어요."
        case .notMine: "이 기기에 온 결재가 아니에요."
        case .expired: "시간이 지나 아무것도 하지 않았어요."
        }
    }
}
