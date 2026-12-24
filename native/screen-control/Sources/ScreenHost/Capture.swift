#if os(macOS)
import AppKit
import CoreGraphics
import CoreMedia
import Foundation
import os
@preconcurrency import ScreenCaptureKit
import ScreenControlCore

/// Screen recording permission as the system reports it. `notGranted` covers both "denied" and "never asked": the
/// preflight cannot tell them apart, so neither is ever shown as allowed (DESIGN S0-3).
public enum ScreenRecordingPermission: Sendable {
    case granted, notGranted

    public static var current: ScreenRecordingPermission { CGPreflightScreenCaptureAccess() ? .granted : .notGranted }

    /// Shows the system prompt the first time; afterwards the person enables it in System Settings.
    @discardableResult
    public static func request() -> ScreenRecordingPermission { CGRequestScreenCaptureAccess() ? .granted : .notGranted }
}

/// Remote viewer windows the picture leaves out (mac-to-mac DESIGN 「화면 루프」). This includes mixed sessions:
/// if A views B with Jump Desktop and B views A with AgentsToZ, A must not send the Jump picture back to B.
/// A matching bundle ID only removes the app's own windows from capture; it grants no input or connection access.
public enum CaptureExclusion {
    public static let viewerBundleIdentifier = "com.intenet.agentstozbycs.viewer"

    private static let jumpViewerBundleIdentifiers: Set<String> = [
        "com.p5sys.jump.mac.viewer", // Mac App Store
        "com.p5sys.jump.mac.viewer.web", // direct download
    ]

    /// The AgentsToZ viewer and its helpers, and the two Jump Desktop clients; excludes no Jump Connect host.
    public static func excludes(bundleIdentifier: String?) -> Bool {
        guard let identifier = bundleIdentifier?.lowercased() else { return false }
        return identifier == viewerBundleIdentifier || identifier.hasPrefix(viewerBundleIdentifier + ".")
            || jumpViewerBundleIdentifiers.contains(identifier)
    }

    /// Of the apps the system shares, those to leave out, in their order.
    public static func excluded<App>(_ apps: [App], bundleIdentifier: (App) -> String?) -> [App] {
        apps.filter { excludes(bundleIdentifier: bundleIdentifier($0)) }
    }

    /// The whole display without the excluded apps' windows, now and those they open later.
    static func filter(display: SCDisplay, excluding apps: [SCRunningApplication]) -> SCContentFilter {
        SCContentFilter(display: display, excludingApplications: apps, exceptingWindows: [])
    }
}

/// One display through ScreenCaptureKit, scaled to the size the phone needs (DESIGN S0-4: about half resolution).
public final class DisplayCapture: NSObject, SCStreamOutput, @unchecked Sendable {
    public struct Frame: @unchecked Sendable {
        public let image: CVPixelBuffer
        public let time: CMTime
        /// When the display showed it (mach absolute time), for latency.
        public let displayTime: UInt64
    }

    public struct Settings: Sendable {
        public var width: Int
        public var height: Int
        public var framesPerSecond = 30
        public var showsCursor = true

        public init(width: Int, height: Int) {
            // 4:2:0 needs even sizes.
            self.width = width & ~1
            self.height = height & ~1
        }
    }

    private final class StopDelegate: NSObject, SCStreamDelegate, Sendable {
        private enum Phase { case starting, running, stopped }
        private let phase = OSAllocatedUnfairLock(initialState: Phase.starting)
        private let onStop: @Sendable () -> Void

        init(onStop: @escaping @Sendable () -> Void) { self.onStop = onStop }

        func activate() -> Bool {
            phase.withLock {
                guard $0 == .starting else { return false }
                $0 = .running
                return true
            }
        }

        func cancel() { phase.withLock { $0 = .stopped } }

        func stream(_ stream: SCStream, didStopWithError error: any Error) {
            let wasRunning = phase.withLock {
                let running = $0 == .running
                $0 = .stopped
                return running
            }
            if wasRunning { onStop() }
        }
    }

    private let stream: SCStream
    private let stopDelegate: StopDelegate
    private let display: SCDisplay
    private let queue = DispatchQueue(label: "agentstoz.screen-control.capture")
    private let onFrame: @Sendable (Frame) -> Void

