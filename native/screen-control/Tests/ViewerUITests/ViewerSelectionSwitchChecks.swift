#if os(macOS)
import CryptoKit
import XCTest
@testable import ScreenControlCore
@testable import AgentsToZViewer

/// Revision 7 (2026-11-08, the person: 「3호서는 1호 2호 등등을 복수로 여러게 띄울수있는방식」): up to four desktops at once,
/// one window per Mac. Before it, a second Mac replaced the first (Revision 5) and 2026-11-07 a busy Viewer refused it.
@MainActor final class ViewerSelectionSwitchChecks: XCTestCase {
    private final class Window {}

    func testASecondMacOpensASecondSessionWithoutEndingTheFirst() {
        var book = ViewerSessionBook<Window>()
        let first = Window(), second = Window()
        XCTAssertEqual(book.decide("1호", connecting: nil), .connect)
        XCTAssertTrue(book.opened("1호", first))
        XCTAssertEqual(book.decide("2호", connecting: nil), .connect, "another Mac connects beside the open one")
        XCTAssertTrue(book.opened("2호", second))
        XCTAssertEqual(book.ids, ["1호", "2호"])
        XCTAssertTrue(book.value(for: "1호") === first, "the first session is untouched")
        // A late close from the first window frees only that one.
        XCTAssertTrue(book.closed(first)); XCTAssertEqual(book.ids, ["2호"])
        XCTAssertFalse(book.closed(first), "an older session object frees nothing else")
        XCTAssertTrue(book.value(for: "2호") === second)
    }

    func testTheSameMacComesForwardAndNeverOpensASecondWindow() {
        var book = ViewerSessionBook<Window>()
        let open = Window()
        XCTAssertTrue(book.opened("1호", open))
        XCTAssertEqual(book.decide("1호", connecting: nil), .bringForward)
        XCTAssertEqual(book.decide("1호", connecting: "2호"), .bringForward)
        XCTAssertFalse(book.opened("1호", Window()), "one window per Mac")
        XCTAssertTrue(book.value(for: "1호") === open); XCTAssertEqual(book.count, 1)
    }

    func testChoicesWhileConnectingWaitInOrderAndAreNeverDuplicated() {
        var book = ViewerSessionBook<Window>()
        XCTAssertEqual(book.decide("2호", connecting: "1호"), .queued)
        book.enqueue("2호")
        XCTAssertEqual(book.decide("2호", connecting: "1호"), .alreadyConnecting)
        XCTAssertEqual(book.decide("1호", connecting: "1호"), .alreadyConnecting)
        XCTAssertEqual(book.decide("4호", connecting: "1호"), .queued)
        book.enqueue("4호"); book.enqueue("2호")
        XCTAssertEqual(book.queued, ["2호", "4호"])
        XCTAssertEqual(book.nextQueued(), "2호"); XCTAssertEqual(book.nextQueued(), "4호"); XCTAssertNil(book.nextQueued())
        book.enqueue("2호"); book.enqueue("4호"); book.dropQueued { $0 == "2호" }
        XCTAssertEqual(book.queued, ["4호"], "a Mac removed or no longer in the community leaves the queue")
    }

    /// 2026-11-09: a choice waiting when the community registration check expired left the queue without a word. It is named
    /// now, with the one step, and a name never outlives its choice.
    func testAChoiceDroppedWhenItsMacLeavesTheListIsNamed() {
        var book = ViewerSessionBook<Window>()
        book.enqueue("id-1", name: "1호"); book.enqueue("id-2", name: "2호"); book.enqueue("id-3")
        XCTAssertEqual(book.dropQueued { $0 != "id-2" }, ["1호", "id-3"], "in the order they waited; the id when no name was given")
        XCTAssertEqual(book.queued, ["id-2"])
        XCTAssertEqual(book.dropQueued { _ in false }, [], "nothing dropped, nothing said")
        XCTAssertEqual(book.nextQueued(), "id-2")
        book.enqueue("id-2"); XCTAssertEqual(book.dropQueued { _ in true }, ["id-2"], "the name left with the choice that started")
        book.enqueue("id-4", name: "4호"); _ = book.tripAll(); book.enqueue("id-4")
        XCTAssertEqual(book.dropQueued { _ in true }, ["id-4"], "lock or quit forgets the names too")
        let line = ViewerSelectionText.notOpened(["1호", "2호"])
        XCTAssertTrue(line.hasPrefix("‘1호’, ‘2호’ 화면은 "), line)
        XCTAssertTrue(line.contains("열지 않았습니다") && line.contains("「커뮤니티 목록 새로 고침」 뒤 목록에 있으면 다시 고르세요."), line)
        XCTAssertFalse(line.contains("\n"), "one line")
    }

