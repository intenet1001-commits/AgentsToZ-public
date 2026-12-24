#if os(macOS) && !CORE_CHECKS
import CryptoKit
import Foundation
import XCTest
@testable import ScreenControlCore

/// What the Viewer's session window says about its link (ScreenLinkQuality.swift, 2-V): the round trip, a stall, the
/// connection's steps and whether 「다시 연결」 is offered, all on a clock the checks move by hand; and the probe wire, which
/// only a channel both ends agreed to it on ever carries.
final class ScreenLinkQualityTests: XCTestCase {
    private let t0 = ContinuousClock.now
    private func at(_ milliseconds: Int) -> ContinuousClock.Instant { t0 + .milliseconds(milliseconds) }

    // MARK: The model

    func testTheRoundTripIsTheMedianOfRecentAnswersAndUnknownAnswersChangeNothing() throws {
        var link = ScreenLinkProbe()
        XCTAssertNil(link.snapshot(at: t0, measures: true).roundTrip, "nothing answered yet")
        for (sent, trip) in [(0, 100), (2000, 300), (4000, 120), (6000, 900), (8000, 110), (10_000, 130)] {
            let id = try XCTUnwrap(link.probe(at: at(sent)))
            XCTAssertEqual(link.echo(id, at: at(sent + trip)), .milliseconds(trip))
        }
        // The last five: 300, 120, 900, 110, 130 → 130. The first (100) is no longer kept.
        XCTAssertEqual(link.samples.count, ScreenLinkProbe.samplesKept)
        XCTAssertEqual(link.snapshot(at: at(11_000), measures: true).roundTrip, .milliseconds(130))
        let before = link
        XCTAssertNil(link.echo(4242, at: at(11_000)), "an id this session never sent")
        XCTAssertEqual(link, before, "changes nothing")

        // An answer to a later probe means the earlier ones are not waited for any more (one ordered channel).
        let first = try XCTUnwrap(link.probe(at: at(12_000)))
        let second = try XCTUnwrap(link.probe(at: at(14_000)))
        XCTAssertEqual(link.echo(second, at: at(14_100)), .milliseconds(100))
        XCTAssertNil(link.snapshot(at: at(20_000), measures: true).unanswered, "nothing waits")
        XCTAssertNil(link.echo(first, at: at(20_000)), "an answer to a probe no longer waited for is not counted")
    }

    func testAStallNeedsAProbeUnansweredForFourSecondsAndNeverComesFromAnOldPictureAlone() throws {
        var link = ScreenLinkProbe()
        link.picture(at: t0, direct: true)
        // B sends nothing while its screen does not change: a minute-old picture is not a stalled link.
        let still = link.snapshot(at: at(60_000), measures: true)
        XCTAssertEqual(still.frameAge, .seconds(60))
        XCTAssertFalse(still.stalled)

        let id = try XCTUnwrap(link.probe(at: at(60_000)))
        XCTAssertFalse(link.snapshot(at: at(63_999), measures: true).stalled, "just under four seconds")
        let stalled = link.snapshot(at: at(64_000), measures: true)
        XCTAssertTrue(stalled.stalled)
        XCTAssertEqual(stalled.unanswered, .seconds(4))
        XCTAssertNotNil(link.echo(id, at: at(65_000)))
        XCTAssertFalse(link.snapshot(at: at(65_000), measures: true).stalled, "B answered again")

        // A session that sends no probes (an older Screen) never claims a stall or an unanswered probe.
        _ = link.probe(at: at(70_000))
        let unmeasured = link.snapshot(at: at(90_000), measures: false)
        XCTAssertFalse(unmeasured.stalled)
        XCTAssertNil(unmeasured.unanswered)
    }

    func testProbesStopWhileEightWaitAndAProbeThatNeverLeftIsNotWaitedFor() throws {
        var link = ScreenLinkProbe()
        var ids: [UInt32] = []
        for second in 0..<ScreenLinkProbe.maxOutstanding { ids.append(try XCTUnwrap(link.probe(at: at(second * 2000)))) }
        XCTAssertNil(link.probe(at: at(20_000)), "a stuck relay does not fill with probes")
        XCTAssertEqual(Set(ids).count, ids.count)
        XCTAssertFalse(ids.contains(0), "zero is never an id: the wire refuses it")
        link.forget(ids[0])
        XCTAssertEqual(link.snapshot(at: at(20_000), measures: true).unanswered, .seconds(18), "the oldest left is the second")
        XCTAssertNotNil(link.probe(at: at(20_000)))
    }

