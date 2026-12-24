#if os(macOS)
import AppKit
import ScreenControlCore

/// This Mac's pointer shape for a Viewer that draws the pointer itself (ScreenCursorShape.swift): the shape now, then each
/// change. Read 20 times a second on the main thread while such a session runs — about 0.1 ms each, measured on macOS 26.5
/// (2026-11-21) — and only sent when the image or its hot spot changed.
///
/// `NSCursor.currentSystem` is the only public way to read the pointer other apps set. Apple marks it "to be deprecated"
/// in favour of ScreenCaptureKit's `showsCursor`, which puts the pointer in the picture — exactly what a Viewer drawing it
/// itself must avoid. If it ever returns nil, no shape is sent and the Viewer keeps the picture's pointer.
enum ScreenCursorWatcher {
    static let interval: Duration = .milliseconds(50)

    static func shapes() -> AsyncStream<Data> {
        AsyncStream(bufferingPolicy: .bufferingNewest(1)) { continuation in
            let task = Task { @MainActor in
                var last: (tiff: Data, hot: NSPoint)?
                while !Task.isCancelled {
                    if let cursor = NSCursor.currentSystem, let tiff = cursor.image.tiffRepresentation,
                       last.map({ $0.tiff != tiff || $0.hot != cursor.hotSpot }) ?? true {
                        last = (tiff, cursor.hotSpot)
                        if let shape = shape(image: cursor.image, tiff: tiff, hotSpot: cursor.hotSpot) { continuation.yield(shape.encoded) }
                    }
                    do { try await Task.sleep(for: interval) } catch { break }
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// The sharpest bitmap no larger than the wire allows, as PNG, with the size and hot spot in points.
    static func shape(image: NSImage, tiff: Data, hotSpot: NSPoint) -> ScreenCursorShape? {
        let limit = Int(ScreenCursorShape.maxPoints) * 2
        let bitmaps = NSBitmapImageRep.imageReps(with: tiff).compactMap { $0 as? NSBitmapImageRep }
            .filter { $0.pixelsWide > 0 && $0.pixelsWide <= limit && $0.pixelsHigh > 0 && $0.pixelsHigh <= limit }
        guard let best = bitmaps.max(by: { $0.pixelsWide < $1.pixelsWide }),
              let png = best.representation(using: .png, properties: [:]) else { return nil }
        func points(_ value: CGFloat) -> UInt16 { UInt16(min(max(value.rounded(), 1), CGFloat(ScreenCursorShape.maxPoints))) }
        let width = points(image.size.width), height = points(image.size.height)
        let hotX = UInt16(min(max(hotSpot.x.rounded(), 0), CGFloat(width)))
        let hotY = UInt16(min(max(hotSpot.y.rounded(), 0), CGFloat(height)))
        return try? ScreenCursorShape(width: width, height: height, hotX: hotX, hotY: hotY, png: png)
    }
}
#endif
