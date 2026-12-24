import CryptoKit
import Foundation

// The Screen-registered Workroom direct channel, phone side (docs/claude/screen-workroom.md, 「공용 프로토콜」).
//
// A phone registered in AgentsToZ Screen opens its Mac's Workroom over a WebSocket on the same Wi‑Fi. This file is the
// phone's copy of the wire contract in `src/screenWorkroomDirectProtocol.ts`: the strict message shapes, the length-prefixed
// strings the Mac's Screen identity and this phone's Face ID key sign, the transcript hash, and the sealed channel
// (X25519 → HKDF-SHA256 → AES-256-GCM per direction, 96-bit counter nonces). `tests/fixtures/screen-workroom-direct-vectors.json`
// holds the bytes both copies must produce, made once by a third, independent implementation.
//
// ⚠️ Changing a label, a field, its order or its encoding changes every signature: change this file, the TypeScript file and
// the vectors together, and bump the version labels. Never regenerate the vectors to make one side pass.
//
// CryptoKit only. Errors carry a classification, never a key, token, address or field value.

public enum ScreenWorkroomDirectError: Error, Equatable, Sendable {
    case malformed, signature, statementTime, originMismatch, macMismatch, hostIdMismatch, deviceMismatch, keyAgreement
    case channelClosed, frameCounter, frameAuth, frameTooLarge, counterExhausted

    /// The same text the Mac's `ScreenWorkroomDirectError` carries.
    public var code: String {
        let name: String
        switch self {
        case .malformed: name = "MALFORMED"
        case .signature: name = "SIGNATURE"
        case .statementTime: name = "STATEMENT_TIME"
        case .originMismatch: name = "ORIGIN_MISMATCH"
        case .macMismatch: name = "MAC_MISMATCH"
        case .hostIdMismatch: name = "HOST_ID_MISMATCH"
        case .deviceMismatch: name = "DEVICE_MISMATCH"
        case .keyAgreement: name = "KEY_AGREEMENT"
        case .channelClosed: name = "CHANNEL_CLOSED"
        case .frameCounter: name = "FRAME_COUNTER"
        case .frameAuth: name = "FRAME_AUTH"
        case .frameTooLarge: name = "FRAME_TOO_LARGE"
        case .counterExhausted: name = "COUNTER_EXHAUSTED"
        }
        return "SCREEN_WORKROOM_DIRECT_" + name
    }
}

public enum ScreenWorkroomDirect {
    public static let version: Int64 = 1
    /// The listener's only path. The origin in a statement never includes it.
    public static let wsPath = "/screen-workroom/v1"

    /// Domain labels. Each one is the first length-prefixed field of what it labels.
    public enum Label {
        public static let host = "AgentsToZ Workroom direct host v1"
        public static let authority = "AgentsToZ Workroom direct authority v1"
        public static let channel = "AgentsToZ Workroom direct channel v1"
        public static let transcript = "AgentsToZ Workroom direct transcript v1"
        public static let hostId = "AgentsToZ Workroom direct host id v1"
        /// Cross-device approval (2026-12-17): the one Face ID signature that binds a possession key to this registration.
        public static let peerEnroll = "AgentsToZ Workroom direct peer enroll v1"
        /// What the possession key (no biometrics) signs to open on another device's approval.
        public static let peerAuthority = "AgentsToZ Workroom direct peer authority v1"
        /// The id of one open attempt the approver's challenge names.
        public static let peerOpenId = "AgentsToZ Workroom direct peer open id v1"
    }

    public enum Limits {
        /// A host statement lives at most this long (`expiresAt - issuedAt`).
        public static let statementLifetimeMs: Int64 = 60_000
        /// How far this phone's clock may sit from the Mac's. The nonce, not the clock, makes a statement fresh.
        public static let phoneClockSkewMs: Int64 = 30_000
        /// A pairing handed out by `authorized` is claimable this long, once.
        public static let pairingTtlMs: Int64 = 120_000
        /// Owner decision 4: idle 60 minutes, at most 12 hours, Face ID again after a relaunch or 10 minutes in the background.
        public static let sessionIdleMs: Int64 = 3_600_000
        public static let sessionAbsoluteMs: Int64 = 43_200_000
        public static let backgroundReauthMs: Int64 = 600_000
        /// The Mac closes a connection that is not authorized this long after admitting it (1008). The same number as
        /// `SCREEN_WORKROOM_DIRECT_LIMITS.preauthTtlMs`; the phone signs well inside it (`ScreenWorkroomBridge.Approval`).
        public static let preauthTtlMs: Int64 = 45_000
        /// The last counter a direction may use; the channel ends instead of wrapping.
        public static let maxFrameCounter: UInt64 = 0xffff_ffff
        public static let maxPlaintextBytes = 2 * 1024 * 1024
        /// A plaintext handshake message (hello, challenge, unavailable) as text.
        public static let maxHandshakeTextBytes = 4096
        /// The largest integer JSON and the Mac read exactly (2^53 - 1).
        static let maxSafeInteger: Int64 = 9_007_199_254_740_991
    }

    public enum Mode: String, Sendable, CaseIterable { case new, rebind }

    /// The Mac's authenticated answer to `precheck`, in the order a person should hear them. `held` opens read-only.
    public enum PrecheckReason: String, Sendable, CaseIterable {
        case notRegistered = "not-registered", notEnabled = "not-enabled", screenOff = "screen-off", screenWaiting = "screen-waiting"
        case screenStarting = "screen-starting", screenNotRunning = "screen-not-running", safetyNotReady = "safety-not-ready"
        case held, screenOutdated = "screen-outdated", busy
    }

    /// Why `authorize` or `resume` was refused: a precheck refusal found again, a bad authority, or no such live session.
    public enum RefusalReason: String, Sendable, CaseIterable {
        case notRegistered = "not-registered", notEnabled = "not-enabled", screenOff = "screen-off", screenWaiting = "screen-waiting"
        case screenStarting = "screen-starting", screenNotRunning = "screen-not-running", safetyNotReady = "safety-not-ready"
        case screenOutdated = "screen-outdated", busy, authorityInvalid = "authority-invalid", sessionUnknown = "session-unknown"
        /// Cross-device approval only (2026-12-17): answers to a `peer.*` request, which an older phone never sends.
        case peerNotEnrolled = "peer-not-enrolled", peerUnavailable = "peer-unavailable", peerExpired = "peer-expired"
    }

    /// Why the Mac ended a session; sent sealed just before it closes with 1008 (`replaced` too: the old session is over).
    public enum EndedReason: String, Sendable, CaseIterable {
        case epochChanged = "epoch-changed", notRegistered = "not-registered", notEnabled = "not-enabled", idleExpired = "idle-expired"
        case absoluteExpired = "absolute-expired", endedAtMac = "ended-at-mac", replaced
    }

    /// Plaintext and unauthenticated: a hint only, never shown as the Mac's word.
    public enum UnavailableReason: String, Sendable, CaseIterable {
        case screenOutdated = "screen-outdated", screenNotRunning = "screen-not-running", busy
    }

    /// Close codes: a dropped socket is not a revocation. Anything but 1008 and 1012 keeps the session for a resume.
    /// 1012 is a sidecar restart that could not keep its sessions: the session is gone and the next connection asks Face ID
    /// once. 4012 is a sidecar restart that stored its sessions: the session is kept, and the next request resumes it with
    /// the in-memory resume token on the restarted Mac (no Face ID while the session's own limits hold).
    public enum Close {
        public static let normal = 1000, goingAway = 1001, ended = 1008, restart = 1012, restartKept = 4012
    }
    public enum CloseMeaning: Sendable, Equatable { case keep, end, restart }
    public static func closeMeaning(_ code: Int) -> CloseMeaning {
        if code == Close.ended { return .end }
        if code == Close.restart { return .restart }
        if code == Close.restartKept { return .keep }
        return .keep
    }
    /// What the phone does with its session after a connection closes: a sealed `ended` it received decides (the session is
    /// over, whatever close code follows); without one, the close code does.
    public static func sessionFate(ended: EndedReason?, closeCode: Int) -> CloseMeaning {
        ended != nil ? .end : closeMeaning(closeCode)
    }

    // MARK: encodings

