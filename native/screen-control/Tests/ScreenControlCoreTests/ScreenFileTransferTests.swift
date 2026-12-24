#if !CORE_CHECKS
import Foundation
import XCTest
@testable import ScreenControlCore

/// The `.file` wire (ScreenFileTransfer.swift): strict like control messages, and names that can never become a path.
final class ScreenFileTransferTests: XCTestCase {
    func testEveryMessageRoundTripsAndKeepsItsSender() throws {
        let messages: [ScreenFileMessage] = [
            .offer(id: 1, size: 0, name: "보고서.pdf"), .offer(id: .max, size: ScreenFileMessage.maxFileSize, name: "a"),
            .chunk(id: 2, offset: 65_536, data: Data(repeating: 7, count: ScreenFileMessage.chunkSize)),
            .finish(id: 3, sha256: Data(repeating: 1, count: 32)), .cancel(id: 4),
            .accepted(id: 5), .received(id: 6, bytes: 123), .saved(id: 7, name: "보고서 2.pdf"),
            .open(id: 9), .reveal(id: 10), .shown(id: 11, opened: true), .shown(id: 12, opened: false),
        ] + ScreenFileRefusal.allCases.map { .refused(id: 8, $0) }
        for message in messages {
            XCTAssertEqual(try ScreenFileMessage(decoding: message.encoded), message)
            XCTAssertTrue(message.isValid)
        }
        XCTAssertEqual(messages.filter { $0.sender == .device }.count, 7)
    }

    func testMalformedMessagesAreRefused() {
        let bad: [Data] = [
            Data(), Data([1]), Data([9, 0, 0, 0, 1]),
            ScreenFileMessage.cancel(id: 0).encoded,
            ScreenFileMessage.cancel(id: 1).encoded + Data([0]),
            ScreenFileMessage.offer(id: 1, size: ScreenFileMessage.maxFileSize + 1, name: "a").encoded,
            ScreenFileMessage.offer(id: 1, size: 1, name: "").encoded,
            ScreenFileMessage.offer(id: 1, size: 1, name: String(repeating: "a", count: 256)).encoded,
            ScreenFileMessage.chunk(id: 1, offset: 0, data: Data()).encoded,
            ScreenFileMessage.chunk(id: 1, offset: 0, data: Data(count: ScreenFileMessage.chunkSize + 1)).encoded,
            ScreenFileMessage.finish(id: 1, sha256: Data(count: 31)).encoded,
            Data([0x84, 0, 0, 0, 1, 0]), Data([0x84, 0, 0, 0, 1, 200]),
            ScreenFileMessage.open(id: 1).encoded + Data([0]), Data([0x85, 0, 0, 0, 1, 2]), Data([0x85, 0, 0, 0, 1]),
        ]
        for data in bad { XCTAssertThrowsError(try ScreenFileMessage(decoding: data), "\(Array(data.prefix(8)))") }
        // Invalid UTF-8 in a name.
        XCTAssertThrowsError(try ScreenFileMessage(decoding: Data([1, 0, 0, 0, 1]) + UInt64(1).bigEndianData + Data([0, 1, 0xFF])))
    }

    func testNamesNeverBecomePathsOrHiddenFiles() {
        XCTAssertEqual(ScreenFileName.sanitized("../../etc/passwd"), "-..-etc-passwd")
        XCTAssertEqual(ScreenFileName.sanitized(".bash_profile"), "bash_profile")
        XCTAssertEqual(ScreenFileName.sanitized("  ..  "), nil)
        XCTAssertEqual(ScreenFileName.sanitized("a\u{0}b\u{202E}c\nd.txt"), "abcd.txt")
        XCTAssertEqual(ScreenFileName.sanitized("에이:비\\씨.png"), "에이-비-씨.png")
        // A decomposed Korean name (as Finder writes it) is stored precomposed.
        XCTAssertEqual(ScreenFileName.sanitized("한글.txt".decomposedStringWithCanonicalMapping), "한글.txt")
        let long = ScreenFileName.sanitized(String(repeating: "가", count: 200) + ".pdf")!
        XCTAssertLessThanOrEqual(long.utf8.count, ScreenFileMessage.maxNameBytes)
        XCTAssertTrue(long.hasSuffix(".pdf"))
        XCTAssertEqual(ScreenFileName.numbered("보고서.pdf", 1), "보고서.pdf")
        XCTAssertEqual(ScreenFileName.numbered("보고서.pdf", 2), "보고서 2.pdf")
        XCTAssertEqual(ScreenFileName.numbered("README", 3), "README 3")
        XCTAssertLessThanOrEqual(ScreenFileName.numbered(long, 999).utf8.count, ScreenFileMessage.maxNameBytes)
        XCTAssertEqual(ScreenFileName.folder(forSender: "3호/Mac"), "3호-Mac")
        XCTAssertEqual(ScreenFileName.folder(forSender: ".."), "다른 Mac")
    }

