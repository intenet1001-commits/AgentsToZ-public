import Foundation
#if !CORE_CHECKS
@testable import AgentsToZCore
#endif

/// The phone's refusal screen for a community (Cloudflare) connection the Mac's Screen closed before answering.
struct ScreenCommunityRefusalChecks {
    let labels = ScreenCommunityRefusal.Labels(macQRAction: "휴대폰·태블릿 연결 (QR)…", phoneScanAction: "QR 스캔",
                                               alertButton: "이 Mac의 알림 받기 · Face ID")

    func runAll() throws {
        try testOnlyAQRMacWithAlertsOffOffersTheSwitch()
        try testEverySentenceNamesOnlyAControlOnThisScreenOrSaysToCloseFirst()
        try testWithoutAReopenButtonTheWaitSaysToCloseFirst()
        try testAlertsTurnedOnJustNowSayToWaitForTheMacsRound()
        try testARefusalWaitsForTheMacOnlyWithinThreeRoundsOfTurningOn()
        try testABuildWithoutTheRelayDoesNotSayCloudflareCannotOpen()
    }

    func testOnlyAQRMacWithAlertsOffOffersTheSwitch() throws {
        try checkEqual(ScreenCommunityRefusal.offersAlerts(.alertsOff), true)
        for watch in [ScreenCommunityRefusal.Watch.notRegistered, .watching, .pushUnavailable] {
            try checkEqual(ScreenCommunityRefusal.offersAlerts(watch), false)
        }
    }

    func testEverySentenceNamesOnlyAControlOnThisScreenOrSaysToCloseFirst() throws {
        let off = ScreenCommunityRefusal.message(name: "3호", watch: .alertsOff, code: "answer.peer-closed", labels: labels, waitSeconds: 30)
        // The one button it names is the one on this screen; it no longer points at a list row the viewer covers.
        try checkEqual(off.contains("아래 「이 Mac의 알림 받기 · Face ID」"), true)
        try checkEqual(off.contains("Mac 줄"), false)
        try checkEqual(off.hasSuffix("(코드: answer.peer-closed)"), true)
        // Not 「누른 뒤 닫고 다시 여세요」: the Mac counts the new watcher only at its next push round (2026-11-09).
        try checkEqual(off.contains("다시 여"), false)
        let unregistered = ScreenCommunityRefusal.message(name: "3호", watch: .notRegistered, code: "c", labels: labels, waitSeconds: 30)
        // A control off this screen is named only after 「이 화면을 닫은 뒤」.
        // The Mac's real QR control, by its path: 「기기 등록…」 exists on no Mac (2026-11-09).
        // 2026-12-21: one step from the menu bar icon, no 「고급」 on the way.
        try checkEqual(unregistered.contains("3호 메뉴 막대의 화면 아이콘 › 「휴대폰·태블릿 연결 (QR)…」로 QR을 띄우고"), true)
        try checkEqual(unregistered.contains("고급"), false)
        try checkEqual(unregistered.contains("기기 등록…"), false)
        try checkEqual(ScreenCommunityRefusal.macQRPlace(qrAction: "휴대폰·태블릿 연결 (QR)…"), "메뉴 막대의 화면 아이콘 › 「휴대폰·태블릿 연결 (QR)…」")
        try checkEqual(unregistered.contains("이 화면을 닫은 뒤 「QR 스캔」"), true)
        try checkEqual(unregistered.contains("알림 받기"), false)
        for watch in [ScreenCommunityRefusal.Watch.watching, .pushUnavailable] {
            let text = ScreenCommunityRefusal.message(name: "3호", watch: watch, code: "c", labels: labels, waitSeconds: 30)
            try checkEqual(text.contains("「"), false)
            try checkEqual(text.hasPrefix("3호의 Screen이 연결을 받지 않았습니다. "), true)
        }
    }

    func testWithoutAReopenButtonTheWaitSaysToCloseFirst() throws {
        let after = ScreenCommunityRefusal.settling(name: "3호", code: "c", waitSeconds: 30, reopenAction: nil)
        try checkEqual(after.contains("「"), false)
        try checkEqual(after.contains("3호에 30초쯤 뒤 반영되니, 그때 닫고 다시 여세요."), true)
        try checkEqual(after.hasSuffix("(코드: c)"), true)
    }

