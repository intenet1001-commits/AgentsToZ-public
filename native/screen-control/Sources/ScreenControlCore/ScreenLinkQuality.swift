import Foundation
import os

// What the Viewer's session window says about its link to B (2-V, 2026-11-22): the route the session really uses, the
// round trip, how long B has not answered, when the last picture came, how long each step of the connection took, and
// whether 「다시 연결」 is offered. Everything here is a value on the caller's clock, so the checks move time by hand.
//
// The round trip needs B's answer, and no traffic that already crosses the session gives one that is both regular and
// end to end: `setVideoQuality` is rate-limited, counts as activity and answers once or twice; a keyframe request comes
// back after an encode; the UDP lane's proofs carry no echo; the relay's acknowledgements stop at Cloudflare. So a
// protocol-6 Viewer and Screen that both offered it (`ScreenSessionExtensions.latencyProbe`) exchange
// `ControlMessage.latencyProbe`/`latencyEcho` every `ScreenLinkProbe.interval`. A peer that did not offer it is never
// sent either tag (an unknown tag ends a session there), and the Viewer says the round trip is not measured.

/// One session's round-trip probes and pictures. The Viewer (`ScreenViewer`) keeps it behind a lock and sends what
/// `probe(at:)` hands out; the probes go behind any queued input, so the round trip is what the next key would feel.
public struct ScreenLinkProbe: Equatable, Sendable {
    /// How often a probe goes out while the session runs.
    public static let interval: Duration = .seconds(2)
    /// A probe unanswered this long makes the link 「응답 없음」: two probes missed, and well past any round trip a
    /// working relay takes (a few hundred milliseconds).
    public static let stallAfter: Duration = .seconds(4)
    /// At most this many probes wait for B; past it none is sent until B answers, so a stuck relay does not fill with them.
    public static let maxOutstanding = 8
    /// The round trip shown is the median of the last this many, so one slow answer does not jump the number.
    public static let samplesKept = 5

    private struct Waiting: Equatable, Sendable { let id: UInt32; let sent: ContinuousClock.Instant }
    private var nextID: UInt32 = 1
    private var waiting: [Waiting] = []
    public private(set) var samples: [Duration] = []
    public private(set) var lastPicture: ContinuousClock.Instant?
    /// Whether the last picture came over the direct UDP lane; nil before the first.
    public private(set) var lastPictureDirect: Bool?

    public init() {}

    /// The id of a probe to send now, remembered with `now`; nil while `maxOutstanding` probes still wait for B.
    public mutating func probe(at now: ContinuousClock.Instant) -> UInt32? {
        guard waiting.count < Self.maxOutstanding else { return nil }
        let id = nextID
        nextID = nextID == UInt32.max ? 1 : nextID + 1
        waiting.append(Waiting(id: id, sent: now))
        return id
    }

    /// A probe that never left (the sender's queue refused it): it is not waited for.
    public mutating func forget(_ id: UInt32) { waiting.removeAll { $0.id == id } }

    /// B answered `id`: its round trip, or nil for an id this session is not waiting for, which changes nothing. Answers
    /// come back in order on the ordered channel, so every probe sent before `id` is no longer waited for either.
    @discardableResult
    public mutating func echo(_ id: UInt32, at now: ContinuousClock.Instant) -> Duration? {
        guard let index = waiting.firstIndex(where: { $0.id == id }) else { return nil }
        let roundTrip = max(.zero, now - waiting[index].sent)
        waiting.removeFirst(index + 1)
        samples.append(roundTrip)
        if samples.count > Self.samplesKept { samples.removeFirst(samples.count - Self.samplesKept) }
        return roundTrip
    }

    public mutating func picture(at now: ContinuousClock.Instant, direct: Bool) {
        lastPicture = now
        lastPictureDirect = direct
    }

    /// What the window shows at `now`. `measures` says whether this session sends probes at all.
    public func snapshot(at now: ContinuousClock.Instant, measures: Bool) -> ScreenLinkSnapshot {
        let sorted = samples.sorted()
        return ScreenLinkSnapshot(measures: measures, roundTrip: sorted.isEmpty ? nil : sorted[(sorted.count - 1) / 2],
                                  unanswered: measures ? waiting.first.map { max(.zero, now - $0.sent) } : nil,
                                  frameAge: lastPicture.map { max(.zero, now - $0) }, videoDirect: lastPictureDirect)
    }
}

