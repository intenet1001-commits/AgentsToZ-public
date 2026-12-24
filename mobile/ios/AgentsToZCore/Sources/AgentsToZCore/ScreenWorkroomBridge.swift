import CryptoKit
import Foundation
import LocalAuthentication

// The bundled portal's `agentstozScreenWorkroom` bridge, native side: the rules the app's connector
// (mobile/ios/App/ScreenWorkroomConnector.swift) answers the page with. Contract (b) in src/screenWorkroomDirectContracts.ts;
// `tests/screen-workroom-ios-connector.test.ts` keeps the names, codes and reasons here equal to it.
//
// What the page gets: which registered Macs advertise a Workroom, an opened connection (its id, the pairing or the rebound
// session, the Mac's policy) and each RPC's answer. What it never gets: the resume token, the Face ID key, the channel keys,
// an address. Every request is read with its exact key set; a request that does not parse is answered `BRIDGE_INVALID`.

public enum ScreenWorkroomBridge {
    public typealias D = ScreenWorkroomDirect

    public static let name = "agentstozScreenWorkroom"
    public static let flag = "__agentstozScreenWorkroomV1"
    /// The document-start user script that tells the page the bridge exists (an older app has neither).
    public static let flagScript = "Object.defineProperty(window,'__agentstozScreenWorkroomV1',{value:true,writable:false});"
    /// What the native 「워크룸」 button on a Mac row asks the page to do: open that Mac's Workroom.
    public static let openEvent = "agentstoz-open-screen-workroom"
    public static let maxMacs = 16
    public static let maxNameUTF16 = 80

    public enum ErrorCode {
        /// Not sent: no channel. Safe to send again.
        public static let notSent = "RELAY_CONNECTION_FAILED"
        /// Written, outcome unknown: never resent.
        public static let outcomeUnknown = "RELAY_REQUEST_FAILED"
        /// Not sent: Face ID is due (relaunch, or ten minutes or more in the background).
        public static let reauth = "REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH"
        /// The Mac no longer has the session (it restarted: close 1012, or `session-unknown`).
        public static let sessionUnknown = "REMOTE_CONTROL_SESSION_NOT_FOUND"
        /// The Mac ended the session (close 1008 / sealed `ended`).
        public static let sessionEnded = "REMOTE_CONTROL_SESSION_REVOKED"
        public static let invalid = "REMOTE_CONTROL_SCREEN_WORKROOM_BRIDGE_INVALID"
        /// The Mac's answer could not be read.
        public static let responseInvalid = "RELAY_RESPONSE_INVALID"
    }

    public enum Discovery: String, Sendable, CaseIterable {
        case workroom, screenOnly = "screen-only", notFound = "not-found"
    }

    /// Why `open` did not open: the Mac's authenticated reasons as they are, then the phone's own.
    public enum OpenFailure: String, Sendable, CaseIterable, Error {
        case notRegistered = "not-registered", notEnabled = "not-enabled", screenOff = "screen-off", screenWaiting = "screen-waiting"
        case screenStarting = "screen-starting", screenNotRunning = "screen-not-running", safetyNotReady = "safety-not-ready"
        case screenOutdated = "screen-outdated", busy, authorityInvalid = "authority-invalid", sessionUnknown = "session-unknown"
        case peerNotEnrolled = "peer-not-enrolled", peerUnavailable = "peer-unavailable", peerExpired = "peer-expired"
        case faceIdCancelled = "face-id-cancelled", faceIdUnavailable = "face-id-unavailable", macUnverified = "mac-unverified"
        case notAdvertised = "not-advertised", macUnavailable = "mac-unavailable", unreachable
        /// A rebind whose Mac answers with another relay host key than the session was made on: the Mac's Workroom restarted
        /// and the session went with it. Said before Face ID (nothing was signed), so the page opens a new one on the same tap
        /// with the one Face ID (2026-12-12).
        case macRestarted = "mac-restarted"
        /// A rebind the Mac refused (`session-unknown`) while answering with the same relay host key the session was made on:
        /// the Mac app kept running and the session ended there — idle 60 minutes or 12 hours, or ended at the Mac while this
        /// phone was away. Not 「Mac 앱이 다시 시작되어」 (2026-12-12).
        case sessionExpired = "session-expired"
        /// Cross-device approval (2026-12-17): the person gave up the wait here (`peer-cancel`), or the Mac does not know
        /// `peer.*` (an older AgentsToZ closes such a connection with 1002).
        case peerCancelled = "peer-cancelled", peerUnsupported = "peer-unsupported"

        public init(_ refusal: D.RefusalReason) {
            self = OpenFailure(rawValue: refusal.rawValue) ?? .macUnavailable
        }

        /// A precheck refusal; nil for `held`, which opens read-only.
        public init?(precheck reason: D.PrecheckReason) {
            guard reason != .held else { return nil }
            self = OpenFailure(rawValue: reason.rawValue) ?? .macUnavailable
        }
    }

    public struct MacRow: Sendable, Equatable {
        public let macFp: String
        public let name: String
        public let discovery: Discovery
        public init(macFp: String, name: String, discovery: Discovery) {
            self.macFp = macFp; self.name = name; self.discovery = discovery
        }
    }

    // MARK: requests

    public enum Request: Sendable, Equatable {
        case list
        case open(macFp: String, controllerKey: Data, mode: D.Mode, sessionId: String?)
        case rpc(connectionId: String, request: ScreenWorkroomRpcRequest)
        case close(connectionId: String)
        /// Cross-device approval (2026-12-17): ask without Face ID; enroll with the one Face ID; open on another device's
        /// approval (no Face ID here); give up the wait.
        case peerStatus(macFp: String)
        case peerEnroll(macFp: String)
        case openPeer(macFp: String, controllerKey: Data, mode: D.Mode, sessionId: String?)
        case peerCancel(macFp: String)