    /// The wiring: the connection called off and every dropped waiting choice are named in one line, said after the sessions
    /// that ended said theirs; the button it names is the list's own.
    func testARegistrationThatExpiresNamesEveryChoiceItDidNotOpen() throws {
        let list = try source("TargetList.swift")
        let changed = try body(list, from: "private func communityChanged() {", to: "private func presentCommunity()")
        XCTAssertTrue(changed.contains("let calledOff = connecting.flatMap { stored($0.id) == nil ? connectingName : nil }"))
        XCTAssertTrue(changed.contains("let notOpened = (calledOff.map { [$0] } ?? []) + book.dropQueued { stored($0) == nil }"))
        XCTAssertTrue(changed.contains("if calledOff != nil { callOffConnecting(ViewerSelectionText.notOpened(notOpened)) }"))
        let said = try XCTUnwrap(changed.range(of: "if !notOpened.isEmpty { say(ViewerSelectionText.notOpened(notOpened)) }"))
        for earlier in ["open.session.end(.here", "refreshRequestBanner()", "startNextQueued()"] {
            XCTAssertLessThan(try XCTUnwrap(changed.range(of: earlier), earlier).lowerBound, said.lowerBound, earlier)
        }
        let trusted = try body(list, from: "private func connectTrusted(_ id:String,", to: "private func startNextQueued()")
        XCTAssertTrue(trusted.contains("book.enqueue(id, name: name)"), "a waiting choice keeps the name it was shown with")
        let connect = try body(list, from: "private func connectInternal(", to: "private func callOffConnecting(")
        XCTAssertTrue(connect.contains("connecting = (id, mine, keyboard, task)\n        connectingName = target.displayName"))
        XCTAssertTrue(list.contains("PresentationButton(title: \"커뮤니티 목록 새로 고침\")"))
    }

    /// 2026-11-09: the shared community sentences name 「커뮤니티 목록 새로 고침」 only on the Viewer, which draws it; the phone
    /// reads the same sentences without it.
    func testTheViewerAddsOnlyItsOwnListButtonToTheSharedCommunitySentences() throws {
        let list = try source("TargetList.swift")
        XCTAssertTrue(list.contains("PresentationButton(title: \"\(ViewerConnection.listRefresh)\")"))
        let verification = ViewerConnection.communityMessage(for: CommunityScreenConnectError(.verification, code: "v"), name: "3호")
        XCTAssertTrue(verification.contains("「\(ViewerConnection.listRefresh)」을 누른 뒤 다시 시도하세요."))
        XCTAssertTrue(verification.hasSuffix("(코드: v)"))
        let notListening = ViewerConnection.communityMessage(for: CommunityScreenConnectError(.notListening, code: "n"), name: "3호")
        XCTAssertEqual(notListening, CommunityScreenConnectError(.notListening, code: "n").message(name: "3호"))
        XCTAssertFalse(notListening.contains("커뮤니티 기기 원격 허용"))
    }

