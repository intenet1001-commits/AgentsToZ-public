#if os(macOS) && canImport(CLibJuice)
import CryptoKit
import Foundation
import os

/// Only the community desktop handshake creates this lane. The caller owns the
/// authenticated TCP channel throughout, including during discovery and failover.
///
/// On a channel both ends offered `videoResume` (2026-11-22) a fallback to TCP no longer closes the lane: ICE and the
/// proofs stay up and video returns to UDP once proofs have been steady again, after a backoff that doubles with each
/// fallback. Before, one Wi-Fi hiccup longer than 1.35 s kept the rest of the session on the relay for good. The lane
/// still closes when proofs stop for `lostAfter`, when it never connected, or after `maxFallbacks` fallbacks.
actor ScreenVideoPath {
    enum SendResult { case tcp, udp, keyframe }
    struct Discovery: Sendable {
        var stun: String? = "stun.cloudflare.com"
        var bind: String?
    }

    private static let logger = Logger(subsystem: "com.intenet.agentstozbycs.screen", category: "video-path")
    /// A peer proof older than this means UDP is not carrying anything now.
    static let staleAfter: Duration = .milliseconds(1350)
    /// Proofs arrive every 300 ms; a gap this long restarts the count of steady proofs.
    static let steadyGap: Duration = .milliseconds(900)
    /// How long proofs must have been steady before video goes back to UDP.
    static let steadyFor: Duration = .milliseconds(1500)
    /// Without any proof for this long the lane is closed and the session stays on TCP. libjuice drops an ICE pair whose
    /// consent has not been refreshed for the same 30 s (`CONSENT_TIMEOUT`), so a shorter outage keeps the same pair.
    static let lostAfter: Duration = .seconds(30)
    static let maxFallbacks = 8
    /// Wait before the `n`th return to UDP: 2 s, doubling, at most 30 s.
    static func backoff(after fallbacks: Int) -> Duration {
        .seconds(min(2 << min(max(fallbacks - 1, 0), 4), 30))
    }
    private let discovery: Discovery
    private let resumable: Bool
    private let role: ChannelRole
    private let sendKey: SymmetricKey
    private let receiveKey: SymmetricKey
    nonisolated let directInput: ScreenDirectInput?
    private var ice: ScreenVideoICE?
    private var eventsTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var started = false
    private var disabled = false
    private var descriptionReceived = false
    private var localProof: UInt64 = 0
    private var peerProof: UInt64?
    private var lastProof: ContinuousClock.Instant?
    private var lastKeyframeRequest: ContinuousClock.Instant?
    private var assembly = ScreenVideoAssembly()
    private var lastDecoded: UInt32 = 0
    private var lastSent: UInt32 = 0
    private var lastAck: UInt32 = 0
    private var stillAwaiting: ContinuousClock.Instant?
    private var usingUDP = false
    private var needsTCPKeyframe = false
    private var requestedUDPKeyframe = false
    private var steadySince: ContinuousClock.Instant?
    private var resumeAfter: ContinuousClock.Instant?
    private var fallbacks = 0
    #if DEBUG
    private var outageUntil: ContinuousClock.Instant?
    private var dropInputReceipt = false
    /// Tests only: this end hears nothing and proves nothing until `until`, as during a Wi-Fi outage.
    func simulateOutage(until: ContinuousClock.Instant) { outageUntil = until }
    func dropNextDirectInputReceipt() { dropInputReceipt = true }
    private var inOutage: Bool { outageUntil.map { ContinuousClock.now < $0 } == true }
    #else
    private var inOutage: Bool { false }
    #endif

    init(channel: SecureChannel, discovery: Discovery) {
        self.discovery = discovery
        resumable = channel.supportsVideoResume
        role = channel.role
        sendKey = ScreenVideoDatagram.key(from: channel.sendKey)
        receiveKey = ScreenVideoDatagram.key(from: channel.receiveKey)
        directInput = channel.supportsDirectInput ? ScreenDirectInput(channel: channel) : nil
    }

    private struct Reader: Sendable {
        let signal: @Sendable (Data) async -> Void
        let video: @Sendable (Data) async -> Bool
        let keyframe: @Sendable () async -> Void
    }

    func start(signal: @escaping @Sendable (Data) async -> Void,
               video: @escaping @Sendable (Data) async -> Bool,
               keyframe: @escaping @Sendable () async -> Void) {
        guard !started, !disabled else { return }
        started = true
        guard let ice = ScreenVideoICE(stun: discovery.stun, bind: discovery.bind), ice.start() else {
            disabled = true
            return
        }
        self.ice = ice
        let reader = Reader(signal: signal, video: video, keyframe: keyframe)
        eventsTask = Task { [weak self, events = ice.events] in
            for await event in events {
                guard let self, !Task.isCancelled else { return }
                await self.receive(event, reader: reader)
            }
        }
        heartbeatTask = Task { [weak self] in
            let deadline = ContinuousClock.now.advanced(by: .seconds(12))
            while !Task.isCancelled {
                guard let self else { return }
                if !(await self.heartbeat(deadline: deadline)) { return }
                do { try await Task.sleep(for: .milliseconds(300)) }
                catch { return }
            }
        }
    }

    func acceptDescription(_ data: Data) {
        guard !disabled, !descriptionReceived else { return }
        descriptionReceived = true
        if ice?.setRemoteDescription(data) != true { stop() }
    }

    func send(_ payload: Data, isKeyframe: Bool) async -> SendResult {
        guard role == .mac else { return .tcp }
        if needsTCPKeyframe {
            guard isKeyframe else { return .keyframe }
            needsTCPKeyframe = false
            return .tcp
        }
        let now = ContinuousClock.now
        let reachable = !disabled && fresh(now)
        if !reachable || stillAwaiting.map({ $0.duration(to: now) >= .seconds(2) }) == true {
            if usingUDP { fallBack(now) }
            if needsTCPKeyframe {
                guard isKeyframe else { return .keyframe }
                needsTCPKeyframe = false
            }
            return .tcp
        }
        if !usingUDP && (!isKeyframe || !mayUseUDP(now)) {
            // Keep serving TCP until the first UDP keyframe is available, and after a fallback until UDP is steady.
            return .tcp
        }
        guard let ice, lastSent < UInt32.max else {
            stop()
            return resumeTCP(isKeyframe: isKeyframe)
        }
        guard payload.count <= ScreenVideoDatagram.maxFrameSize else {
            fallBack(now)
            return resumeTCP(isKeyframe: isKeyframe)
        }

        lastSent += 1
        let number = lastSent
        if stillAwaiting == nil { stillAwaiting = now }
        let size = ScreenVideoDatagram.fragmentSize
        let count = (payload.count + size - 1) / size
        for index in 0..<count {
            if index > 0 && index.isMultiple(of: 12) {
                // Avoid sending a full keyframe as one large socket burst.
                try? await Task.sleep(for: .milliseconds(2))
            }
            let fragment = payload.subdata(in: (index * size)..<min((index + 1) * size, payload.count))
            guard !disabled, !Task.isCancelled,
                  let packet = packet(frame: number, fragment: UInt16(index), count: UInt16(count), payload: fragment),
                  ice.send(packet) else {
                if disabled || Task.isCancelled { stop() } else { fallBack(.now) }
                return resumeTCP(isKeyframe: isKeyframe)
            }
        }
        if !usingUDP {
            usingUDP = true
            let count = fallbacks
            if count == 0 { Self.logger.notice("Screen video sending over direct UDP") }
            else { Self.logger.notice("Screen video back on direct UDP after \(count, privacy: .public) fallback(s)") }
        }
        return .udp
    }

    private func fresh(_ now: ContinuousClock.Instant) -> Bool {
        lastProof.map { $0.duration(to: now) < Self.staleAfter } == true
    }

    func inputReachable() -> Bool { !disabled && !inOutage && fresh(.now) }

    func sendDirectInput(_ packet: Data) -> Bool { inputReachable() && ice?.send(packet) == true }

    /// The first switch needs only a fresh proof, as before. After a fallback, the backoff must be over and proofs must
    /// have been steady for `steadyFor`, so a lane that is still flapping does not take the picture with it again.
    private func mayUseUDP(_ now: ContinuousClock.Instant) -> Bool {
        guard let resumeAfter else { return true }
        return now >= resumeAfter && steadySince.map { $0.duration(to: now) >= Self.steadyFor } == true
    }

    private func resumeTCP(isKeyframe: Bool) -> SendResult {
        if isKeyframe {
            needsTCPKeyframe = false
            return .tcp
        }
        return needsTCPKeyframe ? .keyframe : .tcp
    }

    /// The host requests a keyframe immediately when UDP first becomes usable,
    /// while allowing TCP deltas to continue in the meantime.
    func shouldPrepareUDPKeyframe() -> Bool {
        let now = ContinuousClock.now
        guard role == .mac, !disabled, !usingUDP, !requestedUDPKeyframe, fresh(now), mayUseUDP(now) else { return false }
        requestedUDPKeyframe = true
        return true
    }

    private func receive(_ event: ScreenVideoICE.Event, reader: Reader) async {
        guard !disabled else { return }
        switch event {
        case .gathered:
            if let description = ice?.localDescription() { await reader.signal(description) }
            else { stop() }
        case .datagram(let data):
            guard !inOutage else { return }
            if data.first == ScreenDirectInputPacket.marker {
                #if DEBUG
                if role == .device, dropInputReceipt { dropInputReceipt = false; return }
                #endif
                if let receipt = directInput?.receive(data, fresh: inputReachable()) { _ = ice?.send(receipt) }
                return
            }
            guard let packet = ScreenVideoDatagram.open(data, with: receiveKey) else { return }
            if packet.count == 0 {
                guard packet.fragment == 0, packet.payload.isEmpty,
                      peerProof.map({ packet.counter > $0 }) ?? true,
                      (role == .mac ? packet.frame <= lastSent : packet.frame == 0) else { return }
                peerProof = packet.counter
                let now = ContinuousClock.now
                if lastProof.map({ $0.duration(to: now) >= Self.steadyGap }) ?? true { steadySince = now }
                lastProof = now
                if role == .mac, packet.frame > lastAck {
                    lastAck = packet.frame
                    // A late acknowledgement while video is on TCP must not start the 2 s clock for the next UDP frame.
                    stillAwaiting = lastAck == lastSent || !usingUDP ? nil : now
                }
                return
            }
            guard role == .device, let payload = assembly.receive(packet) else { return }
            let isKeyframe = payload.first == 1
            if !isKeyframe && (lastDecoded == 0 || packet.frame != lastDecoded + 1) {
                await requestKeyframe(reader)
                return
            }
            if await reader.video(payload) {
                if lastDecoded == 0 { Self.logger.notice("Screen video received over direct UDP") }
                lastDecoded = packet.frame
            } else {
                await requestKeyframe(reader)
            }
        }
    }

    private func requestKeyframe(_ reader: Reader) async {
        let now = ContinuousClock.now
        guard lastKeyframeRequest.map({ $0.duration(to: now) >= .milliseconds(350) }) ?? true else { return }
        lastKeyframeRequest = now
        await reader.keyframe()
    }

    private func packet(frame: UInt32, fragment: UInt16, count: UInt16, payload: Data) -> Data? {
        let sequence = localProof
        guard sequence < SecureChannel.maxRecords else { return nil }
        localProof += 1
        return ScreenVideoDatagram.seal(.init(counter: sequence, frame: frame, fragment: fragment, count: count,
                                             payload: payload), with: sendKey)
    }

    private func heartbeat(deadline: ContinuousClock.Instant) -> Bool {
        guard !disabled else { return false }
        let now = ContinuousClock.now
        if lastProof == nil && now >= deadline {
            stop()
            return false
        }
        if let lastProof, lastProof.duration(to: now) >= Self.staleAfter {
            directInput?.retireHost()
            // A resumable lane keeps proving itself through the outage, so the peer can tell when it is back.
            guard resumable, lastProof.duration(to: now) < Self.lostAfter else {
                stop()
                return false
            }
            fallBack(now)
        }
        if !inOutage, let packet = packet(frame: lastDecoded, fragment: 0, count: 0, payload: Data()) {
            _ = ice?.send(packet)
        }
        return true
    }

    /// Video leaves UDP for TCP. A resumable lane stays open and may carry video again later.
    private func fallBack(_ now: ContinuousClock.Instant) {
        guard resumable else { return stop() }
        guard usingUDP else { return }
        fallbacks += 1
        guard fallbacks < Self.maxFallbacks else { return stop() }
        usingUDP = false
        needsTCPKeyframe = true
        requestedUDPKeyframe = false
        stillAwaiting = nil
        let wait = Self.backoff(after: fallbacks)
        resumeAfter = now + wait
        let seconds = wait.components.seconds
        Self.logger.notice("Screen video returned to TCP; direct UDP may resume in \(seconds, privacy: .public) s")
    }

    /// Video leaves UDP for the rest of the session.
    private func stop() {
        if usingUDP {
            needsTCPKeyframe = true
            Self.logger.notice("Screen video returned to TCP")
        }
        close()
    }

    func close() {
        directInput?.retireHost()
        disabled = true
        usingUDP = false
        eventsTask?.cancel()
        heartbeatTask?.cancel()
        eventsTask = nil
        heartbeatTask = nil
        if let ice {
            self.ice = nil
            // libjuice may need to join its DNS resolver. TCP fallback has no
            // dependency on that resolver finishing.
            Task.detached(priority: .utility) { ice.close() }
        }
    }
}

