#if !CORE_CHECKS
@testable import AgentsToZCore
#endif
import CryptoKit
import Foundation
import LocalAuthentication

/// The bundled portal's `agentstozScreenWorkroom` bridge, native side (ScreenWorkroomBridge.swift; contract (b) in
/// src/screenWorkroomDirectContracts.ts, design §4.5). `tests/screen-workroom-ios-connector.test.ts` checks the same constants
/// against the TypeScript contract; these check the rules: what a request may be (unknown keys refused, JavaScript numbers),
/// what each reply carries (never the resume token), when Face ID is due again and what a closed connection answers.
struct ScreenWorkroomBridgeChecks {
    typealias B = ScreenWorkroomBridge
    typealias D = ScreenWorkroomDirect

    let macFp = String(repeating: "ab", count: 32)
    let sessionId = "0f0e0d0c-0b0a-4908-8706-050403020100"
    let connectionId = "conn_fixture_000000001"
    let controllerKey: Data
    let token = Data(repeating: 0x5a, count: 32)

    init() throws {
        controllerKey = try P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 3, count: 32)).publicKey.x963Representation
    }

    func runAll() throws {
        try testRequestsParseExactlyAndRefuseUnknownKeys()
        try testRepliesHaveTheContractShapesAndNeverTheResumeToken()
        try testFaceIDIsDueAgainAfterTenMinutesAway()
        try testAClosedConnectionDecidesTheNextRPC()
        try testNamesOriginsAndDiscovery()
        try testOpenFailuresAndFaceID()
        try testConnectionIdsTheOpenEventAndTheClaimedSession()
        try testARowTapWaitsForTheListAndAMacNotListedIsSaid()
        try testOneApprovalSignsOnFreshConnectionsOnly()
        try testItRedialsAtMostOnce()
        try testTheApprovalLivesThirtySeconds()
        try testBackgroundDropsTheApproval()
        try testATripToTheBackgroundDuringTheRedialDropsTheApproval()
        try testARedialAnswersOnlyForTheSameMacRun()
        try testTheApprovalSignsOnlyWhatWasApproved()
        try testAFailedRedialIsTheMacsSideUnlessTheMacSaidWhy()
        try testTheWindowFitsTheMacsLimit()
        try testARebindTellsARestartedMacFromAnEndedSession()
        try testTheWebPortalIsToldOneBooleanAndSwitchesToTheAppWorkspace()
        try testTheMissingWorkspaceCanComeFromTheRegisteredMac()
    }

    /// iPhone 17 Pro, TestFlight 4583 (2026-12-17): the https web workspace had no way to the Screen Workroom.
    func testTheWebPortalIsToldOneBooleanAndSwitchesToTheAppWorkspace() throws {
        typealias A = ScreenWorkroomAppWorkspace
        try checkTrue(A.installs(bundled: false, origin: "https://workspace-portal.example.test"))
        try checkFalse(A.installs(bundled: true, origin: BundledPortalConfig.pageOrigin))
        try checkFalse(A.installs(bundled: false, origin: "http://192.168.1.20:3001"))
        try checkEqual(A.Request.parse("available"), .available)
        try checkEqual(A.Request.parse("open"), .open)
        // Review 2026-12-17: the page can no longer name a backend — the old `{action, supabaseUrl, supabaseAnonKey}` is refused.
        for bad: Any in ["list", ["action": "open", "supabaseUrl": "https://x.supabase.co", "supabaseAnonKey": "k"],
                         ["action": "open"], 1] {
            try checkTrue(A.Request.parse(bad) == nil)
        }
        // The direct filter: a QR registration of the Mac its key names, with a device id; a community lease never counts.
        let key = P256.Signing.PrivateKey().publicKey.x963Representation
        let fp = D.deviceFingerprint(x963: key)!
        try checkTrue(A.isDirect(communityID: nil, macFp: fp, macPublicKey: key, deviceID: Data(count: 32)))
        try checkFalse(A.isDirect(communityID: "c", macFp: fp, macPublicKey: key, deviceID: Data(count: 32)))
        try checkFalse(A.isDirect(communityID: nil, macFp: macFp, macPublicKey: key, deviceID: Data(count: 32)))
        try checkFalse(A.isDirect(communityID: nil, macFp: fp, macPublicKey: key, deviceID: nil))
        // Only the app workspace this phone saved; without one there is nothing to switch to (never a page-made one).
        let saved = BundledPortalConfig(portalOrigin: "https://workspace-portal.example.test", supabaseUrl: "https://saved.supabase.co", supabaseAnonKey: "sb_publishable_saved_0001")!
        try checkEqual(A.target(saved: saved), saved)
        try checkTrue(A.target(saved: nil) == nil)
        // The confirmation names the page that asked and the workspace that opens.
        let message = A.confirmMessage(pageOrigin: "https://evil.example", target: saved)
        try checkTrue(message.contains("evil.example") && message.contains("workspace-portal.example.test") && message.contains("saved.supabase.co"))
        try checkEqual(A.confirmTitle, "앱 작업 공간으로 전환")
    }

    /// 2026-12-17: no saved app workspace no longer ends at 「scan the Mac's QR」 — a registered Mac sends the public values.
    func testTheMissingWorkspaceCanComeFromTheRegisteredMac() throws {
        typealias A = ScreenWorkroomAppWorkspace
        let config = BundledPortalConfig(portalOrigin: "https://workspace-portal.example.test", supabaseUrl: "https://mac.supabase.co", supabaseAnonKey: "sb_publishable_from_mac_01")!
        try checkEqual(A.fromMacAction, "등록된 Mac에서 설정 받기")
        try checkTrue(A.missingMessage.contains(A.fromMacAction) && A.missingMessage.contains("다른 연결 QR 스캔"))
        // The first Mac that sent a workspace wins; otherwise a Mac that answered says more than one that was not reached.
        try checkEqual(A.FromMac.combine([.unreachable, .found(config, macName: "1호"), .none(macName: "2호")]), .found(config, macName: "1호"))
        try checkEqual(A.FromMac.combine([.unreachable, .refused(.notEnabled, macName: "1호"), .unsupported(macName: "2호")]), .unsupported(macName: "2호"))
        try checkEqual(A.FromMac.combine([.unreachable, .none(macName: "1호")]), .none(macName: "1호"))
        try checkEqual(A.FromMac.combine([]), .unreachable)
        try checkTrue(A.fromMacFailureMessage(.found(config, macName: "1호")) == nil)
        for outcome: A.FromMac in [.unreachable, .unsupported(macName: "1호"), .refused(.screenOff, macName: "1호")] {
            // The QR stays the way left whenever the Mac could not send it.
            try checkTrue(A.fromMacFailureMessage(outcome)?.contains("다른 연결 QR 스캔") == true)
        }
        try checkTrue(A.fromMacFailureMessage(.unreachable)?.contains("같은 Wi‑Fi") == true)
        try checkTrue(A.fromMacFailureMessage(.refused(.notEnabled, macName: "1호"))?.contains("워크룸에도 쓰기") == true)
        // The confirmation names the Mac that sent it and what opens; the switch is still the person's 「전환」.
        let message = A.confirmMessage(fromMac: "1호", target: config)
        try checkTrue(message.contains("1호") && message.contains("workspace-portal.example.test") && message.contains("mac.supabase.co"))

        try testTheWorkspaceComesThroughThePageOffTheMacsWiFi(config)
    }

    /// Off the Mac's Wi‑Fi (2026-12-17): the page's JSON answer, checked against this phone's pinned Macs and its nonce.
    func testTheWorkspaceComesThroughThePageOffTheMacsWiFi(_ config: BundledPortalConfig) throws {
        typealias A = ScreenWorkroomAppWorkspace
        let key = try P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 9, count: 32))
        let x963 = key.publicKey.x963Representation
        guard let macFp = ScreenWorkroomDirect.deviceFingerprint(x963: x963), let fpBytes = ScreenWorkroomDirect.fingerprintBytes(macFp) else {
            throw CheckFailure.failed("fingerprint")
        }
        let mac = ScreenAppWorkspaceStatement.PinnedMac(macFp: macFp, publicKeyX963: x963, name: "1호")
        let nonce = Data(repeating: 0x21, count: 32), now = Date(timeIntervalSince1970: 1_796_601_600)
        let issued: Int64 = 1_796_601_600_000, expires = issued + 300_000
        func statement(signedBy signer: P256.Signing.PrivateKey = key, nonce signed: Data = nonce) throws -> [String: Any] {
            let data = ScreenAppWorkspaceStatement.bytes(macFingerprint: fpBytes, nonce: signed, config: config, issuedAt: issued, expiresAt: expires)
            return ["v": 1, "macFp": macFp, "nonce": ScreenWorkroomDirect.base64URLEncode(signed), "portalOrigin": config.portalOrigin,
                    "supabaseUrl": config.supabaseUrl, "anonKey": config.supabaseAnonKey, "issuedAt": issued, "expiresAt": expires,
                    "sig": ScreenWorkroomDirect.base64URLEncode(try signer.signature(for: data).rawRepresentation)]
        }
        func answer(macs: Int = 1, statements: [[String: Any]] = [], unavailable: [String] = [], older: Int = 0, failed: Int = 0) throws -> String {
            String(decoding: try JSONSerialization.data(withJSONObject: ["v": 1, "macs": macs, "statements": statements,
                                                                         "unavailable": unavailable, "older": older, "failed": failed]), as: UTF8.self)
        }
        let remote = { (json: String?) in A.remote(answer: json, macs: [mac], nonce: nonce, now: now) }
        try checkEqual(remote(try answer(statements: [try statement()])), .found(config, macName: "1호"))
        // Signed by a Mac this phone did not register, or for another nonce: not used.
        try checkEqual(remote(try answer(statements: [try statement(signedBy: P256.Signing.PrivateKey())])), .unverified)
        try checkEqual(remote(try answer(statements: [try statement(nonce: Data(repeating: 1, count: 32))])), .unverified)
        try checkEqual(remote(try answer(unavailable: ["screen-unavailable", "no-workspace"])), .unavailable("no-workspace"))
        try checkEqual(remote(try answer(older: 1, failed: 1)), .olderMac)
        try checkEqual(remote(try answer(macs: 0)), .noConnectedMac)
        try checkEqual(remote(try answer(failed: 1)), .failed)
        try checkEqual(remote(nil), .noAnswer)
        try checkEqual(remote("{\"v\":2}"), .noAnswer)
        // The same-Wi‑Fi answer from the registered Mac itself wins; only an unreachable Mac lets the page's answer decide.
        try checkTrue(A.fromMacFailureMessage(lan: .unreachable, remote: .found(config, macName: "1호")) == nil)
        try checkEqual(A.fromMacFailureMessage(lan: .unsupported(macName: "1호"), remote: .olderMac), A.fromMacFailureMessage(.unsupported(macName: "1호")))
        for outcome: A.Remote in [.noAnswer, .noConnectedMac, .olderMac, .unavailable("screen-outdated"), .unverified, .failed] {
            try checkTrue(A.fromMacFailureMessage(lan: .unreachable, remote: outcome)?.contains("다른 연결 QR 스캔") == true)
        }
        try checkTrue(A.fromMacFailureMessage(lan: .unreachable, remote: .unavailable("no-enabled-phone"))?.contains("워크룸에도 쓰기") == true)
        try checkTrue(A.remoteScript.contains(A.remotePageFunction) && A.remoteScript.contains("JSON.stringify"))
        // A tapped Mac: only its statement counts — another registered Mac's valid statement is not used (review 2026-12-17).
        let otherKey = try P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 10, count: 32))
        guard let otherFp = ScreenWorkroomDirect.deviceFingerprint(x963: otherKey.publicKey.x963Representation) else { throw CheckFailure.failed("other fp") }
        let other = ScreenAppWorkspaceStatement.PinnedMac(macFp: otherFp, publicKeyX963: otherKey.publicKey.x963Representation, name: "2호")
        try checkEqual(A.acceptedMacs([mac, other], preferring: nil), [mac, other])
        try checkEqual(A.acceptedMacs([mac, other], preferring: otherFp), [other])
        try checkEqual(A.acceptedMacs([mac, other], preferring: "f".padding(toLength: 64, withPad: "f", startingAt: 0)), [])
        let signedByMac = try answer(statements: [try statement()])
        try checkEqual(A.remote(answer: signedByMac, macs: A.acceptedMacs([mac, other], preferring: otherFp), nonce: nonce, now: now), .unverified)
        try checkEqual(A.remote(answer: signedByMac, macs: A.acceptedMacs([mac, other], preferring: macFp), nonce: nonce, now: now), .found(config, macName: "1호"))
    }

    /// 2026-12-12: after a relaunch or 60 idle minutes the page said 「Mac 앱이 다시 시작되어…」 though the Mac never restarted,
    /// and a restarted Mac cost a Face ID for a rebind that could only fail. The relay host key (memory only on the Mac) decides.
    func testARebindTellsARestartedMacFromAnEndedSession() throws {
        let keyA = try P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 7, count: 32)).publicKey.x963Representation
        let keyB = try P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 8, count: 32)).publicKey.x963Representation
        let digestA = B.SessionHosts.digest(hostKey: keyA)
        try checkEqual(digestA.count, 32)
        try checkTrue(digestA != B.SessionHosts.digest(hostKey: keyB))
        try checkEqual(B.rebindHost(recorded: digestA, current: keyA), .sameRun)
        try checkEqual(B.rebindHost(recorded: digestA, current: keyB), .restarted)
        try checkEqual(B.rebindHost(recorded: nil, current: keyA), .unknown)
        // Only `session-unknown` on the same run becomes 「ended there」; everything else keeps the Mac's word.
        try checkEqual(B.rebindRefusal(.sessionUnknown, host: .sameRun), .sessionExpired)
        try checkEqual(B.rebindRefusal(.sessionUnknown, host: .unknown), .sessionUnknown)
        try checkEqual(B.rebindRefusal(.sessionUnknown, host: .restarted), .sessionUnknown)
        try checkEqual(B.rebindRefusal(.notEnabled, host: .sameRun), .notEnabled)
        try checkEqual(B.rebindRefusal(.authorityInvalid, host: .sameRun), .authorityInvalid)
        // The stored list: lowercase session UUIDs and 32-hex digests only, one per session, bounded, oldest first.
        typealias H = B.SessionHosts
        let otherSession = "0f0e0d0c-0b0a-4908-8706-050403020101"
        let decoded = H.decode(#"[["\#(sessionId)","\#(digestA)"],["\#(sessionId.uppercased())","\#(digestA)"],["x","\#(digestA)"],["\#(otherSession)","nothex"],["\#(otherSession)"],"\#(sessionId)"]"#)
        try checkEqual(decoded, [H.Entry(session: sessionId, digest: digestA)])
        try checkEqual(H.decode("not json"), []); try checkEqual(H.decode(nil), []); try checkEqual(H.decode(#"{"a":"b"}"#), [])
        try checkEqual(H.decode(H.encode(decoded)), decoded)
        try checkEqual(H.recorded(sessionId, in: decoded), digestA)
        try checkEqual(H.recorded(otherSession, in: decoded), nil)
        // The first spelling (an object) is still read, in key order, so a session opened before this build keeps its run.
        try checkEqual(H.decodeLegacy(#"{"\#(sessionId)":"\#(digestA)","x":"\#(digestA)"}"#), [H.Entry(session: sessionId, digest: digestA)])
        try checkEqual(H.decodeLegacy("[]"), [])
        // Past the limit the least recently recorded goes — not the one whose id sorts first. Ids here sort the other way
        // round from the order they were recorded in, which is what the earlier `hosts.keys.sorted()` got wrong.
        let ids = (0..<20).map { String(format: "0f0e0d0c-0b0a-4908-8706-%012x", 100 - $0) }
        var hosts: [H.Entry] = []
        for id in ids { hosts = H.recording(id, digest: digestA, in: hosts) }
        try checkEqual(hosts.count, 16)
        try checkEqual(hosts.map(\.session), Array(ids.suffix(16)))
        let reread = H.decode(H.encode(hosts))
        try checkEqual(reread, hosts)
        // A rebind of the oldest makes it the newest again; the next new session then drops the next oldest instead.
        hosts = H.recording(ids[4], digest: digestA, in: hosts)
        try checkEqual(hosts.last?.session, ids[4])
        hosts = H.recording(otherSession, digest: digestA, in: hosts)
        try checkTrue(H.recorded(ids[4], in: hosts) != nil && H.recorded(ids[5], in: hosts) == nil)
        try checkEqual(hosts.count, 16)
        // Recording again moves, never duplicates; forgetting removes only that session.
        let again = H.recording(otherSession, digest: digestA, in: hosts)
        try checkEqual(again.filter { $0.session == otherSession }.count, 1)
        try checkEqual(H.forgetting(otherSession, in: again).count, 15)
        try checkEqual(H.recorded(otherSession, in: H.forgetting(otherSession, in: again)), nil)
    }

    func open(_ mode: String, _ session: Any, key: Any? = nil, extra: [String: Any] = [:]) -> [String: Any] {
        var body: [String: Any] = ["v": 1, "op": "open", "macFp": macFp, "controllerKey": key ?? D.base64URLEncode(controllerKey),
                                   "mode": mode, "sessionId": session]
        for (name, value) in extra { body[name] = value }
        return body
    }

    func rpc(_ changes: [String: Any] = [:], removing: String? = nil) -> [String: Any] {
        var body: [String: Any] = ["v": 1, "op": "rpc", "connectionId": connectionId, "id": 1, "method": "status",
                                   "params": ["hostId": "a1b2c3d4-0000-8000-8000-000000000001", "sessionId": sessionId]]
        for (name, value) in changes { body[name] = value }
        if let removing { body[removing] = nil }
        return body
    }

    func testRequestsParseExactlyAndRefuseUnknownKeys() throws {
        try checkEqual(B.Request.parse(["v": 1, "op": "list"]), .list)
        // WebKit hands a page's numbers over as doubles: an integral one is the integer the page sent.
        try checkEqual(B.Request.parse(["v": NSNumber(value: 1.0 as Double), "op": "list"]), .list)
        for bad: Any in [["v": 1, "op": "list", "extra": true], ["v": true, "op": "list"], ["v": 2, "op": "list"], ["v": "1", "op": "list"],
                         ["op": "list"], ["v": 1.5, "op": "list"], ["v": 1, "op": "eval"], "list", [1, 2], NSNull()] {
            try checkTrue(B.Request.parse(bad) == nil)
        }

        try checkEqual(B.Request.parse(open("new", NSNull())), .open(macFp: macFp, controllerKey: controllerKey, mode: .new, sessionId: nil))
        try checkEqual(B.Request.parse(open("rebind", sessionId)), .open(macFp: macFp, controllerKey: controllerKey, mode: .rebind, sessionId: sessionId))
        let notAPoint = D.base64URLEncode(Data([4]) + Data(repeating: 0, count: 64))
        let short = D.base64URLEncode(controllerKey.prefix(64))
        let padded = D.base64URLEncode(controllerKey) + "="
        for bad in [open("rebind", NSNull()), open("new", sessionId), open("rebind", sessionId.uppercased()), open("other", NSNull()),
                    open("new", NSNull(), key: notAPoint), open("new", NSNull(), key: short), open("new", NSNull(), key: padded),
                    open("new", NSNull(), key: 7), open("new", NSNull(), extra: ["deviceKey": "x"]),
                    open("new", NSNull(), extra: ["macFp": macFp.uppercased()]), open("new", NSNull(), extra: ["macFp": String(macFp.dropLast())])] {
            try checkTrue(B.Request.parse(bad) == nil)
        }
        var noSession = open("new", NSNull()); noSession["sessionId"] = nil
        try checkTrue(B.Request.parse(noSession) == nil)

        // Cross-device approval (2026-12-17): the same exact key sets.
        try checkEqual(B.Request.parse(open("new", NSNull(), extra: ["op": "open-peer"])),
                       .openPeer(macFp: macFp, controllerKey: controllerKey, mode: .new, sessionId: nil))
        try checkEqual(B.Request.parse(["v": 1, "op": "peer-status", "macFp": macFp]), .peerStatus(macFp: macFp))
        try checkEqual(B.Request.parse(["v": 1, "op": "peer-enroll", "macFp": macFp]), .peerEnroll(macFp: macFp))
        try checkEqual(B.Request.parse(["v": 1, "op": "peer-cancel", "macFp": macFp]), .peerCancel(macFp: macFp))
        for bad: [String: Any] in [["v": 1, "op": "peer-status"], ["v": 1, "op": "peer-enroll", "macFp": macFp, "deviceKey": "x"],
                                   ["v": 1, "op": "peer-cancel", "macFp": macFp.uppercased()], open("rebind", NSNull(), extra: ["op": "open-peer"])] {
            try checkTrue(B.Request.parse(bad) == nil)
        }
        let unsupported = B.Reply.peerStatus(supported: false, enrolled: true, approvers: true)
        try checkEqual(unsupported["enrolled"] as? Bool, false); try checkEqual(unsupported["approvers"] as? Bool, false)

        guard case let .rpc(id, request)? = B.Request.parse(rpc()) else { throw CheckFailure.failed("rpc did not parse") }
        try checkEqual(id, connectionId); try checkEqual(request.id, 1); try checkEqual(request.method, "status")
        guard case .rpc? = B.Request.parse(rpc(["id": NSNumber(value: 41.0 as Double)])) else { throw CheckFailure.failed("integral double id") }
        for bad in [rpc(["id": 0]), rpc(["id": 1.5]), rpc(["id": true]), rpc(["id": 9_007_199_254_740_992.0]), rpc(["method": "eval"]),
                    rpc(["params": [1, 2]]), rpc(["params": "x"]), rpc(["connectionId": "short"]), rpc(["connectionId": "conn.fixture.000000001"]),
                    rpc(["connectionId": String(repeating: "a", count: 65)]), rpc(["extra": 1]), rpc(removing: "params")] {
            try checkTrue(B.Request.parse(bad) == nil)
        }

        try checkEqual(B.Request.parse(["v": 1, "op": "close", "connectionId": connectionId]), .close(connectionId: connectionId))
        try checkTrue(B.Request.parse(["v": 1, "op": "close", "connectionId": connectionId, "sessionId": sessionId]) == nil)
        try checkTrue(B.Request.parse(["v": 1, "op": "close"]) == nil)
    }

    /// Every value anywhere in a reply, flattened, so a check can say what a reply never carries.
    func leaves(_ value: Any) -> [Any] {
        if let object = value as? [String: Any] { return object.values.flatMap(leaves) }
        if let array = value as? [Any] { return array.flatMap(leaves) }
        return [value]
    }

    func carriesToken(_ reply: [String: Any]) -> Bool {
        let encoded = D.base64URLEncode(token), hex = token.map { String(format: "%02x", $0) }.joined()
        return leaves(reply).contains { leaf in
            if let data = leaf as? Data { return data == token }
            if let text = leaf as? String { return text.contains(encoded) || text.contains(hex) }
            return false
        }
    }

    func testRepliesHaveTheContractShapesAndNeverTheResumeToken() throws {
        let failure = B.Reply.failure(B.ErrorCode.reauth)
        try checkEqual(Set(failure.keys), ["v", "ok", "error"])
        try checkEqual((failure["error"] as? [String: String]) ?? [:], ["code": "REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH"])
        try checkEqual(failure["ok"] as? Bool, false); try checkEqual(failure["v"] as? Int, 1)

        let rows = (0..<20).map { B.MacRow(macFp: String(format: "%064x", $0), name: "Mac \($0)", discovery: .workroom) }
        let list = B.Reply.list(rows)
        try checkEqual(Set(list.keys), ["v", "ok", "macs"])
        guard let macs = list["macs"] as? [[String: Any]] else { throw CheckFailure.failed("macs") }
        try checkEqual(macs.count, B.maxMacs)
        try checkEqual(Set(macs[0].keys), ["macFp", "name", "discovery"])
        try checkEqual(B.Reply.list([B.MacRow(macFp: macFp, name: "Mac", discovery: .screenOnly)])["macs"].flatMap { ($0 as? [[String: Any]])?.first?["discovery"] as? String }, "screen-only")

        let refused = B.Reply.refused(.notEnabled)
        try checkEqual(Set(refused.keys), ["v", "ok", "reason"]); try checkEqual(refused["reason"] as? String, "not-enabled")

        let policy = ScreenWorkroomPolicy(readOnly: true, idleMs: D.Limits.sessionIdleMs, absoluteMs: 1_000)
        let pairing = ScreenWorkroomPairing(hostId: "a1b2c3d4-0000-8000-8000-000000000001", pairingId: "pairing_fixture_0001",
                                            pairingSecret: Data(repeating: 9, count: 32), hostPublicKey: controllerKey,
                                            expiresAt: "2026-12-07T00:02:00.000Z")
        let new = B.Reply.opened(connectionId: connectionId,
                                 authorized: ScreenWorkroomAuthorized(mode: .new, pairing: pairing, sessionId: nil, resumeToken: token, policy: policy))
        try checkEqual(Set(new.keys), ["v", "ok", "connectionId", "mode", "pairing", "sessionId", "policy"])
        try checkEqual(new["mode"] as? String, "new"); try checkTrue(new["sessionId"] is NSNull)
        try checkEqual(Set((new["pairing"] as? [String: String] ?? [:]).keys), ["hostId", "pairingId", "pairingSecret", "hostPublicKey", "expiresAt"])
        guard let shown = new["policy"] as? [String: Any] else { throw CheckFailure.failed("policy") }
        try checkEqual(Set(shown.keys), ["readOnly", "idleMs", "absoluteMs"]); try checkEqual(shown["readOnly"] as? Bool, true)
        try checkEqual((shown["absoluteMs"] as? NSNumber)?.int64Value, 1_000)
        try checkFalse(carriesToken(new))

        let rebind = B.Reply.opened(connectionId: connectionId,
                                    authorized: ScreenWorkroomAuthorized(mode: .rebind, pairing: nil, sessionId: sessionId, resumeToken: token, policy: policy))
        try checkEqual(rebind["mode"] as? String, "rebind"); try checkTrue(rebind["pairing"] is NSNull)
        try checkEqual(rebind["sessionId"] as? String, sessionId); try checkFalse(carriesToken(rebind))
        let reused = B.Reply.rebound(connectionId: connectionId, sessionId: sessionId, policy: policy)
        try checkEqual(Set(reused.keys), Set(rebind.keys)); try checkEqual(reused["connectionId"] as? String, connectionId)

        func response(_ json: String) throws -> ScreenWorkroomRpcResponse { try ScreenWorkroomRpcResponse.parse(Data(json.utf8)) }
        let answered = B.Reply.rpc(try response(#"{"type":"screen-workroom.rpc.result","id":3,"ok":true,"result":{"approvalState":"approved"}}"#))
        try checkEqual(Set(answered.keys), ["v", "ok", "result"])
        try checkEqual((answered["result"] as? [String: Any])?["approvalState"] as? String, "approved")
        let none = B.Reply.rpc(try response(#"{"type":"screen-workroom.rpc.result","id":4,"ok":true,"result":null}"#))
        try checkTrue(none["result"] is NSNull)
        let refusedRpc = B.Reply.rpc(try response(#"{"type":"screen-workroom.rpc.result","id":5,"ok":false,"error":{"code":"REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED"}}"#))
        try checkEqual((refusedRpc["error"] as? [String: String])?["code"], "REMOTE_CONTROL_SCREEN_WORKROOM_PAUSED")
        try checkEqual(Set(B.Reply.closed.keys), ["v", "ok"])
    }

    func testFaceIDIsDueAgainAfterTenMinutesAway() throws {
        try checkFalse(B.reauthDue(away: .seconds(0)))
        try checkFalse(B.reauthDue(away: .milliseconds(599_999)))
        try checkTrue(B.reauthDue(away: .milliseconds(D.Limits.backgroundReauthMs)))
        try checkTrue(B.reauthDue(away: .seconds(3_600)))
        // A clock that went backwards proves nothing about how long the phone was away.
        try checkTrue(B.reauthDue(away: .seconds(-1)))
    }

    func testAClosedConnectionDecidesTheNextRPC() throws {
        try checkTrue(B.errorCode(for: .keep) == nil)
        try checkEqual(B.errorCode(for: .end), B.ErrorCode.sessionEnded)
        try checkEqual(B.errorCode(for: .restart), B.ErrorCode.sessionUnknown)
        try checkEqual(B.errorCode(for: D.sessionFate(ended: .replaced, closeCode: 1000)), "REMOTE_CONTROL_SESSION_REVOKED")
        try checkEqual(B.errorCode(for: D.sessionFate(ended: nil, closeCode: 1012)), "REMOTE_CONTROL_SESSION_NOT_FOUND")
        try checkTrue(B.errorCode(for: D.sessionFate(ended: nil, closeCode: 1001)) == nil)
    }

    func testNamesOriginsAndDiscovery() throws {
        try checkEqual(B.shownName("  아젠투지 1호 "), "아젠투지 1호")
        try checkEqual(B.shownName("A\u{0007}B\u{007f}"), "AB")
        try checkTrue(B.shownName(" \u{FEFF}\n") == nil)
        let long = B.shownName(String(repeating: "가", count: 79) + "😀😀")
        try checkTrue(long != nil && long!.utf16.count <= B.maxNameUTF16 && !long!.hasSuffix("\u{FFFD}"))
        try checkEqual(long?.utf16.count, 79 + 0) // the emoji does not fit and is not split
        try checkEqual(B.shownName(String(repeating: "m", count: 120))?.utf16.count, 80)

        let origins = B.RememberedOrigins.decode(#"{"\#(macFp)":"ws://192.168.0.5:4100","\#(macFp.uppercased())":"ws://10.0.0.2:4100","\#(String(repeating: "cd", count: 32))":"ws://8.8.8.8:4100","x":"ws://10.0.0.3:4100"}"#)
        try checkEqual(origins, [macFp: "ws://192.168.0.5:4100"])
        try checkEqual(B.RememberedOrigins.decode("not json"), [:]); try checkEqual(B.RememberedOrigins.decode(nil), [:])
        try checkEqual(B.RememberedOrigins.decode(B.RememberedOrigins.encode(origins)), origins)
        try checkEqual(B.RememberedOrigins.decode(B.RememberedOrigins.encode([macFp: "ws://8.8.8.8:4100"])), [:])

        let txt = D.parseBonjourTXT(["v": "1", "a": "192.168.0.5,10.0.0.2", "p": "4100"])
        try checkEqual(B.candidateOrigins(remembered: "ws://192.168.0.5:4100", advertised: txt), ["ws://192.168.0.5:4100", "ws://10.0.0.2:4100"])
        try checkEqual(B.candidateOrigins(remembered: "ws://172.16.0.9:5000", advertised: txt), ["ws://172.16.0.9:5000", "ws://192.168.0.5:4100", "ws://10.0.0.2:4100"])
        try checkEqual(B.candidateOrigins(remembered: "ws://8.8.8.8:4100", advertised: nil), [])
        try checkEqual(B.candidateOrigins(remembered: nil, advertised: nil), [])

        try checkEqual(B.discovery(advertised: true, screenSeen: false), .workroom)
        try checkEqual(B.discovery(advertised: true, screenSeen: true), .workroom)
        try checkEqual(B.discovery(advertised: false, screenSeen: true), .screenOnly)
        try checkEqual(B.discovery(advertised: false, screenSeen: false), .notFound)
        // Screen alone, no Workroom: an old Mac app or no phone switched on — not told apart (one failure, one sentence).
        try checkEqual(B.noAddressFailure(screenSeen: true), .notAdvertised)
        try checkEqual(B.noAddressFailure(screenSeen: false), .unreachable)

        try checkEqual(B.stronger(nil, .unreachable), .unreachable)
        try checkEqual(B.stronger(.unreachable, .macUnavailable), .macUnavailable)
        try checkEqual(B.stronger(.macUnverified, .unreachable), .macUnverified)
        try checkEqual(B.stronger(.macUnavailable, .macUnverified), .macUnverified)
    }

    func testOpenFailuresAndFaceID() throws {
        try checkEqual(B.OpenFailure.allCases.map(\.rawValue), [
            "not-registered", "not-enabled", "screen-off", "screen-waiting", "screen-starting", "screen-not-running", "safety-not-ready",
            "screen-outdated", "busy", "authority-invalid", "session-unknown", "peer-not-enrolled", "peer-unavailable", "peer-expired",
            "face-id-cancelled", "face-id-unavailable", "mac-unverified", "not-advertised", "mac-unavailable", "unreachable",
            "mac-restarted", "session-expired", "peer-cancelled", "peer-unsupported",
        ])
        try checkEqual(B.Discovery.allCases.map(\.rawValue), ["workroom", "screen-only", "not-found"])
        for reason in D.RefusalReason.allCases { try checkEqual(B.OpenFailure(reason).rawValue, reason.rawValue) }
        for reason in D.PrecheckReason.allCases {
            // `held` opens read-only: it is never a refusal.
            if reason == .held { try checkTrue(B.OpenFailure(precheck: reason) == nil) }
            else { try checkEqual(B.OpenFailure(precheck: reason)?.rawValue, reason.rawValue) }
        }
        try checkEqual(B.faceIDFailure(LAError(.userCancel)), .faceIdCancelled)
        try checkEqual(B.faceIDFailure(LAError(.systemCancel)), .faceIdCancelled)
        try checkEqual(B.faceIDFailure(LAError(.userFallback)), .faceIdCancelled)
        try checkEqual(B.faceIDFailure(CancellationError()), .faceIdCancelled)
        try checkEqual(B.faceIDFailure(LAError(.appCancel)), .faceIdCancelled)
        // A scan that was not recognized, or a prompt that went away unanswered: Face ID works on this device, so the
        // answer is never 「쓸 수 없습니다」 (iPhone 13, 2026-12-08). It did not finish; the next tap asks again.
        try checkEqual(B.faceIDFailure(LAError(.authenticationFailed)), .faceIdCancelled)
        try checkEqual(B.faceIDFailure(LAError(.notInteractive)), .faceIdCancelled)
        try checkEqual(B.faceIDFailure(LAError(.invalidContext)), .faceIdCancelled)
        try checkEqual(B.faceIDFailure(NSError(domain: LAError.errorDomain, code: -9_999)), .faceIdCancelled)
        // Only what the device says it cannot do: switched off or not set up, no passcode, or locked out.
        try checkEqual(B.faceIDFailure(LAError(.biometryNotAvailable)), .faceIdUnavailable)
        try checkEqual(B.faceIDFailure(LAError(.biometryNotEnrolled)), .faceIdUnavailable)
        try checkEqual(B.faceIDFailure(LAError(.biometryLockout)), .faceIdUnavailable)
        try checkEqual(B.faceIDFailure(LAError(.passcodeNotSet)), .faceIdUnavailable)
        try checkEqual(B.faceIDFailure(CheckFailure.failed("a key that no longer opens")), .faceIdUnavailable)
    }

    /// 「워크룸」 on a Mac row (D4, 2026-12-08): a Mac registered in the app's 「Mac 화면」 sheet after the page listed its Macs is
    /// not in the page's list. The tap used to close the sheet and do nothing. Now the page lists once more, and the app
    /// says when that list does not name the Mac either.
    func testARowTapWaitsForTheListAndAMacNotListedIsSaid() throws {
        let other = String(repeating: "cd", count: 32), new = String(repeating: "ef", count: 32)
        let t0 = ContinuousClock.now

        // What a `list` reply named, read as the page reads it.
        try checkEqual(B.listedMacs(B.Reply.list([B.MacRow(macFp: macFp, name: "Mac", discovery: .workroom),
                                                  B.MacRow(macFp: other, name: "Old", discovery: .screenOnly)])), [macFp, other])
        try checkEqual(B.listedMacs(B.Reply.list([])), [])
        try checkEqual(B.listedMacs(B.Reply.failure(B.ErrorCode.invalid)), [])
        try checkEqual(B.listedMacs(["v": 1, "ok": true, "macs": [["macFp": macFp.uppercased()], ["macFp": 7], ["name": "x"]]]), [])
        try checkEqual(B.listedMacs(nil), [])
        try checkEqual(B.listedMacs("list"), [])

        // Before the page listed, the tap waits (the page is not listening yet); the newest tap is the one sent, once.
        var early = B.RowTaps()
        try checkTrue(early.tapped(other, now: t0) == nil)
        try checkTrue(early.tapped(macFp, now: t0) == nil)
        try checkEqual(early.listAnswered([macFp, other], asked: early.listAsked(), now: t0 + .seconds(1)), [.send(macFp)])
        try checkEqual(early.listAnswered([macFp, other], asked: early.listAsked(), now: t0 + .seconds(2)), [])

        // A listed Mac is sent at once, and a later list says nothing about it.
        var listed = B.RowTaps()
        try checkEqual(listed.listAnswered([macFp], asked: listed.listAsked(), now: t0), [])
        try checkEqual(listed.tapped(macFp, now: t0 + .seconds(1)), .send(macFp))
        try checkEqual(listed.listAnswered([], asked: listed.listAsked(), now: t0 + .seconds(2)), [])

        // Registered after the page listed: the tap is still sent (the page asks for the list again), and that list names
        // it now, so nothing more is said: the page opens it.
        var registered = B.RowTaps()
        try checkEqual(registered.listAnswered([macFp], asked: registered.listAsked(), now: t0), [])
        try checkEqual(registered.tapped(new, now: t0 + .seconds(1)), .send(new))
        try checkEqual(registered.listAnswered([macFp, new], asked: registered.listAsked(), now: t0 + .seconds(2)), [])

        // A row the list never names (a registration the Workroom cannot use): the page's second list decides, and the
        // person is told, once.
        var unusable = B.RowTaps()
        try checkEqual(unusable.listAnswered([macFp], asked: unusable.listAsked(), now: t0), [])
        try checkEqual(unusable.tapped(new, now: t0 + .seconds(1)), .send(new))
        try checkEqual(unusable.listAnswered([macFp], asked: unusable.listAsked(), now: t0 + .seconds(2)), [.unlisted(new)])
        try checkEqual(unusable.listAnswered([macFp], asked: unusable.listAsked(), now: t0 + .seconds(3)), [])

        // The same when the tap came before the first list: sent on that answer, decided by the next.
        var both = B.RowTaps()
        try checkTrue(both.tapped(new, now: t0) == nil)
        try checkEqual(both.listAnswered([macFp], asked: both.listAsked(), now: t0 + .seconds(1)), [.send(new)])
        try checkEqual(both.listAnswered([macFp], asked: both.listAsked(), now: t0 + .seconds(2)), [.unlisted(new)])

        // A list the page asked for before the tap was sent is not its answer to the tap: the next one is.
        var racing = B.RowTaps()
        try checkEqual(racing.listAnswered([macFp], asked: racing.listAsked(), now: t0), [])
        let before = racing.listAsked()
        try checkEqual(racing.tapped(new, now: t0 + .seconds(1)), .send(new))
        try checkEqual(racing.listAnswered([macFp], asked: before, now: t0 + .seconds(2)), [])
        try checkEqual(racing.listAnswered([macFp, new], asked: racing.listAsked(), now: t0 + .seconds(3)), [])

        // A list long after the tap is about something else, and a clock that went backwards proves nothing.
        var late = B.RowTaps()
        try checkEqual(late.listAnswered([], asked: late.listAsked(), now: t0), [])
        try checkEqual(late.tapped(new, now: t0), .send(new))
        try checkEqual(late.listAnswered([], asked: late.listAsked(), now: t0 + B.RowTaps.relistWithin), [])
        var backwards = B.RowTaps()
        try checkEqual(backwards.listAnswered([], asked: backwards.listAsked(), now: t0), [])
        try checkEqual(backwards.tapped(new, now: t0), .send(new))
        try checkEqual(backwards.listAnswered([], asked: backwards.listAsked(), now: t0 - .seconds(1)), [])

        // A new document lists again before a tap reaches it, and a tap the old document was asked about is not repeated.
        var reloaded = B.RowTaps()
        try checkEqual(reloaded.listAnswered([macFp], asked: reloaded.listAsked(), now: t0), [])
        try checkEqual(reloaded.tapped(new, now: t0), .send(new))
        reloaded.documentCommitted()
        try checkTrue(reloaded.tapped(macFp, now: t0 + .seconds(1)) == nil)
        try checkEqual(reloaded.listAnswered([macFp], asked: reloaded.listAsked(), now: t0 + .seconds(2)), [.send(macFp)])
    }

    func testConnectionIdsTheOpenEventAndTheClaimedSession() throws {
        let first = B.newConnectionId(), second = B.newConnectionId()
        try checkTrue(B.isConnectionId(first)); try checkEqual(first.utf8.count, 43); try checkTrue(first != second)
        try checkTrue(B.isConnectionId(connectionId)); try checkFalse(B.isConnectionId("conn.fixture.000000001"))
        try checkFalse(B.isConnectionId(String(repeating: "a", count: 15))); try checkTrue(B.isConnectionId(String(repeating: "a", count: 64)))

        try checkEqual(B.openEventScript(macFp: macFp),
                       "window.dispatchEvent(new CustomEvent('agentstoz-open-screen-workroom',{detail:'\(macFp)'}))")
        for bad in [macFp.uppercased(), "'),alert(1)//", String(macFp.dropLast()), ""] { try checkTrue(B.openEventScript(macFp: bad) == nil) }

        let claim = try ScreenWorkroomRpcResponse.parse(Data(#"{"type":"screen-workroom.rpc.result","id":1,"ok":true,"result":{"sessionId":"\#(sessionId)","approvalState":"pending"}}"#.utf8))
        try checkEqual(B.claimedSessionId(claim), sessionId)
        let refused = try ScreenWorkroomRpcResponse.parse(Data(#"{"type":"screen-workroom.rpc.result","id":1,"ok":false,"error":{"code":"RELAY_CLAIM_FAILED"}}"#.utf8))
        try checkTrue(B.claimedSessionId(refused) == nil)
        let odd = try ScreenWorkroomRpcResponse.parse(Data(#"{"type":"screen-workroom.rpc.result","id":1,"ok":true,"result":{"sessionId":"\#(sessionId.uppercased())"}}"#.utf8))
        try checkTrue(B.claimedSessionId(odd) == nil)
    }

    // MARK: one Face ID approval survives the Mac's 45 s pre-auth limit with one re-dial

    static let origin = "ws://192.168.1.20:52100"
    static let hostId = "a1b2c3d4-0000-8000-8000-000000000001"
    var hostKey: Data { (try? P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 4, count: 32)).publicKey.x963Representation) ?? Data() }

    func approval(at t0: ContinuousClock.Instant, mode: D.Mode = .new, session: String? = nil) -> B.ApprovedOpen {
        B.ApprovedOpen(macFp: macFp, deviceFp: String(repeating: "cd", count: 32), controllerKey: controllerKey, mode: mode,
                       sessionId: session, origin: Self.origin, hostId: Self.hostId, hostKey: hostKey, backgroundEntries: 7, approvedAt: t0)
    }

    func testOneApprovalSignsOnFreshConnectionsOnly() throws {
        let t0 = ContinuousClock.now
        var young = approval(at: t0)
        try checkEqual(young.next(connectionAge: .milliseconds(29_999), connectionGone: false, foreground: true, now: t0), .sign)
        try checkEqual(young.redials, 0)
        for (age, gone) in [(Duration.seconds(30), false), (.seconds(1), true), (.seconds(-1), false), (.seconds(45), false)] {
            var fresh = approval(at: t0)
            try checkEqual(fresh.next(connectionAge: age, connectionGone: gone, foreground: true, now: t0), .redial)
            try checkEqual(fresh.redials, 1)
        }
    }

    func testItRedialsAtMostOnce() throws {
        let t0 = ContinuousClock.now
        var spent = approval(at: t0)
        try checkEqual(spent.next(connectionAge: .seconds(44), connectionGone: false, foreground: true, now: t0), .redial)
        for _ in 0..<3 {
            try checkEqual(spent.next(connectionAge: .seconds(31), connectionGone: false, foreground: true, now: t0), .refuse(.macUnavailable))
            try checkEqual(spent.next(connectionAge: .seconds(1), connectionGone: true, foreground: true, now: t0), .refuse(.macUnavailable))
        }
        try checkEqual(spent.redials, 1)
        // The fresh connection is young: sign on it.
        try checkEqual(spent.next(connectionAge: .milliseconds(500), connectionGone: false, foreground: true, now: t0 + .seconds(2)), .sign)
        try checkEqual(spent.redials, 1)
    }

    func testTheApprovalLivesThirtySeconds() throws {
        let t0 = ContinuousClock.now
        var inTime = approval(at: t0)
        try checkEqual(inTime.next(connectionAge: .seconds(1), connectionGone: false, foreground: true, now: t0 + .milliseconds(29_999)), .sign)
        var late = approval(at: t0)
        try checkEqual(late.next(connectionAge: .seconds(1), connectionGone: false, foreground: true, now: t0 + .seconds(30)), .refuse(.macUnavailable))
        try checkEqual(late.redials, 0)
        var backwards = approval(at: t0)
        try checkEqual(backwards.next(connectionAge: .seconds(1), connectionGone: false, foreground: true, now: t0 - .seconds(1)), .refuse(.macUnavailable))
        // An old connection late in the window is not re-dialed either.
        var oldAndLate = approval(at: t0)
        try checkEqual(oldAndLate.next(connectionAge: .seconds(50), connectionGone: false, foreground: true, now: t0 + .seconds(31)), .refuse(.macUnavailable))
        try checkEqual(oldAndLate.redials, 0)
    }

    func testBackgroundDropsTheApproval() throws {
        let t0 = ContinuousClock.now
        for age in [Duration.seconds(1), .seconds(50)] {
            var away = approval(at: t0)
            try checkEqual(away.next(connectionAge: age, connectionGone: false, foreground: false, now: t0), .refuse(.faceIdCancelled))
            try checkEqual(away.redials, 0)
        }
        var redialed = approval(at: t0)
        try checkEqual(redialed.next(connectionAge: .seconds(50), connectionGone: false, foreground: true, now: t0), .redial)
        try checkEqual(redialed.next(connectionAge: .seconds(1), connectionGone: false, foreground: false, now: t0 + .seconds(3)), .refuse(.faceIdCancelled))
    }

    /// The app went to the background while the re-dial waited (iOS may suspend it there) and came back before the next check:
    /// the background state now says `.active`, but the count of entries moved, so the approval is not spent.
    func testATripToTheBackgroundDuringTheRedialDropsTheApproval() throws {
        let t0 = ContinuousClock.now
        var approved = approval(at: t0)
        try checkTrue(approved.inFront(inBackground: false, backgroundEntries: 7))
        try checkFalse(approved.inFront(inBackground: true, backgroundEntries: 7))
        try checkFalse(approved.inFront(inBackground: false, backgroundEntries: 8))
        try checkFalse(approved.inFront(inBackground: true, backgroundEntries: 8))
        try checkEqual(approved.next(connectionAge: .seconds(50), connectionGone: false,
                                     foreground: approved.inFront(inBackground: false, backgroundEntries: 7), now: t0), .redial)
        // Back in front within a second, the fresh connection young and in time: still refused, and never signed.
        try checkEqual(approved.next(connectionAge: .milliseconds(200), connectionGone: false,
                                     foreground: approved.inFront(inBackground: false, backgroundEntries: 8), now: t0 + .seconds(2)),
                       .refuse(.faceIdCancelled))
        try checkFalse(approved.signed)
        // A re-dial that timed out while suspended is the person leaving, whatever the socket said; in front it is the Mac's side.
        for reason in [B.OpenFailure.macUnavailable, .unreachable, .macUnverified, .notEnabled, .screenOff] {
            try checkEqual(approved.failedRedial(reason, inFront: false), .faceIdCancelled)
            try checkEqual(approved.failedRedial(reason, inFront: true), B.redialFailure(reason))
        }
    }

    func testARedialAnswersOnlyForTheSameMacRun() throws {
        let approved = approval(at: .now)
        try checkTrue(approved.matches(origin: Self.origin, hostId: Self.hostId, hostKey: hostKey))
        try checkFalse(approved.matches(origin: "ws://192.168.1.20:52101", hostId: Self.hostId, hostKey: hostKey))
        try checkFalse(approved.matches(origin: "ws://192.168.1.21:52100", hostId: Self.hostId, hostKey: hostKey))
        try checkFalse(approved.matches(origin: Self.origin, hostId: "a1b2c3d4-0000-8000-8000-000000000002", hostKey: hostKey))
        let restarted = try P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 5, count: 32)).publicKey.x963Representation
        try checkFalse(approved.matches(origin: Self.origin, hostId: Self.hostId, hostKey: restarted))
        try checkFalse(approved.matches(origin: Self.origin, hostId: Self.hostId, hostKey: Data()))
    }

    func testTheApprovalSignsOnlyWhatWasApproved() throws {
        let t0 = ContinuousClock.now
        let first = Data(repeating: 1, count: 32), second = Data(repeating: 2, count: 32)
        for (mode, session) in [(D.Mode.new, nil as String?), (.rebind, sessionId)] {
            var approved = approval(at: t0, mode: mode, session: session)
            let bytes = try approved.authority(transcriptHash: second, hostId: Self.hostId, hostKey: hostKey)
            try checkEqual(bytes, try D.authorityBytes(screenFp: macFp, transcriptHash: second, hostId: Self.hostId, hostKey: hostKey,
                                                       controllerKey: controllerKey, mode: mode, sessionId: session))
            try checkTrue(bytes != (try D.authorityBytes(screenFp: macFp, transcriptHash: first, hostId: Self.hostId, hostKey: hostKey,
                                                          controllerKey: controllerKey, mode: mode, sessionId: session)))
            try checkTrue(approved.signed)
            // One signature: a second call throws, and nothing more happens on this approval.
            try checkThrows(try approved.authority(transcriptHash: second, hostId: Self.hostId, hostKey: hostKey), "a second signature")
            try checkEqual(approved.next(connectionAge: .seconds(1), connectionGone: false, foreground: true, now: t0), .refuse(.macUnavailable))
            try checkEqual(approved.next(connectionAge: .seconds(50), connectionGone: false, foreground: true, now: t0), .refuse(.macUnavailable))
        }
        var otherRun = approval(at: t0)
        let restarted = try P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 5, count: 32)).publicKey.x963Representation
        try checkThrows(try otherRun.authority(transcriptHash: second, hostId: Self.hostId, hostKey: restarted), "another host key")
        try checkTrue(otherRun.signed)
        var otherHost = approval(at: t0)
        try checkThrows(try otherHost.authority(transcriptHash: second, hostId: "a1b2c3d4-0000-8000-8000-000000000002", hostKey: hostKey), "another host")
    }

    func testAFailedRedialIsTheMacsSideUnlessTheMacSaidWhy() throws {
        for reason in D.PrecheckReason.allCases where reason != .held {
            guard let failure = B.OpenFailure(precheck: reason) else { throw CheckFailure.failed("precheck \(reason.rawValue)") }
            try checkEqual(B.redialFailure(failure), failure)
        }
        for failure in [B.OpenFailure.macUnverified, .unreachable, .notAdvertised, .macUnavailable, .faceIdCancelled, .faceIdUnavailable,
                        .authorityInvalid, .sessionUnknown] {
            try checkEqual(B.redialFailure(failure), .macUnavailable)
        }
    }

    func testTheWindowFitsTheMacsLimit() throws {
        try checkEqual(D.Limits.preauthTtlMs, 45_000)
        try checkTrue(B.Approval.signWithin + .seconds(10) <= .milliseconds(D.Limits.preauthTtlMs))
        try checkTrue(B.Approval.lifetime <= .seconds(60))
        try checkTrue(B.Approval.lifetime > .zero && B.Approval.signWithin > .zero)
        try checkEqual(B.Approval.maxRedials, 1)
    }
}

#if !CORE_CHECKS
import XCTest
final class ScreenWorkroomBridgeTests: XCTestCase {
    func testScreenWorkroomBridge() throws { try ScreenWorkroomBridgeChecks().runAll() }
}
#endif
