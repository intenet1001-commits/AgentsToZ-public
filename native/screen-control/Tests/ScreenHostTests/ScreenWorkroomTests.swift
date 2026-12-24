#if os(macOS)
import CryptoKit
import Foundation
import LocalAuthentication
import Security
@testable import ScreenControlCore
@testable import ScreenHost
import XCTest

// The Screen-registered Workroom at the Screen app (docs/claude/screen-workroom.md, design commit C2, owner decisions 2·8):
// the three keychain items, the per-phone 「워크룸에도 쓰기」 switch (opt-out, default on), every point that raises the epoch,
// the live item, remote-stop readiness, the Workroom session notes as the remote-stop fallback holder, and the two CLI entries
// against the shared vectors (tests/fixtures/screen-workroom-direct-vectors.json). Memory stores only: nothing here reads the
// person's keychain, polls a relay or reads the main app's outboxes.

// MARK: - Shared vectors

private struct WorkroomVectors {
    let raw: [String: Any]
    init() throws {
        // …/native/screen-control/Tests/ScreenHostTests/ThisFile.swift → the repository root, five levels up.
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { url.deleteLastPathComponent() }
        let data = try Data(contentsOf: url.appending(path: "tests/fixtures/screen-workroom-direct-vectors.json"))
        raw = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
    func string(_ section: String, _ key: String) throws -> String {
        try XCTUnwrap((raw[section] as? [String: Any])?[key] as? String, "\(section).\(key)")
    }
    func number(_ section: String, _ key: String) throws -> UInt64 {
        try XCTUnwrap(((raw[section] as? [String: Any])?[key] as? NSNumber)?.uint64Value, "\(section).\(key)")
    }
    func bytes(_ section: String, _ key: String) throws -> Data { try XCTUnwrap(Data(workroomHex: try string(section, key))) }
    var macKey: P256.Signing.PrivateKey { get throws { try P256.Signing.PrivateKey(rawRepresentation: try bytes("keys", "macPrivateScalar")) } }
    /// The vector fingerprints whose keys are valid points: the device's, then the controller key's (the verdict's two rows).
    func validKey(_ fingerprint: String) throws -> P256.Signing.PublicKey {
        let rows = try XCTUnwrap((raw["fingerprints"] as? [String: Any])?["valid"] as? [[String: String]])
        let row = try XCTUnwrap(rows.first { $0["fingerprint"] == fingerprint })
        return try P256.Signing.PublicKey(x963Representation: try XCTUnwrap(Data(workroomHex: try XCTUnwrap(row["x963"]))))
    }
}

private extension Data {
    init?(workroomHex text: String) {
        guard text.utf8.count % 2 == 0 else { return nil }
        var out = Data()
        var index = text.startIndex
        while index < text.endIndex {
            let next = text.index(index, offsetBy: 2)
            guard let byte = UInt8(text[index..<next], radix: 16) else { return nil }
            out.append(byte)
            index = next
        }
        self = out
    }
}

private struct VectorSigner: TranscriptSigner, @unchecked Sendable {
    let key: P256.Signing.PrivateKey
    var publicKey: P256.Signing.PublicKey { key.publicKey }
    func signature(for data: Data) async throws -> P256.Signing.ECDSASignature { try key.signature(for: data) }
}

private func milliseconds(_ date: Date) -> UInt64 { UInt64((date.timeIntervalSince1970 * 1000).rounded(.down)) }

/// A mailbox note as the sidecar writes it: `openedAt` is the session's first authorize, `at` when this note was written.
private func noteText(_ kind: String, _ deviceID: String, openedAt: Date, at: Date? = nil) -> String {
    "{\"version\":1,\"kind\":\"\(kind)\",\"deviceFp\":\"\(deviceID)\",\"openedAt\":\(milliseconds(openedAt)),\"at\":\(milliseconds(at ?? openedAt))}"
}

private func openedNote(_ deviceID: String, openedAt: Date, at: Date? = nil) -> ScreenWorkroomNote? {
    ScreenWorkroomNote.decode(Data(noteText("workroom-opened", deviceID, openedAt: openedAt, at: at).utf8))
}

/// The note the sidecar writes when the session opens: written at the moment it opened.
private func openedNote(_ deviceID: String, at date: Date) -> ScreenWorkroomNote? { openedNote(deviceID, openedAt: date) }

private func closedNote(_ deviceID: String, openedAt: Date, at: Date) -> ScreenWorkroomNote? {
    ScreenWorkroomNote.decode(Data(noteText("workroom-closed", deviceID, openedAt: openedAt, at: at).utf8))
}

// MARK: - Items

final class ScreenWorkroomItemTests: XCTestCase {
    func testOptOutIsAbsentForEveryPhoneAndStrictWhenPresent() throws {
        let items = HostTestItems(), store = ScreenStore(items: items)
        let fp = String(repeating: "ab", count: 32)
        XCTAssertTrue(try store.workroomOptOut().isEnabled(fp), "no item: every phone is on (decision 2)")
        let off = try store.updateWorkroomOptOut { $0.disable(fp, at: Date(timeIntervalSince1970: 1_796_601_600)) }
        XCTAssertFalse(off.isEnabled(fp))
        XCTAssertEqual(String(decoding: try XCTUnwrap(items.read(ScreenWorkroomItems.devices)), as: UTF8.self),
                       "{\"v\":1,\"disabled\":{\"\(fp)\":{\"disabledAt\":1796601600000}}}")
        XCTAssertEqual(try store.workroomOptOut(), off)
        let corrupt = [
            "{\"v\":1}", "{\"v\":2,\"disabled\":{}}", "{\"v\":1,\"disabled\":{},\"extra\":1}", "{\"v\":1,\"disabled\":[]}",
            "{\"v\":1,\"disabled\":{\"\(fp.uppercased())\":{\"disabledAt\":1}}}", "{\"v\":1,\"disabled\":{\"\(fp)\":{\"disabledAt\":0}}}",
            "{\"v\":1,\"disabled\":{\"\(fp)\":{\"disabledAt\":1,\"by\":\"x\"}}}", "{\"v\":1,\"disabled\":{\"\(fp)\":{\"disabledAt\":true}}}",
            "{\"v\":\"1\",\"disabled\":{}}", "[]", "not json",
        ]
        for text in corrupt {
            try items.write(ScreenWorkroomItems.devices, Data(text.utf8))
            XCTAssertThrowsError(try store.workroomOptOut(), "a list that is not exactly the format never reads as 「none switched off」: \(text)")
        }
        items.failReads([ScreenWorkroomItems.devices])
        XCTAssertThrowsError(try store.workroomOptOut(), "an unreadable list is not an empty one")
    }

    func testEpochOnlyGoesUpAndFailsClosed() throws {
        let items = HostTestItems(), store = ScreenStore(items: items)
        XCTAssertEqual(try store.workroomEpoch(), 0, "absent: 0")
        XCTAssertEqual(try store.raiseWorkroomEpoch(), 1)
        XCTAssertEqual(try store.raiseWorkroomEpoch(), 2)
        XCTAssertEqual(String(decoding: try XCTUnwrap(items.read(ScreenWorkroomItems.epoch)), as: UTF8.self), "{\"v\":1,\"epoch\":2}")
        for text in ["{\"v\":1}", "{\"v\":1,\"epoch\":-1}", "{\"v\":1,\"epoch\":1.5}", "{\"v\":2,\"epoch\":1}", "{\"v\":1,\"epoch\":1,\"x\":0}"] {
            try items.write(ScreenWorkroomItems.epoch, Data(text.utf8))
            XCTAssertThrowsError(try store.workroomEpoch(), text)
            XCTAssertThrowsError(try store.raiseWorkroomEpoch(), "never restarts from 0 over an unreadable value: \(text)")
        }
        try items.write(ScreenWorkroomItems.epoch, Data("{\"v\":1,\"epoch\":5}".utf8))
        items.fail([ScreenWorkroomItems.epoch])
        XCTAssertThrowsError(try store.raiseWorkroomEpoch())
        XCTAssertEqual(try store.workroomEpoch(), 5)
    }

    func testLiveItemRoundTripsAndNamesItsProcess() throws {
        let items = HostTestItems(), store = ScreenStore(items: items)
        XCTAssertNil(try store.workroomLive())
        let process = try XCTUnwrap(ScreenWorkroomProcess.current(), "this process's boot session and start")
        XCTAssertTrue(ScreenWorkroomProcess.isRunning(process))
        XCTAssertFalse(ScreenWorkroomProcess.isRunning(ScreenWorkroomProcessID(bootId: process.bootId, pid: process.pid, start: process.start + 1)),
                       "the same pid started at another moment is another process")
        XCTAssertFalse(ScreenWorkroomProcess.isRunning(ScreenWorkroomProcessID(bootId: "00000000-0000-0000-0000-000000000000", pid: process.pid,
                                                                               start: process.start)), "another boot")
        let live = ScreenWorkroomLive(process: process, power: .on, pushReady: true, inputMonitor: .ready)
        try store.saveWorkroomLive(live)
        XCTAssertEqual(try store.workroomLive(), live)
        let text = String(decoding: try XCTUnwrap(items.read(ScreenWorkroomItems.live)), as: UTF8.self)
        XCTAssertEqual(text, "{\"v\":1,\"bootId\":\"\(process.bootId)\",\"pid\":\(process.pid),\"processStart\":\(process.start),"
                       + "\"power\":\"on\",\"pushReady\":true,\"inputMonitor\":\"ready\"}")
        try items.write(ScreenWorkroomItems.live, Data(text.replacingOccurrences(of: "\"ready\"", with: "\"maybe\"").utf8))
        XCTAssertThrowsError(try store.workroomLive())
        try items.write(ScreenWorkroomItems.live, Data(text.replacingOccurrences(of: "}", with: ",\"extra\":1}").utf8))
        XCTAssertThrowsError(try store.workroomLive(), "unknown key")
        // Narrowing is what a failed write must close over; widening is not.
        let off = ScreenWorkroomLive(process: process, power: .off, pushReady: true, inputMonitor: .ready)
        XCTAssertTrue(off.narrows(live))
        XCTAssertTrue(ScreenWorkroomLive(process: process, power: .on, pushReady: false, inputMonitor: .ready).narrows(live))
        XCTAssertTrue(ScreenWorkroomLive(process: process, power: .on, pushReady: true, inputMonitor: .held).narrows(live))
        XCTAssertFalse(live.narrows(off))
        XCTAssertFalse(off.narrows(nil), "nothing this process wrote reads as not running")
    }

