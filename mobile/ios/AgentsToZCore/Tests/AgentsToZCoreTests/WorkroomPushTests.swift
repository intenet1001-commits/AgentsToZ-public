#if !CORE_CHECKS
@testable import AgentsToZCore
#endif
import CryptoKit
import Foundation

/// Journey ④: a tapped lock-screen Workroom notice opens exactly that session. The tap is handed to one page once, LAN
/// workspaces never bind, a page that never asks (or never acknowledges) gets the plain notice, and a loaded page is never
/// switched away from.
struct WorkroomPushChecks {
    static let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    static let macA = String(repeating: "a", count: 64)
    static let macB = String(repeating: "b", count: 64)
    static let configA = BundledPortalConfig(portalOrigin: "https://portal.example.com", supabaseUrl: "https://aaaa.supabase.co",
                                             supabaseAnonKey: "sb_publishable_" + String(repeating: "k", count: 24))!
    static let configB = BundledPortalConfig(portalOrigin: "https://portal.example.com", supabaseUrl: "https://bbbb.supabase.co",
                                             supabaseAnonKey: "sb_publishable_" + String(repeating: "k", count: 24))!
    static let web = SavedWorkspace.web(origin: "https://me.example.com")
    static let lan = SavedWorkspace.lan(origin: "http://192.168.1.2:43123")

    static func mac(_ index: Int) -> String { String(format: "%064x", index) }

    static func tap(_ id: Int = 1, mac: String = macA, kind: String = "needs-answer", at: Date = t0) -> WorkroomPushTap {
        WorkroomPushTap(id: String(format: "%032x", id), mac: mac, session: String(repeating: "c", count: 32), turn: "7", kind: kind, receivedAt: at)!
    }

    func runAll() throws {
        try testTapValueIsExactAndBounded()
        try testLANIsNeverBound()
        try testBindingsKeepTheSixteenMostRecentMacsAndFourWorkspaces()
        try testBindingsArePrunedOnForgetAndOnAReplacedBundledConfig()
        try testATapIsHandedOverOnceAndDuplicateIdsAreRefused()
        try testAckMustMatchTheIdInFlight()
        try testANewDocumentClearsInFlightWithoutRedeliveryAndKeepsPending()
        try testEachFallbackSettlesTheTapOnce()
        try testTapsOlderThanTenMinutesAreDroppedSilently()
        try testEveryRouteRow()
        try testPublicTapStaysInItsDataProject()
        try testPublicTapDoesNotSurviveAWorkspaceErase()
        try testAnUnloadedPageWithAOneUseLinkIsNeverSwitched()
        try testTheTapMacMatchesTheMacIdentityGolden()
    }

    /// Golden values shared with the Mac and the page (design §5.4): one fixed P-256 key (private scalar 0x01 × 32). The push
    /// payload's `m` is SHA-256 of the signing key's X9.63 point; `push.identity` returns the Mac's
    /// `--workroom-viewer-fingerprint`, `ScreenControlIdentity.fingerprint` of the same point, as lowercase hex. A change of
    /// encoding on either side breaks this literal instead of quietly turning every tap into 「Mac을 확인하지 못해」.
    static let goldenX963 = "046ff03b949241ce1dadd43519e6960e0a85b41a69a05c328103aa2bce1594ca163c4f753a55bf01dc53f6c0b0c7eee78b40c6ff7d25a96e2282b989cef71c144a"
    static let goldenMac = "256b1be32745d1d1c9d49121cc87bc451c4f2dfa756d89b4c910afaeb6258ae0"

