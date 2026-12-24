import CoreMedia
import CoreVideo
import Foundation
import os

#if os(macOS)

/// What the pump needs from an encoder: `VideoEncoder`, or a stand-in in checks.
protocol PictureEncoding: Sendable {
    func encode(_ image: CVPixelBuffer, at time: CMTime)
    func requestKeyframe()
}

extension VideoEncoder: PictureEncoding {}

public protocol DesktopControlling: Sendable {
    func keyboardState() async -> ScreenKeyboardState
    func keyboard(_ action: ScreenKeyboardAction) async -> (ScreenKeyboardState, ScreenControlResult)
    func navigate(_ action: ScreenSpaceAction) async -> ScreenControlResult
    func spaceChanges() async -> AsyncStream<Bool>
}

/// Where an encoder's frames go.
typealias EncoderOutput = @Sendable (Result<VideoFrame, VideoError>) -> Void

/// What a version-2 session offers beside the picture and input (DESIGN 「버전 협상」). `VideoPump.run` leaves all of it
/// out of a version-1 session: that phone hears none of it, and asking for any of it is a malformed message there.
public struct SessionFeatures: Sendable {
    /// Makes a stream of whether the Mac's screen is locked: the state now, then each change. Called only for a
    /// version-2 session, which tells the phone outside the picture; the stream ends with the session.
    public var lockStates: (@Sendable () -> AsyncStream<Bool>)?
    /// The displays the phone may choose between, and the cursor in the picture.
    public var capture: (any CaptureControl)?
    /// Lets an authenticated, locked host start the stream after macOS unlocks. Until then it drops input.
    public var prepareCapture: (@Sendable () async throws -> Void)?
    public var captureReady: @Sendable () -> Bool
    /// Turns screen control off at the Mac, as its menu's 끄기 does. The pump has already ended the session with
    /// `turnedOffFromDevice` when it calls this. Without it, the phone's request changes nothing, and so does a request
    /// read after the Mac ended the session for another reason.
    public var turnOff: (@Sendable () -> Void)?
    public var desktop: (any DesktopControlling)?
    public var reportsInputAvailability: Bool
    public var pointerPosition: (@Sendable () -> ScreenPointerPosition?)?
    /// Version 5: what the Mac controller's registration grants, told with the session's limits at the start. Without it,
    /// a session with input is told `control` and one without `view`. `view` makes the session view-only whatever input
    /// the pump was given (SR-21).
    public var grant: ScreenSessionGrant?
    /// Version 5: private IPv4 addresses the Mac answers on, told once at the start (at most four, the first of each).
    public var addressHint: [ScreenPrivateNetworkRoute]
    /// Version 5: removes the Mac controller's registration, as asked by its `unenrollSelf`. The pump has already ended
    /// the session with `revoked` when it calls this. Without it the request changes nothing.
    public var unenrollSelf: (@Sendable () -> Void)?
    /// Version 5: why a Mac controller granted control only watches, when the host gave the pump no input
    /// (`notificationsUnconfirmed`, `controlNotInThisBuild`, `permissionsRequired`; DESIGN 6.5, 12절). Told as the
    /// session's first input availability. Without it, and whenever the grant is `view`, such a session hears `viewOnly`;
    /// an older session hears `permissionsRequired` as before.
    public var viewOnlyReason: ScreenInputAvailability?
    /// Saves files a desktop Viewer sends, on a channel both ends offered them on (ScreenFileTransfer.swift). Only while the
    /// session may control and the person at this Mac does not hold its input; otherwise each offer is refused.
    public var files: (any ScreenFileReceiving)?
    /// This Mac's pointer shape now, then each change, encoded (ScreenCursorShape.swift). Read only on a channel both ends
    /// offered shapes on; the stream ends with the session.
    public var cursorShapes: (@Sendable () -> AsyncStream<Data>)?
    /// Lets a desktop Viewer ask for files back (가져오기, ScreenFilePull.swift), on a channel both ends agreed to it on.
    /// Under the same conditions as `files`, read again before each step: a pull stops when they no longer hold.
    public var filePull: (any ScreenFilePullServing)?

