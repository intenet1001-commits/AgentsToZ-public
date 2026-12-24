import AgentsToZCore
import CryptoKit
import Foundation
import LocalAuthentication
import Network
import os
import ScreenControlCore
import UIKit

/// The Screen-registered Workroom, phone side (design §4.5): the bundled portal's `agentstozScreenWorkroom` bridge reaches
/// the Mac through this. A phone registered by QR in AgentsToZ Screen opens that Mac's Workroom on the same Wi‑Fi with Face ID.
///
/// For one `open`: find the Mac (the address it last answered on, then Bonjour `_atzworkroom._tcp`), check the Mac's signed
/// challenge against the key this phone pinned at registration, open the sealed channel, ask the Mac's precheck — and only
/// then Face ID (biometrics only), whose one signature binds this connection, the Mac's relay key and the page's controller
/// key. The page gets the pairing (or the rebound session) and the policy; the resume token stays here, in memory, and
/// changes on every connection. A dropped socket comes back silently with it; a relaunch or ten minutes or more in the
/// background asks Face ID again (`REMOTE_CONTROL_SCREEN_WORKROOM_REAUTH`), and the page offers the button — nothing here
/// raises Face ID except `open`.
///
/// Logs carry reason codes only: never a token, key, address or name.
@MainActor final class ScreenWorkroomConnector {
    typealias B = ScreenWorkroomBridge
    typealias D = ScreenWorkroomDirect

    static let shared = ScreenWorkroomConnector()

    static let listBrowse: Duration = .milliseconds(1500)
    static let openBrowse: Duration = .milliseconds(2500)
    static let handshakeTimeout: Duration = .seconds(6)
    static let sealedTimeout: Duration = .seconds(10)
    static let rpcTimeout: Duration = .seconds(30)
    static let maxLinks = 4

    /// A Mac this phone registered by QR (never a community-only row: owner decision 13), with the key it pinned then.
    struct RegisteredMac: Sendable {
        let macFp: String
        let deviceFp: String
        let macPublicKey: Data
        let deviceKey: Data
        let authentication: ScreenDeviceAuthentication
        let nearbyService: String?
        let name: String
    }

    /// One answer the page waits for: the Mac's `rpc.result`, or nothing (closed, timed out).
    @MainActor final class Slot {
        private var done = false
        private var response: ScreenWorkroomRpcResponse?
        private var continuation: CheckedContinuation<ScreenWorkroomRpcResponse?, Never>?

        func finish(_ value: ScreenWorkroomRpcResponse?) {
            guard !done else { return }
            done = true; response = value
            continuation?.resume(returning: value); continuation = nil
        }

        func wait() async -> ScreenWorkroomRpcResponse? {
            if done { return response }
            return await withCheckedContinuation { continuation = $0 }
        }
    }

    /// Whether a sealed frame reached the socket: from then on its outcome is unknown, and it is never sent again.
    @MainActor final class Written { var value = false }

    /// One WebSocket and its sealed channel.
    @MainActor final class Socket {
        let session: URLSession
        let task: URLSessionWebSocketTask
        let channel: ScreenWorkroomChannel
        let challenge: ScreenWorkroomChallenge
        let transcriptHash: Data
        let origin: String
        /// Taken just before the connection started, so this age is never less than the Mac's (its 45 s pre-auth limit
        /// starts when it admits the connection).
        let dialedAt: ContinuousClock.Instant
        var pending: [Int64: Slot] = [:]
        /// The Mac's sealed `ended`: the session is over whatever close code follows.
        var ended: D.EndedReason?
        var closed = false
        var reader: Task<Void, Never>?
        private var sendTail: Task<Void, Error>?

        init(session: URLSession, task: URLSessionWebSocketTask, channel: ScreenWorkroomChannel, challenge: ScreenWorkroomChallenge,
             transcriptHash: Data, origin: String, dialedAt: ContinuousClock.Instant) {
            self.session = session; self.task = task; self.channel = channel; self.challenge = challenge
            self.transcriptHash = transcriptHash; self.origin = origin; self.dialedAt = dialedAt
        }

        /// Best effort: nothing reads the socket while Face ID is up, so a close by the Mac may not show here yet.
        /// The connection's age is what decides (`B.ApprovedOpen.next`).
        var gone: Bool { closed || task.state != .running || task.closeCode != .invalid }

        /// Sealed frames leave in counter order: each send waits for the one before it and seals only then.
        /// `written` turns true once the frame is handed to the socket (its outcome is unknown from there).
        func send(_ plaintext: Data, written: Written? = nil) async throws {
            let previous = sendTail
            let channel = self.channel, task = self.task
            let job = Task { @MainActor in
                _ = await previous?.result
                let frame = try channel.seal(plaintext)
                written?.value = true
                try await task.send(.data(frame))
            }
            sendTail = job
            try await job.value
        }

        /// The next sealed message from the Mac, while no reader runs (the handshake).
        func nextSealed(within limit: Duration) async -> ScreenWorkroomSealed? {
            guard let frame = await ScreenWorkroomConnector.receive(task, within: limit), case .data(let bytes) = frame,
                  let plaintext = try? channel.open(bytes) else { return nil }
            return try? ScreenWorkroomSealed.parseFromMac(plaintext, now: Date())
        }

        func close(_ code: URLSessionWebSocketTask.CloseCode) {
            closed = true
            channel.close()
            task.cancel(with: code, reason: nil)
            session.finishTasksAndInvalidate()
            for slot in pending.values { slot.finish(nil) }
            pending = [:]
        }
    }

    /// One opened connection the page holds by its id. The session outlives its sockets.
    @MainActor final class Link {
        let connectionId: String
        let mac: RegisteredMac
        let controllerKey: Data
        var sessionId: String?
        var resumeToken: Data?
        var policy: ScreenWorkroomPolicy
        var socket: Socket?
        var fate: D.CloseMeaning = .keep
        var reauthDue = false
        var resuming: Task<Socket?, Never>?
        var lastUsed = ContinuousClock.now
        /// The Mac run this link was opened on (`B.SessionHosts.digest` of the challenge's relay host key).
        let hostKeyDigest: String