        /// The page's message, read with its exact key set. WebKit hands a page's numbers over as doubles, so an integral one
        /// is the integer the page sent; a bool, a fraction or an out-of-range number is refused.
        public static func parse(_ body: Any?) -> Request? {
            guard let raw = body as? [String: Any], let op = raw["op"] as? String,
                  ScreenWorkroomBridge.integer(raw["v"], 0...D.Limits.maxSafeInteger) == 1 else { return nil }
            let keys = Set(raw.keys)
            switch op {
            case "list":
                return keys == ["v", "op"] ? .list : nil
            case "peer-status", "peer-enroll", "peer-cancel":
                guard keys == ["v", "op", "macFp"], let macFp = raw["macFp"] as? String, D.fingerprintBytes(macFp) != nil else { return nil }
                return op == "peer-status" ? .peerStatus(macFp: macFp) : op == "peer-enroll" ? .peerEnroll(macFp: macFp) : .peerCancel(macFp: macFp)
            case "open", "open-peer":
                guard keys == ["v", "op", "macFp", "controllerKey", "mode", "sessionId"],
                      let macFp = raw["macFp"] as? String, D.fingerprintBytes(macFp) != nil,
                      let encoded = raw["controllerKey"] as? String, encoded.utf8.count == 87,
                      let controllerKey = D.base64URLDecode(encoded), D.deviceFingerprint(x963: controllerKey) != nil,
                      let modeText = raw["mode"] as? String, let mode = D.Mode(rawValue: modeText) else { return nil }
                let sessionId: String?
                switch raw["sessionId"] {
                case is NSNull: sessionId = nil
                case let value as String: sessionId = value
                default: return nil
                }
                guard D.modeMatches(mode, sessionId) else { return nil }
                return op == "open-peer" ? .openPeer(macFp: macFp, controllerKey: controllerKey, mode: mode, sessionId: sessionId)
                    : .open(macFp: macFp, controllerKey: controllerKey, mode: mode, sessionId: sessionId)
            case "rpc":
                guard keys == ["v", "op", "connectionId", "id", "method", "params"],
                      let connectionId = raw["connectionId"] as? String, isConnectionId(connectionId),
                      let id = ScreenWorkroomBridge.integer(raw["id"], 1...D.Limits.maxSafeInteger),
                      let method = raw["method"] as? String, ScreenWorkroomRpcRequest.methods.contains(method),
                      let params = raw["params"] as? [String: Any],
                      // A page can hand over a Date: not JSON, and serializing it would raise instead of throwing.
                      JSONSerialization.isValidJSONObject(params),
                      let data = try? JSONSerialization.data(withJSONObject: params),
                      let request = try? ScreenWorkroomRpcRequest(id: id, method: method, params: data) else { return nil }
                return .rpc(connectionId: connectionId, request: request)
            case "close":
                guard keys == ["v", "op", "connectionId"], let connectionId = raw["connectionId"] as? String,
                      isConnectionId(connectionId) else { return nil }
                return .close(connectionId: connectionId)
            default:
                return nil
            }
        }
    }

    /// An integral number in `range`, whether WebKit made it an integer or a double. Never a bool.
    static func integer(_ value: Any?, _ range: ClosedRange<Int64>) -> Int64? {
        guard let number = value as? NSNumber, !ScreenWorkroomWireObject.isBool(number) else { return nil }
        let double = number.doubleValue
        guard double.isFinite, double.rounded(.towardZero) == double, double >= Double(range.lowerBound),
              double <= Double(range.upperBound) else { return nil }
        let integer = Int64(double)
        return range.contains(integer) ? integer : nil
    }

    public static func isConnectionId(_ value: String) -> Bool {
        (16...64).contains(value.utf8.count) && value.utf8.allSatisfy { D.isAlphanumeric($0) || $0 == 45 || $0 == 95 }
    }

    /// 32 random bytes, base64url: 43 characters, never derived from the session or the Mac.
    public static func newConnectionId() -> String { D.base64URLEncode(D.randomBytes(32)) }

    // MARK: replies (property lists WebKit hands to the page as JavaScript values)

    public enum Reply {
        public static func failure(_ code: String) -> [String: Any] { ["v": 1, "ok": false, "error": ["code": code]] }

        public static func list(_ rows: [MacRow]) -> [String: Any] {
            var seen = Set<String>()
            let macs = rows.filter { seen.insert($0.macFp).inserted }.prefix(maxMacs).map {
                ["macFp": $0.macFp, "name": $0.name, "discovery": $0.discovery.rawValue] as [String: Any]
            }
            return ["v": 1, "ok": true, "macs": Array(macs)]
        }

        public static func refused(_ reason: OpenFailure) -> [String: Any] { ["v": 1, "ok": false, "reason": reason.rawValue] }

        static func policy(_ policy: ScreenWorkroomPolicy) -> [String: Any] {
            ["readOnly": policy.readOnly, "idleMs": policy.idleMs, "absoluteMs": policy.absoluteMs]
        }

        /// `authorized` for the page, minus the resume token: that stays in native memory.
        public static func opened(connectionId: String, authorized: ScreenWorkroomAuthorized) -> [String: Any] {
            switch authorized.mode {
            case .new:
                return ["v": 1, "ok": true, "connectionId": connectionId, "mode": "new",
                        "pairing": authorized.pairing.map { $0.fields as Any } ?? NSNull(), "sessionId": NSNull(),
                        "policy": policy(authorized.policy)]
            case .rebind:
                return rebound(connectionId: connectionId, sessionId: authorized.sessionId ?? "", policy: authorized.policy)
            }
        }

