#if os(macOS) && !CORE_CHECKS
import CryptoKit
import Foundation
import XCTest
@testable import ScreenControlCore

/// The `.cursor` wire (ScreenCursorShape.swift): strict like a control message, and read by the Viewer only on a channel
/// both ends offered shapes on.
final class ScreenCursorShapeTests: XCTestCase {
    private let png = ScreenCursorShape.pngSignature + Data([0x00, 0x00, 0x00, 0x0D])

    func testAShapeRoundTripsAndOnlyBoundedPNGsDecode() throws {
        let shape = try ScreenCursorShape(width: 24, height: 24, hotX: 1, hotY: 2, png: png)
        XCTAssertEqual(try ScreenCursorShape(decoding: shape.encoded), shape)
        XCTAssertEqual(shape.encoded.prefix(9), Data([1, 0, 24, 0, 24, 0, 1, 0, 2]))
        var other = shape.encoded; other[0] = 2
        XCTAssertThrowsError(try ScreenCursorShape(decoding: other), "another version")
        XCTAssertThrowsError(try ScreenCursorShape(decoding: shape.encoded.prefix(9)), "no image")
        for (width, height, hotX, hotY) in [(0, 24, 0, 0), (24, 0, 0, 0), (257, 24, 0, 0), (24, 24, 25, 0), (24, 24, 0, 25)] {
            XCTAssertThrowsError(try ScreenCursorShape(width: UInt16(width), height: UInt16(height), hotX: UInt16(hotX),
                                                       hotY: UInt16(hotY), png: png), "\(width)x\(height) at \(hotX),\(hotY)")
        }
        XCTAssertThrowsError(try ScreenCursorShape(width: 8, height: 8, hotX: 0, hotY: 0, png: Data(repeating: 7, count: 32)), "not a PNG")
        XCTAssertThrowsError(try ScreenCursorShape(width: 8, height: 8, hotX: 0, hotY: 0,
                                                   png: png + Data(count: ScreenCursorShape.maxImageBytes)), "too large")
    }

    private func pair(cursorShapes: Bool) -> (ScreenViewer, SecureConnection) {
        let (viewerEnd, macEnd) = framePipe()
        let toMac = SymmetricKey(data: Data(repeating: 0x41, count: 32)), toViewer = SymmetricKey(data: Data(repeating: 0x52, count: 32))
        return (ScreenViewer(connection: SecureConnection(framed: viewerEnd, channel: SecureChannel(role: .device, sendKey: toMac,
                    receiveKey: toViewer, version: 6, supportsCursorShapes: cursorShapes))),
                SecureConnection(framed: macEnd, channel: SecureChannel(role: .mac, sendKey: toViewer, receiveKey: toMac, version: 6,
                    supportsCursorShapes: cursorShapes)))
    }

    func testTheViewerHearsShapesOnlyOnANegotiatedChannel() async throws {
        let (viewer, mac) = pair(cursorShapes: true)
        XCTAssertTrue(viewer.drawsMacCursor)
        let watching = Task { for try await _ in viewer.pictures() {} }
        defer { watching.cancel(); mac.close() }
        let shape = try ScreenCursorShape(width: 16, height: 16, hotX: 8, hotY: 8, png: png)
        try await mac.send(.cursor, shape.encoded)
        let heard = try await within(3) { () async -> ScreenCursorShape? in
            for await next in viewer.cursorShapes { return next }
            return nil
        }
        XCTAssertEqual(heard, shape)
        await viewer.close()

        let (plain, oldMac) = pair(cursorShapes: false)
        XCTAssertFalse(plain.drawsMacCursor)
        do { try await oldMac.send(.cursor, shape.encoded); XCTFail("an old channel sends no shape") } catch ChannelError.wrongDirection { }
        oldMac.close(); await plain.close()
    }

    func testAShapeThatDoesNotDecodeEndsTheSession() async throws {
        let (viewer, mac) = pair(cursorShapes: true)
        defer { mac.close() }
        let watching = Task { for try await _ in viewer.pictures() {} }
        try await mac.send(.cursor, Data([9, 9, 9]))
        do { try await within(3) { try await watching.value }; XCTFail("a malformed shape must end the session") } catch { }
        let ended = try await within(3) { () async -> Bool in
            for await _ in viewer.cursorShapes {}
            return true
        }
        XCTAssertTrue(ended, "the shape stream ends with the session")
    }
}
#endif
