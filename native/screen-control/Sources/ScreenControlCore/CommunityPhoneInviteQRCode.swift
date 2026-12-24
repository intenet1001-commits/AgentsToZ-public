#if os(macOS)
import CoreImage.CIFilterBuiltins
import Foundation

extension CommunityPhoneInvite {
    /// Renders only the fixed local invite URL. There is no image, file, capture or URL input.
    public func qrCodeImage() throws -> CGImage {
        let generator = CIFilter.qrCodeGenerator()
        generator.message = try Data(url().absoluteString.utf8)
        generator.correctionLevel = "M"
        guard let output = generator.outputImage?.transformed(by: CGAffineTransform(scaleX: 5, y: 5)),
              let image = CIContext().createCGImage(output, from: output.extent) else {
            throw ScreenCommunityError.malformed
        }
        return image
    }
}
#endif