/// The link as the window shows it at one moment.
public struct ScreenLinkSnapshot: Equatable, Sendable {
    public enum InputRoute: Equatable, Sendable {
        case relay, waiting, awaitingAcceptance, direct, relayRefused, returningToRelay, relayRestored
    }
    /// This session sends round-trip probes: both ends offered them.
    public var measures: Bool
    /// The median of the recent round trips; nil until B answered one.
    public var roundTrip: Duration?
    /// How long the oldest probe has waited for B; nil while none waits or nothing is measured.
    public var unanswered: Duration?
    /// Since the last picture. Informational only: B sends nothing while its screen does not change, so an old picture is
    /// not by itself a stalled link.
    public var frameAge: Duration?
    /// The last picture's route: true over the direct UDP lane, false over the relay or TCP; nil before the first.
    public var videoDirect: Bool?
    public var inputRoute: InputRoute
    /// Recent direct input receipt RTT. The regular probe continues to measure the reliable channel.
    public var directInputRoundTrip: Duration?

    public init(measures: Bool, roundTrip: Duration? = nil, unanswered: Duration? = nil, frameAge: Duration? = nil,
                videoDirect: Bool? = nil, inputRoute: InputRoute = .relay, directInputRoundTrip: Duration? = nil) {
        self.measures = measures; self.roundTrip = roundTrip; self.unanswered = unanswered
        self.frameAge = frameAge; self.videoDirect = videoDirect
        self.inputRoute = inputRoute; self.directInputRoundTrip = directInputRoundTrip
    }

    /// B has not answered a probe for `ScreenLinkProbe.stallAfter`. Never claimed for a session that sends none.
    public var stalled: Bool { measures && (unanswered ?? .zero) >= ScreenLinkProbe.stallAfter }
}

// MARK: - Connection steps

/// How long each step of one connection took, from the person's click: approval (Touch ID or the community credential),
/// opening the route, B's authentication (the key exchange), and the first picture. A step not reported stays nil and
/// the next one counts from the last step that was, so no step is ever shown shorter than it was.
public struct ScreenConnectionTimeline: Equatable, Sendable {
    public enum Step: Int, CaseIterable, Sendable {
        case approval, route, authentication, firstFrame
    }

    public let started: ContinuousClock.Instant
    private var ends: [Step: ContinuousClock.Instant] = [:]

    public init(started: ContinuousClock.Instant) { self.started = started }

    /// The progress phase the connection reached at `now` ends the step before it: a path opening ends the approval, B's
    /// authentication starting ends the route, a connected session (`firstFrame`) ends the authentication and the first
    /// picture (`displaying`) ends the wait for it.
    public mutating func reached(_ phase: ScreenConnectionPhase, at now: ContinuousClock.Instant) {
        switch phase {
        case .approval: break
        case .nearby, .privateNetwork, .relay, .community: finish(.approval, at: now)
        case .authenticatingMac: finish(.route, at: now)
        case .firstFrame: finish(.authentication, at: now)
        case .displaying: finish(.firstFrame, at: now)
        }
    }

    /// Records the end of `step` once; a later report of the same step changes nothing.
    public mutating func finish(_ step: Step, at now: ContinuousClock.Instant) {
        guard ends[step] == nil else { return }
        ends[step] = max(now, started)
    }

    public func duration(_ step: Step) -> Duration? {
        guard let end = ends[step] else { return nil }
        let before = Step.allCases.prefix(step.rawValue).reversed().lazy.compactMap { ends[$0] }.first ?? started
        return max(.zero, end - before)
    }

    /// From the click to the first picture; nil before it.
    public var total: Duration? { ends[.firstFrame].map { max(.zero, $0 - started) } }

    /// One log line's fields: whole milliseconds, `-` for a step not reported. No names, keys or addresses.
    public var logFields: String {
        let names: [Step: String] = [.approval: "approval_ms", .route: "route_ms", .authentication: "auth_ms", .firstFrame: "first_frame_ms"]
        let steps = Step.allCases.map { "\(names[$0]!)=\(duration($0).map { String(ScreenLinkText.milliseconds($0)) } ?? "-")" }
        return (steps + ["total_ms=\(total.map { String(ScreenLinkText.milliseconds($0)) } ?? "-")"]).joined(separator: " ")
    }
}