    public init(lockStates: (@Sendable () -> AsyncStream<Bool>)? = nil, capture: (any CaptureControl)? = nil,
                turnOff: (@Sendable () -> Void)? = nil, desktop: (any DesktopControlling)? = nil,
                reportsInputAvailability: Bool = false, pointerPosition: (@Sendable () -> ScreenPointerPosition?)? = nil,
                grant: ScreenSessionGrant? = nil, addressHint: [ScreenPrivateNetworkRoute] = [],
                unenrollSelf: (@Sendable () -> Void)? = nil, viewOnlyReason: ScreenInputAvailability? = nil,
                prepareCapture: (@Sendable () async throws -> Void)? = nil,
                captureReady: @escaping @Sendable () -> Bool = { true }, files: (any ScreenFileReceiving)? = nil,
                cursorShapes: (@Sendable () -> AsyncStream<Data>)? = nil, filePull: (any ScreenFilePullServing)? = nil) {
        self.files = files
        self.cursorShapes = cursorShapes
        self.filePull = filePull
        self.lockStates = lockStates
        self.capture = capture
        self.prepareCapture = prepareCapture
        self.captureReady = captureReady
        self.turnOff = turnOff
        self.desktop = desktop
        self.reportsInputAvailability = reportsInputAvailability
        self.pointerPosition = pointerPosition
        self.grant = grant
        self.addressHint = addressHint
        self.unenrollSelf = unenrollSelf
        self.viewOnlyReason = viewOnlyReason
    }

    /// Whether a session of `version` was granted only to watch. Then the Mac drops the controller's input and refuses its
    /// keyboard and Spaces requests in the pump itself, not only in how the host wires it (SR-21). Phones (version 4 and
    /// older) have no grant.
    func grantsViewOnly(version: UInt16) -> Bool { version >= 5 && grant == .view }

    /// What a session of `version` without input hears first: an older one `permissionsRequired`, as it always did; a
    /// version-5 controller `viewOnly` for a view grant, otherwise the host's reason when that version carries it.
    func availabilityWithoutInput(version: UInt16) -> ScreenInputAvailability {
        guard version >= 5 else { return .permissionsRequired }
        guard !grantsViewOnly(version: version), let reason = viewOnlyReason, reason != .ready, reason.minimumVersion <= version
        else { return .viewOnly }
        return reason
    }
}

/// The Mac's half of a session after the key exchange: captured pictures in, `.video` records out, the phone's
/// control and input records answered. When the network falls behind, a picture is skipped *before* encoding; an encoded frame
/// is never dropped, because later delta frames depend on it.
///
/// The pump also holds the session to its limits (`SessionLimits`), pauses remote input while someone at the Mac uses
/// it (`LocalPriority`), and ends the session on the Mac's word (`end`). However the session ends, everything the
/// phone held down is let go (SR-16).
///
/// A display change replaces the encoder (`restartEncoder`). Each encoder is a generation: pictures offered for an
/// older one are skipped and frames an older one still emits are dropped, so after a change the next frame on the wire is
/// the new encoder's first, a keyframe carrying the new size's parameter sets.
public final class VideoPump: @unchecked Sendable {
    public struct Statistics: Sendable {
        public var offered = 0
        public var skipped = 0
        public var sent = 0
        public var bytes = 0
    }

    /// Encoded frames not yet on the wire before new pictures are skipped. Pictures handed to the encoder do not
    /// count: a real-time encoder drops some without ever emitting them (measured: 1 in 12 at 3440×1440) and holds a
    /// few at large sizes, so counting them leaked the backlog until the feed stopped for good.
    static let maxBacklog = 3
    /// How long the Mac waits for its `.close` to leave before closing anyway.
    static let goodbyeTimeout: Duration = .seconds(1)