        init(connectionId: String, mac: RegisteredMac, controllerKey: Data, sessionId: String?, resumeToken: Data,
             policy: ScreenWorkroomPolicy, socket: Socket) {
            self.connectionId = connectionId; self.mac = mac; self.controllerKey = controllerKey; self.sessionId = sessionId
            self.resumeToken = resumeToken; self.policy = policy; self.socket = socket
            self.hostKeyDigest = B.SessionHosts.digest(hostKey: socket.challenge.hostKey)
        }
    }

    struct Discovered: Sendable {
        var workroom: [String: D.BonjourTXT] = [:]
        var screenSeen: Set<String> = []
    }

    private let log = Logger(subsystem: "com.intenet.agentstoz.mobile", category: "screen-workroom")
    /// Memory only: a relaunch starts with none, so the next `open` is Face ID.
    private var links: [String: Link] = [:]
    private var opening = false
    private var backgroundedAt: ContinuousClock.Instant?
    /// Every entry to the background, counted as it is delivered (not via a task hop): an approval made before an entry is
    /// never spent after it, however soon the person came back.
    private var backgroundEntries: UInt64 = 0
    private var observers: [NSObjectProtocol] = []
    /// Cross-device approval (2026-12-17): the socket waiting for a designated device's approval, by Mac, and whether the
    /// person cancelled it here. Closing it is the cancel: the Mac revokes the challenge when the connection ends.
    private var peerWaiting: [String: Socket] = [:]
    private var peerCancelled: Set<String> = []