    func testAFifthMacIsRefusedWithASentenceAndConnectingOrWaitingCountsTowardFour() {
        var book = ViewerSessionBook<Window>()
        for name in ["1호", "2호", "3호"] { XCTAssertTrue(book.opened(name, Window())) }
        XCTAssertEqual(book.decide("4호", connecting: nil), .connect)
        XCTAssertEqual(book.decide("5호", connecting: "4호"), .atCapacity, "the one connecting holds the fourth place")
        XCTAssertTrue(book.opened("4호", Window()))
        XCTAssertEqual(book.decide("5호", connecting: nil), .atCapacity)
        XCTAssertFalse(book.opened("5호", Window()), "never a fifth window")
        XCTAssertEqual(book.decide("2호", connecting: nil), .bringForward, "an open Mac still comes forward at four")
        var waiting = ViewerSessionBook<Window>()
        XCTAssertTrue(waiting.opened("1호", Window())); waiting.enqueue("3호"); waiting.enqueue("4호")
        XCTAssertEqual(waiting.decide("5호", connecting: "2호"), .atCapacity)
        XCTAssertEqual(ViewerSelectionSwitch.maximum, 4)
        XCTAssertTrue(ViewerSelectionText.atCapacity.contains("4대까지"))
        XCTAssertTrue(ViewerSelectionText.atCapacity.contains("닫은 뒤 다시 누르세요"))
        XCTAssertFalse(ViewerSelectionText.atCapacity.contains("확인하지 못했습니다"))
    }

    func testLockSleepOrQuitEndsEveryOpenSessionAndDropsEveryWaitingChoice() {
        var book = ViewerSessionBook<Window>()
        let a = Window(), b = Window()
        book.opened("1호", a); book.opened("2호", b); book.enqueue("3호")
        let ended = book.tripAll()
        XCTAssertEqual(ended.count, 2); XCTAssertTrue(ended[0] === a && ended[1] === b)
        XCTAssertTrue(book.queued.isEmpty, "nothing waiting opens later by itself")
        for each in ended { book.closed(each) }
        XCTAssertTrue(book.isEmpty)
        XCTAssertTrue(ViewerSelectionText.trippedAll(2).contains("2개를 모두 끝냈습니다"))
        XCTAssertFalse(ViewerSelectionText.trippedAll(1).contains("모두"))
    }

    /// Two session windows, each with its own forwarder: an event goes to the one window it belongs to, and only while that
    /// window has the keyboard focus, so exactly one Mac (or none) receives it.
    func testInputGoesOnlyToTheKeyWindowsSession() {
        typealias Window = (eventHere: Bool, key: Bool)
        func receivers(_ windows: [Window]) -> [Int] {
            windows.indices.filter { ViewerInputRoute.forwards(eventInThisWindow: windows[$0].eventHere, thisWindowIsKey: windows[$0].key, sessionOver: false) }
        }
        XCTAssertEqual(receivers([(true, true), (false, false)]), [0])
        XCTAssertEqual(receivers([(false, true), (true, false)]), [], "a click into the other window only makes it key")
        XCTAssertEqual(receivers([(false, false), (false, false)]), [], "the list or another app has the focus")
        XCTAssertFalse(ViewerInputRoute.forwards(eventInThisWindow: true, thisWindowIsKey: true, sessionOver: true))
    }

    /// The device-trust path takes no per-event HumanProof: input AgentsToZ Screen injected here (another device controlling
    /// this Mac), this process's own events and events with no hardware source are never passed on to the next Mac.
    func testTrustedSessionsDropInjectedInputSoControlNeverChains() {
        XCTAssertTrue(ViewerInputRoute.trustedAccepts(sourcePid: 0, ownPid: 900, screenPid: 700), "the hardware (window server)")
        XCTAssertTrue(ViewerInputRoute.trustedAccepts(sourcePid: 0, ownPid: 900, screenPid: nil))
        XCTAssertFalse(ViewerInputRoute.trustedAccepts(sourcePid: 700, ownPid: 900, screenPid: 700), "Screen's injected input")
        XCTAssertFalse(ViewerInputRoute.trustedAccepts(sourcePid: 900, ownPid: 900, screenPid: 700), "this Viewer's own events")
        XCTAssertFalse(ViewerInputRoute.trustedAccepts(sourcePid: -1, ownPid: 900, screenPid: 700), "no hardware event behind it")
    }

