import CoreMedia
import CryptoKit
import Foundation
import LocalAuthentication
#if os(iOS)
import UIKit
#endif
import Network
import os

// The phone's side of a screen session without UI. The iOS view feeds `ScreenPicture`s to AVSampleBufferDisplayLayer,
// which decodes in hardware; nothing here draws.

/// One picture ready for the display layer, marked to show on arrival: the stream is live, not timed playback.
public struct ScreenPicture: @unchecked Sendable {
    public let sample: CMSampleBuffer
    public let timestamp: UInt64
}

/// Turns `.video` frames into sample buffers under the format their last keyframe described.
public struct VideoSampleBuilder: @unchecked Sendable {
    private var parameterSets: [Data] = []
    private var format: CMVideoFormatDescription?

    public init() {}

    public mutating func picture(for frame: VideoFrame) throws -> ScreenPicture {
        if frame.isKeyframe, frame.parameterSets != parameterSets {
            format = try VideoFrame.format(frame.parameterSets)
            parameterSets = frame.parameterSets
        }
        guard let format else { throw VideoError.needKeyframe }
        let sample = try frame.sampleBuffer(format: format)
        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true), CFArrayGetCount(attachments) > 0 {
            let first = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
            CFDictionarySetValue(first, Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
                                 Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
        }
        return ScreenPicture(sample: sample, timestamp: frame.timestamp)
    }
}

/// What the Mac tells the phone beside the picture, for a native banner outside the video (DESIGN 보안 원칙 4).
public enum ScreenNotice: Equatable, Sendable {
    /// The Mac drops remote input until it reports resumption. This notice does not carry a reason.
    case remoteInputPaused
    /// The Mac takes this phone's input again.
    case remoteInputResumed
    /// Version 2: the Mac's screen is locked, as its system reports it. Anything that looks like a lock screen while the
    /// Mac says otherwise was drawn by some process on it.
    case macLocked
    /// Version 2: the Mac's screen is not locked.
    case macUnlocked
    /// Version 2: the displays the phone may choose between and the one it sees, from 0.
    case displays(count: Int, current: Int)
    case keyboardState(id: UInt32, ScreenKeyboardState, ScreenControlResult)
    case spaceResult(ScreenSpaceAction, ScreenControlResult)
    case spaceChanged
    case videoQuality(ScreenVideoQuality)
    case inputAvailability(ScreenInputAvailability)
    case pointerPosition(ScreenPointerPosition)
    case textAndReturnResult(id: UInt32, ScreenTextReturnResult)
    /// Version 5, to a Mac controller: what its registration grants and the limits the Mac holds the session to.
    case sessionLimits(grant: ScreenSessionGrant, limits: SessionLimits)
    /// Version 5, to a Mac controller: private addresses the Mac answers on. The Viewer only ever offers to save them.
    case addressHint([ScreenPrivateNetworkRoute])
    /// Version 5: B's person explicitly took input back, or handed it back at B.
    case inputHeldAtMac(Bool)
}

/// What the phone shows of the Mac beside the picture, from its notices in order. Each notice changes only its own
/// part: the lock state or a display change must not clear a pause, or the phone would drop its banner while the Mac
/// still drops its input. A version-1 Mac tells only the pauses, so its lock state stays unknown and it has one display.
public struct ScreenMacState: Equatable, Sendable {
    /// The Mac signalled a pause; the reason, when provided, arrives separately in `inputAvailability`.
    public private(set) var inputPaused = false
    public private(set) var inputHeldAtMac = false
    /// Whether the Mac's screen is locked, as the Mac said outside the picture; nil until it says.
    public private(set) var locked: Bool?
    public private(set) var displayCount = 1
    /// The display shown, from 0.
    public private(set) var currentDisplay = 0
    public private(set) var keyboard: ScreenKeyboardState?
    public private(set) var videoQuality: ScreenVideoQuality?
    public private(set) var inputAvailability: ScreenInputAvailability?
    public private(set) var pointerPosition: ScreenPointerPosition?
    /// Version 5: what the Mac said this controller's registration grants, and the session's limits; nil until it says.
    public private(set) var grant: ScreenSessionGrant?
    public private(set) var limits: SessionLimits?
    /// Version 5: the private addresses the Mac named, unsaved.
    public private(set) var addressHint: [ScreenPrivateNetworkRoute] = []
    public var canSendInput: Bool {
        !inputPaused && !inputHeldAtMac && (inputAvailability == nil || inputAvailability == .ready) && grant != .view
    }

    /// The Mac's own lock screen takes this device's password now (D-3): the Mac says it is locked and grants input, and
    /// the only thing holding input back is the Secure Event Input the lock screen holds itself.
    public var canTypeOnLockScreen: Bool {
        guard locked == true, grant != .view, !inputHeldAtMac else { return false }
        switch inputAvailability {
        case nil, .ready?: return !inputPaused
        case .secureInput?: return true
        default: return false
        }
    }

    public init() {}

    /// The Mac has more than one display, so the phone offers a choice.
    public var choosesDisplay: Bool { displayCount > 1 }

    public mutating func hear(_ notice: ScreenNotice) {
        switch notice {
        case .remoteInputPaused: inputPaused = true
        case .remoteInputResumed: inputPaused = false
        case .inputHeldAtMac(let held): inputHeldAtMac = held
        case .macLocked: locked = true
        case .macUnlocked: locked = false
        case let .displays(count, current):
            displayCount = count
            currentDisplay = current
        case .keyboardState(_, let state, _): keyboard = state
        case .videoQuality(let quality): videoQuality = quality
        case .inputAvailability(let reason): inputAvailability = reason
        case .pointerPosition(let position): pointerPosition = position
        case let .sessionLimits(grant, limits):
            self.grant = grant
            self.limits = limits
        case .addressHint(let routes): addressHint = routes
        case .spaceResult, .spaceChanged, .textAndReturnResult: break
        }
    }
}

