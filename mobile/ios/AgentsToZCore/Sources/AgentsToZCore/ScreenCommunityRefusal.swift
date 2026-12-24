import Foundation

/// What the phone says when a Mac's Screen closed this phone's community (Cloudflare) connection before answering
/// (`answer.peer-closed`). The Mac does not say which of its gates refused. The safety watch is the one this phone can
/// fix, and every refusal seen on real devices was that one (2026-11-08, iPhone 17 Pro → 3호: `safety-not-ready`).
///
/// Each sentence names only a control that is on the refusal screen itself, or says to close it first: the shared
/// refusal text pointed at 「그 Mac 줄의 알림 받기」, which is not on the full-screen viewer (and, before one row per Mac,
/// was not on the list either). The connection is never retried here; the person opens the Mac again.
public enum ScreenCommunityRefusal {
    /// How this phone stands as that Mac's safety watcher.
    public enum Watch: Equatable, Sendable {
        /// This phone is not registered at that Mac by QR, so it cannot watch it.
        case notRegistered
        /// Registered by QR with 「알림 받기」 off (or needing to be turned on again): the one-tap fix.
        case alertsOff
        /// Registered by QR and watching: another gate refused, which only the Mac's Screen window names.
        case watching
        /// This app build has no push relay (`AgentsToZScreenPushURL`), so it cannot turn on any Mac's 「알림 받기」. A management
        /// phone's common alerts (「공통 알림 허용·상태 반영」) still watch the Mac without it, so the connection is not impossible.
        /// Only an admin mobile can be that watcher (`screenSafety.ts`), so the copy says 관리 휴대폰, not 관리 기기 (an admin Mac has no such switch).
        case pushUnavailable
    }

    /// The controls the sentences name, from the shared copy (`CommunityApprovalGuide`) so the Mac and the phone agree.
    public struct Labels: Equatable, Sendable {
        /// The Mac Screen's QR button, e.g. 「휴대폰·태블릿 연결 (QR)…」.
        public let macQRAction: String
        /// The phone's registration button, e.g. 「QR 스캔」.
        public let phoneScanAction: String
        /// The refusal screen's own button, e.g. 「이 Mac의 알림 받기 · Face ID」.
        public let alertButton: String
        public init(macQRAction: String, phoneScanAction: String, alertButton: String) {
            self.macQRAction = macQRAction; self.phoneScanAction = phoneScanAction; self.alertButton = alertButton
        }
    }

    /// Where a Mac shows the QR this phone registers with: AgentsToZ Screen's menu bar icon › its QR button (`qrAction`,
    /// ScreenApp.swift), which works only while that Mac's 원격 허용 is on. The phone used to name a control no Mac shows
    /// (2026-11-09), then a path three levels down through 「고급」; the button is on the menu's first level since 2026-12-21.
    /// One phrase for every phone sentence that sends the person to that QR.
    public static func macQRPlace(qrAction: String) -> String { "메뉴 막대의 화면 아이콘 › 「\(qrAction)」" }

    /// Whether the refusal screen offers the one-tap alert switch. Only a QR-registered Mac whose alerts are off has it.
    public static func offersAlerts(_ watch: Watch) -> Bool { watch == .alertsOff }

    /// One status sentence and one next step, then the public code for diagnosis. `waitSeconds` is how often the Mac asks
    /// the relay who watches it (its push round, `RemoteStopPoller.interval`): alerts turned on just now reach it only then.
    public static func message(name: String, watch: Watch, code: String, labels: Labels, waitSeconds: Int) -> String {
        let reason = "\(name)의 Screen이 연결을 받지 않았습니다."
        let next: String
        switch watch {
        case .alertsOff:
            // No reopen at once: the Mac counts the new watcher only at its next push round, and this screen then says to
            // wait (`settling`, 2026-11-09).
            next = "이 기기가 \(name)의 안전 알림을 받고 있지 않습니다. 아래 「\(labels.alertButton)」를 누르세요."
        case .notRegistered:
            next = "Cloudflare 연결은 \(name)에 QR로 등록해 알림을 켠 휴대폰이 있어야 열립니다. \(name) \(macQRPlace(qrAction: labels.macQRAction))로 QR을 띄우고, 이 화면을 닫은 뒤 「\(labels.phoneScanAction)」으로 찍으세요."
        case .watching:
            // Alerts this phone turned on within three rounds get `settling` instead; this one still hedges for a relaunch,
            // which forgets when they went on.
            next = "이 기기는 \(name)의 안전 알림을 받고 있습니다. 방금 켰다면 닫은 뒤 \(waitSeconds)초쯤 기다렸다가 다시 열고, 그래도 안 되면 \(name)의 Mac 연결 창에 뜬 안내를 확인하세요."
        case .pushUnavailable:
            // Only this phone's own watch is missing (2026-11-08 review: saying Cloudflare could not open at all was too strong).
            next = "이 앱 빌드에는 알림 중계가 없어 이 기기로는 \(name)의 안전 알림을 켤 수 없습니다. 관리용 iPhone·iPad에서 공통 알림을 켜 두거나, 알림 중계가 들어간 AgentsToZ로 업데이트하세요."
        }
        return "\(reason) \(next) (코드: \(code))"
    }

    /// The refusal screen's own reopen button: a new connection the person starts, with its own Face ID, never a retry
    /// by itself.
    public static let reopenAction = "다시 열기"
    /// Seconds past one push round before 「다시 열기」 is active, for the relay's answer to reach the Mac.
    public static let reopenMarginSeconds = 5

    /// Whether a refusal of a phone that now watches the Mac came before the Mac could count it: this phone turned that
    /// Mac's alerts on less than three push rounds before the refusal, or after it (on the refusal screen). Later, or with
    /// no record of turning them on (the app was relaunched), another gate refused and `.watching` names the Mac's window.
    public static func isSettling(turnedOnAt: Date?, refusedAt: Date, waitSeconds: Int) -> Bool {
        guard let turnedOnAt else { return false }
        return refusedAt.timeIntervalSince(turnedOnAt) < TimeInterval(3 * waitSeconds)
    }

    /// When 「다시 열기」 becomes active: one push round after the alerts went on, and a few seconds for the relay.
    public static func reopenAt(turnedOnAt: Date, waitSeconds: Int) -> Date {
        turnedOnAt.addingTimeInterval(TimeInterval(waitSeconds + reopenMarginSeconds))
    }

    /// The refusal while the Mac has not counted alerts this phone just turned on: wait one push round, then open again,
    /// so the person is not sent back at once and refused into the `.watching` sentence (2026-11-08 and 11-09 reviews).
    /// With the screen's own reopen button it names that button; without one it says to close first.
    public static func settling(name: String, code: String, waitSeconds: Int, reopenAction: String?) -> String {
        let reason = "\(name)의 Screen이 연결을 받지 않았습니다."
        let next = reopenAction.map { "방금 켠 알림은 \(name)에 \(waitSeconds)초쯤 뒤 반영됩니다. 아래 「\($0)」가 켜지면 누르세요." }
            ?? "방금 켠 알림은 \(name)에 \(waitSeconds)초쯤 뒤 반영되니, 그때 닫고 다시 여세요."
        return "\(reason) \(next) (코드: \(code))"
    }
}