    private init() {
        let center = NotificationCenter.default
        // Both observers run on the main queue: take the time and apply the ten-minute rule right there. A `Task` hop could run
        // after the app was already suspended (the rule skipped), or after the page's first call on return (RCA S6, 2026-12-07).
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.backgroundEntries &+= 1 }
            MainActor.assumeIsolated { self?.backgroundedAt = .now }
        })
        observers.append(center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.returnedToForeground() }
        })
    }

    /// Ten minutes or more away: every connection needs Face ID again. The sockets close as dropped ones (1001), so the Mac
    /// keeps the sessions for the rebind.
    private func returnedToForeground() {
        guard let since = backgroundedAt else { return }
        backgroundedAt = nil
        guard B.reauthDue(away: .now - since) else { return }
        for link in links.values {
            link.reauthDue = true
            link.socket?.close(.goingAway)
            link.socket = nil
        }
    }

    // MARK: the bridge

    func handle(_ body: Any) async -> [String: Any] {
        switch B.Request.parse(body) {
        case .list?: return await list()
        case let .open(macFp, controllerKey, mode, sessionId)?:
            return await open(macFp: macFp, controllerKey: controllerKey, mode: mode, sessionId: sessionId)
        case let .rpc(connectionId, request)?: return await rpc(connectionId: connectionId, request: request)
        case let .peerStatus(macFp)?: return await peerStatus(macFp: macFp)
        case let .peerEnroll(macFp)?: return await peerEnroll(macFp: macFp)
        case let .openPeer(macFp, controllerKey, mode, sessionId)?:
            return await openPeer(macFp: macFp, controllerKey: controllerKey, mode: mode, sessionId: sessionId)
        case let .peerCancel(macFp)?:
            if let socket = peerWaiting.removeValue(forKey: macFp) {
                peerCancelled.insert(macFp)
                socket.close(.normalClosure)
            }
            return B.Reply.closed
        case let .close(connectionId)?:
            if let link = links.removeValue(forKey: connectionId) {
                link.resuming?.cancel()
                link.socket?.close(.normalClosure)
                link.socket = nil
            }
            return B.Reply.closed
        case nil:
            return B.Reply.failure(B.ErrorCode.invalid)
        }
    }

    /// The Macs registered here by QR whose pinned key names them. A device holding two registrations for one Mac uses the
    /// newest. Reading this never asks Face ID: the device key's public half is read from its blob.
    /// Presence only, for the https web portal (`ScreenWorkroomAppWorkspace`): no name, key or fingerprint leaves here.
    static func holdsDirectRegistration() -> Bool {
        ScreenMacStore.load().contains { ScreenWorkroomAppWorkspace.isDirect(communityID: $0.communityID, macFp: $0.id,
                                                                            macPublicKey: $0.macPublicKey, deviceID: $0.deviceID) }
    }

    /// The pinned Screen keys of the Macs registered here by QR, for checking an app-workspace statement the web portal
    /// carried (`ScreenAppWorkspaceStatement`). Reading this never asks Face ID.
    func pinnedMacs() -> [ScreenAppWorkspaceStatement.PinnedMac] {
        registered().prefix(B.maxMacs).map { .init(macFp: $0.macFp, publicKeyX963: $0.macPublicKey, name: $0.name) }
    }

    private func registered() -> [RegisteredMac] {
        let names = UserDefaults.standard.string(forKey: "screenControl.macDisplayNames") ?? "{}"
        var newest: [String: (SavedScreenMac, Date)] = [:]
        for mac in ScreenMacStore.load() where ScreenWorkroomAppWorkspace.isDirect(communityID: mac.communityID, macFp: mac.id,
                                                                                    macPublicKey: mac.macPublicKey, deviceID: mac.deviceID) {
            if let kept = newest[mac.id], kept.1 >= mac.registeredAt { continue }
            newest[mac.id] = (mac, mac.registeredAt)
        }
        return newest.values.sorted { $0.1 > $1.1 }.compactMap { mac, _ in
            guard let device = mac.deviceID, device.count == 32 else { return nil }
            let deviceFp = device.map { String(format: "%02x", $0) }.joined()
            let name = B.shownName(ScreenMacDisplayNames.displayName(json: names, id: mac.id, fallback: mac.macName)) ?? "Mac"
            return RegisteredMac(macFp: mac.id, deviceFp: deviceFp, macPublicKey: mac.macPublicKey, deviceKey: mac.deviceKey,
                                 authentication: mac.authentication, nearbyService: mac.nearbyService, name: name)
        }
    }

    private func list() async -> [String: Any] {
        let macs = Array(registered().prefix(B.maxMacs))
        guard !macs.isEmpty else { return B.Reply.list([]) }
        let found = await Self.browse(macs, within: Self.listBrowse)
        return B.Reply.list(macs.map {
            B.MacRow(macFp: $0.macFp, name: $0.name,
                     discovery: B.discovery(advertised: found.workroom[$0.macFp] != nil, screenSeen: found.screenSeen.contains($0.macFp)))
        })
    }

    // MARK: reaching the Mac (no Face ID here)

    private var rememberedOrigins: [String: String] {
        get { B.RememberedOrigins.decode(UserDefaults.standard.string(forKey: B.RememberedOrigins.key)) }
        set { UserDefaults.standard.set(B.RememberedOrigins.encode(newValue), forKey: B.RememberedOrigins.key) }
    }

    /// The Mac run each session was made on, kept across a relaunch (`B.SessionHosts`): a rebind tells a restarted Mac
    /// (before Face ID) from a session that ended while the Mac kept running (2026-12-12). Oldest first; past the limit the
    /// least recently recorded session is dropped (a claim or a rebind records), never one picked by its id.
    private var sessionHosts: [B.SessionHosts.Entry] {
        get {
            let defaults = UserDefaults.standard
            if let text = defaults.string(forKey: B.SessionHosts.key) { return B.SessionHosts.decode(text) }
            return B.SessionHosts.decodeLegacy(defaults.string(forKey: B.SessionHosts.legacyKey))
        }
        set {
            UserDefaults.standard.set(B.SessionHosts.encode(newValue), forKey: B.SessionHosts.key)
            UserDefaults.standard.removeObject(forKey: B.SessionHosts.legacyKey)
        }
    }

    private func recordSessionHost(_ sessionId: String, digest: String) {
        sessionHosts = B.SessionHosts.recording(sessionId, digest: digest, in: sessionHosts)
    }

    private func forgetSessionHost(_ sessionId: String) {
        let hosts = sessionHosts
        guard B.SessionHosts.recorded(sessionId, in: hosts) != nil else { return }
        sessionHosts = B.SessionHosts.forgetting(sessionId, in: hosts)
    }

    /// The address it answered on last, then what Bonjour advertises. The first Mac that proves itself wins.
    private func reach(_ mac: RegisteredMac) async -> Result<Socket, B.OpenFailure> {
        var failure: B.OpenFailure?
        var tried = Set<String>()
        for origin in B.candidateOrigins(remembered: rememberedOrigins[mac.macFp], advertised: nil) {
            tried.insert(origin)
            switch await dial(origin, mac) {
            case .success(let socket): return .success(socket)
            case .failure(let reason): failure = B.stronger(failure, reason)
            }
        }
        let found = await Self.browse([mac], within: Self.openBrowse)
        let candidates = B.candidateOrigins(remembered: nil, advertised: found.workroom[mac.macFp]).filter { !tried.contains($0) }
        if candidates.isEmpty {
            let none = B.noAddressFailure(screenSeen: found.screenSeen.contains(mac.macFp))
            return .failure(failure == nil || failure == .unreachable ? none : failure ?? none)
        }
        for origin in candidates {
            switch await dial(origin, mac) {
            case .success(let socket): return .success(socket)
            case .failure(let reason): failure = B.stronger(failure, reason)
            }
        }
        return .failure(failure ?? .unreachable)
    }

    /// One connection: hello, the Mac's signed challenge checked against the key pinned at registration, the sealed channel.
    private func dial(_ origin: String, _ mac: RegisteredMac) async -> Result<Socket, B.OpenFailure> {
        guard D.parseOrigin(origin) != nil, let url = URL(string: origin + D.wsPath) else { return .failure(.unreachable) }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil; configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = 15
        let session = URLSession(configuration: configuration, delegate: ScreenWorkroomNoRedirects(), delegateQueue: nil)
        // No Origin header: the Mac refuses any request that carries one (a browser page on the LAN cannot knock).
        let task = session.webSocketTask(with: URLRequest(url: url))
        task.maximumMessageSize = 8 + D.Limits.maxPlaintextBytes + 16
        let dialedAt = ContinuousClock.now
        task.resume()
        func give(_ reason: B.OpenFailure) -> Result<Socket, B.OpenFailure> {
            task.cancel(with: .goingAway, reason: nil)
            session.invalidateAndCancel()
            return .failure(reason)
        }
        let ephemeral = Curve25519.KeyAgreement.PrivateKey()
        let hello = ScreenWorkroomHello.fresh(screenFp: mac.macFp, clientEphemeral: ephemeral.publicKey)
        do {
            try await task.send(.string(String(decoding: hello.json(), as: UTF8.self)))
        } catch {
            return give(.unreachable)
        }
        guard let first = await Self.receive(task, within: Self.handshakeTimeout) else { return give(.unreachable) }
        let text: Data
        switch first {
        case .string(let value): text = Data(value.utf8)
        case .data(let value): text = value
        @unknown default: return give(.macUnverified)
        }
        guard text.count <= D.Limits.maxHandshakeTextBytes else { return give(.macUnverified) }
        // Unsigned: a hint that this Mac cannot answer now, never shown as the Mac's word.
        if (try? ScreenWorkroomUnavailable.parse(text)) != nil { return give(.macUnavailable) }
        guard let challenge = try? ScreenWorkroomChallenge.parse(text),
              let transcript = try? D.verifyChallenge(hello: hello, challenge: challenge, macPublicKeyX963: mac.macPublicKey,
                                                      dialedOrigin: origin, now: Date()) else {
            log.notice("screen workroom: the Mac's statement did not verify")
            return give(.macUnverified)
        }
        guard let keys = try? D.channelKeys(privateKey: ephemeral, peerPublicKey: challenge.hostEph, nonce: hello.nonce, transcriptHash: transcript),
              let channel = try? ScreenWorkroomChannel(role: .phone, keys: keys) else { return give(.macUnverified) }
        rememberedOrigins[mac.macFp] = origin
        return .success(Socket(session: session, task: task, channel: channel, challenge: challenge, transcriptHash: transcript, origin: origin,
                               dialedAt: dialedAt))
    }

    nonisolated static func receive(_ task: URLSessionWebSocketTask, within limit: Duration) async -> URLSessionWebSocketTask.Message? {
        await withTaskGroup(of: URLSessionWebSocketTask.Message?.self) { group in
            group.addTask { try? await task.receive() }
            group.addTask { try? await Task.sleep(for: limit); return nil }
            let first = await group.next() ?? nil
            group.cancelAll()
            if first == nil { task.cancel(with: .goingAway, reason: nil) }
            return first
        }
    }

    /// Both services for a bounded moment: `_atzworkroom` (with its TXT) per Mac, and whether that Mac's Screen is visible.
    nonisolated static func browse(_ macs: [RegisteredMac], within limit: Duration) async -> Discovered {
        var workroomNames: [String: String] = [:], screenNames: [String: String] = [:]
        for mac in macs {
            if let name = D.bonjourInstanceName(macFingerprint: mac.macFp) { workroomNames[name] = mac.macFp }
            if let name = mac.nearbyService { screenNames[name] = mac.macFp }
        }
        let wanted = Set(workroomNames.values)
        guard !wanted.isEmpty else { return Discovered() }
        let workroomBrowser = NWBrowser(for: .bonjourWithTXTRecord(type: D.bonjourServiceType, domain: nil), using: .tcp)
        let screenBrowser = NWBrowser(for: .bonjour(type: ScreenNearby.serviceType, domain: nil), using: .tcp)
        let state = OSAllocatedUnfairLock(initialState: (found: Discovered(), settled: false))
        let wantedWorkroom = workroomNames, wantedScreen = screenNames
        return await withCheckedContinuation { (continuation: CheckedContinuation<Discovered, Never>) in
            @Sendable func finish() {
                let result: Discovered? = state.withLock { current in
                    guard !current.settled else { return nil }
                    current.settled = true
                    return current.found
                }
                guard let result else { return }
                workroomBrowser.cancel(); screenBrowser.cancel()
                continuation.resume(returning: result)
            }
            workroomBrowser.browseResultsChangedHandler = { results, _ in
                var seen: [String: D.BonjourTXT] = [:]
                for result in results {
                    guard case .service(let name, _, _, _) = result.endpoint, let mac = wantedWorkroom[name],
                          case .bonjour(let record) = result.metadata, let txt = D.parseBonjourTXT(record.dictionary) else { continue }
                    seen[mac] = txt
                }
                let advertised = seen
                let complete = state.withLock { current -> Bool in
                    current.found.workroom.merge(advertised) { _, new in new }
                    return Set(current.found.workroom.keys).isSuperset(of: wanted)
                }
                if complete { finish() }
            }
            screenBrowser.browseResultsChangedHandler = { results, _ in
                var seen = Set<String>()
                for result in results {
                    if case .service(let name, _, _, _) = result.endpoint, let mac = wantedScreen[name] { seen.insert(mac) }
                }
                let visible = seen
                state.withLock { current in current.found.screenSeen.formUnion(visible) }
            }
            workroomBrowser.start(queue: .global(qos: .userInitiated))
            screenBrowser.start(queue: .global(qos: .userInitiated))
            Task {
                try? await Task.sleep(for: limit)
                finish()
            }
        }
    }

    /// A Mac that proved itself and whose own precheck lets this phone in: `reach` for an open, or the one address an
    /// approval re-dials. No Face ID here.
    private func prechecked(_ mac: RegisteredMac, at origin: String? = nil) async -> Result<Socket, B.OpenFailure> {
        let reached: Result<Socket, B.OpenFailure>
        if let origin { reached = await dial(origin, mac) } else { reached = await reach(mac) }
        let socket: Socket
        switch reached {
        case .success(let ready): socket = ready
        case .failure(let reason): return .failure(reason)
        }
        // The Mac's own answer before any Face ID: a phone switched off there is told so without a prompt.
        do { try await socket.send(ScreenWorkroomPrecheck(deviceFp: mac.deviceFp).json()) } catch {
            socket.close(.goingAway)
            return .failure(.macUnavailable)
        }
        guard case .precheckResult(let precheck)? = await socket.nextSealed(within: Self.sealedTimeout) else {
            socket.close(.goingAway)
            return .failure(.macUnavailable)
        }
        if !precheck.ok {
            socket.close(.normalClosure)
            return .failure(precheck.reason.flatMap(B.OpenFailure.init(precheck:)) ?? .macUnavailable)
        }
        return .success(socket)
    }

    // MARK: 「등록된 Mac에서 설정 받기」 (2026-12-17)

    /// No Face ID, nothing signed: ask each registered Mac (the tapped one first) for the app workspace its phone-connection QR
    /// would name. The answer comes over the channel `dial` bound to the Mac's pinned Screen key, so neither the page nor another
    /// device on the Wi‑Fi chooses the backend. An older Mac closes on the request (1002): 「unsupported」. Only a person's tap in
    /// the missing-workspace alert calls this; the switch is a second tap in the confirmation.
    func appWorkspace(preferring macFp: String?) async -> ScreenWorkroomAppWorkspace.FromMac {
        guard !opening else { return .unreachable }
        var macs = Array(registered().prefix(B.maxMacs))
        if let macFp, let index = macs.firstIndex(where: { $0.macFp == macFp }) { macs.insert(macs.remove(at: index), at: 0) }
        var outcomes: [ScreenWorkroomAppWorkspace.FromMac] = []
        for mac in macs {
            let outcome = await appWorkspace(from: mac)
            if case .found = outcome { return outcome }
            outcomes.append(outcome)
        }
        return .combine(outcomes)
    }

    private func appWorkspace(from mac: RegisteredMac) async -> ScreenWorkroomAppWorkspace.FromMac {
        let socket: Socket
        switch await prechecked(mac) {
        case .success(let ready): socket = ready
        case .failure(.notAdvertised), .failure(.macUnavailable), .failure(.unreachable), .failure(.macUnverified): return .unreachable
        case .failure(let reason): return .refused(reason, macName: mac.name)
        }
        defer { socket.close(.normalClosure) }
        do { try await socket.send(ScreenWorkroomWorkspaceQuery().json()) } catch { return .unsupported(macName: mac.name) }
        guard case .workspaceInfo(let info)? = await socket.nextSealed(within: Self.sealedTimeout) else { return .unsupported(macName: mac.name) }
        guard let config = info.workspace else { return .none(macName: mac.name) }
        return .found(config, macName: mac.name)
    }

    // MARK: open (the one place Face ID is asked)

    private func open(macFp: String, controllerKey: Data, mode: D.Mode, sessionId: String?) async -> [String: Any] {
        guard !opening else { return B.Reply.refused(.macUnavailable) }
        guard let mac = registered().first(where: { $0.macFp == macFp }) else { return B.Reply.refused(.notRegistered) }
        // A page that reloaded while its connection lives: the same session, the same key, no new Face ID.
        if mode == .rebind, let live = links.values.first(where: { link in
            link.mac.macFp == macFp && link.sessionId == sessionId && link.fate == .keep && !link.reauthDue && link.resumeToken != nil
                && D.constantTimeEqual(link.controllerKey, controllerKey)
        }), let sessionId {
            live.lastUsed = .now
            return B.Reply.rebound(connectionId: live.connectionId, sessionId: sessionId, policy: live.policy)
        }
        opening = true
        defer { opening = false }

        var socket: Socket
        switch await prechecked(mac) {
        case .success(let ready): socket = ready
        case .failure(let reason): return B.Reply.refused(reason)
        }
        // A rebind to another run of the Mac (a new relay host key) can only come back `session-unknown`: say so before
        // Face ID, so the page opens a new session on the same tap with the one Face ID (2026-12-12).
        let rebindHost: B.RebindHost = mode == .rebind && sessionId != nil
            ? B.rebindHost(recorded: B.SessionHosts.recorded(sessionId!, in: sessionHosts), current: socket.challenge.hostKey)
            : .unknown
        if rebindHost == .restarted, let sessionId {
            socket.close(.normalClosure)
            forgetSessionHost(sessionId)
            log.notice("screen workroom: the Mac's Workroom restarted; the rebind was not attempted")
            return B.Reply.refused(.macRestarted)
        }
        // Face ID needs the app in front; a tap from the page is one.
        guard UIApplication.shared.applicationState == .active else {
            socket.close(.goingAway)
            return B.Reply.refused(.faceIdCancelled)
        }
        let signer: FaceIDApprovedSigner
        do {
            signer = try await FaceIDApprovedSigner.approve(dataRepresentation: mac.deviceKey, reason: "\(mac.name)의 워크룸(AI 작업)을 엽니다",
                                                           authentication: mac.authentication,
                                                           policy: PhoneUnlock.policy(at: .workroomOpen, key: mac.authentication) ?? .deviceOwnerAuthenticationWithBiometrics,
                                                           window: .shared) // one Face ID covers this Mac's 「화면 보기」 too: 5 min, foreground only
        } catch {
            socket.close(.goingAway)
            return B.Reply.refused(B.faceIDFailure(error))
        }
        guard D.deviceFingerprint(x963: signer.publicKey.x963Representation) == mac.deviceFp else {
            socket.close(.goingAway)
            return B.Reply.refused(.faceIdUnavailable)
        }
        // Face ID passed, and its one signature is still unspent. The Mac closes a pre-auth connection 45 s after admitting it
        // (a first scan that failed, a phone on a stand), and nothing read the socket while the prompt was up: a connection too
        // old to sign on is re-dialed once, at the same address, to the same Mac run, with a fresh precheck, and the one
        // signature covers that connection's transcript. Every failure drops the approval (the signer's context dies with it)
        // and is the Mac's side, never 「Face ID를 쓸 수 없습니다」.
        var approval = B.ApprovedOpen(macFp: mac.macFp, deviceFp: mac.deviceFp, controllerKey: controllerKey, mode: mode, sessionId: sessionId,
                                      origin: socket.origin, hostId: socket.challenge.hostId, hostKey: socket.challenge.hostKey,
                                      backgroundEntries: backgroundEntries, approvedAt: .now)
        switch await signable(socket, mac: mac, approval: &approval) {
        case .success(let ready): socket = ready
        case .failure(let reason): return B.Reply.refused(reason)
        }
        guard !socket.closed else {
            socket.close(.goingAway)
            return B.Reply.refused(.macUnavailable)
        }
        let authorize: ScreenWorkroomAuthorize
        do {
            let authority = try approval.authority(transcriptHash: socket.transcriptHash, hostId: socket.challenge.hostId,
                                                   hostKey: socket.challenge.hostKey)
            let signature = try await signer.signature(for: authority).rawRepresentation
            authorize = try ScreenWorkroomAuthorize(deviceKey: signer.publicKey.x963Representation, controllerKey: controllerKey, mode: mode,
                                                    sessionId: sessionId, sig: signature)
        } catch {
            socket.close(.goingAway)
            return B.Reply.refused(.faceIdUnavailable)
        }
        do { try await socket.send(authorize.json()) } catch {
            socket.close(.goingAway)
            return B.Reply.refused(.macUnavailable)
        }
        return finishOpen(await socket.nextSealed(within: Self.sealedTimeout), socket: socket, mac: mac, controllerKey: controllerKey,
                          mode: mode, sessionId: sessionId, rebindHost: rebindHost)
    }

    /// The Mac's answer to an authorize (local Face ID or a designated device's approval): the link, or why not.
    private func finishOpen(_ answer: ScreenWorkroomSealed?, socket: Socket, mac: RegisteredMac, controllerKey: Data, mode: D.Mode,
                            sessionId: String?, rebindHost: B.RebindHost) -> [String: Any] {
        switch answer {
        case .authorized(let authorized)?:
            let matches = authorized.mode == mode && (mode == .new
                ? authorized.pairing?.hostId == socket.challenge.hostId
                : authorized.sessionId == sessionId)
            guard matches else {
                socket.close(.goingAway)
                return B.Reply.refused(.macUnavailable)
            }
            let link = Link(connectionId: B.newConnectionId(), mac: mac, controllerKey: controllerKey, sessionId: mode == .rebind ? sessionId : nil,
                            resumeToken: authorized.resumeToken, policy: authorized.policy, socket: socket)
            adopt(link)
            if mode == .rebind, let sessionId { recordSessionHost(sessionId, digest: link.hostKeyDigest) }
            startReading(socket, for: link)
            return B.Reply.opened(connectionId: link.connectionId, authorized: authorized)
        case .refused(let refused)?:
            socket.close(.normalClosure)
            let failure = mode == .rebind ? B.rebindRefusal(refused.reason, host: rebindHost) : B.OpenFailure(refused.reason)
            if mode == .rebind, refused.reason == .sessionUnknown, let sessionId { forgetSessionHost(sessionId) }
            return B.Reply.refused(failure)
        default:
            socket.close(.goingAway)
            return B.Reply.refused(.macUnavailable)
        }
    }

    // MARK: cross-device approval (2026-12-17, docs/claude/screen-workroom.md 「다른 기기에서 승인」)
    //
    // The possession key: a second Secure Enclave key per Mac that needs no biometrics (`.privateKeyUsage`, this device only).
    // It proves this registered phone asks; it opens nothing alone. The Mac accepts it only after one Face ID signature of
    // the device key bound it (`peer-enroll`), and only together with a designated device's own Face ID / Touch ID approval.

    private static let possessionService = "com.intenet.agentstoz.screen-workroom.possession.v1"

    private func possessionQuery(_ mac: RegisteredMac) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.possessionService,
         kSecAttrAccount as String: mac.macFp + ":" + mac.deviceFp]
    }

    /// The stored key blob (an encrypted Secure Enclave reference, usable only on this device), or nil.
    private func possessionKey(_ mac: RegisteredMac) -> SecureEnclave.P256.Signing.PrivateKey? {
        var query = possessionQuery(mac)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let blob = item as? Data, blob.count <= 4096 else { return nil }
        return try? SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob)
    }

    private func storePossessionKey(_ key: SecureEnclave.P256.Signing.PrivateKey, for mac: RegisteredMac) -> Bool {
        let query = possessionQuery(mac)
        SecItemDelete(query as CFDictionary)
        var item = query
        item[kSecValueData as String] = key.dataRepresentation
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    private static func newPossessionKey() -> SecureEnclave.P256.Signing.PrivateKey? {
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, nil) else { return nil }
        return try? SecureEnclave.P256.Signing.PrivateKey(compactRepresentable: false, accessControl: access)
    }

    /// No Face ID: ask the Mac whether it can open for this phone on another device's approval. An older Mac closes on the
    /// unknown message (1002) and reads as 「not supported」; so does any failure to reach it.
    private func peerStatus(macFp: String) async -> [String: Any] {
        let unsupported = B.Reply.peerStatus(supported: false, enrolled: false, approvers: false)
        guard !opening, let mac = registered().first(where: { $0.macFp == macFp }) else { return unsupported }
        guard case .success(let socket) = await prechecked(mac) else { return unsupported }
        defer { socket.close(.normalClosure) }
        let hash = possessionKey(mac).flatMap { D.deviceFingerprint(x963: $0.publicKey.x963Representation) }
        guard let query = try? ScreenWorkroomPeerQuery(possessionKeyHash: hash) else { return unsupported }
        do { try await socket.send(query.json()) } catch { return unsupported }
        guard case .peerInfo(let info)? = await socket.nextSealed(within: Self.sealedTimeout) else { return unsupported }
        return B.Reply.peerStatus(supported: true, enrolled: info.enrolled && hash != nil, approvers: info.approvers)
    }

    /// 「다른 기기 승인 준비」: the one local Face ID. The device key signs the binding of a new possession key to this
    /// connection's transcript; the key is kept here only once the Mac said `enrolled`.
    private func peerEnroll(macFp: String) async -> [String: Any] {
        guard !opening else { return B.Reply.refused(.macUnavailable) }
        guard let mac = registered().first(where: { $0.macFp == macFp }) else { return B.Reply.refused(.notRegistered) }
        opening = true
        defer { opening = false }
        guard UIApplication.shared.applicationState == .active else { return B.Reply.refused(.faceIdCancelled) }
        guard let possession = Self.newPossessionKey() else { return B.Reply.refused(.faceIdUnavailable) }
        let signer: FaceIDApprovedSigner
        do {
            signer = try await FaceIDApprovedSigner.approve(dataRepresentation: mac.deviceKey,
                                                           reason: "\(mac.name)의 워크룸을 다른 기기 승인으로도 열 수 있게 준비합니다",
                                                           authentication: mac.authentication, policy: .deviceOwnerAuthenticationWithBiometrics)
        } catch {
            return B.Reply.refused(B.faceIDFailure(error))
        }
        guard D.deviceFingerprint(x963: signer.publicKey.x963Representation) == mac.deviceFp else { return B.Reply.refused(.faceIdUnavailable) }
        // Dialed after Face ID, so the 45 s pre-auth limit never runs during the prompt; the signer signs once.
        let socket: Socket
        switch await prechecked(mac) {
        case .success(let ready): socket = ready
        case .failure(let reason): return B.Reply.refused(reason)
        }
        defer { socket.close(.normalClosure) }
        let enroll: ScreenWorkroomPeerEnroll
        do {
            let bytes = try D.peerEnrollBytes(screenFp: mac.macFp, transcriptHash: socket.transcriptHash, hostId: socket.challenge.hostId,
                                              hostKey: socket.challenge.hostKey, deviceFp: mac.deviceFp,
                                              possessionKey: possession.publicKey.x963Representation)
            let signature = try await signer.signature(for: bytes).rawRepresentation
            enroll = try ScreenWorkroomPeerEnroll(deviceKey: signer.publicKey.x963Representation,
                                                  possessionKey: possession.publicKey.x963Representation, sig: signature)
        } catch {
            return B.Reply.refused(.faceIdUnavailable)
        }
        do { try await socket.send(enroll.json()) } catch { return B.Reply.refused(.macUnavailable) }
        switch await socket.nextSealed(within: Self.sealedTimeout) {
        case .peerEnrolled?:
            return storePossessionKey(possession, for: mac) ? B.Reply.closed : B.Reply.refused(.macUnavailable)
        case .refused(let refused)?:
            return B.Reply.refused(B.OpenFailure(refused.reason))
        default:
            return B.Reply.refused(.peerUnsupported)
        }
    }

    /// 「다른 기기에서 승인」: `open` without Face ID here. The possession key signs this connection's peer authority; the Mac
    /// puts the open out to its designated approvers and answers `authorized` or `refused` within its 90 s window. The page's
    /// `peer-cancel` closes the socket (the Mac revokes the challenge). Nothing here is resent.
    private func openPeer(macFp: String, controllerKey: Data, mode: D.Mode, sessionId: String?) async -> [String: Any] {
        guard !opening else { return B.Reply.refused(.macUnavailable) }
        guard let mac = registered().first(where: { $0.macFp == macFp }) else { return B.Reply.refused(.notRegistered) }
        guard let possession = possessionKey(mac) else { return B.Reply.refused(.peerNotEnrolled) }
        // Like `peerEnroll`: nothing is started for a page while the app is not in front (review 2026-12-17).
        guard UIApplication.shared.applicationState == .active else { return B.Reply.refused(.peerCancelled) }
        opening = true
        defer { opening = false; peerWaiting[macFp] = nil; peerCancelled.remove(macFp) }
        let socket: Socket
        switch await prechecked(mac) {
        case .success(let ready): socket = ready
        case .failure(let reason): return B.Reply.refused(reason)
        }
        let rebindHost: B.RebindHost = mode == .rebind && sessionId != nil
            ? B.rebindHost(recorded: B.SessionHosts.recorded(sessionId!, in: sessionHosts), current: socket.challenge.hostKey)
            : .unknown
        if rebindHost == .restarted, let sessionId {
            socket.close(.normalClosure)
            forgetSessionHost(sessionId)
            return B.Reply.refused(.macRestarted)
        }
        let authorize: ScreenWorkroomPeerAuthorize
        do {
            let bytes = try D.peerAuthorityBytes(screenFp: mac.macFp, transcriptHash: socket.transcriptHash, hostId: socket.challenge.hostId,
                                                 hostKey: socket.challenge.hostKey, deviceFp: mac.deviceFp,
                                                 possessionKey: possession.publicKey.x963Representation, controllerKey: controllerKey,
                                                 mode: mode, sessionId: sessionId)
            authorize = try ScreenWorkroomPeerAuthorize(possessionKey: possession.publicKey.x963Representation, controllerKey: controllerKey,
                                                        mode: mode, sessionId: sessionId, sig: try possession.signature(for: bytes).rawRepresentation)
        } catch {
            socket.close(.goingAway)
            return B.Reply.refused(.peerNotEnrolled)
        }
        do { try await socket.send(authorize.json()) } catch {
            socket.close(.goingAway)
            return B.Reply.refused(.macUnavailable)
        }
        peerWaiting[macFp] = socket
        let first = await socket.nextSealed(within: Self.sealedTimeout)
        guard case .peerPending(let pending)? = first else {
            if first == nil { socket.close(.goingAway); return B.Reply.refused(peerCancelled.contains(macFp) ? .peerCancelled : .peerUnsupported) }
            return finishOpen(first, socket: socket, mac: mac, controllerKey: controllerKey, mode: mode, sessionId: sessionId, rebindHost: rebindHost)
        }
        // The Mac's window (90 s from its clock) and a margin; the Mac answers `refused` itself when it ends.
        let left = max(0, pending.expiresAt - Int64(Date().timeIntervalSince1970 * 1000))
        let answer = await socket.nextSealed(within: .milliseconds(min(left, 120_000) + 15_000))
        if answer == nil {
            socket.close(.goingAway)
            return B.Reply.refused(peerCancelled.contains(macFp) ? .peerCancelled : .macUnavailable)
        }
        return finishOpen(answer, socket: socket, mac: mac, controllerKey: controllerKey, mode: mode, sessionId: sessionId, rebindHost: rebindHost)
    }

    /// The connection the one signature goes on: this one while it is young enough, else one re-dial. It never asks Face ID,
    /// signs or sends the authorize; from the authorize on nothing is re-dialed or resent.
    private func signable(_ first: Socket, mac: RegisteredMac, approval: inout B.ApprovedOpen) async -> Result<Socket, B.OpenFailure> {
        var socket = first
        while true {
            let now = ContinuousClock.now
            // Right after Face ID the app can still be `.inactive`; only the background drops the approval, including a trip
            // there and back during the re-dial.
            let step = approval.next(connectionAge: now - socket.dialedAt, connectionGone: socket.gone,
                                     foreground: inFront(approval), now: now)
            switch step {
            case .sign:
                return .success(socket)
            case .refuse(let reason):
                socket.close(.goingAway)
                return .failure(reason)
            case .redial:
                // Before `authorized` a close only means no session was made; it frees the Mac's pre-auth slot first.
                socket.close(.goingAway)
                log.notice("screen workroom: the pre-auth connection outlived Face ID; re-dialing once")
                switch await prechecked(mac, at: approval.origin) {
                case .failure(let reason):
                    // Suspended in the background mid re-dial, the socket timed out: that is the person leaving, not the Mac.
                    return .failure(approval.failedRedial(reason, inFront: inFront(approval)))
                case .success(let fresh):
                    guard approval.matches(origin: fresh.origin, hostId: fresh.challenge.hostId, hostKey: fresh.challenge.hostKey) else {
                        fresh.close(.goingAway)
                        return .failure(.macUnavailable)
                    }
                    socket = fresh
                }
            }
        }
    }

    private func inFront(_ approval: B.ApprovedOpen) -> Bool {
        approval.inFront(inBackground: UIApplication.shared.applicationState == .background, backgroundEntries: backgroundEntries)
    }

    /// A rebind supersedes the session's older connections here; at most a few are kept.
    private func adopt(_ link: Link) {
        if let sessionId = link.sessionId {
            for (id, old) in links where old.mac.macFp == link.mac.macFp && old.sessionId == sessionId {
                old.resuming?.cancel()
                old.socket?.close(.goingAway)
                links[id] = nil
            }
        }
        links[link.connectionId] = link
        while links.count > Self.maxLinks, let oldest = links.values.min(by: { $0.lastUsed < $1.lastUsed }) {
            oldest.resuming?.cancel()
            oldest.socket?.close(.goingAway)
            links[oldest.connectionId] = nil
        }
    }

    // MARK: rpc

    private func rpc(connectionId: String, request: ScreenWorkroomRpcRequest) async -> [String: Any] {
        guard let link = links[connectionId] else { return B.Reply.failure(B.ErrorCode.reauth) }
        if let code = B.errorCode(for: link.fate) { return B.Reply.failure(code) }
        if link.reauthDue { return B.Reply.failure(B.ErrorCode.reauth) }
        link.lastUsed = .now
        guard let socket = await connected(link) else {
            if let code = B.errorCode(for: link.fate) { return B.Reply.failure(code) }
            return B.Reply.failure(link.reauthDue ? B.ErrorCode.reauth : B.ErrorCode.notSent)
        }
        guard socket.pending[request.id] == nil, let plaintext = try? request.json() else { return B.Reply.failure(B.ErrorCode.invalid) }
        let slot = Slot()
        socket.pending[request.id] = slot
        let written = Written()
        do {
            try await socket.send(plaintext, written: written)
        } catch {
            socket.pending[request.id] = nil
            slot.finish(nil)
            if !written.value { return B.Reply.failure(B.ErrorCode.notSent) }
            socket.close(.goingAway)
            return B.Reply.failure(B.errorCode(for: link.fate) ?? B.ErrorCode.outcomeUnknown)
        }
        let timeout = Task { @MainActor [weak socket] in
            try? await Task.sleep(for: Self.rpcTimeout)
            guard !Task.isCancelled, let socket, let waiting = socket.pending.removeValue(forKey: request.id) else { return }
            waiting.finish(nil)
            // Nothing for this long: the socket is gone in all but name. The session stays on the Mac for a resume.
            socket.close(.goingAway)
        }
        let response = await slot.wait()
        timeout.cancel()
        guard let response else { return B.Reply.failure(B.errorCode(for: link.fate) ?? B.ErrorCode.outcomeUnknown) }
        if request.method == "claim", let claimed = B.claimedSessionId(response) {
            link.sessionId = claimed
            recordSessionHost(claimed, digest: link.hostKeyDigest)
        }
        return B.Reply.rpc(response)
    }

    /// The link's live socket, or one resumed silently with the resume token (once, however many requests wait for it).
    private func connected(_ link: Link) async -> Socket? {
        if let socket = link.socket, !socket.closed { return socket }
        if let resuming = link.resuming { return await resuming.value }
        let attempt = Task { @MainActor in await self.resume(link) }
        link.resuming = attempt
        let socket = await attempt.value
        if link.resuming == attempt { link.resuming = nil }
        return socket
    }

    private func resume(_ link: Link) async -> Socket? {
        guard let sessionId = link.sessionId, let token = link.resumeToken else {
            link.reauthDue = true
            return nil
        }
        guard case .success(let socket) = await reach(link.mac) else { return nil }
        guard !Task.isCancelled, links[link.connectionId] === link else {
            socket.close(.goingAway)
            return nil
        }
        do { try await socket.send(ScreenWorkroomResume(deviceFp: link.mac.deviceFp, sessionId: sessionId, resumeToken: token).json()) } catch {
            socket.close(.goingAway)
            return nil
        }
        switch await socket.nextSealed(within: Self.sealedTimeout) {
        case .resumed(let resumed)? where resumed.sessionId == sessionId:
            link.resumeToken = resumed.resumeToken
            link.policy = resumed.policy
            link.socket = socket
            startReading(socket, for: link)
            return socket
        case .refused(let refused)? where refused.reason == D.RefusalReason.sessionUnknown:
            // A Mac that restarted, or a rotation this phone never received: only Face ID tells them apart (a rebind).
            socket.close(.normalClosure)
            link.resumeToken = nil
            link.reauthDue = true
            return nil
        case .ended?:
            socket.close(.normalClosure)
            link.resumeToken = nil
            link.fate = .end
            return nil
        default:
            socket.close(.goingAway)
            return nil
        }
    }

    // MARK: reading

    private func startReading(_ socket: Socket, for link: Link) {
        socket.reader = Task { @MainActor [weak self, weak link] in
            while !socket.closed {
                guard let message = try? await socket.task.receive() else { break }
                guard case .data(let frame) = message, let plaintext = try? socket.channel.open(frame),
                      let sealed = try? ScreenWorkroomSealed.parseFromMac(plaintext) else {
                    // Anything else on an authenticated channel ends this connection (not the session).
                    socket.task.cancel(with: .protocolError, reason: nil)
                    break
                }
                switch sealed {
                case .rpcResult(let response): socket.pending.removeValue(forKey: response.id)?.finish(response)
                case .ended(let ended): socket.ended = ended.reason
                default:
                    socket.task.cancel(with: .protocolError, reason: nil)
                }
            }
            self?.socketClosed(socket, for: link)
        }
    }

    private func socketClosed(_ socket: Socket, for link: Link?) {
        let fate = D.sessionFate(ended: socket.ended, closeCode: socket.task.closeCode.rawValue)
        socket.close(.goingAway)
        guard let link else { return }
        if link.socket === socket { link.socket = nil }
        if fate != .keep {
            link.fate = fate
            link.resumeToken = nil
            log.notice("screen workroom: the Mac ended or lost the session")
        }
    }
}

private final class ScreenWorkroomNoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