    func testEachStepCountsFromTheOneBeforeAndIsRecordedOnce() throws {
        var timeline = ScreenConnectionTimeline(started: t0)
        timeline.reached(.approval, at: at(50))
        timeline.reached(.community, at: at(1200))
        timeline.reached(.authenticatingMac, at: at(1500))
        timeline.reached(.authenticatingMac, at: at(9000))
        timeline.reached(.firstFrame, at: at(1800))
        XCTAssertNil(timeline.total, "no picture yet")
        timeline.reached(.displaying, at: at(2400))
        XCTAssertEqual(timeline.duration(.approval), .milliseconds(1200))
        XCTAssertEqual(timeline.duration(.route), .milliseconds(300), "a second report of a step changes nothing")
        XCTAssertEqual(timeline.duration(.authentication), .milliseconds(300))
        XCTAssertEqual(timeline.duration(.firstFrame), .milliseconds(600))
        XCTAssertEqual(timeline.total, .milliseconds(2400))
        XCTAssertEqual(timeline.logFields, "approval_ms=1200 route_ms=300 auth_ms=300 first_frame_ms=600 total_ms=2400")

        // A step never reported stays empty, and the next counts from the last one that was.
        var partial = ScreenConnectionTimeline(started: t0)
        partial.reached(.nearby, at: at(700))
        partial.reached(.firstFrame, at: at(1000))
        XCTAssertNil(partial.duration(.route))
        XCTAssertEqual(partial.duration(.authentication), .milliseconds(300))
        XCTAssertEqual(partial.logFields, "approval_ms=700 route_ms=- auth_ms=300 first_frame_ms=- total_ms=-")
        XCTAssertEqual(ScreenLinkText.detailLines(.nearby, ScreenLinkSnapshot(measures: false), timeline: partial, lastProblem: nil)
            .first { $0.hasPrefix("연결 단계") }, "연결 단계: 승인 700ms · 경로 — · 인증 300ms · 첫 화면 —")
    }

    func testTheTimerTakesMarksFromAnyThread() async throws {
        let timer = ScreenConnectionTimer(started: t0)
        let opened = at(100), authenticating = at(250)
        await withTaskGroup(of: Void.self) { group in
            group.addTask { timer.reached(.community, at: opened) }
            group.addTask { timer.reached(.authenticatingMac, at: authenticating) }
        }
        timer.reached(.firstFrame, at: at(400))
        timer.reached(.displaying, at: at(900))
        XCTAssertEqual(timer.timeline.total, .milliseconds(900))
        XCTAssertEqual(timer.timeline.duration(.route), .milliseconds(150))
    }

    // MARK: 「다시 연결」

    func testReconnectIsOfferedOnlyForALinkThatFailed() {
        let calm = ScreenMacState()
        XCTAssertEqual(ScreenReconnect.decide(.dropped, state: calm), .offered)
        for reason: SessionEndReason? in [nil, .endedAtMac, .turnedOff, .turnedOffFromDevice, .revoked, .replaced, .idle, .timeLimit,
                                          .busy, .takenOver, .captureUnavailable] {
            XCTAssertEqual(ScreenReconnect.decide(.goodbye(reason), state: calm), .notOffered(nil), "B's goodbye \(String(describing: reason))")
        }
        XCTAssertEqual(ScreenReconnect.decide(.here, state: calm), .notOffered(nil))
        XCTAssertEqual(ScreenReconnect.decide(.guardTripped, state: calm), .notOffered(nil))

        // 「원격 입력 멈추기」 at B, then the link failed: the hold is why, and a new session would start held.
        var held = ScreenMacState(); held.hear(.inputHeldAtMac(true))
        guard case .notOffered(let why?) = ScreenReconnect.decide(.dropped, state: held) else { return XCTFail("held") }
        XCTAssertTrue(why.contains("원격 입력을 멈춘"), why)
        // 「보기만」 reaches this Mac as B's input protection unavailable.
        var lowered = ScreenMacState(); lowered.hear(.inputAvailability(.monitorUnavailable))
        XCTAssertFalse(ScreenReconnect.decide(.dropped, state: lowered).isOffered)
        // Handed back: offered again.
        held.hear(.inputHeldAtMac(false))
        XCTAssertEqual(ScreenReconnect.decide(.dropped, state: held), .offered)
        // A registration that grants watching only is no choice made at B.
        var viewGrant = ScreenMacState(); viewGrant.hear(.sessionLimits(grant: .view, limits: .standard))
        XCTAssertEqual(ScreenReconnect.decide(.dropped, state: viewGrant), .offered)

        // In the open window: only while the link stalls, and never while B holds input.
        XCTAssertTrue(ScreenReconnect.offersWhileOpen(stalled: true, state: calm))
        XCTAssertFalse(ScreenReconnect.offersWhileOpen(stalled: false, state: calm))
        var stillHeld = ScreenMacState(); stillHeld.hear(.inputHeldAtMac(true))
        XCTAssertFalse(ScreenReconnect.offersWhileOpen(stalled: true, state: stillHeld))
        XCTAssertFalse(ScreenReconnect.offersWhileOpen(stalled: true, state: lowered))
    }

