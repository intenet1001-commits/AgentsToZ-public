#if os(macOS) && !CORE_CHECKS
import CryptoKit
import Foundation
import Security
import XCTest
@testable import ScreenControlCore
@testable import ScreenHost

/// A runtime Screen's trust in memory: the shared record (as `ScreenCommunityAnchorKeychain` reads it) and every read.
private final class LifecycleTrust: @unchecked Sendable {
    var data: Data?, generation: String?, clock: TimeInterval = 100
    private(set) var reads = 0
    var pin: Data?
    lazy var cache: ScreenCommunityTrustCache = {
        let keychain = ScreenCommunityAnchorKeychain { [unowned self] _ in
            reads += 1
            guard let data, let generation else { return (errSecItemNotFound, nil) }
            return (errSecSuccess, [kSecValueData as String: data, kSecAttrGeneric as String: Data(generation.utf8)] as CFDictionary)
        }
        let cache = ScreenCommunityTrustCache(clock: { [unowned self] in clock }, readGeneration: { keychain.readGeneration() },
            resolve: { readPin in ScreenCommunityTrustCache.resolveRuntime(keychain: keychain, entitled: { true }, readPin: readPin) })
        cache.usePin { [unowned self] in ScreenCommunityTrustAnchor.pinRead { pin } }
        return cache
    }()
    func store(_ record: ScreenCommunityAnchorRecord?) {
        data = record.flatMap(ScreenCommunityTrustAnchor.serialize); generation = record.map { String($0.generation) }; clock += 1.1
    }
    nonisolated(unsafe) static let anchor: [String: Any] = ["origin": "https://fixture.workers.dev", "issuerPublicKey": "BBBrsAeK5pOokQ3HXnIBqqMzAhWIGKtuS6LZnsyhNn_W8xzzKVd7sTG1tTBYTuIlm6QVkBS9O5faAJmz1Tesvu8",
                                        "profileId": "51c574e8-2109-4065-92e0-66523c206fe8"]
    static func record(after previous: ScreenCommunityAnchorRecord? = nil, now: Int64 = 1) -> ScreenCommunityAnchorRecord {
        guard case .write(_, let next) = ScreenCommunityTrustAnchor.transition(previous, .confirm(anchor: anchor, now: now)) else { fatalError("confirm") }
        return next
    }
    static func cleared(_ record: ScreenCommunityAnchorRecord) -> ScreenCommunityAnchorRecord {
        guard case .write(_, let next) = ScreenCommunityTrustAnchor.transition(record, .reset(now: record.setAt + 1)) else { fatalError("reset") }
        return next
    }
    static func pin(_ record: ScreenCommunityAnchorRecord) -> Data? {
        ScreenCommunityTrustAnchor.serialize(ScreenCommunityAnchorPin(adoption: record.adoption, confirmedAt: 2, digest: record.digest ?? ""))
    }
}