    func testTheTapMacMatchesTheMacIdentityGolden() throws {
        let key = try P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 1, count: 32)).publicKey
        try checkEqual(WorkroomPushTap.hex(key.x963Representation), Self.goldenX963)
        let mac = WorkroomPushTap.macFingerprint(x963PublicKey: key.x963Representation)
        try checkEqual(mac, Self.goldenMac)
        // Lowercase, 64 hex: what `isScreenViewerFingerprint` and the page's tap normalizer accept, and what a tap carries.
        try checkTrue(WorkroomPushTap.isHex(mac, count: 64))
        try checkTrue(WorkroomPushTap(id: String(repeating: "1", count: 32), mac: mac, session: String(repeating: "c", count: 32),
                                      turn: "1", kind: "exited", receivedAt: Self.t0) != nil)
        // Uppercase is not the same Mac.
        try checkTrue(WorkroomPushTap(id: String(repeating: "1", count: 32), mac: mac.uppercased(), session: String(repeating: "c", count: 32),
                                      turn: "1", kind: "exited", receivedAt: Self.t0) == nil)
    }

    /// An unloaded page still carrying a one-use QR link is not closed for a tap: the plain notice goes there instead.
    func testAnUnloadedPageWithAOneUseLinkIsNeverSwitched() throws {
        let bundled = SavedWorkspace.bundled(Self.configA)
        let key = WorkroomPushBindings.workspaceKey(bundled)!
        let isBound = { (mac: String, workspace: SavedWorkspace) in mac == Self.macA && WorkroomPushBindings.workspaceKey(workspace) == key }
        let candidates = WorkroomPushRoute.candidates(resumeTarget: Self.web, bundled: bundled, web: Self.web)
        func decide(_ open: WorkroomPushRoute.OpenWorkspace) -> WorkroomPushRoute.Decision {
            WorkroomPushRoute.decide(mac: Self.macA, sceneActive: true, open: open, blockingUI: false, candidates: candidates, isBound: isBound)
        }
        for workspace in [Self.web, Self.lan] {
            try checkEqual(decide(.init(workspace: workspace, hasLoadedDocument: false, opensWithOneUseLink: true)), .noticeInOpen)
            try checkEqual(decide(.init(workspace: workspace, hasLoadedDocument: false, opensWithOneUseLink: false)), .switchTo(bundled))
        }
        // Bound already: delivered there, link or not (the page opens the session only after it reads that Mac again).
        try checkEqual(decide(.init(workspace: bundled, hasLoadedDocument: false, opensWithOneUseLink: true)), .deliverToOpen)
    }

    func testTapValueIsExactAndBounded() throws {
        let tap = Self.tap()
        let envelope = tap.envelope
        try checkEqual(Set(envelope.keys), ["id", "tap"])
        try checkEqual(envelope["id"] as? String, tap.id)
        let inner = envelope["tap"] as? [String: String]
        try checkEqual(inner, ["mac": Self.macA, "session": String(repeating: "c", count: 32), "turn": "7", "kind": "needs-answer"])
        for kind in ["needs-answer", "turn-finished", "turn-stalled", "exited"] { try checkTrue(Self.tap(kind: kind).kind == kind) }
        let id = String(repeating: "1", count: 32), session = String(repeating: "c", count: 32)
        // Upper case, wrong lengths, an unknown kind, a turn that is not a plain safe decimal: no tap.
        for (i, m, s, t, k) in [(String(repeating: "A", count: 32), Self.macA, session, "1", "exited"),
                                (id, String(Self.macA.dropLast()), session, "1", "exited"),
                                (id, Self.macA, session + "0", "1", "exited"),
                                (id, Self.macA, session, "01", "exited"),
                                (id, Self.macA, session, "-1", "exited"),
                                (id, Self.macA, session, "", "exited"),
                                (id, Self.macA, session, "9007199254740992", "exited"),
                                (id, Self.macA, session, "1", "finished")] {
            try checkTrue(WorkroomPushTap(id: i, mac: m, session: s, turn: t, kind: k, receivedAt: Self.t0) == nil)
        }
        try checkEqual(WorkroomPushTap(id: id, mac: Self.macA, session: session, turn: "9007199254740991", kind: "exited", receivedAt: Self.t0)?.turn, "9007199254740991")
    }

    func testLANIsNeverBound() throws {
        let store = MemoryPreferenceStore()
        let bindings = WorkroomPushBindings(store: store)
        try checkFalse(bindings.bind(mac: Self.macA, workspace: Self.lan, at: Self.t0))
        try checkFalse(bindings.isBound(mac: Self.macA, workspace: Self.lan))
        try checkTrue(store.values.isEmpty)
        try checkEqual(WorkroomPushBindings.workspaceKey(Self.lan), nil)
        try checkEqual(WorkroomPushBindings.workspaceKey(.bundled(Self.configA)), "bundled:https://portal.example.com|https://aaaa.supabase.co")
        try checkEqual(WorkroomPushBindings.workspaceKey(Self.web), "web:https://me.example.com")
        // A malformed Mac binds nothing.
        try checkFalse(bindings.bind(mac: Self.macA.uppercased(), workspace: Self.web, at: Self.t0))
        try checkTrue(store.values.isEmpty)
    }

    func testBindingsKeepTheSixteenMostRecentMacsAndFourWorkspaces() throws {
        let store = MemoryPreferenceStore()
        let bindings = WorkroomPushBindings(store: store)
        let bundled = SavedWorkspace.bundled(Self.configA)
        for index in 0..<16 { try checkTrue(bindings.bind(mac: Self.mac(index), workspace: bundled, at: Self.t0 + Double(index))) }
        // Mac 0 is used again: now the most recent. The seventeenth Mac pushes out the least recently used, Mac 1.
        try checkTrue(bindings.bind(mac: Self.mac(0), workspace: bundled, at: Self.t0 + 100))
        try checkTrue(bindings.bind(mac: Self.mac(16), workspace: bundled, at: Self.t0 + 101))
        try checkTrue(bindings.isBound(mac: Self.mac(0), workspace: bundled))
        try checkFalse(bindings.isBound(mac: Self.mac(1), workspace: bundled))
        for index in 2...16 { try checkTrue(bindings.isBound(mac: Self.mac(index), workspace: bundled)) }
        // A binding is per workspace.
        try checkFalse(bindings.isBound(mac: Self.mac(0), workspace: Self.web))
        // The stored shape: version 1, unix seconds.
        let object = try JSONSerialization.jsonObject(with: store.values[WorkroomPushBindings.key] as! Data) as! [String: Any]
        try checkEqual(object["version"] as? Int, 1)
        let workspaces = object["workspaces"] as! [String: [[String: Any]]]
        try checkEqual(workspaces["bundled:https://portal.example.com|https://aaaa.supabase.co"]?.count, 16)
        try checkEqual(workspaces["bundled:https://portal.example.com|https://aaaa.supabase.co"]?.last?["at"] as? Int, 1_800_000_101)
        // At most four workspaces: the one whose newest binding is oldest goes.
        for index in 0..<4 {
            try checkTrue(bindings.bind(mac: Self.macB, workspace: .web(origin: "https://w\(index).example.com"), at: Self.t0 + 200 + Double(index)))
        }
        try checkFalse(bindings.isBound(mac: Self.mac(0), workspace: bundled))
        for index in 0..<4 { try checkTrue(bindings.isBound(mac: Self.macB, workspace: .web(origin: "https://w\(index).example.com"))) }
        // Unreadable data or another version reads as empty and is overwritten by the next bind.
        for bad: Data in [Data("not json".utf8), try JSONSerialization.data(withJSONObject: ["version": 2, "workspaces": ["web:https://me.example.com": [["mac": Self.macA, "at": 1]]]])] {
            let other = MemoryPreferenceStore([WorkroomPushBindings.key: bad])
            let read = WorkroomPushBindings(store: other)
            try checkFalse(read.isBound(mac: Self.macA, workspace: Self.web))
            try checkTrue(read.bind(mac: Self.macB, workspace: Self.web, at: Self.t0))
            try checkTrue(read.isBound(mac: Self.macB, workspace: Self.web))
            try checkFalse(read.isBound(mac: Self.macA, workspace: Self.web))
        }
    }

    func testBindingsArePrunedOnForgetAndOnAReplacedBundledConfig() throws {
        let store = MemoryPreferenceStore()
        let saved = WorkroomSavedWorkspaces(store: store)
        let bindings = WorkroomPushBindings(store: store)
        saved.commit(.bundled(Self.configA))
        saved.commit(Self.web)
        try checkTrue(bindings.bind(mac: Self.macA, workspace: .bundled(Self.configA), at: Self.t0))
        try checkTrue(bindings.bind(mac: Self.macB, workspace: Self.web, at: Self.t0))
        // A same-network workspace beside them changes nothing.
        saved.commit(Self.lan)
        try checkTrue(bindings.isBound(mac: Self.macA, workspace: .bundled(Self.configA)))
        try checkTrue(bindings.isBound(mac: Self.macB, workspace: Self.web))
        // A QR for another Supabase project replaces the bundled configuration: the old one's bindings go, the web one's stay.
        saved.commit(.bundled(Self.configB))
        try checkFalse(bindings.isBound(mac: Self.macA, workspace: .bundled(Self.configA)))
        try checkTrue(bindings.isBound(mac: Self.macB, workspace: Self.web))
        try checkTrue(bindings.bind(mac: Self.macA, workspace: .bundled(Self.configB), at: Self.t0))
        // Forgetting (disconnect, wipe) the web workspace takes its bindings.
        saved.forget(Self.web)
        try checkFalse(bindings.isBound(mac: Self.macB, workspace: Self.web))
        try checkTrue(bindings.isBound(mac: Self.macA, workspace: .bundled(Self.configB)))
        saved.forget(.bundled(Self.configB))
        try checkEqual(store.values[WorkroomPushBindings.key] == nil, true)
        // `forget` on the bindings alone.
        try checkTrue(bindings.bind(mac: Self.macA, workspace: Self.web, at: Self.t0))
        bindings.forget(Self.web)
        try checkFalse(bindings.isBound(mac: Self.macA, workspace: Self.web))
    }

    func testATapIsHandedOverOnceAndDuplicateIdsAreRefused() throws {
        var handoff = WorkroomPushHandoff()
        let tap = Self.tap()
        try checkEqual(handoff.enqueue(tap, now: Self.t0), .held)
        try checkEqual(handoff.ready(now: Self.t0 + 1), tap)
        try checkEqual(handoff.ready(now: Self.t0 + 2), nil)
        // The same id again (a second delivery of the same tap) is refused.
        try checkEqual(handoff.enqueue(tap, now: Self.t0 + 3), .dropped)
        try checkEqual(handoff.ready(now: Self.t0 + 4), nil)
        // The page already listens: a new tap wakes it.
        try checkEqual(handoff.enqueue(Self.tap(2), now: Self.t0 + 5), .wake)
        // A newer tap replaces one not handed over yet; the replaced one is gone.
        try checkEqual(handoff.enqueue(Self.tap(3), now: Self.t0 + 6), .wake)
        try checkEqual(handoff.ready(now: Self.t0 + 7)?.id, Self.tap(3).id)
        try checkEqual(handoff.ready(now: Self.t0 + 8), nil)
        // The handed-id memory is bounded (16) and still refuses every remembered id.
        for id in 10..<30 {
            _ = handoff.enqueue(Self.tap(id), now: Self.t0 + 9)
            _ = handoff.ready(now: Self.t0 + 9)
        }
        try checkEqual(handoff.enqueue(Self.tap(29), now: Self.t0 + 10), .dropped)
        try checkEqual(handoff.enqueue(Self.tap(14), now: Self.t0 + 10), .dropped)
    }

    func testAckMustMatchTheIdInFlight() throws {
        var handoff = WorkroomPushHandoff()
        _ = handoff.enqueue(Self.tap(), now: Self.t0)
        _ = handoff.ready(now: Self.t0)
        try checkFalse(handoff.ack(Self.tap(2).id))
        try checkEqual(handoff.inFlightID, Self.tap().id)
        try checkTrue(handoff.ack(Self.tap().id))
        try checkFalse(handoff.ack(Self.tap().id))
        try checkFalse(handoff.needsTicks)
    }

    func testANewDocumentClearsInFlightWithoutRedeliveryAndKeepsPending() throws {
        var handoff = WorkroomPushHandoff()
        handoff.documentLoaded(now: Self.t0)
        _ = handoff.enqueue(Self.tap(), now: Self.t0)
        _ = handoff.ready(now: Self.t0 + 1)
        handoff.documentCommitted()
        try checkFalse(handoff.listening)
        try checkEqual(handoff.loadedAt, nil)
        try checkEqual(handoff.inFlightID, nil)
        try checkFalse(handoff.ack(Self.tap().id))
        // The new document asks: nothing is redelivered.
        try checkEqual(handoff.ready(now: Self.t0 + 2), nil)
        // A tap never handed over survives a new document and goes to the page that asks next.
        handoff.documentCommitted()
        try checkEqual(handoff.enqueue(Self.tap(2), now: Self.t0 + 3), .held)
        handoff.documentCommitted()
        try checkEqual(handoff.pendingTap?.id, Self.tap(2).id)
        handoff.documentLoaded(now: Self.t0 + 4)
        try checkEqual(handoff.ready(now: Self.t0 + 5)?.id, Self.tap(2).id)
    }

    func testEachFallbackSettlesTheTapOnce() throws {
        // A loaded page that never asks: the notice 20 s after the later of the tap and the load.
        var loaded = WorkroomPushHandoff()
        loaded.documentLoaded(now: Self.t0)
        _ = loaded.enqueue(Self.tap(), now: Self.t0 + 5)
        try checkEqual(loaded.tick(now: Self.t0 + 24), nil)
        try checkEqual(loaded.tick(now: Self.t0 + 25), Self.tap())
        try checkEqual(loaded.tick(now: Self.t0 + 26), nil)
        try checkEqual(loaded.ready(now: Self.t0 + 27), nil)
        try checkEqual(loaded.enqueue(Self.tap(), now: Self.t0 + 28), .dropped)
        // The tap came first; the page loaded later (an old page that has no receiver): 20 s after the load.
        var late = WorkroomPushHandoff()
        _ = late.enqueue(Self.tap(), now: Self.t0)
        late.documentLoaded(now: Self.t0 + 30)
        try checkEqual(late.tick(now: Self.t0 + 49), nil)
        try checkEqual(late.tick(now: Self.t0 + 50), Self.tap())
        // No document loads: the notice 60 s after the tap.
        var unloaded = WorkroomPushHandoff()
        _ = unloaded.enqueue(Self.tap(), now: Self.t0)
        try checkEqual(unloaded.tick(now: Self.t0 + 59), nil)
        try checkEqual(unloaded.tick(now: Self.t0 + 60), Self.tap())
        try checkFalse(unloaded.needsTicks)
        // Handed over and never acknowledged: the notice 30 s later, and nothing is handed over again.
        var unacknowledged = WorkroomPushHandoff()
        unacknowledged.documentLoaded(now: Self.t0)
        _ = unacknowledged.enqueue(Self.tap(), now: Self.t0)
        try checkEqual(unacknowledged.ready(now: Self.t0 + 1), Self.tap())
        try checkEqual(unacknowledged.tick(now: Self.t0 + 30), nil)
        try checkEqual(unacknowledged.tick(now: Self.t0 + 31), Self.tap())
        try checkEqual(unacknowledged.inFlightID, nil)
        try checkFalse(unacknowledged.ack(Self.tap().id))
        try checkEqual(unacknowledged.ready(now: Self.t0 + 32), nil)
        // An acknowledged tap needs no notice.
        var acknowledged = WorkroomPushHandoff()
        _ = acknowledged.enqueue(Self.tap(), now: Self.t0)
        _ = acknowledged.ready(now: Self.t0)
        try checkTrue(acknowledged.ack(Self.tap().id))
        try checkEqual(acknowledged.tick(now: Self.t0 + 100), nil)
        // Closing the workspace drops what waits, silently.
        var closed = WorkroomPushHandoff()
        _ = closed.enqueue(Self.tap(), now: Self.t0)
        closed.end()
        try checkFalse(closed.needsTicks)
        try checkEqual(closed.tick(now: Self.t0 + 100), nil)
    }

    func testTapsOlderThanTenMinutesAreDroppedSilently() throws {
        var handoff = WorkroomPushHandoff()
        try checkEqual(handoff.enqueue(Self.tap(at: Self.t0), now: Self.t0 + 601), .dropped)
        try checkEqual(handoff.enqueue(Self.tap(at: Self.t0), now: Self.t0 + 600), .held)
        // Pending past ten minutes: no notice, no hand-over.
        var waiting = WorkroomPushHandoff()
        _ = waiting.enqueue(Self.tap(at: Self.t0), now: Self.t0 + 590)
        try checkEqual(waiting.tick(now: Self.t0 + 601), nil)
        try checkFalse(waiting.needsTicks)
        var asked = WorkroomPushHandoff()
        _ = asked.enqueue(Self.tap(at: Self.t0), now: Self.t0 + 590)
        try checkEqual(asked.ready(now: Self.t0 + 601), nil)
        try checkTrue(Self.tap(at: Self.t0).isExpired(at: Self.t0 + 601))
        try checkFalse(Self.tap(at: Self.t0).isExpired(at: Self.t0 + 600))
        try checkTrue(Self.tap(at: Self.t0).isExpired(at: Self.t0 - 601))
    }

    func testEveryRouteRow() throws {
        let bundled = SavedWorkspace.bundled(Self.configA)
        let bound: Set<String> = [Self.macA + "|" + WorkroomPushBindings.workspaceKey(bundled)!]
        let isBound = { (mac: String, workspace: SavedWorkspace) in
            WorkroomPushBindings.workspaceKey(workspace).map { bound.contains(mac + "|" + $0) } ?? false
        }
        let candidates = WorkroomPushRoute.candidates(resumeTarget: Self.web, bundled: bundled, web: Self.web)
        try checkEqual(candidates, [Self.web, bundled])
        try checkEqual(WorkroomPushRoute.candidates(resumeTarget: Self.lan, bundled: nil, web: Self.web), [Self.web])
        func decide(_ mac: String = Self.macA, active: Bool = true, open: WorkroomPushRoute.OpenWorkspace? = nil,
                    blocking: Bool = false, screen: SavedWorkspace? = nil) -> WorkroomPushRoute.Decision {
            WorkroomPushRoute.decide(mac: mac, sceneActive: active, open: open, blockingUI: blocking, candidates: candidates,
                                     registeredScreenWorkspace: screen, isBound: isBound)
        }
        // Not in front: hold, whatever is open.
        try checkEqual(decide(active: false), .hold)
        try checkEqual(decide(active: false, open: .init(workspace: bundled, hasLoadedDocument: true)), .hold)
        // (a) The open workspace reaches that Mac.
        try checkEqual(decide(open: .init(workspace: bundled, hasLoadedDocument: true)), .deliverToOpen)
        try checkEqual(decide(open: .init(workspace: bundled, hasLoadedDocument: false)), .deliverToOpen)
        // The open workspace never loaded and another reaches that Mac: switch. A loaded one is never switched.
        try checkEqual(decide(open: .init(workspace: Self.web, hasLoadedDocument: false)), .switchTo(bundled))
        // A signed tap from an already registered Screen Mac can use its native bridge before the page has recorded a binding.
        try checkEqual(decide(Self.macB, screen: bundled), .open(bundled))
        try checkEqual(decide(Self.macB, open: .init(workspace: bundled, hasLoadedDocument: true), screen: bundled), .deliverToOpen)
        try checkEqual(decide(Self.macB, open: .init(workspace: Self.web, hasLoadedDocument: true), screen: bundled), .noticeInOpen)
        try checkEqual(decide(Self.macB, open: .init(workspace: Self.web, hasLoadedDocument: false, opensWithOneUseLink: true),
                              screen: bundled), .noticeInOpen)
        try checkEqual(decide(Self.macB, blocking: true, screen: bundled), .noticeOnHome)
        try checkEqual(decide(Self.macB, screen: Self.web), .noticeOnHome)
        try checkEqual(decide(open: .init(workspace: Self.web, hasLoadedDocument: true)), .noticeInOpen)
        try checkEqual(decide(open: .init(workspace: Self.lan, hasLoadedDocument: false)), .switchTo(bundled))
        // (c) Nothing reaches that Mac: the notice in the open workspace.
        try checkEqual(decide(Self.macB, open: .init(workspace: Self.web, hasLoadedDocument: false)), .noticeInOpen)
        try checkEqual(decide(Self.macB, open: .init(workspace: bundled, hasLoadedDocument: true)), .noticeInOpen)
        // (b) Nothing open: open the workspace that reaches it — unless something else is on the first screen.
        try checkEqual(decide(), .open(bundled))
        try checkEqual(decide(blocking: true), .noticeOnHome)
        try checkEqual(decide(Self.macB), .noticeOnHome)
        // Hold, then the app comes to the front: routed then (cold launch: nothing is open yet).
        var held: WorkroomPushRoute.Decision = decide(active: false)
        try checkEqual(held, .hold)
        held = decide(active: true)
        try checkEqual(held, .open(bundled))
        // Cold launch where the same `.active` pass already resumed the saved web workspace, still loading: switch to the
        // bound one before its page loads.
        try checkEqual(decide(open: .init(workspace: Self.web, hasLoadedDocument: false)), .switchTo(bundled))
    }

    func testPublicTapStaysInItsDataProject() throws {
        let selected = SavedWorkspace.bundled(Self.configA)
        let other = SavedWorkspace.bundled(Self.configB)
        let candidates = [other, Self.web, selected]
        func decide(open: WorkroomPushRoute.OpenWorkspace? = nil, allowSelected: Bool = true) -> WorkroomPushRoute.Decision {
            WorkroomPushRoute.decide(mac: Self.macA, sceneActive: true, open: open, blockingUI: false,
                candidates: allowSelected ? candidates : [other, Self.web], registeredScreenWorkspace: selected,
                publicWorkspaceKey: Self.configA.projectStorageKey,
                isBound: { _, workspace in workspace != selected })
        }
        try checkEqual(decide(), .open(selected))
        try checkEqual(decide(open: .init(workspace: selected, hasLoadedDocument: true)), .deliverToOpen)
        try checkEqual(decide(open: .init(workspace: other, hasLoadedDocument: true)), .noticeInOpen)
        try checkEqual(decide(open: .init(workspace: other, hasLoadedDocument: false)), .switchTo(selected))
        try checkEqual(decide(allowSelected: false), .noticeOnHome)
    }
    func testPublicTapDoesNotSurviveAWorkspaceErase() throws {
        let workspace = SavedWorkspace.bundled(Self.configA)
        let other = SavedWorkspace.bundled(Self.configB)
        let original = workspace.webDataStoreIdentifier
        let replacement = UUID()
        guard let before = WorkroomPushWorkspaceScope(workspace: workspace, storeIdentifier: original),
              let reconnected = WorkroomPushWorkspaceScope(workspace: workspace, storeIdentifier: replacement),
              let unaffected = WorkroomPushWorkspaceScope(workspace: other, storeIdentifier: other.webDataStoreIdentifier)
        else { throw CheckFailure.failed("Could not construct bundled workspace scopes") }
        try checkEqual(before.admitsSubscription(generation: nil), true)
        try checkEqual(before.admitsSubscription(generation: original), true)
        try checkEqual(reconnected.admitsSubscription(generation: nil), false)
        try checkEqual(reconnected.admitsSubscription(generation: original), false)
        try checkEqual(reconnected.admitsSubscription(generation: replacement), true)
        try checkEqual(unaffected.admitsSubscription(generation: nil), true)
        try checkEqual(before == reconnected, false)
        try checkEqual(reconnected.projectKey, before.projectKey)
        try checkEqual(reconnected == unaffected, false)
        try checkEqual(WorkroomPushWorkspaceScope(workspace: Self.web, storeIdentifier: original), nil)
    }

}