    func testTheWordsNameTheRealRouteTheRoundTripAndAStall() {
        let relayed = ScreenLinkSnapshot(measures: true, roundTrip: .milliseconds(84), frameAge: .seconds(3), videoDirect: false)
        XCTAssertEqual(ScreenLinkText.line(.community, relayed), "경로 Cloudflare 중계 · 왕복 84ms")
        let direct = ScreenLinkSnapshot(measures: true, roundTrip: .milliseconds(1240), videoDirect: true)
        XCTAssertEqual(ScreenLinkText.line(.community, direct), "경로 영상 직접(UDP) · 입력 중계(Cloudflare) · 왕복 1.2초")
        XCTAssertEqual(ScreenLinkText.line(.nearby, ScreenLinkSnapshot(measures: false)), "경로 근거리(같은 네트워크) · 왕복 지연 측정 안 됨")
        let stalled = ScreenLinkSnapshot(measures: true, roundTrip: .milliseconds(80), unanswered: .milliseconds(6400), videoDirect: false)
        XCTAssertEqual(ScreenLinkText.line(.community, stalled), "B가 6초째 응답하지 않습니다 · 경로 Cloudflare 중계")

        let lines = ScreenLinkText.detailLines(.community, relayed, timeline: nil, lastProblem: nil)
        XCTAssertEqual(lines.first, "실제 경로: 영상·입력·제어 모두 Cloudflare 중계")
        XCTAssertTrue(lines.contains("응답: 정상"))
        XCTAssertTrue(lines.contains { $0.hasPrefix("마지막 화면: 3초 전") })
        XCTAssertEqual(lines.last, "마지막 문제: 없음")
        let old = ScreenLinkText.detailLines(.community, ScreenLinkSnapshot(measures: false), timeline: nil, lastProblem: "x")
        XCTAssertTrue(old[1].contains("지원하지 않습니다"), "an older Screen says why nothing is measured: \(old[1])")
        XCTAssertFalse(old.contains { $0.hasPrefix("응답:") }, "and claims no answer either way")
        XCTAssertEqual(ScreenLinkText.stall(.milliseconds(7300), recovered: true), "B가 7초 동안 응답하지 않았습니다 · 지금은 다시 응답합니다")

        // Why a link failed, in words, never the error's own text (which can carry addresses).
        XCTAssertEqual(ScreenLinkText.dropped(TransportError.failed("connection reset by 10.0.0.2:5900")), "네트워크 오류로 연결이 끊겼습니다")
        XCTAssertTrue(ScreenLinkText.dropped(TransportError.closed).contains("네트워크가 바뀌었거나"))
        XCTAssertTrue(ScreenLinkText.dropped(ScreenControlWireError.malformed).contains("최신인지"))
    }

    func testDirectInputWaitingAndRelayReturnHaveDistinctText() {
        let states: [(ScreenLinkSnapshot.InputRoute, String)] = [
            (.waiting, "직접 입력 대기"),
            (.awaitingAcceptance, "직접 입력 수락 대기"),
            (.direct, "입력 직접(UDP)"),
            (.relayRefused, "직접 입력 거절 · 중계 입력"),
            (.returningToRelay, "중계 복귀 확인 중"),
            (.relayRestored, "입력 중계로 복귀"),
        ]
        for (state, label) in states {
            for videoDirect in [true, false] {
                let link = ScreenLinkSnapshot(measures: true, roundTrip: .milliseconds(80), videoDirect: videoDirect,
                                              inputRoute: state, directInputRoundTrip: .milliseconds(15))
                let video = videoDirect ? "영상 직접(UDP)" : "영상 중계"
                let latency = state == .direct ? "입력 왕복 15ms" : "왕복 80ms"
                XCTAssertEqual(ScreenLinkText.line(.community, link), "경로 \(video) · \(label) · \(latency)")
                let details = ScreenLinkText.detailLines(.community, link, timeline: nil, lastProblem: nil)
                XCTAssertEqual(details.contains { $0.contains("직전 입력이 반영됐는지") }, state == .relayRestored)
            }
        }
    }

    // MARK: The wire

    func testTheProbeTagsAreStrictAndOnlyVersionSix() throws {
        for message in [ControlMessage.latencyProbe(id: 7), .latencyEcho(id: UInt32.max)] {
            XCTAssertEqual(try ControlMessage(decoding: message.encoded, version: 6), message)
            XCTAssertThrowsError(try ControlMessage(decoding: message.encoded, version: 5), "a version-5 peer does not know \(message)")
            XCTAssertEqual(message.minimumVersion, 6)
            XCTAssertEqual(message.encoded.count, 5)
            XCTAssertThrowsError(try ControlMessage(decoding: message.encoded + Data([0]), version: 6), "one byte too many")
        }
        XCTAssertEqual(ControlMessage.latencyProbe(id: 1).sender, .device)
        XCTAssertEqual(ControlMessage.latencyEcho(id: 1).sender, .mac)
        XCTAssertThrowsError(try ControlMessage(decoding: Data([ControlMessage.latencyProbe(id: 1).encoded[0], 0, 0, 0, 0]), version: 6),
                             "id zero")
    }

