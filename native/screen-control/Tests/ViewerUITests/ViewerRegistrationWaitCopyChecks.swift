#if os(macOS)
import XCTest
@testable import AgentsToZViewer

/// 3호's ten-minute registration code lapsed unapproved: the Viewer said only «유효 시간 안에 확인하세요»
/// (2026-11-06). While a code is live the person must see how long is left and where the 관리 기기 shows it.
final class ViewerRegistrationWaitCopyChecks: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_793_900_000)
    private func expires(after seconds: Double) -> Int64 { Int64((now.timeIntervalSince1970 + seconds) * 1000) }

    func testWaitingNamesTheMinutesLeftAndBothApprovalPlaces() {
        let message = ViewerRegistrationWaitCopy.message(deviceName: "아젠투지3호-회사", expiresAt: expires(after: 600), now: now)
        XCTAssertTrue(message.contains("10분 안에"), message)
        XCTAssertTrue(message.contains("「아젠투지 커뮤니티」"), message)
        XCTAssertTrue(message.contains("「AgentsToZ 커뮤니티 기기」"), message)
        XCTAssertTrue(message.contains("「아젠투지3호-회사 · 기능 등록 검토」"), message)
        XCTAssertTrue(message.contains("다시 요청"), message)
    }

    func testMinutesRoundUpSoTheLastMinuteIsNeverZero() {
        XCTAssertTrue(ViewerRegistrationWaitCopy.message(deviceName: "Mac", expiresAt: expires(after: 599), now: now).contains("10분 안에"))
        XCTAssertTrue(ViewerRegistrationWaitCopy.message(deviceName: "Mac", expiresAt: expires(after: 30), now: now).contains("1분 안에"))
        XCTAssertTrue(ViewerRegistrationWaitCopy.message(deviceName: "Mac", expiresAt: expires(after: -5), now: now).contains("1분 안에"))
    }
}
#endif