/// A version-5 viewer cannot safely continue after it has lost an ordered state notice or its consumer.
enum ScreenViewerNoticeError: Error, Equatable { case overflow, consumerEnded }

/// A screen session from the phone: pictures in, input and a keyframe request when the phone has none out, `.close`
/// on the way out.
public final class ScreenViewer: Sendable {
    let connection: SecureConnection
    private let firstPictureVideoQuality: ScreenVideoQuality?
    private enum FirstPictureState { case waiting, locked, received, expired, ended }
    private struct FirstPictureDeadline {
        var state: FirstPictureState = .waiting
        var generation = 0
        var usedLockGrace = false
        var timer: Task<Void, Never>?
    }
    private enum Outgoing: Sendable { case input(InputEvent, generation: UInt64), control(ControlMessage), move(UInt64) }
    /// Pointer moves that have not left yet collapse into the newest position. A move never crosses a button, key or
    /// control queued after it: those close the open slot, so the next move starts a new one behind them.
    private struct PendingMoves {
        var moves: [UInt64: InputEvent] = [:], open: UInt64?, next: UInt64 = 0
        var generation: UInt64 = 0
        var returningToRelay = false
        var held = ViewerHeldInput()
        var suppressed = ViewerHeldInput()

        mutating func interrupted() {
            generation &+= 1
            moves.removeAll()
            open = nil
            // The host releases these at the relay fence. Wait for the local keys or buttons to be lifted.
            suppressed = held
            held = ViewerHeldInput()
        }
    }
    private let pendingMoves = OSAllocatedUnfairLock(initialState: PendingMoves())
    private let inputs: AsyncStream<Outgoing>.Continuation
    /// Notices in arrival order. One consumer; version 5 ends the session if the bounded buffer cannot preserve them.
    public let notices: AsyncStream<ScreenNotice>
    private let noticeSink: AsyncStream<ScreenNotice>.Continuation
    private let ended = OSAllocatedUnfairLock<SessionEndReason?>(initialState: nil)
    private let unenrolled = Once()
    /// Present only when both ends offered files in the key exchange (ScreenFileTransfer.swift).
    private let files: ScreenFileSender?
    #if os(macOS)
    /// Present only when both ends also agreed to 가져오기 (ScreenFilePull.swift): the one place files from the Mac are written.
    private let pulls: ScreenFilePullReceiver?
    #endif
    /// The Mac's pointer shapes, newest only, on a channel both ends offered them on (ScreenCursorShape.swift). Read while
    /// `pictures()` runs; it ends with the session.
    public let cursorShapes: AsyncStream<ScreenCursorShape>
    private let cursorSink: AsyncStream<ScreenCursorShape>.Continuation
    /// Round-trip probes and the last picture's route (ScreenLinkQuality.swift), read by the window through `linkQuality`.
    private let link = OSAllocatedUnfairLock(initialState: ScreenLinkProbe())
    private let probeInterval: Duration

    init(connection: SecureConnection, firstPictureVideoQuality: ScreenVideoQuality? = nil,
         probeInterval: Duration = ScreenLinkProbe.interval) {
        self.connection = connection
        self.firstPictureVideoQuality = firstPictureVideoQuality
        self.probeInterval = probeInterval
        files = connection.channel.supportsFiles && connection.channel.role == .device
            ? ScreenFileSender { [connection] payload in try await connection.send(.file, payload) } : nil
        #if os(macOS)
        pulls = connection.channel.supportsFilePull && connection.channel.role == .device
            ? ScreenFilePullReceiver { [connection] payload in try await connection.send(.file, payload) } : nil
        #endif
        (notices, noticeSink) = AsyncStream.makeStream(of: ScreenNotice.self, bufferingPolicy: .bufferingOldest(64))
        (cursorShapes, cursorSink) = AsyncStream.makeStream(of: ScreenCursorShape.self, bufferingPolicy: .bufferingNewest(1))
        let (stream, inputs) = AsyncStream.makeStream(of: Outgoing.self, bufferingPolicy: .bufferingOldest(512))
        self.inputs = inputs
        // One sender, so input reaches the Mac in the order the person made it.
        Task { [connection, inputs, pendingMoves] in
            let returningToRelay: @Sendable (Bool) -> Void = { changing in
                pendingMoves.withLock {
                    $0.returningToRelay = changing
                    if changing { $0.interrupted() }
                }
            }
            for await event in stream {
                do {
                    switch event {
                    case .move(let slot):
                        let move = pendingMoves.withLock { state -> InputEvent? in
                            if state.open == slot { state.open = nil }
                            return state.moves.removeValue(forKey: slot)
                        }
                        if let move { try await connection.sendInput(move, returningToRelay: returningToRelay) }
                    case let .input(event, generation):
                        guard pendingMoves.withLock({ $0.generation == generation }) else { continue }
                        if case .textAndReturn = event, connection.version < 4 { throw ChannelError.notNegotiated }
                        try await connection.sendInput(event, returningToRelay: returningToRelay)
                    case .control(let message): try await connection.send(message)
                    }
                } catch { inputs.finish(); connection.close(); return }
            }
        }
    }