    func testWorkroomNotesAreExactAndBounded() throws {
        let fp = String(repeating: "0f", count: 32)
        let note = try XCTUnwrap(ScreenWorkroomNote.decode(Data(
            "{\"version\":1,\"kind\":\"workroom-opened\",\"deviceFp\":\"\(fp)\",\"openedAt\":1796600000000,\"at\":1796601600000}".utf8)))
        XCTAssertEqual(note.kind, .opened)
        XCTAssertEqual(note.deviceID, fp)
        XCTAssertEqual(note.openedAt, Date(timeIntervalSince1970: 1_796_600_000))
        XCTAssertEqual(note.at, Date(timeIntervalSince1970: 1_796_601_600))
        let closed = try XCTUnwrap(ScreenWorkroomNote.decode(Data(
            "{\"version\":1,\"kind\":\"workroom-closed\",\"deviceFp\":\"\(fp)\",\"openedAt\":1796600000000,\"at\":1796601600000}".utf8)))
        XCTAssertEqual(closed.kind, .closed)
        XCTAssertEqual(closed.openedAt, note.openedAt, "the same session: device and the moment it opened")
        for text in ["{\"version\":1,\"kind\":\"workroom-opened\",\"deviceFp\":\"\(fp)\",\"at\":1}", // the C2 layout, without openedAt
                     "{\"version\":1,\"kind\":\"workroom-opened\",\"deviceFp\":\"\(fp)\",\"openedAt\":1}",
                     "{\"version\":1,\"kind\":\"workroom-opened\",\"deviceFp\":\"\(fp)\",\"openedAt\":1,\"at\":1,\"name\":\"x\"}",
                     "{\"version\":2,\"kind\":\"workroom-opened\",\"deviceFp\":\"\(fp)\",\"openedAt\":1,\"at\":1}",
                     "{\"version\":1,\"kind\":\"needs-answer\",\"deviceFp\":\"\(fp)\",\"openedAt\":1,\"at\":1}",
                     "{\"version\":1,\"kind\":\"workroom-ended\",\"deviceFp\":\"\(fp)\",\"openedAt\":1,\"at\":1}",
                     "{\"v\":1,\"kind\":\"workroom-opened\",\"deviceFp\":\"\(fp)\",\"openedAt\":1,\"at\":1}",
                     "{\"version\":1,\"kind\":\"workroom-opened\",\"deviceFp\":\"\(fp.uppercased())\",\"openedAt\":1,\"at\":1}",
                     "{\"version\":1,\"kind\":\"workroom-opened\",\"deviceFp\":\"\(fp)\",\"openedAt\":1,\"at\":\"1\"}",
                     "{\"version\":1,\"kind\":\"workroom-opened\",\"deviceFp\":\"\(fp)\",\"openedAt\":0,\"at\":1}",
                     "{\"version\":1,\"kind\":\"workroom-opened\",\"deviceFp\":\"\(fp)\",\"openedAt\":2,\"at\":1}", // written before it opened
                     "{\"version\":1,\"kind\":\"workroom-closed\",\"deviceFp\":\"\(fp)\",\"openedAt\":1.5,\"at\":2}",
                     "{\"version\":1,\"kind\":\"workroom-opened\",\"deviceFp\":\"\(fp)\",\"openedAt\":1,\"at\":1,\"pad\":\"\(String(repeating: "x", count: 160))\"}"] {
            XCTAssertNil(ScreenWorkroomNote.decode(Data(text.utf8)), text)
        }

        // Told to the other phones only while the session is new: a later note of the same session (a refresh) is not.
        let opened = Date(timeIntervalSince1970: 1_796_601_600)
        let first = try XCTUnwrap(openedNote(fp, at: opened))
        XCTAssertTrue(first.isNewlyOpened(at: opened.addingTimeInterval(120)))
        XCTAssertFalse(first.isNewlyOpened(at: opened.addingTimeInterval(121)), "older than a Screen connection's coalescing: not told again")
        let refresh = try XCTUnwrap(openedNote(fp, openedAt: opened, at: opened.addingTimeInterval(600)))
        XCTAssertFalse(refresh.isNewlyOpened(at: opened.addingTimeInterval(600)), "a refresh is the same session, not a new connection")

        // Current only within the idle window of the newest note (60 minutes and a 10-minute margin), never past the absolute
        // limit of the session (12 hours from when it opened), and never too far ahead of this Mac's clock.
        XCTAssertEqual(ScreenWorkroomNote.holderWindow, 70 * 60)
        XCTAssertEqual(ScreenWorkroomNote.refreshInterval, 10 * 60, "the sidecar's promise, well inside the window")
        XCTAssertTrue(first.isCurrent(at: opened.addingTimeInterval(70 * 60)))
        XCTAssertFalse(first.isCurrent(at: opened.addingTimeInterval(70 * 60 + 1)), "not refreshed for longer than the idle limit: no session")
        let late = try XCTUnwrap(openedNote(fp, openedAt: opened, at: opened.addingTimeInterval(12 * 3600 - 60)))
        XCTAssertTrue(late.isCurrent(at: opened.addingTimeInterval(12 * 3600)))
        XCTAssertFalse(late.isCurrent(at: opened.addingTimeInterval(12 * 3600 + 1)), "past the absolute limit: no session left to stop")
        XCTAssertFalse(first.isCurrent(at: opened.addingTimeInterval(-121)), "too far ahead of this Mac's clock")
    }

    func testHoldersKeepTheNewestOpeningAndStayBounded() throws {
        var holders = ScreenWorkroomHolders()
        let now = Date(timeIntervalSince1970: 1_796_601_600)
        let phone = String(repeating: "0a", count: 32), pad = String(repeating: "0b", count: 32)
        holders.opened(try XCTUnwrap(openedNote(phone, openedAt: now.addingTimeInterval(-60), at: now)))
        holders.opened(try XCTUnwrap(openedNote(pad, openedAt: now.addingTimeInterval(-30), at: now.addingTimeInterval(-30))))
        XCTAssertEqual(holders.holder(at: now) { _ in true }?.deviceID, pad, "opened last")
        XCTAssertEqual(holders.holder(at: now) { $0 != pad }?.deviceID, phone, "a device no longer counted is skipped")
        // An older note of the same session never moves its newest note back.
        holders.opened(try XCTUnwrap(openedNote(phone, openedAt: now.addingTimeInterval(-60), at: now.addingTimeInterval(-60))))
        XCTAssertEqual(holders.sessions[.init(deviceID: phone, openedAt: now.addingTimeInterval(-60))], now)
        // Full: the session heard from longest ago goes first.
        for index in 0..<ScreenWorkroomHolders.maxSessions {
            holders.opened(try XCTUnwrap(openedNote(String(format: "%064x", index + 1), openedAt: now.addingTimeInterval(-3600),
                                                    at: now.addingTimeInterval(Double(index) - 3000))))
        }
        XCTAssertEqual(holders.sessions.count, ScreenWorkroomHolders.maxSessions)
        XCTAssertNotNil(holders.sessions[.init(deviceID: phone, openedAt: now.addingTimeInterval(-60))], "heard from most recently")
        XCTAssertNil(holders.sessions[.init(deviceID: String(format: "%064x", 1), openedAt: now.addingTimeInterval(-3600))])
        holders.removeAll()
        XCTAssertNil(holders.holder(at: now) { _ in true })
    }

    func testRemoteStopReadinessNeedsAnAnsweredRoundOfThisTurningOn() {
        var readiness = ScreenRemoteStopReadiness()
        XCTAssertFalse(readiness.ready)
        let first = readiness.started()
        XCTAssertFalse(readiness.ready, "turning on is not yet a poll")
        readiness.answered(run: first, enabled: true, phones: 0)
        XCTAssertFalse(readiness.ready, "a round with no phone stops nothing")
        readiness.answered(run: first, enabled: false, phones: 2)
        XCTAssertFalse(readiness.ready, "a build without a relay answers without asking anyone")
        readiness.answered(run: first, enabled: true, phones: 2)
        XCTAssertTrue(readiness.ready)
        readiness.lost()
        XCTAssertFalse(readiness.ready, "a failed round or no network: not ready until answered again")
        readiness.answered(run: first, enabled: true, phones: 1)
        XCTAssertTrue(readiness.ready)
        readiness.stopped()
        XCTAssertFalse(readiness.ready)
        let second = readiness.started()
        readiness.answered(run: first, enabled: true, phones: 1)
        XCTAssertFalse(readiness.ready, "a late round of the earlier turning on counts for nothing")
        readiness.answered(run: second, enabled: true, phones: 1)
        XCTAssertTrue(readiness.ready)
    }

