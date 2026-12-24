#if !CORE_CHECKS
import Foundation
import XCTest
@testable import ScreenControlCore

/// 2026-11-08: iPhone 17's request reached 3호 (the first management Mac) but sat unannounced inside the Viewer's sheet. The
/// phone said only 「관리 기기에서 승인」, so the person found nowhere to approve it and it expired.
final class CommunityApprovalGuideChecks: XCTestCase {
    private func notice(_ id: String, _ name: String = "iPhone") -> CommunityRequestNotice { .init(planId: id, name: name) }

    func testEachRequestIsAnnouncedOnceWhileItWaits() {
        var announcer = CommunityRequestAnnouncer()
        XCTAssertEqual(announcer.fresh([notice("a")]), [notice("a")])
        XCTAssertEqual(announcer.fresh([notice("a")]), [], "a minute later the same request is not announced again")
        XCTAssertEqual(announcer.fresh([notice("a"), notice("b", "iPad")]), [notice("b", "iPad")])
        XCTAssertEqual(announcer.fresh([notice("b", "iPad")]), [])
    }

    func testARequestThatLeftTheQueueIsAnnouncedAgainIfItReturns() {
        var announcer = CommunityRequestAnnouncer()
        _ = announcer.fresh([notice("a")])
        XCTAssertEqual(announcer.fresh([]), [])
        XCTAssertEqual(announcer.fresh([notice("a")]), [notice("a")])
    }

    func testADuplicateRowIsAnnouncedOnce() {
        var announcer = CommunityRequestAnnouncer()
        XCTAssertEqual(announcer.fresh([notice("a"), notice("a")]), [notice("a")])
    }

    func testTheRequesterIsToldWhereTheRequestShowsAndThatItExpires() {
        let text = CommunityApprovalGuide.whereToApprove
        XCTAssertTrue(text.contains("커뮤니티를 처음 만든 Mac"))
        XCTAssertTrue(text.contains("AgentsToZ Viewer의 Dock 아이콘"))
        // The button the management Mac shows, by its own title (TargetList's banner).
        XCTAssertTrue(text.contains("「\(CommunityApprovalGuide.bannerAction)」"))
        XCTAssertTrue(text.contains("관리 역할을 받은 휴대폰"))
        XCTAssertTrue(text.contains("10분"))
        XCTAssertEqual(CommunityApprovalGuide.notApproverQueue("이 휴대폰"),
                       "이 휴대폰은 관리 역할이 없어 다른 기기의 등록 요청을 승인하지 않습니다. 승인은 관리 기기에서 합니다.")
        let steps = CommunityApprovalGuide.watcherSteps
        XCTAssertTrue(steps.hasPrefix("화면 보기 권한을 받은 iPhone"))
        XCTAssertTrue(steps.contains(CommunityApprovalGuide.commonAlertAction))
        XCTAssertTrue(steps.contains(CommunityApprovalGuide.phoneAlertAction), "the direct registration remains usable")
        XCTAssertFalse(steps.contains(CommunityManagementChoice.grant.title))
        XCTAssertTrue(CommunityApprovalGuide.qrWatcherConsent.hasPrefix("승인한 뒤 휴대폰에서 이 Mac의 「알림 받기」를 켜면 이 휴대폰이 이 Mac의 안전 알림을 받습니다"),
                      "registering by QR alone does not make the phone watch: its 「알림 받기」 does")
        XCTAssertTrue(CommunityApprovalGuide.phoneWatchingLine.contains("「\(CommunityApprovalGuide.phoneAlertAction)」를 켠 휴대폰"))
        XCTAssertTrue(CommunityApprovalGuide.qrWatcherConsent.contains("끊을 수 있습니다"))
        XCTAssertTrue(CommunityApprovalGuide.qrWatcherConsent.contains("원격 허용을 끄세요"), "the off switch is named")
        for line in [text, CommunityApprovalGuide.watcherHint, CommunityApprovalGuide.notMemberQueue] {
            XCTAssertFalse(line.contains("실패"), line); XCTAssertFalse(line.contains("역할이 없습니다"), line)
        }
    }