        /// A rebind answered by a connection that is still live (no new Face ID was needed).
        public static func rebound(connectionId: String, sessionId: String, policy: ScreenWorkroomPolicy) -> [String: Any] {
            ["v": 1, "ok": true, "connectionId": connectionId, "mode": "rebind", "pairing": NSNull(), "sessionId": sessionId,
             "policy": Reply.policy(policy)]
        }

        public static func rpc(_ response: ScreenWorkroomRpcResponse) -> [String: Any] {
            if let code = response.errorCode { return failure(code) }
            guard let json = response.resultJSON,
                  let result = try? JSONSerialization.jsonObject(with: json, options: [.fragmentsAllowed]) else {
                return failure(ErrorCode.responseInvalid)
            }
            return ["v": 1, "ok": true, "result": result]
        }

        public static var closed: [String: Any] { ["v": 1, "ok": true] }

        /// `peer-status`. Not supported ⇒ the other two are false (the page's parser refuses anything else).
        public static func peerStatus(supported: Bool, enrolled: Bool, approvers: Bool) -> [String: Any] {
            ["v": 1, "ok": true, "supported": supported, "enrolled": supported && enrolled, "approvers": supported && approvers]
        }
    }

    // MARK: rules

    /// Face ID again before the next request: ten minutes or more away (a clock that went backwards proves nothing).
    public static func reauthDue(away: Duration) -> Bool {
        away < .zero || away >= .milliseconds(D.Limits.backgroundReauthMs)
    }

    /// What the next RPC on a closed connection answers: nothing for a dropped socket (resume), else the session's end.
    public static func errorCode(for fate: D.CloseMeaning) -> String? {
        switch fate {
        case .keep: return nil
        case .end: return ErrorCode.sessionEnded
        case .restart: return ErrorCode.sessionUnknown
        }
    }