    func testSwitchGateNeedsThisMacsClickOnlyToTurnBackOn() {
        XCTAssertNil(ScreenWorkroomSwitchGate.refusal(enabling: false, click: .remoteDesktop), "turning off asks nothing")
        XCTAssertNil(ScreenWorkroomSwitchGate.refusal(enabling: false, click: nil))
        XCTAssertNil(ScreenWorkroomSwitchGate.refusal(enabling: true, click: nil))
        for refusal in ScreenInputRefusal.allCases {
            XCTAssertEqual(ScreenWorkroomSwitchGate.refusal(enabling: true, click: refusal), ScreenInputOriginText.notInFront, refusal.rawValue)
        }
    }
}

// MARK: - The command-line entries

final class ScreenWorkroomCLITests: XCTestCase {
    private struct Fixture {
        let items = HostTestItems()
        var store: ScreenStore { ScreenStore(items: items) }
        var identity: (any TranscriptSigner)?
        var now: Date
        var addresses = ["192.168.1.20", "10.0.0.7"]
        var running = true
        var context: ScreenWorkroomCLI.Context {
            let identity = identity, now = now, addresses = addresses, running = running
            return ScreenWorkroomCLI.Context(store: store, identity: { identity }, now: { now }, addresses: { addresses },
                                             isRunning: { _ in running })
        }
    }

    private func vectorFixture() throws -> (Fixture, WorkroomVectors) {
        let vectors = try WorkroomVectors()
        var fixture = Fixture(identity: VectorSigner(key: try vectors.macKey),
                              now: Date(timeIntervalSince1970: Double(try vectors.number("handshake", "issuedAt")) / 1000))
        fixture.addresses = ["192.168.1.20"]
        let phone = try vectors.validKey("fe00ab0f341901f863a49160cf554588d6928282d531b799addc4123f45ce85a")
        let pad = try vectors.validKey("e6f39369127579d20d5eacd45990055fcb9d88698929399eb01824fd178d2c97")
        func row(_ key: P256.Signing.PublicKey, _ name: String, _ model: String) throws -> RegisteredDevice {
            let record = try RegistrationRecord(macFingerprint: ScreenControlIdentity.fingerprint(of: try vectors.macKey.publicKey),
                                                codeID: Data(repeating: 9, count: RegistrationCode.idSize), devicePublicKey: key,
                                                deviceName: name, deviceModel: model)
            return RegisteredDevice(record: record, attestationKeyID: Data(repeating: 1, count: 32))
        }
        try fixture.store.save([try row(phone, "아이폰 13 Pro Max", "iPhone14,3"), try row(pad, "아이패드 mini", "iPad14,1")])
        try fixture.store.updateWorkroomOptOut { $0.disable("e6f39369127579d20d5eacd45990055fcb9d88698929399eb01824fd178d2c97", at: Date()) }
        for _ in 0..<7 { try fixture.store.raiseWorkroomEpoch() }
        let process = try XCTUnwrap(ScreenWorkroomProcess.current())
        try fixture.store.saveWorkroomLive(ScreenWorkroomLive(process: process, power: .on, pushReady: true, inputMonitor: .ready))
        return (fixture, vectors)
    }

    private let request = Data("{\"v\":1}".utf8)

    func testVerdictMatchesTheSharedVectorByteForByte() throws {
        let (fixture, vectors) = try vectorFixture()
        let answer = ScreenWorkroomCLI.verdict(request, context: fixture.context)
        XCTAssertEqual(answer.status, 0)
        XCTAssertEqual(String(decoding: try XCTUnwrap(answer.output), as: UTF8.self), try vectors.string("cli", "verdictOutput"))
        XCTAssertEqual(try vectors.string("cli", "verdictRequest"), "{\"v\":1}")
    }

    func testVerdictDefaultsOnlyForAbsentItems() throws {
        var fixture = Fixture(identity: HostTestSigner(), now: Date())
        let phone = HostTestSigner()
        let record = try RegistrationRecord(macFingerprint: Data(repeating: 7, count: 32), codeID: Data(repeating: 9, count: RegistrationCode.idSize),
                                            devicePublicKey: phone.publicKey, deviceName: "iPhone", deviceModel: "iPhone16,1")
        try fixture.store.save([RegisteredDevice(record: record, attestationKeyID: Data(repeating: 1, count: 32))])
        let text = String(decoding: try XCTUnwrap(ScreenWorkroomCLI.verdict(request, context: fixture.context).output), as: UTF8.self)
        let mac = ScreenWorkroomCLI.hex(ScreenControlIdentity.fingerprint(of: try XCTUnwrap(fixture.identity).publicKey))
        XCTAssertEqual(text, "{\"v\":1,\"macFp\":\"\(mac)\",\"epoch\":0,\"screenRunning\":false,\"power\":\"off\",\"pushReady\":false,"
                       + "\"held\":false,\"canControl\":false,\"devices\":[{\"fp\":\"\(phone.id)\",\"workroom\":true,\"name\":\"iPhone\"}]}",
                       "no opt-out list: on; no epoch: 0; no live item: not running")
        // A live item whose process is gone: not running, and nothing it says counts.
        try fixture.store.saveWorkroomLive(ScreenWorkroomLive(process: try XCTUnwrap(ScreenWorkroomProcess.current()), power: .on,
                                                              pushReady: true, inputMonitor: .ready))
        fixture.running = false
        let stale = String(decoding: try XCTUnwrap(ScreenWorkroomCLI.verdict(request, context: fixture.context).output), as: UTF8.self)
        XCTAssertTrue(stale.contains("\"screenRunning\":false,\"power\":\"off\",\"pushReady\":false,\"held\":false,\"canControl\":false"), stale)
        fixture.running = true
        try fixture.store.saveWorkroomLive(ScreenWorkroomLive(process: try XCTUnwrap(ScreenWorkroomProcess.current()), power: .waiting,
                                                              pushReady: false, inputMonitor: .held))
        let held = String(decoding: try XCTUnwrap(ScreenWorkroomCLI.verdict(request, context: fixture.context).output), as: UTF8.self)
        XCTAssertTrue(held.contains("\"screenRunning\":true,\"power\":\"waiting\",\"pushReady\":false,\"held\":true,\"canControl\":false"), held)
    }

    func testVerdictFailsClosedOnEveryUnreadableOrUnknownItem() throws {
        for broken in ["opt-out read", "opt-out corrupt", "epoch read", "epoch corrupt", "live read", "live corrupt", "devices read",
                       "devices corrupt", "no identity", "identity read", "request extra key", "request v2", "request empty", "too many"] {
            var (fixture, _) = try vectorFixture()
            var input = request
            switch broken {
            case "opt-out read": fixture.items.failReads([ScreenWorkroomItems.devices])
            case "opt-out corrupt": try fixture.items.write(ScreenWorkroomItems.devices, Data("{\"v\":1,\"disabled\":{},\"x\":1}".utf8))
            case "epoch read": fixture.items.failReads([ScreenWorkroomItems.epoch])
            case "epoch corrupt": try fixture.items.write(ScreenWorkroomItems.epoch, Data("{\"v\":3,\"epoch\":1}".utf8))
            case "live read": fixture.items.failReads([ScreenWorkroomItems.live])
            case "live corrupt": try fixture.items.write(ScreenWorkroomItems.live, Data("{\"v\":1}".utf8))
            case "devices read": fixture.items.failReads(["devices"])
            case "devices corrupt": try fixture.items.write("devices", Data("{}".utf8))
            case "no identity": fixture.identity = nil
            case "identity read":
                let context = fixture.context
                let failing = ScreenWorkroomCLI.Context(store: context.store, identity: { throw ScreenStoreError.keychain(errSecInteractionNotAllowed) },
                                                        now: context.now, addresses: context.addresses, isRunning: context.isRunning)
                XCTAssertEqual(ScreenWorkroomCLI.verdict(input, context: failing), .init(output: nil, status: 1), broken)
                continue
            case "request extra key": input = Data("{\"v\":1,\"x\":0}".utf8)
            case "request v2": input = Data("{\"v\":2}".utf8)
            case "request empty": input = Data()
            default:
                let rows = try (0..<65).map { _ in
                    let record = try RegistrationRecord(macFingerprint: Data(repeating: 7, count: 32), codeID: Data(repeating: 9, count: RegistrationCode.idSize),
                                                        devicePublicKey: P256.Signing.PrivateKey().publicKey, deviceName: "iPhone", deviceModel: "iPhone16,1")
                    return RegisteredDevice(record: record, attestationKeyID: Data(repeating: 1, count: 32))
                }
                try fixture.store.save(rows)
            }
            let answer = ScreenWorkroomCLI.verdict(input, context: fixture.context)
            XCTAssertNil(answer.output, "\(broken): no partial verdict — an empty list would revoke every phone")
            XCTAssertNotEqual(answer.status, 0, broken)
        }
    }

