#if os(macOS) && !CORE_CHECKS
import CoreMedia
import CryptoKit
import Foundation
import XCTest
@testable import ScreenControlCore

final class ScreenDirectVideoTests: XCTestCase {
    func testDirectInputReceiptLossFencesRelayWithoutReplayingTheClick() async throws {
        let (viewerConnection, host, viewerWire) = directInputPeers()
        let injected = Collector<InputEvent>()
        let receiver = InputReceiver(physicalInput: { .init(available: true) }, inject: { injected.add($0) })
        let pump = VideoPump(connection: host, input: receiver, encoderFactory: EncoderShop().factory)
        let viewer = ScreenViewer(connection: viewerConnection)
        let hostWork = Task { try await pump.run() }
        let viewerWork = Task { for try await _ in viewer.pictures() {} }
        defer { viewerConnection.close(); host.close(); hostWork.cancel(); viewerWork.cancel() }

        try await waitForInputProofs(viewerConnection, host)
        XCTAssertTrue(ScreenLinkText.line(.community, viewer.linkQuality()).contains("직접 입력 대기"))
        viewer.input(.pointerMove(x: 0.1, y: 0.2))
        try await waitUntil { viewer.linkQuality().directInputRoundTrip != nil }
        XCTAssertEqual(viewer.linkQuality().inputRoute, .direct)
        XCTAssertEqual(injected.all, [.pointerMove(x: 0.1, y: 0.2)])
        XCTAssertFalse(viewerWire.sent.all.contains { $0.first == RecordType.input.rawValue })

        let viewerPath = try XCTUnwrap(viewerConnection.videoPath)
        await viewerPath.dropNextDirectInputReceipt()
        viewer.input(.button(.left, isDown: true))
        try await waitUntil { injected.all.last == .button(.left, isDown: true) }
        // These were queued while the outcome of the click was unknown.
        viewer.input(.key(code: 1, isDown: true, modifiers: []))
        viewer.input(.key(code: 1, isDown: false, modifiers: []))
        try await waitUntil { viewer.linkQuality().inputRoute == .relayRestored }
        viewer.input(.button(.left, isDown: false))
        viewer.input(.key(code: 2, isDown: true, modifiers: []))
        viewer.input(.key(code: 2, isDown: false, modifiers: []))
        try await waitUntil { injected.all.last == .key(code: 2, isDown: false, modifiers: []) }
        XCTAssertEqual(injected.all, [.pointerMove(x: 0.1, y: 0.2), .button(.left, isDown: true),
                                     .button(.left, isDown: false), .key(code: 2, isDown: true, modifiers: []),
                                     .key(code: 2, isDown: false, modifiers: [])])
        XCTAssertEqual(viewerWire.sent.all.filter { $0.first == RecordType.input.rawValue }.count, 2)
        XCTAssertEqual(viewer.linkQuality().inputRoute, .relayRestored)
        XCTAssertTrue(ScreenLinkText.line(.community, viewer.linkQuality()).contains("중계로 복귀"))
        await viewer.close()
        try await hostWork.value
    }

    func testScreenRefusalKeepsUsingRelayWithoutRequestingAgain() async throws {
        let (viewerConnection, host, viewerWire) = directInputPeers()
        let injected = Collector<InputEvent>()
        // The Screen can accept relay input but only offers a direct-input receiver with a physical input probe.
        let receiver = InputReceiver(inject: { injected.add($0) })
        let pump = VideoPump(connection: host, input: receiver, encoderFactory: EncoderShop().factory)
        let viewer = ScreenViewer(connection: viewerConnection)
        let hostWork = Task { try await pump.run() }
        let viewerWork = Task { for try await _ in viewer.pictures() {} }
        defer { viewerConnection.close(); host.close(); hostWork.cancel(); viewerWork.cancel() }

        try await waitForInputProofs(viewerConnection, host)
        let first = InputEvent.pointerMove(x: 0.2, y: 0.3)
        let second = InputEvent.pointerMove(x: 0.4, y: 0.5)
        viewer.input(first)
        try await waitUntil { viewer.linkQuality().inputRoute == .relayRefused && injected.all == [first] }
        XCTAssertTrue(ScreenLinkText.line(.community, viewer.linkQuality()).contains("직접 입력 거절 · 중계 입력"))
        XCTAssertNil(viewer.linkQuality().directInputRoundTrip)
        viewer.input(second)
        try await waitUntil { injected.all == [first, second] }
        XCTAssertEqual(viewerWire.sent.all.filter { $0.first == RecordType.inputPath.rawValue }.count, 1)
        XCTAssertEqual(viewerWire.sent.all.filter { $0.first == RecordType.input.rawValue }.count, 2)
        await viewer.close()
        try await hostWork.value
    }