    public static func base64URLEncode(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// Canonical unpadded base64url only: a padded, re-alphabeted or non-canonical spelling of the same bytes is refused.
    public static func base64URLDecode(_ value: String) -> Data? {
        guard !value.isEmpty, value.utf8.count % 4 != 1, value.utf8.count <= 4 * Limits.maxPlaintextBytes,
              value.utf8.allSatisfy({ isAlphanumeric($0) || $0 == 45 || $0 == 95 }) else { return nil }
        var text = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while text.utf8.count % 4 != 0 { text += "=" }
        guard let data = Data(base64Encoded: text), base64URLEncode(data) == value else { return nil }
        return data
    }

    /// A 4-byte big-endian length before every field, the label included (the same shape as Screen's `LengthPrefixed`).
    public static func lengthPrefixed(_ fields: [Data]) -> Data {
        var out = Data()
        for field in fields {
            out.append(contentsOf: withUnsafeBytes(of: UInt32(field.count).bigEndian, Array.init))
            out.append(field)
        }
        return out
    }

    /// Compares length and every byte whatever the first difference is. Use for tokens and MACs.
    public static func constantTimeEqual(_ first: Data, _ second: Data) -> Bool {
        let a = [UInt8](first), b = [UInt8](second)
        var difference = UInt64(a.count ^ b.count)
        for index in 0..<max(a.count, b.count) {
            difference |= UInt64((index < a.count ? a[index] : 0) ^ (index < b.count ? b[index] : 0))
        }
        return difference == 0
    }

    /// Phase 1: `ws://<private IPv4>:<1024-65535>`, nothing else (no path, no name, no IPv6, no TLS scheme).
    public static func parseOrigin(_ value: String) -> String? {
        guard value.hasPrefix("ws://") else { return nil }
        let rest = value.dropFirst(5)
        guard let colon = rest.lastIndex(of: ":") else { return nil }
        let host = String(rest[..<colon]), port = String(rest[rest.index(after: colon)...])
        guard (7...15).contains(host.utf8.count), host.utf8.allSatisfy({ isDigit($0) || $0 == 46 }), isPrivateIPv4(host),
              (4...5).contains(port.utf8.count), port.utf8.allSatisfy(isDigit), port.utf8.first != 48,
              let number = Int(port), (1024...65_535).contains(number) else { return nil }
        return value
    }

    public static func origin(address: String, port: Int) -> String? { parseOrigin("ws://\(address):\(port)") }

    static func isPrivateIPv4(_ value: String) -> Bool {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        var octets: [Int] = []
        for part in parts {
            guard (1...3).contains(part.utf8.count), part.utf8.allSatisfy(isDigit), part == "0" || part.utf8.first != 48,
                  let octet = Int(part), octet <= 255 else { return false }
            octets.append(octet)
        }
        return octets[0] == 10 || (octets[0] == 172 && (16...31).contains(octets[1])) || (octets[0] == 192 && octets[1] == 168)
    }

    // MARK: identities and signed strings

    /// `ScreenControlIdentity.fingerprint` as lowercase hex: SHA-256 of the 65-byte X9.63 point. Nil for anything that is not a
    /// valid P-256 point, so a malformed key can never match a registered row.
    public static func deviceFingerprint(x963: Data) -> String? {
        guard isPointShape(x963), (try? P256.Signing.PublicKey(x963Representation: x963)) != nil else { return nil }
        return hex(Data(SHA256.hash(data: x963)))
    }

    /// The relay `hostId` of the Mac's Screen-registered Workroom, fixed by its Screen identity: the first 16 bytes of
    /// SHA-256(LP(host id label, macFp)), shaped as a version 8 RFC 4122 UUID. Nil when the fingerprint is not 64 lowercase hex.
    public static func hostId(macFingerprint: String) -> String? {
        guard let fp = fingerprintBytes(macFingerprint) else { return nil }
        var id = [UInt8](SHA256.hash(data: lengthPrefixed([Data(Label.hostId.utf8), fp])).prefix(16))
        id[6] = (id[6] & 0x0f) | 0x80
        id[8] = (id[8] & 0x3f) | 0x80
        let text = hex(Data(id))
        let at = { (from: Int, to: Int) in String(text.dropFirst(from).prefix(to - from)) }
        return [at(0, 8), at(8, 12), at(12, 16), at(16, 20), at(20, 32)].joined(separator: "-")
    }

    /// What the Mac's Screen identity signs:
    /// LP(host label, clientEph, nonce, hostEph, utf8(hostId), SHA-256(hostKey), utf8(origin), u64be(issuedAt), u64be(expiresAt)).
    public static func hostStatementBytes(hello: ScreenWorkroomHello, challenge: ScreenWorkroomChallenge) throws -> Data {
        try check(hello)
        try check(challenge)
        return lengthPrefixed([Data(Label.host.utf8), hello.clientEph, hello.nonce, challenge.hostEph, Data(challenge.hostId.utf8),
                               Data(SHA256.hash(data: challenge.hostKey)), Data(challenge.origin.utf8), u64(challenge.issuedAt),
                               u64(challenge.expiresAt)])
    }

    /// Everything the phone saw before Face ID, hashed: SHA-256(LP(transcript label, screenFp, clientEph, nonce, hostEph,
    /// utf8(hostId), hostKey, utf8(origin), u64be(issuedAt), u64be(expiresAt), sig)). The channel keys and the authority are bound to it.
    public static func transcriptHash(hello: ScreenWorkroomHello, challenge: ScreenWorkroomChallenge) throws -> Data {
        try check(hello)
        try check(challenge)
        guard let fp = fingerprintBytes(hello.screenFp) else { throw ScreenWorkroomDirectError.malformed }
        return Data(SHA256.hash(data: lengthPrefixed([
            Data(Label.transcript.utf8), fp, hello.clientEph, hello.nonce, challenge.hostEph, Data(challenge.hostId.utf8),
            challenge.hostKey, Data(challenge.origin.utf8), u64(challenge.issuedAt), u64(challenge.expiresAt), challenge.sig,
        ])))
    }

    /// What this phone's Face ID key signs: LP(authority label, screenFp, transcriptHash, utf8(hostId), SHA-256(hostKey),
    /// SHA-256(controllerKey), utf8(mode), utf8(sessionId or "")). A new session has no id; a rebind names one.
    public static func authorityBytes(screenFp: String, transcriptHash: Data, hostId: String, hostKey: Data, controllerKey: Data,
                                      mode: Mode, sessionId: String?) throws -> Data {
        guard let fp = fingerprintBytes(screenFp), transcriptHash.count == 32, isUUID(hostId), isPointShape(hostKey),
              isPointShape(controllerKey), modeMatches(mode, sessionId) else { throw ScreenWorkroomDirectError.malformed }
        return lengthPrefixed([Data(Label.authority.utf8), fp, Data(transcriptHash), Data(hostId.utf8),
                               Data(SHA256.hash(data: hostKey)), Data(SHA256.hash(data: controllerKey)), Data(mode.rawValue.utf8),
                               Data((sessionId ?? "").utf8)])
    }

    /// Cross-device approval (2026-12-17). What the Face ID device key signs, once, to bind `possessionKey` to this phone's
    /// Screen registration: LP(peer enroll label, screenFp, transcriptHash, utf8(hostId), SHA-256(hostKey), deviceFp,
    /// SHA-256(possessionKey)).
    public static func peerEnrollBytes(screenFp: String, transcriptHash: Data, hostId: String, hostKey: Data, deviceFp: String,
                                       possessionKey: Data) throws -> Data {
        guard let fp = fingerprintBytes(screenFp), let device = fingerprintBytes(deviceFp), transcriptHash.count == 32, isUUID(hostId),
              isPointShape(hostKey), isPointShape(possessionKey) else { throw ScreenWorkroomDirectError.malformed }
        return lengthPrefixed([Data(Label.peerEnroll.utf8), fp, Data(transcriptHash), Data(hostId.utf8),
                               Data(SHA256.hash(data: hostKey)), device, Data(SHA256.hash(data: possessionKey))])
    }

    /// What the possession key (no biometrics) signs to open on a designated device's approval: LP(peer authority label,
    /// screenFp, transcriptHash, utf8(hostId), SHA-256(hostKey), deviceFp, SHA-256(possessionKey), SHA-256(controllerKey),
    /// utf8(mode), utf8(sessionId or "")). It proves this registered phone asks; the approver's Face ID proves a person agreed.
    public static func peerAuthorityBytes(screenFp: String, transcriptHash: Data, hostId: String, hostKey: Data, deviceFp: String,
                                          possessionKey: Data, controllerKey: Data, mode: Mode, sessionId: String?) throws -> Data {
        guard let fp = fingerprintBytes(screenFp), let device = fingerprintBytes(deviceFp), transcriptHash.count == 32, isUUID(hostId),
              isPointShape(hostKey), isPointShape(possessionKey), isPointShape(controllerKey), modeMatches(mode, sessionId)
        else { throw ScreenWorkroomDirectError.malformed }
        return lengthPrefixed([Data(Label.peerAuthority.utf8), fp, Data(transcriptHash), Data(hostId.utf8),
                               Data(SHA256.hash(data: hostKey)), device, Data(SHA256.hash(data: possessionKey)),
                               Data(SHA256.hash(data: controllerKey)), Data(mode.rawValue.utf8), Data((sessionId ?? "").utf8)])
    }

    /// The open id the Mac puts in the approver's challenge (UUID v8 shape): SHA-256(LP(peer open id label, utf8(hostId),
    /// utf8(runId), transcriptHash, utf8(mode), utf8(sessionId or ""))). The phone never sends it; checks only.
    public static func peerOpenId(hostId: String, runId: String, transcriptHash: Data, mode: Mode, sessionId: String?) throws -> String {
        guard isUUID(hostId), isUUID(runId), transcriptHash.count == 32, modeMatches(mode, sessionId) else { throw ScreenWorkroomDirectError.malformed }
        var id = [UInt8](SHA256.hash(data: lengthPrefixed([Data(Label.peerOpenId.utf8), Data(hostId.utf8), Data(runId.utf8),
                                                             Data(transcriptHash), Data(mode.rawValue.utf8), Data((sessionId ?? "").utf8)])).prefix(16))
        id[6] = (id[6] & 0x0f) | 0x80
        id[8] = (id[8] & 0x3f) | 0x80
        let text = hex(Data(id))
        let at = { (from: Int, to: Int) in String(text.dropFirst(from).prefix(to - from)) }
        return [at(0, 8), at(8, 12), at(12, 16), at(16, 20), at(20, 32)].joined(separator: "-")
    }

    /// ECDSA P-256 / SHA-256 over `data`; the signature is the 64-byte raw r‖s.
    public static func verify(signature: Data, publicKeyX963: Data, data: Data) -> Bool {
        guard signature.count == 64, isPointShape(publicKeyX963),
              let key = try? P256.Signing.PublicKey(x963Representation: publicKeyX963),
              let parsed = try? P256.Signing.ECDSASignature(rawRepresentation: signature) else { return false }
        return key.isValidSignature(parsed, for: data)
    }

    /// The phone's check before Face ID: the key is the Mac it registered (from its own Screen record, never the network), the
    /// hostId is that Mac's, the statement names the address it dialed, is current, and is signed by that Mac over this
    /// connection's nonce and ephemerals. Returns the transcript hash the channel keys and the authority are bound to.
    public static func verifyChallenge(hello: ScreenWorkroomHello, challenge: ScreenWorkroomChallenge, macPublicKeyX963: Data,
                                       dialedOrigin: String, now: Date) throws -> Data {
        try check(hello)
        try check(challenge)
        guard deviceFingerprint(x963: macPublicKeyX963) == hello.screenFp else { throw ScreenWorkroomDirectError.macMismatch }
        guard let dialed = parseOrigin(dialedOrigin) else { throw ScreenWorkroomDirectError.malformed }
        guard challenge.origin == dialed else { throw ScreenWorkroomDirectError.originMismatch }
        guard challenge.hostId == hostId(macFingerprint: hello.screenFp) else { throw ScreenWorkroomDirectError.hostIdMismatch }
        let nowMs = now.timeIntervalSince1970 * 1000, skew = Limits.phoneClockSkewMs
        guard nowMs >= Double(challenge.issuedAt - skew), nowMs <= Double(challenge.expiresAt + skew) else {
            throw ScreenWorkroomDirectError.statementTime
        }
        guard verify(signature: challenge.sig, publicKeyX963: macPublicKeyX963,
                     data: try hostStatementBytes(hello: hello, challenge: challenge)) else { throw ScreenWorkroomDirectError.signature }
        return try transcriptHash(hello: hello, challenge: challenge)
    }

    // MARK: key agreement

    /// X25519(own private, peer public) → HKDF-SHA256(salt = the hello nonce, info = LP(channel label, transcriptHash), 64 bytes):
    /// the first 32 bytes key phone→Mac, the last 32 Mac→phone. An all-zero shared secret (a small-order point) is refused.
    public static func channelKeys(privateKey: Curve25519.KeyAgreement.PrivateKey, peerPublicKey: Data, nonce: Data,
                                   transcriptHash: Data) throws -> ScreenWorkroomChannelKeys {
        guard peerPublicKey.count == 32, nonce.count == 32, transcriptHash.count == 32 else { throw ScreenWorkroomDirectError.malformed }
        let secret: SharedSecret
        do {
            secret = try privateKey.sharedSecretFromKeyAgreement(with: Curve25519.KeyAgreement.PublicKey(rawRepresentation: peerPublicKey))
        } catch {
            throw ScreenWorkroomDirectError.keyAgreement
        }
        guard !secret.withUnsafeBytes({ $0.allSatisfy { $0 == 0 } }) else { throw ScreenWorkroomDirectError.keyAgreement }
        let okm = secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: nonce,
                                                 sharedInfo: lengthPrefixed([Data(Label.channel.utf8), Data(transcriptHash)]),
                                                 outputByteCount: 64)
        return okm.withUnsafeBytes { bytes in
            ScreenWorkroomChannelKeys(phoneToMac: SymmetricKey(data: UnsafeRawBufferPointer(rebasing: bytes[0..<32])),
                                      macToPhone: SymmetricKey(data: UnsafeRawBufferPointer(rebasing: bytes[32..<64])))
        }
    }