    func testTwoSelectionsReadOneAfterTheOtherAreBothKeptAndCancelInvalidatesBoth() async throws {
        let fence = ViewerSelectionFence()
        let gate = AsyncStream<Void>.makeStream()
        let first = Task { @MainActor in try await fence.prepare { for await _ in gate.stream { break }; return "1호" } }
        await Task.yield()
        let second = try await fence.prepare { "2호" }
        gate.continuation.yield(); gate.continuation.finish()
        let firstValue = try await first.value
        XCTAssertEqual([firstValue, second], ["1호", "2호"], "a second pick no longer invalidates the first")
        let held = AsyncStream<Void>.makeStream()
        let pending = Task { @MainActor in try await fence.prepare { for await _ in held.stream { break }; return "3호" } }
        await Task.yield()
        fence.cancel(); held.continuation.yield(); held.continuation.finish()
        do { _ = try await pending.value; XCTFail("a read in flight across a lock must not open") }
        catch { XCTAssertTrue(error is ViewerSelectionFenceError) }
    }

    /// 2026-11-08 review: one pull reads Screen's choices, then the main app's, up to four each. A lock between two of those
    /// reads (not only during one) must stop every read after it: before, the next read started a fresh fence after the lock,
    /// took the main app's choice and connected on a locked Mac.
    func testALockBetweenTwoReadsOfOnePullStopsEveryLaterRead() async throws {
        let fence = ViewerSelectionFence()
        let mark = fence.mark
        let first = try await fence.prepare(since: mark) { "1호" }
        XCTAssertEqual(first, "1호", "reads of one pull pass while nothing intervened")
        fence.cancel()
        var taken = false
        do { _ = try await fence.prepare(since: mark) { taken = true; return "2호" }; XCTFail("a read after the lock must not open") }
        catch { XCTAssertTrue(error is ViewerSelectionFenceError) }
        XCTAssertFalse(taken, "the main app's choice is not even taken, so it is not used up either")
        let next = try await fence.prepare(since: fence.mark) { "3호" }
        XCTAssertEqual(next, "3호", "a pull started after the lock (a reopen by the person) reads again")
    }

    /// The wiring of the rule above: one mark for the whole pull, handed to every read; lock, sleep and quit also drop a
    /// re-pull that was asked for before them.
    func testEveryReadOfAPullIsFencedFromThePullsStart() throws {
        let list = try source("TargetList.swift")
        let pull = try body(list, from: "private func pullSelections() {", to: "\n    }\n")
        XCTAssertTrue(pull.contains("screenSelectionLifecycle.mark"))
        XCTAssertTrue(pull.contains("consumeScreenSelection(since:mark)") && pull.contains("consumeMainSelection(since:mark)"))
        let screen = try body(list, from: "private func consumeScreenSelection(", to: "private func consumeMainSelection(")
        let main = try body(list, from: "private func consumeMainSelection(", to: "func say(_ text: String)")
        XCTAssertTrue(screen.contains("prepareScreenSelection(since:mark)") && main.contains("prepareScreenSelection(since:mark)"))
        XCTAssertTrue(try body(list, from: "func prepareScreenSelection<", to: "\n    }\n").contains("screenSelectionLifecycle.prepare(since:mark,using:read)"))
        for name in ["func guardTripped() {", "func endAll() {"] {
            let caller = try body(list, from: name, to: "\n    }\n")
            XCTAssertTrue(caller.contains("screenSelectionLifecycle.cancel()") && caller.contains("pullAgain = false"), name)
        }
    }

    // MARK: The main app's 「화면 보기」

    func testTheMainAppsAnswerIsExactlyOneLowercaseDeviceIDOrNothing() {
        let id = "0b9d6a3e-1c2f-4e5a-9b7c-1234567890ab"
        XCTAssertEqual(ViewerMainSelection.answer(Data("{\"v\":1,\"hint\":\"\(id)\"}".utf8)), id)
        for bad in ["{\"v\":1,\"hint\":null}", "{\"v\":2,\"hint\":\"\(id)\"}", "{\"v\":true,\"hint\":\"\(id)\"}",
                    "{\"v\":1,\"hint\":\"\(id.uppercased())\"}", "{\"v\":1,\"hint\":\"\(id)\",\"open\":true}",
                    "{\"hint\":\"\(id)\"}", "{\"v\":1,\"hint\":\"../../etc\"}", "[\"\(id)\"]", "not json"] {
            XCTAssertNil(ViewerMainSelection.answer(Data(bad.utf8)), bad)
        }
        XCTAssertNil(ViewerMainSelection.answer(Data(repeating: 0x20, count: 300)))
        XCTAssertEqual(ViewerMainSelection.frame(Data("ab".utf8)), Data([0, 0, 0, 2, 0x61, 0x62]))
        XCTAssertTrue(ViewerMainSelection.mainRequirement.contains("identifier \"com.intenet.agentstozbycs\""))
        XCTAssertTrue(ViewerMainSelection.mainRequirement.contains("leaf[subject.OU] = \"DA8QKAQ2C9\""))
    }