    public static func mainDisplay() async throws -> SCDisplay {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
            throw CaptureError.noDisplay
        }
        return display
    }

    /// `excluding`: the apps `CaptureExclusion` leaves out of the picture.
    public init(display: SCDisplay, excluding apps: [SCRunningApplication] = [], settings: Settings,
                onStop: @escaping @Sendable () -> Void = {},
                onFrame: @escaping @Sendable (Frame) -> Void) throws {
        let delegate = StopDelegate(onStop: onStop)
        stopDelegate = delegate
        stream = SCStream(filter: CaptureExclusion.filter(display: display, excluding: apps), configuration: Self.configuration(settings),
                          delegate: delegate)
        self.display = display
        self.onFrame = onFrame
        super.init()
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
    }

    /// Leaves out an app that started after the stream did, in place: no new stream, no new keyframe.
    func exclude(_ apps: [SCRunningApplication]) async throws {
        try await stream.updateContentFilter(CaptureExclusion.filter(display: display, excluding: apps))
    }

    private static func configuration(_ settings: Settings) -> SCStreamConfiguration {
        let configuration = SCStreamConfiguration()
        configuration.width = settings.width
        configuration.height = settings.height
        configuration.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(settings.framesPerSecond))
        configuration.queueDepth = 4
        configuration.showsCursor = settings.showsCursor
        return configuration
    }

    public func start() async throws {
        try await stream.startCapture()
        guard stopDelegate.activate() else { throw CaptureError.stoppedBeforeStart }
    }

    public func stop() async {
        stopDelegate.cancel()
        try? await stream.stopCapture()
    }

    /// Changes the running stream in place: the cursor in the picture, without a new stream or a new keyframe.
    public func update(_ settings: Settings) async throws { try await stream.updateConfiguration(Self.configuration(settings)) }

    public func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        // Only complete frames carry a picture; idle and blank ones mean the screen did not change.
        guard type == .screen,
              let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
              let raw = info[.status] as? Int, SCFrameStatus(rawValue: raw) == .complete,
              let image = CMSampleBufferGetImageBuffer(sample) else { return }
        onFrame(Frame(image: image, time: CMSampleBufferGetPresentationTimeStamp(sample),
                      displayTime: info[.displayTime] as? UInt64 ?? mach_absolute_time()))
    }
}

public enum CaptureError: Error, Sendable {
    case noDisplay, stoppedBeforeStart, noScreenshot

    static func displayTransition(_ error: any Error) -> Bool {
        if let capture = error as? CaptureError, capture == .noDisplay { return true }
        if let capture = error as? HostCaptureError, capture == .noDisplay { return true }
        guard let stream = error as? SCStreamError else { return false }
        return stream.code == .noCaptureSource || stream.code == .noDisplayList
    }
}

protocol CaptureInterruptionReporting: Sendable {
    var interruptions: AsyncStream<Void> { get }
}

protocol ActiveDisplayCapture: Sendable {
    func start() async throws
    func exclude(_ apps: [SCRunningApplication]) async throws
    func update(_ settings: DisplayCapture.Settings) async throws
    func stop() async
}

extension DisplayCapture: ActiveDisplayCapture {}

/// ScreenCaptureKit behind `HostCapture` (DESIGN 「여러 디스플레이」): the displays the system shares, the main display
/// first and the rest from left to right, and one active capture at a time.
public final class ScreenCaptureBackend: DisplayCapturing, CaptureInterruptionReporting, Sendable {
    private struct State {
        var shared: [UInt32: SCDisplay] = [:]
        var excluded: [SCRunningApplication] = []
        var running: (any ActiveDisplayCapture)?
        var captureRevision = 0
        var launches: NSObjectProtocol?
    }

    private static let startup = CaptureStartup()
    private static let log = Logger(subsystem: "com.intenet.agentstozbycs.screen", category: "capture")
    private let state = OSAllocatedUnfairLock(uncheckedState: State())
    let interruptions: AsyncStream<Void>
    private let interruptionSink: AsyncStream<Void>.Continuation