    /// A fresh random value (a hello nonce) from CryptoKit's generator.
    public static func randomBytes(_ count: Int) -> Data {
        SymmetricKey(size: SymmetricKeySize(bitCount: count * 8)).withUnsafeBytes { Data($0) }
    }

    // MARK: Bonjour (a hint only: the signed challenge proves which Mac answered)

    public static let bonjourServiceType = "_atzworkroom._tcp"
    public static let bonjourDomain = "local."
    public static let bonjourMaxAddresses = 4

    /// `az-wr-` + the first 12 hex of the Mac fingerprint.
    public static func bonjourInstanceName(macFingerprint: String) -> String? {
        fingerprintBytes(macFingerprint) == nil ? nil : "az-wr-" + macFingerprint.prefix(12)
    }

    public struct BonjourTXT: Sendable, Equatable {
        public let addresses: [String]
        public let port: Int
    }

    /// Exactly `{v: "1", a: "<private IPv4>[,…up to 4, no repeats]", p: "<1024-65535>"}`.
    public static func parseBonjourTXT(_ txt: [String: String]) -> BonjourTXT? {
        guard Set(txt.keys) == ["v", "a", "p"], txt["v"] == "1", let a = txt["a"], let p = txt["p"],
              (4...5).contains(p.utf8.count), p.utf8.allSatisfy(isDigit), p.utf8.first != 48, let port = Int(p) else { return nil }
        let addresses = a.split(separator: ",", omittingEmptySubsequences: false).map(String.init)
        guard (1...bonjourMaxAddresses).contains(addresses.count), Set(addresses).count == addresses.count,
              addresses.allSatisfy({ origin(address: $0, port: port) != nil }) else { return nil }
        return BonjourTXT(addresses: addresses, port: port)
    }

    // MARK: shared field rules

    static func isDigit(_ byte: UInt8) -> Bool { (48...57).contains(byte) }
    static func isLowerHex(_ byte: UInt8) -> Bool { isDigit(byte) || (97...102).contains(byte) }
    static func isAlphanumeric(_ byte: UInt8) -> Bool { isDigit(byte) || (65...90).contains(byte) || (97...122).contains(byte) }

    static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    static func fingerprintBytes(_ value: String) -> Data? {
        let bytes = Array(value.utf8)
        guard bytes.count == 64, bytes.allSatisfy(isLowerHex) else { return nil }
        var out = Data(capacity: 32)
        for index in stride(from: 0, to: 64, by: 2) {
            guard let byte = UInt8(String(decoding: bytes[index..<index + 2], as: UTF8.self), radix: 16) else { return nil }
            out.append(byte)
        }
        return out
    }

    static func isUUID(_ value: String) -> Bool {
        let bytes = Array(value.utf8)
        guard bytes.count == 36 else { return false }
        for (index, byte) in bytes.enumerated() {
            switch index {
            case 8, 13, 18, 23: if byte != 45 { return false }
            case 14: if !(49...56).contains(byte) { return false }
            case 19: if ![56, 57, 97, 98].contains(byte) { return false }
            default: if !isLowerHex(byte) { return false }
            }
        }
        return true
    }

    /// The relay's opaque id (`pairingId`): `[A-Za-z0-9][A-Za-z0-9._:-]{15,127}`.
    static func isRelayId(_ value: String) -> Bool {
        let bytes = Array(value.utf8)
        guard (16...128).contains(bytes.count), isAlphanumeric(bytes[0]) else { return false }
        return bytes.dropFirst().allSatisfy { isAlphanumeric($0) || [46, 95, 58, 45].contains($0) }
    }

    /// An uncompressed P-256 point's shape. `deviceFingerprint` also proves it is on the curve.
    static func isPointShape(_ value: Data) -> Bool { value.count == 65 && value.first == 0x04 }

    static func modeMatches(_ mode: Mode, _ sessionId: String?) -> Bool {
        switch mode {
        case .new: return sessionId == nil
        case .rebind: return sessionId.map(isUUID) ?? false
        }
    }

    static func u64(_ value: Int64) -> Data { withUnsafeBytes(of: UInt64(value).bigEndian) { Data($0) } }

    static func validTimes(_ issuedAt: Int64, _ expiresAt: Int64) -> Bool {
        (0...Limits.maxSafeInteger).contains(issuedAt) && (0...Limits.maxSafeInteger).contains(expiresAt) && expiresAt > issuedAt
            && expiresAt - issuedAt <= Limits.statementLifetimeMs
    }

    static func check(_ hello: ScreenWorkroomHello) throws {
        guard fingerprintBytes(hello.screenFp) != nil, hello.clientEph.count == 32, hello.nonce.count == 32 else {
            throw ScreenWorkroomDirectError.malformed
        }
    }

    static func check(_ challenge: ScreenWorkroomChallenge) throws {
        guard challenge.hostEph.count == 32, isUUID(challenge.hostId), isPointShape(challenge.hostKey),
              parseOrigin(challenge.origin) != nil, validTimes(challenge.issuedAt, challenge.expiresAt), challenge.sig.count == 64 else {
            throw ScreenWorkroomDirectError.malformed
        }
    }

