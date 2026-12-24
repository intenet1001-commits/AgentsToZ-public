import Foundation

/// Display-only metadata from an already verified prepared registration. It grants no device or manager authority.
public struct CommunityPendingRegistrationPresentation: Equatable, Sendable {
    public let code: String
    public let expiresAt: Int64
    public init?(digest: String?, expiresAt: Int64?, waiting: Bool, at now: Date = Date()) {
        guard waiting, let digest, let code = CommunityEnrollmentCode.formatted(digest: digest), let expiresAt,
              expiresAt > Int64(now.timeIntervalSince1970 * 1000) else { return nil }
        self.code = code; self.expiresAt = expiresAt
    }
    /// A successful v2 pending lookup can coexist with no legacy membership; every other failure stays negative.
    public func preservesPending(afterLegacyError code: String, unifiedRefreshSucceeded: Bool, legacyCertificateLookupFailed: Bool, hasAuthorization: Bool) -> Bool {
        code == "NOT_ENROLLED" && unifiedRefreshSucceeded && legacyCertificateLookupFailed && !hasAuthorization
    }
}

/// Display-only handling of a successful own-registration lookup, not membership or manager authority.
public enum CommunityAbsentRegistrationPresentation {
    public enum Disposition: Equatable, Sendable { case unregistered, superseded, failure }
    /// Supersession must be handled separately from failure: falling through would clear a newer request.
    public static func disposition(_ absence: CommunityRegistrationAbsence?, currentPlan: CommunityAccessPlan?,
        authority: ScreenCommunityAuthority, afterLegacyError code: String, unifiedRefreshSucceeded: Bool,
        legacyCertificateLookupFailed: Bool, observationIsCurrent: Bool, hasNewRegistrationState: Bool,
        now: Date = Date()) -> Disposition {
        guard confirmsNoMembership(absence, currentPlan: currentPlan, authority: authority, afterLegacyError: code,
            unifiedRefreshSucceeded: unifiedRefreshSucceeded, legacyCertificateLookupFailed: legacyCertificateLookupFailed,
            hasAuthorization: false, now: now) else { return .failure }
        guard observationIsCurrent, !hasNewRegistrationState else { return .superseded }
        return .unregistered
    }
    public static let approvalQueueMessage = "이 기기는 등록 전이므로 관리자 승인 요청 목록을 조회하지 않습니다."
    public static func confirmsNoMembership(_ absence: CommunityRegistrationAbsence?, currentPlan: CommunityAccessPlan?,
        authority: ScreenCommunityAuthority, afterLegacyError code: String, unifiedRefreshSucceeded: Bool,
        legacyCertificateLookupFailed: Bool, hasAuthorization: Bool, now: Date = Date()) -> Bool {
        guard code == "NOT_ENROLLED", unifiedRefreshSucceeded, legacyCertificateLookupFailed, !hasAuthorization,
              let absence, let currentPlan else { return false }
        return absence.matches(currentPlan, authority: authority, now: now)
    }
}

