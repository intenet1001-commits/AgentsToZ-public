#if os(macOS)
import CryptoKit
import Darwin
import Foundation
import XCTest
@testable import ScreenControlCore
@testable import ScreenHost

/// The Viewer's sender against the Screen's real receiver in a temporary folder: files arrive whole, marked, never over
/// another file, and only while allowed. No session, network or keychain.
final class ScreenFileReceiverTests: XCTestCase {
    private var root: URL!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appending(path: "atz-files-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: root) }

    private final class Wire: @unchecked Sendable {
        var sender: ScreenFileSender?
        var allowed = true
        var tamper: ((ScreenFileMessage) -> ScreenFileMessage)?
        var sent: [ScreenFileMessage] = []
    }

    /// A sender wired straight to `receiver`, as VideoPump and ScreenViewer carry the records.
    private func pair(_ receiver: ScreenFileReceiver) -> (ScreenFileSender, Wire) {
        let wire = Wire()
        let sender = ScreenFileSender(timeout: .seconds(5)) { data in
            var message = try ScreenFileMessage(decoding: data)
            if let tamper = wire.tamper { message = tamper(message) }
            wire.sent.append(message)
            for reply in await receiver.receive(message, allowed: wire.allowed) { await wire.sender?.replies.deliver(reply) }
        }
        wire.sender = sender
        return (sender, wire)
    }

    private func file(_ name: String, bytes: Int) throws -> (URL, Data) {
        let data = Data((0..<bytes).map { UInt8(truncatingIfNeeded: $0 &* 31) })
        let url = root.appending(path: "source").appending(path: name)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url)
        return (url, data)
    }

