#if os(macOS) && !CORE_CHECKS
import CryptoKit
import Darwin
import Foundation
import XCTest
@testable import ScreenControlCore

/// 가져오기 (ScreenFilePull.swift): the Viewer writes only for the request it is waiting on, the Screen sends only regular
/// files its panel returned, and both halves run against each other, then through the real VideoPump and ScreenViewer over
/// in-memory frames, into temporary folders. The panel is a closure returning files made here: no window, screen, network,
/// keychain or TCC.
final class ScreenFilePullTests: XCTestCase {
    private var root: URL!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appending(path: "atz-pull-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        for wire in wires { wire.stop() }
        wires = []
        try? FileManager.default.removeItem(at: root)
    }

    private func file(_ name: String, bytes: Int, in folder: String = "source") throws -> (URL, Data) {
        let data = Data((0..<bytes).map { UInt8(truncatingIfNeeded: $0 &* 29 &+ 3) })
        let url = root.appending(path: folder).appending(path: name)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url)
        return (url, data)
    }

    /// Everything in `folder`, hidden part files included; empty when the folder was never made.
    private func contents(_ folder: URL) -> [String] {
        ((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []).sorted()
    }

    private func quarantined(_ url: URL) -> Bool { getxattr(url.path, "com.apple.quarantine", nil, 0, 0, XATTR_NOFOLLOW) > 0 }

    // MARK: The Viewer's half alone

    /// What the Viewer's receiver sent, and whether the Screen side may answer.
    private final class Sent: @unchecked Sendable {
        private let lock = NSLock()
        private var items: [ScreenFileMessage] = []
        func add(_ message: ScreenFileMessage) { lock.withLock { items.append(message) } }
        var all: [ScreenFileMessage] { lock.withLock { items } }
        var pullID: UInt32? { all.lazy.compactMap { if case .pull(let id) = $0 { id } else { nil } }.first }
    }

    private func receiver(idleLimit: Duration = .seconds(60), freeSpace: @escaping @Sendable (URL) -> Int64? = { _ in .max })
        -> (ScreenFilePullReceiver, Sent) {
        let sent = Sent()
        let receiver = ScreenFilePullReceiver(idleLimit: idleLimit, freeSpace: freeSpace) { data in
            sent.add(try ScreenFileMessage(decoding: data))
        }
        return (receiver, sent)
    }

    /// Starts a pull into `folder` and returns it once the Screen has been asked, with the id it was asked under.
    private func start(_ receiver: ScreenFilePullReceiver, _ sent: Sent, into folder: URL)
        async throws -> (Task<ScreenFilePullResult?, Never>, UInt32) {
        let task = Task { await receiver.pull(into: folder) { _ in } }
        try await waitUntil { sent.pullID != nil }
        return (task, sent.pullID!)
    }

    func testNothingIsWrittenWithoutTheOutstandingRequest() async throws {
        let folder = ScreenFileInbox.folder(forSender: "1호 Mac", home: root)
        let (receiver, sent) = receiver()
        // Nothing asked: an offer is refused and its bytes go nowhere.
        var replies = await receiver.receive(.pullPicked(id: 7, count: 1, skipped: 0))
        XCTAssertEqual(replies, [.pullCancel(id: 7)])
        replies = await receiver.receive(.pullOffer(id: 7, file: 1, size: 4, name: "몰래.command"))
        XCTAssertEqual(replies, [.pullCancel(id: 7)])
        replies = await receiver.receive(.pullChunk(id: 7, file: 1, offset: 0, data: Data(count: 4)))
        XCTAssertEqual(replies, [])
        replies = await receiver.receive(.pullFinish(id: 7, file: 1, sha256: Data(SHA256.hash(data: Data(count: 4)))))
        XCTAssertEqual(replies, [])
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path), "no folder, no file")

        // Asked: another id is still refused, and the request it did not belong to goes on.
        let (task, id) = try await start(receiver, sent, into: folder)
        XCTAssertNotEqual(id, 0)
        let other = id == .max ? 1 : id + 1
        replies = await receiver.receive(.pullPicked(id: other, count: 1, skipped: 0))
        XCTAssertEqual(replies, [.pullCancel(id: other)])
        replies = await receiver.receive(.pullOffer(id: other, file: 1, size: 4, name: "a.txt"))
        XCTAssertEqual(replies, [.pullCancel(id: other)])
        let pulling = await receiver.isPulling
        XCTAssertTrue(pulling)
        XCTAssertEqual(contents(folder), [])

        // Bytes before any offer break the order: the request ends and nothing is kept.
        replies = await receiver.receive(.pullPicked(id: id, count: 1, skipped: 0))
        XCTAssertEqual(replies, [])
        replies = await receiver.receive(.pullChunk(id: id, file: 1, offset: 0, data: Data(count: 4)))
        XCTAssertEqual(replies, [.pullCancel(id: id)])
        let result = await task.value
        XCTAssertEqual(result?.end, .mismatched)
        XCTAssertEqual(result?.saved, [])
        XCTAssertEqual(contents(folder), [])
        // And after it, the same id writes nothing either.
        replies = await receiver.receive(.pullOffer(id: id, file: 1, size: 4, name: "a.txt"))
        XCTAssertEqual(replies, [.pullCancel(id: id)])
        XCTAssertEqual(contents(folder), [])
    }

    func testOneRequestAtATimeAndAnOfferOutOfTurnStopsIt() async throws {
        let folder = ScreenFileInbox.folder(forSender: "2호", home: root)
        let (receiver, sent) = receiver()
        let (task, id) = try await start(receiver, sent, into: folder)
        let second = await receiver.pull(into: folder) { _ in }
        XCTAssertNil(second, "a second request while one is outstanding")
        // An offer before the Screen said what was picked.
        let replies = await receiver.receive(.pullOffer(id: id, file: 1, size: 1, name: "a"))
        XCTAssertEqual(replies, [.pullCancel(id: id)])
        let result = await task.value
        XCTAssertEqual(result?.end, .mismatched)
        XCTAssertEqual(contents(folder), [])
    }

    func testAnIdleRequestExpiresAndIsThenRefused() async throws {
        let folder = ScreenFileInbox.folder(forSender: "3호", home: root)
        let (receiver, sent) = receiver(idleLimit: .milliseconds(200))
        let (task, id) = try await start(receiver, sent, into: folder)
        let result = try await within(3) { await task.value }
        XCTAssertEqual(result?.end, .expired)
        try await waitUntil { sent.all.contains(.pullCancel(id: id)) }
        let replies = await receiver.receive(.pullPicked(id: id, count: 1, skipped: 0))
        XCTAssertEqual(replies, [.pullCancel(id: id)], "an expired request takes nothing")
        let offer = await receiver.receive(.pullOffer(id: id, file: 1, size: 3, name: "late.txt"))
        XCTAssertEqual(offer, [.pullCancel(id: id)])
        let chunk = await receiver.receive(.pullChunk(id: id, file: 1, offset: 0, data: Data(count: 3)))
        XCTAssertEqual(chunk, [])
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path))
    }

    func testCancellingOrEndingTheSessionDeletesThePartFile() async throws {
        let folder = ScreenFileInbox.folder(forSender: "1호", home: root)
        let (receiver, sent) = receiver()
        var (task, id) = try await start(receiver, sent, into: folder)
        _ = await receiver.receive(.pullPicked(id: id, count: 2, skipped: 0))
        var replies = await receiver.receive(.pullOffer(id: id, file: 1, size: 100, name: "반쯤.bin"))
        XCTAssertEqual(replies, [.pullAccepted(id: id, file: 1)])
        replies = await receiver.receive(.pullChunk(id: id, file: 1, offset: 0, data: Data(count: 40)))
        XCTAssertEqual(replies, [.pullReceived(id: id, file: 1, bytes: 40)])
        XCTAssertEqual(contents(folder).filter { $0.hasPrefix(".atz-") && $0.hasSuffix(".part") }.count, 1, "a hidden part file")
        await receiver.cancel()
        var result = await task.value
        XCTAssertEqual(result?.end, .cancelled)
        XCTAssertEqual(contents(folder), [], "the part file is gone")
        XCTAssertTrue(sent.all.contains(.pullCancel(id: id)), "the Screen is told")
        replies = await receiver.receive(.pullChunk(id: id, file: 1, offset: 40, data: Data(count: 10)))
        XCTAssertEqual(replies, [], "a chunk still in flight writes nothing")
        XCTAssertEqual(contents(folder), [])

        let before = sent.all.count
        task = Task { await receiver.pull(into: folder) { _ in } }
        try await waitUntil { sent.all.count > before }
        guard case .pull(let next)? = sent.all.last else { return XCTFail("asked again") }
        id = next
        _ = await receiver.receive(.pullPicked(id: id, count: 1, skipped: 0))
        _ = await receiver.receive(.pullOffer(id: id, file: 1, size: 100, name: "또.bin"))
        _ = await receiver.receive(.pullChunk(id: id, file: 1, offset: 0, data: Data(count: 10)))
        XCTAssertFalse(contents(folder).isEmpty)
        await receiver.sessionEnded()
        result = await task.value
        XCTAssertEqual(result?.end, .sessionEnded)
        XCTAssertEqual(contents(folder), [])
        let after = await receiver.pull(into: folder) { _ in }
        XCTAssertNil(after, "no request after the session ended")
    }

    func testRefusedFilesKeepNothingAndTheRestStillArrive() async throws {
        let folder = ScreenFileInbox.folder(forSender: "1호", home: root)
        let (receiver, sent) = receiver()
        let (task, id) = try await start(receiver, sent, into: folder)
        _ = await receiver.receive(.pullPicked(id: id, count: 3, skipped: 0))
        // 1: the bytes do not hash to what the Screen named.
        _ = await receiver.receive(.pullOffer(id: id, file: 1, size: 4, name: "a.txt"))
        _ = await receiver.receive(.pullChunk(id: id, file: 1, offset: 0, data: Data([1, 2, 3, 4])))
        var replies = await receiver.receive(.pullFinish(id: id, file: 1, sha256: Data(repeating: 0, count: 32)))
        XCTAssertEqual(replies, [.pullRefused(id: id, file: 1, .corrupted)])
        // 2: more bytes than it said.
        _ = await receiver.receive(.pullOffer(id: id, file: 2, size: 2, name: "b.txt"))
        replies = await receiver.receive(.pullChunk(id: id, file: 2, offset: 0, data: Data(count: 3)))
        XCTAssertEqual(replies, [.pullRefused(id: id, file: 2, .outOfOrder)])
        replies = await receiver.receive(.pullChunk(id: id, file: 2, offset: 3, data: Data(count: 1)))
        XCTAssertEqual(replies, [], "the rest of a refused file is dropped")
        // 3: arrives whole, under its name, marked.
        let body = Data("안녕".utf8)
        _ = await receiver.receive(.pullOffer(id: id, file: 3, size: UInt64(body.count), name: "c.txt"))
        _ = await receiver.receive(.pullChunk(id: id, file: 3, offset: 0, data: body))
        replies = await receiver.receive(.pullFinish(id: id, file: 3, sha256: Data(SHA256.hash(data: body))))
        XCTAssertEqual(replies, [.pullSaved(id: id, file: 3)])
        let result = await task.value
        XCTAssertNil(result?.end)
        XCTAssertEqual(result?.refused, [.corrupted, .outOfOrder])
        XCTAssertEqual(result?.saved.map(\.lastPathComponent), ["c.txt"])
        XCTAssertEqual(contents(folder), ["c.txt"])
        XCTAssertTrue(quarantined(folder.appending(path: "c.txt")))

        // No room, and a folder that is a link: refused, nothing written anywhere.
        let (tight, tightSent) = self.receiver(freeSpace: { _ in 10 })
        let (tightTask, tightID) = try await start(tight, tightSent, into: folder)
        _ = await tight.receive(.pullPicked(id: tightID, count: 1, skipped: 0))
        replies = await tight.receive(.pullOffer(id: tightID, file: 1, size: 5, name: "d.txt"))
        XCTAssertEqual(replies, [.pullRefused(id: tightID, file: 1, .noSpace)])
        _ = await tightTask.value
        let elsewhere = root.appending(path: "elsewhere")
        try FileManager.default.createDirectory(at: elsewhere, withIntermediateDirectories: true)
        let linked = ScreenFileInbox.folder(forSender: "링크", home: root)
        try FileManager.default.createSymbolicLink(at: linked, withDestinationURL: elsewhere)
        let (linkReceiver, linkSent) = self.receiver()
        let (linkTask, linkID) = try await start(linkReceiver, linkSent, into: linked)
        _ = await linkReceiver.receive(.pullPicked(id: linkID, count: 1, skipped: 0))
        replies = await linkReceiver.receive(.pullOffer(id: linkID, file: 1, size: 1, name: "e.txt"))
        XCTAssertEqual(replies, [.pullRefused(id: linkID, file: 1, .writeFailed)])
        _ = await linkTask.value
        XCTAssertEqual(contents(elsewhere), [], "nothing written through a linked folder")
        XCTAssertEqual(contents(folder), ["c.txt"])
    }

    /// The Viewer takes no Mac's name and no file's name as a path (2026-11-22 review: 「. ..」 was the folder above).
    func testStrangeNamesNeverLeaveTheInboxWhenPulling() async throws {
        let strange = [". ..", ". .x", " . .x", "..", ".", "a/../b"]
        let inbox = root.appending(path: ScreenFileInbox.folderName)
        for name in strange {
            let folder = ScreenFileInbox.folder(forSender: name, home: root)
            XCTAssertEqual(folder.deletingLastPathComponent().path, inbox.path, name)
            XCTAssertTrue(ScreenFileInbox.isMacFolder(folder), name)
        }
        XCTAssertEqual(ScreenFileInbox.folder(forSender: ". ..", home: root).lastPathComponent, "다른 Mac")
        XCTAssertEqual(ScreenFileInbox.folder(forSender: " . .x", home: root).lastPathComponent, "x")
        XCTAssertEqual(ScreenFileInbox.folder(forSender: "a/../b", home: root).lastPathComponent, "a-..-b")

        // File names as a Screen offers them, straight to the Viewer's receiver.
        let folder = ScreenFileInbox.folder(forSender: ". ..", home: root)
        let (receiver, sent) = receiver()
        let (task, id) = try await start(receiver, sent, into: folder)
        _ = await receiver.receive(.pullPicked(id: id, count: UInt8(strange.count), skipped: 0))
        var refused: [String] = []
        let body = Data([0x41])
        for (index, name) in strange.enumerated() {
            let file = UInt8(index + 1)
            let offer = await receiver.receive(.pullOffer(id: id, file: file, size: 1, name: name))
            if offer == [.pullRefused(id: id, file: file, .badName)] { refused.append(name); continue }
            XCTAssertEqual(offer, [.pullAccepted(id: id, file: file)], name)
            _ = await receiver.receive(.pullChunk(id: id, file: file, offset: 0, data: body))
            let done = await receiver.receive(.pullFinish(id: id, file: file, sha256: Data(SHA256.hash(data: body))))
            XCTAssertEqual(done, [.pullSaved(id: id, file: file)], name)
        }
        let result = await task.value
        XCTAssertNil(result?.end)
        XCTAssertEqual(refused, [". ..", "..", "."])
        XCTAssertEqual(result?.saved.map(\.lastPathComponent), ["x", "x 2", "a-..-b"])
        XCTAssertEqual(contents(folder), ["a-..-b", "x", "x 2"])
        XCTAssertEqual(contents(root), [ScreenFileInbox.folderName])
        XCTAssertEqual(contents(inbox), ["다른 Mac"])
    }

    // MARK: Both halves, wired straight to each other

    /// Carries each end's records to the other in order, one queue each way as the session's connection does, so the
    /// Screen may run ahead of the Viewer's answers by as much as it allows itself; and keeps what passed.
    private final class Wire: @unchecked Sendable {
        private let lock = NSLock()
        private var _allowed = true
        private var _quiet = false
        var allowed: Bool { get { lock.withLock { _allowed } } set { lock.withLock { _allowed = newValue } } }
        /// The Viewer stops answering.
        var quiet: Bool { get { lock.withLock { _quiet } } set { lock.withLock { _quiet = newValue } } }
        let toScreen = Collector<ScreenFileMessage>(), toViewer = Collector<ScreenFileMessage>()
        /// Bytes of a file the Screen had sent beyond what the Viewer had said it wrote, at most.
        private var sentBytes: [UInt8: UInt64] = [:], acked: [UInt8: UInt64] = [:], _mostInFlight: UInt64 = 0
        var mostInFlight: UInt64 { lock.withLock { _mostInFlight } }
        private let (screenQueue, screenSink) = AsyncStream.makeStream(of: ScreenFileMessage.self)
        private let (viewerQueue, viewerSink) = AsyncStream.makeStream(of: ScreenFileMessage.self)
        private var carriers: [Task<Void, Never>] = []
        var host: ScreenFilePullHost!
        var receiver: ScreenFilePullReceiver!

        func start() {
            let screenQueue = screenQueue, viewerQueue = viewerQueue
            carriers = [
                Task { [self] in
                    for await message in screenQueue {
                        for reply in await host.receive(message, allowed: { [self] in allowed }, send: { [self] in screenSends($0) }) {
                            screenSends(reply)
                        }
                    }
                },
                Task { [self] in
                    for await message in viewerQueue {
                        for reply in await receiver.receive(message) { viewerSends(reply) }
                    }
                },
            ]
        }

        func stop() {
            screenSink.finish(); viewerSink.finish()
            for carrier in carriers { carrier.cancel() }
        }

        func viewerSends(_ message: ScreenFileMessage) {
            toScreen.add(message)
            if case let .pullReceived(_, file, bytes) = message { lock.withLock { acked[file] = bytes } }
            guard !quiet else { return }
            screenSink.yield(message)
        }

        func screenSends(_ message: ScreenFileMessage) {
            toViewer.add(message)
            if case let .pullChunk(_, file, offset, data) = message {
                lock.withLock {
                    sentBytes[file] = offset + UInt64(data.count)
                    _mostInFlight = max(_mostInFlight, sentBytes[file]! - (acked[file] ?? 0))
                }
            }
            viewerSink.yield(message)
        }
    }

    private var wires: [Wire] = []

    private func wired(timeout: Duration = .seconds(5), watch: Duration = .milliseconds(20),
                       open: @escaping @Sendable (URL) -> (any ScreenFilePullReadable)? = { ScreenFilePullSource.open($0) },
                       pick: @escaping @Sendable () async -> [URL]?) -> Wire {
        let wire = Wire()
        wire.host = ScreenFilePullHost(timeout: timeout, watchInterval: watch, open: open, pick: pick)
        wire.receiver = ScreenFilePullReceiver { [wire] data in wire.viewerSends(try ScreenFileMessage(decoding: data)) }
        wire.start()
        wires.append(wire)
        return wire
    }

    func testTheScreenSendsWhatWasPickedWholeWithinTheWindow() async throws {
        let (big, bigData) = try file("자료.bin", bytes: ScreenFileMessage.chunkSize * 11 + 5)
        let (empty, _) = try file("빈 파일.txt", bytes: 0)
        let wire = wired { [big, empty] in [big, empty, big] }
        let folder = ScreenFileInbox.folder(forSender: "3호 Mac", home: root)
        let progress = Collector<ScreenFilePullProgress>()
        let result = try await within(10) { await wire.receiver.pull(into: folder) { progress.add($0) } }
        XCTAssertNil(result?.end)
        XCTAssertEqual(result?.saved.map(\.lastPathComponent), ["자료.bin", "빈 파일.txt", "자료 2.bin"], "never over another file")
        XCTAssertEqual(try Data(contentsOf: folder.appending(path: "자료.bin")), bigData)
        XCTAssertEqual(try Data(contentsOf: folder.appending(path: "자료 2.bin")), bigData)
        XCTAssertEqual(contents(folder), ["빈 파일.txt", "자료 2.bin", "자료.bin"], "no part file left")
        XCTAssertEqual(folder.deletingLastPathComponent().lastPathComponent, "AgentsToZ 받은 파일")
        XCTAssertEqual(folder.lastPathComponent, "3호 Mac")
        for url in result?.saved ?? [] { XCTAssertTrue(quarantined(url), url.lastPathComponent) }
        XCTAssertLessThanOrEqual(wire.mostInFlight, UInt64(ScreenFileMessage.chunkSize * ScreenFileMessage.window),
                                 "no more than the window is ever in flight")
        XCTAssertEqual(progress.all.last?.index, 3)
        XCTAssertEqual(progress.all.filter { $0.index == 1 }.last?.received, UInt64(bigData.count))
        let id = try XCTUnwrap(wire.toScreen.all.first).id
        XCTAssertEqual(wire.toScreen.all.first, .pull(id: id))
        XCTAssertTrue(wire.toViewer.all.contains(.pullPicked(id: id, count: 3, skipped: 0)))
        XCTAssertFalse(wire.toViewer.all.contains { if case .pullEnded = $0 { true } else { false } }, "a complete pull ends without a stop")
    }

    func testOnlyRegularFilesAreSentAndAtMostThirtyTwo() async throws {
        let (plain, plainData) = try file("문서.txt", bytes: 300)
        let link = root.appending(path: "source/링크.txt")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: plain)
        let folderPick = root.appending(path: "source/폴더")
        try FileManager.default.createDirectory(at: folderPick, withIntermediateDirectories: true)
        let fifo = root.appending(path: "source/파이프")
        XCTAssertEqual(mkfifo(fifo.path, 0o644), 0)
        // Over 4 GiB, sparse: nothing is written but its size.
        let huge = root.appending(path: "source/큰 파일.bin")
        let fd = open(huge.path, O_WRONLY | O_CREAT, 0o644)
        XCTAssertGreaterThanOrEqual(fd, 0)
        XCTAssertEqual(ftruncate(fd, off_t(ScreenFileMessage.maxFileSize + 1)), 0)
        close(fd)
        var many: [URL] = []
        for n in 1...32 { many.append(try file("작은 \(n).txt", bytes: n).0) }
        let picked = [link, folderPick, fifo, huge, plain] + many
        let wire = wired { picked }
        let folder = ScreenFileInbox.folder(forSender: "1호", home: root)
        let result = try await within(20) { await wire.receiver.pull(into: folder) { _ in } }
        XCTAssertNil(result?.end)
        // The link, the folder, the pipe, the huge file and the 33rd file are left out.
        XCTAssertEqual(result?.skipped, 5)
        XCTAssertEqual(result?.saved.count, ScreenFileMessage.maxPullFiles)
        XCTAssertEqual(result?.saved.first?.lastPathComponent, "문서.txt")
        XCTAssertEqual(try Data(contentsOf: folder.appending(path: "문서.txt")), plainData)
        XCTAssertFalse(contents(folder).contains("작은 32.txt"))
        XCTAssertFalse(contents(folder).contains { $0.hasPrefix("링크") || $0.hasPrefix("파이프") || $0.hasPrefix("큰 파일") })
    }

    func testASwappedPathCannotChangeWhatIsSent() throws {
        let (url, original) = try file("원본.txt", bytes: 1000)
        let (other, _) = try file("다른 것.txt", bytes: 1000, in: "other")
        let source = try XCTUnwrap(ScreenFilePullSource.open(url))
        // After the pick: the path now names another file, then a link.
        XCTAssertEqual(rename(other.path, url.path), 0)
        XCTAssertEqual(source.read(upToCount: 2000), .bytes(original))
        try FileManager.default.removeItem(at: url)
        try FileManager.default.createSymbolicLink(at: url, withDestinationURL: other)
        XCTAssertNil(ScreenFilePullSource.open(url), "a link is never opened")
        XCTAssertNil(ScreenFilePullSource.open(root.appending(path: "source")), "a folder is never opened")
        XCTAssertNil(ScreenFilePullSource.open(URL(string: "https://example.com/a.txt")!), "only files on this Mac")
    }

    func testTheScreenRefusesWhileNotAllowedAndOneRequestAtATime() async throws {
        let picks = Collector<Bool>()
        let wire = wired { picks.add(true); return nil }
        wire.allowed = false
        let refused = await wire.host.receive(.pull(id: 5), allowed: { false }, send: { _ in })
        XCTAssertEqual(refused, [.pullEnded(id: 5, .notAllowed)])
        XCTAssertTrue(picks.all.isEmpty, "no panel while the session may not control")

        let waiting = wired { while !Task.isCancelled { try? await Task.sleep(for: .milliseconds(10)) }; return nil }
        let first = await waiting.host.receive(.pull(id: 6), allowed: { true }, send: { _ in })
        XCTAssertEqual(first, [])
        let second = await waiting.host.receive(.pull(id: 7), allowed: { true }, send: { _ in })
        XCTAssertEqual(second, [.pullEnded(id: 7, .busy)])
        await waiting.host.sessionEnded()
        let after = await waiting.host.receive(.pull(id: 8), allowed: { true }, send: { _ in })
        XCTAssertEqual(after, [.pullEnded(id: 8, .notAllowed)], "nothing after the session ended")

        // Closing the panel without picking.
        let folder = ScreenFileInbox.folder(forSender: "1호", home: root)
        let result = try await within(5) { await wire.receiver.pull(into: folder) { _ in } }
        XCTAssertEqual(result?.end, .stopped(.notAllowed))
        wire.allowed = true
        let closed = try await within(5) { await wire.receiver.pull(into: folder) { _ in } }
        XCTAssertEqual(closed?.end, .stopped(.cancelled))
        XCTAssertEqual(picks.all.count, 1)
    }

    func testPausingRemoteInputClosesThePanelAndStopsAFileMidway() async throws {
        let panelOpen = Collector<Bool>(), panelClosed = Collector<Bool>()
        let wire = wired {
            panelOpen.add(true)
            while !Task.isCancelled { try? await Task.sleep(for: .milliseconds(5)) }
            panelClosed.add(true)
            return nil
        }
        let folder = ScreenFileInbox.folder(forSender: "1호", home: root)
        let pulling = Task { await wire.receiver.pull(into: folder) { _ in } }
        try await waitUntil { !panelOpen.all.isEmpty }
        wire.allowed = false
        try await waitUntil { !panelClosed.all.isEmpty }
        let result = try await within(5) { await pulling.value }
        XCTAssertEqual(result?.end, .stopped(.notAllowed))

        // Mid-file: the Screen stops before the next chunk, and the Viewer keeps no part of it.
        let (big, _) = try file("큰 자료.bin", bytes: ScreenFileMessage.chunkSize * 40)
        let midway = wired { [big] in [big] }
        let stopping = Task { await midway.receiver.pull(into: folder) { progress in
            if progress.received >= UInt64(ScreenFileMessage.chunkSize * 8) { midway.allowed = false }
        } }
        let stopped = try await within(10) { await stopping.value }
        XCTAssertEqual(stopped?.end, .stopped(.notAllowed))
        XCTAssertEqual(stopped?.saved, [])
        XCTAssertEqual(contents(folder), [], "no part file is left")
    }

    func testAViewerThatStopsAnsweringStopsThePull() async throws {
        let (url, _) = try file("a.bin", bytes: ScreenFileMessage.chunkSize * 20)
        let wire = wired(timeout: .milliseconds(300)) { [url] in [url] }
        let folder = ScreenFileInbox.folder(forSender: "1호", home: root)
        let task = Task { await wire.receiver.pull(into: folder) { progress in
            if progress.received > 0 { wire.quiet = true }
        } }
        try await waitUntil(5) { wire.toViewer.all.contains { if case .pullEnded(_, .noAnswer) = $0 { true } else { false } } }
        await wire.receiver.cancel()
        _ = await task.value
        XCTAssertEqual(contents(folder), [])
    }

    /// What the review reproduced, end to end: a Screen named 「. ..」 made the Viewer's folder `~`, and a picked
    /// 「. .zshenv」 became `~/.zshenv` (a missing dotfile can be made: RENAME_EXCL only refuses an existing one). Now it lands
    /// in 「다른 Mac」 as 「zshenv」, and an inbox whose folder is spelled any other way writes nothing anywhere.
    func testAMacNamedDotDotCannotPlaceAFileOutsideTheInbox() async throws {
        let (zshenv, body) = try file(". .zshenv", bytes: 20)
        let wire = wired { [zshenv] in [zshenv] }
        let home = root.appending(path: "home")
        let inbox = home.appending(path: ScreenFileInbox.folderName)
        let folder = ScreenFileInbox.folder(forSender: ". ..", home: home)
        let result = try await within(5) { await wire.receiver.pull(into: folder) { _ in } }
        XCTAssertNil(result?.end)
        XCTAssertEqual(result?.saved.map(\.path), [inbox.appending(path: "다른 Mac/zshenv").path])
        XCTAssertEqual(try Data(contentsOf: inbox.appending(path: "다른 Mac/zshenv")), body)
        XCTAssertEqual(contents(home), [ScreenFileInbox.folderName])
        XCTAssertFalse(FileManager.default.fileExists(atPath: home.appending(path: ".zshenv").path))

        for bad in [inbox.appending(path: ".."), URL(fileURLWithPath: inbox.path + "/.."), inbox,
                    inbox.appending(path: "a/b"), inbox.appending(path: "."), home.appending(path: "다른 곳/x"),
                    inbox.appending(path: ".숨김"), inbox.appending(path: " 공백")] {
            XCTAssertFalse(ScreenFileInbox.isMacFolder(bad), bad.path)
            let writer = ScreenFileInbox(folder: bad, agent: "검사", freeSpace: { _ in .max })
            XCTAssertEqual(writer.offer(id: 1, size: 1, name: "zshenv"), .writeFailed, bad.path)
            XCTAssertNil(writer.arrivingID)
        }
        XCTAssertEqual(contents(home), [ScreenFileInbox.folderName], "nothing written above the inbox")
        XCTAssertEqual(contents(inbox), ["다른 Mac"], "nor any new folder in it")
        XCTAssertEqual(contents(inbox.appending(path: "다른 Mac")), ["zshenv"])
    }

    /// A file that answers its second read only when the check lets it: a share that stopped answering, or a file a file
    /// provider is still downloading.
    private final class StuckFile: ScreenFilePullReadable, @unchecked Sendable {
        let name = "느린 파일.bin"
        let size = UInt64(ScreenFileMessage.chunkSize * 8)
        let gate = DispatchSemaphore(value: 0)
        let reads = Collector<Int>()

        func read(upToCount count: Int) -> ScreenFilePullRead {
            reads.add(count)
            if reads.all.count == 2 { gate.wait() }
            return .bytes(Data(count: count))
        }
    }

    /// The Screen's actor keeps answering while its disk hangs: the Viewer's cancel is heard, a new request is taken and
    /// the session can end at once; the hung read finishes later on its own and what it read is dropped. 2026-11-22 review:
    /// reads ran on the actor, which VideoPump awaits from the one loop that also carries input, so remote input froze too.
    /// Probes run in tasks of their own, so a regression fails here instead of hanging the run.
    func testACancelIsHeardWhileTheDiskHangs() async throws {
        let stuck = StuckFile()
        defer { stuck.gate.signal() }
        let picks = Collector<Bool>()
        let wire = wired(open: { _ in stuck }) {
            picks.add(true)
            return picks.all.count == 1 ? [URL(fileURLWithPath: "/느린 파일.bin")] : nil
        }
        let folder = ScreenFileInbox.folder(forSender: "1호", home: root)
        let pulling = Task { await wire.receiver.pull(into: folder) { _ in } }
        try await waitUntil { stuck.reads.all.count == 2 }
        await wire.receiver.cancel()
        let result = try await within(3) { await pulling.value }
        XCTAssertEqual(result?.end, .cancelled)
        // Heard while the read still hangs: the request is over, so a new one is taken rather than answered busy.
        let host = wire.host!
        let answers = Collector<[ScreenFileMessage]>()
        let probing = Task {
            while !Task.isCancelled {
                let answer = await host.receive(.pull(id: 99), allowed: { true }, send: { _ in })
                answers.add(answer)
                if answer.isEmpty { return }
                try? await Task.sleep(for: .milliseconds(10))
            }
        }
        defer { probing.cancel() }
        try await waitUntil(3) { answers.all.last == [] }
        // The hung pull gave way: the new request reached its panel (closed at once, so it ends as cancelled).
        try await waitUntil(3) { picks.all.count == 2 }
        let ended = Collector<Bool>()
        Task { await host.sessionEnded(); ended.add(true) }
        try await waitUntil(3) { !ended.all.isEmpty }
        let chunks = { wire.toViewer.all.filter { if case .pullChunk = $0 { true } else { false } }.count }
        XCTAssertEqual(stuck.reads.all.count, 2)
        XCTAssertEqual(chunks(), 1, "the hung read sent nothing")
        stuck.gate.signal()
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(stuck.reads.all.count, 2, "nothing read after it")
        XCTAssertEqual(chunks(), 1, "and what it read was dropped")
        XCTAssertEqual(contents(folder), [])

        // An open that hangs: the same.
        let opening = DispatchSemaphore(value: 0), entered = Collector<Bool>()
        defer { opening.signal() }
        let slow = wired(open: { _ in entered.add(true); opening.wait(); return nil }) { [URL(fileURLWithPath: "/a")] }
        let second = Task { await slow.receiver.pull(into: folder) { _ in } }
        try await waitUntil { !entered.all.isEmpty }
        await slow.receiver.cancel()
        _ = try await within(3) { await second.value }
        let slowHost = slow.host!
        let gone = Collector<Bool>()
        Task { await slowHost.sessionEnded(); gone.add(true) }
        try await waitUntil(3) { !gone.all.isEmpty }
        XCTAssertTrue(slow.toViewer.all.isEmpty, "nothing was sent, not even what was picked")
    }

    // MARK: Through the session

    private func channels(files: Bool = true, pull: Bool) -> (SecureChannel, SecureChannel) {
        let toMac = SymmetricKey(data: Data(repeating: 0x41, count: 32)), toViewer = SymmetricKey(data: Data(repeating: 0x52, count: 32))
        return (SecureChannel(role: .device, sendKey: toMac, receiveKey: toViewer, version: 6, supportsFiles: files, supportsFilePull: pull),
                SecureChannel(role: .mac, sendKey: toViewer, receiveKey: toMac, version: 6, supportsFiles: files, supportsFilePull: pull))
    }

    func testAPullThroughTheSessionAndAPauseThatStopsIt() async throws {
        let (viewerChannel, macChannel) = channels(pull: true)
        let (viewerEnd, macEnd) = framePipe()
        let viewer = ScreenViewer(connection: SecureConnection(framed: viewerEnd, channel: viewerChannel))
        let mac = SecureConnection(framed: macEnd, channel: macChannel)
        let samples = Collector<PhysicalInputSnapshot>()
        samples.add(.init(available: true))
        let receiver = InputReceiver(physicalInput: { samples.all.last! }, inject: { _ in })
        let (report, reportData) = try file("보고서.pdf", bytes: ScreenFileMessage.chunkSize * 3 + 1)
        let panels = Collector<Bool>(), closed = Collector<Bool>()
        let host = ScreenFilePullHost(timeout: .seconds(5), watchInterval: .milliseconds(20)) { [report] in
            panels.add(true)
            if panels.all.count == 1 { return [report] }
            while !Task.isCancelled { try? await Task.sleep(for: .milliseconds(5)) }
            closed.add(true)
            return nil
        }
        let pump = VideoPump(connection: mac, input: receiver, encoderFactory: EncoderShop().factory)
        let running = Task { try await pump.run(features: SessionFeatures(grant: .control, filePull: host)) }
        let watching = Task { for try await _ in viewer.pictures() {} }
        defer { watching.cancel(); running.cancel(); mac.close() }
        XCTAssertTrue(viewer.pullsFiles)
        let folder = ScreenFileInbox.folder(forSender: "1호 Mac", home: root)
        let result = try await within(10) { await viewer.pullFiles(into: folder) { _ in } }
        XCTAssertNil(result?.end)
        XCTAssertEqual(result?.saved.map(\.lastPathComponent), ["보고서.pdf"])
        XCTAssertEqual(try Data(contentsOf: folder.appending(path: "보고서.pdf")), reportData)
        XCTAssertTrue(quarantined(folder.appending(path: "보고서.pdf")))

        // 「원격 입력 멈추기」 at the Mac while its panel is open: the panel closes and the Viewer hears why.
        let second = Task { await viewer.pullFiles(into: folder) { _ in } }
        try await waitUntil { panels.all.count == 2 }
        samples.add(.init(available: true, heldAtMac: true))
        try await waitUntil(5) { !closed.all.isEmpty }
        let paused = try await within(5) { await second.value }
        XCTAssertEqual(paused?.end, .stopped(.notAllowed))
        // Held, it does not open again.
        let held = try await within(5) { await viewer.pullFiles(into: folder) { _ in } }
        XCTAssertEqual(held?.end, .stopped(.notAllowed))
        XCTAssertEqual(panels.all.count, 2)
        XCTAssertEqual(contents(folder), ["보고서.pdf"])
        await viewer.close()
    }

    func testAViewOnlySessionNeverOpensThePanel() async throws {
        let (viewerChannel, macChannel) = channels(pull: true)
        let (viewerEnd, macEnd) = framePipe()
        let viewer = ScreenViewer(connection: SecureConnection(framed: viewerEnd, channel: viewerChannel))
        let mac = SecureConnection(framed: macEnd, channel: macChannel)
        let panels = Collector<Bool>()
        let host = ScreenFilePullHost { panels.add(true); return nil }
        // No input receiver: the session may only watch.
        let pump = VideoPump(connection: mac, encoderFactory: EncoderShop().factory)
        let running = Task { try await pump.run(features: SessionFeatures(grant: .view, filePull: host)) }
        let watching = Task { for try await _ in viewer.pictures() {} }
        defer { watching.cancel(); running.cancel(); mac.close() }
        let inbox = root.appending(path: "in")
        let result = try await within(5) { await viewer.pullFiles(into: inbox) { _ in } }
        XCTAssertEqual(result?.end, .stopped(.notAllowed))
        XCTAssertTrue(panels.all.isEmpty)
        await viewer.close()
    }

    /// The Screen's receiver of sent files, standing in: keeps whether each offer came while files were allowed.
    private final class OfferGate: ScreenFileReceiving {
        let allowed = Collector<Bool>()
        func receive(_ message: ScreenFileMessage, allowed: Bool) async -> [ScreenFileMessage] {
            guard case .offer(let id, _, _) = message else { return [] }
            self.allowed.add(allowed)
            return [.refused(id: id, allowed ? .busy : .notAllowed)]
        }
        func sessionEnded() async {}
    }

    /// 「보기만」 at the Mac reads to the session's receiver as input protection gone (ScreenSessionInputHold.apply sets
    /// `available` false). Like 「원격 입력 멈추기」 it closes a pull's panel, opens no other, and refuses sent files
    /// (2026-11-22 review: both paths read only the pause, so 「보기만」 stopped neither).
    func testViewOnlyAtTheMacStopsAPullAndRefusesSentFiles() async throws {
        let (viewerChannel, macChannel) = channels(pull: true)
        let (viewerEnd, macEnd) = framePipe()
        let device = SecureConnection(framed: viewerEnd, channel: viewerChannel)
        let mac = SecureConnection(framed: macEnd, channel: macChannel)
        let samples = Collector<PhysicalInputSnapshot>()
        samples.add(.init(available: true))
        let receiver = InputReceiver(physicalInput: { samples.all.last! }, inject: { _ in })
        let gate = OfferGate()
        let panels = Collector<Bool>(), closed = Collector<Bool>()
        let host = ScreenFilePullHost(timeout: .seconds(5), watchInterval: .milliseconds(20)) {
            panels.add(true)
            while !Task.isCancelled { try? await Task.sleep(for: .milliseconds(5)) }
            closed.add(true)
            return nil
        }
        let pump = VideoPump(connection: mac, input: receiver, encoderFactory: EncoderShop().factory)
        let running = Task { try await pump.run(features: SessionFeatures(grant: .control, files: gate, filePull: host)) }
        defer { running.cancel(); device.close(); mac.close() }
        try await device.send(.file, ScreenFileMessage.offer(id: 1, size: 1, name: "a").encoded)
        try await device.send(.file, ScreenFileMessage.pull(id: 7).encoded)
        try await waitUntil { gate.allowed.all.count == 1 && panels.all.count == 1 }
        XCTAssertEqual(gate.allowed.all, [true])
        XCTAssertTrue(receiver.allowsFiles)

        samples.add(.init(available: false))
        try await waitUntil(5) { !closed.all.isEmpty }
        XCTAssertFalse(receiver.allowsFiles)
        try await device.send(.file, ScreenFileMessage.pull(id: 8).encoded)
        try await device.send(.file, ScreenFileMessage.offer(id: 2, size: 1, name: "b").encoded)
        try await waitUntil { gate.allowed.all.count == 2 }
        XCTAssertEqual(gate.allowed.all, [true, false])
        XCTAssertEqual(panels.all.count, 1, "no panel while only watching")
        // Merely using this Mac's mouse pauses input for a moment, not files.
        let moving = Collector<PhysicalInputSnapshot>()
        moving.add(.init(available: true, lastEvent: .now))
        let busy = InputReceiver(physicalInput: { moving.all.last! }, inject: { _ in })
        _ = busy.checkLocalInput(at: .now)
        XCTAssertTrue(busy.isPaused)
        XCTAssertTrue(busy.allowsFiles)
    }

    func testPullTagsEndASessionThatDidNotAgreeToThem() async throws {
        // The Viewer: files agreed, pulls not. It cannot ask, and a pull record from the Mac ends the session.
        do {
            let (viewerChannel, macChannel) = channels(pull: false)
            let (viewerEnd, macEnd) = framePipe()
            let viewer = ScreenViewer(connection: SecureConnection(framed: viewerEnd, channel: viewerChannel))
            let mac = SecureConnection(framed: macEnd, channel: macChannel)
            defer { mac.close() }
            XCTAssertTrue(viewer.acceptsFiles)
            XCTAssertFalse(viewer.pullsFiles)
            let none = await viewer.pullFiles(into: root.appending(path: "in")) { _ in }
            XCTAssertNil(none)
            let watching = Task { for try await _ in viewer.pictures() {} }
            // A sent-file answer first: the session takes it, so what ends it next is the pull record alone.
            try await mac.send(.file, ScreenFileMessage.accepted(id: 1).encoded)
            try await mac.send(.file, ScreenFileMessage.pullPicked(id: 1, count: 1, skipped: 0).encoded)
            do { try await within(3) { try await watching.value }; XCTFail("a pull record on a channel without pulls must end the session") }
            catch ScreenControlWireError.malformed {}
            await viewer.close()
        }
        // The Screen: a pull request on a channel without pulls ends the session, panel or not.
        do {
            let (viewerChannel, macChannel) = channels(pull: false)
            let (viewerEnd, macEnd) = framePipe()
            let device = SecureConnection(framed: viewerEnd, channel: viewerChannel)
            let mac = SecureConnection(framed: macEnd, channel: macChannel)
            defer { device.close(); mac.close() }
            let panels = Collector<Bool>()
            let pump = VideoPump(connection: mac, input: InputReceiver(inject: { _ in }), encoderFactory: EncoderShop().factory)
            let running = Task { try await pump.run(features: SessionFeatures(grant: .control, filePull: ScreenFilePullHost { panels.add(true); return nil })) }
            try await device.send(.file, ScreenFileMessage.cancel(id: 1).encoded)
            try await device.send(.file, ScreenFileMessage.pull(id: 1).encoded)
            do { try await within(3) { try await running.value }; XCTFail("a pull record on a channel without pulls must end the session") }
            catch ScreenControlWireError.malformed {}
            XCTAssertTrue(panels.all.isEmpty)
        }
        // Agreed on the channel, but this Screen gives no pulls: it says no, and the session goes on.
        do {
            let (viewerChannel, macChannel) = channels(pull: true)
            let (viewerEnd, macEnd) = framePipe()
            let viewer = ScreenViewer(connection: SecureConnection(framed: viewerEnd, channel: viewerChannel))
            let mac = SecureConnection(framed: macEnd, channel: macChannel)
            let pump = VideoPump(connection: mac, input: InputReceiver(inject: { _ in }), encoderFactory: EncoderShop().factory)
            let running = Task { try await pump.run(features: SessionFeatures(grant: .control)) }
            let watching = Task { for try await _ in viewer.pictures() {} }
            defer { watching.cancel(); running.cancel(); mac.close() }
            let inbox = root.appending(path: "in")
            let result = try await within(5) { await viewer.pullFiles(into: inbox) { _ in } }
            XCTAssertEqual(result?.end, .stopped(.notAllowed))
            await viewer.close()
        }
    }
}
#endif