    private func directInputPeers() -> (SecureConnection, SecureConnection, FramePipeEnd) {
        let (viewerWire, hostWire) = framePipe()
        let toHost = SymmetricKey(data: Data(repeating: 0x32, count: 32))
        let toViewer = SymmetricKey(data: Data(repeating: 0x43, count: 32))
        let discovery = ScreenVideoPath.Discovery(stun: nil)
        let viewerConnection = SecureConnection(framed: viewerWire, channel: .init(role: .device, sendKey: toHost,
            receiveKey: toViewer, version: 6, supportsDirectVideo: true, supportsDirectInput: true), directDiscovery: discovery)
        let host = SecureConnection(framed: hostWire, channel: .init(role: .mac, sendKey: toViewer,
            receiveKey: toHost, version: 6, supportsDirectVideo: true, supportsDirectInput: true), directDiscovery: discovery)
        return (viewerConnection, host, viewerWire)
    }

    private func waitForInputProofs(_ viewer: SecureConnection, _ host: SecureConnection) async throws {
        let viewerPath = try XCTUnwrap(viewer.videoPath)
        let hostPath = try XCTUnwrap(host.videoPath)
        let deadline = ContinuousClock.now + .seconds(8)
        while ContinuousClock.now < deadline {
            let viewerReady = await viewerPath.inputReachable(), hostReady = await hostPath.inputReachable()
            if viewerReady && hostReady { return }
            try await Task.sleep(for: .milliseconds(40))
        }
        XCTFail("fixture did not establish both UDP proofs")
        throw TransportError.timedOut
    }

    func testDirectInputRejectsDuplicateWrongDirectionStaleAndUnauthenticatedPackets() throws {
        let toHost = SymmetricKey(data: Data(repeating: 0x32, count: 32))
        let toViewer = SymmetricKey(data: Data(repeating: 0x43, count: 32))
        let host = ScreenDirectInput(channel: .init(role: .mac, sendKey: toViewer, receiveKey: toHost, version: 6))
        let calls = Collector<Data>(), releases = Collector<Bool>()
        host.installHost(.init(ready: { true }, input: { calls.add($0); return true }, release: { releases.add(true) }))
        let key = ScreenDirectInputPacket.key(from: toHost)
        let payload = InputCodec.encode(.button(.left, isDown: true))
        func packet(_ counter: UInt64, _ sequence: UInt64) throws -> Data {
            try XCTUnwrap(ScreenDirectInputPacket.seal(.init(kind: .input, counter: counter, sequence: sequence, payload: payload), key: key))
        }
        let first = try packet(0, 1), later = try packet(1, 2)
        XCTAssertNil(host.receive(first, fresh: true), "the ordered begin fence always precedes an effect")
        XCTAssertEqual(try host.answer(.begin, fresh: true), .accepted)
        XCTAssertNil(host.receive(first, fresh: false))
        XCTAssertNil(host.receive(later, fresh: true), "gap is discarded before advancing the counter")
        var forged = first
        forged[forged.index(before: forged.endIndex)] ^= 1
        XCTAssertNil(host.receive(forged, fresh: true))
        let wrongDirection = try XCTUnwrap(ScreenDirectInputPacket.seal(.init(kind: .receipt, counter: 0,
            sequence: 1, payload: Data()), key: key))
        XCTAssertNil(host.receive(wrongDirection, fresh: true))
        XCTAssertNotNil(host.receive(first, fresh: true))
        XCTAssertNil(host.receive(first, fresh: true))
        XCTAssertEqual(calls.all, [payload])
        host.retireHost()
        XCTAssertEqual(try host.answer(.end, fresh: false), .ended)
        XCTAssertEqual(releases.all, [true])
        XCTAssertThrowsError(try host.answer(.end, fresh: true), "one end fence per connection")
        XCTAssertNil(host.receive(later, fresh: true))
        XCTAssertEqual(calls.all, [payload])
        XCTAssertThrowsError(try host.answer(.begin, fresh: true), "the session cannot re-enter direct input")
    }