    public init() {
        (interruptions, interruptionSink) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(1))
        // A remote viewer opened after the stream started is left out as soon as the system shares it.
        let launches = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didLaunchApplicationNotification,
                                                                         object: nil, queue: nil) { [weak self] note in
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            guard CaptureExclusion.excludes(bundleIdentifier: app?.bundleIdentifier) else { return }
            Task { try? await self?.refreshExclusions() }
        }
        state.withLockUnchecked { $0.launches = launches }
    }

    deinit {
        interruptionSink.finish()
        if let launches = state.withLockUnchecked({ $0.launches }) { NSWorkspace.shared.notificationCenter.removeObserver(launches) }
    }

    public func displays() async throws -> [CaptureDisplay] {
        // Every window, not only those on screen: a viewer that is hidden now is still left out when it shows again.
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        let main = CGMainDisplayID()
        let sorted = content.displays.sorted {
            ($0.displayID == main ? 0 : 1, $0.frame.minX, $0.frame.minY, $0.displayID)
                < ($1.displayID == main ? 0 : 1, $1.frame.minX, $1.frame.minY, $1.displayID)
        }
        guard !sorted.isEmpty else { throw CaptureError.noDisplay }
        let excluded = CaptureExclusion.excluded(content.applications) { $0.bundleIdentifier }
        state.withLockUnchecked {
            $0.shared = Dictionary(uniqueKeysWithValues: sorted.map { ($0.displayID, $0) })
            $0.excluded = excluded
        }
        return sorted.map { CaptureDisplay(id: $0.displayID, width: $0.width, height: $0.height) }
    }

    /// Asks the system again which apps to leave out and changes the running stream's filter in place.
    func refreshExclusions() async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        let excluded = CaptureExclusion.excluded(content.applications) { $0.bundleIdentifier }
        let running = state.withLockUnchecked { state -> (any ActiveDisplayCapture)? in
            state.excluded = excluded
            return state.running
        }
        try await running?.exclude(excluded)
    }

    public func start(_ display: CaptureDisplay, settings: CaptureSettings,
                      deliver: @escaping @Sendable (CapturedPicture) -> Void) async throws {
        let (shared, excluded, revision) = state.withLockUnchecked { state in
            state.captureRevision += 1
            return (state.shared[display.id], state.excluded, state.captureRevision)
        }
        guard let shared else { throw CaptureError.noDisplay }
        let settings = Self.settings(settings)
        let deliverCurrent: @Sendable (CapturedPicture) -> Void = { [weak self] picture in
            guard self?.isCurrent(revision) == true else { return }
            deliver(picture)
        }
        let onStop: @Sendable () -> Void = { [weak self] in
            guard self?.isCurrent(revision) == true else { return }
            self?.interruptionSink.yield(())
        }

        let capture: any ActiveDisplayCapture
        do {
            capture = try await Self.startup.construct(within: .seconds(2)) {
                try DisplayCapture(display: shared, excluding: excluded, settings: settings, onStop: onStop) { frame in
                    deliverCurrent(CapturedPicture(image: frame.image, time: frame.time, displayTime: frame.displayTime))
                }
            }
        } catch let error as CaptureStartup.Unavailable {
            if #available(macOS 26.0, *), ScreenRecordingPermission.current == .granted {
                Self.log.notice("Screen stream initialization stalled (\(String(describing: error), privacy: .public)); using screenshot capture")
                let currentExclusions = state.withLockUnchecked { $0.excluded }
                capture = try SnapshotDisplayCapture(display: shared, excluding: currentExclusions, settings: settings,
                                                     onStop: onStop, deliver: deliverCurrent)
            } else {
                Self.log.error("Screen stream initialization stalled; screenshot recovery unavailable")
                throw error
            }
        }

        try Task.checkCancellation()
        guard isCurrent(revision) else { throw CancellationError() }
        try await capture.start()
        let installed = state.withLockUnchecked { state -> (previous: (any ActiveDisplayCapture)?, excluded: [SCRunningApplication])? in
            guard state.captureRevision == revision, !Task.isCancelled else { return nil }
            defer { state.running = capture }
            return (state.running, state.excluded)
        }
        guard let installed else {
            await capture.stop()
            throw CancellationError()
        }
        // A viewer could have launched while the capture was starting.
        if installed.excluded.map(\.processID) != excluded.map(\.processID) { try? await capture.exclude(installed.excluded) }
        await installed.previous?.stop()
    }

    private func isCurrent(_ revision: Int) -> Bool {
        state.withLockUnchecked { $0.captureRevision == revision }
    }

    public func update(_ settings: CaptureSettings) async throws {
        try await state.withLockUnchecked({ $0.running })?.update(Self.settings(settings))
    }

    public func stop() async {
        let running = state.withLockUnchecked { state -> (any ActiveDisplayCapture)? in
            state.captureRevision += 1
            defer { state.running = nil }
            return state.running
        }
        await running?.stop()
    }

    private static func settings(_ settings: CaptureSettings) -> DisplayCapture.Settings {
        var converted = DisplayCapture.Settings(width: settings.width, height: settings.height)
        converted.framesPerSecond = settings.framesPerSecond
        converted.showsCursor = settings.showsCursor
        return converted
    }
}
#endif
