import Foundation
#if !CORE_CHECKS
import ComputerUseApproval
#endif

/// The two prompts the anchor flows ask for. The app maps them to LocalAuthentication, a fresh LAContext each time:
/// `biometricsOrWatch` (Touch ID or a paired Watch, never the password a remote-desktop visitor could type) to connect,
/// `deviceOwner` (which allows the password) to leave.
public enum CommunityAnchorAuthenticationPolicy: String, Equatable, Sendable { case biometricsOrWatch, deviceOwner }

public enum CommunityAnchorProposalState: String, Equatable, Sendable { case pending, confirmed, declined, expired }

/// One proposed anchor, in memory only. It is shown in Control's own review window when the person opens it; nothing
/// about a proposal opens or raises a window.
public struct CommunityAnchorProposal: Equatable, Sendable {
    public let proposalId: String
    public let anchor: CommunityControlAnchor
    public let digest: String
    public let fingerprint: String
    public let expiresAt: Int64
    public fileprivate(set) var state: CommunityAnchorProposalState
    /// `origin` is exactly "https://" + host (parseAnchor).
    public var host: String { String(anchor.origin.dropFirst("https://".count)) }
}

/// Why a confirmation or a reset did not happen, for the window's one line. None of these wrote anything.
public enum CommunityAnchorRefusal: String, Error, Equatable, Sendable {
    case unsupported, notPending, mismatch, unavailable, changed, notConnected
    public var line: String {
        switch self {
        case .unsupported: "이 Control 빌드는 내 커뮤니티 연결을 쓰지 않습니다."
        case .notPending: "그사이 연결 요청이 끝났습니다. 아무것도 바뀌지 않았습니다. 헬프데스크에서 다시 요청하세요."
        case .mismatch: "이 Mac은 이미 다른 커뮤니티에 연결되어 있습니다. 먼저 설정의 「내 커뮤니티 연결 해제」를 하세요."
        case .unavailable: "이 Mac의 커뮤니티 연결 기록을 읽거나 쓰지 못했습니다. 아무것도 바뀌지 않았습니다. Mac 잠금을 푼 뒤 다시 하세요."
        case .changed: "확인하는 동안 커뮤니티 연결 기록이 바뀌었습니다. 아무것도 바뀌지 않았습니다. 요청을 다시 확인하세요."
        case .notConnected: "이 Mac은 내 커뮤니티에 연결되어 있지 않습니다."
        }
    }
}

public enum CommunityAnchorOutcome: Equatable, Sendable {
    case confirmed, reset
    /// The person cancelled or failed the prompt: nothing was written.
    case cancelled
    case refused(CommunityAnchorRefusal)
}

/// What a confirmation decided before its prompt. The prompt names exactly this anchor; after it, the record must still be
/// the one read here (generation, digest, adoption) or nothing is written.
public struct CommunityAnchorConfirmation: Equatable, Sendable {
    public let proposalId: String
    public let reason: String
    public let policy: CommunityAnchorAuthenticationPolicy
    fileprivate let generation: Int64, recordDigest: String?, adoption: Int64
}

/// What a reset decided before its prompt: the record it will tombstone.
public struct CommunityAnchorReset: Equatable, Sendable {
    public let reason: String
    public let policy: CommunityAnchorAuthenticationPolicy
    fileprivate let generation: Int64
}

/// What Control undoes once its tombstone committed, in this order (after Control's pin): turn the connection off, then
/// delete the binding item and the candidate key. Each is the app's own; checks record them.
public struct CommunityAnchorResetSteps {
    public let disable: () -> Void, deleteBinding: () -> Void, deleteCandidateKey: () -> Void
    public init(disable: @escaping () -> Void, deleteBinding: @escaping () -> Void, deleteCandidateKey: @escaping () -> Void) {
        self.disable = disable; self.deleteBinding = deleteBinding; self.deleteCandidateKey = deleteCandidateKey
    }
}