    /// 2026-12-21: connecting a phone or tablet took three menu levels (화면 아이콘 › 「고급」 › 「iPhone·iPad 직접 등록 · QR…」),
    /// and the phone quoted that path. It is one plainly named button now, on the menu and in the 「Mac 연결」 window, and the
    /// line under it says what to do next in each state instead of leaving a dimmed button unexplained.
    func testConnectingAPhoneIsOnePlainlyNamedStep() {
        XCTAssertEqual(CommunityApprovalGuide.qrAction, "휴대폰·태블릿 연결 (QR)…")
        for word in ["직접 등록", "iPhone", "iPad", "고급"] { XCTAssertFalse(CommunityApprovalGuide.qrAction.contains(word), word) }
        let caption = { (on: Bool, waiting: Bool, connected: Bool, above: Bool) in
            CommunityApprovalGuide.phoneConnectCaption(isOn: on, isWaiting: waiting, connected: connected, turnOnAbove: above)
        }
        let ready = caption(true, false, false, true)
        XCTAssertTrue(ready.contains("「\(CommunityApprovalGuide.phoneScanAction)」"), ready)
        XCTAssertTrue(ready.contains("Touch ID"), ready)
        let off = caption(false, false, false, true)
        XCTAssertTrue(off.contains("위에서 「원격 허용 켜기」"), off)
        XCTAssertNotEqual(off, ready)
        // A Mac with no community registration has no 「원격 허용 켜기」 above: the line names the direct switch in 「고급」.
        let offDirect = caption(false, false, false, false)
        XCTAssertTrue(offDirect.contains("「직접 등록으로 켜기 (Touch ID)」"), offDirect)
        XCTAssertFalse(offDirect.contains("위에서"), offDirect)
        let waiting = caption(false, true, false, true)
        XCTAssertFalse(waiting.contains("원격 허용을 켜"), "a waiting Mac is already on: \(waiting)")
        let busy = caption(true, false, true, true)
        XCTAssertTrue(busy.contains("끊은 뒤"), busy)
        XCTAssertEqual(CommunityApprovalGuide.phoneConnectNeedsOn, "원격 허용을 켜면 누를 수 있습니다")
        for line in [ready, off, waiting, busy] {
            XCTAssertFalse(line.contains("iPhone"), line); XCTAssertFalse(line.contains("실패"), line)
        }
    }

    /// 2026-11-08: 3호's Screen 2525 had no phone-alert relay, yet its window and QR approval said the QR phone would watch it
    /// once 「알림 받기」 was on. A build without the relay says what it cannot do and the one fix.
    func testABuildWithoutAPhoneAlertRelayNamesNoSwitchThatCouldNotWork() {
        let line = CommunityApprovalGuide.noPhoneRelayLine
        XCTAssertTrue(line.hasPrefix("다른 기기의 연결을 받지 않습니다 · 공통 안전 알림을 받는 iPhone이 없습니다"), line)
        XCTAssertTrue(line.contains(CommunityApprovalGuide.commonAlertAction), "community alerts use the independent relay")
        XCTAssertFalse(line.contains(CommunityApprovalGuide.qrAction), "registering more phones would not help either")
        XCTAssertEqual(CommunityApprovalGuide.receivingSafetyLine(notice: "x", reason: .noWatcher, phoneWatchAvailable: false), line)
        XCTAssertEqual(CommunityApprovalGuide.receivingSafetyLine(notice: "x", reason: .noWatcher, phoneWatchAvailable: true), "x")
        XCTAssertEqual(CommunityApprovalGuide.receivingSafetyLine(notice: "x", reason: .other, phoneWatchAvailable: false), "x")
        // 2026-11-09: the reason is the poll's error, typed; no sentence decides it.
        XCTAssertEqual(ReceivingSafetyReason(pollError: ScreenCommunityError.service("SAFETY_NO_WATCHER")), .noWatcher)
        for other: Error in [ScreenCommunityError.service("SAFETY_INACTIVE"), ScreenCommunityError.service("SAFETY_WATCHER_CHANGED"),
                             ScreenCommunityError.expired, URLError(.timedOut), TransportError.closed] {
            XCTAssertEqual(ReceivingSafetyReason(pollError: other), .other, "\(other)")
        }
        XCTAssertEqual(CommunityApprovalGuide.qrApprovalLine(phoneWatchAvailable: true), CommunityApprovalGuide.qrWatcherConsent)
        let consent = CommunityApprovalGuide.qrApprovalLine(phoneWatchAvailable: false)
        XCTAssertEqual(consent, CommunityApprovalGuide.qrNoRelayConsent)
        XCTAssertFalse(consent.contains(CommunityApprovalGuide.phoneAlertAction), consent)
        XCTAssertTrue(consent.contains("근거리 연결은 그대로 됩니다"), "approving still registers the phone for nearby connections")
    }

