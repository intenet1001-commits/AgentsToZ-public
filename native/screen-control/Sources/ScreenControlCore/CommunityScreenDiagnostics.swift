import Foundation
import os

/// Why a community relay stream stopped. Each one answers a different question for the person, so the Viewer must not
/// collapse them into one sentence (2026-11-08: 「Cloudflare 화면 연결을 완료하지 못했습니다」 for every cause).
public enum CommunityRelayEnding: String, Sendable, Equatable {
    /// The other end closed this channel (a `closed` fragment or the relay's `peer-ended`).
    case peerClosed = "peer-closed"
    /// The relay had no receiving connection for that device: its Screen was not listening on the internet route.
    case peerUnreachable = "peer-unreachable"
    /// The relay did not acknowledge a fragment in time.
    case unacknowledged
    /// The shared WSS connection itself ended.
    case relayClosed = "relay-closed"
    /// A fragment did not assemble; the stream was dropped as malformed.
    case malformed
    /// This end closed it.
    case local
}

/// The stage a Viewer's community connection failed at, with a public code. Never carries keys, tickets or names.
public struct CommunityScreenConnectError: Error, Equatable, Sendable {
    public enum Reason: String, Sendable, Equatable {
        /// The Cloudflare relay could not be opened or ended under us.
        case relay
        /// The relay knows no receiving Screen for that device right now.
        case notListening = "not-listening"
        /// The receiving Screen got the request and closed it before answering.
        case refused
        /// The receiving Screen got it and never answered.
        case silent
        /// The answer did not verify against this Mac's registration of that device.
        case verification
    }
    public let reason: Reason, code: String
    public init(_ reason: Reason, code: String) { self.reason = reason; self.code = code }

    /// The person's sentence. `name` is the other Mac as the list shows it. Shared by the phone and the Mac Viewer, so it names
    /// a control only where every reader's screen has it: the other Mac's Screen, or this end's own button passed in.
    public func message(name: String) -> String { message(name: name, listRefresh: nil) }

    /// `listRefresh`: this end's own button that reads the community list again, passed only by a caller that draws one (the
    /// Mac Viewer's 「커뮤니티 목록 새로 고침」). The phone has no such button, so without it the sentence names none here
    /// (2026-11-09: 「양쪽에서 「커뮤니티 목록 새로 고침」」 sent the phone to a button it does not have).
    public func message(name: String, listRefresh: String?) -> String {
        let text: String
        switch reason {
        case .relay:
            // The phone reads these too (ScreenViewerView), so the near end is 「이 기기」.
            text = "Cloudflare 중계에 연결하지 못했습니다. 이 기기의 인터넷 연결을 확인한 뒤 다시 시도하세요."
        case .notListening:
            // 2026-11-09: this named 「커뮤니티 기기 원격 허용」, which no screen has. The other Mac's Screen says 「이 Mac · 원격
            // 허용 꺼짐」 and turns it on with 「원격 허용 켜기」 in the 「Mac 연결」 window its menu bar item opens.
            text = "\(name)의 Screen이 지금 인터넷 연결을 받고 있지 않습니다. \(name)에서 메뉴 막대 화면 아이콘 → 「\(Self.receivingWindowAction)」 → 「\(Self.receivingOnAction)」를 누르세요. \(name)가 잠자기 중이거나 Screen이 꺼져 있어도 이렇게 됩니다."
        case .refused:
            // The receiving Mac closes before answering and says nothing over the relay, so this end cannot tell which of
            // its gates refused. The safety watch is the one the person can fix, and the one seen on real devices
            // (2026-11-08: every attempt ended `safety-not-ready`), so it comes first with the exact buttons.
            // This end cannot tell whether that Screen was built with a phone-alert relay; its own window says so when it
            // was not (`CommunityApprovalGuide.noPhoneRelayLine`), so the last sentence sends the person there.
            text = "\(name)의 Screen이 연결을 받지 않았습니다. 커뮤니티(Cloudflare) 화면 연결에는 안전 알림을 받는 iPhone이 필요합니다. \(CommunityApprovalGuide.watcherSteps) 그 뒤 다시 시도하세요. 그래도 같으면 \(name)의 Screen 창에 뜬 안내를 확인하세요."
        case .silent:
            text = "\(name)의 Screen이 응답하지 않았습니다. \(name)가 잠자기 상태이거나 Screen이 멈췄을 수 있습니다."
        case .verification:
            // The other Mac's Screen reads its own registration again by itself; only this end's list may be behind.
            text = "두 기기의 커뮤니티 등록 정보가 서로 맞지 않습니다. "
                + (listRefresh.map { "「\($0)」을 누른 뒤 다시 시도하세요." } ?? "등록이 방금 바뀌었으면 잠시 뒤 다시 시도하세요.")
        }
        return "\(text) (코드: \(code))"
    }