    /// A canonical UTC ISO time as the Mac's `Date.toISOString()` writes it (`2026-12-07T00:02:00.000Z`), in epoch milliseconds.
    static func isoMilliseconds(_ value: String) -> Int64? {
        let b = Array(value.utf8)
        guard b.count == 24, b[4] == 45, b[7] == 45, b[10] == 84, b[13] == 58, b[16] == 58, b[19] == 46, b[23] == 90 else { return nil }
        func number(_ range: Range<Int>) -> Int64? {
            guard b[range].allSatisfy(isDigit) else { return nil }
            return b[range].reduce(0) { $0 * 10 + Int64($1 - 48) }
        }
        guard let year = number(0..<4), let month = number(5..<7), let day = number(8..<10), let hour = number(11..<13),
              let minute = number(14..<16), let second = number(17..<19), let milli = number(20..<23),
              (1...12).contains(month), hour < 24, minute < 60, second < 60 else { return nil }
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
        let days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][Int(month - 1)]
        guard (1...Int64(days)).contains(day) else { return nil }
        // Days from 1970-01-01 (Howard Hinnant's days_from_civil).
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let doy = (153 * ((month + 9) % 12) + 2) / 5 + day - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        let epochDays = era * 146_097 + doe - 719_468
        return ((epochDays * 24 + hour) * 60 + minute) * 60_000 + second * 1000 + milli
    }
}

// MARK: strict JSON

/// Reads one JSON object with exactly the given keys. Bools are JSON `true`/`false` only, integers are integral JSON numbers
/// only (a bool, a fraction or an out-of-range value is refused), and strings are strings.
struct ScreenWorkroomWireObject {
    typealias D = ScreenWorkroomDirect
    let raw: [String: Any]

    init(_ data: Data, keys: Set<String>) throws {
        guard data.count <= D.Limits.maxPlaintextBytes,
              let object = try? JSONSerialization.jsonObject(with: data) else { throw ScreenWorkroomDirectError.malformed }
        try self.init(value: object, keys: keys)
    }

    init(value: Any?, keys: Set<String>) throws {
        guard let object = value as? [String: Any], Set(object.keys) == keys else { throw ScreenWorkroomDirectError.malformed }
        raw = object
    }

    static func object(_ data: Data) throws -> [String: Any] {
        guard data.count <= D.Limits.maxPlaintextBytes, let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { throw ScreenWorkroomDirectError.malformed }
        return object
    }

    static func isBool(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber else { return false }
        return CFGetTypeID(number) == CFBooleanGetTypeID()
    }

    func isNull(_ key: String) -> Bool { raw[key] is NSNull }

    func string(_ key: String) throws -> String {
        guard let value = raw[key] as? String else { throw ScreenWorkroomDirectError.malformed }
        return value
    }

    func literal(_ key: String, _ expected: String) throws {
        guard try string(key) == expected else { throw ScreenWorkroomDirectError.malformed }
    }

    func bool(_ key: String) throws -> Bool {
        guard Self.isBool(raw[key]), let number = raw[key] as? NSNumber else { throw ScreenWorkroomDirectError.malformed }
        return number.boolValue
    }

    func integer(_ key: String, _ range: ClosedRange<Int64>) throws -> Int64 {
        guard let number = raw[key] as? NSNumber, !Self.isBool(number), !CFNumberIsFloatType(number) else {
            throw ScreenWorkroomDirectError.malformed
        }
        let value = number.int64Value
        guard number.stringValue == String(value), range.contains(value) else { throw ScreenWorkroomDirectError.malformed }
        return value
    }

    func version() throws {
        guard try integer("v", 0...D.Limits.maxSafeInteger) == D.version else { throw ScreenWorkroomDirectError.malformed }
    }

    func fingerprint(_ key: String) throws -> String {
        let value = try string(key)
        guard D.fingerprintBytes(value) != nil else { throw ScreenWorkroomDirectError.malformed }
        return value
    }

    func uuid(_ key: String) throws -> String {
        let value = try string(key)
        guard D.isUUID(value) else { throw ScreenWorkroomDirectError.malformed }
        return value
    }

    /// Canonical unpadded base64url of exactly `length` bytes.
    func bytes(_ key: String, _ length: Int) throws -> Data {
        let value = try string(key)
        guard value.utf8.count == (4 * length + 2) / 3, let data = D.base64URLDecode(value), data.count == length else {
            throw ScreenWorkroomDirectError.malformed
        }
        return data
    }

    func point(_ key: String) throws -> Data {
        let value = try bytes(key, 65)
        guard D.isPointShape(value) else { throw ScreenWorkroomDirectError.malformed }
        return value
    }

    func origin(_ key: String) throws -> String {
        guard let value = D.parseOrigin(try string(key)) else { throw ScreenWorkroomDirectError.malformed }
        return value
    }

    func oneOf<E: RawRepresentable>(_ key: String, _: E.Type) throws -> E where E.RawValue == String {
        guard let value = E(rawValue: try string(key)) else { throw ScreenWorkroomDirectError.malformed }
        return value
    }

    func nested(_ key: String, keys: Set<String>) throws -> ScreenWorkroomWireObject {
        try ScreenWorkroomWireObject(value: raw[key], keys: keys)
    }
}

/// JSON text in the canonical key order (the order of the vectors), as the Mac's `JSON.stringify` writes it.
struct ScreenWorkroomJSONText {
    private var text = "{"

    static func quote(_ value: String) -> String {
        var out = "\""
        for scalar in value.unicodeScalars {
            switch scalar {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\u{08}": out += "\\b"
            case "\u{0C}": out += "\\f"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            default:
                if scalar.value < 0x20 { out += String(format: "\\u%04x", scalar.value) } else { out.unicodeScalars.append(scalar) }
            }
        }
        return out + "\""
    }

    private mutating func key(_ key: String) {
        if text.count > 1 { text += "," }
        text += Self.quote(key) + ":"
    }

    mutating func string(_ name: String, _ value: String) { key(name); text += Self.quote(value) }
    mutating func optionalString(_ name: String, _ value: String?) { key(name); text += value.map(Self.quote) ?? "null" }
    mutating func integer(_ name: String, _ value: Int64) { key(name); text += String(value) }
    mutating func bool(_ name: String, _ value: Bool) { key(name); text += value ? "true" : "false" }
    mutating func raw(_ name: String, _ json: String) { key(name); text += json }

    var finished: String { text + "}" }
    var data: Data { Data(finished.utf8) }
}

// MARK: messages

/// Plaintext, phone → Mac: which Mac this phone registered with, a fresh X25519 key and nonce.
public struct ScreenWorkroomHello: Sendable, Equatable {
    public static let kind = "screen-workroom.hello"
    public let screenFp: String
    public let clientEph: Data
    public let nonce: Data

    public init(screenFp: String, clientEph: Data, nonce: Data) {
        self.screenFp = screenFp; self.clientEph = clientEph; self.nonce = nonce
    }

    /// A hello for one connection: the ephemeral is used once, the nonce is fresh.
    public static func fresh(screenFp: String, clientEphemeral: Curve25519.KeyAgreement.PublicKey) -> ScreenWorkroomHello {
        ScreenWorkroomHello(screenFp: screenFp, clientEph: clientEphemeral.rawRepresentation, nonce: ScreenWorkroomDirect.randomBytes(32))
    }

    public static func parse(_ data: Data) throws -> ScreenWorkroomHello {
        guard data.count <= ScreenWorkroomDirect.Limits.maxHandshakeTextBytes else { throw ScreenWorkroomDirectError.malformed }
        let raw = try ScreenWorkroomWireObject(data, keys: ["type", "v", "screenFp", "clientEph", "nonce"])
        try raw.literal("type", kind)
        try raw.version()
        return ScreenWorkroomHello(screenFp: try raw.fingerprint("screenFp"), clientEph: try raw.bytes("clientEph", 32),
                                   nonce: try raw.bytes("nonce", 32))
    }

    public func json() -> Data {
        var json = ScreenWorkroomJSONText()
        json.string("type", Self.kind); json.integer("v", ScreenWorkroomDirect.version); json.string("screenFp", screenFp)
        json.string("clientEph", ScreenWorkroomDirect.base64URLEncode(clientEph)); json.string("nonce", ScreenWorkroomDirect.base64URLEncode(nonce))
        return json.data
    }
}

/// Plaintext, Mac → phone: the Mac's signed host statement for this connection.
public struct ScreenWorkroomChallenge: Sendable, Equatable {
    public static let kind = "screen-workroom.challenge"
    public let hostEph: Data
    public let hostId: String
    /// The memory-only relay host key, X9.63.
    public let hostKey: Data
    public let origin: String
    public let issuedAt: Int64
    public let expiresAt: Int64
    /// The Screen identity's raw r‖s signature over the host statement.
    public let sig: Data

    public static func parse(_ data: Data) throws -> ScreenWorkroomChallenge {
        guard data.count <= ScreenWorkroomDirect.Limits.maxHandshakeTextBytes else { throw ScreenWorkroomDirectError.malformed }
        let raw = try ScreenWorkroomWireObject(data, keys: ["type", "v", "hostEph", "hostId", "hostKey", "origin", "issuedAt", "expiresAt", "sig"])
        try raw.literal("type", kind)
        try raw.version()
        let issuedAt = try raw.integer("issuedAt", 0...ScreenWorkroomDirect.Limits.maxSafeInteger)
        let expiresAt = try raw.integer("expiresAt", 0...ScreenWorkroomDirect.Limits.maxSafeInteger)
        guard ScreenWorkroomDirect.validTimes(issuedAt, expiresAt) else { throw ScreenWorkroomDirectError.malformed }
        return ScreenWorkroomChallenge(hostEph: try raw.bytes("hostEph", 32), hostId: try raw.uuid("hostId"), hostKey: try raw.point("hostKey"),
                                       origin: try raw.origin("origin"), issuedAt: issuedAt, expiresAt: expiresAt, sig: try raw.bytes("sig", 64))
    }