    /// `signer` should already carry this connection's Face ID approval (`FaceIDApprovedSigner`). A phone keeps the
    /// default `peerClass`, which offers version 4 and no more (SR-36); a Mac controller passes `.controller`.
    public static func connect(to endpoint: NWEndpoint, mac: PinnedMac, signer: TranscriptSigner,
                               peerClass: ScreenPeerClass = .phone) async throws -> ScreenViewer {
        ScreenViewer(connection: try await ScreenClient.connect(
            to: endpoint, handshake: DeviceHandshake(mac: mac, devicePublicKey: signer.publicKey, peerClass: peerClass),
            signer: signer))
    }

    public static func connect(over transport: any ScreenFrameTransport, mac: PinnedMac,
                               signer: any TranscriptSigner, peerClass: ScreenPeerClass = .phone) async throws -> ScreenViewer {
        ScreenViewer(connection: try await ScreenTransportHandshake.connect(
            over: transport, handshake: DeviceHandshake(mac: mac, devicePublicKey: signer.publicKey, peerClass: peerClass),
            signer: signer))
    }

    /// Why the Mac ended the session, once `pictures()` finished because it did: idle, time limit, ended at the Mac and
    /// so on. Nil while the session runs, when the phone left, or when the Mac named no reason this version knows.
    public var endReason: SessionEndReason? { ended.withLock { $0 } }

    private static func deliver(_ notice: ScreenNotice, to sink: AsyncStream<ScreenNotice>.Continuation, version: UInt16) throws {
        let result = sink.yield(notice)
        // Version 4 keeps its existing behavior and wire; v5 state must never silently lose a hold/hand-back transition.
        guard version >= 5 else { return }
        switch result {
        case .enqueued: return
        case .dropped: throw ScreenViewerNoticeError.overflow
        case .terminated: throw ScreenViewerNoticeError.consumerEnded
        @unknown default: throw ScreenViewerNoticeError.consumerEnded
        }
    }

    /// Pictures in arrival order until the Mac closes the session. One consumer; a malformed frame ends the session.
    /// Notices that arrive meanwhile go to `notices`.
    public func pictures(firstFrameTimeout: Duration = .seconds(20)) -> AsyncThrowingStream<ScreenPicture, Error> {
        pictures(firstFrameTimeout: firstFrameTimeout, sleep: { try await Task.sleep(for: $0) })
    }

