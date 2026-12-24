#if os(macOS)
import Foundation
import ScreenControlCore

/// Presentation of `join-notices` (revision 6): one line per Mac that joined by itself this week, newest first. This Mac's
/// own join is not listed; a removed one stays as «해제됨» so the person sees the undo took effect.
struct ViewerJoinNoticeCopy {
    static let title = "스스로 들어온 기기 · 최근 7일"
    struct Line { let notice: CommunityJoinNotices.Notice; let text: String }
    let lines: [Line]
    let paused: String?
    var isEmpty: Bool { lines.isEmpty && paused == nil }
    init(_ notices: CommunityJoinNotices?, timeZone: TimeZone = .current) {
        guard let notices else { lines = []; paused = nil; return }
        let format = DateFormatter(); format.locale = Locale(identifier: "ko_KR"); format.timeZone = timeZone; format.dateFormat = "M월 d일 HH:mm"
        lines = notices.notices.filter { !$0.isSelf }.map { notice in
            let when = format.string(from: Date(timeIntervalSince1970: Double(notice.at) / 1000))
            let what = notice.removed ? "해제됨" : (notice.change == "updated" ? "기능 변경" : "들어옴")
            return Line(notice: notice, text: "\(notice.name) · \(when) \(what)")
        }
        paused = notices.autoJoin == .suspended ? "최근 해제로 자동 등록이 멈춰 있습니다. 새 Mac은 관리 기기 승인으로 들어옵니다." : nil
    }
    static func revoked(name: String, autoJoin: CommunityJoinNotices.AutoJoin) -> String {
        "‘\(name)’ 기기를 커뮤니티에서 해제했습니다." + (autoJoin == .suspended ? " 새 Mac의 자동 등록도 멈췄고, 앞으로는 관리 기기 승인으로 들어옵니다." : "")
    }
}
#endif