/// Phase 1 C1–C2: `community-anchor-status`, `community-anchor-propose`, and the two flows only Control's own window
/// runs (connect, leave). A sealed, unmarked or malformed build answers from its mode with no keychain read and refuses
/// every change. A runtime build keeps at most one pending proposal (never replaced, ten minutes), accepts at most three
/// in any rolling hour (persisted in Control's group, so a restart does not reset the limit), and changes the shared
/// record only through the one change rule (CommunityControlTrustAnchor.transition) after the person's prompt.
public final class CommunityAnchorBook {
    public static let proposalLifetimeMs: Int64 = 600_000
    public static let rateWindowMs: Int64 = 3_600_000
    public static let protocolVersion = 1
    public let mode: CommunityControlTrustMode
    private let keychain: CommunityControlAnchorKeychain
    private let entitled: () -> Bool
    private let forget: () -> Void
    private let uptime: () -> TimeInterval
    /// The monotonic time the pending proposal opened at (security review 2026-11-10): a wall clock turned back cannot keep
    /// it pending past its ten minutes. `expiresAt` stays the wall-clock time for display.
    private var openedUptime: TimeInterval?
    /// The latest proposal: pending, or the outcome it ended with.
    public private(set) var proposal: CommunityAnchorProposal?

    /// `entitled`: this build's own keychain-access-groups are exactly [own, shared] (asked in runtime mode only).
    /// `forget`: the trust cache, after Control's own pin changed. `uptime`: a monotonic clock (system uptime).
    public init(mode: CommunityControlTrustMode, keychain: CommunityControlAnchorKeychain, entitled: @escaping () -> Bool,
                forget: @escaping () -> Void, uptime: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }) {
        self.mode = mode; self.keychain = keychain; self.entitled = entitled; self.forget = forget; self.uptime = uptime
    }

    /// A pending proposal past its ten minutes is expired, whoever looks first: by the wall clock, or by the monotonic one.
    public func expire(now: Int64) {
        guard let current = proposal, current.state == .pending else { return }
        let elapsed = openedUptime.map { uptime() - $0 } ?? 0
        if now >= current.expiresAt || elapsed * 1000 >= Double(Self.proposalLifetimeMs) { proposal?.state = .expired }
    }
    public func pending(now: Int64) -> CommunityAnchorProposal? {
        expire(now: now)
        return proposal?.state == .pending ? proposal : nil
    }

    // MARK: The two operations (management channel only)

    /// `community-anchor-status`. A build that is not runtime-marked reads nothing and answers `not-read`.
    public func status(now: Int64) -> [String: Any] {
        expire(now: now)
        var body: [String: Any] = ["anchorProtocolVersion": Self.protocolVersion, "mode": mode.rawValue, "state": "not-read",
            "anchor": NSNull(), "digest": NSNull(), "fingerprint": NSNull(), "generation": 0, "adoption": 0, "pinned": false,
            "proposal": NSNull(), "proposalsLeft": 0]
        guard mode == .runtime else { return body }
        // The proposal's own digest beside its check code (security review 2026-11-10): a reader can tell which anchor a
        // pending proposal is for, so a code shown to the person is never one it cannot tie to its own anchor.
        body["proposal"] = proposal.map { ["proposalId": $0.proposalId, "state": $0.state.rawValue, "digest": $0.digest, "fingerprint": $0.fingerprint,
                                           "expiresAt": $0.expiresAt] as [String: Any] } ?? NSNull()
        guard entitled() else { body["state"] = "unavailable"; return body }
        switch keychain.readRecord() {
        case .absent: body["state"] = "absent"
        case .unavailable: body["state"] = "unavailable"
        case .record(let record):
            body["state"] = record.state.rawValue; body["generation"] = record.generation; body["adoption"] = record.adoption
            if let anchor = record.anchor, let digest = record.digest {
                body["anchor"] = anchor.fields; body["digest"] = digest
                body["fingerprint"] = CommunityControlTrustAnchor.fingerprint(digest: digest) as Any? ?? NSNull()
                if case .pin(let pin) = keychain.readPin() { body["pinned"] = CommunityControlTrustAnchor.pinned(record: record, pin: pin) }
            }
        }
        if case .list(let at) = keychain.readProposals() { body["proposalsLeft"] = max(0, CommunityControlAnchorProposals.limit - live(at, now: now).count) }
        return body
    }

    /// `community-anchor-propose`, checked in this order; a refusal opens nothing and is not counted.
    public func propose(proposalId: String, anchor raw: Any?, now: Int64) throws -> [String: Any] {
        switch mode {
        case .sealed: throw ControlError.refuse("community-anchor-sealed")
        case .none, .malformed: throw ControlError.refuse("community-anchor-unsupported")
        case .runtime: break
        }
        guard CommunityControlLease.validID(proposalId), let anchor = CommunityControlTrustAnchor.parseAnchor(raw) else {
            throw ControlError.refuse("community-anchor-invalid")
        }
        guard entitled() else { throw ControlError.refuse("community-anchor-unavailable") }
        let record: CommunityControlAnchorRecord?
        switch keychain.readRecord() {
        case .absent: record = nil
        case .record(let read): record = read
        case .unavailable: throw ControlError.refuse("community-anchor-unavailable")
        }
        guard case .list(let at) = keychain.readProposals() else { throw ControlError.refuse("community-anchor-unavailable") }
        let digest = CommunityControlTrustAnchor.digest(anchor)
        guard let fingerprint = CommunityControlTrustAnchor.fingerprint(digest: digest) else { throw ControlError.refuse("community-anchor-invalid") }
        if let record, record.state != .cleared {
            guard record.digest == digest else { throw ControlError.refuse("community-anchor-mismatch") }
            if case .pin(let pin) = keychain.readPin(), CommunityControlTrustAnchor.pinned(record: record, pin: pin) {
                return ["state": "already-confirmed", "fingerprint": fingerprint]
            }
        }
        if pending(now: now) != nil { throw ControlError.refuse("community-anchor-pending") }
        let recent = live(at, now: now)
        guard recent.count < CommunityControlAnchorProposals.limit else { throw ControlError.refuse("community-anchor-rate-limited") }
        // Counted before it exists: a proposal whose time cannot be stored is never shown.
        do { try keychain.writeProposals((recent + [now]).sorted()) } catch { throw ControlError.refuse("community-anchor-unavailable") }
        let next = CommunityAnchorProposal(proposalId: proposalId, anchor: anchor, digest: digest, fingerprint: fingerprint,
                                           expiresAt: now + Self.proposalLifetimeMs, state: .pending)
        proposal = next; openedUptime = uptime()
        return ["state": "pending", "proposalId": proposalId, "fingerprint": fingerprint, "expiresAt": next.expiresAt]
    }
    /// A stored time further ahead of this clock than this no longer counts (security review 2026-11-10): proposals made while
    /// the clock was set far ahead cannot use up the limit indefinitely once it is corrected.
    public static let futureHorizonMs: Int64 = 86_400_000
    /// Accepted within the last hour. A time ahead of this clock still counts, up to a day: a clock moved back by less than
    /// that cannot lift the limit.
    private func live(_ at: [Int64], now: Int64) -> [Int64] { at.filter { now - $0 < Self.rateWindowMs && $0 - now <= Self.futureHorizonMs } }

    // MARK: The person's window only

    /// 「거절」: the proposal ends declined. Nothing is written.
    @discardableResult
    public func decline(_ proposalId: String, now: Int64) -> Bool {
        guard pending(now: now)?.proposalId == proposalId else { return false }
        proposal?.state = .declined
        return true
    }

    /// 「연결」 before its prompt: the proposal is pending and the one change rule would accept it now.
    public func beginConfirm(_ proposalId: String, now: Int64) -> Result<CommunityAnchorConfirmation, CommunityAnchorRefusal> {
        guard mode == .runtime else { return .failure(.unsupported) }
        guard let current = pending(now: now), current.proposalId == proposalId else { return .failure(.notPending) }
        guard entitled() else { return .failure(.unavailable) }
        let record: CommunityControlAnchorRecord?
        switch keychain.readRecord() {
        case .absent: record = nil
        case .record(let read): record = read
        case .unavailable: return .failure(.unavailable)
        }
        switch CommunityControlTrustAnchor.transition(record, .confirm(anchor: current.anchor.fields, now: now)) {
        case .refuse("community-anchor-mismatch"): return .failure(.mismatch)
        case .refuse: return .failure(.unavailable)
        case .write, .noWrite: break
        }
        return .success(CommunityAnchorConfirmation(proposalId: proposalId, reason: Self.confirmReason(current), policy: .biometricsOrWatch,
                                                    generation: record?.generation ?? 0, recordDigest: record?.digest, adoption: record?.adoption ?? 0))
    }
    /// 「연결」 after its prompt. A cancelled prompt writes nothing; a record that moved during it writes nothing. Otherwise
    /// the shared record (only when the rule says so; an add that finds an item reads again and decides again, with no
    /// second prompt), then Control's own pin, then the trust cache forgets.
    public func finishConfirm(_ ticket: CommunityAnchorConfirmation, authenticated: Bool, now: Int64) -> CommunityAnchorOutcome {
        guard authenticated else { return .cancelled }
        guard let current = pending(now: now), current.proposalId == ticket.proposalId else { return .refused(.notPending) }
        var read = keychain.readRecord()
        let same: Bool = switch read {
        case .absent: ticket.generation == 0
        case .record(let record): record.generation == ticket.generation && record.digest == ticket.recordDigest && record.adoption == ticket.adoption
        case .unavailable: false
        }
        guard same else { return .refused(read == .unavailable ? .unavailable : .changed) }
        for _ in 0..<3 {
            let record: CommunityControlAnchorRecord?
            switch read {
            case .absent: record = nil
            case .record(let value): record = value
            case .unavailable: return .refused(.unavailable)
            }
            let decision = CommunityControlTrustAnchor.transition(record, .confirm(anchor: current.anchor.fields, now: now))
            let adopted: CommunityControlAnchorRecord
            switch decision {
            case .refuse("community-anchor-mismatch"): return .refused(.mismatch)
            case .refuse: return .refused(.unavailable)
            case .noWrite:
                guard let record else { return .refused(.unavailable) }
                adopted = record
            case .write(_, let next):
                guard let committed = try? keychain.commit(decision) else { return .refused(.unavailable) }
                guard committed else { read = keychain.readRecord(); continue }
                adopted = next
            }
            guard let digest = adopted.digest else { return .refused(.unavailable) }
            do { try keychain.writePin(CommunityControlAnchorPin(adoption: adopted.adoption, confirmedAt: now, digest: digest)) }
            catch { return .refused(.unavailable) }
            forget()
            proposal?.state = .confirmed
            return .confirmed
        }
        return .refused(.unavailable)
    }

    /// Whether the settings window offers 「내 커뮤니티 연결 해제」: a runtime build whose record is provisional or active.
    /// Reads nothing in any other build.
    public func resetOffered() -> Bool {
        guard mode == .runtime, entitled(), case .record(let record) = keychain.readRecord() else { return false }
        return record.state != .cleared
    }
    public func beginReset(now: Int64) -> Result<CommunityAnchorReset, CommunityAnchorRefusal> {
        guard mode == .runtime else { return .failure(.unsupported) }
        guard entitled() else { return .failure(.unavailable) }
        switch keychain.readRecord() {
        case .absent: return .failure(.notConnected)
        case .unavailable: return .failure(.unavailable)
        case .record(let record):
            guard record.state != .cleared, let anchor = record.anchor else { return .failure(.notConnected) }
            let host = String(anchor.origin.dropFirst("https://".count))
            return .success(CommunityAnchorReset(reason: "이 Mac의 내 커뮤니티(\(host)) 연결을 해제합니다", policy: .deviceOwner, generation: record.generation))
        }
    }
    /// After the prompt: the tombstone first. Only once it committed does Control undo its own side; a compare-and-swap that
    /// found another generation deletes nothing.
    public func finishReset(_ ticket: CommunityAnchorReset, authenticated: Bool, now: Int64, steps: CommunityAnchorResetSteps) -> CommunityAnchorOutcome {
        guard authenticated else { return .cancelled }
        guard case .record(let record) = keychain.readRecord() else { return .refused(.unavailable) }
        guard record.generation == ticket.generation else { return .refused(.changed) }
        let decision = CommunityControlTrustAnchor.transition(record, .reset(now: now))
        guard case .write = decision else { return .refused(.changed) }
        guard (try? keychain.commit(decision)) == true else { return .refused(.unavailable) }
        steps.disable()
        try? keychain.deletePin()
        steps.deleteBinding()
        steps.deleteCandidateKey()
        if proposal?.state == .pending { proposal = nil }
        forget()
        return .reset
    }

    /// The connect prompt names the host and the check code the person compares with the helpdesk's.
    public static func confirmReason(_ proposal: CommunityAnchorProposal) -> String {
        "이 Mac을 내 커뮤니티(\(proposal.host))에 연결합니다. 확인 코드 \(proposal.fingerprint)"
    }
}
