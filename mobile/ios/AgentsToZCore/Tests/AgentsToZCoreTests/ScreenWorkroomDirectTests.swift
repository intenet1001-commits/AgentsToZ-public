#if !CORE_CHECKS
@testable import AgentsToZCore
#endif
import CryptoKit
import Foundation

/// The Screen-registered Workroom channel, phone side (docs/claude/screen-workroom.md): the same vectors
/// `tests/screen-workroom-direct-protocol.test.ts` checks the Mac's WebCrypto code against, made once by a third,
/// independent implementation. A change of label, field order or encoding on either side breaks these literals instead of
/// turning every Face ID into a refused authority.
struct ScreenWorkroomDirectChecks {
    typealias D = ScreenWorkroomDirect

    let vectors: [String: Any]

    init() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("tests/fixtures/screen-workroom-direct-vectors.json")
        guard let object = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any] else {
            throw CheckFailure.failed("vectors missing")
        }
        vectors = object
    }

    func runAll() throws {
        try testLabelsLengthPrefixAndMacGolden()
        try testFingerprintIsTheScreenIdentityFunction()
        try testHostIdIsFixedByTheMac()
        try testHostStatementSignatureAndTranscript()
        try testChannelKeysAndSmallOrderPoints()
        try testFramesMatchAndRefuseReuseRewindGapsAndTampering()
        try testAuthorityBytesAndSignature()
        try testPhoneMessagesSerializeExactly()
        try testTheMacIsCheckedBeforeFaceID()
        try testStrictParsersRejectUnknownKeysAndOutOfRangeValues()
        try testCloseCodesReasonsAndBonjour()
        try testPeerEnrollAuthorityAndOpenId()
        try testPeerMessages()
        try testWorkspaceMessages()
        try testWorkspaceStatementOffTheMacsWiFi()
    }

    // MARK: fixture access

    func table(_ path: String...) throws -> [String: Any] {
        var value: Any = vectors
        for key in path { guard let next = (value as? [String: Any])?[key] else { throw CheckFailure.failed("vectors: \(key)") }; value = next }
        guard let result = value as? [String: Any] else { throw CheckFailure.failed("vectors: not a table") }
        return result
    }
    func text(_ table: [String: Any], _ key: String) throws -> String {
        guard let value = table[key] as? String else { throw CheckFailure.failed("vectors: \(key)") }
        return value
    }
    func bytes(_ hex: String) throws -> Data {
        guard hex.count % 2 == 0 else { throw CheckFailure.failed("odd hex") }
        var out = Data(); var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            guard let byte = UInt8(hex[index..<next], radix: 16) else { throw CheckFailure.failed("bad hex") }
            out.append(byte); index = next
        }
        return out
    }
    func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
    func b64(_ data: Data) -> String { D.base64URLEncode(data) }
    func keys() throws -> [String: Any] { try table("keys") }
    func handshake() throws -> [String: Any] { try table("handshake") }
    func message(_ name: String) throws -> Data { Data(try text(table("messages"), name).utf8) }
    func hello() throws -> ScreenWorkroomHello { try ScreenWorkroomHello.parse(message("hello")) }
    func challenge() throws -> ScreenWorkroomChallenge { try ScreenWorkroomChallenge.parse(message("challenge")) }
    func channel(_ role: ScreenWorkroomChannel.Role) throws -> ScreenWorkroomChannel {
        let h = try handshake()
        return try ScreenWorkroomChannel(role: role, keys: ScreenWorkroomChannelKeys(
            phoneToMac: SymmetricKey(data: bytes(text(h, "phoneToMacKey"))), macToPhone: SymmetricKey(data: bytes(text(h, "macToPhoneKey")))))
    }
    func frames(_ direction: String) throws -> [(plaintext: String, frame: Data)] {
        guard let rows = try table("frames")[direction] as? [[String: Any]] else { throw CheckFailure.failed("frames") }
        return try rows.map { (try text($0, "plaintext"), try bytes(text($0, "frame"))) }
    }

    // MARK: checks

    func testLabelsLengthPrefixAndMacGolden() throws {
        let labels = try table("labels")
        try checkEqual(try text(labels, "host"), D.Label.host)
        try checkEqual(try text(labels, "authority"), D.Label.authority)
        try checkEqual(try text(labels, "channel"), D.Label.channel)
        try checkEqual(try text(labels, "transcript"), D.Label.transcript)
        try checkEqual(try text(labels, "hostId"), D.Label.hostId)
        try checkEqual(try text(labels, "peerEnroll"), D.Label.peerEnroll)
        try checkEqual(try text(labels, "peerAuthority"), D.Label.peerAuthority)
        try checkEqual(try text(labels, "peerOpenId"), D.Label.peerOpenId)
        guard let rows = vectors["lengthPrefixed"] as? [[String: Any]], rows.count == 4 else { throw CheckFailure.failed("lengthPrefixed") }
        for row in rows {
            let fields = (row["fields"] as? [String] ?? []).map { Data($0.utf8) }
            try checkEqual(hex(D.lengthPrefixed(fields)), try text(row, "encoded"))
        }
        // The same Mac identity golden as WorkroomPushChecks (scalar 0x01 × 32).
        try checkEqual(try text(keys(), "macFingerprint"), WorkroomPushChecks.goldenMac)
    }

    func testFingerprintIsTheScreenIdentityFunction() throws {
        let fingerprints = try table("fingerprints")
        guard let valid = fingerprints["valid"] as? [[String: Any]], let invalid = fingerprints["invalidX963"] as? [String], !valid.isEmpty, !invalid.isEmpty
        else { throw CheckFailure.failed("fingerprints") }
        for row in valid { try checkEqual(D.deviceFingerprint(x963: try bytes(text(row, "x963"))), try text(row, "fingerprint")) }
        for point in invalid { try checkTrue(D.deviceFingerprint(x963: try bytes(point)) == nil) }
        // The device key from a fixed scalar, through CryptoKit, lands on the same row id the Mac computes.
        let device = try P256.Signing.PrivateKey(rawRepresentation: Data(repeating: 2, count: 32)).publicKey
        try checkEqual(D.deviceFingerprint(x963: device.x963Representation), try text(keys(), "deviceFingerprint"))
    }

    func testHostIdIsFixedByTheMac() throws {
        let row = try table("hostId")
        let id = D.hostId(macFingerprint: try text(row, "macFingerprint"))
        try checkEqual(id, try text(row, "hostId"))
        try checkTrue(D.hostId(macFingerprint: try text(row, "macFingerprint").uppercased()) == nil)
        try checkTrue(D.hostId(macFingerprint: String(repeating: "0", count: 64)) != id)
    }

    func testHostStatementSignatureAndTranscript() throws {
        let h = try hello(), c = try challenge(), hs = try handshake()
        let statement = try D.hostStatementBytes(hello: h, challenge: c)
        try checkEqual(hex(statement), try text(hs, "hostStatementBytes"))
        try checkTrue(D.verify(signature: c.sig, publicKeyX963: try bytes(text(keys(), "macPublicX963")), data: statement))
        try checkFalse(D.verify(signature: c.sig, publicKeyX963: try bytes(text(keys(), "devicePublicX963")), data: statement))
        try checkEqual(hex(D.transcriptHash(hello: h, challenge: c)), try text(hs, "transcriptHash"))
    }

    func testChannelKeysAndSmallOrderPoints() throws {
        let k = try keys(), hs = try handshake()
        let phone = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: bytes(text(k, "clientEphPrivate")))
        let mac = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: bytes(text(k, "hostEphPrivate")))
        try checkEqual(hex(phone.publicKey.rawRepresentation), try text(k, "clientEphPublic"))
        try checkEqual(hex(mac.publicKey.rawRepresentation), try text(k, "hostEphPublic"))
        let nonce = try bytes(text(hs, "nonce")), transcript = try bytes(text(hs, "transcriptHash"))
        for keys in [try D.channelKeys(privateKey: phone, peerPublicKey: mac.publicKey.rawRepresentation, nonce: nonce, transcriptHash: transcript),
                     try D.channelKeys(privateKey: mac, peerPublicKey: phone.publicKey.rawRepresentation, nonce: nonce, transcriptHash: transcript)] {
            try checkEqual(keys.phoneToMac.withUnsafeBytes { hex(Data($0)) }, try text(hs, "phoneToMacKey"))
            try checkEqual(keys.macToPhone.withUnsafeBytes { hex(Data($0)) }, try text(hs, "macToPhoneKey"))
        }
        guard let points = vectors["smallOrderX25519"] as? [String], points.count == 2 else { throw CheckFailure.failed("small order") }
        for point in points {
            try checkThrows(try D.channelKeys(privateKey: phone, peerPublicKey: try bytes(point), nonce: nonce, transcriptHash: transcript))
        }
    }

    func testFramesMatchAndRefuseReuseRewindGapsAndTampering() throws {
        let phone = try channel(.phone), mac = try channel(.mac)
        for row in try frames("phoneToMac") {
            try checkEqual(try phone.seal(Data(row.plaintext.utf8)), row.frame)
            try checkEqual(String(decoding: try mac.open(row.frame), as: UTF8.self), row.plaintext)
        }
        for row in try frames("macToPhone") {
            try checkEqual(try mac.seal(Data(row.plaintext.utf8)), row.frame)
            try checkEqual(String(decoding: try phone.open(row.frame), as: UTF8.self), row.plaintext)
        }
        let first = try frames("phoneToMac")[0].frame, second = try frames("phoneToMac")[1].frame
        // Reuse: the second open of frame 0 fails and the channel is dead for everything after.
        let replay = try channel(.mac)
        _ = try replay.open(first)
        try checkThrows(try replay.open(first))
        try checkTrue(replay.closed)
        try checkThrows(try replay.open(second))
        try checkThrows(try replay.seal(Data("{}".utf8)))
        // A gap, a flipped tag bit, a frame for the other direction, a truncated frame.
        var tampered = first; tampered[tampered.count - 1] ^= 1
        for frame in [second, tampered, try frames("macToPhone")[0].frame, first.prefix(20)] {
            let fresh = try channel(.mac)
            try checkThrows(try fresh.open(Data(frame)))
        }
        // The last counter seals once; the next is refused instead of wrapping.
        let hs = try handshake()
        let last = try ScreenWorkroomChannel(role: .phone, keys: ScreenWorkroomChannelKeys(
            phoneToMac: SymmetricKey(data: bytes(text(hs, "phoneToMacKey"))), macToPhone: SymmetricKey(data: bytes(text(hs, "macToPhoneKey")))),
            firstSendCounter: D.Limits.maxFrameCounter)
        _ = try last.seal(Data("last".utf8))
        try checkThrows(try last.seal(Data("one too many".utf8)))
        let big = try channel(.phone)
        try checkThrows(try big.seal(Data(count: D.Limits.maxPlaintextBytes + 1)))
    }

    func testAuthorityBytesAndSignature() throws {
        guard let rows = vectors["authority"] as? [[String: Any]], rows.count == 2 else { throw CheckFailure.failed("authority") }
        let k = try keys(), c = try challenge(), transcript = try bytes(text(handshake(), "transcriptHash"))
        let device = try bytes(text(k, "devicePublicX963"))
        var signed: [Data] = []
        for row in rows {
            guard let mode = ScreenWorkroomDirect.Mode(rawValue: try text(row, "mode")) else { throw CheckFailure.failed("mode") }
            let bytesSigned = try D.authorityBytes(screenFp: try text(k, "macFingerprint"), transcriptHash: transcript, hostId: c.hostId,
                hostKey: c.hostKey, controllerKey: try bytes(text(k, "controllerKeyX963")), mode: mode, sessionId: row["sessionId"] as? String)
            try checkEqual(hex(bytesSigned), try text(row, "bytes"))
            guard let sig = D.base64URLDecode(try text(row, "sig")) else { throw CheckFailure.failed("sig") }
            try checkTrue(D.verify(signature: sig, publicKeyX963: device, data: bytesSigned))
            signed.append(bytesSigned)
        }
        guard let freshSig = D.base64URLDecode(try text(rows[0], "sig")) else { throw CheckFailure.failed("sig") }
        try checkFalse(D.verify(signature: freshSig, publicKeyX963: device, data: signed[1]))
        // The session id belongs to the mode.
        try checkThrows(try D.authorityBytes(screenFp: try text(k, "macFingerprint"), transcriptHash: transcript, hostId: c.hostId,
            hostKey: c.hostKey, controllerKey: try bytes(text(k, "controllerKeyX963")), mode: .new, sessionId: rows[1]["sessionId"] as? String))
        try checkThrows(try D.authorityBytes(screenFp: try text(k, "macFingerprint"), transcriptHash: transcript, hostId: c.hostId,
            hostKey: c.hostKey, controllerKey: try bytes(text(k, "controllerKeyX963")), mode: .rebind, sessionId: nil))
    }

    func testPhoneMessagesSerializeExactly() throws {
        let k = try keys(), c = try challenge()
        try checkEqual(String(decoding: try hello().json(), as: UTF8.self), try text(table("messages"), "hello"))
        try checkEqual(String(decoding: ScreenWorkroomPrecheck(deviceFp: try text(k, "deviceFingerprint")).json(), as: UTF8.self),
                       try text(table("messages"), "precheck"))
        guard let rows = vectors["authority"] as? [[String: Any]], let sig = D.base64URLDecode(try text(rows[0], "sig")) else { throw CheckFailure.failed("authority") }
        let authorize = try ScreenWorkroomAuthorize(deviceKey: try bytes(text(k, "devicePublicX963")), controllerKey: try bytes(text(k, "controllerKeyX963")),
                                                    mode: .new, sessionId: nil, sig: sig)
        try checkEqual(String(decoding: authorize.json(), as: UTF8.self), try text(table("messages"), "authorize"))
        // Round trip of what the Mac sends.
        try checkEqual(String(decoding: c.json(), as: UTF8.self), try text(table("messages"), "challenge"))
        let result = try ScreenWorkroomPrecheckResult.parse(message("precheckResult"))
        try checkTrue(result.ok && result.reason == nil)
        let authorized = try ScreenWorkroomAuthorized.parse(message("authorized"))
        try checkEqual(authorized.mode, .new)
        try checkEqual(authorized.pairing?.hostId, c.hostId)
        try checkEqual(authorized.pairing?.hostPublicKey, c.hostKey)
        try checkEqual(authorized.policy, ScreenWorkroomPolicy(readOnly: false, idleMs: 3_600_000, absoluteMs: 43_200_000))
        try checkEqual(ScreenWorkroomSealed.kind(of: try message("authorized")), "screen-workroom.authorized")
    }

    func testTheMacIsCheckedBeforeFaceID() throws {
        let k = try keys(), hs = try handshake()
        let macKey = try bytes(text(k, "macPublicX963")), origin = try text(hs, "origin")
        guard let issued = hs["issuedAt"] as? NSNumber, let expires = hs["expiresAt"] as? NSNumber else { throw CheckFailure.failed("times") }
        let now = Date(timeIntervalSince1970: (issued.doubleValue + 1_000) / 1000)
        try checkEqual(hex(try D.verifyChallenge(hello: hello(), challenge: challenge(), macPublicKeyX963: macKey, dialedOrigin: origin, now: now)),
                       try text(hs, "transcriptHash"))
        let skew = Double(D.Limits.phoneClockSkewMs)
        for (key, address, at) in [(macKey, "ws://192.168.1.21:52811", now),
                                   (try bytes(text(k, "devicePublicX963")), origin, now),
                                   (macKey, origin, Date(timeIntervalSince1970: (expires.doubleValue + skew + 1) / 1000)),
                                   (macKey, origin, Date(timeIntervalSince1970: (issued.doubleValue - skew - 1) / 1000))] {
            try checkThrows(try D.verifyChallenge(hello: hello(), challenge: challenge(), macPublicKeyX963: key, dialedOrigin: address, now: at))
        }
        // A statement made for another nonce or ephemeral does not verify, nor a hostId that is not this Mac's.
        let h = try hello()
        let otherNonce = ScreenWorkroomHello(screenFp: h.screenFp, clientEph: h.clientEph, nonce: Data(repeating: 0x34, count: 32))
        let otherEph = ScreenWorkroomHello(screenFp: h.screenFp, clientEph: Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation, nonce: h.nonce)
        for other in [otherNonce, otherEph] {
            try checkThrows(try D.verifyChallenge(hello: other, challenge: challenge(), macPublicKeyX963: macKey, dialedOrigin: origin, now: now))
        }
        var wrongHost = try JSONSerialization.jsonObject(with: message("challenge")) as? [String: Any] ?? [:]
        wrongHost["hostId"] = "4f1d2c3b-5a69-4788-9a1b-2c3d4e5f6071"
        let forged = try ScreenWorkroomChallenge.parse(JSONSerialization.data(withJSONObject: wrongHost))
        try checkThrows(try D.verifyChallenge(hello: hello(), challenge: forged, macPublicKeyX963: macKey, dialedOrigin: origin, now: now))
    }

    func mutated(_ name: String, _ change: (inout [String: Any]) -> Void) throws -> Data {
        var value = try JSONSerialization.jsonObject(with: message(name)) as? [String: Any] ?? [:]
        change(&value)
        return try JSONSerialization.data(withJSONObject: value)
    }

    func testStrictParsersRejectUnknownKeysAndOutOfRangeValues() throws {
        let bad: [(inout [String: Any]) -> Void] = [
            { $0["extra"] = 1 }, { $0.removeValue(forKey: "sig") }, { $0["v"] = 2 },
            { $0["origin"] = "ws://8.8.8.8:52811" }, { $0["origin"] = "ws://192.168.1.20:52811/x" }, { $0["origin"] = "wss://192.168.1.20:52811" },
            { $0["origin"] = "ws://192.168.1.20:80" },
            { $0["expiresAt"] = (($0["issuedAt"] as? NSNumber)?.int64Value ?? 0) + 60_001 },
            { $0["expiresAt"] = $0["issuedAt"] },
            { $0["issuedAt"] = (($0["issuedAt"] as? NSNumber)?.doubleValue ?? 0) + 0.5 },
            { $0["sig"] = ($0["sig"] as? String ?? "") + "=" },
            { $0["epoch"] = 7 },
            { $0["v"] = true },
            // The hostId is a version 1–8, RFC 4122 variant, lowercase UUID; the Mac's hostIds are version 8.
            { $0["hostId"] = "96c68617-8a77-091b-9ab6-1cfb08f44106" }, { $0["hostId"] = "96c68617-8a77-891b-cab6-1cfb08f44106" },
            { $0["hostId"] = "96C68617-8A77-891B-9AB6-1CFB08F44106" }, { $0["hostKey"] = D.base64URLEncode(Data(repeating: 2, count: 65)) },
        ]
        for change in bad { try checkThrows(try ScreenWorkroomChallenge.parse(mutated("challenge", change))) }
        for change in [{ (v: inout [String: Any]) in v["extra"] = 1 }, { $0["screenFp"] = ($0["screenFp"] as? String ?? "").uppercased() },
                       { $0["nonce"] = D.base64URLEncode(Data(count: 31)) }] {
            try checkThrows(try ScreenWorkroomHello.parse(mutated("hello", change)))
        }
        func result(_ ok: Bool, _ reason: Any) throws -> Data {
            try JSONSerialization.data(withJSONObject: ["type": "screen-workroom.precheck.result", "ok": ok, "reason": reason])
        }
        try checkEqual(try ScreenWorkroomPrecheckResult.parse(result(true, "held")).reason, .held)
        for reason in ScreenWorkroomDirect.PrecheckReason.allCases where reason != .held {
            try checkEqual(try ScreenWorkroomPrecheckResult.parse(result(false, reason.rawValue)).reason, reason)
            try checkThrows(try ScreenWorkroomPrecheckResult.parse(result(true, reason.rawValue)))
        }
        try checkThrows(try ScreenWorkroomPrecheckResult.parse(result(false, "held")))
        try checkThrows(try ScreenWorkroomPrecheckResult.parse(result(false, NSNull())))
        try checkThrows(try ScreenWorkroomPrecheckResult.parse(result(1 == 1, "mac-sleeping")))
        try checkThrows(try ScreenWorkroomPrecheckResult.parse(try JSONSerialization.data(withJSONObject: ["type": "screen-workroom.precheck.result", "ok": 1, "reason": NSNull()])))
        // authorized: a new session carries its pairing and no session; a rebind the reverse; nothing unknown, nothing over the limits.
        let sessionId = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"
        for change in [{ (v: inout [String: Any]) in v["sessionId"] = sessionId },
                       { var p = $0["pairing"] as? [String: Any] ?? [:]; p["extra"] = 1; $0["pairing"] = p },
                       { var p = $0["policy"] as? [String: Any] ?? [:]; p["idleMs"] = 0; $0["policy"] = p },
                       { var p = $0["policy"] as? [String: Any] ?? [:]; p["absoluteMs"] = 43_200_001; $0["policy"] = p },
                       { $0["mode"] = "rebind"; $0["sessionId"] = sessionId },
                       { $0["resumeToken"] = "short" }] {
            try checkThrows(try ScreenWorkroomAuthorized.parse(mutated("authorized", change)))
        }
        let rebind = try ScreenWorkroomAuthorized.parse(mutated("authorized") { $0["mode"] = "rebind"; $0["pairing"] = NSNull(); $0["sessionId"] = sessionId })
        try checkEqual(rebind.sessionId, sessionId)
        try checkTrue(rebind.pairing == nil)
        // The other sealed answers keep to their closed sets.
        func sealed(_ object: [String: Any]) throws -> Data { try JSONSerialization.data(withJSONObject: object) }
        try checkEqual(try ScreenWorkroomRefused.parse(sealed(["type": "screen-workroom.refused", "reason": "session-unknown"])).reason, .sessionUnknown)
        try checkThrows(try ScreenWorkroomRefused.parse(sealed(["type": "screen-workroom.refused", "reason": "held"])))
        try checkEqual(try ScreenWorkroomEnded.parse(sealed(["type": "screen-workroom.ended", "reason": "epoch-changed"])).reason, .epochChanged)
        try checkThrows(try ScreenWorkroomEnded.parse(sealed(["type": "screen-workroom.ended", "reason": "because"])))
        try checkEqual(try ScreenWorkroomUnavailable.parse(sealed(["type": "screen-workroom.unavailable", "v": 1, "reason": "busy"])).reason, .busy)
        try checkThrows(try ScreenWorkroomUnavailable.parse(sealed(["type": "screen-workroom.unavailable", "v": 1, "reason": "not-enabled"])))
        let token = D.base64URLEncode(Data(repeating: 0x55, count: 32))
        let resumed = try ScreenWorkroomResumed.parse(sealed(["type": "screen-workroom.resumed", "sessionId": sessionId, "resumeToken": token,
            "policy": ["readOnly": true, "idleMs": 3_600_000, "absoluteMs": 43_200_000]]))
        try checkTrue(resumed.policy.readOnly)
        let resume = ScreenWorkroomResume(deviceFp: try text(keys(), "deviceFingerprint"), sessionId: sessionId, resumeToken: Data(repeating: 0x55, count: 32))
        try checkEqual(String(decoding: resume.json(), as: UTF8.self),
                       "{\"type\":\"screen-workroom.resume\",\"deviceFp\":\"\(try text(keys(), "deviceFingerprint"))\",\"sessionId\":\"\(sessionId)\",\"resumeToken\":\"\(token)\"}")
        // RPC: the request carries the bridge's params as they are; the response is a result or a relay-shaped error code.
        let rpc = try ScreenWorkroomRpcRequest(id: 3, method: "status", params: sealed(["hostId": try challenge().hostId, "sessionId": sessionId]))
        let rpcObject = try JSONSerialization.jsonObject(with: rpc.json()) as? [String: Any] ?? [:]
        try checkEqual(Set(rpcObject.keys), ["type", "id", "method", "params"])
        try checkThrows(try ScreenWorkroomRpcRequest(id: 3, method: "approve", params: sealed([:])))
        try checkThrows(try ScreenWorkroomRpcRequest(id: 0, method: "status", params: sealed([:])))
        try checkThrows(try ScreenWorkroomRpcRequest(id: 3, method: "status", params: Data("[]".utf8)))
        let ok = try ScreenWorkroomRpcResponse.parse(sealed(["type": "screen-workroom.rpc.result", "id": 3, "ok": true, "result": NSNull()]))
        try checkEqual(ok.id, 3); try checkTrue(ok.errorCode == nil); try checkEqual(String(decoding: ok.resultJSON ?? Data(), as: UTF8.self), "null")
        let failed = try ScreenWorkroomRpcResponse.parse(sealed(["type": "screen-workroom.rpc.result", "id": 3, "ok": false, "error": ["code": "REMOTE_CONTROL_SESSION_NOT_FOUND"]]))
        try checkEqual(failed.errorCode, "REMOTE_CONTROL_SESSION_NOT_FOUND")
        for bad in [["type": "screen-workroom.rpc.result", "id": 3, "ok": false, "error": ["code": "nope"]],
                    ["type": "screen-workroom.rpc.result", "id": 3, "ok": true, "result": NSNull(), "error": ["code": "RELAY_REQUEST_FAILED"]],
                    ["type": "screen-workroom.rpc.result", "id": 3, "ok": false, "error": ["code": "RELAY_REQUEST_FAILED", "message": "x"]]] as [[String: Any]] {
            try checkThrows(try ScreenWorkroomRpcResponse.parse(sealed(bad)))
        }
        try checkThrows(try ScreenWorkroomSealed.kind(of: try message("hello")))
    }

    /// Cross-device approval (2026-12-17): the enroll and peer authority bytes and the open id, against the shared vectors.
    func testPeerEnrollAuthorityAndOpenId() throws {
        let peer = try table("peer"), k = try keys(), c = try challenge(), transcript = try bytes(text(handshake(), "transcriptHash"))
        let possession = try bytes(text(peer, "possessionKeyX963")), device = try bytes(text(k, "devicePublicX963"))
        try checkEqual(D.deviceFingerprint(x963: possession), try text(peer, "possessionKeyHash"))
        guard let enroll = peer["enroll"] as? [String: Any] else { throw CheckFailure.failed("peer.enroll") }
        let enrollBytes = try D.peerEnrollBytes(screenFp: try text(k, "macFingerprint"), transcriptHash: transcript, hostId: c.hostId,
            hostKey: c.hostKey, deviceFp: try text(k, "deviceFingerprint"), possessionKey: possession)
        try checkEqual(hex(enrollBytes), try text(enroll, "bytes"))
        guard let enrollSig = D.base64URLDecode(try text(enroll, "sig")) else { throw CheckFailure.failed("enroll sig") }
        try checkTrue(D.verify(signature: enrollSig, publicKeyX963: device, data: enrollBytes))
        try checkFalse(D.verify(signature: enrollSig, publicKeyX963: possession, data: enrollBytes))
        guard let rows = peer["authority"] as? [[String: Any]], rows.count == 2,
              let ids = peer["openId"] as? [[String: Any]], ids.count == 2 else { throw CheckFailure.failed("peer rows") }
        for (row, id) in zip(rows, ids) {
            guard let mode = D.Mode(rawValue: try text(row, "mode")) else { throw CheckFailure.failed("mode") }
            let signed = try D.peerAuthorityBytes(screenFp: try text(k, "macFingerprint"), transcriptHash: transcript, hostId: c.hostId,
                hostKey: c.hostKey, deviceFp: try text(k, "deviceFingerprint"), possessionKey: possession,
                controllerKey: try bytes(text(k, "controllerKeyX963")), mode: mode, sessionId: row["sessionId"] as? String)
            try checkEqual(hex(signed), try text(row, "bytes"))
            guard let sig = D.base64URLDecode(try text(row, "sig")) else { throw CheckFailure.failed("peer sig") }
            try checkTrue(D.verify(signature: sig, publicKeyX963: possession, data: signed))
            // The Face ID authority and the peer authority never verify for each other.
            try checkFalse(D.verify(signature: sig, publicKeyX963: device, data: signed))
            try checkEqual(try D.peerOpenId(hostId: c.hostId, runId: try text(peer, "runId"), transcriptHash: transcript, mode: mode,
                                            sessionId: id["sessionId"] as? String), try text(id, "openId"))
        }
        try checkThrows(try D.peerAuthorityBytes(screenFp: try text(k, "macFingerprint"), transcriptHash: transcript, hostId: c.hostId,
            hostKey: c.hostKey, deviceFp: try text(k, "deviceFingerprint"), possessionKey: possession,
            controllerKey: try bytes(text(k, "controllerKeyX963")), mode: .rebind, sessionId: nil))
    }

    /// The new sealed messages: the phone's serialize exactly; the Mac's parse strictly; an old phone's kinds are unchanged.
    func testPeerMessages() throws {
        let k = try keys(), peer = try table("peer")
        let possession = try bytes(text(peer, "possessionKeyX963")), device = try bytes(text(k, "devicePublicX963"))
        try checkEqual(String(decoding: try ScreenWorkroomPeerQuery(possessionKeyHash: nil).json(), as: UTF8.self),
                       #"{"type":"screen-workroom.peer.query","possessionKeyHash":null}"#)
        try checkThrows(try ScreenWorkroomPeerQuery(possessionKeyHash: "ABC"))
        try checkThrows(try ScreenWorkroomPeerEnroll(deviceKey: device, possessionKey: device, sig: Data(count: 64)))
        let enroll = try ScreenWorkroomPeerEnroll(deviceKey: device, possessionKey: possession, sig: Data(count: 64))
        try checkTrue(String(decoding: enroll.json(), as: UTF8.self).hasPrefix(#"{"type":"screen-workroom.peer.enroll","deviceKey":""#))
        if case .peerInfo(let info) = try ScreenWorkroomSealed.parseFromMac(Data(#"{"type":"screen-workroom.peer.info","approvers":true,"enrolled":false}"#.utf8)) {
            try checkTrue(info.approvers); try checkFalse(info.enrolled)
        } else { throw CheckFailure.failed("peer.info") }
        if case .peerPending(let pending) = try ScreenWorkroomSealed.parseFromMac(Data(#"{"type":"screen-workroom.peer.pending","expiresAt":1800000090000,"approvers":2}"#.utf8)) {
            try checkEqual(pending.approvers, 2)
        } else { throw CheckFailure.failed("peer.pending") }
        try checkThrows(try ScreenWorkroomSealed.parseFromMac(Data(#"{"type":"screen-workroom.peer.pending","expiresAt":1800000090000,"approvers":9}"#.utf8)))
        try checkThrows(try ScreenWorkroomSealed.parseFromMac(Data(#"{"type":"screen-workroom.peer.info","approvers":true,"enrolled":false,"x":1}"#.utf8)))
        // The phone's own requests are never accepted from the Mac.
        try checkThrows(try ScreenWorkroomSealed.parseFromMac(enroll.json()))
        try checkEqual(D.RefusalReason.allCases.suffix(3).map(\.rawValue), ["peer-not-enrolled", "peer-unavailable", "peer-expired"])
    }

    /// 「등록된 Mac에서 설정 받기」 (2026-12-17): the shared vectors; only public values parse; the phone never takes its own query.
    func testWorkspaceMessages() throws {
        let workspace = try table("workspace")
        try checkEqual(String(decoding: ScreenWorkroomWorkspaceQuery().json(), as: UTF8.self), try text(workspace, "query"))
        guard case .workspaceInfo(let info) = try ScreenWorkroomSealed.parseFromMac(Data(try text(workspace, "info").utf8)),
              let config = info.workspace else { throw CheckFailure.failed("workspace.info") }
        try checkEqual(config.portalOrigin, "https://workspace-portal.example.test")
        try checkEqual(config.supabaseUrl, "https://workspace-data.example.test")
        try checkEqual(config.supabaseAnonKey, "sb_publishable_0123456789abcdefABCDEF")
        guard case .workspaceInfo(let none) = try ScreenWorkroomSealed.parseFromMac(Data(try text(workspace, "none").utf8)) else {
            throw CheckFailure.failed("workspace.info null")
        }
        try checkTrue(none.workspace == nil)
        func jwt(_ payload: String) -> String {
            [#"{"alg":"HS256","typ":"JWT"}"#, payload].map { D.base64URLEncode(Data($0.utf8)) }.joined(separator: ".") + ".c2ln"
        }
        func wire(_ portal: String, _ url: String, _ key: String, extra: String = "") -> Data {
            Data(#"{"type":"screen-workroom.workspace.info","workspace":{"portalOrigin":"\#(portal)","supabaseUrl":"\#(url)","anonKey":"\#(key)"\#(extra)}}"#.utf8)
        }
        let portal = "https://workspace-portal.example.test", url = "https://workspace-data.example.test"
        if case .workspaceInfo(let anon) = try ScreenWorkroomSealed.parseFromMac(wire(portal, url, jwt(#"{"role":"anon","ref":"x"}"#))) {
            try checkTrue(anon.workspace != nil)
        } else { throw CheckFailure.failed("anon jwt") }
        for bad in [wire(portal, url, jwt(#"{"role":"service_role","ref":"x"}"#)), wire(portal, url, "sb_secret_0123456789abcdefABCDEF"),
                    wire("http://workspace-portal.example.test", url, "sb_publishable_0123456789abcdefABCDEF"),
                    wire(portal, url + "/rest", "sb_publishable_0123456789abcdefABCDEF"),
                    wire(portal, url, "sb_publishable_0123456789abcdefABCDEF", extra: #","x":1"#),
                    Data(#"{"type":"screen-workroom.workspace.info"}"#.utf8)] {
            try checkThrows(try ScreenWorkroomSealed.parseFromMac(bad))
        }
        // The phone's own query is never accepted from the Mac.
        try checkThrows(try ScreenWorkroomSealed.parseFromMac(ScreenWorkroomWorkspaceQuery().json()))
        // The same length and alphabet as TypeScript and the Screen CLI (review 2026-12-17).
        for key in ["sb_publishable_", "sb_publishable_shor", "sb_publishable_0123456789abcdef ABCDEF", "sb_publishable_0123456789abcdef+ABCDEF",
                    "sb_publishable_" + String(repeating: "a", count: 1010), jwt(#"{"role":"anon"}"#).replacingOccurrences(of: ".c2ln", with: ".c2l+")] {
            try checkTrue(!ScreenWorkroomWorkspaceInfo.isPublicKey(key))
        }
        try checkTrue(ScreenWorkroomWorkspaceInfo.isPublicKey("sb_publishable_" + String(repeating: "a", count: 1009)))
        try checkTrue(ScreenWorkroomWorkspaceInfo.isPublicKey("sb_publishable_short"))
        try checkEqual(try ScreenWorkroomSealed.kind(of: ScreenWorkroomWorkspaceQuery().json()), ScreenWorkroomWorkspaceQuery.kind)
    }

    /// The page-carried statement (2026-12-17): the shared vector verifies against the pinned Mac key, and nothing else does.
    func testWorkspaceStatementOffTheMacsWiFi() throws {
        let workspace = try table("workspace"), keys = try table("keys")
        try checkEqual(ScreenAppWorkspaceStatement.label, try text(workspace, "statementLabel"))
        let statement = try JSONSerialization.jsonObject(with: Data(try text(workspace, "statement").utf8))
        let mac = ScreenAppWorkspaceStatement.PinnedMac(macFp: try text(keys, "macFingerprint"),
                                                        publicKeyX963: try bytes(try text(keys, "macPublicX963")), name: "작업 Mac")
        let nonce = Data(repeating: 0x44, count: 32)
        guard let now = (workspace["statementNow"] as? NSNumber)?.doubleValue else { throw CheckFailure.failed("statementNow") }
        let at = { (ms: Double) in Date(timeIntervalSince1970: ms / 1000) }
        guard let config = BundledPortalConfig(portalOrigin: "https://workspace-portal.example.test", supabaseUrl: "https://workspace-data.example.test",
                                               supabaseAnonKey: "sb_publishable_0123456789abcdefABCDEF") else { throw CheckFailure.failed("config") }
        try checkEqual(hex(ScreenAppWorkspaceStatement.bytes(macFingerprint: try bytes(try text(keys, "macFingerprint")), nonce: nonce,
                                                              config: config, issuedAt: 1_796_601_600_000, expiresAt: 1_796_601_900_000)),
                       try text(workspace, "statementBytes"))
        guard let verified = ScreenAppWorkspaceStatement.verify(statement, macs: [mac], nonce: nonce, now: at(now)) else {
            throw CheckFailure.failed("the shared statement verifies")
        }
        try checkEqual(verified.config, config); try checkEqual(verified.mac.name, "작업 Mac")
        // Another nonce (a replay), another Mac's key, too early or too late: nothing.
        try checkTrue(ScreenAppWorkspaceStatement.verify(statement, macs: [mac], nonce: Data(repeating: 0x45, count: 32), now: at(now)) == nil)
        try checkTrue(ScreenAppWorkspaceStatement.verify(statement, macs: [], nonce: nonce, now: at(now)) == nil)
        let other = P256.Signing.PrivateKey().publicKey.x963Representation
        try checkTrue(ScreenAppWorkspaceStatement.verify(statement, macs: [.init(macFp: mac.macFp, publicKeyX963: other, name: "x")],
                                                         nonce: nonce, now: at(now)) == nil)
        try checkTrue(ScreenAppWorkspaceStatement.verify(statement, macs: [mac], nonce: nonce, now: at(1_796_601_900_000 + 30_000)) == nil)
        try checkTrue(ScreenAppWorkspaceStatement.verify(statement, macs: [mac], nonce: nonce, now: at(1_796_601_600_000 - 30_001)) == nil)
        // A page that changes one value keeps the signature but loses the statement.
        guard var edited = statement as? [String: Any] else { throw CheckFailure.failed("statement object") }
        for (key, value) in [("portalOrigin", "https://evil.example.com"), ("supabaseUrl", "https://other-workspace-data.example.test"),
                             ("anonKey", "sb_publishable_0123456789abcdefABCDEX")] as [(String, Any)] {
            var copy = edited; copy[key] = value
            try checkTrue(ScreenAppWorkspaceStatement.verify(copy, macs: [mac], nonce: nonce, now: at(now)) == nil)
        }
        edited["extra"] = 1
        try checkTrue(ScreenAppWorkspaceStatement.verify(edited, macs: [mac], nonce: nonce, now: at(now)) == nil)
    }

    func testCloseCodesReasonsAndBonjour() throws {
        try checkEqual(D.closeMeaning(1000), .keep); try checkEqual(D.closeMeaning(1001), .keep); try checkEqual(D.closeMeaning(1006), .keep)
        try checkEqual(D.closeMeaning(1008), .end); try checkEqual(D.closeMeaning(1012), .restart)
        // A sealed `ended` decides the session whatever close code follows; without one, the close code does.
        try checkEqual(D.sessionFate(ended: nil, closeCode: 1000), .keep); try checkEqual(D.sessionFate(ended: nil, closeCode: 1012), .restart)
        try checkEqual(D.sessionFate(ended: nil, closeCode: 1008), .end)
        // A restart that stored its sessions keeps the session for a resume without Face ID (2026-12-17).
        try checkEqual(D.closeMeaning(4012), .keep); try checkEqual(D.sessionFate(ended: nil, closeCode: 4012), .keep)
        for reason in D.EndedReason.allCases {
            for code in [1000, 1001, 1006, 1008, 1012, 4012] { try checkEqual(D.sessionFate(ended: reason, closeCode: code), .end) }
        }
        // The shared table: the codes and what each means to the phone.
        let close = try table("close")
        guard let codes = close["codes"] as? [String: Int], let meanings = close["meaning"] as? [String: String] else {
            throw CheckFailure.failed("vectors: close")
        }
        try checkEqual(codes, ["normal": D.Close.normal, "goingAway": D.Close.goingAway, "ended": D.Close.ended,
                               "restart": D.Close.restart, "restartKept": D.Close.restartKept])
        for (code, meaning) in meanings {
            guard let number = Int(code) else { throw CheckFailure.failed("vectors: close code") }
            let expected: D.CloseMeaning = meaning == "end" ? .end : meaning == "restart" ? .restart : .keep
            try checkEqual(D.closeMeaning(number), expected)
        }
        try checkEqual(D.PrecheckReason.allCases.map(\.rawValue), ["not-registered", "not-enabled", "screen-off", "screen-waiting", "screen-starting",
                                                              "screen-not-running", "safety-not-ready", "held", "screen-outdated", "busy"])
        let bonjour = try table("bonjour")
        try checkEqual(D.bonjourServiceType, try text(bonjour, "serviceType"))
        try checkEqual(D.bonjourInstanceName(macFingerprint: try text(keys(), "macFingerprint")), try text(bonjour, "instance"))
        guard let txt = bonjour["txt"] as? [String: String] else { throw CheckFailure.failed("txt") }
        let parsed = D.parseBonjourTXT(txt)
        try checkEqual(parsed?.addresses, ["192.168.1.20", "10.0.0.5"])
        try checkEqual(parsed?.port, 52811)
        for change in [["v": "2"], ["a": "8.8.8.8"], ["p": "80"], ["a": "192.168.1.20,192.168.1.20"], ["x": "1"],
                       ["a": "10.0.0.1,10.0.0.2,10.0.0.3,10.0.0.4,10.0.0.5"]] {
            try checkTrue(D.parseBonjourTXT(txt.merging(change) { $1 }) == nil)
        }
        try checkEqual(D.origin(address: "192.168.1.20", port: 52811), "ws://192.168.1.20:52811")
        try checkTrue(D.origin(address: "8.8.8.8", port: 52811) == nil)
    }
}

#if !CORE_CHECKS
import XCTest
final class ScreenWorkroomDirectTests: XCTestCase {
    func testScreenWorkroomDirect() throws { try ScreenWorkroomDirectChecks().runAll() }
}
#endif