    /// The injected sleeper is for software checks. The deadline captures this connection, never a replacement viewer.
    func pictures(firstFrameTimeout: Duration, sleep: @escaping @Sendable (Duration) async throws -> Void) -> AsyncThrowingStream<ScreenPicture, Error> {
        AsyncThrowingStream { continuation in
            let opening = OSAllocatedUnfairLock(initialState: FirstPictureDeadline())
            @Sendable func arm(_ locked: Bool?) {
                let next = opening.withLock { value -> (Int, Duration, Task<Void, Never>?)? in
                    switch (value.state, locked) {
                    case (.waiting, nil): break
                    case (.waiting, true?) where !value.usedLockGrace:
                        value.state = .locked
                        value.usedLockGrace = true
                    case (.locked, false?): value.state = .waiting
                    default: return nil
                    }
                    value.generation += 1
                    return (value.generation, value.state == .locked ? .seconds(180) : firstFrameTimeout, value.timer)
                }
                guard let (generation, duration, previous) = next else { return }
                previous?.cancel()
                let timeout = Task { [connection, inputs] in
                    do { try await sleep(duration) } catch { return }
                    guard !Task.isCancelled, opening.withLock({ value in
                        guard value.generation == generation, value.state == .waiting || value.state == .locked else { return false }
                        value.state = .expired
                        return true
                    }) else { return }
                    inputs.finish(); connection.close()
                    continuation.finish(throwing: TransportError.timedOut)
                }
                opening.withLock { value in
                    if value.generation == generation, value.state == .waiting || value.state == .locked {
                        value.timer = timeout
                    } else { timeout.cancel() }
                }
            }
            @Sendable func endOpening() {
                let timer = opening.withLock { value in
                    value.state = .ended
                    defer { value.timer = nil }
                    return value.timer
                }
                timer?.cancel()
            }
            arm(nil)
            #if os(macOS)
            let pulls = self.pulls
            #endif
            let link = self.link, probes = measuresLatency
            // Round-trip probes, only on a channel both ends agreed to them on: behind whatever input is queued, like the
            // person's next key. A probe the full queue does not take is not waited for; the session goes on.
            let probing: Task<Void, Never>? = probes ? Task { [inputs, probeInterval] in
                while true {
                    do { try await Task.sleep(for: probeInterval) } catch { return }
                    guard let id = link.withLock({ $0.probe(at: .now) }) else { continue }
                    switch inputs.yield(.control(.latencyProbe(id: id))) {
                    case .enqueued: continue
                    case .dropped: link.withLock { $0.forget(id) }
                    case .terminated: return
                    @unknown default: return
                    }
                }
            } : nil
            let task = Task { [connection, ended, noticeSink, inputs, files, cursorSink] in
                var builder = VideoSampleBuilder()
                var waitingForKeyframe = false
                var requestedQuality: ScreenVideoQuality?
                var udpUpgradeAfter: ContinuousClock.Instant?
                defer {
                    endOpening()
                    probing?.cancel()
                    inputs.finish(); noticeSink.finish(); cursorSink.finish()
                    if let files { Task { await files.replies.finish() } }
                    #if os(macOS)
                    // Whatever is still arriving from the Mac is thrown away with the session.
                    if let pulls { Task { await pulls.sessionEnded() } }
                    #endif
                }
                do {
                    receiving: while true {
                        let record = try await connection.receiveWithVideoRoute()
                        switch record.type {
                        case .close:
                            ended.withLock { $0 = SessionEndReason(closePayload: record.payload, version: connection.version) }
                            break receiving
                        case .control:
                            // Only what the Mac sends, and only what this session's version carries: the Mac never
                            // sends anything else, so anything else ends the session.
                            let message = try ControlMessage(decoding: record.payload, version: connection.version)
                            guard message.sender == .mac else { throw ScreenControlWireError.malformed }
                            if case .latencyEcho(let id) = message {
                                // Only on a channel that agreed to probes; it is no notice and changes nothing else.
                                guard probes else { throw ScreenControlWireError.malformed }
                                link.withLock { _ = $0.echo(id, at: .now) }
                                continue receiving
                            }
                            let notice: ScreenNotice
                            switch message {
                            case .remoteInputPaused: notice = .remoteInputPaused
                            case .remoteInputResumed: notice = .remoteInputResumed
                            case .macLocked: arm(true); notice = .macLocked
                            case .macUnlocked: arm(false); notice = .macUnlocked
                            case let .displays(count, current): notice = .displays(count: count, current: current)
                            case let .keyboardState(id, state, result): notice = .keyboardState(id: id, state, result)
                            case let .spaceResult(action, result): notice = .spaceResult(action, result)
                            case .spaceChanged: notice = .spaceChanged
                            case .videoQuality(let quality):
                                if quality == firstPictureVideoQuality, quality == requestedQuality {
                                    udpUpgradeAfter = .now + .seconds(1)
                                }
                                notice = .videoQuality(quality)
                            case .inputAvailability(let reason): notice = .inputAvailability(reason)
                            case .pointerPosition(let position): notice = .pointerPosition(position)
                            case let .textAndReturnResult(id, result): notice = .textAndReturnResult(id: id, result)
                            case let .sessionLimits(grant, limits): notice = .sessionLimits(grant: grant, limits: limits)
                            case .addressHint(let routes): notice = .addressHint(routes)
                            case .inputHeldAtMac(let held): notice = .inputHeldAtMac(held)
                            default: throw ScreenControlWireError.malformed
                            }
                            try Self.deliver(notice, to: noticeSink, version: connection.version)
                        case .video:
                            let frame = try VideoFrame(decoding: record.payload)
                            do {
                                let picture = try builder.picture(for: frame)
                                guard opening.withLock({ value in
                                    guard value.state == .waiting || value.state == .locked || value.state == .received else { return false }
                                    value.state = .received
                                    value.timer?.cancel()
                                    value.timer = nil
                                    return true
                                }) else { throw TransportError.timedOut }
                                link.withLock { $0.picture(at: .now, direct: record.directVideo) }
                                continuation.yield(picture)
                                waitingForKeyframe = false
                                // Only a usable picture confirms that capture is ready and which route is carrying it.
                                if connection.version >= ControlMessage.setVideoQuality(.balanced).minimumVersion,
                                   let relayQuality = firstPictureVideoQuality {
                                    let quality: ScreenVideoQuality = record.directVideo ? .sharp : relayQuality
                                    let now = ContinuousClock.now
                                    // Leave a token available for an immediate TCP fallback. Existing hosts allow a burst of
                                    // two quality requests and refill one token per second.
                                    let canUpgrade = requestedQuality == nil || (udpUpgradeAfter.map { now >= $0 } ?? false)
                                    if requestedQuality != quality && (!record.directVideo || canUpgrade) {
                                        try self.desktopControl(.setVideoQuality(quality))
                                        requestedQuality = quality
                                    }
                                }
                            } catch VideoError.needKeyframe {
                                // Ask once; delta frames until the keyframe are useless anyway.
                                if !waitingForKeyframe { try await connection.send(ControlMessage.requestKeyframe) }
                                waitingForKeyframe = true
                            }
                        case .file:
                            // Only the Screen's answers, and only on a channel that offered files (SecureChannel refuses
                            // the record otherwise); anything else ends the session, as a control message would.
                            let message = try ScreenFileMessage(decoding: record.payload)
                            guard message.sender == .mac else { throw ScreenControlWireError.malformed }
                            if message.isPull {
                                // 가져오기 only on a channel both ends agreed to it on; only the outstanding request of
                                // this session writes anything (ScreenFilePullReceiver).
                                #if os(macOS)
                                guard let pulls else { throw ScreenControlWireError.malformed }
                                for reply in await pulls.receive(message) { try await connection.send(.file, reply.encoded) }
                                #else
                                throw ScreenControlWireError.malformed
                                #endif
                            } else {
                                guard let files else { throw ScreenControlWireError.malformed }
                                await files.replies.deliver(message)
                            }
                        case .cursor:
                            // Only on a channel that offered shapes (SecureChannel refuses the record otherwise); a shape
                            // that does not decode ends the session, as a control message would.
                            cursorSink.yield(try ScreenCursorShape(decoding: record.payload))
                        default: continue
                        }
                    }
                    continuation.finish()
                } catch {
                    // The first refusal ends the session for good, as the channel does for a refused record.
                    connection.close()
                    continuation.finish(throwing: opening.withLock { $0.state == .expired } ? TransportError.timedOut : error)
                }
            }
            continuation.onTermination = { [connection, inputs] _ in
                endOpening(); task.cancel(); probing?.cancel()
                inputs.finish(); connection.close()
            }
        }
    }