/// A unified (Cloudflare) admission for a phone, signed by a test issuer, as UnifiedControllerSessionTests builds it.
private struct LifecycleAdmission {
    let issuer = P256.Signing.PrivateKey(), host = HostTestSigner(), ram = HostTestSigner()
    let now = Date(), profile = UUID().uuidString.lowercased(), community = UUID().uuidString.lowercased()
    var authority: ScreenCommunityAuthority { try! .init(origin: URL(string: "https://fixture.workers.dev")!, issuer: issuer.publicKey, profileID: profile) }
    func reply(_ kind: String, _ body: [String: Any]) throws -> CommunityAccessReply {
        let at = Int64(now.timeIntervalSince1970 * 1000), bytes = try JSONSerialization.data(withJSONObject: [2, kind, UUID().uuidString.lowercased(), at, body])
        let envelope = ScreenCommunityEnvelope(payload: ScreenCommunityRequest.base64(bytes),
            signature: ScreenCommunityRequest.base64(try issuer.signature(for: Data("agentstoz.community-access.response/v2\0".utf8) + bytes).rawRepresentation))
        return try .verify(envelope, authority: authority, now: now)
    }
    func authorization(kind: CommunityDeviceKind, receiving: Bool, operation: HostTestSigner) throws -> CommunityAuthorization {
        let at = Int64(now.timeIntervalSince1970 * 1000)
        let hostKey = receiving ? host.publicKey : HostTestSigner().publicKey
        let caps: [CommunityCapability] = receiving ? [.receiveView, .receiveControl] : [.screenView, .screenControl]
        return try reply("authorization", ["version": 1, "communityId": community, "profileId": profile, "enrollmentId": UUID().uuidString.lowercased(),
            "deviceId": UUID().uuidString.lowercased(), "deviceKind": kind.rawValue, "name": receiving ? "받는 Mac" : "주인 iPhone",
            "hostPublicKey": ScreenCommunityRequest.base64(hostKey.x963Representation), "publicKey": ScreenCommunityRequest.base64(operation.publicKey.x963Representation),
            "biometricPublicKey": ScreenCommunityRequest.base64(HostTestSigner().publicKey.x963Representation), "controlKey": NSNull(), "agentDeviceId": NSNull(),
            "capabilities": caps.map(\.rawValue), "revision": 1, "keyEpoch": 1, "issuedAt": at, "expiresAt": at + 90_000]).authorization(authority: authority, now: now)
    }
    func phone() async throws -> (receiver: CommunityAuthorization, admission: CommunityScreenAdmission) {
        let receiver = try authorization(kind: .desktop, receiving: true, operation: HostTestSigner())
        let sender = try authorization(kind: .mobile, receiving: false, operation: HostTestSigner())
        let at = Int64(now.timeIntervalSince1970 * 1000)
        let use = try reply("session", ["version": 1, "communityId": community, "enrollmentId": sender.body.enrollmentId, "sessionId": UUID().uuidString.lowercased(),
            "publicKey": ScreenCommunityRequest.base64(ram.publicKey.x963Representation), "capabilities": ["screen.view", "screen.control"], "revision": 1,
            "sequence": 0, "lastHumanAt": at, "idleExpiresAt": at + 3_600_000, "issuedAt": at, "expiresAt": at + 90_000]).session(for: sender, now: now)
        let binding = try CommunityScreenBinding(channelId: UUID().uuidString.lowercased(), clientConnectionId: UUID().uuidString.lowercased(),
                                                 hostConnectionId: UUID().uuidString.lowercased())
        let caller = try CommunityScreenClientHandshake(authority: authority, own: sender, session: use, target: receiver, signer: ram, channelId: binding.channelId,
                                                        connectionId: binding.clientConnectionId, requestedControl: true, now: now)
        let receiverHandshake = try CommunityScreenHostHandshake(authority: authority, own: receiver, signer: host, replay: .init()) { actual, session in
            guard actual.body == sender.body, session?.body.sessionId == use.body.sessionId else { throw HandshakeError.unknownDevice }
        }
        let answer = try await receiverHandshake.respond(caller.hello, binding: binding, now: now)
        let finished = try await caller.finish(answer.message, peerConnectionId: binding.hostConnectionId, now: now)
        _ = try await answer.pending.confirm(finished.message, now: now)
        return (receiver, finished.admission)
    }
}

/// A runtime Screen's community registration while it runs (Phase 1 B6): the watch only ever closes it, only Screen's
/// own confirmation opens it, a closed one leaves no listener, poller, session or socket behind, and a sealed or unmarked
/// environment has no watch at all. Nothing here opens the real Viewer socket or reads the keychain.
@MainActor
final class ScreenCommunityRegistrationLifecycleTests: XCTestCase {
    typealias L = ScreenCommunityAnchorLifecycle