    public func json() -> Data {
        var json = ScreenWorkroomJSONText()
        json.string("type", Self.kind); json.integer("v", ScreenWorkroomDirect.version)
        json.string("hostEph", ScreenWorkroomDirect.base64URLEncode(hostEph)); json.string("hostId", hostId)
        json.string("hostKey", ScreenWorkroomDirect.base64URLEncode(hostKey)); json.string("origin", origin)
        json.integer("issuedAt", issuedAt); json.integer("expiresAt", expiresAt); json.string("sig", ScreenWorkroomDirect.base64URLEncode(sig))
        return json.data
    }
}

/// Plaintext, Mac → phone: the Mac could not make a statement. Unauthenticated — a hint, never shown as the Mac's word.
public struct ScreenWorkroomUnavailable: Sendable, Equatable {
    public static let kind = "screen-workroom.unavailable"
    public let reason: ScreenWorkroomDirect.UnavailableReason

    public static func parse(_ data: Data) throws -> ScreenWorkroomUnavailable {
        guard data.count <= ScreenWorkroomDirect.Limits.maxHandshakeTextBytes else { throw ScreenWorkroomDirectError.malformed }
        let raw = try ScreenWorkroomWireObject(data, keys: ["type", "v", "reason"])
        try raw.literal("type", kind)
        try raw.version()
        return ScreenWorkroomUnavailable(reason: try raw.oneOf("reason", ScreenWorkroomDirect.UnavailableReason.self))
    }
}

/// Sealed, phone → Mac: the registered row this phone will prove with Face ID.
public struct ScreenWorkroomPrecheck: Sendable, Equatable {
    public static let kind = "screen-workroom.precheck"
    public let deviceFp: String
    public init(deviceFp: String) { self.deviceFp = deviceFp }

    public func json() -> Data {
        var json = ScreenWorkroomJSONText()
        json.string("type", Self.kind); json.string("deviceFp", deviceFp)
        return json.data
    }
}

/// Sealed, Mac → phone. `ok` with `held` opens read-only; a refusal is never `held`.
public struct ScreenWorkroomPrecheckResult: Sendable, Equatable {
    public static let kind = "screen-workroom.precheck.result"
    public let ok: Bool
    public let reason: ScreenWorkroomDirect.PrecheckReason?

    public static func parse(_ data: Data) throws -> ScreenWorkroomPrecheckResult {
        try parse(ScreenWorkroomWireObject(data, keys: ["type", "ok", "reason"]))
    }

    static func parse(_ raw: ScreenWorkroomWireObject) throws -> ScreenWorkroomPrecheckResult {
        try raw.literal("type", kind)
        if try raw.bool("ok") {
            if raw.isNull("reason") { return ScreenWorkroomPrecheckResult(ok: true, reason: nil) }
            guard try raw.oneOf("reason", ScreenWorkroomDirect.PrecheckReason.self) == .held else { throw ScreenWorkroomDirectError.malformed }
            return ScreenWorkroomPrecheckResult(ok: true, reason: .held)
        }
        let reason = try raw.oneOf("reason", ScreenWorkroomDirect.PrecheckReason.self)
        guard reason != .held else { throw ScreenWorkroomDirectError.malformed }
        return ScreenWorkroomPrecheckResult(ok: false, reason: reason)
    }
}

/// Sealed, phone → Mac: the Face ID key, the portal's relay controller key, and the authority signature binding both to this
/// connection's transcript.
public struct ScreenWorkroomAuthorize: Sendable, Equatable {
    public static let kind = "screen-workroom.authorize"
    public let deviceKey: Data
    public let controllerKey: Data
    public let mode: ScreenWorkroomDirect.Mode
    public let sessionId: String?
    public let sig: Data

    public init(deviceKey: Data, controllerKey: Data, mode: ScreenWorkroomDirect.Mode, sessionId: String?, sig: Data) throws {
        guard ScreenWorkroomDirect.deviceFingerprint(x963: deviceKey) != nil, ScreenWorkroomDirect.deviceFingerprint(x963: controllerKey) != nil,
              ScreenWorkroomDirect.modeMatches(mode, sessionId), sig.count == 64 else { throw ScreenWorkroomDirectError.malformed }
        self.deviceKey = deviceKey; self.controllerKey = controllerKey; self.mode = mode; self.sessionId = sessionId; self.sig = sig
    }

    public func json() -> Data {
        var json = ScreenWorkroomJSONText()
        json.string("type", Self.kind); json.string("deviceKey", ScreenWorkroomDirect.base64URLEncode(deviceKey))
        json.string("controllerKey", ScreenWorkroomDirect.base64URLEncode(controllerKey)); json.string("mode", mode.rawValue)
        json.optionalString("sessionId", sessionId); json.string("sig", ScreenWorkroomDirect.base64URLEncode(sig))
        return json.data
    }
}

/// A relay pairing the portal's controller claims, within two minutes, once.
public struct ScreenWorkroomPairing: Sendable, Equatable {
    public let hostId: String
    public let pairingId: String
    public let pairingSecret: Data
    public let hostPublicKey: Data
    /// Canonical UTC ISO text, as the relay reads it.
    public let expiresAt: String

    /// What the bridge hands the page (`open`), base64url for bytes.
    public var fields: [String: String] {
        ["hostId": hostId, "pairingId": pairingId, "pairingSecret": ScreenWorkroomDirect.base64URLEncode(pairingSecret),
         "hostPublicKey": ScreenWorkroomDirect.base64URLEncode(hostPublicKey), "expiresAt": expiresAt]
    }

    static func parse(_ raw: ScreenWorkroomWireObject, now: Date?) throws -> ScreenWorkroomPairing {
        let pairingId = try raw.string("pairingId"), expiresAt = try raw.string("expiresAt")
        guard ScreenWorkroomDirect.isRelayId(pairingId), let expiresMs = ScreenWorkroomDirect.isoMilliseconds(expiresAt) else {
            throw ScreenWorkroomDirectError.malformed
        }
        if let now, Double(expiresMs) > now.timeIntervalSince1970 * 1000
            + Double(ScreenWorkroomDirect.Limits.pairingTtlMs + ScreenWorkroomDirect.Limits.phoneClockSkewMs) {
            throw ScreenWorkroomDirectError.malformed
        }
        return ScreenWorkroomPairing(hostId: try raw.uuid("hostId"), pairingId: pairingId, pairingSecret: try raw.bytes("pairingSecret", 32),
                                     hostPublicKey: try raw.point("hostPublicKey"), expiresAt: expiresAt)
    }
}

/// The session's limits as the Mac set them. `readOnly` is the held state.
public struct ScreenWorkroomPolicy: Sendable, Equatable {
    public let readOnly: Bool
    public let idleMs: Int64
    public let absoluteMs: Int64

    public init(readOnly: Bool, idleMs: Int64, absoluteMs: Int64) {
        self.readOnly = readOnly; self.idleMs = idleMs; self.absoluteMs = absoluteMs
    }

    static func parse(_ raw: ScreenWorkroomWireObject) throws -> ScreenWorkroomPolicy {
        ScreenWorkroomPolicy(readOnly: try raw.bool("readOnly"), idleMs: try raw.integer("idleMs", 1...ScreenWorkroomDirect.Limits.sessionIdleMs),
                             absoluteMs: try raw.integer("absoluteMs", 1...ScreenWorkroomDirect.Limits.sessionAbsoluteMs))
    }

    static let keys: Set<String> = ["readOnly", "idleMs", "absoluteMs"]
}

/// Sealed, Mac → phone. A new session carries its pairing and no session id; a rebind the reverse. The resume token stays in
/// native memory and is never handed to the page.
public struct ScreenWorkroomAuthorized: Sendable, Equatable {
    public static let kind = "screen-workroom.authorized"
    public let mode: ScreenWorkroomDirect.Mode
    public let pairing: ScreenWorkroomPairing?
    public let sessionId: String?
    public let resumeToken: Data
    public let policy: ScreenWorkroomPolicy

    /// `now`, when given, also refuses a pairing that would outlive the two-minute claim window.
    public static func parse(_ data: Data, now: Date? = nil) throws -> ScreenWorkroomAuthorized {
        try parse(ScreenWorkroomWireObject(data, keys: ["type", "mode", "pairing", "sessionId", "resumeToken", "policy"]), now: now)
    }

    static func parse(_ raw: ScreenWorkroomWireObject, now: Date?) throws -> ScreenWorkroomAuthorized {
        try raw.literal("type", kind)
        let resumeToken = try raw.bytes("resumeToken", 32)
        let policy = try ScreenWorkroomPolicy.parse(raw.nested("policy", keys: ScreenWorkroomPolicy.keys))
        switch try raw.oneOf("mode", ScreenWorkroomDirect.Mode.self) {
        case .new:
            guard raw.isNull("sessionId") else { throw ScreenWorkroomDirectError.malformed }
            let pairing = try ScreenWorkroomPairing.parse(raw.nested("pairing", keys: ["hostId", "pairingId", "pairingSecret", "hostPublicKey", "expiresAt"]), now: now)
            return ScreenWorkroomAuthorized(mode: .new, pairing: pairing, sessionId: nil, resumeToken: resumeToken, policy: policy)
        case .rebind:
            guard raw.isNull("pairing") else { throw ScreenWorkroomDirectError.malformed }
            return ScreenWorkroomAuthorized(mode: .rebind, pairing: nil, sessionId: try raw.uuid("sessionId"), resumeToken: resumeToken, policy: policy)
        }
    }
}