/// Bounded fan-in for one Viewer. The TCP path preserves order and fails closed
/// on overflow, while stale UDP video is disposable and can request a keyframe.
actor ScreenVideoInbox {
    private static let logger = Logger(subsystem: "com.intenet.agentstozbycs.screen", category: "video-path")
    typealias Record = (type: RecordType, payload: Data)
    private var records: [SecureConnection.RoutedRecord] = []
    private var bytes = 0
    private var next: CheckedContinuation<SecureConnection.RoutedRecord, any Error>?
    private var ending: (any Error)?
    private var lastVideoTimestamp: UInt64?
    private var sourceUDP: Bool?
    private var returnedToTCP = false
    /// The host may return video to UDP after a TCP fallback (`ScreenVideoPath`, `videoResume`).
    private let resumesUDP: Bool

    init(resumesUDP: Bool = false) { self.resumesUDP = resumesUDP }

    func append(_ record: Record, udp: Bool = false) -> Bool {
        guard ending == nil else { return false }
        var timestamp: UInt64?
        if record.type == .video {
            let data = record.payload
            guard data.count >= VideoFrame.headerSize, let isKeyframe = data.first else { return false }
            // Without `videoResume` the host never switches back to UDP within this session, so a delayed UDP keyframe
            // must not replace the recovered TCP picture. With it, a UDP frame sent before the fallback is older than
            // the TCP keyframe and the timestamp check below drops it; a newer one means the host came back.
            if udp && returnedToTCP && !resumesUDP { return true }
            let time = data.dropFirst(2).prefix(8).reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
            if lastVideoTimestamp.map({ $0 >= time }) == true { return true }
            if let sourceUDP, sourceUDP != udp, isKeyframe != 1 {
                // Ignore in-flight TCP deltas while waiting for its keyframe.
                // UDP asks the host for a keyframe when such a delta is dropped.
                return !udp
            }
            timestamp = time
        }
        guard records.count < 32, bytes + record.payload.count <= 16 * 1024 * 1024 else { return false }
        if let timestamp {
            lastVideoTimestamp = timestamp
            if sourceUDP == true && !udp {
                returnedToTCP = true
                Self.logger.notice("Screen video received over TCP after UDP")
            } else if sourceUDP == false && udp && returnedToTCP {
                returnedToTCP = false
                Self.logger.notice("Screen video received over direct UDP again")
            }
            sourceUDP = udp
        }
        let routed = (record.type, record.payload, udp)
        if let next {
            self.next = nil
            next.resume(returning: routed)
        } else {
            records.append(routed)
            bytes += record.payload.count
        }
        return true
    }

    func take() async throws -> SecureConnection.RoutedRecord {
        if let ending { throw ending }
        if !records.isEmpty {
            let record = records.removeFirst()
            bytes -= record.payload.count
            return record
        }
        return try await withCheckedThrowingContinuation { next = $0 }
    }

    func finish(_ error: any Error) {
        guard ending == nil else { return }
        ending = error
        records.removeAll()
        bytes = 0
        next?.resume(throwing: error)
        next = nil
    }
}
#endif
