#if os(macOS)
import CoreGraphics
import CoreImage
import CoreMedia
import Foundation
@preconcurrency import ScreenCaptureKit
import ScreenControlCore
import VideoToolbox

/// The macOS 26 filtered screenshot API avoids the audio clock used by SCStream and the older screenshot APIs.
@available(macOS 26.0, *)
actor SnapshotDisplayCapture: ActiveDisplayCapture {
    private let display: SCDisplay
    private let onStop: @Sendable () -> Void
    private let deliver: @Sendable (CapturedPicture) -> Void
    private let context = CIContext()
    private let pool: CVPixelBufferPool
    private let rgbBuffer: CVPixelBuffer
    private let pixelTransfer: VTPixelTransferSession
    private let width: Int
    private let height: Int
    private let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)
    private var filter: SCContentFilter
    private var showsCursor: Bool
    private var configurationRevision = 0
    private var frames: Task<Void, Never>?

    init(display: SCDisplay, excluding apps: [SCRunningApplication], settings: DisplayCapture.Settings,
         onStop: @escaping @Sendable () -> Void, deliver: @escaping @Sendable (CapturedPicture) -> Void) throws {
        self.display = display
        width = settings.width
        height = settings.height
        showsCursor = settings.showsCursor
        self.onStop = onStop
        self.deliver = deliver
        filter = CaptureExclusion.filter(display: display, excluding: apps)
        let attributes = [
            kCVPixelBufferWidthKey: settings.width,
            kCVPixelBufferHeightKey: settings.height,
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferIOSurfacePropertiesKey: [:],
        ] as CFDictionary
        var pool: CVPixelBufferPool?
        let status = CVPixelBufferPoolCreate(nil, nil, attributes, &pool)
        guard status == kCVReturnSuccess, let pool else { throw VideoError.codec(status) }
        self.pool = pool
        var rgb: CVPixelBuffer?
        let rgbStatus = CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA,
                                            [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &rgb)
        guard rgbStatus == kCVReturnSuccess, let rgb else { throw VideoError.codec(rgbStatus) }
        rgbBuffer = rgb
        var transfer: VTPixelTransferSession?
        let transferStatus = VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &transfer)
        guard transferStatus == noErr, let transfer else { throw VideoError.codec(transferStatus) }
        pixelTransfer = transfer
    }

    func start() async throws {
        try await capture()
        try Task.checkCancellation()
        // The recovery path is deliberately rate limited. There is only one screenshot request in flight.
        frames = Task { [weak self] in
            do {
                while !Task.isCancelled {
                    try await Task.sleep(for: .milliseconds(200))
                    guard let self else { return }
                    try await self.capture()
                }
            } catch {
                if !Task.isCancelled { self?.onStop() }
            }
        }
    }

    func exclude(_ apps: [SCRunningApplication]) {
        filter = CaptureExclusion.filter(display: display, excluding: apps)
        configurationRevision += 1
    }

    func update(_ settings: DisplayCapture.Settings) {
        showsCursor = settings.showsCursor
        configurationRevision += 1
    }

    func stop() {
        frames?.cancel()
        frames = nil
    }

    private func capture() async throws {
        try Task.checkCancellation()
        guard ScreenLock.isLocked == false else { return }
        let revision = configurationRevision
        let configuration = SCScreenshotConfiguration()
        configuration.width = width
        configuration.height = height
        configuration.showsCursor = showsCursor
        let screenshot = try await SCScreenshotManager.captureScreenshot(contentFilter: filter, configuration: configuration)
        try Task.checkCancellation()
        // Don't deliver an in-flight image after the exclusions or cursor setting changed, or after the Mac locked.
        guard revision == configurationRevision, ScreenLock.isLocked == false else { return }
        guard let image = screenshot.sdrImage, image.width == width, image.height == height else {
            throw CaptureError.noScreenshot
        }
        var buffer: CVPixelBuffer?
        let status = CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer)
        guard status == kCVReturnSuccess, let buffer else { throw VideoError.codec(status) }
        let input = CIImage(cgImage: image)
        context.render(input, to: rgbBuffer, bounds: input.extent, colorSpace: colorSpace)
        let transferStatus = VTPixelTransferSessionTransferImage(pixelTransfer, from: rgbBuffer, to: buffer)
        guard transferStatus == noErr else { throw VideoError.codec(transferStatus) }
        deliver(CapturedPicture(image: buffer, time: CMClockGetTime(CMClockGetHostTimeClock()), displayTime: mach_absolute_time()))
    }
}
#endif