    typealias EncoderFactory = @Sendable (VideoEncoder.Settings, @escaping EncoderOutput) throws -> any PictureEncoding

    private struct Ending {
        var timer: SessionTimer
        var reason: SessionEndReason?
        var task: Task<Void, Never>?
    }

    private struct Coding {
        var statistics = Statistics()
        var backlog = 0
        var error: VideoError?
        /// The encoder in use and its generation; 0 until the first.
        var generation: UInt64 = 0
        /// The newest generation handed out, in use or still being made.
        var reserved: UInt64 = 0
        var encoder: (any PictureEncoding)?
    }

    private let connection: SecureConnection
    private let makeEncoder: EncoderFactory?
    private let input: InputReceiver?
    private let clock: SessionClock
    private let localInput: LocalInputProbe?
    private let frames: AsyncStream<VideoFrame>
    private let sink: AsyncStream<VideoFrame>.Continuation
    private let coding = OSAllocatedUnfairLock(initialState: Coding())
    private let ending: OSAllocatedUnfairLock<Ending>
    private let qualityLimiter = OSAllocatedUnfairLock(initialState: TokenBucket(perSecond: 1, burst: 2))
    /// Round-trip probes come every two seconds, at most eight unanswered (ScreenLinkProbe): an honest Viewer never runs
    /// this dry, even when eight held up in the relay arrive at once. A flood past it is read and not answered.
    private let probeLimiter = OSAllocatedUnfairLock(initialState: TokenBucket(perSecond: 4, burst: 16))

    /// Without `input`, the phone's input records are read and dropped: a view-only session, as is a version-5 session
    /// granted `view` (`SessionFeatures.grant`) whatever `input` is. `localInput` lets
    /// local input win; without it the phone's input is never paused.
    public convenience init(connection: SecureConnection, settings: VideoEncoder.Settings, input: InputReceiver? = nil,
                            limits: SessionLimits = .standard, localInput: LocalInputProbe? = nil) throws {
        self.init(connection: connection, input: input, limits: limits, localInput: localInput,
                  encoderFactory: { try VideoEncoder($0, output: $1) })
        try restartEncoder(settings)
    }

    /// For a capture that picks its display after the key exchange (`HostCapture`): pictures are skipped until the
    /// first `restartEncoder`.
    public convenience init(connection: SecureConnection, input: InputReceiver? = nil, limits: SessionLimits = .standard,
                            localInput: LocalInputProbe? = nil) {
        self.init(connection: connection, input: input, limits: limits, localInput: localInput,
                  encoderFactory: { try VideoEncoder($0, output: $1) })
    }

    /// Checks pass an encoder that drops pictures on purpose, and a clock they move by hand.
    convenience init(connection: SecureConnection, input: InputReceiver? = nil, limits: SessionLimits = .standard,
                     clock: SessionClock = .continuous, localInput: LocalInputProbe? = nil,
                     makeEncoder: (@escaping EncoderOutput) throws -> any PictureEncoding) throws {
        self.init(connection: connection, input: input, limits: limits, clock: clock, localInput: localInput, encoderFactory: nil)
        try install(makeEncoder)
    }

    /// Checks pass a factory too, to watch a display change replace the encoder.
    init(connection: SecureConnection, input: InputReceiver? = nil, limits: SessionLimits = .standard,
         clock: SessionClock = .continuous, localInput: LocalInputProbe? = nil, encoderFactory: EncoderFactory?) {
        (frames, sink) = AsyncStream.makeStream(of: VideoFrame.self)
        self.connection = connection
        makeEncoder = encoderFactory
        self.input = input
        self.clock = clock
        self.localInput = localInput
        ending = OSAllocatedUnfairLock(initialState: Ending(timer: SessionTimer(limits: limits, started: clock.now())))
    }

    public var statistics: Statistics { coding.withLock { $0.statistics } }

