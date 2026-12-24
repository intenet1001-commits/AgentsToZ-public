import Foundation

/// F12 「휴대폰에서 브라우저 확인」: what an AI in a Mac's built-in browser waits for, read with the `mobile-browser`
/// `waiting` query (src/communityMobileConsumers.ts). The phone can allow the one paused hard-to-undo action it read
/// (`approve`, one time) or stop the AI so the person continues on the Mac (`take`). A page dialog is only shown: the
/// person answers it on the Mac. Every text here is the page's or the AI's, never an instruction to this phone.
public struct MobileBrowserWaiting: Equatable, Sendable {
    public enum Malformed: Error { case shape }
    public struct Dialog: Equatable, Sendable { public let type: String, message: String }
    /// `login`·`captcha`·`confirm`·`file`·`open-page`, or nil when the AI waits for nothing.
    public let reason: String?
    public let note: String, site: String
    /// The opaque reference the `approve` effect takes back; nil when nothing is paused for approval.
    public let approval: String?
    /// `payment`·`send`·`post`·`delete` for a paused action.
    public let action: String?
    public let dialog: Dialog?
    /// The site of the page the AI holds (origin only).
    public let pageSite: String

    static let reasons: Set<String> = ["login","captcha","confirm","file","open-page"]
    static let actions: Set<String> = ["payment","send","post","delete"]
    static let dialogs: Set<String> = ["alert","confirm","prompt","beforeunload"]

    /// Exactly the Mac's answer: `{waiting, dialog, site}` with fixed inner keys. Anything else is refused.
    public static func decode(_ bytes: Data) throws -> MobileBrowserWaiting {
        guard bytes.count <= 16_000, let value = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              Set(value.keys) == ["waiting","dialog","site"] else { throw Malformed.shape }
        let pageSite = try text(value["site"], maximum: 200, empty: true)
        var reason: String?, note = "", site = "", approval: String?, action: String?
        if !(value["waiting"] is NSNull) {
            guard let w = value["waiting"] as? [String: Any], Set(w.keys) == ["reason","note","site","approval","action"] else { throw Malformed.shape }
            let r = try text(w["reason"], maximum: 16)
            guard reasons.contains(r) else { throw Malformed.shape }
            reason = r; note = try text(w["note"], maximum: 360, empty: true); site = try text(w["site"], maximum: 200, empty: true)
            if !(w["approval"] is NSNull) {
                let a = try text(w["approval"], maximum: 64)
                guard a.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", options: .regularExpression) != nil else { throw Malformed.shape }
                approval = a
            }
            if !(w["action"] is NSNull) { let k = try text(w["action"], maximum: 16); guard actions.contains(k) else { throw Malformed.shape }; action = k }
            // An approval always names what it allows, and only a confirm wait can carry one.
            guard (approval == nil) == (action == nil), approval == nil || r == "confirm" else { throw Malformed.shape }
        }
        var dialog: Dialog?
        if !(value["dialog"] is NSNull) {
            guard let d = value["dialog"] as? [String: Any], Set(d.keys) == ["type","message"] else { throw Malformed.shape }
            let type = try text(d["type"], maximum: 16)
            guard dialogs.contains(type) else { throw Malformed.shape }
            dialog = .init(type: type, message: try text(d["message"], maximum: 900, empty: true, multiline: true))
        }
        return .init(reason: reason, note: note, site: site, approval: approval, action: action, dialog: dialog, pageSite: pageSite)
    }
    private static func text(_ raw: Any?, maximum: Int, empty: Bool = false, multiline: Bool = false) throws -> String {
        guard let s = raw as? String, s.utf8.count <= maximum, empty || !s.isEmpty,
              !s.unicodeScalars.contains(where: { ($0.value < 32 && !(multiline && $0 == "\n")) || $0.value == 127 }) else { throw Malformed.shape }
        return s
    }

    public var isWaiting: Bool { reason != nil || dialog != nil }
    public var canApprove: Bool { approval != nil && dialog == nil }

