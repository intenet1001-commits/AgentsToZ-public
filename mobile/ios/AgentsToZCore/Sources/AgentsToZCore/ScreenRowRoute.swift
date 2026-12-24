import Foundation

/// Which route a phone's Mac row opens first, and the one case in which it moves to the other (2026-11-08: a Mac this
/// phone registered by QR that is also a community Mac opened only over Cloudflare, even on the same Wi‑Fi, and was
/// refused while nobody watched it; the nearby route would have connected).
///
/// The QR registration goes first. It moves to the community (Cloudflare) route only when opening the network path
/// failed, before any key exchange, which is the existing 「키 교환 전 실패만 재시도」 rule: the QR route's one-time
/// Face ID approval was never used and is dropped, and the community route asks with its own credentials (a second
/// Face ID only when its use session is not open, said before the prompt). Once the key exchange has started it never
/// moves: the approval is spent on that Mac, and an authentication failure is the Mac's answer, not a missing path.
/// A cancelled attempt does not move either.
public enum ScreenRowRoute {
    public enum Path: Equatable, Sendable { case qr, community }

    /// Where a QR attempt stopped.
    public enum QRStop: Equatable, Sendable {
        /// Opening the network path (nearby, then a saved relay) failed. The one-time approval was not used.
        case beforeKeyExchange
        /// The key exchange or the Mac's authentication failed. The approval is spent.
        case duringKeyExchange
        /// The person or the view ended the attempt.
        case cancelled
    }

    /// The first route for a row: its QR registration when it has one.
    public static func first(hasQR: Bool, hasCommunity: Bool) -> Path? {
        hasQR ? .qr : hasCommunity ? .community : nil
    }

    /// The route after a QR attempt stopped, if any.
    public static func next(after stop: QRStop, hasCommunity: Bool) -> Path? {
        stop == .beforeKeyExchange && hasCommunity ? .community : nil
    }

    /// Where this phone stands in the community, for a QR-only row whose nearby route failed.
    public enum CommunityStanding: Equatable, Sendable {
        /// This phone asked to join and its community state has not been read since the app started: nothing is known yet.
        case checking
        /// This phone's request is waiting for the management device's approval (read since launch, not expired).
        case waitingForApproval
        /// This phone has no community registration yet.
        case notJoined
        /// Registered, with the community use not started: the Mac list shows the start button.
        case useNotStarted
        /// The community use is open, and this Mac is not one of its Macs.
        case macNotListed
    }

    /// Where this phone stands, from what the app has read so far. A phone that asked to join (it has an enrollment plan)
    /// and holds no authorization is known to be outside only once a refresh answered since launch; before that the
    /// authorization is just not loaded (2026-11-08 review: a registered phone whose nearby attempt failed before the first
    /// refresh was told to register). `waiting`: its request is still waiting for approval, which is not 「register」 either
    /// (2026-11-09: a waiting phone was sent to 「기능 한 번에 등록·공통 사용 인증…」 again).
    public static func standing(hasPlan: Bool, readSinceLaunch: Bool, joined: Bool, useOpen: Bool, waiting: Bool) -> CommunityStanding {
        if joined { return useOpen ? .macNotListed : .useNotStarted }
        if hasPlan && !readSinceLaunch { return .checking }
        return hasPlan && waiting ? .waitingForApproval : .notJoined
    }

    /// Whether an empty Mac list says it has no Mac yet, with the QR step. Not while a phone that asked to join is still being
    /// read (the sentence flashed for a registered phone before its first refresh, 2026-11-09), and not while 「한 번 인증하고
    /// 사용 시작」 is the next step drawn under the rows.
    public static func saysNoMacYet(_ standing: CommunityStanding) -> Bool { standing != .checking && standing != .useNotStarted }