    func testKeyboardShortcutHasNoDeviceOrTextPayload() {
        XCTAssertTrue(ViewerMainSelection.keyboardAnswer(Data(#"{"v":1,"openKeyboard":true}"#.utf8)))
        for refused in [#"{"v":1,"openKeyboard":false}"#, #"{"v":true,"openKeyboard":true}"#,
                        #"{"v":1,"openKeyboard":1}"#, #"{"v":1,"openKeyboard":true,"text":"x"}"#,
                        #"{"v":1,"openKeyboard":true,"hint":"x"}"#] {
            XCTAssertFalse(ViewerMainSelection.keyboardAnswer(Data(refused.utf8)), refused)
        }
    }

    /// The id carries no authority: only one current desktop peer in this Viewer's own issuer-signed directory matches it.
    func testTheNamedMacIsLookedUpOnlyInTheSignedDirectory() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "Fixtures/community-desktop-trust-v1.json")
        let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any], a = fixture["authority"] as! [String: String]
        let key = try P256Key(a["issuerPublicKey"]!)
        let authority = try ScreenCommunityAuthority(origin: URL(string: a["origin"]!)!, issuer: key, profileID: a["profileId"]!)
        let at = Date(timeIntervalSince1970: (fixture["at"] as! NSNumber).doubleValue / 1000)
        let envelope = try JSONDecoder().decode(ScreenCommunityEnvelope.self, from: JSONSerialization.data(withJSONObject: fixture["controllerEnvelope"]!))
        let grant = try CommunityAccessReply.verify(envelope, authority: authority, now: at).authorization(authority: authority, now: at)
        func peer(_ agent: String?, kind: CommunityDeviceKind = .desktop, current: Bool = true) -> CommunityAuthorization {
            let b = grant.body
            return CommunityAuthorization(body: .init(version: b.version, communityId: b.communityId, profileId: b.profileId, enrollmentId: b.enrollmentId,
                deviceId: b.deviceId, deviceKind: kind, name: b.name, hostPublicKey: b.hostPublicKey, publicKey: b.publicKey,
                biometricPublicKey: b.biometricPublicKey, controlKey: b.controlKey, agentDeviceId: agent, capabilities: b.capabilities,
                revision: b.revision, keyEpoch: b.keyEpoch, issuedAt: b.issuedAt,
                expiresAt: current ? Int64(Date().timeIntervalSince1970 * 1000) + 60_000 : 1, authenticationPolicy: b.authenticationPolicy), envelope: grant.envelope)
        }
        let one = "0b9d6a3e-1c2f-4e5a-9b7c-1234567890ab", two = "1c8e7b4f-2d3a-4f6b-8c9d-0987654321ba"
        let rows = [("row-1", peer(one)), ("row-2", peer(two)), ("row-old", peer("2e7f8c5a-3e4b-4a7c-9d0e-aaaaaaaaaaaa", current: false))]
        XCTAssertEqual(ViewerMainSelection.target(for: two, in: rows), "row-2")
        XCTAssertNil(ViewerMainSelection.target(for: "2e7f8c5a-3e4b-4a7c-9d0e-aaaaaaaaaaaa", in: rows), "an expired peer opens nothing")
        XCTAssertNil(ViewerMainSelection.target(for: "3f6a9d6b-4f5c-4b8d-8e1f-bbbbbbbbbbbb", in: rows), "an unknown id opens nothing")
        XCTAssertNil(ViewerMainSelection.target(for: one, in: rows + [("row-dup", peer(one))]), "two rows for one id: neither")
        XCTAssertNil(ViewerMainSelection.target(for: one, in: [("phone", peer(one, kind: .mobile))]), "only a desktop")
        XCTAssertTrue(ViewerMainSelection.unknown.contains("찾지 못했습니다"))
        // 2026-11-09: a current desktop row with no community device id (registered without any agent feature) can never
        // match, so it is named instead of the pick reading as a list that only needs refreshing.
        XCTAssertNil(ViewerMainSelection.target(for: one, in: [("row-2", peer(nil))]), "no id, no match")
        let named = [(name: "1호", peer: peer(one)), (name: "2호", peer: peer(nil)), (name: "옛 3호", peer: peer(nil, current: false)),
                     (name: "폰", peer: peer(nil, kind: .mobile)), (name: "4호", peer: peer(nil))]
        XCTAssertEqual(ViewerMainSelection.unlinked(in: named), ["2호", "4호"], "only current desktops with no id, in list order")
        XCTAssertEqual(ViewerMainSelection.unlinked(in: [(name: "1호", peer: peer(one))]), [])
    }