    func testTheDecisionTable() {
        let record = LifecycleTrust.record(), digest = record.digest ?? ""
        let config = ScreenCommunityBundleConfiguration.parse(info: [ScreenCommunityBundleConfiguration.infoKey: LifecycleTrust.anchor])!
        let anchored = ScreenCommunityTrustResolution.anchored(config, digest: digest, adoption: 1)
        let readopted = ScreenCommunityTrustResolution.anchored(config, digest: digest, adoption: 2)
        let running = ScreenCommunityTrustCache.identity(anchored)
        XCTAssertEqual(running, digest + ":1")
        let gone: [ScreenCommunityTrustResolution] = [.unconfirmed(.absent), .unconfirmed(.provisional), .unconfirmed(.active), .unconfirmed(.cleared),
                                                      .unconfirmed(.unavailable), .none, .malformed, .sealed(config)]
        for trigger in [L.Trigger.watch, .confirmed] {
            XCTAssertEqual(L.decide(open: true, running: running, observed: anchored, trigger: trigger), .keep, "the same adoption stays open")
            for observed in gone {
                XCTAssertEqual(L.decide(open: true, running: running, observed: observed, trigger: trigger), .stop, "A→nil: \(observed)")
                XCTAssertEqual(L.decide(open: false, running: nil, observed: observed, trigger: trigger), .keep, "nothing to open: \(observed)")
            }
            XCTAssertEqual(L.decide(open: true, running: nil, observed: .unconfirmed(.provisional), trigger: trigger), .stop,
                           "opened while unconfirmed (a race at launch): closed")
        }
        XCTAssertEqual(L.decide(open: true, running: running, observed: readopted, trigger: .watch), .stop, "another adoption is a change: closed")
        XCTAssertEqual(L.decide(open: true, running: running, observed: readopted, trigger: .confirmed), .restart, "confirmed: reopened under it")
        XCTAssertEqual(L.decide(open: false, running: nil, observed: anchored, trigger: .watch), .keep, "nil→A never opens from the watch")
        XCTAssertEqual(L.decide(open: false, running: nil, observed: anchored, trigger: .confirmed), .start, "only Screen's own confirmation opens")
        XCTAssertNotNil(L.authority(anchored))
        XCTAssertNil(L.authority(.unconfirmed(.provisional)))
        XCTAssertNil(L.authority(.sealed(config)), "a seal is never opened from here")
    }

    func testASealedOrUnmarkedEnvironmentCreatesNoWatcherAndReadsNothing() throws {
        let trust = LifecycleTrust(), items = HostTestItems(), store = ScreenStore(items: items)
        try store.write("community-anchor-pin-v1", Data("not read".utf8))
        let seal = ScreenCommunityBundleConfiguration.infoKey, marker = ScreenCommunityBundleConfiguration.runtimeTrustKey
        for info: [String: Any] in [[seal: LifecycleTrust.anchor], [seal: "garbage"], [seal: LifecycleTrust.anchor, marker: "runtime"], [:], [marker: "Runtime"]] {
            XCTAssertNil(ScreenServiceEnvironment.runtimeCommunityTrust(info: info, cache: trust.cache, store: store), "\(info)")
        }
        XCTAssertEqual(trust.reads, 0)
        XCTAssertEqual(ScreenCommunityTrust.ownGroup(bundle: "com.intenet.agentstozbycs.screen"), ScreenStore.accessGroup,
                       "a runtime Screen's entitlement check names ScreenStore's own group")
        let rig = try HostRig(), service = rig.makeService()
        var opened = 0
        service.communityRegistrationOpener = { opened += 1; return true }
        service.startCommunityRegistration()
        XCTAssertFalse(service.communityAnchorWatching, "no watch without a runtime trust cache")
        service.communityAnchorTick(); service.communityAnchorConfirmed()
        XCTAssertEqual(opened, 0)
        XCTAssertFalse(service.communityRegistrationOpen)
        XCTAssertNil(service.communityAnchorRunning)
    }

    func testARuntimeEnvironmentReadsScreensOwnPinAndWatches() throws {
        let trust = LifecycleTrust(), items = HostTestItems(), record = LifecycleTrust.record()
        trust.store(record)
        let store = ScreenStore(items: items)
        let cache = try XCTUnwrap(ScreenServiceEnvironment.runtimeCommunityTrust(info: [ScreenCommunityBundleConfiguration.runtimeTrustKey: "runtime"],
                                                                                 cache: trust.cache, store: store))
        guard case .unconfirmed(.provisional) = cache.current() else { return XCTFail("no pin in ScreenStore yet") }
        try store.write("community-anchor-pin-v1", try XCTUnwrap(LifecycleTrust.pin(record)))
        cache.forget()
        guard case .anchored = cache.current() else { return XCTFail("Screen's own pin, from ScreenStore, anchors it") }
        let rig = try HostRig(), service = rig.makeService(communityTrust: cache)
        service.startCommunityRegistration()
        XCTAssertTrue(service.communityAnchorWatching, "a runtime environment watches")
        XCTAssertFalse(service.communityRegistrationOpen, "the test process itself is unmarked: no broker, socket or keychain")
    }

