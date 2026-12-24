#if os(macOS)
import Foundation
import ScreenControlCore

/// What happened when the Viewer handed this Mac's signed registration to Control. Only `installed` means Control took it.
/// `refused` is Control's own answer (a community connection the person turned off, or Control not ready); `unreachable`
/// means the main AgentsToZ app (the only path to Control) did not answer, so asking again would not help.
enum ViewerControlInstall: Equatable, Sendable {
    case notAttempted, installed, unreachable, refused
    static func failure(_ error: Error) -> Self { error is ScreenCommunitySocketError ? .unreachable : .refused }
}

/// The top of the community sheet: one status line, one next step and at most one primary action (2026-11-06, the
/// person: 「여기 포함해서 상당히 복잡함 해석하기가」). Until then the sheet said 「등록 완료」 and listed six 「등록됨」 rows while
/// Control refused the registration (`COMMUNITY_COMPONENT_LOCAL_OFF`), and the one thing to press — this Mac's own request
/// in the approval queue — was a small grey button among a dozen. Presentation only: it never authenticates, sends or
/// approves; its actions open the existing review or send the existing request, each still behind its own checks.
struct ViewerCommunitySummary: Equatable {
    enum Action: Equatable { case none, reviewOwnRequest(planId: String), requestAgain, requestAll }
    let line: String, next: String, action: Action
    var actionTitle: String? {
        switch action {
        case .none: return nil
        case .reviewOwnRequest: return "내 요청 검토·승인"
        case .requestAgain: return "다시 켜기 요청"
        case .requestAll: return "모든 기능으로 등록 요청"
        }
    }

    struct Input: Equatable {
        var registered = false
        var waitingCode: String?
        /// This Mac's own pending plan, present only when this Mac is a management device and the queue lists it.
        var ownPendingPlanId: String?
        /// The accepted registration carries a Control key (communication, Teams, effort or browser was chosen).
        var needsControl = false
        var control = ViewerControlInstall.notAttempted
        var otherMacs = 0
        var othersPending = 0
        /// This Viewer carries the community service settings (signed builds do); without them nothing can be requested.
        var supported = true
        /// Features this registration was not approved for, by title (revision 5: the entry asks for every feature).
        var missing: [String] = []
    }

    static func make(_ input: Input) -> Self {
        let base: Self
        if let code = input.waitingCode {
            if let plan = input.ownPendingPlanId {
                base = Self(line: "이 Mac · 승인 대기 · 등록 코드 \(code)",
                    next: "이 Mac이 관리 기기입니다. 「내 요청 검토·승인」을 누르고 Touch ID로 한 번 승인하세요.",
                    action: .reviewOwnRequest(planId: plan))
            } else {
                base = Self(line: "이 Mac · 관리 기기 승인 대기 · 등록 코드 \(code)",
                    next: "관리 기기(휴대폰이나 다른 Mac)에서 이 Mac의 요청을 한 번 승인하세요. 등록 코드를 물으면 위 코드를 보여 주세요. 승인되면 여기서 저절로 이어집니다.",
                    action: .none)
            }
        } else if !input.registered && !input.supported {
            base = Self(line: "이 Mac · 커뮤니티 서비스 설정 없음",
                next: "이 Viewer에는 커뮤니티 서버 설정이 들어 있지 않습니다. AgentsToZ를 최신 버전으로 설치하면 함께 들어옵니다.",
                action: .none)
        } else if !input.registered {
            // 2026-11-06, 1호: the feature rows and the request button sat below the fold, and the default selection
            // (screen view and control) left out 「에이전트 통신」, so even a request made there kept remote computer use and
            // OPS refused. The one action asks for every feature; choosing a part stays under 「자세히」.
            base = Self(line: "이 Mac · 아직 커뮤니티에 등록하지 않음",
                next: "「모든 기능으로 등록 요청」을 누르고 관리 기기에서 한 번 승인하세요. 화면 보기·조작, 에이전트 통신, Teams, 에포트 변경, 브라우저 제어, 기기 신뢰를 함께 요청합니다. 일부만 원하면 「자세히」에서 고르세요.",
                action: .requestAll)
        } else if input.needsControl && input.control == .refused {
            base = Self(line: "이 Mac · 커뮤니티 연결 꺼짐",
                next: "등록은 남아 있지만 이 Mac의 Control이 받지 않았습니다. 「다시 켜기 요청」을 누르고 관리 기기에서 승인하면 다시 연결됩니다.",
                action: .requestAgain)
        } else if input.needsControl && input.control == .unreachable {
            base = Self(line: "이 Mac · 연결 확인 안 됨",
                next: "AgentsToZ 앱이 꺼져 있으면 Control에 닿지 못합니다. AgentsToZ를 연 뒤 「등록 상태 새로 고침」을 누르세요.",
                action: .none)
        } else if input.needsControl && input.control == .notAttempted {
            base = Self(line: "이 Mac · 등록됨 · 연결 확인 중",
                next: "잠시 뒤 저절로 확인합니다. 바뀌지 않으면 「등록 상태 새로 고침」을 누르세요.",
                action: .none)
        } else if !input.missing.isEmpty {
            // 2026-11-07, 1호: registered for the screen only, its Control held a key no approval reached, and the sheet said
            // 「커뮤니티 연결됨」 while OPS refused. Entering once means every feature; the one action asks for the rest.
            base = Self(line: "이 Mac · 커뮤니티 연결됨 · 빠진 기능 \(input.missing.count)개",
                next: "「모든 기능으로 등록 요청」을 누르고 관리 기기에서 한 번 승인하면 \(input.missing.joined(separator: " · "))도 씁니다.",
                action: .requestAll)
        } else {
            base = Self(line: "이 Mac · 커뮤니티 연결됨 · 연결할 다른 Mac \(input.otherMacs)대",
                next: input.otherMacs == 0
                    ? "다른 Mac이 여기 보이지 않으면 그 Mac의 Viewer에서 등록을 요청하고 관리 기기에서 승인하세요. 이 Mac에서 더 할 일은 없습니다."
                    : "다른 Mac은 메인 창 목록에서 골라 연결합니다. 이 Mac에서 더 할 일은 없습니다.",
                action: .none)
        }
        guard input.othersPending > 0 else { return base }
        return Self(line: base.line, next: base.next + " 승인할 다른 기기 요청 \(input.othersPending)건이 아래에 있습니다.", action: base.action)
    }
}
#endif