/// Sealed, phone → Mac: pick up a live session after a dropped socket, without Face ID while the background rule allows.
public struct ScreenWorkroomResume: Sendable, Equatable {
    public static let kind = "screen-workroom.resume"
    public let deviceFp: String
    public let sessionId: String
    public let resumeToken: Data

    public init(deviceFp: String, sessionId: String, resumeToken: Data) {
        self.deviceFp = deviceFp; self.sessionId = sessionId; self.resumeToken = resumeToken
    }

    public func json() -> Data {
        var json = ScreenWorkroomJSONText()
        json.string("type", Self.kind); json.string("deviceFp", deviceFp); json.string("sessionId", sessionId)
        json.string("resumeToken", ScreenWorkroomDirect.base64URLEncode(resumeToken))
        return json.data
    }
}

/// Sealed, Mac → phone: the session continues; the resume token is rotated.
public struct ScreenWorkroomResumed: Sendable, Equatable {
    public static let kind = "screen-workroom.resumed"
    public let sessionId: String
    public let resumeToken: Data
    public let policy: ScreenWorkroomPolicy

    public static func parse(_ data: Data) throws -> ScreenWorkroomResumed {
        try parse(ScreenWorkroomWireObject(data, keys: ["type", "sessionId", "resumeToken", "policy"]))
    }

    static func parse(_ raw: ScreenWorkroomWireObject) throws -> ScreenWorkroomResumed {
        try raw.literal("type", kind)
        return ScreenWorkroomResumed(sessionId: try raw.uuid("sessionId"), resumeToken: try raw.bytes("resumeToken", 32),
                                     policy: try ScreenWorkroomPolicy.parse(raw.nested("policy", keys: ScreenWorkroomPolicy.keys)))
    }
}

public struct ScreenWorkroomRefused: Sendable, Equatable {
    public static let kind = "screen-workroom.refused"
    public let reason: ScreenWorkroomDirect.RefusalReason

    public static func parse(_ data: Data) throws -> ScreenWorkroomRefused {
        try parse(ScreenWorkroomWireObject(data, keys: ["type", "reason"]))
    }

    static func parse(_ raw: ScreenWorkroomWireObject) throws -> ScreenWorkroomRefused {
        try raw.literal("type", kind)
        return ScreenWorkroomRefused(reason: try raw.oneOf("reason", ScreenWorkroomDirect.RefusalReason.self))
    }
}

public struct ScreenWorkroomEnded: Sendable, Equatable {
    public static let kind = "screen-workroom.ended"
    public let reason: ScreenWorkroomDirect.EndedReason

    public static func parse(_ data: Data) throws -> ScreenWorkroomEnded {
        try parse(ScreenWorkroomWireObject(data, keys: ["type", "reason"]))
    }

    static func parse(_ raw: ScreenWorkroomWireObject) throws -> ScreenWorkroomEnded {
        try raw.literal("type", kind)
        return ScreenWorkroomEnded(reason: try raw.oneOf("reason", ScreenWorkroomDirect.EndedReason.self))
    }
}

/// Sealed, phone → Mac: one relay RPC the page asked for through the bridge. The Mac checks `params` against the method.
public struct ScreenWorkroomRpcRequest: Sendable, Equatable {
    public static let kind = "screen-workroom.rpc"
    public static let methods: Set<String> = ["claim", "status", "send", "receive", "ack", "revoke"]
    public let id: Int64
    public let method: String
    /// The params object as JSON text (re-written, so it is always UTF-8 JSON of one object).
    public let paramsJSON: String

    public init(id: Int64, method: String, params: Data) throws {
        guard (1...ScreenWorkroomDirect.Limits.maxSafeInteger).contains(id), Self.methods.contains(method) else {
            throw ScreenWorkroomDirectError.malformed
        }
        let object = try ScreenWorkroomWireObject.object(params)
        guard let text = try? JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes]) else {
            throw ScreenWorkroomDirectError.malformed
        }
        self.id = id; self.method = method; self.paramsJSON = String(decoding: text, as: UTF8.self)
    }

    public func json() throws -> Data {
        var json = ScreenWorkroomJSONText()
        json.string("type", Self.kind); json.integer("id", id); json.string("method", method); json.raw("params", paramsJSON)
        let data = json.data
        guard data.count <= ScreenWorkroomDirect.Limits.maxPlaintextBytes else { throw ScreenWorkroomDirectError.frameTooLarge }
        return data
    }
}

/// Sealed, Mac → phone: one RPC's answer — a result for the page, or a relay-shaped error code and nothing else.
public struct ScreenWorkroomRpcResponse: Sendable, Equatable {
    public static let kind = "screen-workroom.rpc.result"
    public let id: Int64
    /// The result as JSON text (`null` included) when `ok`.
    public let resultJSON: Data?
    /// `REMOTE_CONTROL_*` or `RELAY_*` when not `ok`.
    public let errorCode: String?

    public static func parse(_ data: Data) throws -> ScreenWorkroomRpcResponse {
        try parse(value: ScreenWorkroomWireObject.object(data))
    }

    static func parse(value: [String: Any]) throws -> ScreenWorkroomRpcResponse {
        guard ScreenWorkroomWireObject.isBool(value["ok"]), let ok = (value["ok"] as? NSNumber)?.boolValue else {
            throw ScreenWorkroomDirectError.malformed
        }
        let raw = try ScreenWorkroomWireObject(value: value, keys: ["type", "id", "ok", ok ? "result" : "error"])
        try raw.literal("type", kind)
        let id = try raw.integer("id", 1...ScreenWorkroomDirect.Limits.maxSafeInteger)
        if ok {
            guard let result = raw.raw["result"],
                  let text = try? JSONSerialization.data(withJSONObject: result, options: [.fragmentsAllowed, .withoutEscapingSlashes]) else {
                throw ScreenWorkroomDirectError.malformed
            }
            return ScreenWorkroomRpcResponse(id: id, resultJSON: text, errorCode: nil)
        }
        let code = try raw.nested("error", keys: ["code"]).string("code")
        guard isErrorCode(code) else { throw ScreenWorkroomDirectError.malformed }
        return ScreenWorkroomRpcResponse(id: id, resultJSON: nil, errorCode: code)
    }

    /// `(REMOTE_CONTROL|RELAY)_[A-Z0-9_]{1,96}`, the codes the portal's relay client already understands.
    static func isErrorCode(_ value: String) -> Bool {
        for prefix in ["REMOTE_CONTROL_", "RELAY_"] where value.hasPrefix(prefix) {
            let rest = value.utf8.dropFirst(prefix.utf8.count)
            return (1...96).contains(rest.count) && rest.allSatisfy { (65...90).contains($0) || ScreenWorkroomDirect.isDigit($0) || $0 == 95 }
        }
        return false
    }
}

// MARK: cross-device approval (2026-12-17)

/// Sealed, phone → Mac, after an accepted precheck: can this Mac take another device's approval for this phone?
public struct ScreenWorkroomPeerQuery: Sendable, Equatable {
    public static let kind = "screen-workroom.peer.query"
    /// SHA-256 of this phone's possession key (lowercase hex), or nil when it has none for this Mac.
    public let possessionKeyHash: String?

    public init(possessionKeyHash: String?) throws {
        guard possessionKeyHash.map({ ScreenWorkroomDirect.fingerprintBytes($0) != nil }) ?? true else { throw ScreenWorkroomDirectError.malformed }
        self.possessionKeyHash = possessionKeyHash
    }

    public func json() -> Data {
        var json = ScreenWorkroomJSONText()
        json.string("type", Self.kind); json.optionalString("possessionKeyHash", possessionKeyHash)
        return json.data
    }
}

/// Sealed, Mac → phone (then 1000).
public struct ScreenWorkroomPeerInfo: Sendable, Equatable {
    public static let kind = "screen-workroom.peer.info"
    public let approvers: Bool
    public let enrolled: Bool

    static func parse(_ raw: ScreenWorkroomWireObject) throws -> ScreenWorkroomPeerInfo {
        try raw.literal("type", kind)
        return ScreenWorkroomPeerInfo(approvers: try raw.bool("approvers"), enrolled: try raw.bool("enrolled"))
    }
}

/// Sealed, phone → Mac: the Face ID device key's one signature over `peerEnrollBytes`.
public struct ScreenWorkroomPeerEnroll: Sendable, Equatable {
    public static let kind = "screen-workroom.peer.enroll"
    public let deviceKey: Data
    public let possessionKey: Data
    public let sig: Data

    public init(deviceKey: Data, possessionKey: Data, sig: Data) throws {
        guard ScreenWorkroomDirect.deviceFingerprint(x963: deviceKey) != nil, ScreenWorkroomDirect.deviceFingerprint(x963: possessionKey) != nil,
              deviceKey != possessionKey, sig.count == 64 else { throw ScreenWorkroomDirectError.malformed }
        self.deviceKey = deviceKey; self.possessionKey = possessionKey; self.sig = sig
    }

