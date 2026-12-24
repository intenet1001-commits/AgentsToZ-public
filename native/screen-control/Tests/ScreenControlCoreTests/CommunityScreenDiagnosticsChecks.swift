#if !CORE_CHECKS
import Foundation
import XCTest
@testable import ScreenControlCore

/// 2026-11-08 (1호 Viewer → 3호, 「Cloudflare 화면 연결을 완료하지 못했습니다」 for every cause): each failure stage gets
/// its own sentence and a public code, and nothing private reaches the code.
final class CommunityScreenDiagnosticsChecks: XCTestCase {
    func testEachStageAndRelayEndingEarnsItsOwnReason() {
        let classify = CommunityScreenConnector.classify
        XCTAssertEqual(classify(TransportError.closed, .hello, .peerUnreachable, false).reason, .notListening)
        XCTAssertEqual(classify(TransportError.closed, .answer, .peerClosed, false).reason, .refused)
        XCTAssertEqual(classify(TransportError.closed, .finish, .peerClosed, false).reason, .refused)
        XCTAssertEqual(classify(TransportError.closed, .answer, .local, true).reason, .silent)
        XCTAssertEqual(classify(TransportError.closed, .answer, .relayClosed, false).reason, .relay)
        XCTAssertEqual(classify(TransportError.closed, .hello, .unacknowledged, false).reason, .relay)
        XCTAssertEqual(classify(HandshakeError.badSignature, .verify, nil, false).reason, .verification)
        XCTAssertEqual(classify(HandshakeError.badSignature, .verify, nil, false).code, "verify.handshake.bad-signature")
        // A peer that closed while we were verifying is still the peer closing, not a registration mismatch.
        XCTAssertEqual(classify(TransportError.closed, .verify, .peerClosed, false).reason, .refused)
        XCTAssertEqual(classify(TransportError.closed, .answer, .peerClosed, false).code, "answer.peer-closed")
    }

    func testMessagesNameTheOtherMacAndCarryTheCode() {
        let refused = CommunityScreenConnectError(.refused, code: "answer.peer-closed").message(name: "아젠투지3호")
        XCTAssertTrue(refused.contains("아젠투지3호의 Screen이 연결을 받지 않았습니다"))
        XCTAssertTrue(refused.contains("아젠투지3호의 Screen 창에 뜬 안내"))
        XCTAssertTrue(refused.contains("안전 알림을 받는 iPhone이 필요합니다"))
        XCTAssertTrue(refused.contains(CommunityApprovalGuide.watcherSteps))
        XCTAssertTrue(refused.contains(CommunityApprovalGuide.commonAlertAction))
        XCTAssertFalse(refused.contains(CommunityApprovalGuide.phoneScanAction))
        XCTAssertFalse(refused.contains(CommunityManagementChoice.grant.title))
        XCTAssertFalse(refused.contains("관리 역할이 있는 휴대폰"))
        // The phone shows these sentences too, so the near end is not called a Mac.
        for reason in [CommunityScreenConnectError.Reason.relay, .verification] {
            XCTAssertFalse(CommunityScreenConnectError(reason, code: "x").message(name: "B").contains("이 Mac의"))
            XCTAssertFalse(CommunityScreenConnectError(reason, code: "x").message(name: "B").contains("두 Mac의"))
        }
        XCTAssertTrue(refused.hasSuffix("(코드: answer.peer-closed)"))
        XCTAssertTrue(refused.contains("아젠투지3호의 Screen 창에 뜬 안내를 확인하세요."))
        let reasons: [CommunityScreenConnectError.Reason] = [.relay, .notListening, .refused, .silent, .verification]
        let texts = Set(reasons.map { CommunityScreenConnectError($0, code: "x").message(name: "B") })
        XCTAssertEqual(texts.count, reasons.count, "every reason reads differently")
        XCTAssertFalse(texts.contains { $0.contains("Cloudflare 화면 연결을 완료하지 못했습니다") }, "the old catch-all sentence is gone")
    }