    /// 2026-11-22 review: trimming spaces, then dots, then spaces again turned 「. ..」 into 「..」, so a Mac named that
    /// made its folder `~`, and 「. .zshenv」 became `.zshenv` there. Dots and spaces now go in any order, and what is left
    /// is always one plain, visible name.
    func testDotsAndSpacesInAnyOrderNeverMakeAPathOrAHiddenName() {
        for raw in [". ..", "..", ".", " . ..", ". . .", " .", ". ", "\u{3000}.\u{3000}..", "\t..\n", ""] {
            XCTAssertNil(ScreenFileName.sanitized(raw), raw.debugDescription)
            XCTAssertEqual(ScreenFileName.folder(forSender: raw), "다른 Mac", raw.debugDescription)
        }
        let expected: [(String, String)] = [(". .x", "x"), (" . .x", "x"), (". .zshenv", "zshenv"), ("a/../b", "a-..-b"),
                                            (". . .bash_profile", "bash_profile"), (" .\u{3000}.ssh", "ssh"), ("x..", "x.."),
                                            // A dot carrying a combining mark is still a leading dot byte: it goes too.
                                            (".\u{301}zshenv", "\u{301}zshenv")]
        for (raw, safe) in expected {
            XCTAssertEqual(ScreenFileName.sanitized(raw), safe, raw.debugDescription)
            XCTAssertEqual(ScreenFileName.folder(forSender: raw), safe, raw.debugDescription)
        }
        // Whatever the input, the result is one plain component: random mixes of dots, spaces and slashes included.
        let pieces = [".", " ", "/", "..", "\u{3000}", "a", "\u{301}", ":", "\\"]
        var generator = SystemRandomNumberGenerator()
        for _ in 0..<2000 {
            let raw = (0..<Int.random(in: 1...8, using: &generator)).map { _ in pieces.randomElement(using: &generator)! }.joined()
            if let name = ScreenFileName.sanitized(raw) { XCTAssertTrue(ScreenFileName.isSafeComponent(name), raw.debugDescription) }
            XCTAssertTrue(ScreenFileName.isSafeComponent(ScreenFileName.folder(forSender: raw)), raw.debugDescription)
        }
        // One letter carrying hundreds of combining marks, so cutting to fit could leave only the extension.
        let heavy = "a" + String(repeating: "\u{344}", count: 120) + ".zshenv"
        if let name = ScreenFileName.sanitized(heavy) { XCTAssertTrue(ScreenFileName.isSafeComponent(name)) }
        XCTAssertTrue(ScreenFileName.isSafeComponent(ScreenFileName.numbered("a.b.zshenv", 2)))
        for bad in ["", ".", "..", ".x", "a/b", " a", "\u{3000}a", "a\u{0}b", String(repeating: "a", count: 256)] {
            XCTAssertFalse(ScreenFileName.isSafeComponent(bad), bad.debugDescription)
        }
        for good in ["a", "보고서.pdf", "a-..-b", "x..", "다른 Mac", String(repeating: "a", count: 255)] {
            XCTAssertTrue(ScreenFileName.isSafeComponent(good), good)
        }
    }