/// The timeline of a connection in progress, marked from the connector's callbacks, which run off the main actor.
public final class ScreenConnectionTimer: Sendable {
    private let state: OSAllocatedUnfairLock<ScreenConnectionTimeline>

    public init(started: ContinuousClock.Instant = .now) {
        state = OSAllocatedUnfairLock(initialState: ScreenConnectionTimeline(started: started))
    }

    public func reached(_ phase: ScreenConnectionPhase, at now: ContinuousClock.Instant = .now) {
        state.withLock { $0.reached(phase, at: now) }
    }

    public var timeline: ScreenConnectionTimeline { state.withLock { $0 } }
}

// MARK: - 「다시 연결」

/// How a session ended, as the Viewer saw it.
public enum ScreenSessionEnding: Equatable, Sendable {
    /// B closed it with its signed goodbye (`.close`), naming a reason or none.
    case goodbye(SessionEndReason?)
    /// The stream failed with no goodbye: the network went away, B stopped answering or sent something unreadable.
    case dropped
    /// The person ended it here: the window, ⌃⌥⌘, or 「끊기」.
    case here
    /// This Mac locked, slept or switched users, or the session's device trust ran out.
    case guardTripped
}

/// Whether 「다시 연결」 is offered. It opens a new session to the same registered Mac through the ordinary connect path
/// (approval, B's input hold, the key exchange, all checked again), never by itself and never with input from the session
/// before. It is offered only for a link that failed: a session B ended, held or lowered on purpose, or one ended here,
/// says why instead.
public enum ScreenReconnect: Equatable, Sendable {
    case offered
    /// Not offered. The reason adds to the session's ending text, which already says why; nil when it says enough.
    case notOffered(String?)

    /// `state` is what B said last in that session.
    public static func decide(_ ending: ScreenSessionEnding, state: ScreenMacState) -> ScreenReconnect {
        // B's signed goodbye (stopped, turned off, revoked, a limit, another device) is deliberate; so is an ending here.
        guard ending == .dropped else { return .notOffered(nil) }
        if let held = heldReason(state) { return .notOffered(held) }
        return .offered
    }

    /// Whether a session still open offers it: only while its link stalls (`ScreenLinkSnapshot.stalled`), and never while
    /// B holds its input or lowered it to watching.
    public static func offersWhileOpen(stalled: Bool, state: ScreenMacState) -> Bool {
        stalled && heldReason(state) == nil
    }

    /// B's person held input (「원격 입력 멈추기」, 「직접 하기」: `inputHeldAtMac`) or lowered the session to watching
    /// (「보기만」, which reaches this Mac as B's input protection being unavailable): on purpose, and a new session would
    /// start held as well (ScreenMacHold), so it is not a link to repair. A registration that grants watching only is not
    /// such a choice and does not stop it.
    static func heldReason(_ state: ScreenMacState) -> String? {
        if state.inputHeldAtMac { return "B에서 원격 입력을 멈춘 상태였습니다. B에서 입력을 다시 넘긴 뒤 목록에서 연결하세요" }
        if state.inputAvailability == .monitorUnavailable {
            return "B에서 이 연결을 보기만으로 낮췄거나 B가 원격 입력을 받을 수 없는 상태였습니다. B를 확인한 뒤 목록에서 연결하세요"
        }
        return nil
    }

    public var isOffered: Bool { self == .offered }
}

// MARK: - Wording

/// The route a session really uses, as the window names it.
public enum ScreenLinkRoute: Equatable, Sendable {
    case nearby
    case privateNetwork
    /// The community (Cloudflare) session: control and input always over the relay; video over the direct UDP lane when
    /// the last picture came that way.
    case community

    public init(_ path: ScreenTargetPath) {
        switch path {
        case .nearby: self = .nearby
        case .privateNetwork: self = .privateNetwork
        case .communityCloudflare: self = .community
        }
    }
}