    /// Queues one input event; it is sent after every event queued before it. Safe to call from the main thread.
    public func input(_ event: InputEvent) {
        let outgoing = pendingMoves.withLock { state -> Outgoing? in
            if state.returningToRelay || !state.suppressed.isEmpty {
                state.suppressed.note(event)
                return nil
            }
            if connection.channel.supportsDirectInput { state.held.note(event) }
            guard case .pointerMove = event else {
                state.open = nil
                return .input(event, generation: state.generation)
            }
            if let open = state.open { state.moves[open] = event; return nil }
            let slot = state.next; state.next &+= 1; state.moves[slot] = event; state.open = slot
            return .move(slot)
        }
        if let outgoing { enqueue(outgoing) }
    }

    /// Version-3 controls share the input sender, so a language switch cannot overtake its preceding key release.
    public func desktopControl(_ message: ControlMessage) throws {
        guard message.minimumVersion == 3, message.sender == .device, connection.version >= 3 else { throw ChannelError.notNegotiated }
        _ = try ControlMessage(decoding: message.encoded, version: connection.version)
        pendingMoves.withLock { $0.open = nil }; enqueue(.control(message))
    }

    private func enqueue(_ item: Outgoing) {
        if case .dropped = inputs.yield(item) {
            // Losing a release or language command would corrupt input ordering. End rather than silently drop it.
            inputs.finish(); connection.close()
        }
    }

    /// Both ends agreed to round-trip probes: while `pictures()` runs this Viewer sends one every `ScreenLinkProbe.interval`.
    public var measuresLatency: Bool { connection.channel.supportsLatencyProbe && connection.channel.role == .device }

    /// The link as the session window shows it (ScreenLinkQuality.swift): round trip, how long B has not answered, the last
    /// picture's age and route. Reading it sends nothing.
    public func linkQuality(at now: ContinuousClock.Instant = .now) -> ScreenLinkSnapshot {
        let measures = measuresLatency
        var snapshot = link.withLock { $0.snapshot(at: now, measures: measures) }
        snapshot.inputRoute = switch connection.directInputStage {
        case .idle: .waiting
        case .beginning: .awaitingAcceptance
        case .active: .direct
        case .refused: .relayRefused
        case .ending: .returningToRelay
        case .restored: .relayRestored
        case .retired: .relay
        }
        if pendingMoves.withLock({ $0.returningToRelay }) { snapshot.inputRoute = .returningToRelay }
        snapshot.directInputRoundTrip = connection.directInputRoundTrip
        return snapshot
    }

    /// For when the display layer failed and needs to start again from a keyframe.
    public func requestKeyframe() async throws { try await connection.send(ControlMessage.requestKeyframe) }

    /// The version the key exchange settled on. A version-1 Mac tells nothing of its lock state or displays and takes
    /// none of the requests below.
    public var protocolVersion: UInt16 { connection.version }

    /// Whether the Mac takes display, cursor and turn-off requests and tells its lock state (version 2).
    public var macHasSessionControls: Bool { connection.version >= 2 }

    /// Asks the Mac for its next display; `notices` then names the one shown. Throws `ChannelError.notNegotiated` with a
    /// version-1 Mac, before sending anything.
    public func nextDisplay() async throws { try await connection.send(ControlMessage.nextDisplay) }

    /// Asks the Mac for display `index`, from 0 (version 2).
    public func selectDisplay(_ index: Int) async throws { try await connection.send(ControlMessage.selectDisplay(index)) }

    /// Leaves the Mac's cursor out of the picture, or puts it back: in trackpad mode the phone draws its own. Does
    /// nothing with a version-1 Mac, whose picture keeps its cursor.
    public func setMacCursorHidden(_ hidden: Bool) async throws {
        guard macHasSessionControls else { return }
        try await connection.send(hidden ? ControlMessage.hideCursor : .showCursor)
    }

    /// Turns screen control off at the Mac, as its menu's 「끄기」 does; the Mac then ends this session with
    /// `SessionEndReason.turnedOffFromDevice`. `approval` is a Face ID approval asked for this, used once: a second
    /// call with it throws `HandshakeError.alreadyUsed`. With a version-1 Mac it throws `ChannelError.notNegotiated`
    /// before using the approval or sending anything.
    public func turnOffScreenControl(approval: BiometricApproval) async throws {
        guard macHasSessionControls else { throw ChannelError.notNegotiated }
        guard approval.claim() else { throw HandshakeError.alreadyUsed }
        try await connection.send(ControlMessage.turnOff)
    }

    /// Asks a version-5 Mac to remove this controller's registration (DESIGN 6.6); the Mac then ends the session with
    /// `revoked`. Sent once per session whatever happens: a request whose outcome is unknown is never sent again (SR-31).
    /// Throws `ChannelError.notNegotiated` below version 5, before sending anything.
    public func unenrollSelf() async throws {
        guard connection.version >= 5 else { throw ChannelError.notNegotiated }
        guard unenrolled.claim() else { throw HandshakeError.alreadyUsed }
        try await connection.send(ControlMessage.unenrollSelf)
    }

    /// The Mac saves files this Viewer sends: both ends offered them, and this is a desktop session. The Mac still refuses
    /// them while the session may only watch or the person there holds its input.
    public var acceptsFiles: Bool { files != nil }

    /// The Mac sends its pointer's shape (`cursorShapes`), so this Viewer may draw the pointer itself and ask the Mac to
    /// leave it out of the picture (`setMacCursorHidden`).
    public var drawsMacCursor: Bool { connection.channel.supportsCursorShapes && connection.channel.role == .device }