    /// A Mac's name as the page may show it: no control characters, trimmed, at most 80 UTF-16 units (never a split pair).
    public static func shownName(_ value: String) -> String? {
        var scalars = String.UnicodeScalarView()
        scalars.append(contentsOf: value.unicodeScalars.filter { $0.properties.generalCategory != .control })
        let trimSet = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}"))
        var text = String(scalars).trimmingCharacters(in: trimSet)
        if text.utf16.count > maxNameUTF16 {
            var cut = ""
            for character in text {
                guard cut.utf16.count + String(character).utf16.count <= maxNameUTF16 else { break }
                cut.append(character)
            }
            text = cut.trimmingCharacters(in: trimSet)
        }
        return text.isEmpty ? nil : text
    }

    /// The last origin each Mac answered on, so a network that blocks Bonjour still reaches it. Same private-address rule as
    /// the channel; anything else read back is dropped.
    public enum RememberedOrigins {
        public static let key = "screenWorkroom.lastOrigin.v1"
        static let limit = 16

        public static func decode(_ text: String?) -> [String: String] {
            guard let text, text.utf8.count <= 16_384, let data = text.data(using: .utf8),
                  let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [:] }
            var out: [String: String] = [:]
            for (mac, value) in object.sorted(by: { $0.key < $1.key }) where out.count < limit {
                if D.fingerprintBytes(mac) != nil, let origin = value as? String, D.parseOrigin(origin) != nil { out[mac] = origin }
            }
            return out
        }

        public static func encode(_ origins: [String: String]) -> String {
            let valid = origins.filter { D.fingerprintBytes($0.key) != nil && D.parseOrigin($0.value) != nil }
            let kept = Dictionary(uniqueKeysWithValues: valid.sorted { $0.key < $1.key }.prefix(limit).map { ($0.key, $0.value) })
            guard let data = try? JSONSerialization.data(withJSONObject: kept, options: [.sortedKeys, .withoutEscapingSlashes]) else { return "{}" }
            return String(decoding: data, as: UTF8.self)
        }
    }

    /// The relay host key each session was made on (or last rebound on), by session id: a short digest, never the key's use.
    /// The Mac's relay host key lives in its memory only, so a different key on the next connection means the Mac's Workroom
    /// restarted (`docs/claude/screen-workroom.md`, I5). Kept across a relaunch so that a rebind can tell 「restarted」 from
    /// 「ended while the Mac kept running」. Neither half opens anything (I3): the session id needs Face ID or the
    /// memory-only resume token, and the digest is of a public key.
    public enum SessionHosts {
        /// An array of `[session, digest]` pairs, oldest first (2026-12-12): the order is what eviction needs.
        public static let key = "screenWorkroom.sessionHost.v2"
        /// The first spelling (an object, so no order): read only while `key` is absent, removed on the next write.
        public static let legacyKey = "screenWorkroom.sessionHost.v1"
        static let limit = 16

        public struct Entry: Equatable, Sendable {
            public let session: String
            public let digest: String
            public init(session: String, digest: String) { self.session = session; self.digest = digest }
        }

        public static func digest(hostKey: Data) -> String {
            SHA256.hash(data: hostKey).prefix(16).map { String(format: "%02x", $0) }.joined()
        }

        static func validSession(_ id: String) -> Bool { UUID(uuidString: id) != nil && id == id.lowercased() && id.count == 36 }
        static func validDigest(_ value: String) -> Bool { value.count == 32 && value.allSatisfy { "0123456789abcdef".contains($0) } }

        /// Valid entries only, one per session (its latest), the newest `limit` — oldest first.
        static func bounded(_ entries: [Entry]) -> [Entry] {
            var seen = Set<String>()
            var newestFirst: [Entry] = []
            for entry in entries.reversed() where validSession(entry.session) && validDigest(entry.digest) && !seen.contains(entry.session) {
                seen.insert(entry.session)
                newestFirst.append(entry)
                if newestFirst.count == limit { break }
            }
            return newestFirst.reversed()
        }

        public static func decode(_ text: String?) -> [Entry] {
            guard let text, text.utf8.count <= 8_192, let data = text.data(using: .utf8),
                  let rows = try? JSONSerialization.jsonObject(with: data) as? [Any] else { return [] }
            return bounded(rows.compactMap { row in
                guard let pair = row as? [Any], pair.count == 2, let session = pair[0] as? String, let digest = pair[1] as? String else { return nil }
                return Entry(session: session, digest: digest)
            })
        }

        /// The `legacyKey` object: no order was kept, so its entries count as older than any recorded since, in key order.
        public static func decodeLegacy(_ text: String?) -> [Entry] {
            guard let text, text.utf8.count <= 8_192, let data = text.data(using: .utf8),
                  let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [] }
            return bounded(object.sorted { $0.key < $1.key }.compactMap { session, value in
                (value as? String).map { Entry(session: session, digest: $0) }
            })
        }

        public static func encode(_ entries: [Entry]) -> String {
            let rows = bounded(entries).map { [$0.session, $0.digest] }
            guard let data = try? JSONSerialization.data(withJSONObject: rows) else { return "[]" }
            return String(decoding: data, as: UTF8.self)
        }

        public static func recorded(_ session: String, in entries: [Entry]) -> String? {
            entries.last { $0.session == session }?.digest
        }

        /// The session moves to the newest place; past the limit the least recently recorded one goes, never by its id.
        public static func recording(_ session: String, digest: String, in entries: [Entry]) -> [Entry] {
            bounded(entries.filter { $0.session != session } + [Entry(session: session, digest: digest)])
        }

        public static func forgetting(_ session: String, in entries: [Entry]) -> [Entry] {
            entries.filter { $0.session != session }
        }
    }

    /// What a rebind's Mac is, before any Face ID: the run the session was made on, another run (restarted), or unknown
    /// (no record — a session opened by an older build, or one this phone forgot).
    public enum RebindHost: Equatable, Sendable { case unknown, sameRun, restarted }

    public static func rebindHost(recorded: String?, current hostKey: Data) -> RebindHost {
        guard let recorded else { return .unknown }
        return recorded == SessionHosts.digest(hostKey: hostKey) ? .sameRun : .restarted
    }

    /// The Mac refused a Face ID rebind as `session-unknown`: with the same host key it is the session that ended, not the
    /// Mac; with no record it stays `session-unknown` (the page says it cannot tell which).
    public static func rebindRefusal(_ refusal: D.RefusalReason, host: RebindHost) -> OpenFailure {
        refusal == .sessionUnknown && host == .sameRun ? .sessionExpired : OpenFailure(refusal)
    }

    /// Where to dial, in order: the remembered origin, then what Bonjour advertised. Private addresses only, each once.
    public static func candidateOrigins(remembered: String?, advertised: D.BonjourTXT?) -> [String] {
        var out: [String] = []
        if let remembered, let origin = D.parseOrigin(remembered) { out.append(origin) }
        for address in advertised?.addresses ?? [] {
            if let port = advertised?.port, let origin = D.origin(address: address, port: port), !out.contains(origin) { out.append(origin) }
        }
        return out
    }

    public static func discovery(advertised: Bool, screenSeen: Bool) -> Discovery {
        advertised ? .workroom : screenSeen ? .screenOnly : .notFound
    }

    /// No address to dial. The Screen service without the Workroom one is an old Mac app or no phone switched on: not told apart.
    public static func noAddressFailure(screenSeen: Bool) -> OpenFailure { screenSeen ? .notAdvertised : .unreachable }

    /// The failure worth telling after trying every address: a Mac that did not prove itself outranks a hint, which outranks silence.
    public static func stronger(_ current: OpenFailure?, _ next: OpenFailure) -> OpenFailure {
        func rank(_ failure: OpenFailure) -> Int {
            switch failure {
            case .macUnverified: return 3
            case .macUnavailable: return 2
            case .unreachable: return 1
            default: return 0
            }
        }
        guard let current else { return next }
        return rank(next) > rank(current) ? next : current
    }

    /// Face ID that did not sign. Only what the device says it cannot do is `faceIdUnavailable`: biometrics switched off or not
    /// set up, no passcode, or locked out after too many failed tries (the page's sentence says both: switch it on, or unlock
    /// the device with the passcode once; the passcode never opens the Workroom). A key that no longer opens is that too.
    /// Everything else did not finish this time and works on the next tap, so it is `faceIdCancelled`, whose sentence says
    /// 「마치지 못했습니다」: the person or the system cancelled, or a scan was not recognized and the prompt went away
    /// (`authenticationFailed`; measured on an iPhone 13, 2026-12-08: that phone's Face ID worked, and the page said it could
    /// not be used). A channel that fails after Face ID passed is `macUnavailable`.
    public static func faceIDFailure(_ error: Error) -> OpenFailure {
        if error is CancellationError { return .faceIdCancelled }
        guard let error = error as? LAError else { return .faceIdUnavailable }
        switch error.code {
        case .biometryNotAvailable, .biometryNotEnrolled, .passcodeNotSet, .biometryLockout: return .faceIdUnavailable
        default: return .faceIdCancelled
        }
    }

    // MARK: one Face ID approval, at most one re-dial

    /// How long one Face ID approval in `open` may wait for its one signature. The Mac closes a pre-auth connection
    /// `D.Limits.preauthTtlMs` (45 s) after admitting it, and nothing reads the socket while the prompt is up, so the phone
    /// cannot see that close: it decides by the connection's age. A first scan that fails (a phone on a stand) easily
    /// outlasts the limit; then the approval, still unspent, moves to one fresh connection of the same Mac run.
    public enum Approval {
        /// Sign on a pre-auth connection only while it is younger than this. The rest of the Mac's 45 s covers the authorize's
        /// trip and the Mac's whole answer (a fresh oracle read, the grant, the pairing).
        public static let signWithin: Duration = .seconds(30)
        /// From Face ID passing to the one signature, the re-dial included.
        public static let lifetime: Duration = .seconds(30)
        /// One re-dial per approval.
        public static let maxRedials = 1
    }

    /// What an approval does next: sign on this connection, re-dial once, or give up (and is dropped).
    public enum ApprovedStep: Sendable, Equatable {
        case sign, redial, refuse(OpenFailure)
    }

    /// One Face ID approval in `open`: what the person approved (this Mac, this device key, the page's controller key, mode and
    /// session) and the Mac run it was approved against (the first connection's verified challenge). It lives only in `open`'s
    /// frame; it is never stored, and it signs at most once.
    public struct ApprovedOpen: Sendable {
        public let macFp: String
        public let deviceFp: String
        public let controllerKey: Data
        public let mode: D.Mode
        public let sessionId: String?
        public let origin: String
        public let hostId: String
        public let hostKey: Data
        /// How many times the app had entered the background when Face ID passed. Any later entry, even one the person came
        /// back from before the next check, drops the approval: iOS can suspend the app mid re-dial, and a socket answer
        /// buffered meanwhile must not let someone who picks the phone up later spend it.
        public let backgroundEntries: UInt64
        public let approvedAt: ContinuousClock.Instant
        public private(set) var redials = 0
        public private(set) var signed = false

        public init(macFp: String, deviceFp: String, controllerKey: Data, mode: D.Mode, sessionId: String?, origin: String,
                    hostId: String, hostKey: Data, backgroundEntries: UInt64, approvedAt: ContinuousClock.Instant) {
            self.macFp = macFp; self.deviceFp = deviceFp; self.controllerKey = controllerKey; self.mode = mode
            self.sessionId = sessionId; self.origin = origin; self.hostId = hostId; self.hostKey = hostKey
            self.backgroundEntries = backgroundEntries; self.approvedAt = approvedAt
        }

        /// The app is not in the background now and never went there since Face ID passed (`.inactive` right after the prompt
        /// is in front). This is the `foreground` that `next` is asked with.
        public func inFront(inBackground: Bool, backgroundEntries: UInt64) -> Bool {
            !inBackground && backgroundEntries == self.backgroundEntries
        }

        /// A re-dial that failed: the person who left the app cancelled (the same as `next` would say), else `redialFailure`.
        public func failedRedial(_ reason: OpenFailure, inFront: Bool) -> OpenFailure {
            inFront ? ScreenWorkroomBridge.redialFailure(reason) : .faceIdCancelled
        }

        /// Sign on this connection, re-dial once, or give up. Asked before the re-dial and again before signing.
        /// A connection that is old, or visibly gone, is never signed on; a clock that went backwards proves nothing.
        public mutating func next(connectionAge: Duration, connectionGone: Bool, foreground: Bool,
                                  now: ContinuousClock.Instant) -> ApprovedStep {
            guard !signed else { return .refuse(.macUnavailable) }
            guard foreground else { return .refuse(.faceIdCancelled) }
            let since = now - approvedAt
            guard since >= .zero, since < Approval.lifetime else { return .refuse(.macUnavailable) }
            if !connectionGone, connectionAge >= .zero, connectionAge < Approval.signWithin { return .sign }
            guard redials < Approval.maxRedials else { return .refuse(.macUnavailable) }
            redials += 1
            return .redial
        }

        /// A re-dialed Mac answers for this approval only at the same address, as the same Screen identity and sidecar run
        /// (a restart makes a new host key: Face ID again).
        public func matches(origin: String, hostId: String, hostKey: Data) -> Bool {
            origin == self.origin && hostId == self.hostId && D.constantTimeEqual(hostKey, self.hostKey)
        }

        /// The bytes the one signature covers, over this connection's transcript and the fields the person approved.
        /// Another Mac run or a second call throws; from the first call on, the approval is spent.
        public mutating func authority(transcriptHash: Data, hostId: String, hostKey: Data) throws -> Data {
            guard !signed else { throw ScreenWorkroomDirectError.malformed }
            signed = true
            guard matches(origin: origin, hostId: hostId, hostKey: hostKey) else { throw ScreenWorkroomDirectError.hostIdMismatch }
            return try D.authorityBytes(screenFp: macFp, transcriptHash: transcriptHash, hostId: self.hostId, hostKey: self.hostKey,
                                        controllerKey: controllerKey, mode: mode, sessionId: sessionId)
        }
    }

    /// A re-dial that failed after Face ID passed: the Mac's authenticated precheck answer as it is (it switched this phone
    /// off, Screen stopped…); anything the phone saw on the way (no answer, a statement that did not verify, an unsigned hint)
    /// is the Mac's side. `mac-unverified` says Face ID was not asked, no longer true here; the next tap goes the normal way
    /// and says it before any Face ID.
    public static func redialFailure(_ reason: OpenFailure) -> OpenFailure {
        D.PrecheckReason(rawValue: reason.rawValue) != nil ? reason : .macUnavailable
    }

    /// The script the native 「워크룸」 button runs in the bundled page; nil for anything but a Mac fingerprint.
    public static func openEventScript(macFp: String) -> String? {
        guard D.fingerprintBytes(macFp) != nil else { return nil }
        return "window.dispatchEvent(new CustomEvent('\(openEvent)',{detail:'\(macFp)'}))"
    }

    /// The Macs a `list` reply named, as the page reads it. A failure or anything malformed names none.
    public static func listedMacs(_ reply: Any?) -> Set<String> {
        guard let reply = reply as? [String: Any], reply["ok"] as? Bool == true, let macs = reply["macs"] as? [[String: Any]] else { return [] }
        return Set(macs.compactMap { $0["macFp"] as? String }.filter { D.fingerprintBytes($0) != nil })
    }

    /// 「워크룸」 taps on Mac rows, on their way to the bundled page. The page listens only after it asked for its Mac list, so a
    /// tap before that waits. The page opens only a Mac its list named; one it does not know (registered in the app's
    /// 「Mac 화면」 sheet after the page listed) makes it ask for the list once more, and that answer decides: named, the page
    /// opens it; still not named, nothing can open it and the app says so. Before this such a tap closed the sheet and did
    /// nothing at all.
    public struct RowTaps: Sendable {
        public enum Step: Sendable, Equatable {
            /// Run `openEventScript(macFp:)` in the page now.
            case send(String)
            /// The list the page asked for after the tap does not name this Mac either: say so, nothing opens.
            case unlisted(String)
        }

        /// How long a tap waits for the page's second list. A later list is about something else.
        public static let relistWithin: Duration = .seconds(20)

        private var pending: String?
        private var listed: Set<String>?
        private var sent = 0
        private var relisting: (macFp: String, sent: Int, since: ContinuousClock.Instant)?

        public init() {}

        /// The person tapped 「워크룸」 on that Mac's row. Nil while the page has not listed yet (the newest tap waits).
        public mutating func tapped(_ macFp: String, now: ContinuousClock.Instant) -> Step? {
            pending = macFp
            return listed == nil ? nil : deliver(now)
        }

        /// The page asks for its list: the ticket says which taps were already sent, for `listAnswered`.
        public func listAsked() -> Int { sent }

        /// A `list` was answered with these Macs. `asked` is the ticket taken when the page asked.
        public mutating func listAnswered(_ macs: Set<String>, asked: Int, now: ContinuousClock.Instant) -> [Step] {
            var steps: [Step] = []
            // Only a list asked after the tap was sent is the page's answer to it; one already on its way is not.
            if let waiting = relisting, asked >= waiting.sent {
                relisting = nil
                let age = now - waiting.since
                if age >= .zero, age < Self.relistWithin, !macs.contains(waiting.macFp) { steps.append(.unlisted(waiting.macFp)) }
            }
            listed = macs
            if let step = deliver(now) { steps.append(step) }
            return steps
        }

        /// A new document lists again before a tap reaches it; a tap the old document was asked about is not repeated.
        public mutating func documentCommitted() {
            listed = nil
            relisting = nil
        }

        private mutating func deliver(_ now: ContinuousClock.Instant) -> Step? {
            guard let listed, let macFp = pending else { return nil }
            pending = nil
            sent += 1
            relisting = listed.contains(macFp) ? nil : (macFp, sent, now)
            return .send(macFp)
        }
    }

    /// The session a successful `claim` started, which a later rebind and resume name.
    public static func claimedSessionId(_ response: ScreenWorkroomRpcResponse) -> String? {
        guard response.errorCode == nil, let json = response.resultJSON,
              let result = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
              let sessionId = result["sessionId"] as? String, D.isUUID(sessionId) else { return nil }
        return sessionId
    }
}