    private func pair(probe: Bool) -> (device: SecureConnection, mac: SecureConnection) {
        let (viewerEnd, macEnd) = framePipe()
        let toMac = SymmetricKey(data: Data(repeating: 0x41, count: 32)), toViewer = SymmetricKey(data: Data(repeating: 0x52, count: 32))
        return (SecureConnection(framed: viewerEnd, channel: SecureChannel(role: .device, sendKey: toMac, receiveKey: toViewer, version: 6,
                                                                            supportsLatencyProbe: probe)),
                SecureConnection(framed: macEnd, channel: SecureChannel(role: .mac, sendKey: toViewer, receiveKey: toMac, version: 6,
                                                                         supportsLatencyProbe: probe)))
    }

    func testAChannelThatDidNotAgreeNeverSendsEitherTag() async throws {
        let old = pair(probe: false)
        defer { old.device.close(); old.mac.close() }
        do { try await old.device.send(ControlMessage.latencyProbe(id: 1)); XCTFail("never sent") } catch ChannelError.notNegotiated {}
        do { try await old.mac.send(ControlMessage.latencyEcho(id: 1)); XCTFail("never sent") } catch ChannelError.notNegotiated {}
        XCTAssertFalse(ScreenViewer(connection: old.device).measuresLatency, "a Viewer on it sends no probes")
        let agreed = pair(probe: true)
        defer { agreed.device.close(); agreed.mac.close() }
        try await agreed.device.send(ControlMessage.latencyProbe(id: 1))
        try await agreed.mac.send(ControlMessage.latencyEcho(id: 1))
    }

    func testTheViewerMeasuresThroughTheScreenWithoutKeepingTheSessionAlive() async throws {
        let clock = ManualClock()
        let link = pair(probe: true)
        let viewer = ScreenViewer(connection: link.device, probeInterval: .milliseconds(20))
        XCTAssertTrue(viewer.measuresLatency)
        let pump = VideoPump(connection: link.mac, limits: SessionLimits(idle: .seconds(60)), clock: clock.session,
                             encoderFactory: EncoderShop().factory)
        let running = Task { try await pump.run(features: SessionFeatures(grant: .control)) }
        let watching = Task { for try await _ in viewer.pictures() {} }
        defer { watching.cancel(); running.cancel(); link.mac.close() }
        let idle = pump.deadline
        // Probes go out every 20 ms here; the Screen answers them on its own clock, which stands still until moved.
        try await waitUntil { viewer.linkQuality().roundTrip != nil }
        XCTAssertTrue(viewer.linkQuality().measures)
        XCTAssertTrue(pump.deadline == idle, "answering probes is not activity: the idle limit runs on")
        clock.advance(by: .seconds(59))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertNil(pump.endReason, "alive until the idle limit")
        XCTAssertTrue(pump.deadline == idle)
        clock.advance(by: .seconds(1))
        try await waitUntil { pump.endReason != nil }
        XCTAssertEqual(pump.endReason, .idle)
        _ = try await within(3) { try await running.value }
        await viewer.close()
    }

    func testAProbeOnAChannelThatDidNotAgreeEndsTheSessionThere() async throws {
        let old = pair(probe: false)
        let pump = VideoPump(connection: old.mac, encoderFactory: EncoderShop().factory)
        let running = Task { try await pump.run(features: SessionFeatures(grant: .control)) }
        defer { running.cancel(); old.device.close() }
        // Sent raw, past the send guard, as a peer that ignores the negotiation would.
        try await old.device.send(.control, ControlMessage.latencyProbe(id: 1).encoded)
        do { _ = try await within(3) { try await running.value }; XCTFail("an unagreed probe ends the session") }
        catch let error as ScreenControlWireError { XCTAssertEqual(error, .malformed) }
    }

    func testAnAnswerOnAChannelThatDidNotAgreeEndsTheSessionHere() async throws {
        let old = pair(probe: false)
        let viewer = ScreenViewer(connection: old.device, probeInterval: .milliseconds(20))
        let watching = Task { for try await _ in viewer.pictures() {} }
        defer { watching.cancel(); old.mac.close() }
        try await old.mac.send(.control, ControlMessage.latencyEcho(id: 1).encoded)
        do { _ = try await within(3) { try await watching.value }; XCTFail("an unagreed answer ends the session") }
        catch let error as ScreenControlWireError { XCTAssertEqual(error, .malformed) }
        XCTAssertNil(viewer.linkQuality().roundTrip)
    }
}
#endif