    func testVerdictNamesEachRowAsThisMacShowsIt() throws {
        let fixture = Fixture(identity: HostTestSigner(), now: Date())
        let keys = (0..<3).map { _ in P256.Signing.PrivateKey().publicKey }
        func json(_ key: P256.Signing.PublicKey, name: String, alias: String?) -> [String: Any] {
            var row: [String: Any] = ["id": ScreenWorkroomCLI.hex(ScreenControlIdentity.fingerprint(of: key)),
                                      "publicKey": key.x963Representation.base64EncodedString(), "name": name, "model": "iPhone16,1",
                                      "attestationKeyID": Data(repeating: 1, count: 32).base64EncodedString(), "registeredAt": 800_000_000]
            if let alias { row["alias"] = alias }
            return row
        }
        let rows = [json(keys[0], name: "iPhone", alias: "  거실   아이폰 "), json(keys[1], name: "bad\u{202E}name", alias: nil),
                    json(keys[2], name: "say \"hi\"", alias: nil)]
        try fixture.items.write("devices", try JSONSerialization.data(withJSONObject: rows))
        let text = String(decoding: try XCTUnwrap(ScreenWorkroomCLI.verdict(request, context: fixture.context).output), as: UTF8.self)
        XCTAssertTrue(text.contains("\"name\":\"거실 아이폰\""), "the alias, spaces tidied as alias(from:) does: \(text)")
        XCTAssertTrue(text.contains("\"name\":\"등록된 기기\""), "a name Screen would not show")
        let parsed = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
        let names = try XCTUnwrap(parsed["devices"] as? [[String: Any]]).compactMap { $0["name"] as? String }
        XCTAssertEqual(names.count, 3)
        XCTAssertTrue(names.allSatisfy { RegistrationInvite.isShowableName($0) }, "every name passes Screen's own rule")
    }

    func testHostStatementSignsTheVectorBytesWithTheExistingIdentity() async throws {
        let (fixture, vectors) = try vectorFixture()
        let input = Data(try vectors.string("cli", "hostStatementInput").utf8)
        guard case .success(let parsed) = ScreenWorkroomCLI.parseStatement(input) else { return XCTFail("the vector input parses") }
        XCTAssertEqual(ScreenWorkroomCLI.statementBytes(parsed), try vectors.bytes("handshake", "hostStatementBytes"))
        XCTAssertEqual(parsed.hostId, ScreenWorkroomCLI.hostID(macFingerprint: try vectors.bytes("keys", "macFingerprint")))
        XCTAssertEqual(parsed.hostId, try vectors.string("hostId", "hostId"))
        let vectorSig = try XCTUnwrap(ScreenWorkroomCLI.base64URLDecode(try vectors.string("handshake", "hostSig"), count: 64))
        XCTAssertTrue(try vectors.macKey.publicKey.isValidSignature(try P256.Signing.ECDSASignature(rawRepresentation: vectorSig),
                                                                    for: ScreenWorkroomCLI.statementBytes(parsed)))

        let answer = await ScreenWorkroomCLI.hostStatement(input, context: fixture.context)
        XCTAssertEqual(answer.status, 0)
        let output = try XCTUnwrap(try JSONSerialization.jsonObject(with: try XCTUnwrap(answer.output)) as? [String: Any])
        XCTAssertEqual(Set(output.keys), ["v", "macFp", "sig"])
        XCTAssertEqual(output["macFp"] as? String, try vectors.string("keys", "macFingerprint"))
        let sig = try XCTUnwrap(output["sig"] as? String)
        XCTAssertEqual(sig.utf8.count, 86)
        let raw = try XCTUnwrap(ScreenWorkroomCLI.base64URLDecode(sig, count: 64))
        XCTAssertTrue(try vectors.macKey.publicKey.isValidSignature(try P256.Signing.ECDSASignature(rawRepresentation: raw),
                                                                    for: try vectors.bytes("handshake", "hostStatementBytes")))
        // The shape of the shared vector's own output and refusal.
        let shape = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(try vectors.string("cli", "hostStatementOutput").utf8)) as? [String: Any])
        XCTAssertEqual(Set(shape.keys), Set(output.keys))
        XCTAssertEqual(ScreenWorkroomCLI.refusal(.noEnabledPhone).output.map { String(decoding: $0, as: UTF8.self) },
                       try vectors.string("cli", "hostStatementRefusal"))
    }

    func testHostStatementRefusesWithTheContractCodes() async throws {
        let (base, vectors) = try vectorFixture()
        let text = try vectors.string("cli", "hostStatementInput")
        let issued = try vectors.number("handshake", "issuedAt")
        func edited(_ key: String, _ value: Any?) throws -> Data {
            var object = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
            object[key] = value
            return try JSONSerialization.data(withJSONObject: object)
        }
        func refused(_ input: Data, _ fixture: Fixture) async -> String? {
            let answer = await ScreenWorkroomCLI.hostStatement(input, context: fixture.context)
            guard answer.status == 3, let output = answer.output else { return nil }
            return String(decoding: output, as: UTF8.self)
        }
        let original = Data(text.utf8)
        let malformed: [Data] = [
            try edited("extra", 1), try edited("nonce", nil), try edited("v", 2),
            try edited("nonce", "MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM="),       // padded
            try edited("nonce", "MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzN"),        // not canonical (trailing bits)
            try edited("clientEph", "e06Qm75__kTEZaIgA31gjuNYl9Me-XLwf3SJLLD3Px"),     // 31 bytes
            try edited("hostId", "96C68617-8A77-891B-9AB6-1CFB08F44106"),
            try edited("hostId", "96c68617-8a77-091b-9ab6-1cfb08f44106"),
            try edited("hostId", "00000000-0000-8000-8000-000000000000"),               // well-formed, another identity's
            try edited("origin", "ws://8.8.8.8:52811"), try edited("origin", "ws://192.168.1.20:52811/x"),
            try edited("origin", "wss://192.168.1.20:52811"), try edited("origin", "ws://192.168.01.20:52811"),
            try edited("origin", "ws://192.168.1.20:80"), try edited("issuedAt", "1796601600000"), try edited("issuedAt", 1.5),
            try edited("issuedAt", true), Data("[]".utf8), Data(), Data(repeating: 32, count: 5000),
        ]
        for (index, input) in malformed.enumerated() {
            let answer = await refused(input, base)
            XCTAssertEqual(answer, "{\"v\":1,\"refused\":\"malformed\"}", "case \(index)")
        }
        for (expires, label) in [(issued + 60_001, "over 60 s"), (issued, "not after issuedAt"), (issued - 1, "before issuedAt")] {
            let answer = await refused(try edited("expiresAt", expires), base)
            XCTAssertEqual(answer, "{\"v\":1,\"refused\":\"lifetime\"}", label)
        }
        for offset in [-5_001.0, 5_001.0] {
            var fixture = base
            fixture.now = Date(timeIntervalSince1970: (Double(issued) + offset) / 1000)
            let answer = await refused(original, fixture)
            XCTAssertEqual(answer, "{\"v\":1,\"refused\":\"clock\"}", "\(offset) ms")
        }
        for offset in [-5_000.0, 5_000.0] {
            var fixture = base
            fixture.now = Date(timeIntervalSince1970: (Double(issued) + offset) / 1000)
            let answer = await ScreenWorkroomCLI.hostStatement(original, context: fixture.context)
            XCTAssertEqual(answer.status, 0, "±5 s is within the tolerance: \(offset)")
        }
        var elsewhere = base
        elsewhere.addresses = ["192.168.1.21", "10.0.0.7"]
        let notLocal = await refused(original, elsewhere)
        XCTAssertEqual(notLocal, "{\"v\":1,\"refused\":\"origin-not-local\"}")
        var noIdentity = base
        noIdentity.identity = nil
        let none = await refused(original, noIdentity)
        XCTAssertEqual(none, "{\"v\":1,\"refused\":\"no-identity\"}", "never makes one")
        // Every phone row switched off, then no phone row at all: zero enabled rows either way (decision 2).
        let allOff = base
        try allOff.store.updateWorkroomOptOut { $0.disable("fe00ab0f341901f863a49160cf554588d6928282d531b799addc4123f45ce85a", at: Date()) }
        let off = await refused(original, allOff)
        XCTAssertEqual(off, "{\"v\":1,\"refused\":\"no-enabled-phone\"}")
        let (empty, _) = try vectorFixture()
        try empty.store.save([])
        let noRows = await refused(original, empty)
        XCTAssertEqual(noRows, "{\"v\":1,\"refused\":\"no-enabled-phone\"}")
        // An unreadable registry or opt-out list is a failure, not a count of zero.
        for account in ["devices", ScreenWorkroomItems.devices] {
            let (failing, _) = try vectorFixture()
            failing.items.failReads([account])
            let answer = await ScreenWorkroomCLI.hostStatement(original, context: failing.context)
            XCTAssertEqual(answer, .init(output: nil, status: 1), account)
        }
    }

    func testWorkspaceStatementSignsTheSharedVectorBytes() async throws {
        let (fixture, vectors) = try vectorFixture()
        let input = Data(try vectors.string("workspace", "statementCliInput").utf8)
        guard case .success(let parsed) = ScreenWorkroomCLI.parseWorkspace(input) else { return XCTFail("the vector input parses") }
        XCTAssertEqual(ScreenWorkroomCLI.workspaceLabel, try vectors.string("workspace", "statementLabel"))
        XCTAssertEqual(ScreenWorkroomCLI.workspaceBytes(parsed, macFingerprint: try vectors.bytes("keys", "macFingerprint")),
                       try vectors.bytes("workspace", "statementBytes"))
        let answer = await ScreenWorkroomCLI.workspaceStatement(input, context: fixture.context)
        XCTAssertEqual(answer.status, 0)
        let output = try XCTUnwrap(try JSONSerialization.jsonObject(with: try XCTUnwrap(answer.output)) as? [String: Any])
        XCTAssertEqual(Set(output.keys), ["v", "macFp", "sig"])
        XCTAssertEqual(output["macFp"] as? String, try vectors.string("keys", "macFingerprint"))
        let raw = try XCTUnwrap(ScreenWorkroomCLI.base64URLDecode(try XCTUnwrap(output["sig"] as? String), count: 64))
        XCTAssertTrue(try vectors.macKey.publicKey.isValidSignature(try P256.Signing.ECDSASignature(rawRepresentation: raw),
                                                                    for: try vectors.bytes("workspace", "statementBytes")))
        let shape = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(try vectors.string("workspace", "statementCliOutput").utf8)) as? [String: Any])
        XCTAssertEqual(Set(shape.keys), Set(output.keys))
        XCTAssertEqual(ScreenWorkroomCLI.refusal(.noEnabledPhone).output.map { String(decoding: $0, as: UTF8.self) },
                       try vectors.string("workspace", "statementCliRefusal"))
    }

    func testWorkspaceStatementSignsOnlyPublicValuesForAMacWithAnEnabledPhone() async throws {
        let (base, vectors) = try vectorFixture()
        let text = try vectors.string("workspace", "statementCliInput")
        let issued = try vectors.number("handshake", "issuedAt")
        func edited(_ key: String, _ value: Any?) throws -> Data {
            var object = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
            object[key] = value
            return try JSONSerialization.data(withJSONObject: object)
        }
        func refused(_ input: Data, _ fixture: Fixture) async -> String? {
            let answer = await ScreenWorkroomCLI.workspaceStatement(input, context: fixture.context)
            guard answer.status == 3, let output = answer.output else { return nil }
            return String(decoding: output, as: UTF8.self)
        }
        // A service_role JWT (HS256, role service_role) and a secret key are never signed.
        let serviceRole = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2lnbmF0dXJlc2lnbmF0dXJl"
        let anon = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiJ9.c2lnbmF0dXJlc2lnbmF0dXJl"
        let malformed: [Data] = [
            try edited("extra", 1), try edited("nonce", nil), try edited("v", 2),
            try edited("nonce", "MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM="),
            try edited("anonKey", "sb_secret_0123456789abcdefABCDEF"), try edited("anonKey", serviceRole),
            try edited("anonKey", " sb_publishable_0123456789abcdefABCDEF"), try edited("anonKey", "sb_publishable_"),
            try edited("portalOrigin", "http://workspace-portal.example.test"), try edited("portalOrigin", "https://workspace-portal.example.test/"),
            try edited("portalOrigin", "https://other-portal.example.test"), try edited("supabaseUrl", "https://x.supabase.co:8443"),
            try edited("supabaseUrl", "https://x.supabase.co/rest"), try edited("issuedAt", "1796601600000"), Data("[]".utf8), Data(),
        ]
        for (index, input) in malformed.enumerated() {
            let answer = await refused(input, base)
            XCTAssertEqual(answer, "{\"v\":1,\"refused\":\"malformed\"}", "case \(index)")
        }
        let anonAnswer = await ScreenWorkroomCLI.workspaceStatement(try edited("anonKey", anon), context: base.context)
        XCTAssertEqual(anonAnswer.status, 0, "an anon JWT is public")
        let tooLong = await refused(try edited("expiresAt", issued + 300_001), base)
        XCTAssertEqual(tooLong, "{\"v\":1,\"refused\":\"lifetime\"}")
        var late = base
        late.now = Date(timeIntervalSince1970: (Double(issued) + 15_001) / 1000)
        let clock = await refused(Data(text.utf8), late)
        XCTAssertEqual(clock, "{\"v\":1,\"refused\":\"clock\"}")
        // A loaded Mac: 15 s between the sidecar's clock read and the CLI's is still accepted (the host statement keeps 5 s).
        var slow = base
        slow.now = Date(timeIntervalSince1970: (Double(issued) + 15_000) / 1000)
        let slowAnswer = await ScreenWorkroomCLI.workspaceStatement(Data(text.utf8), context: slow.context)
        XCTAssertEqual(slowAnswer.status, 0)
        var noIdentity = base
        noIdentity.identity = nil
        let none = await refused(Data(text.utf8), noIdentity)
        XCTAssertEqual(none, "{\"v\":1,\"refused\":\"no-identity\"}")
        let allOff = base
        try allOff.store.updateWorkroomOptOut { $0.disable("fe00ab0f341901f863a49160cf554588d6928282d531b799addc4123f45ce85a", at: Date()) }
        let off = await refused(Data(text.utf8), allOff)
        XCTAssertEqual(off, "{\"v\":1,\"refused\":\"no-enabled-phone\"}")
        // No address check: the statement names no address, and the phone may be on another network.
        var (elsewhere, _) = try vectorFixture()
        elsewhere.addresses = []
        let away = await ScreenWorkroomCLI.workspaceStatement(Data(text.utf8), context: elsewhere.context)
        XCTAssertEqual(away.status, 0)
    }

    func testTheCommandLineStoreNeverWrites() throws {
        let store = ScreenStore(items: ScreenWorkroomReadOnlyItems())
        XCTAssertThrowsError(try store.write(ScreenWorkroomItems.epoch, Data("{\"v\":1,\"epoch\":9}".utf8)))
        XCTAssertThrowsError(try store.write("identity", Data([1])), "the CLI never makes an identity")
    }
}

