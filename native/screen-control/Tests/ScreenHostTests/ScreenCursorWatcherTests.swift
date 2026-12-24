#if os(macOS)
import AppKit
import XCTest
@testable import ScreenControlCore
@testable import ScreenHost

/// The shapes this Mac's pointer takes, as the Screen sends them (ScreenCursorWatcher.swift): the system's own pointers
/// fit the wire, keep their hot spot, and decode back to an image of the same size in points.
final class ScreenCursorWatcherTests: XCTestCase {
    @MainActor
    func testSystemPointersBecomeBoundedShapes() throws {
        for cursor in [NSCursor.arrow, .iBeam, .pointingHand, .resizeLeftRight, .crosshair] {
            let tiff = try XCTUnwrap(cursor.image.tiffRepresentation)
            let shape = try XCTUnwrap(ScreenCursorWatcher.shape(image: cursor.image, tiff: tiff, hotSpot: cursor.hotSpot))
            XCTAssertEqual(try ScreenCursorShape(decoding: shape.encoded), shape)
            XCTAssertEqual(Int(shape.width), Int(cursor.image.size.width.rounded()))
            XCTAssertEqual(Int(shape.height), Int(cursor.image.size.height.rounded()))
            XCTAssertEqual(Int(shape.hotX), Int(cursor.hotSpot.x.rounded()))
            XCTAssertEqual(Int(shape.hotY), Int(cursor.hotSpot.y.rounded()))
            XCTAssertLessThanOrEqual(shape.png.count, ScreenCursorShape.maxImageBytes)
            let image = try XCTUnwrap(NSImage(data: shape.png))
            XCTAssertGreaterThanOrEqual(image.representations.first?.pixelsWide ?? 0, Int(shape.width), "the sharpest bitmap is kept")
        }
    }
}
#endif