/// The https web portal workspace has no Screen Workroom bridge (the bundled page only, design §4.5). A phone that kept the
/// web workspace and holds a direct Screen registration saw only 「직접 연결을 찾지 못했습니다」 (iPhone 17 Pro, TestFlight 4583,
/// 2026-12-17). This tells that page one boolean — never a Mac name, key or fingerprint — and switches to the app workspace on
/// a person's tap, where the Screen card appears. It opens no connection and asks no Face ID.
public enum ScreenWorkroomAppWorkspace {
    public static let name = "agentstozScreenAppWorkspace"
    public static let flag = "__agentstozScreenAppWorkspaceV1"
    public static let flagScript = "Object.defineProperty(window,'__agentstozScreenAppWorkspaceV1',{value:true,writable:false});"
    /// The https web portal only: the bundled page has the real bridge, and a LAN page never gets either.
    public static func installs(bundled: Bool, origin: String) -> Bool { !bundled && origin.hasPrefix("https://") }

    /// The same filter as the connector's registered Macs: a QR registration (no community lease) whose stored key is the
    /// Mac it names, with a device id.
    public static func isDirect(communityID: String?, macFp: String, macPublicKey: Data, deviceID: Data?) -> Bool {
        communityID == nil && ScreenWorkroomDirect.deviceFingerprint(x963: macPublicKey) == macFp && deviceID?.count == 32
    }