// MARK: - The Screen app

final class ScreenWorkroomHostTests: XCTestCase {
    @MainActor
    private func onRig(phones names: [String] = ["아이폰"]) async throws -> (HostRig, ScreenService, [HostTestSigner], [RegisteredDevice]) {
        let rig = try HostRig()
        rig.net.set(sampleNetwork(1, label: "집 Wi‑Fi"))
        let signers = names.map { _ in HostTestSigner() }
        let devices = try zip(signers, names).map { try rig.phone($0, name: $1) }
        try rig.seed(phones: devices)
        let service = rig.makeService()
        await service.turnOn()
        XCTAssertTrue(service.isOn)
        return (rig, service, signers, devices)
    }

    @MainActor
    private func verdict(_ rig: HostRig) throws -> [String: Any] {
        let mac = rig.mac
        let context = ScreenWorkroomCLI.Context(store: rig.store, identity: { mac }, now: { Date() }, addresses: { [] },
                                                isRunning: ScreenWorkroomProcess.isRunning)
        let answer = ScreenWorkroomCLI.verdict(Data("{\"v\":1}".utf8), context: context)
        return try XCTUnwrap(try JSONSerialization.jsonObject(with: try XCTUnwrap(answer.output, "a verdict")) as? [String: Any])
    }

    @MainActor
    func testEveryRegisteredPhoneStartsOnAndTheSwitchTurnsOffWithoutAsking() async throws {
        let (rig, service, _, devices) = try await onRig(phones: ["아이폰", "아이패드"])
        let phone = devices[0]
        XCTAssertEqual(service.workroomEnabled(phone), true, "decision 2: on by default, no step at the Mac")
        XCTAssertEqual(service.workroomEnabled(devices[1]), true)
        var answer = try verdict(rig)
        XCTAssertEqual(answer["screenRunning"] as? Bool, true)
        XCTAssertEqual(answer["power"] as? String, "on")
        XCTAssertEqual((answer["devices"] as? [[String: Any]])?.map { $0["workroom"] as? Bool }, [true, true, true])
        let prompts = rig.policies.count
        let before = try rig.store.workroomEpoch()
        await service.setWorkroom(phone, enabled: false, click: .remoteDesktop)
        XCTAssertEqual(rig.policies.count, prompts, "turning off asks nothing, from anywhere")
        XCTAssertEqual(service.workroomEnabled(phone), false)
        XCTAssertEqual(service.workroomEnabled(devices[1]), true)
        XCTAssertEqual(try rig.store.workroomEpoch(), before + 1, "every Workroom session of this Mac ends")
        XCTAssertTrue(service.isOn, "screen control itself is untouched")
        answer = try verdict(rig)
        XCTAssertEqual((answer["devices"] as? [[String: Any]])?.first { $0["fp"] as? String == phone.id }?["workroom"] as? Bool, false)
        service.turnOff()
    }

