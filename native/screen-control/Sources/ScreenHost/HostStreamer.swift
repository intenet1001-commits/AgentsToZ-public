#if os(macOS)
import Foundation
import os
import ScreenControlCore

/// Streams the Mac's displays into one authenticated session and, given `input`, takes the phone's input. Capture starts
/// here, only after the key exchange (DESIGN 「4) 네트워크」), on the main display, and stops when the session ends. The
/// session keeps to `limits`, and `localInput` lets the person at the Mac take over (VideoPump). A version-2 phone may
/// also choose the display, hide the Mac's cursor in the picture, hear the lock state and turn screen control off.
public final class HostStreamer: Sendable {
    private let pump: VideoPump
    let input: InputReceiver?
    private let capture: HostCapture
    private enum CaptureState { case waiting, ready, interrupted }
    private let interruptions: AsyncStream<Void>?
    private static let log = Logger(subsystem: "com.intenet.agentstozbycs.screen", category: "capture")
    private let desktop: (any DesktopControlling)?
    private let pointerPosition: (@Sendable () -> ScreenPointerPosition?)?
    /// Whether this Mac may capture its screen, asked only after a capture failed (a preflight: it never prompts).
    private let captureAllowed: @Sendable () -> Bool
    private let lockState: @Sendable () -> Bool?
    private let wakeDisplay: @Sendable () async -> (@Sendable () -> Void)?
    private let supportsLockNotice: Bool

    /// `onDisplay` hears each display the session shows before its capture starts: point input at it there.
    /// `captureAllowed` tells a capture that failed because screen recording is not allowed apart from any other failure:
    /// a version-5 Viewer then hears `captureUnavailable`, an older peer `endedAtMac` as before.
    public init(connection: SecureConnection, backend: any DisplayCapturing = ScreenCaptureBackend(),
                sizing: CaptureSizing = .fitWidth(1920), framesPerSecond: Int = 30, bitRate: Int = 4_000_000,
                input: InputReceiver? = nil, onDisplay: @escaping @Sendable (CaptureDisplay) -> Void = { _ in },
                limits: SessionLimits = .standard, localInput: LocalInputProbe? = nil,
                observe: (@Sendable (CapturedPicture) -> Void)? = nil, desktop: (any DesktopControlling)? = nil,
                pointerPosition: (@Sendable () -> ScreenPointerPosition?)? = nil,
                captureAllowed: @escaping @Sendable () -> Bool = { ScreenRecordingPermission.current == .granted },
                lockState: @escaping @Sendable () -> Bool? = { ScreenLock.isLocked },
                wakeDisplay: @escaping @Sendable () async -> (@Sendable () -> Void)? = { nil }) {
        let pump = VideoPump(connection: connection, input: input, limits: limits, localInput: localInput)
        capture = HostCapture(backend: backend, pump: pump, sizing: sizing, framesPerSecond: framesPerSecond, bitRate: bitRate,
                              onDisplay: onDisplay, observe: observe)
        interruptions = (backend as? any CaptureInterruptionReporting)?.interruptions
        self.pump = pump
        self.input = input
        self.desktop = desktop
        self.pointerPosition = pointerPosition
        self.captureAllowed = captureAllowed
        self.lockState = lockState
        self.wakeDisplay = wakeDisplay
        supportsLockNotice = connection.version >= 2
    }

    public var statistics: VideoPump.Statistics { pump.statistics }

    /// Why the Mac ended the session, once it has.
    public var endReason: SessionEndReason? { pump.endReason }

    /// When the next session limit runs out, and which (VideoPump.deadline).
    public var deadline: (at: ContinuousClock.Instant, reason: SessionEndReason) { pump.deadline }

    /// Ends the session from the Mac: held keys and buttons are let go before this returns; the phone hears the
    /// reason in the returned task (VideoPump.end).
    @discardableResult
    public func end(_ reason: SessionEndReason) -> Task<Void, Never> { pump.end(reason) }