#if !CORE_CHECKS
import XCTest
final class WorkroomPushTests: XCTestCase {
    func testSubscriptionDistinguishesMissingChangedAndSavedTokens() {
        let missing = WorkroomPushSubscriptionState(saved: false, tokenChanged: false)
        let renewed = WorkroomPushSubscriptionState(saved: true, tokenChanged: true)
        let saved = WorkroomPushSubscriptionState(saved: true, tokenChanged: false)
        XCTAssertEqual(missing, .missing)
        XCTAssertEqual(renewed, .needsRenewal)
        XCTAssertEqual(saved, .stored)
        XCTAssertEqual(missing.actionTitle(method: "Face ID"), "알림 받기 · Face ID")
        XCTAssertEqual(renewed.actionTitle(method: "Touch ID"), "알림 다시 켜기 · Touch ID")
        XCTAssertTrue(saved.detail.contains("구독이 저장"))
    }

    func testTapValueIsExactAndBounded() throws { try WorkroomPushChecks().testTapValueIsExactAndBounded() }
    func testLANIsNeverBound() throws { try WorkroomPushChecks().testLANIsNeverBound() }
    func testBindingsKeepTheSixteenMostRecentMacsAndFourWorkspaces() throws { try WorkroomPushChecks().testBindingsKeepTheSixteenMostRecentMacsAndFourWorkspaces() }
    func testBindingsArePrunedOnForgetAndOnAReplacedBundledConfig() throws { try WorkroomPushChecks().testBindingsArePrunedOnForgetAndOnAReplacedBundledConfig() }
    func testATapIsHandedOverOnceAndDuplicateIdsAreRefused() throws { try WorkroomPushChecks().testATapIsHandedOverOnceAndDuplicateIdsAreRefused() }
    func testAckMustMatchTheIdInFlight() throws { try WorkroomPushChecks().testAckMustMatchTheIdInFlight() }
    func testANewDocumentClearsInFlightWithoutRedeliveryAndKeepsPending() throws { try WorkroomPushChecks().testANewDocumentClearsInFlightWithoutRedeliveryAndKeepsPending() }
    func testEachFallbackSettlesTheTapOnce() throws { try WorkroomPushChecks().testEachFallbackSettlesTheTapOnce() }
    func testTapsOlderThanTenMinutesAreDroppedSilently() throws { try WorkroomPushChecks().testTapsOlderThanTenMinutesAreDroppedSilently() }
    func testEveryRouteRow() throws { try WorkroomPushChecks().testEveryRouteRow() }
    func testPublicTapStaysInItsDataProject() throws { try WorkroomPushChecks().testPublicTapStaysInItsDataProject() }
    func testPublicTapDoesNotSurviveAWorkspaceErase() throws { try WorkroomPushChecks().testPublicTapDoesNotSurviveAWorkspaceErase() }
    func testAnUnloadedPageWithAOneUseLinkIsNeverSwitched() throws { try WorkroomPushChecks().testAnUnloadedPageWithAOneUseLinkIsNeverSwitched() }
    func testTheTapMacMatchesTheMacIdentityGolden() throws { try WorkroomPushChecks().testTheTapMacMatchesTheMacIdentityGolden() }
}
#endif
