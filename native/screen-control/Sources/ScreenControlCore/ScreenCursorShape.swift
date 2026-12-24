import Foundation

/// The Mac's pointer as a desktop Viewer draws it (2026-11-21). Jump Desktop and RustDesk draw the pointer on the viewing
/// Mac in the remote pointer's shape and leave it out of the picture, so it moves with the hand instead of one round trip
/// (input → Screen → capture → picture) behind it. The Viewer did not: its own arrow moved at once while the Screen's pointer
/// trailed in the picture, which is what 「움직여 보니 느리다」 looked like.
///
/// Only on a channel both ends offered it on (`SecureChannel.supportsCursorShapes`), from the Screen, each time its pointer
/// changes shape (the arrow, the text bar, the hand, a resize arrow). The Viewer keeps the picture's pointer while its own
/// pointer is not over the picture, so a watcher still sees where the Screen's pointer is.
///
/// Wire: version(1) = 1 ‖ width ‖ height ‖ hotX ‖ hotY (UInt16 big-endian, points, hot spot from the top left) ‖ PNG.
public struct ScreenCursorShape: Equatable, Sendable {
    public static let wireVersion: UInt8 = 1
    public static let maxPoints: UInt16 = 256
    public static let maxImageBytes = 64 << 10
    static let pngSignature = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

    public let width: UInt16, height: UInt16
    public let hotX: UInt16, hotY: UInt16
    public let png: Data

    public init(width: UInt16, height: UInt16, hotX: UInt16, hotY: UInt16, png: Data) throws {
        guard (1...Self.maxPoints).contains(width), (1...Self.maxPoints).contains(height), hotX <= width, hotY <= height,
              png.count > Self.pngSignature.count, png.count <= Self.maxImageBytes, png.prefix(Self.pngSignature.count) == Self.pngSignature
        else { throw ScreenControlWireError.malformed }
        self.width = width; self.height = height; self.hotX = hotX; self.hotY = hotY; self.png = png
    }

    public var encoded: Data {
        Data([Self.wireVersion]) + width.bigEndianData + height.bigEndianData + hotX.bigEndianData + hotY.bigEndianData + png
    }

    /// Strict, like a control message: another version, a short header or an image that is not a bounded PNG is refused.
    public init(decoding data: Data) throws {
        let bytes = [UInt8](data)
        guard bytes.count > 9, bytes[0] == Self.wireVersion else { throw ScreenControlWireError.malformed }
        func field(_ at: Int) -> UInt16 { UInt16(bytes[at]) << 8 | UInt16(bytes[at + 1]) }
        try self.init(width: field(1), height: field(3), hotX: field(5), hotY: field(7), png: Data(bytes[9...]))
    }
}