    func testNilToAOpensOnlyAfterScreensOwnConfirmation() throws {
        let trust = LifecycleTrust(), record = LifecycleTrust.record()
        trust.store(record)
        let rig = try HostRig(), service = rig.makeService(communityTrust: trust.cache)
        var opened = 0
        service.communityRegistrationOpener = { opened += 1; return true }
        service.communityAnchorTick()
        service.communityAnchorConfirmed()
        XCTAssertEqual(opened, 0, "unconfirmed: nothing opens, confirmed or not")
        XCTAssertNil(service.communityDirectoryAuthority)
        // The pin exists (as Slice C writes it), but the watch never opens: only the confirmation does.
        trust.pin = LifecycleTrust.pin(record); trust.cache.forget(); trust.clock += 1.1
        for _ in 0..<3 { service.communityAnchorTick(); trust.clock += 5 }
        XCTAssertEqual(opened, 0)
        service.communityAnchorConfirmed()
        XCTAssertEqual(opened, 1)
        XCTAssertTrue(service.communityRegistrationOpen)
        XCTAssertEqual(service.communityAnchorRunning, ScreenCommunityTrustCache.identity(trust.cache.current()))
        XCTAssertEqual(service.communityDirectoryAuthority?.profileID, "51c574e8-2109-4065-92e0-66523c206fe8", "the directory authority first")
        service.communityAnchorConfirmed(); service.communityAnchorTick()
        XCTAssertEqual(opened, 1, "the same adoption stays open")
    }

    func testAToNilClosesEverythingAndEndsAUnifiedSessionAsRevoked() async throws {
        let trust = LifecycleTrust(), record = LifecycleTrust.record()
        trust.store(record); trust.pin = LifecycleTrust.pin(record)
        let rig = try HostRig()
        rig.net.set(sampleNetwork(1, label: "집 Wi‑Fi"))
        let phone = HostTestSigner()
        try rig.seed(phones: [try rig.phone(phone)], ownerPhone: false)
        let community = LifecycleAdmission()
        let service = rig.makeService(directoryAuthority: community.authority, communityTrust: trust.cache)
        service.communityRegistrationOpener = { true }
        service.communityAnchorConfirmed()
        XCTAssertTrue(service.communityRegistrationOpen)
        await service.turnOn()
        XCTAssertTrue(service.isOn)
        // Receiving registered and a phone watching, then a unified session as the relay would hand it over.
        let (receiver, admission) = try await community.phone()
        service.unifiedAccessChanged(receiver, peers: [], held: false)
        XCTAssertTrue(service.unifiedReceivingRegistered)
        rig.liveness.noteRound(reaching: 1, watching: 1); service.pushLivenessChanged()
        let connection = try await connectUnified(rig, service, phone, access: admission)
        let started = await read(connection, until: isStarted)
        XCTAssertNotNil(started, "the unified session started")
        let pollRun = service.safetyPollRun

        // A→nil: this Mac's anchor is reset. The watch's next look closes the registration.
        trust.store(LifecycleTrust.cleared(record))
        service.communityAnchorTick()
        let ended = await ending(of: connection)
        XCTAssertEqual(ended, .reason(.revoked))
        XCTAssertNil(service.session)
        XCTAssertFalse(service.communityRegistrationOpen)
        XCTAssertNil(service.communityAnchorRunning)
        XCTAssertNil(service.communityDirectoryAuthority, "nothing is verified against the old authority")
        XCTAssertFalse(service.unifiedReceivingRegistered)
        XCTAssertGreaterThan(service.safetyPollRun, pollRun, "the safety poller stopped")
        XCTAssertTrue(service.communityDesktops.isEmpty)
        // Anchored again by the watch alone: still closed until Screen's own confirmation.
        let again = LifecycleTrust.record(after: LifecycleTrust.cleared(record), now: 5)
        trust.store(again); trust.pin = LifecycleTrust.pin(again); trust.cache.forget()
        service.communityAnchorTick()
        XCTAssertFalse(service.communityRegistrationOpen)
    }