    /// Sends files one after another (ScreenFileSender). Nil when the Mac takes no files or a batch is already going.
    public func sendFiles(_ urls: [URL], progress: @escaping @Sendable (ScreenFileProgress) -> Void) async -> [ScreenFileSendResult]? {
        guard let files else { return nil }
        return await files.send(urls, progress: progress)
    }

    /// Asks the Mac to open a file it saved this session (`open`), or show this session's files in Finder. Nil when the Mac
    /// takes no files or a batch is sending; success says whether the file itself opened.
    public func showFiles(_ id: UInt32, open: Bool) async -> Result<Bool, ScreenFileShowFailure>? {
        guard let files else { return nil }
        return await files.show(id, open: open)
    }

    #if os(macOS)
    /// The Mac lets the person there pick files to send back here (가져오기): both ends agreed to it, beside files, and this
    /// is a desktop session. The Mac still refuses while the session may only watch or the person there paused remote input.
    public var pullsFiles: Bool { pulls != nil }

    /// Asks the Mac to show its open panel, and saves what the person picks there into `folder`. Returns once the request
    /// is over; nil when the Mac sends no files or a request is already outstanding.
    public func pullFiles(into folder: URL, progress: @escaping @Sendable (ScreenFilePullProgress) -> Void) async -> ScreenFilePullResult? {
        guard let pulls else { return nil }
        return await pulls.pull(into: folder, progress: progress)
    }

    /// Stops the outstanding request: what is arriving is thrown away and the Mac is told.
    public func cancelPull() async {
        await pulls?.cancel()
    }
    #endif

    public func close() async {
        inputs.finish()
        noticeSink.finish()
        if let files { await files.replies.finish() }
        #if os(macOS)
        if let pulls { await pulls.sessionEnded() }
        #endif
        try? await connection.send(.close, Data())
        connection.close()
    }
}

/// Face ID for one action inside a session, biometrics only (DESIGN 「Face ID 실패 시」): a failed Face ID does not fall
/// back to the passcode. The Mac cannot see the prompt; it trusts the session, whose key exchange already needed Face ID.
/// This makes the phone ask again before an action that cannot be undone from the phone, and the approval works once.
public final class BiometricApproval: Sendable {
    private let used = Once()

    /// Hardware-specific wording; this lookup never displays an authentication prompt.
    public static let methodName: String = {
        let context = LAContext()
        _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        return name(for: context.biometryType)
    }()

    static func name(for type: LABiometryType) -> String {
        switch type {
        case .touchID: "Touch ID"
        case .faceID: "Face ID"
        default: "생체 인증"
        }
    }

    /// Checks make one without the prompt; only `request` should elsewhere.
    init() {}

    public static func request(reason: String, authentication: ScreenDeviceAuthentication = .biometricsOnly) async throws -> BiometricApproval {
        let context: LAContext
        if authentication == .biometricsOnly {
            context = try await biometricContext(reason: reason)
        } else {
            context = LAContext()
            do {
                guard try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) else {
                    throw LAError(.authenticationFailed)
                }
            } catch {
                context.invalidate()
                throw error
            }
        }
        context.invalidate()
        return BiometricApproval()
    }

    /// Apple's lockout recovery policy may ask for the device passcode. It only re-enables biometry:
    /// this context never touches a device key and returns no approval or signer. Discard it even on success;
    /// a later Mac connection must create its own context and satisfy the protected key's biometric ACL.
    public static func recoverLockout(reason: String) async throws {
        try await recoverLockout(authenticateOwner: {
            let context = LAContext()
            defer { context.invalidate() }
            return try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
        }, verifyBiometry: {
            // Owner authentication can succeed while the OS still refuses biometry. Check a fresh context,
            // after discarding the passcode context, before telling the person the lockout was recovered.
            let context = LAContext()
            defer { context.invalidate() }
            var error: NSError?
            guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
                throw error ?? LAError(.biometryNotAvailable) as NSError
            }
        })
    }

    static func recoverLockout(authenticateOwner: @Sendable () async throws -> Bool,
                               verifyBiometry: @Sendable () throws -> Void) async throws {
        guard try await authenticateOwner() else {
            throw LAError(.authenticationFailed)
        }
        try verifyBiometry()
    }

    /// True the first time only.
    func claim() -> Bool { used.claim() }

    /// A context Face ID (or Touch ID) has just approved, with no passcode fallback.
    static func biometricContext(reason: String) async throws -> LAContext {
        let context = LAContext()
        context.localizedFallbackTitle = ""
        _ = try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)
        return context
    }
}

/// The phone's device key, approved by Face ID for one connection (SR-12). Approve *before* connecting, so the Mac's
/// five-second deadline covers the network and the cryptography, not the person. The approval signs that
/// connection's transcript once and is then invalidated; the next connection asks again.
public enum ScreenDeviceAuthentication: String, Codable, Sendable {
    case biometricsOnly
    case deviceOwner

    var accessFlags: SecAccessControlCreateFlags {
        switch self {
        case .biometricsOnly: [.privateKeyUsage, .biometryCurrentSet]
        case .deviceOwner: [.privateKeyUsage, .userPresence]
        }
    }
}

public final class FaceIDApprovedSigner: TranscriptSigner, @unchecked Sendable {
    public let publicKey: P256.Signing.PublicKey
    private let key: SecureEnclave.P256.Signing.PrivateKey
    private let context: LAContext
    private let used = Once()
    /// False for a signer drawn from a `FaceIDApprovalWindow`: the window owns the context and ends it, not this signer.
    private let ownsContext: Bool