    func testDirectInputReliableChannelFailureImmediatelyRetiresTheHost() async throws {
        let (viewerWire, hostWire) = framePipe()
        let toHost = SymmetricKey(data: Data(repeating: 0x32, count: 32))
        let toViewer = SymmetricKey(data: Data(repeating: 0x43, count: 32))
        let host = SecureConnection(framed: hostWire, channel: .init(role: .mac, sendKey: toViewer,
            receiveKey: toHost, version: 6, supportsDirectVideo: true, supportsDirectInput: true),
            directDiscovery: .init(stun: nil))
        let direct = try XCTUnwrap(host.videoPath?.directInput)
        let releases = Collector<Bool>()
        host.installDirectInputHost(.init(ready: { true }, input: { _ in true }, release: { releases.add(true) }))
        XCTAssertEqual(try direct.answer(.begin, fresh: true), .accepted)
        let pending = Task { try await host.receive() }
        viewerWire.cancel()
        do { _ = try await pending.value; XCTFail("the reliable stream must end") } catch {}
        XCTAssertEqual(host.directInputStage, .retired)
        XCTAssertEqual(releases.all, [true])
    }

    func testDirectInputRetiresWhenPhysicalInputTakesOverAndCannotUseTheLockedTextException() throws {
        let snapshots = Collector<PhysicalInputSnapshot>()
        snapshots.add(.init(available: true))
        let lock = Collector<Bool>()
        lock.add(false)
        let injected = Collector<InputEvent>()
        let receiver = InputReceiver(physicalInput: { snapshots.all.last! }, lockScreen: { lock.all.last! },
                                     inject: { injected.add($0) })
        let now = ContinuousClock.now
        XCTAssertTrue(receiver.receiveDirect(InputCodec.encode(.button(.left, isDown: true)), at: now))
        snapshots.add(.init(available: true, held: true))
        XCTAssertFalse(receiver.receiveDirect(InputCodec.encode(.key(code: 1, isDown: true, modifiers: [])), at: now))
        XCTAssertEqual(injected.all, [.button(.left, isDown: true), .button(.left, isDown: false)])
        snapshots.add(.init(available: true, secureInput: true))
        lock.add(true)
        XCTAssertFalse(receiver.receiveDirect(InputCodec.encode(.textAndReturn(id: 1, text: "fixture")), at: now))
        XCTAssertFalse(receiver.receiveDirect(InputCodec.encode(.key(code: 36, isDown: true, modifiers: [])), at: now))
        XCTAssertEqual(injected.all.count, 2)
    }

    private func picture(_ timestamp: UInt64, keyframe: Bool, bytes: Int = 1) throws -> VideoFrame {
        var nal = UInt32(bytes).bigEndianData + Data([keyframe ? 0x65 : 0x41])
        nal.append(Data(repeating: 0x34, count: bytes - 1))
        return try VideoFrame(isKeyframe: keyframe, timestamp: timestamp,
                              parameterSets: keyframe ? [Data([0x67]), Data([0x68])] : [], data: nal)
    }

    func testDirectPacketsAuthenticateAndReassembleWithoutAcceptingAnOldFrame() throws {
        let controlKey = SymmetricKey(data: Data(repeating: 4, count: 32))
        let mediaKey = ScreenVideoDatagram.key(from: controlKey)
        let first = Data(repeating: 0x71, count: ScreenVideoDatagram.fragmentSize)
        let second = Data(repeating: 0x77, count: 11)
        let lower = ScreenVideoDatagram.Packet(counter: 5, frame: 1, fragment: 0, count: 2, payload: first)
        let higher = ScreenVideoDatagram.Packet(counter: 6, frame: 1, fragment: 1, count: 2, payload: second)
        let packet = try XCTUnwrap(ScreenVideoDatagram.seal(lower, with: mediaKey))
        XCTAssertEqual(packet.count, ScreenVideoDatagram.limit)
        XCTAssertNil(ScreenVideoDatagram.open(packet, with: controlKey))
        var forged = packet
        forged[9] ^= 1
        XCTAssertNil(ScreenVideoDatagram.open(forged, with: mediaKey))

        var assembly = ScreenVideoAssembly()
        XCTAssertNil(assembly.receive(higher))
        XCTAssertNil(assembly.receive(higher))
        let authenticated = try XCTUnwrap(ScreenVideoDatagram.open(packet, with: mediaKey))
        XCTAssertEqual(assembly.receive(authenticated), first + second)
        XCTAssertNil(assembly.receive(authenticated))
    }