    func testAChannelWithoutFilesRefusesFileRecordsBothWays() throws {
        let key = SymmetricKeyFixture.key
        let viewer = SecureChannel(role: .device, sendKey: key, receiveKey: key, version: 6)
        XCTAssertThrowsError(try viewer.seal(.file, ScreenFileMessage.cancel(id: 1).encoded))
        let sender = SecureChannel(role: .device, sendKey: key, receiveKey: key, version: 6, supportsFiles: true)
        let record = try sender.seal(.file, ScreenFileMessage.cancel(id: 1).encoded)
        let oldScreen = SecureChannel(role: .mac, sendKey: key, receiveKey: key, version: 6)
        XCTAssertThrowsError(try oldScreen.open(record))
        let screen = SecureChannel(role: .mac, sendKey: key, receiveKey: key, version: 6, supportsFiles: true)
        XCTAssertEqual(try screen.open(record).type, .file)
    }

    // MARK: 가져오기 (ScreenFilePull.swift)

    func testPullMessagesRoundTripAndKeepTheirSenders() throws {
        let viewer: [ScreenFileMessage] = [
            .pull(id: 1), .pull(id: .max), .pullAccepted(id: 2, file: 1), .pullReceived(id: 3, file: 32, bytes: 65_536),
            .pullSaved(id: 4, file: 2), .pullCancel(id: 5),
        ] + ScreenFileRefusal.allCases.map { .pullRefused(id: 6, file: 3, $0) }
        let screen: [ScreenFileMessage] = [
            .pullPicked(id: 7, count: 32, skipped: 0), .pullPicked(id: 7, count: 0, skipped: 3), .pullPicked(id: 7, count: 1, skipped: .max),
            .pullOffer(id: 8, file: 1, size: 0, name: "보고서.pdf"), .pullOffer(id: 8, file: 32, size: ScreenFileMessage.maxFileSize, name: "a"),
            .pullChunk(id: 9, file: 1, offset: 0, data: Data(repeating: 7, count: ScreenFileMessage.chunkSize)),
            .pullChunk(id: 9, file: 2, offset: 65_536, data: Data([1])), .pullFinish(id: 10, file: 4, sha256: Data(repeating: 1, count: 32)),
        ] + ScreenFilePullStop.allCases.map { .pullEnded(id: 11, $0) }
        for message in viewer + screen {
            XCTAssertEqual(try ScreenFileMessage(decoding: message.encoded), message)
            XCTAssertTrue(message.isValid)
            XCTAssertTrue(message.isPull)
        }
        XCTAssertTrue(viewer.allSatisfy { $0.sender == .device })
        XCTAssertTrue(screen.allSatisfy { $0.sender == .mac })
        // The tags of sending stay what they were: an older peer reads them exactly as before, and none is a pull.
        let sending: [ScreenFileMessage] = [.offer(id: 1, size: 1, name: "a"), .chunk(id: 1, offset: 0, data: Data([1])),
            .finish(id: 1, sha256: Data(count: 32)), .cancel(id: 1), .open(id: 1), .reveal(id: 1), .accepted(id: 1),
            .received(id: 1, bytes: 1), .saved(id: 1, name: "a"), .refused(id: 1, .busy), .shown(id: 1, opened: true)]
        XCTAssertEqual(sending.map { $0.encoded[0] }, [1, 2, 3, 4, 5, 6, 0x81, 0x82, 0x83, 0x84, 0x85])
        XCTAssertFalse(sending.contains { $0.isPull })
        XCTAssertEqual((viewer.map { $0.encoded[0] } + screen.map { $0.encoded[0] }).filter { (1...6).contains($0) || (0x81...0x85).contains($0) }, [],
                       "no pull reuses a tag of sending")
    }