    public enum Request: Equatable {
        case available
        /// Ask to switch. The page names no backend: only an app workspace this phone already saved is opened, and only after
        /// the person confirms it in a native alert (review 2026-12-17 — a script on the page can send this without a tap).
        case open

        public static func parse(_ body: Any) -> Request? {
            switch body as? String {
            case "available": return .available
            case "open": return .open
            default: return nil
            }
        }
    }

    /// The app workspace to switch to: the one this phone saved (a QR or link the person accepted), never a page's choice.
    public static func target(saved: BundledPortalConfig?) -> BundledPortalConfig? { saved }

    public static let confirmTitle = "앱 작업 공간으로 전환"
    public static let confirmAction = "전환"
    public static let missingTitle = "저장된 앱 작업 공간이 없습니다"
    public static let missingMessage = "「등록된 Mac에서 설정 받기」로 화면 제어로 등록한 Mac에서 앱 작업 공간 설정을 받을 수 있습니다(QR 없이, 공개 연결 정보만). 같은 Wi‑Fi가 아니면 이 웹 포털이 연결된 그 Mac을 거쳐 받고, 그 Mac의 화면 제어 서명으로 확인합니다. Mac의 휴대폰 연결 QR을 이 화면의 「연결 설정」 › 「다른 연결 QR 스캔」으로 찍어도 앱 작업 공간이 생기고, 그곳에서 워크룸을 열 수 있습니다."