    func testOldChannelCannotSendUDPDiscovery() throws {
        let key = SymmetricKey(data: Data(repeating: 4, count: 32))
        let old = SecureChannel(role: .mac, sendKey: key, receiveKey: key, version: 6)
        XCTAssertThrowsError(try old.seal(.videoPath, Data([1]))) { error in
            XCTAssertEqual(error as? ChannelError, .wrongDirection)
        }
    }

    func testTCPRecoveryDiscardsDeltasUntilTheKeyframeAndIgnoresLateUDP() async throws {
        let inbox = ScreenVideoInbox()
        let direct = try picture(10, keyframe: true).encoded()
        let inFlightDelta = try picture(11, keyframe: false).encoded()
        let fallback = try picture(12, keyframe: true).encoded()
        let lateUDP = try picture(13, keyframe: true).encoded()
        let nextTCP = try picture(14, keyframe: false).encoded()

        let initial = await inbox.append((.video, direct), udp: true)
        let discarded = await inbox.append((.video, inFlightDelta))
        let recovered = await inbox.append((.video, fallback))
        let late = await inbox.append((.video, lateUDP), udp: true)
        let continued = await inbox.append((.video, nextTCP))
        XCTAssertTrue(initial && discarded && recovered && late && continued)
        guard initial && recovered && (continued || late) else { return }
        let first = try await inbox.take()
        let second = try await inbox.take()
        let third = try await inbox.take()
        XCTAssertEqual(first.payload, direct)
        XCTAssertTrue(first.directVideo)
        XCTAssertEqual(second.payload, fallback)
        XCTAssertFalse(second.directVideo)
        XCTAssertEqual(third.payload, nextTCP)
        XCTAssertFalse(third.directVideo)
    }

    /// With `videoResume` (2026-11-22) a newer UDP keyframe after a TCP fallback is the host coming back: it is taken,
    /// while a UDP frame sent before the fallback and a TCP delta sent before the return are both older and dropped.
    func testResumableInboxTakesUDPAgainOnlyFromANewerKeyframe() async throws {
        let inbox = ScreenVideoInbox(resumesUDP: true)
        let direct = try picture(10, keyframe: true).encoded()
        let fallback = try picture(12, keyframe: true).encoded()
        let staleUDP = try picture(11, keyframe: true).encoded()
        let tcpDelta = try picture(13, keyframe: false).encoded()
        let udpDeltaTooEarly = try picture(14, keyframe: false).encoded()
        let resumed = try picture(15, keyframe: true).encoded()
        let lateTCPDelta = try picture(14, keyframe: false).encoded()
        let nextUDP = try picture(16, keyframe: false).encoded()

        var accepted: [Bool] = []
        accepted.append(await inbox.append((.video, direct), udp: true))
        accepted.append(await inbox.append((.video, fallback)))
        accepted.append(await inbox.append((.video, staleUDP), udp: true))
        accepted.append(await inbox.append((.video, tcpDelta)))
        accepted.append(await inbox.append((.video, udpDeltaTooEarly), udp: true))
        accepted.append(await inbox.append((.video, resumed), udp: true))
        accepted.append(await inbox.append((.video, lateTCPDelta)))
        accepted.append(await inbox.append((.video, nextUDP), udp: true))
        // A UDP delta from the other route is refused, so the device path asks for a keyframe; everything else is kept
        // or quietly dropped.
        XCTAssertEqual(accepted, [true, true, true, true, false, true, true, true])
        var taken: [(Data, Bool)] = []
        for _ in 0..<5 { let record = try await inbox.take(); taken.append((record.payload, record.directVideo)) }
        XCTAssertEqual(taken.map(\.0), [direct, fallback, tcpDelta, resumed, nextUDP])
        XCTAssertEqual(taken.map(\.1), [true, false, false, true, true])
    }