    public func json() -> Data {
        var json = ScreenWorkroomJSONText()
        json.string("type", Self.kind); json.string("deviceKey", ScreenWorkroomDirect.base64URLEncode(deviceKey))
        json.string("possessionKey", ScreenWorkroomDirect.base64URLEncode(possessionKey)); json.string("sig", ScreenWorkroomDirect.base64URLEncode(sig))
        return json.data
    }
}

/// Sealed, Mac → phone (then 1000).
public struct ScreenWorkroomPeerEnrolled: Sendable, Equatable {
    public static let kind = "screen-workroom.peer.enrolled"
    static func parse(_ raw: ScreenWorkroomWireObject) throws -> ScreenWorkroomPeerEnrolled {
        try raw.literal("type", kind)
        return ScreenWorkroomPeerEnrolled()
    }
}

/// Sealed, phone → Mac: open on a designated device's approval. `sig` is the possession key's over `peerAuthorityBytes`.
public struct ScreenWorkroomPeerAuthorize: Sendable, Equatable {
    public static let kind = "screen-workroom.peer.authorize"
    public let possessionKey: Data
    public let controllerKey: Data
    public let mode: ScreenWorkroomDirect.Mode
    public let sessionId: String?
    public let sig: Data

    public init(possessionKey: Data, controllerKey: Data, mode: ScreenWorkroomDirect.Mode, sessionId: String?, sig: Data) throws {
        guard ScreenWorkroomDirect.deviceFingerprint(x963: possessionKey) != nil, ScreenWorkroomDirect.deviceFingerprint(x963: controllerKey) != nil,
              ScreenWorkroomDirect.modeMatches(mode, sessionId), sig.count == 64 else { throw ScreenWorkroomDirectError.malformed }
        self.possessionKey = possessionKey; self.controllerKey = controllerKey; self.mode = mode; self.sessionId = sessionId; self.sig = sig
    }

    public func json() -> Data {
        var json = ScreenWorkroomJSONText()
        json.string("type", Self.kind); json.string("possessionKey", ScreenWorkroomDirect.base64URLEncode(possessionKey))
        json.string("controllerKey", ScreenWorkroomDirect.base64URLEncode(controllerKey)); json.string("mode", mode.rawValue)
        json.optionalString("sessionId", sessionId); json.string("sig", ScreenWorkroomDirect.base64URLEncode(sig))
        return json.data
    }
}

/// Sealed, Mac → phone: the open is out to `approvers` designated devices until `expiresAt`; `authorized` or `refused` follows.
public struct ScreenWorkroomPeerPending: Sendable, Equatable {
    public static let kind = "screen-workroom.peer.pending"
    public static let maxApprovers: Int64 = 8
    public let expiresAt: Int64
    public let approvers: Int64

    static func parse(_ raw: ScreenWorkroomWireObject) throws -> ScreenWorkroomPeerPending {
        try raw.literal("type", kind)
        return ScreenWorkroomPeerPending(expiresAt: try raw.integer("expiresAt", 1...ScreenWorkroomDirect.Limits.maxSafeInteger),
                                         approvers: try raw.integer("approvers", 1...maxApprovers))
    }
}

// MARK: the app workspace from a registered Mac (2026-12-17)

/// Sealed, phone → Mac, after an accepted precheck: the app workspace this Mac's phone-connection QR would name. No Face ID,
/// no secret: the answer is the QR's public values, and this channel is bound to the Mac's pinned Screen signature.
public struct ScreenWorkroomWorkspaceQuery: Sendable, Equatable {
    public static let kind = "screen-workroom.workspace.query"
    public init() {}

    public func json() -> Data {
        var json = ScreenWorkroomJSONText()
        json.string("type", Self.kind)
        return json.data
    }
}

/// Sealed, Mac → phone (then 1000). `workspace` is nil when the Mac has no public Supabase project set up. The values pass the
/// app's own `BundledPortalConfig` rules, and a JWT key must say `role: anon` (never service_role) — the Mac's guard, again here.
public struct ScreenWorkroomWorkspaceInfo: Sendable, Equatable {
    public static let kind = "screen-workroom.workspace.info"
    public let workspace: BundledPortalConfig?

    static func parse(_ raw: ScreenWorkroomWireObject) throws -> ScreenWorkroomWorkspaceInfo {
        try raw.literal("type", kind)
        if raw.isNull("workspace") { return ScreenWorkroomWorkspaceInfo(workspace: nil) }
        let fields = try ScreenWorkroomWireObject(value: raw.raw["workspace"], keys: ["portalOrigin", "supabaseUrl", "anonKey"])
        let key = try fields.string("anonKey")
        guard isPublicKey(key), let config = BundledPortalConfig(portalOrigin: try fields.string("portalOrigin"),
                                                                 supabaseUrl: try fields.string("supabaseUrl"), supabaseAnonKey: key) else {
            throw ScreenWorkroomDirectError.malformed
        }
        return ScreenWorkroomWorkspaceInfo(workspace: config)
    }

    /// `sb_publishable_…`, or a JWT whose header says HS256 and whose payload says `role: anon` (`isPublicSupabaseClientKey`):
    /// 20–1024 characters of the URL-safe alphabet (and the JWT's dots), the same rule as the TypeScript side and the Screen CLI.
    static func isPublicKey(_ key: String) -> Bool {
        let bytes = Array(key.utf8)
        let urlSafe = { (byte: UInt8) in (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte) || byte == 45 || byte == 95 }
        guard (20...1024).contains(bytes.count) else { return false }
        if key.hasPrefix("sb_publishable_") { return bytes.count > 15 && bytes.dropFirst(15).allSatisfy(urlSafe) }
        let parts = key.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3, parts.allSatisfy({ !$0.isEmpty && $0.utf8.allSatisfy(urlSafe) }),
              let header = BundledPortalConfig.base64URLDecode(String(parts[0])).flatMap({ try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }),
              let payload = BundledPortalConfig.base64URLDecode(String(parts[1])).flatMap({ try? JSONSerialization.jsonObject(with: $0) as? [String: Any] })
        else { return false }
        return header["alg"] as? String == "HS256" && payload["role"] as? String == "anon"
    }
}

/// What may travel inside the sealed channel, and what the phone accepts from the Mac there.
public enum ScreenWorkroomSealed: Sendable, Equatable {
    case precheckResult(ScreenWorkroomPrecheckResult)
    case authorized(ScreenWorkroomAuthorized)
    case resumed(ScreenWorkroomResumed)
    case refused(ScreenWorkroomRefused)
    case ended(ScreenWorkroomEnded)
    case rpcResult(ScreenWorkroomRpcResponse)
    case peerInfo(ScreenWorkroomPeerInfo)
    case peerEnrolled(ScreenWorkroomPeerEnrolled)
    case peerPending(ScreenWorkroomPeerPending)
    case workspaceInfo(ScreenWorkroomWorkspaceInfo)

    static let kinds: Set<String> = [
        ScreenWorkroomPrecheck.kind, ScreenWorkroomPrecheckResult.kind, ScreenWorkroomAuthorize.kind, ScreenWorkroomAuthorized.kind,
        ScreenWorkroomResume.kind, ScreenWorkroomResumed.kind, ScreenWorkroomRefused.kind, ScreenWorkroomEnded.kind,
        ScreenWorkroomRpcRequest.kind, ScreenWorkroomRpcResponse.kind,
        ScreenWorkroomPeerQuery.kind, ScreenWorkroomPeerInfo.kind, ScreenWorkroomPeerEnroll.kind, ScreenWorkroomPeerEnrolled.kind,
        ScreenWorkroomPeerAuthorize.kind, ScreenWorkroomPeerPending.kind,
        ScreenWorkroomWorkspaceQuery.kind, ScreenWorkroomWorkspaceInfo.kind,
    ]

    /// The `type` of a sealed message. A handshake message (or anything else) inside the channel is malformed.
    public static func kind(of data: Data) throws -> String {
        guard let kind = try ScreenWorkroomWireObject.object(data)["type"] as? String, kinds.contains(kind) else {
            throw ScreenWorkroomDirectError.malformed
        }
        return kind
    }

    /// A message from the Mac. One the phone itself sends (precheck, authorize, resume, rpc) is malformed here.
    public static func parseFromMac(_ data: Data, now: Date? = nil) throws -> ScreenWorkroomSealed {
        let object = try ScreenWorkroomWireObject.object(data)
        switch object["type"] as? String {
        case ScreenWorkroomPrecheckResult.kind?:
            return .precheckResult(try .parse(ScreenWorkroomWireObject(value: object, keys: ["type", "ok", "reason"])))
        case ScreenWorkroomAuthorized.kind?:
            return .authorized(try .parse(ScreenWorkroomWireObject(value: object, keys: ["type", "mode", "pairing", "sessionId", "resumeToken", "policy"]), now: now))
        case ScreenWorkroomResumed.kind?:
            return .resumed(try .parse(ScreenWorkroomWireObject(value: object, keys: ["type", "sessionId", "resumeToken", "policy"])))
        case ScreenWorkroomRefused.kind?:
            return .refused(try .parse(ScreenWorkroomWireObject(value: object, keys: ["type", "reason"])))
        case ScreenWorkroomEnded.kind?:
            return .ended(try .parse(ScreenWorkroomWireObject(value: object, keys: ["type", "reason"])))
        case ScreenWorkroomRpcResponse.kind?:
            return .rpcResult(try .parse(value: object))
        case ScreenWorkroomPeerInfo.kind?:
            return .peerInfo(try .parse(ScreenWorkroomWireObject(value: object, keys: ["type", "approvers", "enrolled"])))
        case ScreenWorkroomPeerEnrolled.kind?:
            return .peerEnrolled(try .parse(ScreenWorkroomWireObject(value: object, keys: ["type"])))
        case ScreenWorkroomPeerPending.kind?:
            return .peerPending(try .parse(ScreenWorkroomWireObject(value: object, keys: ["type", "expiresAt", "approvers"])))
        case ScreenWorkroomWorkspaceInfo.kind?:
            return .workspaceInfo(try .parse(ScreenWorkroomWireObject(value: object, keys: ["type", "workspace"])))
        default:
            throw ScreenWorkroomDirectError.malformed
        }
    }
}