    /// The other Mac's Screen controls `.notListening` names, spelled as ScreenApp.swift draws them: the menu bar item that
    /// opens the 「Mac 연결」 window, and that window's switch while 「이 Mac · 원격 허용 꺼짐」.
    public static let receivingWindowAction = "Mac 연결 열기…"
    public static let receivingOnAction = "원격 허용 켜기"
}

/// Public-only logging for the community screen path. Every value logged is an enum name, a stage or a status number.
public enum CommunityScreenDiagnostics {
    public static let subsystem = "com.intenet.agentstozbycs.screen-community"
    public static let client = Logger(subsystem: subsystem, category: "client")
    public static let host = Logger(subsystem: subsystem, category: "host")
    public static let relay = Logger(subsystem: subsystem, category: "relay")

    /// A short code safe to show and log. Service codes are upper-case identifiers chosen by this code or the worker.
    public static func code(_ error: Error) -> String {
        switch error {
        case let error as CommunityScreenConnectError: return error.code
        case let error as TransportError:
            switch error {
            case .badFrame: return "transport.bad-frame"
            case .closed: return "transport.closed"
            case .timedOut: return "transport.timed-out"
            case .failed: return "transport.failed"
            }
        case let error as ScreenCommunityError:
            switch error {
            case .malformed: return "community.malformed"
            case .invalidSignature: return "community.invalid-signature"
            case .expired: return "community.expired"
            case .wrongRequest: return "community.wrong-request"
            case .wrongCommunity: return "community.wrong-community"
            case .staleRevision: return "community.stale-revision"
            case .notConfigured: return "community.not-configured"
            case .service(let value): return "community.service." + sanitized(value)
            }
        case let error as HandshakeError:
            switch error {
            case .malformed: return "handshake.malformed"
            case .unknownDevice: return "handshake.unknown-device"
            case .replayedNonce: return "handshake.replayed-nonce"
            case .badSignature: return "handshake.bad-signature"
            case .badConfirmation: return "handshake.bad-confirmation"
            case .alreadyUsed: return "handshake.already-used"
            case .fingerprintMismatch: return "handshake.fingerprint-mismatch"
            case .peerClassRefused: return "handshake.peer-class-refused"
            case .versionBelowMinimum: return "handshake.version-below-minimum"
            case .preAuthNotice(let notice): return "handshake.notice.\(notice.rawValue)"
            }
        case let error as URLError: return "url.\(error.code.rawValue)"
        case is CancellationError: return "cancelled"
        default:
            let type = String(describing: Swift.type(of: error))
            return "other." + sanitized(type)
        }
    }

    /// Whether a relay round's `push round phones=… watching=…` line is worth a log line (2026-11-09): only when either count
    /// differs from the last line logged, and again for the first answer after a failed round, so a steady relay is quiet
    /// (it was one notice every 30 seconds) while every change, and the relay coming back, still shows. Failed rounds are
    /// logged each time by the caller.
    public struct PushRoundLog: Sendable {
        private var logged: (phones: Int, watching: Int)?
        public init() {}
        /// A round the relay answered: true when its counts should be logged now.
        public mutating func answered(phones: Int, watching: Int) -> Bool {
            if let logged, logged.phones == phones, logged.watching == watching { return false }
            logged = (phones, watching)
            return true
        }
        /// A round failed: the next answered one is logged whatever its counts.
        public mutating func failed() { logged = nil }
    }

    static func sanitized(_ value: String) -> String {
        let allowed = value.unicodeScalars.prefix(48).filter { $0.isASCII && CharacterSet.alphanumerics.contains($0) || $0 == "_" || $0 == "-" || $0 == "." }
        let text = String(String.UnicodeScalarView(allowed))
        return text.isEmpty ? "unknown" : text
    }
}