    /// The sentence names those rows, what works now and the one step on that Mac, with the buttons as they are spelled; the
    /// list says it whenever the pick matched nothing and such a row exists.
    func testAMacRegisteredWithoutAgentFeaturesIsNamedNotPassedOver() throws {
        let line = ViewerMainSelection.unlinked(["2호", "4호"])
        XCTAssertTrue(line.hasPrefix("AgentsToZ에서 고른 Mac을 찾지 못했습니다 · ‘2호’, ‘4호’은(는) 에이전트 기능 없이 등록되어 「화면 보기」로 찾을 수 없습니다."), line)
        XCTAssertTrue(line.contains("그 Mac이면 목록에서 직접 연결하고"), line)
        XCTAssertFalse(line.contains("\n"), "one status line")
        let list = try source("TargetList.swift"), sheet = try source("ViewerCommunitySheet.swift")
        for (button, text, kind) in [("커뮤니티 기기 등록·승인…", list, "PresentationButton"),
            ("전체 선택", sheet, "PresentationButton"), ("선택한 기능 한 번에 등록 요청", sheet, "HumanButton")] {
            XCTAssertTrue(line.contains("「\(button)」"), button)
            XCTAssertTrue(text.contains("\(kind)(title: \"\(button)\")"), "the Viewer's own button: \(button)")
        }
        let main = try body(list, from: "private func consumeMainSelection(", to: "func say(_ text: String)")
        let found = try XCTUnwrap(main.range(of: "if let found=ViewerMainSelection.target(for:deviceId"))
        let unlinked = try XCTUnwrap(main.range(of: "ViewerMainSelection.unlinked(in:"))
        XCTAssertLessThan(found.lowerBound, unlinked.lowerBound, "a match always opens first")
        XCTAssertTrue(main.contains("return unlinked.isEmpty ? .unknown : .unlinked(unlinked)"))
        XCTAssertTrue(main.contains("case .unlinked(let names): say(ViewerMainSelection.unlinked(names))"))
    }

    // MARK: Wiring (TargetList is an app-target controller no unit check connects)

    private func source(_ name: String) throws -> String {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try String(contentsOf: root.appending(path: "Sources/AgentsToZViewer/\(name)"), encoding: .utf8)
    }
    private func body(_ text: String, from start: String, to end: String) throws -> String {
        let s = try XCTUnwrap(text.range(of: start), start)
        let e = try XCTUnwrap(text.range(of: end, range: s.upperBound..<text.endIndex), end)
        return String(text[s.upperBound..<e.lowerBound])
    }