    /// 2026-11-09: the not-listening sentence sent the person to 「커뮤니티 기기 원격 허용」, which no screen draws, and the
    /// verification one told the phone to press 「커뮤니티 목록 새로 고침」, a Mac Viewer button. Every 「…」 a shared sentence
    /// names is a control its reader can find: the other Mac's Screen or the phone; only the Viewer adds its own list button.
    func testEverySharedSentenceNamesOnlyControlsItsReaderHas() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let screen = try String(contentsOf: root.appending(path: "Sources/AgentsToZScreen/ScreenApp.swift"), encoding: .utf8)
        let list = try String(contentsOf: root.appending(path: "Sources/AgentsToZViewer/TargetList.swift"), encoding: .utf8)
        let phoneApp = root.deletingLastPathComponent().deletingLastPathComponent().appending(path: "mobile/ios/App")
        let phone = try ["ScreenMacsSection.swift", "ScreenRemoteStopMenu.swift", "LANWorkroomView.swift"]
            .map { try String(contentsOf: phoneApp.appending(path: $0), encoding: .utf8) }.joined(separator: "\n")
        let phonePush = try String(contentsOf: phoneApp.deletingLastPathComponent()
            .appending(path: "AgentsToZCore/Sources/AgentsToZCore/WorkroomPush.swift"), encoding: .utf8)
        let farMac = [CommunityScreenConnectError.receivingWindowAction, CommunityScreenConnectError.receivingOnAction, CommunityApprovalGuide.qrAction]
        for label in farMac {
            XCTAssertTrue(screen.contains("Button(\"\(label)\")") || screen.contains("HardwareButton(title: \"\(label)\")"), "the Screen draws 「\(label)」")
        }
        XCTAssertTrue(phone.contains("Button(\"\(CommunityApprovalGuide.phoneScanAction)\""), "the phone draws 「\(CommunityApprovalGuide.phoneScanAction)」")
        XCTAssertTrue(phone.contains("Button(center.subscriptionState(for: mac).actionTitle(method: BiometricApproval.methodName)"),
                      "the phone's Mac row draws its current notification action")
        XCTAssertTrue(phonePush.contains("\"\(CommunityApprovalGuide.phoneAlertAction) · \\(method)\""),
                      "the missing-subscription action uses the shared 「알림 받기」 label")
        XCTAssertTrue(phone.contains("Button(\"Mac 화면\""))
        XCTAssertTrue(phone.contains("Button(CommunityApprovalGuide.commonAlertAction"))
        let viewerButton = "커뮤니티 목록 새로 고침"
        XCTAssertTrue(list.contains("PresentationButton(title: \"\(viewerButton)\")"))
        func labels(_ text: String) -> [String] {
            text.components(separatedBy: "「").dropFirst().compactMap { $0.components(separatedBy: "」").first }
        }
        // The watcher steps say where the QR button is: the menu bar icon's 「고급」 menu (2026-11-09).
        let farMacMenus = ["고급"]
        for menu in farMacMenus { XCTAssertTrue(screen.contains("Menu(\"\(menu)\")"), "the Screen menu bar draws 「\(menu)」") }
        let shared = Set(farMac + farMacMenus + [CommunityApprovalGuide.phoneScanAction, CommunityApprovalGuide.phoneAlertAction, "Mac 화면", CommunityApprovalGuide.commonAlertAction])
        let reasons: [CommunityScreenConnectError.Reason] = [.relay, .notListening, .refused, .silent, .verification]
        for reason in reasons {
            let error = CommunityScreenConnectError(reason, code: "x")
            for label in labels(error.message(name: "3호")) { XCTAssertTrue(shared.contains(label), "\(reason): 「\(label)」 is on no reader's screen") }
            for label in labels(error.message(name: "3호", listRefresh: viewerButton)) {
                XCTAssertTrue(shared.contains(label) || label == viewerButton, "\(reason): 「\(label)」")
            }
            XCTAssertFalse(error.message(name: "3호").contains("커뮤니티 기기 원격 허용"))
            XCTAssertEqual(error.message(name: "3호"), error.message(name: "3호", listRefresh: nil))
        }
        let notListening = CommunityScreenConnectError(.notListening, code: "hello.peer-unreachable").message(name: "3호")
        XCTAssertTrue(notListening.contains("3호에서 메뉴 막대 화면 아이콘 → 「Mac 연결 열기…」 → 「원격 허용 켜기」를 누르세요."))
        XCTAssertTrue(notListening.hasSuffix("(코드: hello.peer-unreachable)"))
        let verification = CommunityScreenConnectError(.verification, code: "v")
        XCTAssertFalse(verification.message(name: "3호").contains(viewerButton), "the phone has no such button")
        XCTAssertFalse(verification.message(name: "3호").contains("양쪽에서"), "the other Mac's Screen has no list button either")
        XCTAssertTrue(verification.message(name: "3호", listRefresh: viewerButton).contains("「커뮤니티 목록 새로 고침」을 누른 뒤 다시 시도하세요."))
        // Only these two take the near end's button; the others read the same on every screen.
        for reason in reasons where reason != .verification {
            let error = CommunityScreenConnectError(reason, code: "x")
            XCTAssertEqual(error.message(name: "3호"), error.message(name: "3호", listRefresh: viewerButton))
        }
    }

    func testCodesStayPublic() {
        XCTAssertEqual(CommunityScreenDiagnostics.code(ScreenCommunityError.service("DESKTOP_TRUST_REQUIRED")), "community.service.DESKTOP_TRUST_REQUIRED")
        XCTAssertEqual(CommunityScreenDiagnostics.code(ScreenCommunityError.service("키 abc/../é 토큰 secret value that is very long indeed and keeps going")),
                       "community.service.abc..secretvaluethatisverylongind")
        XCTAssertEqual(CommunityScreenDiagnostics.code(TransportError.failed("raw text")), "transport.failed")
        XCTAssertEqual(CommunityScreenDiagnostics.code(URLError(.timedOut)), "url.-1001")
        XCTAssertEqual(CommunityScreenDiagnostics.code(HandshakeError.preAuthNotice(.busy)), "handshake.notice.4")
    }

    /// 2026-11-08: 3호's log said only SAFETY_NO_WATCHER; whether this build had a phone-alert relay, and whether a QR phone
    /// watched, had to be found in Info.plist. Each line logs a boolean, a count or a public code, never an endpoint or a key.
    func testTheHostLogsWhetherAPhoneCanWatchItWithNothingPrivate() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let service = try String(contentsOf: root.appending(path: "Sources/ScreenHost/ScreenService.swift"), encoding: .utf8)
        let push = try String(contentsOf: root.appending(path: "Sources/ScreenHost/ScreenPush.swift"), encoding: .utf8)
        for (source, line) in [
            (service, #"CommunityScreenDiagnostics.host.notice("push relay configured=\(self.push != nil, privacy: .public)")"#),
            (service, #"CommunityScreenDiagnostics.host.notice("phone watching=\(watching, privacy: .public)")"#),
            (push, #"CommunityScreenDiagnostics.host.notice("push round phones=\(phones, privacy: .public) watching=\(watching, privacy: .public)")"#),
            (push, #"CommunityScreenDiagnostics.host.error("push round failed code=\(CommunityScreenDiagnostics.code(error), privacy: .public)")"#),
        ] { XCTAssertTrue(source.contains(line), line) }
        // The relay configuration is logged once, at start, right after the push hook is made.
        let hook = try XCTUnwrap(service.range(of: "push = environment.push(liveness) // push hook"))
        let configured = try XCTUnwrap(service.range(of: "push relay configured="))
        XCTAssertLessThan(hook.lowerBound, configured.lowerBound)
        XCTAssertEqual(service.components(separatedBy: "push relay configured=").count, 2)
        // A watching change is logged where the presentation changes, not on every status tick.
        XCTAssertTrue(service.contains("if watching != phoneWatching {\n            phoneWatching = watching\n            CommunityScreenDiagnostics.host.notice(\"phone watching="))
        // 2026-11-09: the round line only when its counts change (or after a failure, or after turning on); every failure stays.
        XCTAssertTrue(push.contains("if roundLog.answered(phones: phones, watching: watching) {\n            CommunityScreenDiagnostics.host.notice(\"push round phones="))
        XCTAssertEqual(push.components(separatedBy: "host.notice(\"push round phones=").count, 2)
        XCTAssertTrue(push.contains("CommunityScreenDiagnostics.host.error(\"push round failed code=\\(CommunityScreenDiagnostics.code(error), privacy: .public)\")\n                        self?.roundLog.failed()"))
        XCTAssertTrue(push.contains("roundLog = .init() // The first round after turning on is logged"))
        for line in push.components(separatedBy: "\n") where line.contains("CommunityScreenDiagnostics.host") {
            for secret in ["endpoint", "identity", "ids", "deviceID", "token", "url", "key"] {
                XCTAssertFalse(line.replacingOccurrences(of: "phones=", with: "").lowercased().contains(secret.lowercased()), line)
            }
            XCTAssertFalse(line.contains("privacy: .private"), line)
        }
    }

    /// 2026-11-09: 「push round phones=… watching=…」 was a notice every 30 s while the relay was on. It is logged when a count
    /// changes and once more after a failed round; the same counts again stay quiet.
    func testTheRelayRoundLineIsLoggedOnlyWhenItsCountsChange() {
        var log = CommunityScreenDiagnostics.PushRoundLog()
        XCTAssertTrue(log.answered(phones: 2, watching: 0), "the first round says where things stand")
        XCTAssertFalse(log.answered(phones: 2, watching: 0))
        XCTAssertFalse(log.answered(phones: 2, watching: 0), "a steady relay is quiet")
        XCTAssertTrue(log.answered(phones: 2, watching: 1), "「알림 받기」 turned on")
        XCTAssertFalse(log.answered(phones: 2, watching: 1))
        XCTAssertTrue(log.answered(phones: 1, watching: 1), "a phone left")
        log.failed()
        XCTAssertTrue(log.answered(phones: 1, watching: 1), "the relay answering again after a failure shows")
        XCTAssertFalse(log.answered(phones: 1, watching: 1))
        XCTAssertTrue(log.answered(phones: 0, watching: 0))
    }

    func testTheScreenWindowSaysWhenTheSafetyChannelBlocksReceiving() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let app = try String(contentsOf: root.appending(path: "Sources/AgentsToZScreen/ScreenApp.swift"), encoding: .utf8)
        XCTAssertTrue(app.contains("if !service.unifiedSafetyReady {"))
        // The window reads the line that knows whether this build has a phone-alert relay (2026-11-08, 3호's 2525).
        XCTAssertTrue(app.contains("Label(service.unifiedSafetyLine"))
        XCTAssertFalse(app.contains("Label(service.unifiedSafetyNotice"))
        XCTAssertTrue(app.contains("CommunityApprovalGuide.qrApprovalLine(phoneWatchAvailable: service.phoneWatchAvailable)"))
        XCTAssertFalse(app.contains("Label(CommunityApprovalGuide.qrWatcherConsent"))
        let service = try String(contentsOf: root.appending(path: "Sources/ScreenHost/ScreenService.swift"), encoding: .utf8)
        XCTAssertTrue(service.contains("incoming refused before handshake reason="))
        XCTAssertTrue(service.contains("public var phoneWatchAvailable: Bool { push != nil }"))
        // 2026-11-09: the no-relay line follows the typed reason the failed poll left, never the poller's sentence.
        XCTAssertTrue(service.contains("CommunityApprovalGuide.receivingSafetyLine(notice: unifiedSafetyNotice, reason: unifiedSafetyReason,"))
        XCTAssertFalse(service.contains("ScreenCommunitySafetyPoller.noWatcherNotice"), "no sentence comparison decides the window's line")
        XCTAssertTrue(service.contains("} catch { self.noteSafetyPoll(failure:error,run:run);throw error }"))
        let viewer = try String(contentsOf: root.appending(path: "Sources/AgentsToZViewer/TargetList.swift"), encoding: .utf8)
        XCTAssertTrue(viewer.contains("ViewerConnection.communityMessage(for: error, name: target.displayName)"))
    }
}
#endif