    /// The Mac sees a new watcher only on its next push round, so a reopen right after 「알림 받기」 is refused again
    /// (2026-11-08 review). The refusal that follows waits one round for the screen's own 「다시 열기」 instead of being the
    /// already-watching sentence that sends the person to the Mac's Screen window (2026-11-09).
    func testAlertsTurnedOnJustNowSayToWaitForTheMacsRound() throws {
        try checkEqual(ScreenCommunityRefusal.reopenAction, "다시 열기")
        let settling = ScreenCommunityRefusal.settling(name: "3호", code: "c", waitSeconds: 30, reopenAction: ScreenCommunityRefusal.reopenAction)
        try checkEqual(settling.hasPrefix("3호의 Screen이 연결을 받지 않았습니다. "), true)
        try checkEqual(settling.contains("방금 켠 알림은 3호에 30초쯤 뒤 반영됩니다. 아래 「다시 열기」가 켜지면 누르세요."), true)
        try checkEqual(settling.contains("Screen 창"), false)
        try checkEqual(settling.hasSuffix("(코드: c)"), true)
        try checkEqual(ScreenCommunityRefusal.settling(name: "1호", code: "c", waitSeconds: 45, reopenAction: nil).contains("45초쯤"), true)
        let watching = ScreenCommunityRefusal.message(name: "3호", watch: .watching, code: "c", labels: labels, waitSeconds: 30)
        try checkEqual(watching.contains("방금 켰다면 닫은 뒤 30초쯤 기다렸다가 다시 열고"), true)
        // The Mac window is titled 「Mac 연결」 (ScreenApp.swift); there is no 「Screen 창」. No 「」 here: it is off this screen.
        try checkEqual(watching.contains("3호의 Mac 연결 창에 뜬 안내"), true)
        try checkEqual(watching.contains("Screen 창"), false)
        // Only the already-watching phone is told to wait; the others have something to do first.
        for watch in [ScreenCommunityRefusal.Watch.alertsOff, .notRegistered, .pushUnavailable] {
            try checkEqual(ScreenCommunityRefusal.message(name: "3호", watch: watch, code: "c", labels: labels, waitSeconds: 30).contains("30초"), false)
        }
    }

    /// Alerts turned on less than three push rounds before the refusal, or on the refusal screen after it, are the Mac not
    /// having counted them yet. Later, or with no record of turning them on (a relaunch), another gate refused.
    func testARefusalWaitsForTheMacOnlyWithinThreeRoundsOfTurningOn() throws {
        let on = Date(timeIntervalSince1970: 1_000_000)
        try checkEqual(ScreenCommunityRefusal.isSettling(turnedOnAt: nil, refusedAt: on, waitSeconds: 30), false)
        try checkEqual(ScreenCommunityRefusal.isSettling(turnedOnAt: on, refusedAt: on.addingTimeInterval(-5), waitSeconds: 30), true)
        try checkEqual(ScreenCommunityRefusal.isSettling(turnedOnAt: on, refusedAt: on.addingTimeInterval(10), waitSeconds: 30), true)
        try checkEqual(ScreenCommunityRefusal.isSettling(turnedOnAt: on, refusedAt: on.addingTimeInterval(89), waitSeconds: 30), true)
        try checkEqual(ScreenCommunityRefusal.isSettling(turnedOnAt: on, refusedAt: on.addingTimeInterval(90), waitSeconds: 30), false)
        // 「다시 열기」 is active one round after the alerts went on, with a few seconds for the relay.
        try checkEqual(ScreenCommunityRefusal.reopenAt(turnedOnAt: on, waitSeconds: 30), on.addingTimeInterval(35))
    }

    /// A management device's common safety alerts watch a Mac without this build's push relay, so a phone without the
    /// relay is told what it cannot do itself and the two ways out, not that Cloudflare cannot open (2026-11-08 review).
    func testABuildWithoutTheRelayDoesNotSayCloudflareCannotOpen() throws {
        let text = ScreenCommunityRefusal.message(name: "3호", watch: .pushUnavailable, code: "c", labels: labels, waitSeconds: 30)
        try checkEqual(text.contains("Cloudflare 연결을 열 수 없습니다"), false)
        try checkEqual(text.contains("이 기기로는 3호의 안전 알림을 켤 수 없습니다"), true)
        // The watcher is an admin phone's 「공통 알림 허용·상태 반영」; an admin Mac has no such switch (2026-11-09 review).
        try checkEqual(text.contains("관리용 iPhone·iPad에서 공통 알림을 켜 두거나"), true)
        try checkEqual(text.contains("관리 기기"), false)
        try checkEqual(text.contains("공통 안전 알림"), false)
        try checkEqual(text.contains("알림 중계가 들어간 AgentsToZ로 업데이트하세요"), true)
        try checkEqual(ScreenCommunityRefusal.offersAlerts(.pushUnavailable), false)
    }
}

#if !CORE_CHECKS
import XCTest
final class ScreenCommunityRefusalTests: XCTestCase {
    func testScreenCommunityRefusal() throws { try ScreenCommunityRefusalChecks().runAll() }
}
#endif