    /// A short outage moves video to TCP and, once proofs are steady again, back to UDP on the same lane.
    func testUDPVideoReturnsAfterAShortOutage() async throws {
        let (viewerWire, hostWire) = framePipe()
        let toHost = SymmetricKey(data: Data(repeating: 0x32, count: 32))
        let toViewer = SymmetricKey(data: Data(repeating: 0x43, count: 32))
        let discovery = ScreenVideoPath.Discovery(stun: nil)
        let viewer = SecureConnection(framed: viewerWire, channel: .init(role: .device, sendKey: toHost,
            receiveKey: toViewer, version: 6, supportsDirectVideo: true, supportsVideoResume: true), directDiscovery: discovery)
        let host = SecureConnection(framed: hostWire, channel: .init(role: .mac, sendKey: toViewer,
            receiveKey: toHost, version: 6, supportsDirectVideo: true, supportsVideoResume: true), directDiscovery: discovery)
        let hostReader = Task { try await host.receive() }
        defer { viewer.close(); host.close(); hostReader.cancel() }
        func next() async throws -> SecureConnection.RoutedRecord {
            try await within(4) { try await viewer.receiveWithVideoRoute() }
        }
        func becomeDirect(within seconds: Double) async throws -> Bool {
            let deadline = ContinuousClock.now.advanced(by: .milliseconds(Int64(seconds * 1000)))
            while ContinuousClock.now < deadline {
                if await host.prepareDirectVideoKeyframe() { return true }
                try await Task.sleep(for: .milliseconds(40))
            }
            return false
        }

        let initial = try picture(1, keyframe: true).encoded()
        let initialSent = try await host.sendVideo(initial, isKeyframe: true)
        XCTAssertTrue(initialSent)
        let initialRecord = try await next()
        XCTAssertEqual(initialRecord.payload, initial)
        guard try await becomeDirect(within: 8) else { return XCTFail("authenticated ICE did not establish a real UDP connection") }
        let direct = try picture(2, keyframe: true).encoded()
        let directSent = try await host.sendVideo(direct, isKeyframe: true)
        XCTAssertTrue(directSent)
        let first = try await next()
        XCTAssertEqual(first.payload, direct)
        XCTAssertTrue(first.directVideo)

        // The viewer hears nothing and proves nothing for 2.5 s; the host notices the stale proof and leaves UDP.
        let outageEnds = ContinuousClock.now.advanced(by: .milliseconds(2500))
        await viewer.videoPath?.simulateOutage(until: outageEnds)
        try await Task.sleep(for: .milliseconds(1800))
        let skipped = try await host.sendVideo(try picture(3, keyframe: false).encoded(), isKeyframe: false)
        XCTAssertFalse(skipped, "the fallback starts with a keyframe")
        let fallback = try picture(4, keyframe: true).encoded()
        let fallbackSent = try await host.sendVideo(fallback, isKeyframe: true)
        XCTAssertTrue(fallbackSent)
        let overTCP = try await next()
        XCTAssertEqual(overTCP.payload, fallback)
        XCTAssertFalse(overTCP.directVideo)
        let duringOutage = await host.prepareDirectVideoKeyframe()
        XCTAssertFalse(duringOutage, "not while the outage lasts")

        // After the outage, proofs must be steady and the backoff over before video goes back to UDP.
        guard try await becomeDirect(within: 10) else { return XCTFail("video never returned to UDP") }
        XCTAssertGreaterThanOrEqual(outageEnds.duration(to: .now), ScreenVideoPath.steadyFor - .milliseconds(350),
                                    "UDP came back before proofs were steady")
        let tcpCount = hostWire.sent.all.filter { $0.first == RecordType.video.rawValue }.count
        let resumed = try picture(5, keyframe: true, bytes: 40_000).encoded()
        let resumedSent = try await host.sendVideo(resumed, isKeyframe: true)
        XCTAssertTrue(resumedSent)
        let back = try await next()
        XCTAssertEqual(back.payload, resumed)
        XCTAssertTrue(back.directVideo, "the resumed picture travels over UDP")
        XCTAssertEqual(hostWire.sent.all.filter { $0.first == RecordType.video.rawValue }.count, tcpCount)
        let delta = try picture(6, keyframe: false).encoded()
        let deltaSent = try await host.sendVideo(delta, isKeyframe: false)
        XCTAssertTrue(deltaSent)
        let continued = try await next()
        XCTAssertEqual(continued.payload, delta)
        XCTAssertTrue(continued.directVideo)
    }

