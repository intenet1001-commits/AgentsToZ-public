import Foundation

/// Where a registration request is approved, and how a management Mac shows one (2026-11-08).
///
/// A phone's request reached 3호, the community's first management Mac, but it showed only inside the Viewer's
/// 「커뮤니티 기기 등록·승인…」 sheet. Nothing announced it. The phone said only 「관리 기기에서 승인」, plus 「이 기기는
/// 등록 승인 역할이 없습니다」 about its own (empty) approval queue. The person found nowhere to approve, and the request
/// expired after ten minutes.
///
/// The Viewer admits no entry but a person opening it (SR-32), so it posts no system notification, which would be a second
/// way in. It counts the requests on its Dock icon and bounces it once per new request; clicking the icon reopens the
/// window, where the banner's 「등록 요청 검토…」 opens the review sheet.
///
/// Presentation only: these texts and the announcer grant, approve or send nothing. Approving still takes the review
/// sheet's HumanButton and the management device's biometric key.
public enum CommunityApprovalGuide {
    /// The requesting device's next step. It names both places a management device shows the request.
    public static let whereToApprove = "승인은 관리 기기에서 합니다. 커뮤니티를 처음 만든 Mac이라면 AgentsToZ Viewer의 Dock 아이콘에 요청 수가 표시되고, Viewer 창에 「등록 요청 검토…」 버튼이 뜹니다. 관리 역할을 받은 휴대폰이라면 「Mac 화면 → \(mobileApprovalAction)」에서 요청을 확인하세요. 개인 작업 공간에 등록한 커뮤니티는 「내 커뮤니티 등록」에 표시됩니다. 그 기기 앞에서 등록 코드가 같은지 확인한 뒤 생체 인증으로 승인하세요. 요청은 10분 뒤 만료됩니다."
    public static let mobileApprovalAction = "커뮤니티 기기 승인"
    public static let mobileRoleRequest = "이 기기를 등록 승인 기기로 요청"
    public static let mobileRoleHandoff = "현재 관리 기기에서 이 기기의 요청을 열고 「\(CommunityManagementChoice.grant.title)」을 선택하세요. 등록 코드를 대조하고 생체 인증으로 승인한 뒤 여기서 상태를 새로 고치세요."
    public static let commonAlertAction = "Mac 화면 연결 알림 받기"
    public static let watcherHint = "화면 보기 권한을 받은 뒤 iPhone의 「Mac 화면」에서 「\(commonAlertAction)」를 켜면 커뮤니티 Mac의 연결 알림을 받을 수 있습니다."
    public static let approverWatcherHint = "관리 역할은 다른 기기의 등록 요청을 승인할 기기에만 필요합니다. 화면 보기 권한을 받은 iPhone은 커뮤니티 Mac 연결 알림을 받을 수 있습니다."
    /// The phone's own approval-queue line while it is not yet a member: it has no queue, and that is not a fault.
    public static let notMemberQueue = "다른 기기의 등록 요청은 이 휴대폰이 회원이 되고 관리 역할을 받은 뒤에 여기 보입니다."
    /// A member without the management role: it lists no requests, and says where they are approved instead.
    public static func notApproverQueue(_ device: String) -> String {
        "\(device)은 관리 역할이 없어 다른 기기의 등록 요청을 승인하지 않습니다. 승인은 관리 기기에서 합니다."
    }
    /// The phone's request button (ScreenUnifiedEnrollment), named here so the line below says it by its own title.
    public static let requestAction = "선택한 기능 한 번에 등록 요청"
    /// A phone that has never asked: there is nothing to look up yet. 「등록 상태 새로 고침」 used to leave 「관리 역할 조회 전」
    /// and 「등록 요청을 아직 조회하지 않았습니다」 on screen, as if the press had done nothing (iPhone 13, 2026-11-08).
    public static let notRequested = "이 기기는 아직 등록을 요청하지 않았습니다. 아래에서 쓸 기능을 고르고 「\(requestAction)」을 누르세요."
    public static let notWatcher = "등록됨 · 화면 연결 알림을 받으려면 이 iPhone에 커뮤니티 화면 보기 권한이 필요합니다."
    public static let watcherSteps = "화면 보기 권한을 받은 iPhone에서 「Mac 화면」 › 「\(commonAlertAction)」를 켜세요. "
        + "이미 이 Mac에 QR로 직접 등록한 iPhone에서는 Mac 줄의 「\(phoneAlertAction)」도 사용할 수 있습니다."
    /// The Screen window's QR registration button and the phone's scanner, named here so every line says them by their titles.
    /// 2026-12-21: the QR is one plainly named step on the menu bar icon and in the 「Mac 연결」 window; it used to be only
    /// 「고급」 › 「iPhone·iPad 직접 등록 · QR…」 (still there, for people who learned it), three levels down.
    public static let qrAction = "휴대폰·태블릿 연결 (QR)…"
    public static let phoneScanAction = "QR 스캔"
    /// Under a dimmed 「휴대폰·태블릿 연결 (QR)…」 in the menu: the QR needs remote allow on.
    public static let phoneConnectNeedsOn = "원격 허용을 켜면 누를 수 있습니다"
    /// The line under that button in the 「Mac 연결」 window: the next step in each state, so a dimmed button never stands alone.
    /// `turnOnAbove`: the window shows 「원격 허용 켜기」 above (a community-registered Mac); otherwise the only switch is the
    /// direct one in 「고급」, and the line names it instead of pointing at a button that is not there.
    public static func phoneConnectCaption(isOn: Bool, isWaiting: Bool, connected: Bool, turnOnAbove: Bool) -> String {
        if connected { return "지금 다른 기기가 이 Mac에 연결되어 있습니다. 그 연결을 끊은 뒤에 새 기기를 연결할 수 있습니다." }
        if isOn { return "휴대폰·태블릿의 AgentsToZ에서 「\(phoneScanAction)」으로 찍고, 이 Mac에서 Touch ID로 승인하면 끝납니다. 기기마다 한 번만 합니다." }
        if isWaiting { return "이 Mac이 지금 네트워크에서 연결을 받게 되면 누를 수 있습니다. 위의 안내를 따라 주세요." }
        if turnOnAbove { return "먼저 위에서 「원격 허용 켜기」를 누르세요. 켜면 이 버튼을 누를 수 있습니다." }
        return "먼저 원격 허용을 켜세요. 아래 「고급」 › 「iPhone·iPad 직접 등록 · QR」의 「직접 등록으로 켜기 (Touch ID)」로 켭니다."
    }
    /// The phone's per-Mac notification switch (the Mac row's menu, and the registration sheet once it is done). Only a
    /// phone that turned it on counts as watching that Mac (`PushLiveness.isWatching`): registering by QR alone does not.
    public static let phoneAlertAction = "알림 받기"
    /// Shown above the receiving Mac's 「승인 (Touch ID)」 for a phone's QR registration: what approving it also turns on.
    /// On by default (the person's choice, 2026-11-08). The off switch is the Mac's own receiving switch, which was
    /// already the consent to receive; this phone only satisfies the safety watch it needs.
    public static let qrWatcherConsent = "승인한 뒤 휴대폰에서 이 Mac의 「\(phoneAlertAction)」를 켜면 이 휴대폰이 이 Mac의 안전 알림을 받습니다. 커뮤니티의 다른 Mac·기기가 인터넷(Cloudflare)으로 이 Mac에 연결하면 "
        + "이 휴대폰에 알림이 가고, 휴대폰에서 바로 끊을 수 있습니다. 다른 기기의 연결을 받지 않으려면 Screen에서 원격 허용을 끄세요."
    /// The Screen window's line while only this Mac's own phone is watching (no management phone).
    public static let phoneWatchingLine = "이 Mac에 QR로 등록해 「\(phoneAlertAction)」를 켠 휴대폰이 안전 알림을 받고 있어 다른 기기의 연결을 받습니다."