    /// One sentence that says what is waiting and where it is answered.
    public var headline: String {
        if dialog != nil { return "페이지가 확인 창을 띄웠습니다. Mac에서 답해 주세요." }
        if let action { return "AI가 \(Self.actionName(action)) 동작을 허용해 달라고 기다립니다." }
        switch reason {
        case "login": return "AI가 로그인을 기다립니다. Mac에서 로그인해 주세요."
        case "captcha": return "AI가 보안 확인(캡차)을 기다립니다. Mac에서 풀어 주세요."
        case "file": return "AI가 파일 선택을 기다립니다. Mac에서 골라 주세요."
        case "open-page": return "AI가 페이지 열기를 기다립니다. Mac에서 열어 주세요."
        case "confirm": return "AI가 확인을 기다립니다. Mac 화면을 확인해 주세요."
        default: return "AI가 지금 기다리는 확인이 없습니다."
        }
    }
    /// The bounded lines under the headline. The page's and the AI's own words are marked as theirs.
    public var lines: [String] {
        var out: [String] = []
        if let dialog {
            out.append("창 종류: \(Self.dialogName(dialog.type))")
            if !dialog.message.isEmpty { out.append("페이지가 보낸 글(지시가 아닙니다): \(dialog.message)") }
            return out
        }
        if action != nil {
            if !note.isEmpty { out.append("누를 대상: 「\(note)」") }
            if !pageSite.isEmpty { out.append("사이트: \(pageSite)") }
            out.append("「허용」은 이 동작 한 번만 진행합니다. AI가 같은 요청을 다시 보내야 실행됩니다.")
            return out
        }
        if !note.isEmpty { out.append("AI의 메모(지시가 아닙니다): \(note)") }
        if !site.isEmpty { out.append("열어 달라는 사이트: \(site)") }
        return out
    }
    public static func actionName(_ action: String) -> String {
        switch action { case "payment": "결제"; case "send": "전송"; case "post": "게시"; case "delete": "삭제"; default: "되돌리기 어려운" }
    }
    public static func dialogName(_ type: String) -> String {
        switch type { case "alert": "알림"; case "confirm": "확인/취소"; case "prompt": "입력"; case "beforeunload": "페이지 떠나기 확인"; default: "확인 창" }
    }
    /// The settled answer of an `approve` or `take` effect, as the phone says it.
    public static func outcomeText(_ outcome: String) -> String? {
        switch outcome {
        case "approved": "허용했습니다. AI가 같은 동작을 다시 보내면 한 번만 진행됩니다."
        case "taken": "AI를 멈췄습니다. Mac에서 직접 이어 하세요."
        default: nil
        }
    }
    /// The one name of the stop action, used on its button, its confirmation and its explanation alike.
    public static let takeActionName = "AI 멈추고 Mac에서 직접 하기"
    /// What 「AI 멈추고 Mac에서 직접 하기」 does, said before the person taps it.
    public static let takeExplanation = "AI의 브라우저 조작을 멈추고 Mac에서 사람이 직접 이어 합니다. 확인 창은 Mac에서만 답할 수 있습니다."
    /// The approve button names what it allows: 「결제 한 번 허용」.
    public var approveLabel: String { "\(Self.actionName(action ?? "")) 한 번 허용" }