    func testFallbackBackoffDoublesAndStops() {
        XCTAssertEqual((1...6).map { ScreenVideoPath.backoff(after: $0) },
                       [.seconds(2), .seconds(4), .seconds(8), .seconds(16), .seconds(30), .seconds(30)])
    }

    func testUDPVideoUsesRealSocketsAndReturnsToTCPWithAKeyframe() async throws {
        let (viewerWire, hostWire) = framePipe()
        let toHost = SymmetricKey(data: Data(repeating: 0x32, count: 32))
        let toViewer = SymmetricKey(data: Data(repeating: 0x43, count: 32))
        // Host candidates use real UDP sockets. The fixture needs neither
        // external DNS, a STUN service nor a production credential.
        let discovery = ScreenVideoPath.Discovery(stun: nil)
        let viewer = SecureConnection(framed: viewerWire, channel: .init(role: .device, sendKey: toHost,
            receiveKey: toViewer, version: 6, supportsDirectVideo: true), directDiscovery: discovery)
        let host = SecureConnection(framed: hostWire, channel: .init(role: .mac, sendKey: toViewer,
            receiveKey: toHost, version: 6, supportsDirectVideo: true), directDiscovery: discovery)
        let hostReader = Task { try await host.receive() }
        let viewerReader = Task { try await viewer.receive() }
        defer { viewer.close(); host.close(); hostReader.cancel(); viewerReader.cancel() }

        let initial = try picture(1, keyframe: true).encoded()
        let initialSent = try await host.sendVideo(initial, isKeyframe: true)
        XCTAssertTrue(initialSent)
        let initialRecord = try await viewerReader.value
        XCTAssertEqual(initialRecord.payload, initial)
        XCTAssertEqual(hostWire.sent.all.filter { $0.first == RecordType.video.rawValue }.count, 1)

        let deadline = ContinuousClock.now.advanced(by: .seconds(8))
        var direct = false
        while ContinuousClock.now < deadline {
            if await host.prepareDirectVideoKeyframe() { direct = true; break }
            try await Task.sleep(for: .milliseconds(40))
        }
        guard direct else { return XCTFail("authenticated ICE did not establish a real UDP connection") }

        let directPicture = try picture(2, keyframe: true, bytes: 112_000).encoded()
        let directSent = try await host.sendVideo(directPicture, isKeyframe: true)
        XCTAssertTrue(directSent)
        let udpRead = Task { try await viewer.receive() }
        let timeout = Task {
            try await Task.sleep(for: .seconds(3))
            udpRead.cancel()
        }
        defer { timeout.cancel(); udpRead.cancel() }
        let udpRecord = try await udpRead.value
        XCTAssertEqual(udpRecord.payload, directPicture)
        XCTAssertEqual(hostWire.sent.all.filter { $0.first == RecordType.video.rawValue }.count, 1)
        timeout.cancel()

        let input = InputCodec.encode(.pointerMove(x: 0.4, y: 0.6))
        try await viewer.send(.input, input)
        let hostInput = try await hostReader.value
        XCTAssertEqual(hostInput.type, .input)
        XCTAssertEqual(hostInput.payload, input)

        await viewer.videoPath?.close()
        try await Task.sleep(for: .seconds(2))
        let delta = try picture(3, keyframe: false).encoded()
        let skipped = try await host.sendVideo(delta, isKeyframe: false)
        XCTAssertFalse(skipped, "fallback must begin with a fresh keyframe")
        let fallback = try picture(4, keyframe: true).encoded()
        let fallbackSent = try await host.sendVideo(fallback, isKeyframe: true)
        XCTAssertTrue(fallbackSent)
        let recovered = try await viewer.receive()
        XCTAssertEqual(recovered.payload, fallback)
        XCTAssertEqual(hostWire.sent.all.filter { $0.first == RecordType.video.rawValue }.count, 2)

        let nextInput = InputCodec.encode(.pointerMove(x: 0.6, y: 0.4))
        try await viewer.send(.input, nextInput)
        let afterCutover = try await host.receive()
        XCTAssertEqual(afterCutover.type, .input)
        XCTAssertEqual(afterCutover.payload, nextInput)
    }