    /// Security review 2026-11-10 (finding 2): a directory the old broker delivers after A→nil (its main-actor task was
    /// already queued) admits nobody, because nothing is left to have verified it against.
    func testALateDirectoryAfterAStopAdmitsNoPeer() throws {
        let trust = LifecycleTrust(), record = LifecycleTrust.record()
        trust.store(record); trust.pin = LifecycleTrust.pin(record)
        let community = LifecycleAdmission()
        let rig = try HostRig(), service = rig.makeService(directoryAuthority: community.authority, communityTrust: trust.cache)
        service.communityRegistrationOpener = { true }
        service.communityAnchorConfirmed()
        // A current, issuer-signed directory: this Mac and one other Mac that may control it.
        let issuer = P256.Signing.PrivateKey(), peerKey = P256.Signing.PrivateKey().publicKey
        let ownHost = P256.Signing.PrivateKey().publicKey, ownViewer = P256.Signing.PrivateKey().publicKey
        let at = Int64(Date().timeIntervalSince1970 * 1000)
        let own = UUID().uuidString.lowercased(), ownDevice = UUID().uuidString.lowercased(), cid = UUID().uuidString.lowercased(), profile = UUID().uuidString.lowercased()
        func row(_ enrollment: String, _ device: String, _ host: P256.Signing.PublicKey, _ viewer: P256.Signing.PublicKey) -> [Any] {
            [enrollment, device, "Mac", ScreenCommunityRequest.base64(host.x963Representation), ScreenCommunityRequest.base64(viewer.x963Representation),
             "control", false, 1, at - 1000, NSNull(), "mac"]
        }
        func signed(_ fields: [Any]) throws -> ScreenCommunityResponse {
            let bytes = try JSONSerialization.data(withJSONObject: [1 as Any] + fields)
            let signature = try issuer.signature(for: Data("agentstoz.screen-community.response/v1\0".utf8) + bytes)
            return try ScreenCommunityResponse.verify(ScreenCommunityEnvelope(payload: ScreenCommunityRequest.base64(bytes),
                                                                               signature: ScreenCommunityRequest.base64(signature.rawRepresentation)), issuer: issuer.publicKey)
        }
        let certificate = try signed(["member", NSNull(), at, cid, profile] + row(own, ownDevice, ownHost, ownViewer) + [at + 600_000])
            .certificate(profileID: profile, deviceID: ownDevice, hostKey: ownHost.x963Representation, viewerKey: ownViewer.x963Representation)
        let directory = try signed(["directory", NSNull(), at, cid, profile, "A", 1, at + 60_000, own,
                                    [row(own, ownDevice, ownHost, ownViewer), row(UUID().uuidString.lowercased(), UUID().uuidString.lowercased(), P256.Signing.PrivateKey().publicKey, peerKey)]])
            .directory(for: certificate)
        let fingerprint = ScreenControlIdentity.fingerprint(of: peerKey)
        service.communityChanged(directory, held: false)
        XCTAssertNotNil(service.communityPeer(for: fingerprint), "while open, the directory's peer is admitted")
        trust.store(LifecycleTrust.cleared(record))
        service.communityAnchorTick()
        XCTAssertFalse(service.communityRegistrationOpen, "A→nil")
        XCTAssertNil(service.communityPeer(for: fingerprint))
        service.communityChanged(directory, held: false) // the old broker's queued callback
        XCTAssertNil(service.communityPeer(for: fingerprint), "nothing is admitted after the stop")
        // The broker's two callbacks carry the registration's epoch, which the stop replaces first.
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let source = try String(contentsOf: root.appending(path: "Sources/ScreenHost/ScreenService.swift"), encoding: .utf8)
        XCTAssertEqual(source.components(separatedBy: "guard let self, self.communityRegistrationEpoch == registration else { return }").count - 1, 2)
        let stop = try XCTUnwrap(source.range(of: "    func stopCommunityRegistration() {\n"))
        XCTAssertTrue(source[stop.upperBound...].hasPrefix("        communityRegistrationEpoch = UUID()"), "the epoch changes first")
    }