    @MainActor
    func testTurningBackOnNeedsAHardwareClickAndBiometricsOrWatch() async throws {
        let (rig, service, _, devices) = try await onRig()
        let phone = devices[0]
        await service.setWorkroom(phone, enabled: false, click: nil)
        XCTAssertEqual(service.workroomEnabled(phone), false)
        let prompts = rig.policies.count
        for refusal in [ScreenInputRefusal.remoteDesktop, .screenInjection, .noCurrentEvent] {
            await service.setWorkroom(phone, enabled: true, click: refusal)
            XCTAssertEqual(service.workroomEnabled(phone), false, refusal.rawValue)
            XCTAssertEqual(service.workroomNotice, ScreenInputOriginText.notInFront)
        }
        XCTAssertEqual(rig.policies.count, prompts, "a click that was not this Mac's never reaches the prompt")
        // The person cancels, or this Mac has only its password: biometrics-or-Watch refuses, and it stays off.
        rig.authenticates = false
        await service.setWorkroom(phone, enabled: true, click: nil)
        XCTAssertEqual(service.workroomEnabled(phone), false)
        XCTAssertEqual(rig.policies.last, ScreenAuthentication.raising)
        XCTAssertEqual(rig.policies.last, .deviceOwnerAuthenticationWithBiometricsOrWatch, "never the password")
        rig.authenticates = true
        let epoch = try rig.store.workroomEpoch()
        await service.setWorkroom(phone, enabled: true, click: nil)
        XCTAssertEqual(service.workroomEnabled(phone), true)
        XCTAssertEqual(rig.policies.last, ScreenAuthentication.raising)
        XCTAssertFalse(rig.policies.dropFirst(prompts).contains(.deviceOwnerAuthentication), "turning back on never takes the password")
        XCTAssertEqual(try rig.store.workroomEpoch(), epoch, "turning on ends nothing")
        XCTAssertNil(service.workroomNotice)
        service.turnOff()
    }

    @MainActor
    func testATurnOffThatCannotBeSavedTurnsScreenControlOffAndThenQuits() async throws {
        let (rig, service, _, devices) = try await onRig()
        let phone = devices[0]
        rig.items.fail([ScreenWorkroomItems.devices])
        let epoch = try rig.store.workroomEpoch()
        await service.setWorkroom(phone, enabled: false, click: nil)
        XCTAssertEqual(service.workroomEnabled(phone), true, "never a false 「off」")
        XCTAssertEqual(service.workroomNotice, ScreenWorkroomText.offFailure)
        XCTAssertTrue(ScreenWorkroomText.offFailure.hasPrefix("‘워크룸에도 쓰기’를 끄지 못해 화면 제어를 껐습니다"))
        XCTAssertEqual(service.power, .off(reason: ScreenWorkroomText.offFailure))
        XCTAssertEqual(try rig.store.workroomEpoch(), epoch + 1, "screen control off ends the Workroom sessions")
        XCTAssertEqual(try rig.store.workroomLive()?.power, .off, "the sidecar reads it off at once")
        XCTAssertEqual(rig.terminated, 0)

        // The same, but turning off cannot be written either: the process ends, so its live item names a dead process.
        let (second, other, _, phones) = try await onRig()
        second.items.fail([ScreenWorkroomItems.devices, ScreenWorkroomItems.epoch, ScreenWorkroomItems.live])
        await other.setWorkroom(phones[0], enabled: false, click: nil)
        XCTAssertEqual(second.terminated, 1)
        XCTAssertFalse(other.isOn)
    }

    @MainActor
    func testEveryWayOfEndingRaisesTheEpochAndKeepingOnQuitDoesNot() async throws {
        let (rig, service, signers, devices) = try await onRig()
        func epoch() throws -> UInt64 { try rig.store.workroomEpoch() }
        var last = try epoch()
        func raised(_ label: String) throws {
            let now = try epoch()
            XCTAssertGreaterThan(now, last, label)
            last = now
        }
        service.disconnect(); try raised("「연결 끊기」 at the Mac, even with no Screen session open")
        service.turnOff(); try raised("「끄기」")
        await service.turnOn(); XCTAssertEqual(try epoch(), last, "turning on raises nothing")

        // A phone's own 끄기 in its Screen session.
        let connection = try await rig.connect(service, signers[0], as: .phone)
        let started = await read(connection, until: isStarted)
        XCTAssertNotNil(started)
        try await connection.send(ControlMessage.turnOff)
        _ = await eventually { !service.isOn }
        try raised("a phone's 끄기")

        // Remote stop: 「화면 제어 전체 끄기」 and 「지금 끊기」 with a Screen session open.
        await service.turnOn()
        let mac = try PinnedMac(publicKey: rig.mac.publicKey, fingerprint: rig.mac.fingerprint)
        let viewing = try await rig.connect(service, signers[0], as: .phone)
        let viewingStarted = await read(viewing, until: isStarted)
        XCTAssertNotNil(viewingStarted)
        let end = try RemoteCommand(mac: mac, deviceKey: rig.ownerPhone.publicKey, action: .endSession, issuedAt: rig.clock.now.addingTimeInterval(5))
        XCTAssertEqual(ScreenPush.apply(end, to: service, onSince: rig.clock.now, at: rig.clock.now), .applied)
        try raised("remote 지금 끊기")
        let remoteOff = try RemoteCommand(mac: mac, deviceKey: rig.ownerPhone.publicKey, action: .turnOff, issuedAt: rig.clock.now.addingTimeInterval(5))
        XCTAssertEqual(ScreenPush.apply(remoteOff, to: service, onSince: rig.clock.now, at: rig.clock.now), .applied)
        try raised("remote 전체 끄기")

        // 해지 here clears the phone's switch too, so registering it again starts on (decision 2).
        await service.turnOn()
        await service.setWorkroom(devices[0], enabled: false, click: nil); try raised("「워크룸에도 쓰기」 off")
        service.revoke(devices[0]); try raised("해지")
        XCTAssertNil(try rig.store.workroomOptOut().disabled[devices[0].id])

        // Quitting: 「끄고 끝내기」 ends them, 「켜 둔 채 끝내기」 only pauses (the process ends; its live item names a dead one).
        let keeping = rig.makeService()
        await keeping.turnOn()
        await keeping.quit(keepingOn: true)
        XCTAssertEqual(try epoch(), last, "켜 둔 채 끝내기: paused, not ended")
        let quitting = rig.makeService()
        await quitting.turnOn()
        await quitting.quit(keepingOn: false)
        try raised("끄고 끝내기")
        service.turnOff()
    }

    @MainActor
    func testAnEpochThatCannotBeRaisedKeepsScreenControlFromTurningOnAgain() async throws {
        let (rig, service, _, _) = try await onRig()
        rig.items.fail([ScreenWorkroomItems.epoch])
        service.turnOff()
        XCTAssertEqual(try rig.store.workroomLive()?.power, .off, "paused at once")
        await service.turnOn()
        XCTAssertFalse(service.isOn, "the sessions it could not end must not resume")
        guard case .off(let reason?) = service.power else { return XCTFail("a reason") }
        XCTAssertTrue(reason.contains("워크룸"), reason)
        rig.items.fail([])
        await service.turnOn()
        XCTAssertTrue(service.isOn)
        XCTAssertEqual(try rig.store.workroomEpoch(), 1, "raised before listening again")
        service.turnOff()
    }

    /// A value this Screen reads but cannot decode (a newer Screen's after a downgrade, or damage) is not a save that failed:
    /// unlocking the Mac would not fix it. Raising replaces it with the current Unix ms, which differs from every counter and
    /// every earlier replacement, so the sessions still end (the sidecar compares for equality) and screen control stays on.
    @MainActor
    func testAnUndecodableEpochIsReplacedByAFreshValueInsteadOfTurningScreenControlOff() async throws {
        let (rig, service, _, devices) = try await onRig()
        try rig.items.write(ScreenWorkroomItems.epoch, Data("{\"v\":2,\"epoch\":9,\"devices\":{}}".utf8))
        rig.clock.advance(1)
        service.disconnect()
        XCTAssertTrue(service.isOn, "「연결 끊기」 only ends the sessions")
        let replaced = try rig.store.workroomEpoch()
        XCTAssertEqual(replaced, milliseconds(rig.clock.now), "no session was opened under it")
        XCTAssertNil(service.workroomNotice)
        await service.setWorkroom(devices[0], enabled: false, click: nil)
        XCTAssertTrue(service.isOn)
        XCTAssertEqual(try rig.store.workroomEpoch(), replaced + 1, "counts on from there")

        // Turning off over an undecodable value, then on again: never blocked.
        try rig.items.write(ScreenWorkroomItems.epoch, Data("not json".utf8))
        service.turnOff()
        XCTAssertEqual(service.power, .off(reason: nil))
        await service.turnOn()
        XCTAssertTrue(service.isOn)
        XCTAssertGreaterThanOrEqual(try rig.store.workroomEpoch(), milliseconds(rig.clock.now))

        // A keychain that cannot be read is not replaced (its value may be fine): that one still keeps turning on back.
        rig.items.failReads([ScreenWorkroomItems.epoch])
        service.turnOff()
        await service.turnOn()
        XCTAssertFalse(service.isOn)
        rig.items.failReads([])
        // Nor is a value that cannot be written over.
        try rig.items.write(ScreenWorkroomItems.epoch, Data("{\"v\":2}".utf8))
        rig.items.fail([ScreenWorkroomItems.epoch])
        await service.turnOn()
        XCTAssertFalse(service.isOn)
        XCTAssertEqual(String(decoding: try XCTUnwrap(rig.items.read(ScreenWorkroomItems.epoch)), as: UTF8.self), "{\"v\":2}")
        rig.items.fail([])
        await service.turnOn()
        XCTAssertTrue(service.isOn)
        service.turnOff()
    }