    func testViewerRequestsSharpOnlyWhilePicturesArriveOverUDP() async throws {
        let (viewerWire, hostWire) = framePipe()
        let toHost = SymmetricKey(data: Data(repeating: 0x32, count: 32))
        let toViewer = SymmetricKey(data: Data(repeating: 0x43, count: 32))
        let discovery = ScreenVideoPath.Discovery(stun: nil)
        let client = SecureConnection(framed: viewerWire, channel: .init(role: .device, sendKey: toHost,
            receiveKey: toViewer, version: 6, supportsDirectVideo: true), directDiscovery: discovery)
        let host = SecureConnection(framed: hostWire, channel: .init(role: .mac, sendKey: toViewer,
            receiveKey: toHost, version: 6, supportsDirectVideo: true), directDiscovery: discovery)
        let viewer = ScreenViewer(connection: client, firstPictureVideoQuality: .balanced)
        let frames = Collector<VideoFrame>()
        let encoder = try VideoEncoder(.init(width: 64, height: 64)) {
            if case .success(let frame) = $0 { frames.add(frame) }
        }
        encoder.encode(try patternFrame(width: 64, height: 64, bar: 0), at: .zero)
        encoder.flush()
        let frame = try XCTUnwrap(frames.all.first)
        func keyframe(_ time: UInt64) throws -> Data {
            try VideoFrame(isKeyframe: true, timestamp: time, parameterSets: frame.parameterSets, data: frame.data).encoded()
        }

        let pictures = Collector<ScreenPicture>()
        let watching = Task { for try await picture in viewer.pictures() { pictures.add(picture) } }
        defer { client.close(); host.close(); watching.cancel() }
        func expectQuality(_ expected: ScreenVideoQuality) async throws {
            let record = try await within(3) { try await host.receive() }
            XCTAssertEqual(record.type, .control)
            XCTAssertEqual(try ControlMessage(decoding: record.payload, version: host.version), .setVideoQuality(expected))
        }

        try await host.send(.video, keyframe(1))
        try await expectQuality(.balanced)
        let notices = Collector<ScreenNotice>()
        let hearing = Task { for await notice in viewer.notices { notices.add(notice) } }
        defer { hearing.cancel() }
        try await host.send(.videoQuality(.balanced))
        try await waitUntil { notices.all.contains(.videoQuality(.balanced)) }
        let upgrade = ContinuousClock.now + .seconds(1)
        let sharp = Task { try await expectQuality(.sharp) }
        defer { sharp.cancel() }
        let deadline = ContinuousClock.now.advanced(by: .seconds(8))
        var direct = false
        while ContinuousClock.now < deadline {
            if await host.prepareDirectVideoKeyframe() { direct = true; break }
            try await Task.sleep(for: .milliseconds(40))
        }
        guard direct else { return XCTFail("authenticated ICE did not establish a real UDP connection") }

        try await ContinuousClock().sleep(until: upgrade)
        let directSent = try await host.sendVideo(keyframe(2), isKeyframe: true)
        XCTAssertTrue(directSent)
        try await sharp.value
        let secondDirect = try await host.sendVideo(keyframe(3), isKeyframe: true)
        XCTAssertTrue(secondDirect)
        try await waitUntil { pictures.all.count == 3 }

        await client.videoPath?.close()
        try await Task.sleep(for: .seconds(2))
        let fallbackSent = try await host.sendVideo(keyframe(4), isKeyframe: true)
        XCTAssertTrue(fallbackSent)
        try await expectQuality(.balanced)

        let continued = try await host.sendVideo(keyframe(5), isKeyframe: true)
        XCTAssertTrue(continued)
        try await waitUntil { pictures.all.count == 5 }
        viewer.input(.pointerMove(x: 0.6, y: 0.4))
        let input = try await within(3) { try await host.receive() }
        XCTAssertEqual(input.type, .input, "an unchanged route must not restart capture again")
        XCTAssertEqual(input.payload, InputCodec.encode(.pointerMove(x: 0.6, y: 0.4)))
    }
}
#endif