/// What the session window says about the link: one short line, a few lines under 「자세히」, and why a link that failed
/// ended. Short plain Korean; no raw error text, which can carry addresses.
public enum ScreenLinkText {
    public static let details = "자세히"
    public static let hideDetails = "접기"
    public static let reconnect = "다시 연결"
    public static let reconnectHelp = "이 Mac을 새로 연결합니다. 승인·입력 보류·키를 처음 연결할 때처럼 다시 확인하고, 이전 연결에서 보내지 못한 입력은 보내지 않습니다."
    /// The session window's own 「다시 연결」 ends the stalled session with this before opening the new one.
    public static let endedToReconnect = "응답이 없어 다시 연결합니다"

    public static func milliseconds(_ duration: Duration) -> Int {
        let parts = duration.components
        return Int((Double(parts.seconds) * 1000 + Double(parts.attoseconds) / 1e15).rounded())
    }

    /// 「120ms」 under a second, 「1.2초」 from a second on.
    public static func short(_ duration: Duration) -> String {
        let ms = milliseconds(duration)
        return ms < 1000 ? "\(ms)ms" : String(format: "%.1f초", Double(ms) / 1000)
    }

    static func seconds(_ duration: Duration) -> Int { max(0, milliseconds(duration) / 1000) }

    static func route(_ route: ScreenLinkRoute, videoDirect: Bool?) -> String {
        switch route {
        case .nearby: "근거리(같은 네트워크)"
        case .privateNetwork: "사설망(Cloudflare One)"
        case .community: videoDirect == true ? "영상 직접(UDP) · 입력 중계(Cloudflare)" : "Cloudflare 중계"
        }
    }

    /// The one line under the picture.
    public static func line(_ route: ScreenLinkRoute, _ link: ScreenLinkSnapshot) -> String {
        let routeText: String
        if route == .community, link.inputRoute != .relay {
            let video = link.videoDirect == true ? "영상 직접(UDP)" : "영상 중계"
            let input: String = switch link.inputRoute {
            case .relay: "입력 중계(Cloudflare)"
            case .waiting: "직접 입력 대기"
            case .awaitingAcceptance: "직접 입력 수락 대기"
            case .direct: "입력 직접(UDP)"
            case .relayRefused: "직접 입력 거절 · 중계 입력"
            case .returningToRelay: "중계 복귀 확인 중"
            case .relayRestored: "입력 중계로 복귀"
            }
            routeText = video + " · " + input
        } else {
            routeText = self.route(route, videoDirect: link.videoDirect)
        }
        if link.stalled, let waited = link.unanswered {
            return "B가 \(seconds(waited))초째 응답하지 않습니다 · 경로 \(routeText)"
        }
        let trip: String
        if link.inputRoute == .direct {
            trip = link.directInputRoundTrip.map { "입력 왕복 \(short($0))" } ?? "입력 왕복 재는 중"
        } else if let roundTrip = link.roundTrip { trip = "왕복 \(short(roundTrip))" }
        else if link.measures { trip = "왕복 재는 중" }
        else { trip = "왕복 지연 측정 안 됨" }
        return "경로 \(routeText) · \(trip)"
    }