    /// The same for 「워크룸에도 쓰기」: a list this Screen cannot decode shows 「확인하지 못함」, and its 끄기 must not turn screen
    /// control off forever. It writes a list with every registered phone off (the closed side) and says why; turning one back
    /// on over such a list (biometrics or a Watch, as always) leaves every other phone off.
    @MainActor
    func testAnUndecodableSwitchListIsReplacedWithEveryPhoneOff() async throws {
        let rig = try HostRig()
        rig.net.set(sampleNetwork(1, label: "집 Wi‑Fi"))
        let devices = try ["아이폰", "아이패드"].map { try rig.phone(HostTestSigner(), name: $0) }
        try rig.seed(phones: devices)
        let corrupt = Data("{\"v\":2,\"disabled\":{},\"scope\":{}}".utf8)
        try rig.items.write(ScreenWorkroomItems.devices, corrupt)
        let service = rig.makeService()
        await service.turnOn()
        XCTAssertNil(service.workroomEnabled(devices[0]), "확인하지 못함")
        let registered = Set(service.devices.map(\.id))
        let epoch = try rig.store.workroomEpoch()

        service.disableWorkroom(devices[0])
        XCTAssertTrue(service.isOn, "the list was undecodable, not unsaved: screen control stays on")
        XCTAssertEqual(Set(try rig.store.workroomOptOut().disabled.keys), registered, "every registered phone off")
        for device in service.devices { XCTAssertEqual(service.workroomEnabled(device), false, device.displayName) }
        XCTAssertEqual(service.workroomNotice, ScreenWorkroomText.listReplaced)
        XCTAssertEqual(try rig.store.workroomEpoch(), epoch + 1, "every Workroom session of this Mac ends")

        try rig.items.write(ScreenWorkroomItems.devices, corrupt)
        let prompts = rig.policies.count
        await service.enableWorkroom(devices[1], click: nil)
        XCTAssertEqual(rig.policies.count, prompts + 1)
        XCTAssertEqual(rig.policies.last, ScreenAuthentication.raising)
        XCTAssertEqual(Set(try rig.store.workroomOptOut().disabled.keys), registered.subtracting([devices[1].id]))
        XCTAssertEqual(service.workroomEnabled(devices[1]), true)
        XCTAssertEqual(service.workroomEnabled(devices[0]), false)
        XCTAssertEqual(service.workroomNotice, ScreenWorkroomText.listReplacedOne)
        XCTAssertTrue(service.isOn)

        // An unreadable keychain (not an undecodable value) still closes as before: screen control off, never a false 「off」.
        rig.items.failReads([ScreenWorkroomItems.devices])
        service.disableWorkroom(devices[1])
        XCTAssertEqual(service.workroomNotice, ScreenWorkroomText.offFailure)
        XCTAssertFalse(service.isOn)
        rig.items.failReads([])
    }

    @MainActor
    func testLiveItemFollowsPowerHoldAndInputProtection() async throws {
        let rig = try HostRig()
        rig.net.set(sampleNetwork(1, label: "집 Wi‑Fi"))
        let phone = HostTestSigner()
        try rig.seed(phones: [try rig.phone(phone)])
        let service = rig.makeService()
        let process = try XCTUnwrap(ScreenWorkroomProcess.current())
        XCTAssertEqual(try rig.store.workroomLive(), ScreenWorkroomLive(process: process, power: .off, pushReady: false, inputMonitor: .ready),
                       "written at launch: running, off")
        await service.turnOn()
        XCTAssertEqual(try rig.store.workroomLive()?.power, .on)
        XCTAssertEqual(try rig.store.workroomLive()?.pushReady, false, "no remote-stop round answered (this build has no relay)")
        let connection = try await rig.connect(service, phone, as: .phone)
        let started = await read(connection, until: isStarted)
        XCTAssertNotNil(started)
        service.pauseRemoteInput()
        XCTAssertEqual(try rig.store.workroomLive()?.inputMonitor, .held, "「직접 하기」: the Workroom only reads")
        service.turnOff()
        XCTAssertEqual(try rig.store.workroomLive()?.power, .off)

        let unprotected = try HostRig()
        unprotected.monitorAvailable = false
        _ = unprotected.makeService()
        XCTAssertEqual(try unprotected.store.workroomLive()?.inputMonitor, .unavailable)
    }

    @MainActor
    func testALiveItemThatCannotNarrowClosesScreenControlThenTheProcess() async throws {
        let (rig, service, _, _) = try await onRig()
        rig.items.fail([ScreenWorkroomItems.live])
        service.turnOff()
        XCTAssertEqual(rig.terminated, 1, "the keychain still says on: the process ends so its pid dies")
        let (widening, other, _, _) = try await onRig()
        other.turnOff()
        widening.items.fail([ScreenWorkroomItems.live])
        await other.turnOn()
        XCTAssertTrue(other.isOn, "a write that only widens may fail: the stored item stays narrower")
        XCTAssertEqual(widening.terminated, 0)
        XCTAssertEqual(try widening.store.workroomLive()?.power, .off)
        widening.items.fail([])
        other.turnOff()
    }

