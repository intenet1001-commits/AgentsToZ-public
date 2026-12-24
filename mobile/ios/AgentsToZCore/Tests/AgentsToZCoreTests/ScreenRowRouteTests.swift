#if !CORE_CHECKS
@testable import AgentsToZCore
#endif

/// A phone's Mac row that has both a QR registration and a community target: nearby first, Cloudflare only after a path
/// failure before the key exchange.
struct ScreenRowRouteChecks {
    func runAll() throws {
        try testTheQRRegistrationGoesFirst()
        try testOnlyAPathFailureBeforeTheKeyExchangeMovesToCloudflare()
        try testASecondApprovalIsSaidBeforeItIsAsked()
        try testANearbyFailureNamesTheCommunityRouteNotOneAgent()
        try testAFailedQRKeyExchangeNamesTheCommunityOnlyOpen()
        try testAPhoneThatAskedToJoinIsCheckingUntilARefreshAnswered()
        try testAPhoneWaitingForApprovalIsToldSoNotToRegister()
        try testAnEmptyListSaysNoMacYetOnlyOnceTheStandingIsKnown()
        try testARowSaysOneShortLineWithoutRouteJargon()
    }

    /// 2026-12-17 (iPhone 17 Pro): 「커뮤니티 Mac · QR 등록 · 화면 보기 · 조작 · 안전 알림 꺼짐」 was the whole row. One short line now.
    func testARowSaysOneShortLineWithoutRouteJargon() throws {
        try checkEqual(ScreenRowRoute.rowDetail(community: true, qr: true, alertsOff: true), "커뮤니티 · QR 등록 · 알림 꺼짐")
        try checkEqual(ScreenRowRoute.rowDetail(community: true, qr: false, alertsOff: false), "커뮤니티")
        try checkEqual(ScreenRowRoute.rowDetail(community: false, qr: true, alertsOff: false), "QR 등록")
        for community in [true, false] { for qr in [true, false] { for off in [true, false] {
            let line = ScreenRowRoute.rowDetail(community: community, qr: qr, alertsOff: off)
            for jargon in ["근거리", "Cloudflare", "조작", "화면 보기", "자체 중계"] { try checkEqual(line.contains(jargon), false) }
        } } }
    }

    /// The empty Mac list's 「아직 … Mac이 없습니다」 flashed for a registered phone before its first refresh, because it tested
    /// only a nil authorization (2026-11-09). It waits for the answer, and gives way to the start while that is the next step.
    func testAnEmptyListSaysNoMacYetOnlyOnceTheStandingIsKnown() throws {
        let checking = ScreenRowRoute.standing(hasPlan: true, readSinceLaunch: false, joined: false, useOpen: false, waiting: false)
        try checkEqual(ScreenRowRoute.saysNoMacYet(checking), false)
        try checkEqual(ScreenRowRoute.saysNoMacYet(.useNotStarted), false)
        // A phone that never asked, one known to be outside or waiting, and an open use with no Mac all say it.
        for standing in [ScreenRowRoute.CommunityStanding.notJoined, .waitingForApproval, .macNotListed] {
            try checkEqual(ScreenRowRoute.saysNoMacYet(standing), true)
        }
        let neverAsked = ScreenRowRoute.standing(hasPlan: false, readSinceLaunch: false, joined: false, useOpen: false, waiting: false)
        try checkEqual(ScreenRowRoute.saysNoMacYet(neverAsked), true)
    }

    /// A phone whose request is waiting on the management device (plan, an answered refresh, no authorization yet) was told
    /// to register with 「기능 한 번에 등록·공통 사용 인증…」 (2026-11-09). It is told that approval is pending and what follows.
    func testAPhoneWaitingForApprovalIsToldSoNotToRegister() throws {
        try checkEqual(ScreenRowRoute.standing(hasPlan: true, readSinceLaunch: true, joined: false, useOpen: false, waiting: true), .waitingForApproval)
        // Before the first answer it is still 「확인 중」; once approved the authorization answers by itself.
        try checkEqual(ScreenRowRoute.standing(hasPlan: true, readSinceLaunch: false, joined: false, useOpen: false, waiting: true), .checking)
        try checkEqual(ScreenRowRoute.standing(hasPlan: true, readSinceLaunch: true, joined: true, useOpen: false, waiting: true), .useNotStarted)
        // A request that expired (no longer waiting) is outside again: it registers anew.
        try checkEqual(ScreenRowRoute.standing(hasPlan: true, readSinceLaunch: true, joined: false, useOpen: false, waiting: false), .notJoined)
        let start = "한 번 인증하고 사용 시작", join = "기능 한 번에 등록·공통 사용 인증…"
        let text = ScreenRowRoute.nearbyFailure(standing: .waitingForApproval, startUseAction: start, joinAction: join)
        try checkEqual(text.hasPrefix("근거리에서 Mac까지 연결하지 못했습니다."), true)
        try checkEqual(text.contains("관리 기기의 승인을 기다리는 중입니다"), true)
        // What happens next: the start appears on the list once approved; no new request.
        try checkEqual(text.contains("승인되면 Mac 화면 목록에 「\(start)」이 나오고"), true)
        try checkEqual(text.contains("Cloudflare로 열립니다"), true)
        try checkEqual(text.contains(join), false)
        try checkEqual(text.contains("등록하세요"), false)
    }