    /// Names the page that asked and the workspace that opens, so a switch nobody asked for is seen as such.
    public static func confirmMessage(pageOrigin: String, target: BundledPortalConfig) -> String {
        "\(host(pageOrigin)) 페이지가 앱 작업 공간(\(host(target.portalOrigin)) · \(host(target.supabaseUrl)))으로 전환을 요청했습니다. 전환하면 이 화면이 닫히고, 그곳의 「화면 제어로 등록된 Mac」 카드에서 워크룸을 엽니다."
    }

    static func host(_ origin: String) -> String {
        URL(string: origin)?.host ?? origin
    }

    // MARK: 「등록된 Mac에서 설정 받기」 (2026-12-17)

    /// Where the missing-workspace alert used to stop at 「scan the Mac's QR」: ask the Mac this phone is Screen-registered with
    /// for the same public values over the Screen-authenticated channel (`workspace.query`). The page cannot start it or name a
    /// backend; a person's tap starts it, and the switch is still the person's tap in the confirmation that follows.
    public static let fromMacAction = "등록된 Mac에서 설정 받기"
    public static let fromMacFailureTitle = "Mac에서 설정을 받지 못했습니다"
    public static let fromMacProgress = "등록된 Mac에서 설정을 받는 중…"

    /// One registered Mac's answer, or why there was none. Nothing here was signed with Face ID.
    public enum FromMac: Sendable, Equatable {
        case found(BundledPortalConfig, macName: String)
        /// The Mac answered, but has no public Supabase project set up (its phone-connection QR would carry none either).
        case none(macName: String)
        /// The Mac proved itself but closed on the request: an AgentsToZ from before this feature.
        case unsupported(macName: String)
        /// The Mac's own precheck said no (switched off, Screen off or paused, …): its reason.
        case refused(ScreenWorkroomBridge.OpenFailure, macName: String)
        /// No registered Mac answered here: the Screen Workroom channel is same‑Wi‑Fi only (owner decision 10).
        case unreachable

        /// Several registered Macs: the first that sent a workspace wins; otherwise the most telling answer — a Mac that
        /// answered says more than one that could not be reached.
        public static func combine(_ outcomes: [FromMac]) -> FromMac {
            if let found = outcomes.first(where: { if case .found = $0 { true } else { false } }) { return found }
            for rank in 0..<4 {
                if let outcome = outcomes.first(where: { $0.rank == rank }) { return outcome }
            }
            return .unreachable
        }

        var rank: Int {
            switch self {
            case .found: -1
            case .none: 0
            case .unsupported: 1
            case .refused: 2
            case .unreachable: 3
            }
        }
    }

    /// The alert after a failed fetch; nil when a workspace came back. The QR path is always named as the way left.
    public static func fromMacFailureMessage(_ outcome: FromMac) -> String? {
        let qr = " Mac의 휴대폰 연결 QR을 「연결 설정」 › 「다른 연결 QR 스캔」으로 찍어도 됩니다."
        switch outcome {
        case .found: return nil
        case .none(let name):
            return "\(name)에 휴대폰 연결에 쓸 데이터 연결(Supabase)이 설정되어 있지 않습니다. Mac의 AgentsToZ 설정에서 먼저 저장해 주세요."
        case .unsupported(let name):
            return "\(name)의 AgentsToZ가 이 기능보다 오래된 버전입니다. Mac에서 AgentsToZ를 업데이트해 주세요." + qr
        case .refused(let reason, let name):
            switch reason {
            case .notEnabled:
                return "\(name)에서 이 기기의 ‘워크룸에도 쓰기’가 꺼져 있습니다. Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 켤 수 있습니다."
            case .notRegistered:
                return "\(name)에 이 기기의 화면 제어 등록이 없습니다. 「Mac 화면」에서 다시 등록하거나, Mac의 휴대폰 연결 QR을 「연결 설정」 › 「다른 연결 QR 스캔」으로 찍어 주세요."
            default:
                return "\(name)의 화면 제어가 켜져 있고 원격 차단 확인을 마쳐야 설정을 받을 수 있습니다. Mac의 AgentsToZ Screen을 켠 뒤 다시 시도해 주세요." + qr
            }
        case .unreachable:
            return "화면 제어로 등록한 Mac을 이 네트워크에서 찾지 못했습니다. 설정은 그 Mac과 같은 Wi‑Fi에서 받을 수 있습니다(워크룸도 같은 Wi‑Fi에서만 열립니다)." + qr
        }
    }

    // MARK: Off the Mac's Wi‑Fi: the web portal carries a Screen-signed statement (2026-12-17)

    /// The page function the app calls after the same-Wi‑Fi attempt found no registered Mac (src/screenAppWorkspacePage.ts).
    /// It asks each Mac the web portal is connected to, over the relay session it already has, and returns their answers as
    /// JSON. Only a statement that verifies against a Mac this phone pinned at Screen registration is used.
    public static let remotePageFunction = "__agentstozScreenAppWorkspaceStatements"
    /// The script the app runs in the page (`callAsyncJavaScript`, argument `nonce`): a JSON string, or null without the function.
    public static let remoteScript = "const f = window.\(remotePageFunction); if (typeof f !== 'function') return null; return JSON.stringify(await f(nonce));"
    public static let remoteMaxEntries = 8