    /// Without the optional direct-registration relay, only the community watcher can open reception.
    public static let noPhoneRelayLine = "다른 기기의 연결을 받지 않습니다 · 공통 안전 알림을 받는 iPhone이 없습니다. "
        + "화면 보기 권한을 받은 iPhone에서 「Mac 화면」 › 「\(commonAlertAction)」를 켜세요."
    public static func receivingSafetyLine(notice: String, reason: ReceivingSafetyReason, phoneWatchAvailable: Bool) -> String {
        reason == .noWatcher && !phoneWatchAvailable ? noPhoneRelayLine : notice
    }
    /// The QR approval window's line in a build without a phone-alert relay: approving still registers the phone for nearby
    /// connections, but it will not watch this Mac's Cloudflare connections, so `qrWatcherConsent` would promise too much.
    public static let qrNoRelayConsent = "이 Screen 빌드에는 휴대폰 알림 중계가 없어, 승인해도 이 휴대폰이 인터넷(Cloudflare) 연결의 안전 알림을 받지 않습니다. "
        + "근거리 연결은 그대로 됩니다."
    public static func qrApprovalLine(phoneWatchAvailable: Bool) -> String { phoneWatchAvailable ? qrWatcherConsent : qrNoRelayConsent }

    public static let bannerAction = "등록 요청 검토…"
    public static func bannerLine(count: Int) -> String { "승인할 기기 등록 요청 \(count)건" }
    public static func bannerNext(names: [String]) -> String {
        let shown = names.prefix(3).joined(separator: ", ") + (names.count > 3 ? " 외 \(names.count - 3)건" : "")
        return "\(shown) · 「\(bannerAction)」을 누르고 요청한 기기의 등록 코드와 같은지 확인한 뒤 Touch ID로 승인하세요. 요청은 10분 뒤 만료됩니다."
    }
    /// The Viewer's Dock badge: the number waiting, or nothing.
    public static func dockBadge(count: Int) -> String? { count > 0 ? String(count) : nil }
}

