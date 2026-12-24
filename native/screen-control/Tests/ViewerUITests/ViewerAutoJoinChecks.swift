#if os(macOS)
import CryptoKit
import XCTest
import ScreenControlCore
@testable import AgentsToZViewer

/// Revision 6 presentation: what the person reads after entering, and the list of Macs that joined by themselves.
final class ViewerAutoJoinChecks: XCTestCase {
    @MainActor func testTheResultSaysWhetherThisMacJoinedOrWhyItAskedForApproval() {
        XCTAssertTrue(ViewerCommunityAccount.registrationCopy(.joinedByItself, fallback: nil).hasPrefix("이 Mac이 커뮤니티에 들어왔습니다."))
        XCTAssertEqual(ViewerCommunityAccount.registrationCopy(.awaitingApproval, fallback: nil), "선택한 기능을 한 번에 등록 요청했습니다. 관리 기기에서 선택 목록을 확인하고 한 번 승인해 주세요.")
        for (code, reason) in [("JOIN_TICKET_NOT_CONFIGURED", "자동 등록이 꺼져 있어"), ("JOIN_TICKET_BACKEND_MISSING", "자동 등록이 꺼져 있어"), ("AUTO_JOIN_OFF", "자동 등록이 꺼져 있어"),
                               ("AUTO_JOIN_SUSPENDED", "최근 자동 등록이 해제되어"), ("REGISTRATION_REVOKED", "해제된 적이 있어"), ("JOIN_TICKET_BACKEND_UNAVAILABLE", "지금 확인하지 못해")] {
            let copy = ViewerCommunityAccount.registrationCopy(.awaitingApproval, fallback: code)
            XCTAssertTrue(copy.contains(reason), code); XCTAssertTrue(copy.contains("관리 기기 승인을 요청했습니다"), code)
            XCTAssertFalse(copy.contains(code), "no raw code in the first line a person reads")
        }
        XCTAssertEqual(ViewerCommunityAccount.registrationCopy(.alreadyRegistered, fallback: "AUTO_JOIN_OFF"), "등록 상태를 확인했습니다. 새 요청은 보내지 않았습니다.")
        XCTAssertEqual(ViewerCommunityAccount.describe(ScreenCommunityError.service("OWNER_APPROVAL_CANCELLED")), "Mac 인증을 취소해 등록 요청을 보내지 않았습니다. 준비되면 다시 눌러 주세요.")
    }
    func testJoinNoticesListOtherMacsWithAnUndoOnlyWhereTheWorkerAllowsIt() throws {
        let issuer = P256.Signing.PrivateKey(), profile = UUID().uuidString.lowercased(), community = UUID().uuidString.lowercased()
        let authority = try ScreenCommunityAuthority(origin: URL(string: "https://fixture.workers.dev")!, issuer: issuer.publicKey, profileID: profile)
        let at: Int64 = 1_800_000_000_000
        func row(_ name: String, change: String = "joined", removed: Bool = false, isSelf: Bool = false, revocable: Bool = true) -> [String: Any] {
            ["joinId": UUID().uuidString.lowercased(), "enrollmentId": UUID().uuidString.lowercased(), "name": name, "change": change, "at": at, "removed": removed, "self": isSelf, "revocable": revocable]
        }
        func notices(_ mode: String, _ rows: [[String: Any]]) throws -> CommunityJoinNotices {
            let bytes = try JSONSerialization.data(withJSONObject: [2, "join-notices", UUID().uuidString.lowercased(), at, ["communityId": community, "autoJoin": mode, "notices": rows]])
            let envelope = ScreenCommunityEnvelope(payload: ScreenCommunityRequest.base64(bytes), signature: ScreenCommunityRequest.base64(try issuer.signature(for: Data("agentstoz.community-access.response/v2\0".utf8) + bytes).rawRepresentation))
            return try CommunityJoinNotices.checked(CommunityAccessReply.verify(envelope, authority: authority, now: Date(timeIntervalSince1970: 1_800_000_000)), communityId: community)
        }
        XCTAssertTrue(ViewerJoinNoticeCopy(nil).isEmpty)
        XCTAssertTrue(ViewerJoinNoticeCopy(try notices("on", [row("3호", isSelf: true)])).isEmpty, "this Mac's own join is not news to it")
        let copy = ViewerJoinNoticeCopy(try notices("suspended", [row("1호"), row("2호", change: "updated", revocable: false), row("4호", removed: true)]), timeZone: TimeZone(identifier: "Asia/Seoul")!)
        XCTAssertEqual(copy.lines.map(\.text), ["1호 · 1월 15일 17:00 들어옴", "2호 · 1월 15일 17:00 기능 변경", "4호 · 1월 15일 17:00 해제됨"])
        XCTAssertEqual(copy.lines.map(\.notice.revocable), [true, false, false])
        XCTAssertEqual(copy.paused, "최근 해제로 자동 등록이 멈춰 있습니다. 새 Mac은 관리 기기 승인으로 들어옵니다.")
        XCTAssertTrue(ViewerJoinNoticeCopy.revoked(name: "1호", autoJoin: .suspended).contains("관리 기기 승인으로"))
        XCTAssertEqual(ViewerJoinNoticeCopy.revoked(name: "1호", autoJoin: .on), "‘1호’ 기기를 커뮤니티에서 해제했습니다.")
    }
}
#endif
