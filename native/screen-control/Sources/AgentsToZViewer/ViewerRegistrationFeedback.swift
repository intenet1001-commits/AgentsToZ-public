#if os(macOS)
import AppKit
import Foundation

/// A fixed presentation destination, not an availability diagnosis or an authentication action.
enum ViewerRegistrationHelp {
    static let title = "현재 Mac 인증 설정 열기"
    static let detail = "키 준비가 완료되지 않았다면 Touch ID·암호 설정에서 이 Mac의 인증 수단을 직접 확인해 주세요."
    static let settingsURL = URL(string: "x-apple.systempreferences:com.apple.Touch-ID-Settings.extension")!
    @MainActor static func openSettings() { NSWorkspace.shared.open(settingsURL) }
}

/// Presentation ownership only. It never creates a key, request, approval, or registration receipt.
@MainActor
final class ViewerRegistrationFeedback {
    struct Token: Equatable { fileprivate let generation: UInt64 }
    enum Observation: Equatable {
        case noLocalAccount
        case updated(String)
        case failed(String)
        var message: String {
            switch self {
            case .noLocalAccount: return "이 Mac에 조회할 로컬 등록 요청이 없습니다. 새로 고침은 키를 만들거나 등록 요청을 보내지 않습니다. 등록하려면 ‘선택한 기능 한 번에 등록 요청’을 눌러 주세요."
            case .updated(let message), .failed(let message): return message
            }
        }
    }
    private var generation: UInt64 = 0
    private var lastAttemptFailure: String?
    private(set) var previousAttemptFailure: String?
    private(set) var isRefreshing = false
    var token: Token { Token(generation: generation) }
    func isCurrent(_ token: Token) -> Bool { token.generation == generation }
    func invalidateQuery() {
        generation &+= 1; isRefreshing = false; previousAttemptFailure = nil
    }
    func beginAttempt() -> Token {
        invalidateQuery(); lastAttemptFailure = nil; return token
    }
    func finishAttempt(_ token: Token, failure: String?) {
        guard isCurrent(token) else { return }; lastAttemptFailure = failure
    }
    /// Both production and software checks use this lifecycle; an older read cannot overwrite a newer action.
    func refresh(observe: @MainActor () async -> Observation,
                 present: @MainActor (String) -> Void) async {
        guard !isRefreshing else { return }
        generation &+= 1; let current = token
        isRefreshing = true; previousAttemptFailure = lastAttemptFailure
        present("등록 상태를 조회하는 중…")
        let result = await observe()
        guard isCurrent(current) else { return }
        isRefreshing = false; present(result.message)
    }
}
#endif