    /// `lockStates` makes the stream a version-2 phone hears the lock state from (`ScreenLock.states`); `turnOff` turns
    /// screen control off at the Mac when such a phone asks. A version-1 phone gets neither. A Mac controller's session
    /// (version 5) gets no `turnOff` (DESIGN 6.5: only the phone path may turn this Mac's screen control off), hears its
    /// `grant` and the session's limits at the start, may be told `addressHint`, and may remove its own registration
    /// with `unenrollSelf`. One granted control that only watches hears `viewOnlyReason` (DESIGN 6.5, 12절).
    public func run(lockStates: (@Sendable () -> AsyncStream<Bool>)? = nil, turnOff: (@Sendable () -> Void)? = nil,
                    grant: ScreenSessionGrant? = nil, addressHint: [ScreenPrivateNetworkRoute] = [],
                    unenrollSelf: (@Sendable () -> Void)? = nil, viewOnlyReason: ScreenInputAvailability? = nil,
                    files: (any ScreenFileReceiving)? = nil, cursorShapes: (@Sendable () -> AsyncStream<Data>)? = nil,
                    filePull: (any ScreenFilePullServing)? = nil) async throws {
        let releaseWake = input != nil && grant != .view && captureAllowed() ? await wakeDisplay() : nil
        defer { releaseWake?() }
        try Task.checkCancellation()
        let prepare: (@Sendable () async throws -> Void)?
        let state = OSAllocatedUnfairLock(initialState: CaptureState.waiting)
        let watch = interruptions.map { events in
            Task { [pump, captureAllowed] in
                for await _ in events {
                    guard !Task.isCancelled else { return }
                    state.withLock { $0 = .interrupted }
                    Self.log.notice("macOS stopped a running display capture")
                    await pump.end(captureAllowed() ? .endedAtMac : .captureUnavailable).value
                    return
                }
            }
        }
        defer { watch?.cancel() }
        if supportsLockNotice, lockState() == true, let lockStates, captureAllowed() {
            // Keep the authenticated channel open without starting a desktop capture at the login window.
            prepare = { [capture, pump, captureAllowed, lockState] in
                for await locked in lockStates() {
                    try Task.checkCancellation()
                    guard !locked, lockState() == false else { continue }
                    do { try await Self.startCapture(capture, allowed: captureAllowed, lockState: lockState) }
                    catch {
                        await pump.end(captureAllowed() ? .endedAtMac : .captureUnavailable).value
                        throw error
                    }
                    try Task.checkCancellation()
                    state.withLock { if $0 == .waiting { $0 = .ready } }
                    return
                }
                throw CancellationError()
            }
        } else {
            prepare = nil
            do { try await Self.startCapture(capture, allowed: captureAllowed, lockState: lockState) }
            catch {
                await capture.stop()
                await pump.end(captureAllowed() ? .endedAtMac : .captureUnavailable).value
                throw error
            }
            state.withLock { if $0 == .waiting { $0 = .ready } }
        }
        do {
            try await pump.run(features: SessionFeatures(lockStates: lockStates, capture: capture, turnOff: turnOff, desktop: desktop,
                                                         reportsInputAvailability: true, pointerPosition: pointerPosition,
                                                         grant: grant, addressHint: addressHint, unenrollSelf: unenrollSelf,
                                                         viewOnlyReason: viewOnlyReason, prepareCapture: prepare,
                                                         captureReady: { state.withLock { $0 == .ready } }, files: files,
                                                         cursorShapes: cursorShapes, filePull: filePull))
        } catch {
            await capture.stop()
            throw error
        }
        await capture.stop()
    }

    private static func startCapture(_ capture: HostCapture, allowed: @Sendable () -> Bool,
                                     lockState: @Sendable () -> Bool?) async throws {
        // A lid or monitor transition can briefly leave ScreenCaptureKit without a display.
        for delay: Duration in [.milliseconds(150), .milliseconds(350), .milliseconds(750)] {
            try Task.checkCancellation()
            do {
                try await capture.start()
                return
            } catch {
                guard CaptureError.displayTransition(error), allowed(), lockState() == false else { throw error }
                try await Task.sleep(for: delay)
                guard allowed(), lockState() == false else { throw error }
            }
        }
        try Task.checkCancellation()
        try await capture.start()
    }
}
#endif