/// Display after the registration service answered that this device is not, or no longer, a member and the
/// caller kept no pending request on the strength of that answer. That answer is a membership reply, not a
/// failed lookup, so the screen says what the device is and what to press next. It never claims an approval
/// wait the device cannot show, and never says a lookup failed. Display only: it grants no membership,
/// manager role or request authority.
public enum CommunityUnregisteredPresentation {
    public struct Display: Equatable, Sendable {
        public let message: String
        public let managementStatus: String
        public let approvalQueueStatus: String
    }
    /// `ownRequestWaiting` is nil when this read could not tell whether the device's own request is still open.
    /// Returns nil for every other code, so a real failure keeps its failure presentation.
    public static func display(afterLegacyError code: String, ownRequestWaiting: Bool?) -> Display? {
        switch code {
        case "NOT_ENROLLED":
            switch ownRequestWaiting {
            case true?: return Display(message: waitingMessage, managementStatus: "관리 기기 등록 승인 대기",
                                       approvalQueueStatus: CommunityAbsentRegistrationPresentation.approvalQueueMessage)
            case false?: return Display(message: notRequestedMessage, managementStatus: "이 기기 등록 전",
                                        approvalQueueStatus: CommunityAbsentRegistrationPresentation.approvalQueueMessage)
            case nil: return Display(message: notEnrolledMessage, managementStatus: "이 기기 등록 전",
                                     approvalQueueStatus: CommunityAbsentRegistrationPresentation.approvalQueueMessage)
            }
        case "REGISTRATION_REVOKED":
            return Display(message: ownRequestWaiting == true ? revokedWaitingMessage : revokedMessage, managementStatus: "등록 해제됨",
                           approvalQueueStatus: revokedApprovalQueueMessage)
        default: return nil
        }
    }
    /// The general answer when only "not a member" is known: both next steps, so neither a wait nor a duplicate request is implied.
    public static let notEnrolledMessage = "이 기기는 아직 커뮤니티에 등록되지 않았습니다. 등록을 요청했다면 관리 기기에서 승인해 주세요. 요청하지 않았다면 사용할 기능을 골라 등록을 요청하세요."
    public static let notRequestedMessage = "이 기기는 아직 커뮤니티에 등록되지 않았고 승인을 기다리는 요청도 없습니다. 사용할 기능을 골라 등록을 요청하세요."
    public static let waitingMessage = "이 기기는 아직 커뮤니티 회원이 아닙니다. 보낸 등록 요청을 관리 기기에서 승인하면 사용할 수 있습니다. " + CommunityApprovalGuide.whereToApprove
    public static let revokedMessage = "이 기기의 커뮤니티 등록이 해제됐습니다. 다시 사용하려면 사용할 기능을 골라 새로 등록을 요청하세요."
    public static let revokedWaitingMessage = "이 기기의 이전 커뮤니티 등록은 해제됐습니다. 새로 보낸 등록 요청을 관리 기기에서 승인하면 다시 사용할 수 있습니다."
    public static let revokedApprovalQueueMessage = "이 기기는 등록이 해제돼 관리자 승인 요청 목록을 조회하지 않습니다."
}

/// The service refused a request to join because the owner made the community invite-only (2026-11-10). Nothing was queued
/// and no management device was notified, so the screen says so in both languages and never implies a pending approval.
public enum CommunityEnrollmentInvitePresentation {
    public static func message(for code: String) -> String? {
        switch code {
        case "ENROLLMENT_INVITE_REQUIRED": return requiredMessage
        case "ENROLLMENT_INVITE_INVALID": return invalidMessage
        default: return nil
        }
    }
    public static let requiredMessage = "이 커뮤니티는 초대받은 기기만 등록을 요청할 수 있어 요청이 접수되지 않았습니다. 커뮤니티 관리자에게 초대를 받거나 등록 받기를 열어 달라고 하세요. (This community accepts invited devices only, so the request was not accepted. Ask its owner for an invitation, or to open enrollment.)"
    public static let invalidMessage = "초대가 만료됐거나 이미 사용돼 등록 요청이 접수되지 않았습니다. 커뮤니티 관리자에게 새 초대를 받으세요. (The invitation has expired or was already used, so the request was not accepted. Ask the community owner for a new one.)"
}

/// RAM-only ordering for registration presentation. This is not enrollment or use authority.
/// Starting a request invalidates older reads even if that request fails or retains the same plan.
public struct CommunityRegistrationPresentationRevision: Sendable {
    public struct Observation: Equatable, Sendable { fileprivate let revision: UInt64 }
    private var revision: UInt64 = 0
    private var requesting = false
    public init() {}
    public var observation: Observation { .init(revision: revision) }
    public mutating func beginRequest() -> Observation { revision &+= 1; requesting = true; return observation }
    public mutating func finishRequest(_ request: Observation) { if request == observation { requesting = false } }
    public mutating func invalidate() { revision &+= 1; requesting = false }
    public func isCurrent(_ read: Observation, duringOwnRequest: Bool = false) -> Bool {
        read == observation && (!requesting || duringOwnRequest)
    }
}