    @MainActor
    func testWorkroomOpenedStandsInForTheSessionInRemoteStop() async throws {
        let (rig, service, _, devices) = try await onRig(phones: ["아이폰", "아이패드"])
        let mac = try PinnedMac(publicKey: rig.mac.publicKey, fingerprint: rig.mac.fingerprint)
        let now = rig.clock.now
        let end = try RemoteCommand(mac: mac, deviceKey: rig.ownerPhone.publicKey, action: .endSession, issuedAt: now)
        XCTAssertEqual(ScreenPush.apply(end, to: service, onSince: now.addingTimeInterval(-60), at: now), .nothingToDo,
                       "no Screen session and no Workroom: nothing to stop")
        let epoch = try rig.store.workroomEpoch()
        XCTAssertEqual(try rig.store.workroomEpoch(), epoch)

        // Only a registered phone whose switch is on, and only a note a session of it could still be open from.
        XCTAssertNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(String(repeating: "aa", count: 32), at: now))), "not registered here")
        XCTAssertNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, at: now.addingTimeInterval(-13 * 3600)))))
        XCTAssertNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, openedAt: now.addingTimeInterval(-13 * 3600), at: now))),
                     "refreshed, but opened longer ago than the absolute limit")
        await service.setWorkroom(devices[1], enabled: false, click: nil)
        XCTAssertNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[1].id, at: now))), "switched off here")
        XCTAssertNil(service.currentWorkroomHolder)

        XCTAssertEqual(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, at: now)))?.id, devices[0].id)
        XCTAssertEqual(service.currentWorkroomHolder?.deviceID, devices[0].id)
        let before = try rig.store.workroomEpoch()
        XCTAssertEqual(ScreenPush.apply(end, to: service, onSince: now.addingTimeInterval(-60), at: now), .applied)
        XCTAssertGreaterThan(try rig.store.workroomEpoch(), before, "지금 끊기 reaches the Workroom: every session of this Mac ends")
        XCTAssertNil(service.currentWorkroomHolder, "the epoch ended the sessions it stood for")

        // A note of a Workroom opened before the epoch went up names a session that already ended, even when written after it.
        XCTAssertNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, at: now.addingTimeInterval(-1)))))
        XCTAssertNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, openedAt: now.addingTimeInterval(-1), at: now))))
        XCTAssertNil(service.currentWorkroomHolder)
        // A command sent before that Workroom opened does not reach it.
        rig.clock.advance(600)
        XCTAssertNotNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, at: now.addingTimeInterval(600)))))
        let stale = try RemoteCommand(mac: mac, deviceKey: rig.ownerPhone.publicKey, action: .revokeConnected, issuedAt: now)
        XCTAssertEqual(ScreenPush.apply(stale, to: service, onSince: now.addingTimeInterval(-60), at: now), .superseded)
        XCTAssertTrue(service.devices.contains { $0.id == devices[0].id })

        // 「이 기기 해지」 of whoever is connected: the Workroom's phone.
        let revoke = try RemoteCommand(mac: mac, deviceKey: rig.ownerPhone.publicKey, action: .revokeConnected, issuedAt: now.addingTimeInterval(600))
        XCTAssertEqual(ScreenPush.apply(revoke, to: service, onSince: now.addingTimeInterval(-60), at: now), .applied)
        XCTAssertFalse(service.devices.contains { $0.id == devices[0].id })
        XCTAssertFalse(try rig.store.devices().contains { $0.id == devices[0].id })
        service.turnOff()
    }

    /// The holder lives in memory only. A Screen that quit 「켜 둔 채」, crashed or was updated while the sidecar kept running
    /// starts with none: the Workroom only paused, and the sidecar writes a note again when it sees Screen stop running and at
    /// least every 10 minutes while the session exists. That note still names when the session opened, so a 지금 끊기 sent
    /// while Screen was down reaches it.
    @MainActor
    func testANewScreenProcessKnowsNoHolderUntilTheSidecarWritesAgain() async throws {
        let (rig, service, _, devices) = try await onRig()
        let mac = try PinnedMac(publicKey: rig.mac.publicKey, fingerprint: rig.mac.fingerprint)
        let opened = rig.clock.now
        XCTAssertNotNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, at: opened))))
        XCTAssertEqual(service.currentWorkroomHolder?.deviceID, devices[0].id)
        await service.quit(keepingOn: true)
        let epoch = try rig.store.workroomEpoch()

        rig.clock.advance(300)
        let sentWhileDown = try RemoteCommand(mac: mac, deviceKey: rig.ownerPhone.publicKey, action: .endSession, issuedAt: rig.clock.now)
        rig.clock.advance(300)
        let next = rig.makeService()
        await next.turnOn()
        XCTAssertTrue(next.isOn)
        XCTAssertNil(next.currentWorkroomHolder, "memory only: the old process took its notes with it")

        // The sidecar's next note for the same session (it saw Screen stop running): written now, opened back then.
        XCTAssertEqual(next.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, openedAt: opened, at: rig.clock.now)))?.id, devices[0].id)
        XCTAssertEqual(next.currentWorkroomHolder?.deviceID, devices[0].id)
        XCTAssertEqual(next.currentWorkroomHolder?.openedAt, opened, "remote stop compares a command with when the session opened")
        XCTAssertEqual(ScreenPush.apply(sentWhileDown, to: next, onSince: rig.clock.now, at: rig.clock.now), .applied,
                       "sent after the session opened: not superseded by the later note")
        XCTAssertGreaterThan(try rig.store.workroomEpoch(), epoch, "every Workroom session of this Mac ends")
        next.turnOff()
    }

    /// A holder counts only within the idle window of its newest note: a session the sidecar stopped writing about (it idled
    /// out, the phone closed it, the sidecar is gone) is not 「whoever is connected」, so 「이 기기 해지」 of the connected device
    /// does not revoke that phone. A refreshed one is, by when it opened.
    @MainActor
    func testAHolderPastTheIdleWindowIsNotRevokedButARefreshedOneIs() async throws {
        let (rig, service, _, devices) = try await onRig()
        let mac = try PinnedMac(publicKey: rig.mac.publicKey, fingerprint: rig.mac.fingerprint)
        let start = rig.clock.now, opened = start.addingTimeInterval(-3 * 3600)
        func revokeConnected(issuedAt: Date) throws -> RemoteCommandOutcome {
            let command = try RemoteCommand(mac: mac, deviceKey: rig.ownerPhone.publicKey, action: .revokeConnected, issuedAt: issuedAt)
            return ScreenPush.apply(command, to: service, onSince: opened, at: rig.clock.now)
        }
        func registered() -> Bool { service.devices.contains { $0.id == devices[0].id } }

        XCTAssertNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, openedAt: opened, at: start.addingTimeInterval(-71 * 60)))),
                     "its newest note is older than the idle window")
        XCTAssertEqual(try revokeConnected(issuedAt: start), .nothingToDo)
        XCTAssertTrue(registered(), "a phone that is not connected keeps its registration")

        // Current when written, then nothing more for longer than the window: it lapses on its own.
        XCTAssertNotNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, openedAt: opened, at: start))))
        XCTAssertEqual(service.currentWorkroomHolder?.deviceID, devices[0].id)
        rig.clock.advance(70 * 60 + 1)
        XCTAssertNil(service.currentWorkroomHolder)
        XCTAssertEqual(try revokeConnected(issuedAt: rig.clock.now), .nothingToDo)
        XCTAssertTrue(registered())

        // The sidecar's refresh brings it back; a command sent after the session opened reaches it, even before the refresh.
        XCTAssertNotNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, openedAt: opened, at: rig.clock.now.addingTimeInterval(-300)))))
        XCTAssertEqual(try revokeConnected(issuedAt: opened.addingTimeInterval(-3600)), .superseded, "sent before the session opened")
        XCTAssertTrue(registered())
        XCTAssertEqual(try revokeConnected(issuedAt: start.addingTimeInterval(-3600)), .applied)
        XCTAssertFalse(registered())
        XCTAssertFalse(try rig.store.devices().contains { $0.id == devices[0].id })
        service.turnOff()
    }

    /// The sidecar writes `workroom-closed` when a session ends: that session no longer stands for anyone. Among the sessions
    /// left, the one opened last holds; a refresh of an older one does not make it newer.
    @MainActor
    func testAClosedNoteLetsItsSessionGo() async throws {
        let (rig, service, _, devices) = try await onRig(phones: ["아이폰", "아이패드"])
        let mac = try PinnedMac(publicKey: rig.mac.publicKey, fingerprint: rig.mac.fingerprint)
        let now = rig.clock.now
        let early = now.addingTimeInterval(-600), late = now.addingTimeInterval(-60)
        XCTAssertNotNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, at: early))))
        XCTAssertNotNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[1].id, at: late))))
        XCTAssertEqual(service.currentWorkroomHolder?.deviceID, devices[1].id, "the session opened last")
        XCTAssertNotNil(service.noteWorkroomOpened(try XCTUnwrap(openedNote(devices[0].id, openedAt: early, at: now))))
        XCTAssertEqual(service.currentWorkroomHolder?.deviceID, devices[1].id, "a refresh is not a newer session")

        // A closed note of another session (same device, another opening) changes nothing.
        service.noteWorkroomClosed(try XCTUnwrap(closedNote(devices[1].id, openedAt: late.addingTimeInterval(-1), at: now)))
        XCTAssertEqual(service.currentWorkroomHolder?.deviceID, devices[1].id)
        service.noteWorkroomClosed(try XCTUnwrap(closedNote(devices[1].id, openedAt: late, at: now)))
        XCTAssertEqual(service.currentWorkroomHolder?.deviceID, devices[0].id)
        service.noteWorkroomClosed(try XCTUnwrap(closedNote(devices[0].id, openedAt: early, at: now)))
        XCTAssertNil(service.currentWorkroomHolder)

        let epoch = try rig.store.workroomEpoch()
        let end = try RemoteCommand(mac: mac, deviceKey: rig.ownerPhone.publicKey, action: .endSession, issuedAt: now)
        XCTAssertEqual(ScreenPush.apply(end, to: service, onSince: early, at: now), .nothingToDo, "「끊을 연결이 없었습니다」")
        XCTAssertEqual(try rig.store.workroomEpoch(), epoch)

        // Read from the mailbox in one pass: notes of the same moment are applied opened first, so a session that opened and
        // closed between two rounds is not left behind, whatever order the file names sort in.
        let push = ScreenPush(client: ScreenPushClient(endpoint: PushEndpoint("https://push.invalid/screen-push"), transport: RecordingPushTransport()))
        push.adopt(identity: rig.mac)
        let folder = rig.folder.appending(path: "closed-outbox")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let stamp = String(milliseconds(now))
        try Data(noteText("workroom-closed", devices[0].id, openedAt: now, at: now).utf8).write(to: folder.appending(path: "\(stamp)-workroom-closed-00000000.json"))
        try Data(noteText("workroom-opened", devices[0].id, openedAt: now, at: now).utf8).write(to: folder.appending(path: "\(stamp)-workroom-opened-00000000.json"))
        push.takeWorkroomNotes(from: folder, service: service, now: now)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path), [])
        XCTAssertNil(service.currentWorkroomHolder)
        service.turnOff()
    }

    @MainActor
    func testWorkroomOpenedTellsTheOtherPhonesOnceAsAConnection() async throws {
        let (rig, service, signers, devices) = try await onRig()
        let transport = RecordingPushTransport()
        let push = ScreenPush(client: ScreenPushClient(endpoint: PushEndpoint("https://push.invalid/screen-push"), transport: transport))
        push.adopt(identity: rig.mac)
        let folder = rig.folder.appending(path: "opened-outbox")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let now = rig.clock.now
        func drop(_ name: String, _ text: String) throws { try Data(text.utf8).write(to: folder.appending(path: name)) }
        try drop("1.json", noteText("workroom-opened", devices[0].id, openedAt: now))
        // A resume of the same session within the same round: the same opening, told once.
        try drop("2.json", noteText("workroom-opened", devices[0].id, openedAt: now, at: now.addingTimeInterval(1)))
        try drop("3.json", "{\"version\":1,\"kind\":\"needs-answer\"}")
        // A Workroom notice in the same mailbox is left for its own reader (`deliverWorkroomActivity`), never dropped here.
        try drop("0.json", "{\"version\":1,\"kind\":\"needs-answer\",\"session\":\"\(String(repeating: "ab", count: 16))\","
                 + "\"turn\":7,\"label\":\"\",\"observedAt\":\(milliseconds(now))}")
        push.takeWorkroomNotes(from: folder, service: service, now: now)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path), ["0.json"],
                       "each note is removed before use, anything unreadable is removed, a notice waits")
        XCTAssertEqual(WeeklyUsageOutbox.takeWorkroom(from: folder, activityLimit: 1).activity.map(\.turn), [7])
        XCTAssertEqual(service.currentWorkroomHolder?.deviceID, devices[0].id)
        _ = await eventually { transport.events.all.count == 1 }
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(transport.events.all.count, 1, "the same phone within 120 seconds is told once")
        let event = try XCTUnwrap(transport.events.all.first)
        XCTAssertEqual(event.kind, .connected, "kind 1, as a Screen connection")
        XCTAssertEqual(event.actorID, signers[0].fingerprint)
        XCTAssertFalse(event.recipients.contains(signers[0].fingerprint), "not to the phone that opened it")
        XCTAssertTrue(event.recipients.contains(rig.ownerPhone.fingerprint))

        // A session opened ten minutes ago, announced again just now (a refresh, or a new Screen process): it still stands in
        // for remote stop but is not told as a new connection.
        try drop("4.json", noteText("workroom-opened", rig.ownerPhone.id, openedAt: now.addingTimeInterval(-600), at: now))
        push.takeWorkroomNotes(from: folder, service: service, now: now)
        try? await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(transport.events.all.count, 1)
        service.noteWorkroomClosed(try XCTUnwrap(closedNote(devices[0].id, openedAt: now, at: now)))
        XCTAssertEqual(service.currentWorkroomHolder?.deviceID, rig.ownerPhone.id)
        service.turnOff()
    }
}
#endif