/// One pending registration request as a management device lists it.
public struct CommunityRequestNotice: Equatable, Sendable {
    public let planId: String, name: String
    public init(planId: String, name: String) { self.planId = planId; self.name = name }
}

/// Announces each pending request once while it stays in the queue. A request that leaves the queue is forgotten, so if
/// the same plan comes back it is announced again. Presentation only: it decides what to tell the person.
public struct CommunityRequestAnnouncer: Sendable {
    private var announced: Set<String> = []
    public init() {}
    /// The requests in `current` that have not been announced yet. They count as announced from now on.
    public mutating func fresh(_ current: [CommunityRequestNotice]) -> [CommunityRequestNotice] {
        let ids = Set(current.map(\.planId))
        announced.formIntersection(ids)
        var seen: Set<String> = []
        let new = current.filter { !announced.contains($0.planId) && seen.insert($0.planId).inserted }
        announced.formUnion(new.map(\.planId))
        return new
    }
}

/// Why the community's safety watcher lets no other device in, as far as the Screen window's wording depends on it
/// (2026-11-09). Read from the safety poll's own error, never from the sentence shown: the window used to compare that
/// sentence with the poller's no-watcher text, so rewording it would have hidden the no-relay line without a sound.
public enum ReceivingSafetyReason: Sendable, Equatable {
    /// The service answered `SAFETY_NO_WATCHER`: no phone watches this Mac. The watcher's own steps end at 「알림 받기」.
    case noWatcher
    /// Anything else: confirmed, not confirmed yet, stopped, expired, or a poll that failed for another reason.
    case other

    public init(pollError error: Error) {
        if case ScreenCommunityError.service("SAFETY_NO_WATCHER") = error { self = .noWatcher } else { self = .other }
    }
}