    func testFilesArriveWholeQuarantinedAndNeverReplaceAnother() async throws {
        let folder = ScreenFileReceiver.folder(forSender: "3호 Mac", home: root)
        let saved = Saved()
        let receiver = ScreenFileReceiver(folder: folder, freeSpace: { _ in Int64.max }) { saved.add($0) }
        let (sender, wire) = pair(receiver)
        let (big, bigData) = try file("영상 자료.mov", bytes: ScreenFileMessage.chunkSize * 9 + 17)
        let (empty, _) = try file("빈 파일.txt", bytes: 0)
        let results = await sender.send([big, empty, big]) { _ in }
        XCTAssertEqual(results, [.saved(id: 1, name: "영상 자료.mov"), .saved(id: 2, name: "빈 파일.txt"), .saved(id: 3, name: "영상 자료 2.mov")])
        XCTAssertEqual(try Data(contentsOf: folder.appending(path: "영상 자료.mov")), bigData)
        XCTAssertEqual(try Data(contentsOf: folder.appending(path: "영상 자료 2.mov")), bigData)
        XCTAssertEqual(folder.deletingLastPathComponent().lastPathComponent, "AgentsToZ 받은 파일")
        XCTAssertEqual(saved.urls.map(\.lastPathComponent), ["영상 자료.mov", "빈 파일.txt", "영상 자료 2.mov"])
        for url in saved.urls {
            XCTAssertGreaterThan(getxattr(url.path, "com.apple.quarantine", nil, 0, 0, XATTR_NOFOLLOW), 0, url.lastPathComponent)
        }
        // No part file is left behind, and no more than the window was ever in flight.
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path).filter { $0.hasPrefix(".") }, [])
        var inFlight = 0, most = 0
        for message in wire.sent {
            if case .chunk = message { inFlight += 1; most = max(most, inFlight) }
            if case .finish = message { inFlight = 0 }
        }
        XCTAssertLessThanOrEqual(most, 10)
    }

    func testRefusalsKeepNothing() async throws {
        let folder = ScreenFileReceiver.folder(forSender: "1호", home: root)
        let receiver = ScreenFileReceiver(folder: folder, freeSpace: { _ in Int64.max })
        let (sender, wire) = pair(receiver)
        let (url, _) = try file("a.bin", bytes: ScreenFileMessage.chunkSize * 3)

        wire.allowed = false
        let refused = await sender.send([url]) { _ in }
        XCTAssertEqual(refused, [.refused(.notAllowed)])

        wire.allowed = true
        wire.tamper = { message in
            guard case let .finish(id, _) = message else { return message }
            return .finish(id: id, sha256: Data(repeating: 0, count: 32))
        }
        let corrupted = await sender.send([url]) { _ in }
        XCTAssertEqual(corrupted, [.refused(.corrupted)])
        wire.tamper = nil

        let full = ScreenFileReceiver(folder: folder, freeSpace: { _ in 10 })
        let (tight, _) = pair(full)
        let noSpace = await tight.send([url]) { _ in }
        XCTAssertEqual(noSpace, [.refused(.noSpace)])

        let folderOnly = root.appending(path: "source")
        let folderResult = await sender.send([folderOnly]) { _ in }
        XCTAssertEqual(folderResult?.count, 1)
        if case .failed = folderResult?.first {} else { XCTFail("a folder is not sent") }

        let left = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        XCTAssertEqual(left, [], "refused files leave nothing, not even a part file")
    }

    func testHoldingInputMidFileStopsItAndAnEndedSessionCleansUp() async throws {
        let folder = ScreenFileReceiver.folder(forSender: "2호", home: root)
        let receiver = ScreenFileReceiver(folder: folder, freeSpace: { _ in Int64.max })
        let accepted = await receiver.receive(.offer(id: 1, size: 10, name: "x.txt"), allowed: true)
        XCTAssertEqual(accepted, [.accepted(id: 1)])
        await expect(receiver, .offer(id: 2, size: 10, name: "y.txt"), allowed: true, [.refused(id: 2, .busy)])
        await expect(receiver, .chunk(id: 1, offset: 0, data: Data(count: 4)), allowed: true, [.received(id: 1, bytes: 4)])
        await expect(receiver, .chunk(id: 1, offset: 9, data: Data(count: 1)), allowed: true, [.refused(id: 1, .outOfOrder)])
        await expect(receiver, .chunk(id: 1, offset: 4, data: Data(count: 1)), allowed: true, [], "late chunk of a gone file")
        await expect(receiver, .offer(id: 3, size: 10, name: "z.txt"), allowed: true, [.accepted(id: 3)])
        await expect(receiver, .chunk(id: 3, offset: 0, data: Data(count: 4)), allowed: false, [.refused(id: 3, .notAllowed)])
        await expect(receiver, .offer(id: 4, size: 10, name: "w.txt"), allowed: true, [.accepted(id: 4)])
        await receiver.sessionEnded()
        XCTAssertEqual((try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [], [])
        await expect(receiver, .offer(id: 5, size: 1, name: ".."), allowed: true, [.refused(id: 5, .badName)])
    }

    func testOpenOpensOnlyWhatThisSessionSavedAndOnlyDocuments() async throws {
        let folder = ScreenFileReceiver.folder(forSender: "3호", home: root)
        let shown = Shown()
        let receiver = ScreenFileReceiver(folder: folder, freeSpace: { _ in Int64.max }, present: { shown.add($0) })
        let (sender, wire) = pair(receiver)
        let (doc, _) = try file("보고서.pdf", bytes: 100)
        let (script, _) = try file("설치.command", bytes: 20)
        let sent = await sender.send([doc, script]) { _ in }
        XCTAssertEqual(sent, [.saved(id: 1, name: "보고서.pdf"), .saved(id: 2, name: "설치.command")])

        let opened = await sender.show(1, open: true)
        XCTAssertEqual(opened, .success(true))
        let scriptShown = await sender.show(2, open: true)
        XCTAssertEqual(scriptShown, .success(false), "a script is shown in Finder, never opened")
        let all = await sender.show(2, open: false)
        XCTAssertEqual(all, .success(false))
        XCTAssertEqual(shown.list, [.open(folder.appending(path: "보고서.pdf")), .reveal([folder.appending(path: "설치.command")]),
                                    .reveal([folder.appending(path: "보고서.pdf"), folder.appending(path: "설치.command")])])

        let unknown = await sender.show(9, open: true)
        XCTAssertEqual(unknown, .failure(.refused(.notFound)), "only ids this session saved")
        try FileManager.default.removeItem(at: folder.appending(path: "보고서.pdf"))
        let gone = await sender.show(1, open: true)
        XCTAssertEqual(gone, .failure(.refused(.notFound)))
        wire.allowed = false
        let held = await sender.show(2, open: true)
        XCTAssertEqual(held, .failure(.refused(.notAllowed)))
        XCTAssertEqual(shown.list.count, 3, "nothing more was opened or shown")
    }

    func testOnlyDocumentKindsOpenDirectly() {
        for name in ["a.pdf", "b.png", "c.mov", "d.txt", "e.docx", "f.zip", "g.key", "h.mp3", "i.csv"] {
            XCTAssertTrue(ScreenFileOpening.opensDirectly(URL(fileURLWithPath: "/x/\(name)")), name)
        }
        for name in ["a.command", "b.sh", "c.app", "d.pkg", "e.dmg", "f.scpt", "g.webloc", "h.terminal", "i.shortcut",
                     "j.mobileconfig", "k.jar", "l.py", "m.workflow", "n", "o.unknownext"] {
            XCTAssertFalse(ScreenFileOpening.opensDirectly(URL(fileURLWithPath: "/x/\(name)")), name)
        }
    }

    private func expect(_ receiver: ScreenFileReceiver, _ message: ScreenFileMessage, allowed: Bool, _ want: [ScreenFileMessage],
                        _ note: String = "", line: UInt = #line) async {
        let got = await receiver.receive(message, allowed: allowed)
        XCTAssertEqual(got, want, note, line: line)
    }

    /// The Screen takes no Mac's name and no file's name as a path either: the same rules as 가져오기 (ScreenFileInbox).
    /// 2026-11-22 review: a Viewer Mac named 「. ..」 made this folder `~`, and a sent 「. .zshenv」 became `~/.zshenv`.
    func testStrangeNamesNeverLeaveTheInbox() async throws {
        let home = root.appending(path: "home")
        let inbox = home.appending(path: ScreenFileInbox.folderName)
        for name in [". ..", ". .x", " . .x", "..", ".", "a/../b"] {
            let folder = ScreenFileReceiver.folder(forSender: name, home: home)
            XCTAssertEqual(folder.deletingLastPathComponent().path, inbox.path, name)
            XCTAssertTrue(ScreenFileInbox.isMacFolder(folder), name)
        }
        let folder = ScreenFileReceiver.folder(forSender: ". ..", home: home)
        XCTAssertEqual(folder.lastPathComponent, "다른 Mac")
        let receiver = ScreenFileReceiver(folder: folder, freeSpace: { _ in Int64.max })
        let body = Data([0x41])
        var saved: [String] = [], refused: [String] = []
        for (index, name) in [". ..", ". .x", " . .x", "..", ".", "a/../b", ". .zshenv"].enumerated() {
            let id = UInt32(index + 1)
            let offer = await receiver.receive(.offer(id: id, size: 1, name: name), allowed: true)
            if offer == [.refused(id: id, .badName)] { refused.append(name); continue }
            XCTAssertEqual(offer, [.accepted(id: id)], name)
            _ = await receiver.receive(.chunk(id: id, offset: 0, data: body), allowed: true)
            let done = await receiver.receive(.finish(id: id, sha256: Data(SHA256.hash(data: body))), allowed: true)
            guard case .saved(_, let placed)? = done.first else { XCTFail("\(name): \(done)"); continue }
            saved.append(placed)
        }
        XCTAssertEqual(refused, [". ..", "..", "."])
        XCTAssertEqual(saved, ["x", "x 2", "a-..-b", "zshenv"])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: home.path), [ScreenFileInbox.folderName])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: inbox.path), ["다른 Mac"])
        XCTAssertFalse(FileManager.default.fileExists(atPath: home.appending(path: ".zshenv").path))
        // A receiver handed a folder spelled any other way writes nothing, there or above it.
        let above = ScreenFileReceiver(folder: inbox.appending(path: ".."), freeSpace: { _ in Int64.max })
        let answer = await above.receive(.offer(id: 9, size: 1, name: "zshenv"), allowed: true)
        XCTAssertEqual(answer, [.refused(id: 9, .writeFailed)])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: home.path), [ScreenFileInbox.folderName])
    }

    /// 「보기만」 and 「직접 하기」 on the session bar both turn files off for the session's receiver, through the same hold
    /// that turns remote input off (VideoPump reads `allowsFiles` for files coming in and going out).
    func testTheSessionBarsHoldsTurnFilesOff() {
        for press in [{ (hold: ScreenSessionInputHold) in hold.lowerToView() }, { $0.pause() }] {
            let hold = ScreenSessionInputHold()
            let receiver = InputReceiver(physicalInput: { hold.apply(.init(available: true)) }, inject: { _ in })
            _ = receiver.checkLocalInput(at: .now)
            XCTAssertTrue(receiver.allowsFiles)
            press(hold)
            _ = receiver.checkLocalInput(at: .now)
            XCTAssertFalse(receiver.allowsFiles, "\(hold.mode)")
        }
    }

    /// 가져오기's panel on this Mac says which Mac the picked files go to, and what it sends (ScreenFilePullPanel).
    @MainActor
    func testThePullPanelNamesTheMacItSendsTo() {
        let message = ScreenFilePullPanel.message(receiver: "3호 Mac")
        XCTAssertTrue(message.contains("「3호 Mac」에 보냅니다"))
        XCTAssertTrue(message.contains("파일만") && message.contains("\(ScreenFileMessage.maxPullFiles)개") && message.contains("4GB"))
        XCTAssertEqual(ScreenFilePullPanel.title(receiver: "3호 Mac"), "「3호 Mac」에 파일 보내기")
    }

    func testALinkedFolderIsNotWrittenThrough() async throws {
        let base = root.appending(path: "AgentsToZ 받은 파일")
        try FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        let elsewhere = root.appending(path: "elsewhere")
        try FileManager.default.createDirectory(at: elsewhere, withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: base.appending(path: "1호"), withDestinationURL: elsewhere)
        let receiver = ScreenFileReceiver(folder: ScreenFileReceiver.folder(forSender: "1호", home: root), freeSpace: { _ in Int64.max })
        await expect(receiver, .offer(id: 1, size: 1, name: "a"), allowed: true, [.refused(id: 1, .writeFailed)])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: elsewhere.path), [])
    }
}

private final class Shown: @unchecked Sendable {
    private let lock = NSLock()
    private var items: [ScreenFilePresentation] = []
    func add(_ item: ScreenFilePresentation) { lock.lock(); items.append(item); lock.unlock() }
    var list: [ScreenFilePresentation] { lock.lock(); defer { lock.unlock() }; return items }
}

private final class Saved: @unchecked Sendable {
    private let lock = NSLock()
    private var list: [URL] = []
    func add(_ url: URL) { lock.lock(); list.append(url); lock.unlock() }
    var urls: [URL] { lock.lock(); defer { lock.unlock() }; return list }
}
#endif