    /// 2026-11-09: a trusted choice for a Mac without device trust said only 「현재 기기 신뢰 권한을 확인한 뒤 다시
    /// 연결하세요.」 while that Mac's row drew a 「연결」 that works. The sentence names that row and button, the row is drawn
    /// again so it shows it, and nothing opens from the sentence itself.
    func testAChoiceWithoutDeviceTrustNamesTheRowsOwnConnect() throws {
        let list = try source("TargetList.swift")
        XCTAssertTrue(list.contains("row = HumanButton(title: target.displayName)"), "a row without device trust uses the existing human gate")
        XCTAssertTrue(list.contains("row = PresentationButton(title: target.displayName)"))
        let line = ViewerSelectionText.noDeviceTrust("2호")
        XCTAssertTrue(line.contains("이 Mac에서 목록의 ‘2호’ 항목을 직접 누르세요."), line)
        XCTAssertFalse(line.contains("\n"), "one status line")
        XCTAssertTrue(ViewerSelectionText.notInList.contains("「\(ViewerConnection.listRefresh)」"))
        let trusted = try body(list, from: "private func connectTrusted(_ id:String,", to: "private func startNextQueued()")
        let refused = try body(trusted, from: "guard desktopTrustSelection(id) != nil else {", to: "book.decide(")
        XCTAssertTrue(refused.contains("if let target=stored(id) { say(ViewerSelectionText.noDeviceTrust(target.displayName)); Task { [weak self] in self?.refresh() } }"))
        XCTAssertTrue(refused.contains("else { say(ViewerSelectionText.notInList) }"))
        XCTAssertFalse(refused.contains("현재 기기 신뢰 권한을 확인한 뒤"))
        for opening in ["connectInternal(", "connect(id", "enqueue("] { XCTAssertFalse(refused.contains(opening), "nothing opens without device trust: \(opening)") }
        XCTAssertTrue(ViewerMainSelection.unknown.contains(ViewerConnection.listRefresh))
        XCTAssertTrue(ViewerMainSelection.unknown.contains("목록에서 Mac 이름을 누르세요"))
        XCTAssertFalse(ViewerMainSelection.unknown.contains("목록을 갱신"))
    }

    func testEveryChoiceIsValidatedThenOpensOnlyThroughTheTrustedConnection() throws {
        let list = try source("TargetList.swift")
        let screen = try body(list, from: "private func consumeScreenSelection(", to: "private func consumeMainSelection(")
        let validate = try XCTUnwrap(screen.range(of: "try hint.validate(")), open = try XCTUnwrap(screen.range(of: "connectTrusted(selected)"))
        XCTAssertLessThan(validate.lowerBound, open.lowerBound, "nothing opens before the chosen desktop is verified")
        XCTAssertFalse(screen.contains("active"), "a Viewer with a session open still takes the choice")
        XCTAssertFalse(screen.contains("connectInternal("))
        let main = try body(list, from: "private func consumeMainSelection(", to: "func say(_ text: String)")
        let authorization = try XCTUnwrap(main.range(of: "account.currentAuthorization()"))
        let lookup = try XCTUnwrap(main.range(of: "ViewerMainSelection.target(for:deviceId"))
        XCTAssertLessThan(authorization.lowerBound, lookup.lowerBound)
        XCTAssertLessThan(try XCTUnwrap(main.range(of: "prepareScreenSelection")).lowerBound, try XCTUnwrap(main.range(of: "ViewerMainSelection.take()")).lowerBound,
                          "the socket read is fenced too, so a lock while it waits opens nothing")
        XCTAssertTrue(main.contains("say(ViewerMainSelection.unknown)"))
        XCTAssertTrue(main.contains("connectTrusted(selected)")); XCTAssertFalse(main.contains("connectInternal("))
        let trusted = try body(list, from: "private func connectTrusted(_ id:String,", to: "private func startNextQueued()")
        XCTAssertLessThan(try XCTUnwrap(trusted.range(of: "guard desktopTrustSelection(id) != nil")).lowerBound,
                          try XCTUnwrap(trusted.range(of: "book.decide(")).lowerBound, "a waiting choice is checked again when it starts")
        let legacy = try body(list, from: "private func connect(_ id: String, _ proof: HumanProof) {", to: "private func connectTrusted(")
        XCTAssertFalse(legacy.contains("enqueue"), "a Touch ID connection is never queued")
    }