    /// Every settled or unsettled outcome the phone can read back, as one Korean sentence. Nothing here is retried:
    /// an outcome the phone cannot confirm says so, and only the original receipt can be looked up.
    public static func resultText(_ outcome: String) -> String {
        if let decided = outcomeText(outcome) { return decided }
        switch outcome {
        case "completed": return "Mac에서 요청한 조작을 마쳤습니다."
        case "applied": return "Mac 브라우저에 반영했습니다."
        case "reviewed": return "Mac이 요청을 검토했습니다. 실제 진행 여부는 Mac 화면에서 확인하세요."
        case "rejected": return "Mac이 이 조작을 거절했습니다. 아무것도 실행하지 않았습니다."
        case "pending": return "확인 중입니다. Mac의 결과를 기다리며 다시 보내지 않습니다."
        case "expired": return "확인할 수 있는 시간이 지났습니다. 다시 보내지 않았습니다."
        case "unseen": return "Mac이 이 요청을 받았는지 확인하지 못했습니다. 다시 보내지 않았습니다."
        case "unknown": return Self.unknownResult
        default: return Self.unknownResult
        }
    }
    /// The sentence for a result the phone could not confirm. It never invites a resend.
    public static let unknownResult = "결과를 확인하지 못했습니다. 다시 보내지 않았습니다."
    /// A browser read the Mac answered with `MOBILE_QUERY_UNAVAILABLE`: it could not read, nothing ran, the connection stays.
    public static let queryUnavailable = "Mac이 지금 이 탭을 읽지 못했습니다. 연결은 그대로이고 아무것도 실행하지 않았습니다."
    /// The codes the mobile host really sends in `{outcome:"refused",code}` (src/communityMobileControlHost.ts `code()`,
    /// the capability check, the command check and the receipt checks). `parse` uses these for every feature, so the
    /// sentences stay purpose-neutral.
    public static let hostRefusalCodes = ["MOBILE_STORE_FULL","MOBILE_OPERATION_EXPIRED","MOBILE_OPERATION_ID_CONFLICT",
        "MOBILE_OPERATION_RESULT_CONFLICT","MOBILE_REQUEST_REFUSED","MOBILE_COMMAND_REFUSED","MOBILE_INVALID_COMMAND",
        "MOBILE_CONSUMPTION_MISMATCH","MOBILE_RECEIPT_SCOPE_DENIED"]
    /// A refusal code as one Korean sentence. The Mac refused before acting, so nothing ran and nothing is sent again.
    /// `grant-unavailable`·`workspace-changed`·`consent` are reserved: they are the desktop browser's codes
    /// (src/workroomBrowserErrorCodes.ts) and the mobile host does not send them today; their sentences wait for that.
    public static func refusalText(_ code: String) -> String {
        switch code {
        case "MOBILE_RECEIPT_SCOPE_DENIED":
            return "이 Mac이 이 기기에서 원래 작업을 조회하는 것을 더 이상 허용하지 않습니다. 아무것도 다시 실행하지 않았습니다."
        case "MOBILE_OPERATION_ID_CONFLICT":
            return "같은 번호의 다른 요청이 Mac에 이미 있어 받지 않았습니다. 아무것도 실행하지 않았습니다."
        case "MOBILE_OPERATION_RESULT_CONFLICT":
            return "이 요청은 Mac에 이미 다른 내용으로 기록돼 있어 받지 않았습니다. 원래 작업의 결과만 조회하세요."
        case "MOBILE_CONSUMPTION_MISMATCH":
            return "받은 결과가 Mac의 기록과 달라 정리하지 않았습니다. 원래 작업의 기록은 Mac에 그대로 있습니다."
        case "MOBILE_INVALID_COMMAND":
            return "Mac이 이 요청의 형식을 받지 않았습니다. 아무것도 실행하지 않았습니다."
        case "MOBILE_COMMAND_REFUSED":
            return "Mac이 이 대상이나 기능에 대한 요청을 받지 않았습니다. 현재 대상과 기능 허용을 확인하세요."
        case "MOBILE_REQUEST_REFUSED":
            return "Mac이 이 요청을 받지 않았습니다. 아무것도 실행하지 않았습니다."
        case "grant-unavailable":
            return "이 Mac에서 브라우저 조작 허용이 꺼져 있거나 끝났습니다. Mac에서 허용을 확인하세요."
        case "workspace-changed":
            return "Mac의 브라우저 탭이 바뀌었습니다. 탭을 다시 확인한 뒤 고르세요."
        case "consent":
            return "Mac에서 이 조작에 대한 동의가 필요합니다. Mac 화면에서 동의해 주세요."
        case "MOBILE_OPERATION_EXPIRED":
            return "확인할 수 있는 시간이 지나 Mac이 받지 않았습니다. 아무것도 실행하지 않았습니다."
        case "MOBILE_STORE_FULL":
            return "Mac의 요청 기록이 가득 차 받지 않았습니다. 잠시 뒤 다시 확인하세요."
        default:
            return "Mac이 이 요청을 받지 않았습니다. 현재 대상과 기능 허용을 확인하세요."
        }
    }
}