    /// The authorization is nil both before the first refresh and for a phone outside the community. A phone that asked to
    /// join is said to be outside only after a refresh answered; before that it is 「확인 중」 (2026-11-08 review).
    func testAPhoneThatAskedToJoinIsCheckingUntilARefreshAnswered() throws {
        try checkEqual(ScreenRowRoute.standing(hasPlan: true, readSinceLaunch: false, joined: false, useOpen: false, waiting: false), .checking)
        try checkEqual(ScreenRowRoute.standing(hasPlan: true, readSinceLaunch: true, joined: false, useOpen: false, waiting: false), .notJoined)
        // A phone that never asked has nothing to load: it is not joined at once.
        try checkEqual(ScreenRowRoute.standing(hasPlan: false, readSinceLaunch: false, joined: false, useOpen: false, waiting: false), .notJoined)
        // A loaded authorization answers by itself, whatever was read.
        for read in [false, true] {
            try checkEqual(ScreenRowRoute.standing(hasPlan: true, readSinceLaunch: read, joined: true, useOpen: false, waiting: false), .useNotStarted)
            try checkEqual(ScreenRowRoute.standing(hasPlan: true, readSinceLaunch: read, joined: true, useOpen: true, waiting: false), .macNotListed)
        }
        let checking = ScreenRowRoute.nearbyFailure(standing: .checking, startUseAction: "한 번 인증하고 사용 시작", joinAction: "기능 한 번에 등록·공통 사용 인증…")
        try checkEqual(checking.contains("확인 중"), true)
        // Never tells a phone that may be registered to register.
        try checkEqual(checking.contains("등록하세요"), false)
    }

    /// The key exchange never falls back by itself, so a QR registration the Mac no longer accepts must not leave the row
    /// unopenable: the failure keeps its reason and names the row's community-only open, after closing the viewer.
    func testAFailedQRKeyExchangeNamesTheCommunityOnlyOpen() throws {
        try checkEqual(ScreenRowRoute.communityOnlyAction, "Cloudflare로 열기")
        let reason = "통신 경로는 열렸지만 등록한 Mac의 인증을 마치지 못했습니다."
        let text = ScreenRowRoute.afterQRKeyExchange(reason, action: ScreenRowRoute.communityOnlyAction)
        try checkEqual(text.hasPrefix(reason + " "), true)
        try checkEqual(text.contains("이 화면을 닫고 그 Mac 줄의 ⋯에서 「Cloudflare로 열기」"), true)
        // Never claims it moved or will move by itself.
        try checkEqual(text.contains("엽니다"), false)
    }

    func testTheQRRegistrationGoesFirst() throws {
        try checkEqual(ScreenRowRoute.first(hasQR: true, hasCommunity: true), .qr)
        try checkEqual(ScreenRowRoute.first(hasQR: true, hasCommunity: false), .qr)
        try checkEqual(ScreenRowRoute.first(hasQR: false, hasCommunity: true), .community)
        try checkEqual(ScreenRowRoute.first(hasQR: false, hasCommunity: false), nil)
    }

    func testOnlyAPathFailureBeforeTheKeyExchangeMovesToCloudflare() throws {
        try checkEqual(ScreenRowRoute.next(after: .beforeKeyExchange, hasCommunity: true), .community)
        // A spent approval or the Mac's answer never moves; a cancelled attempt does not either.
        try checkEqual(ScreenRowRoute.next(after: .duringKeyExchange, hasCommunity: true), nil)
        try checkEqual(ScreenRowRoute.next(after: .cancelled, hasCommunity: true), nil)
        // A row with no community target keeps its old behaviour: the failure is the answer.
        for stop in [ScreenRowRoute.QRStop.beforeKeyExchange, .duringKeyExchange, .cancelled] {
            try checkEqual(ScreenRowRoute.next(after: stop, hasCommunity: false), nil)
        }
    }

    func testASecondApprovalIsSaidBeforeItIsAsked() throws {
        let asking = ScreenRowRoute.fallbackNotice(needsApproval: true, method: "Face ID")
        try checkEqual(asking.contains("Cloudflare로 엽니다"), true)
        try checkEqual(asking.contains("Face ID를 한 번 더 확인합니다"), true)
        let open = ScreenRowRoute.fallbackNotice(needsApproval: false, method: "Face ID")
        try checkEqual(open.contains("Face ID"), false)
    }

    func testANearbyFailureNamesTheCommunityRouteNotOneAgent() throws {
        let start = "한 번 인증하고 사용 시작", join = "기능 한 번에 등록·공통 사용 인증…"
        let standings: [(ScreenRowRoute.CommunityStanding, String?)] = [(.checking, nil), (.notJoined, join), (.useNotStarted, start), (.macNotListed, nil)]
        for (standing, control) in standings {
            let text = ScreenRowRoute.nearbyFailure(standing: standing, startUseAction: start, joinAction: join)
            try checkEqual(text.hasPrefix("근거리에서 Mac까지 연결하지 못했습니다."), true)
            try checkEqual(text.contains("Cloudflare로 열립니다"), true)
            // The private-network route needs One Agent; it is not the next step.
            try checkEqual(text.contains("One Agent") || text.contains("사설망 · Cloudflare"), false)
            // Only the control this phone's list draws in that standing, and only after closing the viewer.
            for other in [start, join] where other != control { try checkEqual(text.contains(other), false) }
            if let control {
                try checkEqual(text.contains("이 화면을 닫고 「\(control)」"), true)
            }
        }
    }
}

#if !CORE_CHECKS
import XCTest
final class ScreenRowRouteTests: XCTestCase {
    func testScreenRowRoute() throws { try ScreenRowRouteChecks().runAll() }
}
#endif