    init(dataRepresentation: Data, context: LAContext) throws {
        self.context = context
        ownsContext = true
        key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: dataRepresentation, authenticationContext: context)
        publicKey = key.publicKey
    }

    /// Another one-use signer on `held`'s already opened key reference and its approved context. The key is not reopened:
    /// reopening it with interaction off can lose the authorization the Face ID prompt gave (see `approve`).
    fileprivate init(sharing held: FaceIDApprovedSigner) {
        context = held.context
        ownsContext = false
        key = held.key
        publicKey = held.publicKey
    }

    /// The Secure Enclave key enforces its registration-time authentication choice. Existing keys remain biometric-only.
    ///
    /// `policy`, when given, decides alone how the person proves it: that policy is evaluated first, with no fallback button,
    /// and the key is then opened on that context with interaction turned off, so the key cannot ask again in its own way.
    /// The phone passes `.deviceOwnerAuthenticationWithBiometrics` for a key registered with `.deviceOwner` (`userPresence`,
    /// passcode allowed) so it still opens with biometrics only, and `.deviceOwnerAuthentication` only while the person has
    /// turned on 「기기 암호도 허용」 (AgentsToZCore `PhoneUnlockPolicy.keyPolicy`). Nil keeps the key's own prompt.
    public static func approve(dataRepresentation: Data, reason: String,
                               authentication: ScreenDeviceAuthentication = .biometricsOnly,
                               policy: LAPolicy? = nil, window: FaceIDApprovalWindow? = nil) async throws -> FaceIDApprovedSigner {
        // One Face ID for one Mac's connections, briefly (owner decision 2026-12-19): a biometric approval of this same key
        // still in the window signs without a prompt, after a local probe shows the key still opens on it.
        if let window {
            if let held = window.held(for: dataRepresentation) {
                let reused = Task.detached { () throws -> FaceIDApprovedSigner in
                    let signer = FaceIDApprovedSigner(sharing: held)
                    _ = try signer.key.signature(for: FaceIDApprovedSigner.approvalProbe())
                    return signer
                }
                if let signer = try? await reused.value { try Task.checkCancellation(); return signer }
                window.close()
            }
            try Task.checkCancellation()
            // Only a biometric approval opens the window: the policy given, or a key whose own prompt is biometric-only.
            guard policy == .deviceOwnerAuthenticationWithBiometrics || (policy == nil && authentication == .biometricsOnly) else {
                return try await approve(dataRepresentation: dataRepresentation, reason: reason, authentication: authentication, policy: policy)
            }
            let held = try await approve(dataRepresentation: dataRepresentation, reason: reason, authentication: authentication, policy: policy)
            window.keep(held, for: dataRepresentation)
            return FaceIDApprovedSigner(sharing: held)
        }
        // Authorize the actual protected key, not just a generic LA policy. The key ACL remains authoritative.
        // The same key reference/context is retained for the one transcript signature;
        // reopening the key after disabling interaction can lose the authorization obtained by a policy prompt.
        // Run this blocking Secure Enclave operation away from the UI executor. The probe is local and domain
        // separated: it is never sent to a Mac and cannot serve as a handshake signature.
        let state = SigningApprovalContext(reason: reason, hidesPasscodeFallback: hidesPasscodeFallback(authentication: authentication, policy: policy))
        let task = Task.detached {
            do {
                try Task.checkCancellation()
                if let policy {
                    _ = try await state.context.evaluatePolicy(policy, localizedReason: reason)
                    try Task.checkCancellation()
                    // Only the evaluated policy may stand for the person: the key opens on it or not at all.
                    state.context.interactionNotAllowed = true
                }
                let signer = try FaceIDApprovedSigner(dataRepresentation: dataRepresentation, context: state.context)
                _ = try signer.key.signature(for: FaceIDApprovedSigner.approvalProbe())
                try Task.checkCancellation()
                // No second prompt during the bounded handshake; a new connection always gets a fresh context.
                state.context.interactionNotAllowed = true
                return signer
            } catch {
                state.context.invalidate()
                throw error
            }
        }
        return try await withTaskCancellationHandler {
            let signer = try await task.value
            try Task.checkCancellation()
            return signer
        } onCancel: {
            task.cancel()
            state.context.invalidate()
        }
    }

    /// A local, domain-separated probe: never sent to a Mac, so it cannot serve as a handshake signature.
    private static func approvalProbe() -> Data {
        Data("agentstoz.screen-control.key-approval/v1\n".utf8) + SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
    }

    /// Whether the prompt hides iOS's 「암호 입력」 button. A given policy decides alone: hidden for every policy except
    /// `.deviceOwnerAuthentication`, which the phone passes only for a `userPresence` key while the person has turned on
    /// 「기기 암호도 허용」 (AgentsToZCore `PhoneUnlockPolicy.keyPolicy`). Without a policy the key's own mode decides.
    static func hidesPasscodeFallback(authentication: ScreenDeviceAuthentication, policy: LAPolicy?) -> Bool {
        if let policy { return policy != .deviceOwnerAuthentication }
        return authentication == .biometricsOnly
    }

    private final class SigningApprovalContext: @unchecked Sendable {
        let context = LAContext()
        init(reason: String, hidesPasscodeFallback: Bool) {
            context.localizedReason = reason
            if hidesPasscodeFallback { context.localizedFallbackTitle = "" }
        }
    }

    #if os(macOS)
    /// One ceremony for a reviewed local receipt plus a single ordinary phone invite. Each consumer receives only
    /// its own proof. The authenticated signer remains private to this call.
    public static func approveLocalSetupWithPhone(dataRepresentation: Data, body: CommunityLocalConsent.Body,
        phoneInvite: CommunityAccessRequest, authorization: CommunityAuthorization)
        async throws -> (receipt: CommunityLocalConsent.Envelope, invite: ScreenCommunityEnvelope) {
        let clock = ContinuousClock.now
        let prepared = try CommunityLocalSetupProofs(body: body, phoneInvite: phoneInvite,
            authorization: authorization, now: Int64(Date().timeIntervalSince1970 * 1000))
        let signer = try await approve(dataRepresentation: dataRepresentation,
            reason: "선택한 이 Mac 설정과 휴대폰 한 대의 연결 QR을 함께 승인합니다")
        defer { signer.context.invalidate() }
        try Task.checkCancellation()
        guard ContinuousClock.now - clock < .seconds(45), authorization.isCurrent(),
              ScreenCommunityRequest.base64(signer.publicKey.x963Representation) == authorization.body.biometricPublicKey,
              signer.used.claim() else { throw ScreenCommunityError.expired }
        let receiptSignature = try signer.key.signature(for: CommunityLocalConsent.signingBytes(prepared.localPayload))
        let inviteSignature = try signer.key.signature(for: CommunityLocalSetupProofs.inviteDomain + prepared.phoneInvite.bytes)
        try Task.checkCancellation()
        return (
            CommunityLocalConsent.Envelope(payload: ScreenCommunityRequest.base64(prepared.localPayload),
                signature: ScreenCommunityRequest.base64(receiptSignature.rawRepresentation)),
            ScreenCommunityEnvelope(payload: ScreenCommunityRequest.base64(prepared.phoneInvite.bytes),
                signature: ScreenCommunityRequest.base64(inviteSignature.rawRepresentation))
        )
    }
    #endif

    public func signature(for data: Data) async throws -> P256.Signing.ECDSASignature {
        guard used.claim() else { throw HandshakeError.alreadyUsed }
        defer { if ownsContext { context.invalidate() } }
        return try key.signature(for: data)
    }

    deinit { if ownsContext { context.invalidate() } }

    /// The device key is created at registration and remains on this device. Biometric-only keys are bound to the
    /// current enrollment; owner-authentication keys additionally allow the device passcode.
    public static func createDeviceKey(authentication: ScreenDeviceAuthentication = .biometricsOnly) throws -> Data {
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                           authentication.accessFlags, &error) else {
            throw error.map { $0.takeRetainedValue() as Error } ?? HandshakeError.malformed
        }
        return try SecureEnclave.P256.Signing.PrivateKey(accessControl: access).dataRepresentation
    }
}