    /// A QR-only row that could not reach its Mac nearby: one status line, then the one control on the Mac list that
    /// opens Macs over Cloudflare from outside (2026-11-08: the only advice was 「사설망 · Cloudflare」, which needs
    /// One Agent and a private address, while the community route needs neither). The person closes this view first:
    /// the controls named are on the list, not on the viewer.
    public static func nearbyFailure(standing: CommunityStanding, startUseAction: String, joinAction: String) -> String {
        let reason = "근거리에서 Mac까지 연결하지 못했습니다. 같은 Wi‑Fi라면 Mac의 AgentsToZ Screen이 켜져 있는지 확인하세요."
        let next: String
        switch standing {
        case .checking:
            // Names no control: which one the list shows depends on the answer still coming.
            next = "이 기기의 커뮤니티 등록은 아직 확인 중입니다. 밖에서 열려면 이 화면을 닫고 잠시 뒤 Mac 화면 목록의 다음 할 일을 따르세요. 커뮤니티 Mac은 사설망 설정 없이 Cloudflare로 열립니다."
        case .waitingForApproval:
            // Nothing to press yet: the list polls while it waits and draws the start once approved.
            next = "이 기기의 커뮤니티 등록은 관리 기기의 승인을 기다리는 중입니다. 승인되면 Mac 화면 목록에 「\(startUseAction)」이 나오고, 커뮤니티 Mac은 사설망 설정 없이 Cloudflare로 열립니다."
        case .notJoined:
            next = "밖에서 열려면 이 화면을 닫고 「\(joinAction)」으로 이 기기를 커뮤니티에 등록하세요. 커뮤니티 Mac은 사설망 설정 없이 Cloudflare로 열립니다."
        case .useNotStarted:
            next = "밖에서는 이 화면을 닫고 「\(startUseAction)」을 누르세요. 이 Mac이 커뮤니티 Mac이면 사설망 설정 없이 Cloudflare로 열립니다."
        case .macNotListed:
            next = "이 Mac은 커뮤니티 Mac 목록에 없습니다. 밖에서 열려면 이 Mac도 커뮤니티에 등록하세요. 그러면 사설망 설정 없이 Cloudflare로 열립니다."
        }
        return "\(reason) \(next)"
    }

    /// The one line said before the community route starts, so a second Face ID is never a surprise.
    public static func fallbackNotice(needsApproval: Bool, method: String) -> String {
        needsApproval
            ? "근거리로 Mac에 닿지 않아 Cloudflare로 엽니다. \(method)를 한 번 더 확인합니다."
            : "근거리로 Mac에 닿지 않아 Cloudflare로 엽니다."
    }

    /// The merged row's explicit community-only open (its ⋯ and long press). A QR registration the Mac no longer accepts
    /// (removed or revoked at the Mac, or unused for 90 days) still opens the nearby path, so its key exchange fails, and
    /// that never moves to Cloudflare by itself (2026-11-08 review): without this the row could not be opened at all on
    /// the same Wi‑Fi, while the community route alone, as before one row per Mac, would have.
    public static let communityOnlyAction = "Cloudflare로 열기"

    /// A Mac row's one status line (2026-12-17 「Mac 화면」 simplification): how the Mac came onto this phone, and alerts only
    /// when they are off. No route names (근거리·Cloudflare) and no 「화면 보기 · 조작」 — the row's own buttons say what it opens.
    public static func rowDetail(community: Bool, qr: Bool, alertsOff: Bool) -> String {
        let kind = community ? (qr ? "커뮤니티 · QR 등록" : "커뮤니티") : "QR 등록"
        return alertsOff ? kind + " · 알림 꺼짐" : kind
    }

    /// A merged row whose QR key exchange failed: the reason, then the one control that opens the Mac without the QR
    /// registration. It is on the list, so the person closes this view first. Nothing retries by itself.
    public static func afterQRKeyExchange(_ reason: String, action: String) -> String {
        "\(reason) 이 기기의 QR 등록으로 열지 못하면 이 화면을 닫고 그 Mac 줄의 ⋯에서 「\(action)」를 누르세요."
    }
}