    /// What came back through the page.
    public enum Remote: Sendable, Equatable {
        case found(BundledPortalConfig, macName: String)
        /// The page has no function (an older web portal) or did not answer in time.
        case noAnswer
        /// The web portal is connected to no Mac right now.
        case noConnectedMac
        /// The connected Macs' AgentsToZ do not know the request.
        case olderMac
        /// A Mac answered without a statement: `no-workspace`, `screen-outdated`, `no-enabled-phone` or `screen-unavailable`.
        case unavailable(String)
        /// Statements came, but none was signed by a Mac this phone registered (another account's Mac, or a page's own values).
        case unverified
        /// Every connected Mac failed to answer.
        case failed
    }

    /// The Macs whose statement counts: the tapped Mac alone when one was tapped (empty when it is not registered here by QR,
    /// so nothing verifies), otherwise every Mac registered here by QR.
    public static func acceptedMacs(_ macs: [ScreenAppWorkspaceStatement.PinnedMac], preferring preferred: String?) -> [ScreenAppWorkspaceStatement.PinnedMac] {
        guard let preferred else { return macs }
        return macs.filter { $0.macFp == preferred }
    }

    static let unavailableOrder = ["no-workspace", "no-enabled-phone", "screen-outdated", "screen-unavailable"]

    /// The page's JSON answer, checked against this phone's own pinned Macs and its own nonce.
    public static func remote(answer json: String?, macs: [ScreenAppWorkspaceStatement.PinnedMac], nonce: Data, now: Date) -> Remote {
        guard let json, json.utf8.count <= 64 * 1024,
              let object = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
              (object["v"] as? NSNumber)?.intValue == 1, let asked = (object["macs"] as? NSNumber)?.intValue,
              let statements = object["statements"] as? [Any], let unavailable = object["unavailable"] as? [Any],
              statements.count <= remoteMaxEntries, unavailable.count <= remoteMaxEntries else { return .noAnswer }
        for statement in statements {
            if let verified = ScreenAppWorkspaceStatement.verify(statement, macs: macs, nonce: nonce, now: now) {
                return .found(verified.config, macName: verified.mac.name)
            }
        }
        if !statements.isEmpty { return .unverified }
        let codes = unavailable.compactMap { $0 as? String }
        if let code = unavailableOrder.first(where: codes.contains) { return .unavailable(code) }
        if ((object["older"] as? NSNumber)?.intValue ?? 0) > 0 { return .olderMac }
        return asked == 0 ? .noConnectedMac : .failed
    }

    /// The alert after both attempts failed. A same‑Wi‑Fi answer from the registered Mac itself (a precheck refusal, an older
    /// Mac, no project) says more than anything through the page; only when no registered Mac was reachable does the page's
    /// answer decide.
    public static func fromMacFailureMessage(lan: FromMac, remote: Remote) -> String? {
        if case .found = lan { return nil }
        if case .found = remote { return nil }
        if lan != .unreachable { return fromMacFailureMessage(lan) }
        let qr = " Mac의 휴대폰 연결 QR을 「연결 설정」 › 「다른 연결 QR 스캔」으로 찍어도 됩니다."
        switch remote {
        case .found: return nil
        case .noAnswer:
            return "화면 제어로 등록한 Mac을 이 네트워크에서 찾지 못했고, 이 웹 포털을 통해서도 답을 받지 못했습니다. 그 Mac과 같은 Wi‑Fi에서, 또는 이 웹 포털이 그 Mac에 연결된 뒤 다시 시도해 주세요." + qr
        case .noConnectedMac:
            return "화면 제어로 등록한 Mac을 이 네트워크에서 찾지 못했고, 이 웹 포털에 연결된 Mac도 없습니다. 웹 포털에서 그 Mac이 연결된 것을 확인한 뒤 다시 시도해 주세요." + qr
        case .olderMac:
            return "웹 포털에 연결된 Mac의 AgentsToZ가 이 기능보다 오래된 버전입니다. Mac에서 AgentsToZ를 업데이트해 주세요." + qr
        case .unavailable("no-workspace"):
            return "웹 포털에 연결된 Mac에 휴대폰 연결에 쓸 데이터 연결(Supabase)이 설정되어 있지 않습니다. Mac의 AgentsToZ 설정에서 먼저 저장해 주세요."
        case .unavailable("no-enabled-phone"):
            return "웹 포털에 연결된 Mac에서 워크룸이 켜진 휴대폰이 없습니다. Mac의 AgentsToZ Screen › 「Mac 연결」 창 › 「고급」 › 「iPhone·iPad 직접 등록 · QR」에서 이 기기의 ‘워크룸에도 쓰기’를 켜 주세요."
        case .unavailable("screen-outdated"):
            return "웹 포털에 연결된 Mac의 AgentsToZ Screen이 이 기능보다 오래된 버전입니다. Mac에서 AgentsToZ Screen을 업데이트해 주세요." + qr
        case .unavailable:
            return "웹 포털에 연결된 Mac에서 AgentsToZ Screen을 확인하지 못했습니다. Mac에 AgentsToZ Screen이 설치되어 있는지 확인한 뒤 다시 시도해 주세요." + qr
        case .unverified:
            return "웹 포털에 연결된 Mac이 이 기기를 화면 제어로 등록한 Mac임을 확인하지 못해 설정을 받지 않았습니다." + qr
        case .failed:
            return "웹 포털에 연결된 Mac이 답하지 않았습니다. 잠시 뒤 다시 시도해 주세요." + qr
        }
    }

    /// The confirmation after a fetch: which registered Mac sent it and what opens. The person still decides with 「전환」.
    public static func confirmMessage(fromMac name: String, target: BundledPortalConfig) -> String {
        "화면 제어로 등록한 \(name)이(가) 보낸 앱 작업 공간(\(host(target.portalOrigin)) · \(host(target.supabaseUrl)))을 이 기기에 저장하고 전환합니다. 전환하면 이 화면이 닫히고, 그곳의 「화면 제어로 등록된 Mac」 카드에서 워크룸을 엽니다."
    }
}