    /// Why the Mac ended the session, once it has.
    public var endReason: SessionEndReason? { ending.withLock { $0.reason } }

    /// When the next session limit runs out on the session's clock, and which: what the Mac's session bar counts down.
    public var deadline: (at: ContinuousClock.Instant, reason: SessionEndReason) { ending.withLock { $0.timer.deadline } }

    /// Replaces the encoder, for a new display or size, and returns its generation for `offer`. The new encoder's first
    /// frame is a keyframe with its own parameter sets; nothing the old one still emits reaches the phone.
    @discardableResult
    public func restartEncoder(_ settings: VideoEncoder.Settings) throws -> UInt64 {
        guard let makeEncoder else { throw VideoError.codec(-12902) }   // kVTParameterErr: this pump has a fixed encoder
        return try install { try makeEncoder(settings, $0) }
    }

    @discardableResult
    private func install(_ make: (@escaping EncoderOutput) throws -> any PictureEncoding) throws -> UInt64 {
        let generation = coding.withLock { state -> UInt64 in
            state.reserved += 1
            return state.reserved
        }
        let encoder = try make { [coding, sink] result in
            coding.withLock { state in
                // A frame a replaced encoder still emitted: the phone gets the new encoder's keyframe instead.
                guard state.generation == generation else { return }
                switch result {
                case .success(let frame):
                    state.backlog += 1
                    sink.yield(frame)
                case .failure(let error):
                    state.error = error
                }
            }
        }
        let replaced = coding.withLock { state -> (any PictureEncoding)? in
            // A later restart already took over; this encoder never runs.
            guard generation > state.generation else { return encoder }
            defer {
                state.generation = generation
                state.encoder = encoder
            }
            return state.encoder
        }
        // Let go here, outside the lock: a VideoToolbox session may emit its last frames while it is torn down, and those
        // take the lock to be dropped.
        withExtendedLifetime(replaced) {}
        return generation
    }

    /// Offers one captured picture. Returns false when it was skipped: the network is behind, there is no encoder yet,
    /// or the picture belongs to an older `generation` (a display the session has left).
    @discardableResult
    public func offer(_ image: CVPixelBuffer, at time: CMTime, generation: UInt64? = nil) -> Bool {
        let encoder = coding.withLock { state -> (any PictureEncoding)? in
            state.statistics.offered += 1
            guard let encoder = state.encoder, generation.map({ $0 == state.generation }) ?? true,
                  state.backlog < Self.maxBacklog else {
                state.statistics.skipped += 1
                return nil
            }
            return encoder
        }
        encoder?.encode(image, at: time)
        return encoder != nil
    }

    private func requestKeyframe() { coding.withLock { $0.encoder }?.requestKeyframe() }

    /// Ends the session from the Mac. Before returning it lets go of everything the phone holds and refuses its later
    /// input (SR-16), so it also serves when the app is about to quit. Then, in the returned task, it tells the phone
    /// why in a sealed `.close` record and closes, waiting at most `goodbyeTimeout`. Only the first reason counts;
    /// later calls return the same task. A version-1 phone hears the nearest reason its version knows.
    @discardableResult
    public func end(_ reason: SessionEndReason) -> Task<Void, Never> { begin(reason).goodbye }

    /// `end`, and whether `reason` is the one the session ended for: false when another reason came first.
    private func begin(_ reason: SessionEndReason) -> (goodbye: Task<Void, Never>, first: Bool) {
        input?.finish(at: clock.now())
        return ending.withLock { [connection] ending in
            if let task = ending.task { return (task, false) }
            ending.reason = reason
            let task = Task {
                await withTaskGroup(of: Void.self) { group in
                    group.addTask { _ = try? await connection.send(.close, reason.closePayload(version: connection.version)) }
                    group.addTask { _ = try? await Task.sleep(for: VideoPump.goodbyeTimeout) }
                    await group.next()
                    // Also fails a send the network never took, so the group can finish.
                    connection.close()
                    group.cancelAll()
                }
            }
            ending.task = task
            return (task, true)
        }
    }