    func testKeyboardShortcutShowsPreparationAndOnlyAnExplicitSelectionMovesItsDraft() throws {
        let app = try source("ViewerApp.swift")
        XCTAssertTrue(app.contains("if shortcut { list.showKeyboardShortcut() }"))
        let list = try source("TargetList.swift")
        let shortcut = try body(list, from: "func showKeyboardShortcut() {", to: "private func finishKeyboardPreparation(")
        XCTAssertTrue(shortcut.contains("showKeyboardForOpenSession()") && shortcut.contains("keyboardDraft.focusComposer()"))
        let preparation = try body(list, from: "private func showKeyboardPreparation() {", to: "private func makeKeyboardPanel()")
        XCTAssertTrue(preparation.contains("panel.makeKeyAndOrderFront(nil)"))
        XCTAssertFalse(preparation.contains("showList()") || preparation.contains("connectTrusted(") || preparation.contains("connectInternal("))
        let transfer = try body(list, from: "private func finishKeyboardPreparation(", to: "private func closeKeyboardPreparation()")
        XCTAssertTrue(transfer.contains("id == keyboardPreparationID") && transfer.contains("showKeyboardOnly(draft: keyboardDraft)"))
        let window = try source("SessionWindow.swift")
        XCTAssertTrue(window.contains("inputHoldBanner.isHidden = !session.inputHeldAtMac"))
    }

    func testClickingAMacConnectsThroughItsExistingTrustPath() throws {
        let list = try source("TargetList.swift")
        let row = try body(list, from: "private func addConnectionRow(for", to: "private func legacySettings(")
        XCTAssertTrue(row.contains("desktopTrustSelection(target.id)"))
        XCTAssertTrue(row.contains("PresentationButton(title: target.displayName)") && row.contains("connectTrusted(target.id)"))
        XCTAssertTrue(row.contains("HumanButton(title: target.displayName)") && row.contains("connect(target.id, proof)"))
        XCTAssertFalse(row.contains("connectInternal("))
        XCTAssertFalse(list.contains("openSelectedMacs") || list.contains("toggleMacSelection"))
    }

    func testLockQuitAndTheWindowsAreWiredToEveryOpenSession() throws {
        let list = try source("TargetList.swift")
        let tripped = try body(list, from: "func guardTripped() {", to: "\n    }\n")
        XCTAssertTrue(tripped.contains("let open = book.tripAll()") && tripped.contains("for each in open { each.session.end(.guardTripped) }"))
        XCTAssertTrue(tripped.contains("screenSelectionLifecycle.cancel()") && tripped.contains("callOffConnecting("))
        let endAll = try body(list, from: "func endAll() {", to: "\n    }\n")
        XCTAssertTrue(endAll.contains("book.tripAll()") && endAll.contains("callOffConnecting(") && endAll.contains("screenSelectionLifecycle.cancel()"))
        let app = try source("ViewerApp.swift")
        XCTAssertTrue(try body(app, from: "func applicationWillTerminate(", to: "\n    }\n").contains("list?.endAll()"))
        let forwarder = try source("InputForwarder.swift")
        XCTAssertTrue(forwarder.contains("ViewerInputRoute.forwards(") && forwarder.contains("ViewerInputRoute.trustedAccepts("))
        let window = try source("SessionWindow.swift")
        XCTAssertTrue(window.contains("window.tabbingMode = .disallowed") && window.contains("입력 대상: "))
        XCTAssertTrue(try body(list, from: "private func open(", to: "\n    }\n").contains("book.opened(target.id"))
        // The last window closing shows the list as `show` did (community refresh included), but takes no choice: nothing
        // opens by itself after a session ends.
        let closed = try body(list, from: "private func closed(", to: "\n    }\n")
        XCTAssertTrue(closed.contains("if book.isEmpty, connecting == nil { showList() }"))
        let showList = try body(list, from: "private func showList() {", to: "\n    }\n")
        XCTAssertTrue(showList.contains("communityAccount?.resume(); refreshCommunity()"))
        XCTAssertFalse(showList.contains("pullSelections") || showList.contains("consume"))
    }
}

/// The fixture's issuer key, as ViewerDesktopTrustChecks reads it.
private func P256Key(_ base64: String) throws -> P256.Signing.PublicKey {
    try P256.Signing.PublicKey(x963Representation: ScreenCommunityRequest.decodeBase64(base64, max: 87))
}
#endif
