#if os(macOS)
import CoreImage
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum ViewerFrameCapture {
    static func snapshot(_ pixels: CVPixelBuffer) -> CGImage? {
        let image = CIImage(cvPixelBuffer: pixels)
        return CIContext().createCGImage(image, from: image.extent)
    }

    static func save(_ image: CGImage, to url: URL) throws {
        let data = NSMutableData()
        guard let png = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else {
            throw CocoaError(.fileWriteUnknown)
        }
        CGImageDestinationAddImage(png, image, nil)
        guard CGImageDestinationFinalize(png) else { throw CocoaError(.fileWriteUnknown) }
        try (data as Data).write(to: url, options: .atomic)
    }
}
#endif