    /// The source steps no check above can reach without the real broker: the refresh loop, the Viewer socket, owner
    /// recovery and the unified listener, in `stopCommunityRegistration`.
    func testStopUndoesEveryStartStep() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let source = try String(contentsOf: root.appending(path: "Sources/ScreenHost/ScreenService.swift"), encoding: .utf8)
        let start = try XCTUnwrap(source.range(of: "    func stopCommunityRegistration() {")), end = try XCTUnwrap(source.range(of: "    private func startCommunityAnchorWatch() {"))
        let body = String(source[start.upperBound..<end.lowerBound])
        for step in ["communityTask?.cancel(); communityTask = nil", "communityServer?.stop()", "ownerRecoveryTask?.cancel()", "ownerLockTask?.cancel()",
                     "stopUnifiedListener()", "stopSafetyPoller()", "if unifiedAdmission != nil { endSession(.revoked) }",
                     "communityBroker = nil; communityServer = nil", "environment.communityDirectoryAuthority = nil"] {
            XCTAssertTrue(body.contains(step), step)
        }
        XCTAssertFalse(body.contains("safetyPoller?.stop()"), "every stop goes through stopSafetyPoller")
        let watch = try XCTUnwrap(source.range(of: "func communityAnchorTick() {")), confirmed = try XCTUnwrap(source.range(of: "func communityAnchorConfirmed() {"))
        XCTAssertFalse(source[watch.upperBound..<confirmed.lowerBound].contains("startCommunityRegistration"), "the watch never opens")
    }

    /// The Viewer socket stops (B6) at a temporary path: `run()` returns, the file goes, and nothing reaches it again.
    func testTheViewerSocketServerStops() async throws {
        let folder = URL(fileURLWithPath: "/tmp").appending(path: "atz-\(UUID().uuidString.prefix(8))")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: folder) }
        let path = folder.appending(path: "c.sock").path
        let server = try ScreenCommunitySocketServer(path: path) { $0 }
        let running = Task.detached { await server.run() }
        XCTAssertTrue(FileManager.default.fileExists(atPath: path))
        server.stop(); server.stop()
        let finished = await withTaskGroup(of: Bool.self) { group in
            group.addTask { await running.value; return true }
            group.addTask { try? await Task.sleep(for: .seconds(5)); return false }
            let first = await group.next() ?? false
            group.cancelAll(); return first
        }
        XCTAssertTrue(finished, "run() returned")
        XCTAssertFalse(FileManager.default.fileExists(atPath: path), "the socket file is gone")
        let probe = socket(AF_UNIX, SOCK_STREAM, 0); defer { Darwin.close(probe) }
        var address = try ScreenCommunitySocket.address(path)
        let connected = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(probe, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        XCTAssertNotEqual(connected, 0, "nothing listens there any more")
    }

    /// The legacy key exchange as a phone, handed to `accept` with a unified admission the way `receiveUnified` hands it.
    private func connectUnified(_ rig: HostRig, _ service: ScreenService, _ peer: HostTestSigner, access: CommunityScreenAdmission) async throws -> SecureConnection {
        let (deviceEnd, macEnd) = HostPipeEnd.pair()
        let handshake = service.macHandshake(signer: rig.mac)
        let pinned = try PinnedMac(publicKey: rig.mac.publicKey, fingerprint: rig.mac.fingerprint)
        let device = DeviceHandshake(mac: pinned, devicePublicKey: peer.publicKey, peerClass: .phone)
        async let macSide = ScreenTransportHandshake.accept(over: macEnd, peer: PeerKey(host: "192.168.0.20")!, handshake: handshake,
                                                            gate: PreAuthGate(), accepting: ScreenListenerClasses.screenPort)
        let connection = try await ScreenTransportHandshake.connect(over: deviceEnd, handshake: device, signer: peer)
        service.accept(try await macSide, access: access)
        return connection
    }
}
#endif