// MARK: the sealed channel

public struct ScreenWorkroomChannelKeys: Sendable {
    public let phoneToMac: SymmetricKey
    public let macToPhone: SymmetricKey
    public init(phoneToMac: SymmetricKey, macToPhone: SymmetricKey) {
        self.phoneToMac = phoneToMac; self.macToPhone = macToPhone
    }
}

/// One connection's sealed channel. A frame is u64be(counter) ‖ AES-256-GCM(ciphertext ‖ 16-byte tag), with the nonce
/// 0x00000000 ‖ u64be(counter) and the 8-byte header as additional data. Each direction counts from 0 and the receiver accepts
/// only the next counter — a reused, rewound or skipped counter, a bad tag or an oversized frame ends the channel for good.
///
/// A class on purpose: a copied value would copy its send counter and could seal two frames under one nonce.
public final class ScreenWorkroomChannel: @unchecked Sendable {
    public enum Role: Sendable { case phone, mac }

    private let lock = NSLock()
    private let sendKey: SymmetricKey
    private let receiveKey: SymmetricKey
    private var sendCounter: UInt64
    private var receiveCounter: UInt64 = 0
    private var isClosed = false

    /// `role` is this end. `firstSendCounter` exists only so a check can reach the counter limit.
    public init(role: Role, keys: ScreenWorkroomChannelKeys, firstSendCounter: UInt64 = 0) throws {
        guard keys.phoneToMac.bitCount == 256, keys.macToPhone.bitCount == 256,
              firstSendCounter <= ScreenWorkroomDirect.Limits.maxFrameCounter else { throw ScreenWorkroomDirectError.malformed }
        (sendKey, receiveKey) = role == .phone ? (keys.phoneToMac, keys.macToPhone) : (keys.macToPhone, keys.phoneToMac)
        sendCounter = firstSendCounter
    }

    public var closed: Bool {
        lock.lock(); defer { lock.unlock() }
        return isClosed
    }

    public func close() {
        lock.lock(); defer { lock.unlock() }
        isClosed = true
    }

    private static func nonce(_ header: Data) throws -> AES.GCM.Nonce {
        try AES.GCM.Nonce(data: Data(count: 4) + header)
    }

    public func seal(_ plaintext: Data) throws -> Data {
        lock.lock(); defer { lock.unlock() }
        guard !isClosed else { throw ScreenWorkroomDirectError.channelClosed }
        guard plaintext.count <= ScreenWorkroomDirect.Limits.maxPlaintextBytes else { throw ScreenWorkroomDirectError.frameTooLarge }
        guard sendCounter <= ScreenWorkroomDirect.Limits.maxFrameCounter else {
            isClosed = true
            throw ScreenWorkroomDirectError.counterExhausted
        }
        let header = withUnsafeBytes(of: sendCounter.bigEndian) { Data($0) }
        sendCounter += 1
        do {
            let box = try AES.GCM.seal(plaintext, using: sendKey, nonce: Self.nonce(header), authenticating: header)
            return header + box.ciphertext + box.tag
        } catch {
            isClosed = true
            throw ScreenWorkroomDirectError.frameAuth
        }
    }

    public func open(_ frame: Data) throws -> Data {
        lock.lock(); defer { lock.unlock() }
        guard !isClosed else { throw ScreenWorkroomDirectError.channelClosed }
        let frame = Data(frame)
        guard frame.count >= 8 + 16, frame.count <= 8 + ScreenWorkroomDirect.Limits.maxPlaintextBytes + 16 else {
            isClosed = true
            throw ScreenWorkroomDirectError.frameTooLarge
        }
        let header = Data(frame.prefix(8))
        let counter = header.reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
        guard counter == receiveCounter else {
            isClosed = true
            throw ScreenWorkroomDirectError.frameCounter
        }
        receiveCounter += 1
        let body = Data(frame.dropFirst(8))
        do {
            let box = try AES.GCM.SealedBox(nonce: Self.nonce(header), ciphertext: Data(body.dropLast(16)), tag: Data(body.suffix(16)))
            return try AES.GCM.open(box, using: receiveKey, authenticating: header)
        } catch {
            isClosed = true
            throw ScreenWorkroomDirectError.frameAuth
        }
    }
}

// MARK: - The app workspace off the Mac's Wi‑Fi (2026-12-17)

/// The phone's check of an app-workspace statement the https web portal carried from a Mac over its relay session
/// (src/screenAppWorkspaceHost.ts, src/screenAppWorkspacePage.ts). The page is only a carrier: the statement counts only when
/// a Mac this phone registered by QR signed it with the Screen key the phone pinned then, over the nonce this phone chose, and
/// it is current. Its values are the same public ones as `workspace.info` (`BundledPortalConfig`).
public enum ScreenAppWorkspaceStatement {
    public static let label = "AgentsToZ Workroom app workspace statement v1"
    public static let lifetimeMs: Int64 = 300_000
    static let keys: Set<String> = ["v", "macFp", "nonce", "portalOrigin", "supabaseUrl", "anonKey", "issuedAt", "expiresAt", "sig"]

    /// A registered Mac's pinned key: its fingerprint (hex), its X9.63 point and the name this phone shows for it.
    public struct PinnedMac: Sendable, Equatable {
        public let macFp: String
        public let publicKeyX963: Data
        public let name: String
        public init(macFp: String, publicKeyX963: Data, name: String) {
            self.macFp = macFp; self.publicKeyX963 = publicKeyX963; self.name = name
        }
    }

    /// LP(label, macFp, nonce, utf8(portalOrigin), utf8(supabaseUrl), utf8(anonKey), u64be(issuedAt), u64be(expiresAt)).
    public static func bytes(macFingerprint: Data, nonce: Data, config: BundledPortalConfig, issuedAt: Int64, expiresAt: Int64) -> Data {
        ScreenWorkroomDirect.lengthPrefixed([Data(label.utf8), macFingerprint, nonce, Data(config.portalOrigin.utf8),
                                             Data(config.supabaseUrl.utf8), Data(config.supabaseAnonKey.utf8),
                                             ScreenWorkroomDirect.u64(issuedAt), ScreenWorkroomDirect.u64(expiresAt)])
    }

    /// The workspace and the Mac that signed it, or nil for anything else — a page's own values, another Mac, an old or
    /// replayed statement, a secret key.
    public static func verify(_ value: Any?, macs: [PinnedMac], nonce: Data, now: Date) -> (config: BundledPortalConfig, mac: PinnedMac)? {
        guard nonce.count == 32, let raw = try? ScreenWorkroomWireObject(value: value, keys: keys),
              (try? raw.integer("v", 0...ScreenWorkroomDirect.Limits.maxSafeInteger)) == 1,
              let macFp = try? raw.string("macFp"), let fingerprint = ScreenWorkroomDirect.fingerprintBytes(macFp),
              let mac = macs.first(where: { $0.macFp == macFp }), ScreenWorkroomDirect.deviceFingerprint(x963: mac.publicKeyX963) == macFp,
              (try? raw.string("nonce")) == ScreenWorkroomDirect.base64URLEncode(nonce),
              let key = try? raw.string("anonKey"), ScreenWorkroomWorkspaceInfo.isPublicKey(key),
              let config = BundledPortalConfig(portalOrigin: (try? raw.string("portalOrigin")) ?? "",
                                               supabaseUrl: (try? raw.string("supabaseUrl")) ?? "", supabaseAnonKey: key),
              let issuedAt = try? raw.integer("issuedAt", 1...ScreenWorkroomDirect.Limits.maxSafeInteger),
              let expiresAt = try? raw.integer("expiresAt", 1...ScreenWorkroomDirect.Limits.maxSafeInteger),
              expiresAt > issuedAt, expiresAt - issuedAt <= lifetimeMs,
              let sigText = try? raw.string("sig"), sigText.utf8.count == 86, let sig = ScreenWorkroomDirect.base64URLDecode(sigText)
        else { return nil }
        let nowMs = Int64((now.timeIntervalSince1970 * 1000).rounded(.down)), skew = ScreenWorkroomDirect.Limits.phoneClockSkewMs
        guard nowMs + skew >= issuedAt, nowMs - skew < expiresAt else { return nil }
        let data = bytes(macFingerprint: fingerprint, nonce: nonce, config: config, issuedAt: issuedAt, expiresAt: expiresAt)
        guard ScreenWorkroomDirect.verify(signature: sig, publicKeyX963: mac.publicKeyX963, data: data) else { return nil }
        return (config, mac)
    }
}