    /// Sends encoded frames and answers the phone until it says goodbye, the session fails, the Mac ends it or the
    /// task is cancelled. Closes the session and releases held keys and buttons on the way out. Returns normally when
    /// the phone left or the Mac ended the session with a reason. `features` reach a version-2 phone only.
    public func run(features: SessionFeatures = SessionFeatures()) async throws {
        defer {
            sink.finish()
            input?.finish(at: clock.now())
            connection.close()
        }
        guard endReason == nil else {
            // Ended before it ran: closing now would cut off the goodbye that names the reason.
            await ending.withLock { $0.task }?.value
            return
        }
        let reportsInputAvailability = features.reportsInputAvailability
        let features = connection.version >= 2 ? features : SessionFeatures()
        // A view grant runs the session as one without input, whatever receiver the host passed (SR-21).
        let receiver = features.grantsViewOnly(version: connection.version) ? nil : input
        if receiver?.observesPhysicalInput == true { _ = receiver?.checkLocalInput(at: clock.now()) }
        // A version-5 controller is told it may only watch, and why; an older peer hears the reason it always heard.
        let initialAvailability = receiver?.availability ?? features.availabilityWithoutInput(version: connection.version)
        let initialHold = receiver?.heldAtMac == true
        if let receiver, receiver.observesPhysicalInput {
            connection.installDirectInputHost(.init(ready: { [weak self] in
                guard let self, self.endReason == nil else { return false }
                return features.captureReady() && receiver.availability == .ready && !receiver.heldAtMac
            }, input: { [weak self] payload in
                guard let self, self.endReason == nil, features.captureReady() else { return false }
                let now = self.clock.now()
                guard receiver.receiveDirect(payload, at: now) else { return false }
                self.ending.withLock { $0.timer.noteInput(at: now) }
                return true
            }, release: { [clock] in receiver.releaseHeld(at: clock.now()) }))
        }
        do {
            if connection.version >= 5 {
                let limits = ControlMessage.wireLimits(ending.withLock { $0.timer.limits })
                try await connection.send(ControlMessage.sessionLimits(grant: features.grant ?? (receiver == nil ? .view : .control),
                                                                       limits: limits))
                var hinted: [ScreenPrivateNetworkRoute] = []
                for route in features.addressHint where !hinted.contains(route) && hinted.count < ControlMessage.maxAddressHints {
                    hinted.append(route)
                }
                if !hinted.isEmpty { try await connection.send(ControlMessage.addressHint(hinted)) }
            }
            if reportsInputAvailability, connection.version >= 3 { try await connection.send(ControlMessage.inputAvailability(initialAvailability)) }
            if connection.version >= 5, initialHold { try await connection.send(ControlMessage.inputHeldAtMac(true)) }
            if connection.version >= 3, let position = features.pointerPosition?() { try await connection.send(ControlMessage.pointerPosition(position)) }
            if reportsInputAvailability, initialAvailability != .ready { try await connection.send(ControlMessage.remoteInputPaused) }
            // Each task returns true when the session is over, false when only its own part is done.
            try await withThrowingTaskGroup(of: Bool.self) { [connection, frames, coding, receiver, clock, localInput, ending] group in
                group.addTask {
                    for await frame in frames {
                        // Nothing after the goodbye. Draining rather than returning keeps the group, and with it the
                        // connection, open until the goodbye has left.
                        guard ending.withLock({ $0.reason == nil }) else { continue }
                        if await connection.prepareDirectVideoKeyframe() { self.requestKeyframe() }
                        let payload = frame.encoded()
                        let sent = try await connection.sendVideo(payload, isKeyframe: frame.isKeyframe)
                        if !sent { self.requestKeyframe() }
                        coding.withLock {
                            $0.backlog -= 1
                            if sent {
                                $0.statistics.sent += 1
                                $0.statistics.bytes += payload.count
                            }
                        }
                    }
                    return true
                }
                if connection.channel.supportsCursorShapes, let cursorShapes = features.cursorShapes {
                    group.addTask {
                        // Shapes only, never the pointer's place: input already tells the Viewer where it put it.
                        for await shape in cursorShapes() {
                            guard ending.withLock({ $0.reason == nil }) else { continue }
                            try await connection.send(.cursor, shape)
                        }
                        return false
                    }
                }
                if let prepareCapture = features.prepareCapture {
                    group.addTask {
                        try await prepareCapture()
                        if let capture = features.capture {
                            let choice = await capture.choice()
                            try await connection.send(ControlMessage.displays(count: choice.count, current: choice.current))
                        }
                        return false
                    }
                }
                group.addTask {
                    // An already-started capture announces here. A deferred capture announces after its first start.
                    if features.prepareCapture == nil, let capture = features.capture {
                        let choice = await capture.choice()
                        try await connection.send(ControlMessage.displays(count: choice.count, current: choice.current))
                    }
                    while true {
                        let record = try await connection.receive()
                        switch record.type {
                        case .close:
                            receiver?.finish(at: clock.now())
                            connection.retireDirectInputHost()
                            return true
                        case .inputPath:
                            try await connection.answerDirectInputPath(record.payload)
                        case .control:
                            let message = try ControlMessage(decoding: record.payload, version: connection.version)
                            guard message.sender == .device else { throw ScreenControlWireError.malformed }
                            if try await self.answer(message, features) { return true }
                        case .input:
                            if connection.directInputStage == .active,
                               try InputCodec.decode(record.payload, version: connection.version).permitsDirectInput {
                                throw ChannelError.malformed
                            }
                            // Input keeps the session alive even while it is paused or view-only: someone is there.
                            let now = clock.now()
                            ending.withLock { $0.timer.noteInput(at: now) }
                            if features.captureReady(), let receiver {
                                if let (id, result) = try receiver.receive(record.payload, version: connection.version, at: now) {
                                    try await connection.send(ControlMessage.textAndReturnResult(id: id, result))
                                }
                            } else if case let .textAndReturn(id, _) = try InputCodec.decode(record.payload, version: connection.version) {
                                try await connection.send(ControlMessage.textAndReturnResult(id: id, .blocked))
                            }
                        case .file:
                            let message = try ScreenFileMessage(decoding: record.payload)
                            guard message.sender == .device else { throw ScreenControlWireError.malformed }
                            // 가져오기 only on a channel both ends agreed to it on, as a tag the channel does not know.
                            if message.isPull, !connection.channel.supportsFilePull { throw ScreenControlWireError.malformed }
                            // Someone is there sending it: a long file keeps the session from going idle, like input.
                            let now = clock.now()
                            ending.withLock { $0.timer.noteInput(at: now) }
                            guard self.endReason == nil else { continue }
                            let replies: [ScreenFileMessage]
                            if message.isPull {
                                if let pulls = features.filePull {
                                    // The conditions files are received under, read again before each step of the pull.
                                    let captureReady = features.captureReady
                                    replies = await pulls.receive(message, allowed: { [receiver] in
                                        (receiver?.allowsFiles ?? false) && captureReady()
                                    }, send: { [connection] reply in try await connection.send(.file, reply.encoded) })
                                } else if case .pull(let id) = message {
                                    replies = [.pullEnded(id: id, .notAllowed)]
                                } else { replies = [] }
                            } else if let files = features.files {
                                let allowed = receiver?.allowsFiles ?? false
                                replies = await files.receive(message, allowed: allowed && features.captureReady())
                            } else if case .offer(let id, _, _) = message {
                                replies = [.refused(id: id, .notAllowed)]
                            } else { replies = [] }
                            for reply in replies { try await connection.send(.file, reply.encoded) }
                        case .video, .videoPath, .cursor: continue
                        }
                    }
                }
                group.addTask {
                    // The session limits. Returns once the Mac's goodbye is out and the session closed.
                    while true {
                        try await clock.sleep(ending.withLock { $0.timer.deadline.at })
                        let now = clock.now()
                        if let reason = ending.withLock({ $0.timer.expired(at: now) }) {
                            await self.end(reason).value
                            return true
                        }
                    }
                }
                if let receiver, localInput != nil || receiver.observesPhysicalInput {
                    group.addTask {
                        var previousAvailability = initialAvailability
                        var previousHold = initialHold
                        while true {
                            try await clock.sleep(clock.now() + receiver.localPriority.pollInterval)
                            let change = receiver.checkLocalInput(localInput, at: clock.now())
                            let availability = receiver.availability
                            if availability != .ready { connection.retireDirectInputHost() }
                            if reportsInputAvailability, connection.version >= 3, availability != previousAvailability {
                                try await connection.send(ControlMessage.inputAvailability(availability))
                                previousAvailability = availability
                            }
                            let held = receiver.heldAtMac
                            if connection.version >= 5, held != previousHold {
                                try await connection.send(ControlMessage.inputHeldAtMac(held))
                            }
                            previousHold = held
                            if change == .resumed, connection.version >= 3, let position = features.pointerPosition?() {
                                // The client receives the real position before it is allowed to resume relative input.
                                try await connection.send(ControlMessage.pointerPosition(position))
                            }
                            switch change {
                            case .paused?: try await connection.send(ControlMessage.remoteInputPaused)
                            case .resumed?: try await connection.send(ControlMessage.remoteInputResumed)
                            case nil: break
                            }
                        }
                    }
                }
                if let makeStates = features.lockStates {
                    group.addTask {
                        // Told when it changes, not each time the system repeats itself. Ends quietly with the session.
                        var told: Bool?
                        for await locked in makeStates() where locked != told {
                            if locked { connection.retireDirectInputHost() }
                            told = locked
                            try await connection.send(locked ? ControlMessage.macLocked : .macUnlocked)
                        }
                        return false
                    }
                }
                if connection.version >= 3, let desktop = features.desktop {
                    group.addTask {
                        var previous: ScreenKeyboardState?
                        while true {
                            let state = await desktop.keyboardState()
                            if state != previous {
                                try await connection.send(ControlMessage.keyboardState(id: 0, state, .observed))
                                previous = state
                            }
                            try await clock.sleep(clock.now() + .milliseconds(500))
                        }
                    }
                    group.addTask {
                        for await _ in await desktop.spaceChanges() {
                            self.requestKeyframe()
                            try await connection.send(ControlMessage.spaceChanged)
                        }
                        return false
                    }
                }
                while let over = try await group.next(), !over {}
                group.cancelAll()
            }
            await features.files?.sessionEnded()
            await features.filePull?.sessionEnded()
        } catch {
            await features.files?.sessionEnded()
            await features.filePull?.sessionEnded()
            // Ending closes the connection, which the other tasks see as an error; the session ended as the Mac meant.
            guard endReason == nil else { return }
            throw coding.withLock({ $0.error }) ?? error
        }
    }