/// One Face ID for one Mac's connections, for five minutes (owner decision 2026-12-19, real iPhone 13 Pro Max QA: opening
/// the Workroom and then 「화면 보기」 of the same Mac asked Face ID twice within a minute). It holds one biometric approval of
/// one device key — the opened key and its LAContext — and hands out one-use signers on it.
///
/// Bounds: five minutes from the Face ID (using it does not extend it); the same device key only (each Mac registration has
/// its own); a biometric approval only (never a passcode); and on iOS it ends the moment the app enters the background or the
/// phone locks, so the threat model's 「잠금 풀린 폰을 잠깐 쥔 사람」 still meets Face ID after any of those. A failed reuse ends it
/// and the person is asked again. Callers opt in; without a window every connection asks, as before.
public final class FaceIDApprovalWindow: @unchecked Sendable {
    public static let lifetime: Duration = .seconds(300)
    /// The app's one window. On iOS it closes itself on background entry and on the protected-data lock.
    public static let shared: FaceIDApprovalWindow = {
        let window = FaceIDApprovalWindow()
        #if os(iOS)
        let center = NotificationCenter.default
        for name in [UIApplication.didEnterBackgroundNotification, UIApplication.protectedDataWillBecomeUnavailableNotification] {
            window.observers.append(center.addObserver(forName: name, object: nil, queue: nil) { [weak window] _ in window?.close() })
        }
        #endif
        return window
    }()

    private let lock = NSLock()
    private let now: @Sendable () -> ContinuousClock.Instant
    private var entry: (key: Data, signer: FaceIDApprovedSigner, until: ContinuousClock.Instant)?
    private var observers: [NSObjectProtocol] = []

    public init(now: @escaping @Sendable () -> ContinuousClock.Instant = { .now }) { self.now = now }

    /// Whether an approval is held (for wording only; reuse is decided in `approve`).
    public var isOpen: Bool { locked { entry.map { now() < $0.until } ?? false } }

    func keep(_ signer: FaceIDApprovedSigner, for key: Data) {
        let until = now() + Self.lifetime
        let old = locked { () -> FaceIDApprovedSigner? in let old = entry?.signer; entry = (key, signer, until); return old }
        _ = old // released outside the lock: its deinit ends that approval's context
    }

    func held(for key: Data) -> FaceIDApprovedSigner? {
        let (held, expired) = locked { () -> (FaceIDApprovedSigner?, FaceIDApprovedSigner?) in
            guard let current = entry else { return (nil, nil) }
            guard now() < current.until else { entry = nil; return (nil, current.signer) }
            return (current.key == key ? current.signer : nil, nil)
        }
        _ = expired
        return held
    }

    /// Ends the window now: the next connection asks Face ID.
    public func close() {
        let old = locked { () -> FaceIDApprovedSigner? in let old = entry?.signer; entry = nil; return old }
        _ = old
    }

    private func locked<T>(_ body: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return body() }
}