    func testTheBannerNamesTheRequestsAndTheButton() {
        XCTAssertEqual(CommunityApprovalGuide.bannerLine(count: 1), "승인할 기기 등록 요청 1건")
        let one = CommunityApprovalGuide.bannerNext(names: ["iPhone"])
        XCTAssertTrue(one.hasPrefix("iPhone · 「등록 요청 검토…」")); XCTAssertTrue(one.contains("Touch ID"))
        let many = CommunityApprovalGuide.bannerNext(names: ["A", "B", "C", "D", "E"])
        XCTAssertTrue(many.hasPrefix("A, B, C 외 2건 · "))
        XCTAssertEqual(CommunityApprovalGuide.dockBadge(count: 0), nil)
        XCTAssertEqual(CommunityApprovalGuide.dockBadge(count: 2), "2")
    }

    /// iPhone 13, 2026-11-08: 「등록 상태 새로 고침」 on a phone that never asked left 「조회 전」 on screen.
    func testAPhoneThatNeverAskedIsToldWhichButtonToPress() {
        let line = CommunityApprovalGuide.notRequested
        XCTAssertTrue(line.contains("「\(CommunityApprovalGuide.requestAction)」"))
        XCTAssertEqual(CommunityApprovalGuide.requestAction, "선택한 기능 한 번에 등록 요청")
        XCTAssertFalse(line.contains("조회"), "nothing was looked up, so the line does not talk about a lookup")
    }

    /// 3호 showed the iPhone 13's request as plain 「iPhone」, the same as the iPhone 17's (iOS 16+ hides the device name).
    func testTwoPhonesNoLongerArriveUnderTheSameName() {
        let thirteen = MobileDeviceName.requestName(assigned: "iPhone", generic: "iPhone", machine: "iPhone14,3")
        let seventeen = MobileDeviceName.requestName(assigned: "iPhone", generic: "iPhone", machine: "iPhone18,1")
        XCTAssertEqual(thirteen, "iPhone 13 Pro Max"); XCTAssertEqual(seventeen, "iPhone 17 Pro")
        XCTAssertNotEqual(thirteen, seventeen)
        XCTAssertEqual(MobileDeviceName.requestName(assigned: "iPad", generic: "iPad", machine: "iPad16,2"), "iPad mini (A17 Pro)")
        // A model this table does not know still differs from its neighbours.
        XCTAssertEqual(MobileDeviceName.requestName(assigned: "iPhone", generic: "iPhone", machine: "iPhone19,1"), "iPhone · iPhone19,1")
        // The person's own name wins when iOS gives it (older iOS, or the entitlement).
        XCTAssertEqual(MobileDeviceName.requestName(assigned: "최천성의 iPhone", generic: "iPhone", machine: "iPhone14,3"), "최천성의 iPhone")
        // A simulator or an odd value falls back to the kind, never to raw text.
        XCTAssertEqual(MobileDeviceName.requestName(assigned: "iPhone", generic: "iPhone", machine: "arm64"), "iPhone")
        XCTAssertEqual(MobileDeviceName.requestName(assigned: "", generic: "", machine: ""), "iPhone·iPad")
        for name in MobileDeviceName.models.values { XCTAssertTrue(RegistrationInvite.isShowableName(name), name) }
    }
}
#endif
