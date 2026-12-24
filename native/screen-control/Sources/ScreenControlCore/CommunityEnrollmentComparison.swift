import Foundation

/// When approving a registration needs the registration-code comparison (revision 5, 2026-11-07, the person chose
/// 「One tap」: entering sends the request, the management device approves with one tap and Face ID/Touch ID).
///
/// The code exists so a management device can tell requests apart: anyone holding the public community configuration can
/// stage a request named like a real device. One tap is safe only when the name points at exactly one candidate — no other
/// pending request has that name and no current member has it with another host key. A management-role change always
/// compares, and so does a review opened without a member list (fail closed). Approval still signs the full plan digest
/// either way; only the person's comparison step is skipped.
public enum CommunityEnrollmentComparison: Equatable, Sendable {
    case notNeeded, managementChange, duplicatePending, nameMatchesOtherDevice, membersUnknown
    public var required: Bool { self != .notNeeded }
    /// One sentence for the review, saying why the person compares this time.
    public var reason: String? {
        switch self {
        case .notNeeded: return nil
        case .managementChange: return "관리 역할을 바꾸는 승인이라 상대 기기 화면의 등록 코드와 같은지 확인합니다."
        case .duplicatePending: return "같은 이름의 요청이 둘 이상이라 상대 기기 화면의 등록 코드와 같은지 확인합니다."
        case .nameMatchesOtherDevice: return "이 이름의 기존 기기와 기기 키가 달라 상대 기기 화면의 등록 코드와 같은지 확인합니다."
        case .membersUnknown: return "커뮤니티 기기 목록을 확인하지 못해 상대 기기 화면의 등록 코드와 같은지 확인합니다."
        }
    }
    /// What the comparison needs of a current member: its shown name and its host key.
    public struct Member: Equatable, Sendable {
        public let name: String, hostKey: Data
        public init(name: String, hostKey: Data) { self.name = name; self.hostKey = hostKey }
        public init(_ member: ScreenCommunityMember) { self.init(name: member.name, hostKey: member.hostKey) }
    }
    public static func judge(review: CommunityAccessReview, pendingNames: [String], members: [Member]?) -> Self {
        if review.management != nil { return .managementChange }
        let name = normalized(review.plan.name)
        if pendingNames.filter({ normalized($0) == name }).count > 1 { return .duplicatePending }
        guard let members else { return .membersUnknown }
        if members.contains(where: { normalized($0.name) == name && ScreenCommunityRequest.base64($0.hostKey) != review.plan.hostKey }) {
            return .nameMatchesOtherDevice
        }
        return .notNeeded
    }
    /// Spaces and letter case never tell two device names apart for a person reading them.
    static func normalized(_ name: String) -> String { name.filter { !$0.isWhitespace }.lowercased() }
}
