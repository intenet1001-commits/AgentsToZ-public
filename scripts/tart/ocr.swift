// scripts/tart/ocr.swift — on-device text recognition for the Tart harness (Apple Vision; no AI service, no network).
//
//   xcrun swiftc -O scripts/tart/ocr.swift -o "$ATZ_SCRATCH/bin/atz-ocr"
//   atz-ocr IMAGE.png [--fast] [--no-correction] [--find TEXT]
//
// Prints one JSON object: {"width":W,"height":H,"items":[{"text","x","y","w","h","confidence"}],"matches":[...]}.
// Coordinates are image pixels with a top-left origin (the same space as the VNC framebuffer the image came from).
// --find TEXT adds "matches": the box of TEXT inside each recognised line that contains it (case-insensitive; a match
// that only exists with spaces removed reports the whole line's box). Recognition languages: ko-KR, en-US.
import CoreGraphics
import Foundation
import ImageIO
import Vision

func fail(_ message: String, _ code: Int32) -> Never {
    FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
    exit(code)
}

var arguments = Array(CommandLine.arguments.dropFirst())
var fast = false, correction = true
var needle: String?
var path: String?
while !arguments.isEmpty {
    let argument = arguments.removeFirst()
    switch argument {
    case "--fast": fast = true
    case "--no-correction": correction = false
    case "--find":
        guard !arguments.isEmpty else { fail("--find needs TEXT", 2) }
        needle = arguments.removeFirst()
    default:
        if path == nil { path = argument } else { fail("usage: atz-ocr IMAGE [--fast] [--no-correction] [--find TEXT]", 2) }
    }
}
guard let imagePath = path else { fail("usage: atz-ocr IMAGE [--fast] [--no-correction] [--find TEXT]", 2) }
guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: imagePath) as CFURL, nil),
      let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { fail("cannot read image \(imagePath)", 1) }
let width = Double(image.width), height = Double(image.height)

let request = VNRecognizeTextRequest()
request.recognitionLevel = fast ? .fast : .accurate
request.recognitionLanguages = ["ko-KR", "en-US"]
request.usesLanguageCorrection = correction
do { try VNImageRequestHandler(cgImage: image, options: [:]).perform([request]) } catch { fail("vision failed: \(error)", 1) }

func box(_ rect: CGRect) -> [String: Double] {
    // Vision boxes are normalised with a bottom-left origin.
    ["x": (rect.minX * width).rounded(), "y": ((1 - rect.maxY) * height).rounded(),
     "w": (rect.width * width).rounded(), "h": (rect.height * height).rounded()]
}
func squash(_ text: String) -> String { text.lowercased().filter { !$0.isWhitespace } }

var items: [[String: Any]] = []
var matches: [[String: Any]] = []
for observation in request.results ?? [] {
    guard let candidate = observation.topCandidates(1).first else { continue }
    var item: [String: Any] = ["text": candidate.string, "confidence": Double(candidate.confidence)]
    for (key, value) in box(observation.boundingBox) { item[key] = value }
    items.append(item)
    guard let wanted = needle, !wanted.isEmpty else { continue }
    if let range = candidate.string.range(of: wanted, options: [.caseInsensitive]) {
        let rect = (try? candidate.boundingBox(for: range))??.boundingBox ?? observation.boundingBox
        var match: [String: Any] = ["text": candidate.string, "confidence": Double(candidate.confidence), "kind": "substring"]
        for (key, value) in box(rect) { match[key] = value }
        matches.append(match)
    } else if squash(candidate.string).contains(squash(wanted)) {
        var match: [String: Any] = ["text": candidate.string, "confidence": Double(candidate.confidence), "kind": "squashed-line"]
        for (key, value) in box(observation.boundingBox) { match[key] = value }
        matches.append(match)
    }
}
var output: [String: Any] = ["width": width, "height": height, "items": items]
if needle != nil { output["matches"] = matches }
let data = try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys])
FileHandle.standardOutput.write(data)
FileHandle.standardOutput.write("\n".data(using: .utf8)!)
