import Foundation

/// The 「Mac 화면」 list opening the Mac a workspace page named after that Mac brought one of its AI sessions' windows
/// forward (`external-sessions.viewer`). The page passes only that Mac's Screen fingerprint; the list opens one of the rows it
/// already draws whose registered public key has that fingerprint, through the row's own route and Face ID.
///
/// 2026-11-28: the list looked once, as it appeared, so a community Mac whose list had not loaded yet — or one listed only
/// after 「한 번 인증하고 사용 시작」 — always ended in 「확인하지 못했습니다」. It now waits for the list to load, and for the
/// person to start the community use when that is the next step, and opens the Mac as soon as its one row appears.
public enum ScreenViewerHandoff {
    public struct Request: Equatable, Identifiable, Sendable {
        public let id: UUID
        public let fingerprint: String
        public let allowsDeferredOpen: Bool

        public init?(id: UUID, fingerprint: String, allowsDeferredOpen: Bool) {
            guard fingerprint.utf8.count == 64, fingerprint.utf8.allSatisfy({
                (48...57).contains($0) || (97...102).contains($0)
            }) else { return nil }
            self.id = id
            self.fingerprint = fingerprint
            self.allowsDeferredOpen = allowsDeferredOpen
        }

        /// A late cancellation from a previous host selection leaves the newer request intact.
        public static func applying(_ message: String, to current: Self?) -> Self? {
            guard message.utf8.count <= 106 else { return current }
            let parts = message.split(separator: ":", omittingEmptySubsequences: false)
            guard parts.count >= 2, parts[1].utf8.count == 36, let id = UUID(uuidString: String(parts[1])) else { return current }
            if parts.count == 2, parts[0] == "cancel", current?.id == id { return nil }
            guard parts.count == 3, parts[0] == "open", current?.id != id,
                  let request = Self(id: id, fingerprint: String(parts[2]), allowsDeferredOpen: true) else { return current }
            return request
        }
    }

    public enum Presentation: Equatable, Sendable { case viewer, wait, picker }

    public static let directWaitLimit: Duration = .seconds(3)

    /// A phone renamed between QR registrations can hold multiple credentials for the same pinned Mac.
    /// Keep the first list position and display the newest credential. The credentials stay in storage.
    public static func preferredQRRows<Row>(_ registrations: [Row], fingerprint: KeyPath<Row, String>,
                                             registeredAt: KeyPath<Row, Date>) -> [Row] {
        var positions: [String: Int] = [:]
        var rows: [Row] = []
        for registration in registrations {
            let id = registration[keyPath: fingerprint]
            if let position = positions[id] {
                if rows[position][keyPath: registeredAt] <= registration[keyPath: registeredAt] {
                    rows[position] = registration
                }
            } else {
                positions[id] = rows.count
                rows.append(registration)
            }
        }
        return rows
    }

    public static func presentation(for step: Step, request: Request, expired: Bool) -> Presentation {
        switch step {
        case .openCommunity, .openPaired: return .viewer
        case .wait where request.allowsDeferredOpen && !expired: return .wait
        case .wait, .waitForUse, .giveUp: return .picker
        }
    }

    public enum Step: Equatable, Sendable {
        /// The one community row with that fingerprint.
        case openCommunity
        /// The one QR (or older community) row with that fingerprint.
        case openPaired
        /// The list is still loading, or this phone's community standing has not been read since launch.
        case wait
        /// Community Macs are listed only while a use session is open; the person starts it under the rows.
        case waitForUse
        /// No row is that Mac, or more than one is: nothing opens and the person chooses.
        case giveUp
    }

    /// `community`/`paired`: how many drawn rows of each kind match the fingerprint. `loading`: a community read is in flight.
    public static func step(community: Int, paired: Int, loading: Bool, standing: ScreenRowRoute.CommunityStanding) -> Step {
        if community == 1 && paired == 0 { return .openCommunity }
        if paired == 1 && community == 0 { return .openPaired }
        if community + paired > 1 { return .giveUp }
        if loading || standing == .checking { return .wait }
        return standing == .useNotStarted ? .waitForUse : .giveUp
    }

    /// The line drawn above the rows while the list keeps looking; nil when nothing is pending.
    public static func pendingText(_ step: Step) -> String? {
        switch step {
        case .wait: return "방금 창을 앞으로 가져온 Mac을 이 목록에서 찾는 중입니다. 찾으면 그 Mac 화면을 바로 엽니다."
        case .waitForUse: return "방금 창을 앞으로 가져온 Mac은 커뮤니티 Mac입니다. 아래 「한 번 인증하고 사용 시작」을 누르면 그 Mac 화면을 바로 엽니다."
        case .openCommunity, .openPaired, .giveUp: return nil
        }
    }

    public static let giveUpText = "같은 Mac의 화면 등록을 하나로 확인하지 못했습니다. 목록에서 선택하세요."
}