    func testMalformedPullMessagesAreRefused() {
        let name = Data("a.txt".utf8)
        let bad: [Data] = [
            ScreenFileMessage.pull(id: 0).encoded, ScreenFileMessage.pull(id: 1).encoded + Data([0]),
            ScreenFileMessage.pullCancel(id: 1).encoded + Data([0]),
            // A file is numbered 1...32.
            Data([8, 0, 0, 0, 1, 0]), Data([8, 0, 0, 0, 1, 33]), ScreenFileMessage.pullAccepted(id: 1, file: 1).encoded + Data([0]),
            ScreenFileMessage.pullReceived(id: 1, file: 1, bytes: 1).encoded.dropLast(),
            ScreenFileMessage.pullSaved(id: 1, file: 1).encoded + Data([0]),
            Data([11, 0, 0, 0, 1, 1, 0]), Data([11, 0, 0, 0, 1, 1, 200]), Data([11, 0, 0, 0, 1, 1]),
            // Picked: at most 32, and something was picked.
            Data([0x86, 0, 0, 0, 1, 33, 0, 0]), Data([0x86, 0, 0, 0, 1, 0, 0, 0]), Data([0x86, 0, 0, 0, 1, 1, 0]),
            // Offers: a size within the limit, a name of 1...255 bytes, nothing after it.
            ScreenFileMessage.pullOffer(id: 1, file: 1, size: ScreenFileMessage.maxFileSize + 1, name: "a").encoded,
            ScreenFileMessage.pullOffer(id: 1, file: 1, size: 1, name: "").encoded,
            ScreenFileMessage.pullOffer(id: 1, file: 1, size: 1, name: String(repeating: "a", count: 256)).encoded,
            ScreenFileMessage.pullOffer(id: 1, file: 1, size: 1, name: "a").encoded + Data([0]),
            Data([0x87, 0, 0, 0, 1, 1]) + UInt64(1).bigEndianData + UInt16(name.count + 1).bigEndianData + name,
            Data([0x87, 0, 0, 0, 1, 0]) + UInt64(1).bigEndianData + UInt16(name.count).bigEndianData + name,
            // Chunks: 1...chunkSize bytes.
            ScreenFileMessage.pullChunk(id: 1, file: 1, offset: 0, data: Data()).encoded,
            ScreenFileMessage.pullChunk(id: 1, file: 1, offset: 0, data: Data(count: ScreenFileMessage.chunkSize + 1)).encoded,
            Data([0x88, 0, 0, 0, 1, 33]) + UInt64(0).bigEndianData + Data([1]),
            ScreenFileMessage.pullFinish(id: 1, file: 1, sha256: Data(count: 31)).encoded,
            ScreenFileMessage.pullFinish(id: 1, file: 1, sha256: Data(count: 33)).encoded,
            // Ended: a known reason, nothing else.
            Data([0x8A, 0, 0, 0, 1, 0]), Data([0x8A, 0, 0, 0, 1, 99]), Data([0x8A, 0, 0, 0, 1]), Data([0x8A, 0, 0, 0, 1, 1, 0]),
            // Past the last tag.
            Data([13, 0, 0, 0, 1]), Data([0x8B, 0, 0, 0, 1]),
        ]
        for data in bad { XCTAssertThrowsError(try ScreenFileMessage(decoding: data), "\(Array(data.prefix(8)))") }
        XCTAssertThrowsError(try ScreenFileMessage(decoding: Data([0x87, 0, 0, 0, 1, 1]) + UInt64(1).bigEndianData + Data([0, 1, 0xFF])),
                             "a name that is not UTF-8")
    }

    func testPullRidesOnlyBesideFiles() {
        let key = SymmetricKeyFixture.key
        XCTAssertFalse(SecureChannel(role: .device, sendKey: key, receiveKey: key, version: 6, supportsFilePull: true).supportsFilePull,
                       "never without files")
        XCTAssertTrue(SecureChannel(role: .device, sendKey: key, receiveKey: key, version: 6, supportsFiles: true,
                                    supportsFilePull: true).supportsFilePull)
        XCTAssertFalse(SecureChannel(role: .mac, sendKey: key, receiveKey: key, version: 6, supportsFiles: true).supportsFilePull)
        XCTAssertFalse(ScreenSessionCapabilities(directVideo: true, files: false, filePull: true).filePull)
        XCTAssertTrue(ScreenSessionCapabilities(directVideo: false, files: true, filePull: true).filePull)
    }

    func testPullRefusalsSpeakOfThisMac() {
        for reason in [ScreenFileRefusal.noSpace, .badName, .writeFailed] {
            XCTAssertTrue(reason.pullText.contains("이 Mac"), "\(reason)")
            XCTAssertNotEqual(reason.pullText, reason.text)
        }
        for stop in ScreenFilePullStop.allCases { XCTAssertFalse(stop.text.isEmpty) }
    }
}

import CryptoKit
private enum SymmetricKeyFixture { static let key = SymmetricKey(data: Data(repeating: 9, count: 32)) }
#endif
