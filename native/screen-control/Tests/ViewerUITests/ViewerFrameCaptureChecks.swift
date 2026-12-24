#if os(macOS)
import AppKit
import CoreVideo
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import AgentsToZViewer

final class ViewerFrameCaptureChecks: XCTestCase {
    func testSavesPixelsAtTheRemoteFrameDimensionsAsPNG() throws {
        var pixels: CVPixelBuffer?
        XCTAssertEqual(CVPixelBufferCreate(nil, 32, 16, kCVPixelFormatType_32BGRA, nil, &pixels), kCVReturnSuccess)
        let buffer = try XCTUnwrap(pixels)
        CVPixelBufferLockBaseAddress(buffer, [])
        if let start = CVPixelBufferGetBaseAddress(buffer) {
            memset(start, 255, CVPixelBufferGetDataSize(buffer))
        }
        CVPixelBufferUnlockBaseAddress(buffer, [])

        let image = try XCTUnwrap(ViewerFrameCapture.snapshot(buffer))
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).png")
        defer { try? FileManager.default.removeItem(at: url) }
        try ViewerFrameCapture.save(image, to: url)

        let source = try XCTUnwrap(CGImageSourceCreateWithURL(url as CFURL, nil))
        XCTAssertEqual(CGImageSourceGetType(source) as String?, UTType.png.identifier)
        let output = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        XCTAssertEqual(output.width, 32)
        XCTAssertEqual(output.height, 16)
        let color = NSBitmapImageRep(cgImage: output).colorAt(x: 0, y: 0)?.usingColorSpace(.deviceRGB)
        XCTAssertEqual(color?.redComponent, 1)
    }

    @MainActor
    func testVideoWithoutAFrameCannotBeCaptured() throws {
        guard #available(macOS 14.4, *) else { throw XCTSkip("Displayed frame capture requires macOS 14.4") }
        XCTAssertNil(VideoView().captureDisplayedFrame())
    }
}
#endif