    /// Answers one of the phone's control messages; true when that ended the session. Internal so checks can hand it a
    /// message at a chosen moment, as the receive loop does with each one it decodes.
    func answer(_ message: ControlMessage, _ features: SessionFeatures) async throws -> Bool {
        // Once the Mac's goodbye has started (it revoked the device, a limit ran out, a new connection took over), the
        // phone's requests change nothing, as its input does not (SR-16). Reading on until the goodbye closes the
        // connection keeps that goodbye from being cut off.
        guard endReason == nil else { return false }
        switch message {
        case .requestKeyframe:
            requestKeyframe()
        case .nextDisplay, .selectDisplay:
            guard features.captureReady(), let capture = features.capture else { return false }
            // These requests can be sent outside the input queue. A delayed UDP event must not hit the new display.
            connection.retireDirectInputHost()
            ending.withLock { $0.timer.noteInput(at: clock.now()) }
            let choice: DisplayChoice
            do {
                if case .selectDisplay(let index) = message {
                    choice = try await capture.select(index)
                } else {
                    choice = try await capture.selectNext()
                }
            } catch {
                // Neither the display asked for nor the one before could be captured: nothing left to show.
                await end(.endedAtMac).value
                return true
            }
            try await connection.send(ControlMessage.displays(count: choice.count, current: choice.current))
            if connection.version >= 3, let position = features.pointerPosition?() {
                try await connection.send(ControlMessage.pointerPosition(position))
            }
        case .hideCursor, .showCursor:
            // A cursor the capture could not change stays as it was; nothing else does.
            if let capture = features.capture {
                ending.withLock { $0.timer.noteInput(at: clock.now()) }
                try? await capture.setCursorVisible(message == .showCursor)
            }
        case .turnOff:
            guard let turnOff = features.turnOff else { return false }
            // The Mac may end the session for its own reason at the same moment; then that reason stands and nothing is
            // turned off.
            let (goodbye, first) = begin(.turnedOffFromDevice)
            if first { turnOff() }
            await goodbye.value
            return true
        case .unenrollSelf:
            guard let unenrollSelf = features.unenrollSelf else { return false }
            // As with turning off: a reason the Mac already gave stands, and then nothing is removed.
            let (goodbye, first) = begin(.revoked)
            if first { unenrollSelf() }
            await goodbye.value
            return true
        case let .keyboardAction(id, action):
            guard let desktop = features.desktop else { throw ScreenControlWireError.malformed }
            ending.withLock { $0.timer.noteInput(at: clock.now()) }
            // A view grant changes nothing at the Mac (SR-21): the controller hears the keyboard as it is, and why.
            let (state, result) = !features.captureReady() || features.grantsViewOnly(version: connection.version)
                ? (await desktop.keyboardState(), ScreenControlResult.blocked) : await desktop.keyboard(action)
            try await connection.send(ControlMessage.keyboardState(id: id, state, result))
        case .navigateSpace(let action):
            guard let desktop = features.desktop else { throw ScreenControlWireError.malformed }
            ending.withLock { $0.timer.noteInput(at: clock.now()) }
            guard features.captureReady(), !features.grantsViewOnly(version: connection.version) else {
                try await connection.send(ControlMessage.spaceResult(action, .blocked))
                return false
            }
            let result = await desktop.navigate(action)
            requestKeyframe()
            try await connection.send(ControlMessage.spaceResult(action, result))
        case .setVideoQuality(let quality):
            guard features.captureReady(), let capture = features.capture, qualityLimiter.withLock({ $0.admit(at: clock.now()) }) else { return false }
            ending.withLock { $0.timer.noteInput(at: clock.now()) }
            try await capture.setVideoQuality(quality)
            try await connection.send(ControlMessage.videoQuality(quality))
        case .latencyProbe(let id):
            // Only on a channel both ends agreed to probes on (ScreenLinkQuality.swift). The answer is all it does: it is
            // not activity (the idle limit runs on), needs no capture and changes nothing here.
            guard connection.channel.supportsLatencyProbe else { throw ScreenControlWireError.malformed }
            guard probeLimiter.withLock({ $0.admit(at: clock.now()) }) else { return false }
            try await connection.send(ControlMessage.latencyEcho(id: id))
        case .remoteInputPaused, .remoteInputResumed, .macLocked, .macUnlocked, .displays,
             .keyboardState, .spaceResult, .spaceChanged, .videoQuality, .inputAvailability, .pointerPosition, .textAndReturnResult,
             .sessionLimits, .addressHint, .inputHeldAtMac, .latencyEcho:
            // The Mac's own messages, sent by the phone.
            throw ScreenControlWireError.malformed
        }
        return false
    }
}
#endif