    /// The lines under 「자세히」.
    public static func detailLines(_ route: ScreenLinkRoute, _ link: ScreenLinkSnapshot, timeline: ScreenConnectionTimeline?,
                                   lastProblem: String?) -> [String] {
        let path: String = switch route {
        case .nearby: "실제 경로: 근거리(같은 네트워크, 직접 연결)"
        case .privateNetwork: "실제 경로: 사설망(Cloudflare One)"
        case .community:
            switch (link.inputRoute, link.videoDirect) {
            case (.waiting, _): "실제 경로: 입력·제어는 Cloudflare 중계. 일반 입력과 UDP 경로 확인 후 전환을 요청합니다."
            case (.awaitingAcceptance, _): "실제 경로: Cloudflare 중계를 통해 보낸 직접 입력 요청의 응답을 기다립니다."
            case (.relayRefused, _): "실제 경로: Screen이 직접 입력을 거절했습니다. 입력·제어는 Cloudflare 중계입니다."
            case (.returningToRelay, _): "실제 경로: 일반 입력을 멈추고 중계 복귀 확인을 기다립니다."
            case (.relayRestored, _): "실제 경로: 입력·제어가 Cloudflare 중계로 돌아왔습니다."
            case (.direct, true?): "실제 경로: 영상·일반 입력은 직접(UDP), 제어는 Cloudflare 중계"
            case (.direct, _): "실제 경로: 일반 입력은 직접(UDP), 영상·제어는 Cloudflare 중계"
            case (.relay, true?): "실제 경로: 영상은 직접(UDP), 입력·제어는 Cloudflare 중계"
            case (.relay, false?): "실제 경로: 영상·입력·제어 모두 Cloudflare 중계"
            case (.relay, nil): "실제 경로: Cloudflare 중계(첫 화면 전)"
            }
        }
        let trip: String
        if let roundTrip = link.roundTrip {
            let kind = switch link.inputRoute {
            case .awaitingAcceptance, .direct, .returningToRelay: "제어 중계 경로"
            default: "입력이 가는 길"
            }
            trip = "왕복 지연: \(short(roundTrip)) (\(kind)로 \(seconds(ScreenLinkProbe.interval))초마다 잰 최근 값의 중앙값)"
        } else if link.measures {
            trip = "왕복 지연: 재는 중"
        } else if route == .community {
            trip = "왕복 지연: 측정 안 됨 — B의 AgentsToZ Screen이 이 측정을 지원하지 않습니다(업데이트하면 표시)"
        } else {
            trip = "왕복 지연: 측정 안 됨 — 이 연결 방식(이전 등록)에서는 재지 않습니다"
        }
        var lines = [path, trip]
        if link.inputRoute == .direct {
            lines.append(link.directInputRoundTrip.map { "직접 입력 왕복: \(short($0)) (최근 처리 응답의 중앙값)" } ?? "직접 입력 왕복: 재는 중")
        }
        if link.inputRoute == .relayRestored {
            lines.append("보류한 입력은 다시 보내지 않았습니다. 직전 입력이 반영됐는지 화면에서 확인하세요.")
        }
        if link.measures {
            if link.stalled, let waited = link.unanswered {
                lines.append("응답: \(seconds(waited))초째 없음 — 네트워크가 바뀌었거나 B가 잠들었을 수 있습니다")
            } else {
                lines.append("응답: 정상")
            }
        }
        if let age = link.frameAge {
            lines.append("마지막 화면: \(age < .seconds(1) ? "방금" : "\(seconds(age))초 전") (B 화면이 바뀌지 않으면 새 화면을 보내지 않습니다)")
        } else {
            lines.append("마지막 화면: 아직 없음")
        }
        if let timeline {
            let names: [(ScreenConnectionTimeline.Step, String)] = [(.approval, "승인"), (.route, "경로"),
                                                                    (.authentication, "인증"), (.firstFrame, "첫 화면")]
            lines.append("연결 단계: " + names.map { step, name in "\(name) \(timeline.duration(step).map(short) ?? "—")" }
                .joined(separator: " · "))
        }
        lines.append("마지막 문제: \(lastProblem ?? "없음")")
        return lines
    }

    /// The last problem a stall leaves behind: how long B did not answer, and whether it answered again since.
    public static func stall(_ waited: Duration, recovered: Bool) -> String {
        "B가 \(seconds(waited))초 동안 응답하지 않았습니다" + (recovered ? " · 지금은 다시 응답합니다" : "")
    }

    /// Why a session that ended without B's goodbye ended.
    public static func dropped(_ error: Error) -> String {
        switch error {
        case TransportError.timedOut:
            return "B에서 화면이 오지 않아 연결을 끝냈습니다"
        case TransportError.closed, ChannelError.closed:
            return "연결이 끊겼습니다. 네트워크가 바뀌었거나 B가 잠들었을 수 있습니다"
        case TransportError.failed, TransportError.badFrame:
            return "네트워크 오류로 연결이 끊겼습니다"
        case is ChannelError, is ScreenControlWireError, is VideoError:
            return "B가 보낸 내용을 읽지 못해 연결을 끝냈습니다. 두 Mac의 AgentsToZ가 최신인지 확인하세요"
        case is ScreenViewerNoticeError:
            return "B의 알림을 다 받지 못해 연결을 끝냈습니다"
        default:
            return "연결이 끊겼습니다"
        }
    }
}
