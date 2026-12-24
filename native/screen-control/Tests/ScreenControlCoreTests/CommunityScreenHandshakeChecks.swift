#if !CORE_CHECKS
import XCTest
import Foundation
import CryptoKit
@testable import ScreenControlCore

final class CommunityScreenHandshakeChecks: XCTestCase {
    private struct Fixture: Sendable {
        let issuer = P256.Signing.PrivateKey(), host = SoftwareSigner(), client = SoftwareSigner(), mobile = SoftwareSigner()
        let profile = UUID().uuidString.lowercased(), community = UUID().uuidString.lowercased()
        let now = Date()
        var authority: ScreenCommunityAuthority { try! .init(origin: URL(string: "https://fixture.workers.dev")!, issuer: issuer.publicKey, profileID: profile) }
        func envelope(_ kind: String, _ value: Any) throws -> ScreenCommunityEnvelope {
            let bytes = try JSONSerialization.data(withJSONObject: [2, kind, UUID().uuidString.lowercased(), Int64(now.timeIntervalSince1970 * 1000), value])
            return .init(payload: ScreenCommunityRequest.base64(bytes), signature: ScreenCommunityRequest.base64(try issuer.signature(for: Data("agentstoz.community-access.response/v2\0".utf8) + bytes).rawRepresentation))
        }
        func authorization(hostKey: P256.Signing.PublicKey, operation: P256.Signing.PublicKey, kind: String, caps: [String]) throws -> CommunityAuthorization {
            let at = Int64(now.timeIntervalSince1970 * 1000)
            let body: [String: Any] = ["version": 1, "communityId": community, "profileId": profile, "enrollmentId": UUID().uuidString.lowercased(), "deviceId": UUID().uuidString.lowercased(),
                "name": "Software fixture", "deviceKind": kind, "hostPublicKey": ScreenCommunityRequest.base64(hostKey.x963Representation),
                "publicKey": ScreenCommunityRequest.base64(operation.x963Representation), "biometricPublicKey": ScreenCommunityRequest.base64(P256.Signing.PrivateKey().publicKey.x963Representation),
                "controlKey": NSNull(), "agentDeviceId": NSNull(), "capabilities": caps, "revision": 3, "keyEpoch": 1, "issuedAt": at, "expiresAt": at + 90_000]
            return try CommunityAccessReply.verify(envelope("authorization", body), authority: authority, now: now).authorization(authority: authority, now: now)
        }
        func session(_ auth: CommunityAuthorization) throws -> CommunityUseSession {
            let at = Int64(now.timeIntervalSince1970 * 1000)
            let value: [String: Any] = ["version": 1, "communityId": community, "enrollmentId": auth.body.enrollmentId, "sessionId": UUID().uuidString.lowercased(),
                "publicKey": ScreenCommunityRequest.base64(mobile.publicKey.x963Representation), "capabilities": ["screen.view", "screen.control"],
                "revision": 3, "sequence": 0, "lastHumanAt": at, "idleExpiresAt": at + 3_600_000, "issuedAt": at, "expiresAt": at + 90_000]
            return try CommunityAccessReply.verify(envelope("session", value), authority: authority, now: now).session(for: auth, now: now)
        }
        var binding: CommunityScreenBinding { try! .init(channelId: UUID().uuidString.lowercased(), clientConnectionId: UUID().uuidString.lowercased(), hostConnectionId: UUID().uuidString.lowercased()) }
    }
    func testDesktopAutomaticProofMakesMutuallyBoundEncryptedProtocolSixWithoutChangingLegacyVersions() async throws {
        let f = Fixture(), binding = f.binding
        let receiver = try f.authorization(hostKey: f.host.publicKey, operation: P256.Signing.PrivateKey().publicKey, kind: "desktop", caps: ["screen.receive.view", "screen.receive.control"])
        let client = try f.authorization(hostKey: P256.Signing.PrivateKey().publicKey, operation: f.client.publicKey, kind: "desktop", caps: ["screen.view", "screen.control"])
        let signer = try CommunityPurposeSigner(inner: f.client, authorization: client, capability: .screenView)
        let connector = try CommunityScreenClientHandshake(authority: f.authority, own: client, target: receiver, signer: signer,
            channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: true)
        let host = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init()) { auth, session in
            guard auth.body == client.body, session == nil else { throw HandshakeError.unknownDevice }
        }
        let answer = try await host.respond(connector.hello, binding: binding)
        let finished = try await connector.finish(answer.message, peerConnectionId: binding.hostConnectionId)
        let server = try await answer.pending.confirm(finished.message)
        XCTAssertEqual(finished.channel.version, 6); XCTAssertTrue(finished.admission.canControl)
        XCTAssertNil(finished.admission.desktopTrust,"An old common registration cannot opt into device trust")
        XCTAssertEqual(try server.open(finished.channel.seal(.input, Data("fixture".utf8))).payload, Data("fixture".utf8))
        XCTAssertEqual(try finished.channel.open(server.seal(.video, Data([1, 2, 3]))).payload, Data([1, 2, 3]))
        do { _ = try await connector.finish(answer.message, peerConnectionId: binding.hostConnectionId); XCTFail("one use only") } catch HandshakeError.alreadyUsed { }
        XCTAssertEqual(ScreenControlProtocol.phoneVersion, 4); XCTAssertEqual(ScreenControlProtocol.version, 5)
    }
    #if os(macOS)
    func testDirectInputRequiresBothOffersDirectVideoAndControlGrant() async throws {
        let f = Fixture(), binding = f.binding
        let receiver = try f.authorization(hostKey: f.host.publicKey, operation: P256.Signing.PrivateKey().publicKey,
            kind: "desktop", caps: ["screen.receive.view", "screen.receive.control"])
        let client = try f.authorization(hostKey: P256.Signing.PrivateKey().publicKey, operation: f.client.publicKey,
            kind: "desktop", caps: ["screen.view", "screen.control"])
        for (offers, accepts, video, control) in [(true, true, true, true), (false, true, true, true),
                                                  (true, false, true, true), (true, true, false, true), (true, true, true, false)] {
            let connector = try CommunityScreenClientHandshake(authority: f.authority, own: client, target: receiver,
                signer: f.client, channelId: binding.channelId, connectionId: binding.clientConnectionId,
                requestedControl: control, enableDirectVideo: video, enableDirectInput: offers)
            let host = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init(),
                                                        acceptsDirectInput: accepts) { _, _ in }
            let answer = try await host.respond(connector.hello, binding: binding)
            let finish = try await connector.finish(answer.message, peerConnectionId: binding.hostConnectionId)
            let channel = try await answer.pending.confirm(finish.message)
            let negotiated = offers && accepts && video && control
            XCTAssertEqual(channel.supportsDirectInput, negotiated)
            XCTAssertEqual(finish.channel.supportsDirectInput, negotiated)
            if negotiated {
                XCTAssertEqual(try channel.open(finish.channel.seal(.inputPath, ScreenInputPathSignal.begin.encoded)).type, .inputPath)
            } else {
                XCTAssertThrowsError(try finish.channel.seal(.inputPath, ScreenInputPathSignal.begin.encoded))
            }
        }
    }

    func testDirectVideoCapabilityIsMutualAndBindsIntoTheSignedNonce() async throws {
        let f = Fixture(), binding = f.binding
        let receiver = try f.authorization(hostKey: f.host.publicKey, operation: P256.Signing.PrivateKey().publicKey,
                                           kind: "desktop", caps: ["screen.receive.view"])
        let client = try f.authorization(hostKey: P256.Signing.PrivateKey().publicKey, operation: f.client.publicKey,
                                         kind: "desktop", caps: ["screen.view"])
        let host = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init()) { _, _ in }
        for enabled in [false, true] {
            let connector = try CommunityScreenClientHandshake(authority: f.authority, own: client, target: receiver, signer: f.client,
                channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: false, enableDirectVideo: enabled)
            let answer = try await host.respond(connector.hello, binding: binding)
            let finish = try await connector.finish(answer.message, peerConnectionId: binding.hostConnectionId)
            let channel = try await answer.pending.confirm(finish.message)
            XCTAssertEqual(channel.supportsDirectVideo, enabled)
            XCTAssertEqual(finish.channel.supportsDirectVideo, enabled)
        }

        let connector = try CommunityScreenClientHandshake(authority: f.authority, own: client, target: receiver, signer: f.client,
            channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: false, enableDirectVideo: true)
        let answer = try await host.respond(connector.hello, binding: binding)
        var fields = try LengthPrefixed.decode(answer.message, count: 3)
        var header = try LengthPrefixed.decode(fields[0], count: 6)
        header[2] = Data(repeating: 0x01, count: 32)
        fields[0] = LengthPrefixed.encode(header)
        do {
            _ = try await connector.finish(LengthPrefixed.encode(fields), peerConnectionId: binding.hostConnectionId)
            XCTFail("a relay cannot remove the UDP capability from a signed transcript")
        } catch HandshakeError.badSignature { }
    }

    /// Files need both ends (2026-11-21): a Viewer that offers them and a Screen that accepts them. Direct video keeps
    /// working beside it, and stamp 7 still means video alone, so a Viewer without files reads as before to an older Screen.
    func testFileCapabilityIsMutualAndKeepsDirectVideo() async throws {
        let f = Fixture(), binding = f.binding
        let receiver = try f.authorization(hostKey: f.host.publicKey, operation: P256.Signing.PrivateKey().publicKey,
                                           kind: "desktop", caps: ["screen.receive.view"])
        let client = try f.authorization(hostKey: P256.Signing.PrivateKey().publicKey, operation: f.client.publicKey,
                                         kind: "desktop", caps: ["screen.view"])
        for (offers, accepts) in [(false, false), (true, false), (false, true), (true, true)] {
            let host = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init(),
                                                        acceptsFiles: accepts) { _, _ in }
            let connector = try CommunityScreenClientHandshake(authority: f.authority, own: client, target: receiver, signer: f.client,
                channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: false,
                enableDirectVideo: true, enableFiles: offers)
            let answer = try await host.respond(connector.hello, binding: binding)
            let finish = try await connector.finish(answer.message, peerConnectionId: binding.hostConnectionId)
            let channel = try await answer.pending.confirm(finish.message)
            XCTAssertEqual(channel.supportsFiles, offers && accepts, "host offers=\(offers) accepts=\(accepts)")
            XCTAssertEqual(finish.channel.supportsFiles, offers && accepts)
            XCTAssertTrue(channel.supportsDirectVideo && finish.channel.supportsDirectVideo)
            if !(offers && accepts) {
                XCTAssertThrowsError(try finish.channel.seal(.file, Data([4, 0, 0, 0, 1])), "no file record without both ends")
            }
        }
        XCTAssertEqual(ScreenSessionCapabilities(directVideo: true, files: false).stamp, 7)
        XCTAssertEqual(ScreenSessionCapabilities(stamp: 7), .init(directVideo: true, files: false))
        XCTAssertEqual(ScreenSessionCapabilities(stamp: 9), .init(directVideo: true, files: true))
        XCTAssertEqual(ScreenSessionCapabilities(stamp: 8), .init(directVideo: false, files: true))
        XCTAssertEqual(ScreenSessionCapabilities(stamp: nil), .init(directVideo: false, files: false))
        XCTAssertEqual(ScreenSessionCapabilities(stamp: 5), .init(directVideo: false, files: false))
    }

    /// Returning video to UDP after a fallback (2026-11-22) rides only beside direct video and needs both ends: an older
    /// Viewer drops UDP pictures after TCP for the rest of the session, so its picture would freeze if the Screen resumed.
    func testVideoResumeNeedsBothEndsAndDirectVideo() async throws {
        let f = Fixture(), binding = f.binding
        let receiver = try f.authorization(hostKey: f.host.publicKey, operation: P256.Signing.PrivateKey().publicKey,
                                           kind: "desktop", caps: ["screen.receive.view"])
        let client = try f.authorization(hostKey: P256.Signing.PrivateKey().publicKey, operation: f.client.publicKey,
                                         kind: "desktop", caps: ["screen.view"])
        for direct in [false, true] {
            let host = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init(),
                                                        acceptsFiles: true) { _, _ in }
            let connector = try CommunityScreenClientHandshake(authority: f.authority, own: client, target: receiver, signer: f.client,
                channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: false,
                enableDirectVideo: direct, enableFiles: true)
            let answer = try await host.respond(connector.hello, binding: binding)
            let finish = try await connector.finish(answer.message, peerConnectionId: binding.hostConnectionId)
            let mac = try await answer.pending.confirm(finish.message), viewer = finish.channel
            XCTAssertEqual(mac.supportsVideoResume, direct)
            XCTAssertEqual(viewer.supportsVideoResume, direct)
            XCTAssertEqual(mac.supportsDirectVideo && viewer.supportsDirectVideo, direct)
        }
        func offered(_ nonce: Data) -> ScreenSessionCapabilities {
            ScreenSessionCapabilities(stamp: VersionStamp.version(in: nonce), extensions: ScreenSessionExtensions.flags(in: nonce))
        }
        let both = ScreenSessionExtensions.cursorShapes | ScreenSessionExtensions.videoResume
        XCTAssertEqual(offered(VersionStamp.stamped(ScreenSessionExtensions.stamped(randomBytes(32), flags: both), version: 9)),
                       .init(directVideo: true, files: true, cursorShapes: true, videoResume: true))
        // Without direct video there is nothing to resume, whatever the flags say.
        XCTAssertFalse(offered(VersionStamp.stamped(ScreenSessionExtensions.stamped(randomBytes(32), flags: both), version: 8)).videoResume)
        XCTAssertFalse(ScreenSessionCapabilities(directVideo: false, files: true, videoResume: true).videoResume)
        XCTAssertEqual(ScreenSessionCapabilities(directVideo: true, files: true, videoResume: true).extensions,
                       ScreenSessionExtensions.videoResume)
        // An older peer's nonce (stamp only, or nothing) never reads as offering it.
        for _ in 0..<256 {
            XCTAssertFalse(offered(VersionStamp.stamped(randomBytes(32), version: 9)).videoResume)
            XCTAssertFalse(offered(randomBytes(32)).videoResume)
        }
        let key = SymmetricKey(data: Data(repeating: 9, count: 32))
        XCTAssertFalse(SecureChannel(role: .mac, sendKey: key, receiveKey: key, version: 6, supportsVideoResume: true).supportsVideoResume,
                       "never without direct video")
    }

    /// Cursor shapes (2026-11-21) need both ends, and ride beside the stamp in bytes an older peer reads as random: stamps 7
    /// and 9 keep their meaning, an older Screen or Viewer agrees to exactly what it did before, and only the Mac may send
    /// a shape.
    func testCursorShapeCapabilityIsMutualAndInvisibleToOlderPeers() async throws {
        let f = Fixture(), binding = f.binding
        let receiver = try f.authorization(hostKey: f.host.publicKey, operation: P256.Signing.PrivateKey().publicKey,
                                           kind: "desktop", caps: ["screen.receive.view"])
        let client = try f.authorization(hostKey: P256.Signing.PrivateKey().publicKey, operation: f.client.publicKey,
                                         kind: "desktop", caps: ["screen.view"])
        let shape = try ScreenCursorShape(width: 17, height: 23, hotX: 4, hotY: 4, png: ScreenCursorShape.pngSignature + Data([0, 1]))
        for (offers, sends) in [(false, false), (true, false), (false, true), (true, true)] {
            let host = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init(),
                                                        acceptsFiles: true, sendsCursorShapes: sends) { _, _ in }
            let connector = try CommunityScreenClientHandshake(authority: f.authority, own: client, target: receiver, signer: f.client,
                channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: false,
                enableDirectVideo: true, enableFiles: true, enableCursorShapes: offers)
            let answer = try await host.respond(connector.hello, binding: binding)
            let finish = try await connector.finish(answer.message, peerConnectionId: binding.hostConnectionId)
            let mac = try await answer.pending.confirm(finish.message), viewer = finish.channel
            XCTAssertEqual(mac.supportsCursorShapes, offers && sends, "viewer offers=\(offers) screen sends=\(sends)")
            XCTAssertEqual(viewer.supportsCursorShapes, offers && sends)
            XCTAssertTrue(mac.supportsDirectVideo && mac.supportsFiles && viewer.supportsDirectVideo && viewer.supportsFiles,
                          "cursor shapes never cost direct video or files")
            if offers && sends {
                XCTAssertEqual(try viewer.open(mac.seal(.cursor, shape.encoded)).payload, shape.encoded)
                XCTAssertThrowsError(try viewer.seal(.cursor, shape.encoded), "only the Mac sends a shape")
            } else {
                XCTAssertThrowsError(try mac.seal(.cursor, shape.encoded), "no shape without both ends")
            }
        }
        // The stamp is unchanged and still last, so an older peer reads the same capabilities from the same nonce.
        func offered(_ nonce: Data) -> ScreenSessionCapabilities {
            ScreenSessionCapabilities(stamp: VersionStamp.version(in: nonce), extensions: ScreenSessionExtensions.flags(in: nonce))
        }
        let full = VersionStamp.stamped(ScreenSessionExtensions.stamped(randomBytes(32), flags: ScreenSessionExtensions.cursorShapes),
                                        version: 9)
        XCTAssertEqual(full.count, 32)
        XCTAssertEqual(VersionStamp.version(in: full), 9)
        XCTAssertEqual(offered(full), .init(directVideo: true, files: true, cursorShapes: true))
        XCTAssertEqual(ScreenSessionCapabilities(directVideo: true, files: false, cursorShapes: true).stamp, 7)
        XCTAssertEqual(ScreenSessionCapabilities(directVideo: true, files: true, cursorShapes: true).extensions,
                       ScreenSessionExtensions.cursorShapes)
        // Extensions without a stamp are never read, and an older peer's nonce never reads as offering shapes.
        XCTAssertFalse(offered(ScreenSessionExtensions.stamped(randomBytes(32), flags: ScreenSessionExtensions.cursorShapes)).cursorShapes)
        XCTAssertEqual(ScreenSessionExtensions.stamped(Data(count: 32), flags: 0), Data(count: 32), "nothing offered, nothing written")
        for _ in 0..<256 {
            XCTAssertFalse(offered(VersionStamp.stamped(randomBytes(32), version: 9)).cursorShapes)
            XCTAssertFalse(offered(randomBytes(32)).cursorShapes)
        }
        // A flag this build does not know is ignored, never read as cursor shapes.
        XCTAssertFalse(ScreenSessionCapabilities(stamp: 9, extensions: 1 << 9).cursorShapes)
    }

    /// 가져오기 (2026-11-22) needs both ends and files: a Viewer from before it never offers the flag, a Screen from before it
    /// never answers it, and without files (no stamp 8 or 9) the flag is not read at all, so neither end sends a pull tag.
    /// A phone never gets it.
    func testFilePullNeedsBothEndsAndFilesAndOlderPeersNeverSeeIt() async throws {
        let f = Fixture(), binding = f.binding
        let receiver = try f.authorization(hostKey: f.host.publicKey, operation: P256.Signing.PrivateKey().publicKey,
                                           kind: "desktop", caps: ["screen.receive.view"])
        let client = try f.authorization(hostKey: P256.Signing.PrivateKey().publicKey, operation: f.client.publicKey,
                                         kind: "desktop", caps: ["screen.view"])
        for files in [false, true] {
            for (offers, accepts) in [(false, false), (true, false), (false, true), (true, true)] {
                let host = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init(),
                                                            acceptsFiles: true, sendsCursorShapes: true, acceptsFilePull: accepts) { _, _ in }
                let connector = try CommunityScreenClientHandshake(authority: f.authority, own: client, target: receiver, signer: f.client,
                    channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: false,
                    enableDirectVideo: true, enableFiles: files, enableCursorShapes: true, enableFilePull: offers)
                let answer = try await host.respond(connector.hello, binding: binding)
                let finish = try await connector.finish(answer.message, peerConnectionId: binding.hostConnectionId)
                let mac = try await answer.pending.confirm(finish.message), viewer = finish.channel
                let label = "files=\(files) viewer offers=\(offers) screen accepts=\(accepts)"
                XCTAssertEqual(mac.supportsFilePull, files && offers && accepts, label)
                XCTAssertEqual(viewer.supportsFilePull, files && offers && accepts, label)
                // Nothing else changes with it: files, direct video and cursor shapes are agreed exactly as before.
                XCTAssertEqual(mac.supportsFiles, files, label); XCTAssertEqual(viewer.supportsFiles, files, label)
                XCTAssertTrue(mac.supportsDirectVideo && viewer.supportsDirectVideo && mac.supportsCursorShapes && viewer.supportsCursorShapes, label)
            }
        }
        // A Screen that takes no files gives no pulls, whatever it says about pulls.
        let noFiles = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init(),
                                                       acceptsFiles: false, acceptsFilePull: true) { _, _ in }
        let asking = try CommunityScreenClientHandshake(authority: f.authority, own: client, target: receiver, signer: f.client,
            channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: false,
            enableDirectVideo: true, enableFiles: true, enableFilePull: true)
        let refused = try await noFiles.respond(asking.hello, binding: binding)
        let refusedFinish = try await asking.finish(refused.message, peerConnectionId: binding.hostConnectionId)
        let refusedMac = try await refused.pending.confirm(refusedFinish.message)
        XCTAssertFalse(refusedMac.supportsFilePull || refusedFinish.channel.supportsFilePull || refusedMac.supportsFiles)

        // A phone asks for nothing of the kind, even if its caller passes the flags.
        let phone = try f.authorization(hostKey: P256.Signing.PrivateKey().publicKey, operation: f.client.publicKey, kind: "mobile",
                                        caps: ["screen.view", "screen.control"])
        let use = try f.session(phone)
        let mobile = try CommunityScreenClientHandshake(authority: f.authority, own: phone, session: use, target: receiver, signer: f.mobile,
            channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: true,
            enableDirectVideo: true, enableFiles: true, enableFilePull: true)
        let host = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init(),
                                                    acceptsFiles: true, acceptsFilePull: true) { _, _ in }
        let mobileAnswer = try await host.respond(mobile.hello, binding: binding)
        let mobileFinish = try await mobile.finish(mobileAnswer.message, peerConnectionId: binding.hostConnectionId)
        let mobileMac = try await mobileAnswer.pending.confirm(mobileFinish.message)
        XCTAssertFalse(mobileMac.supportsFilePull || mobileFinish.channel.supportsFilePull || mobileMac.supportsFiles)

        // The flag is read only beside files, and an older peer's nonce never reads as offering it.
        func offered(_ nonce: Data) -> ScreenSessionCapabilities {
            ScreenSessionCapabilities(stamp: VersionStamp.version(in: nonce), extensions: ScreenSessionExtensions.flags(in: nonce))
        }
        let pull = ScreenSessionExtensions.filePull
        XCTAssertEqual(pull, 1 << 2)
        XCTAssertTrue(offered(VersionStamp.stamped(ScreenSessionExtensions.stamped(randomBytes(32), flags: pull), version: 9)).filePull)
        XCTAssertTrue(offered(VersionStamp.stamped(ScreenSessionExtensions.stamped(randomBytes(32), flags: pull), version: 8)).filePull)
        XCTAssertFalse(offered(VersionStamp.stamped(ScreenSessionExtensions.stamped(randomBytes(32), flags: pull), version: 7)).filePull,
                       "video alone carries no pulls")
        XCTAssertFalse(offered(ScreenSessionExtensions.stamped(randomBytes(32), flags: pull)).filePull, "no stamp, no extensions")
        XCTAssertEqual(ScreenSessionCapabilities(directVideo: true, files: true, filePull: true).extensions, pull)
        XCTAssertEqual(ScreenSessionCapabilities(directVideo: true, files: false, filePull: true).extensions, 0)
        for _ in 0..<256 {
            XCTAssertFalse(offered(VersionStamp.stamped(randomBytes(32), version: 9)).filePull)
            XCTAssertFalse(offered(randomBytes(32)).filePull)
        }
        // An older peer reads the same nonce as offering only what it knows: the flags it understood are unchanged.
        let all = ScreenSessionExtensions.cursorShapes | ScreenSessionExtensions.videoResume | pull
        let olderReading = ScreenSessionExtensions.flags(in: VersionStamp.stamped(ScreenSessionExtensions.stamped(randomBytes(32), flags: all), version: 9))
            & (ScreenSessionExtensions.cursorShapes | ScreenSessionExtensions.videoResume)
        XCTAssertEqual(olderReading, ScreenSessionExtensions.cursorShapes | ScreenSessionExtensions.videoResume)
        XCTAssertFalse(ScreenSessionCapabilities(stamp: 9, extensions: 1 << 9).filePull, "an unknown flag is not a pull")
    }

    /// Round-trip probes (ScreenLinkQuality.swift, 2-V): agreed only when the desktop Viewer offers them and the Screen
    /// answers them; a Screen or Viewer from before them never sees the flag set by the other, so it is sent no probe or
    /// answer (an unknown tag would end its session).
    func testLatencyProbesNeedBothEndsAndOlderPeersNeverSeeThem() async throws {
        let f = Fixture(), binding = f.binding
        let receiver = try f.authorization(hostKey: f.host.publicKey, operation: P256.Signing.PrivateKey().publicKey,
                                           kind: "desktop", caps: ["screen.receive.view"])
        let client = try f.authorization(hostKey: P256.Signing.PrivateKey().publicKey, operation: f.client.publicKey,
                                         kind: "desktop", caps: ["screen.view"])
        for (video, files) in [(true, true), (true, false), (false, true)] {
            for (offers, answers) in [(false, false), (true, false), (false, true), (true, true)] {
                let host = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init(),
                                                            acceptsFiles: true, sendsCursorShapes: true, acceptsFilePull: true,
                                                            answersLatencyProbe: answers) { _, _ in }
                let connector = try CommunityScreenClientHandshake(authority: f.authority, own: client, target: receiver, signer: f.client,
                    channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: false,
                    enableDirectVideo: video, enableFiles: files, enableCursorShapes: true, enableFilePull: true, enableLatencyProbe: offers)
                let answer = try await host.respond(connector.hello, binding: binding)
                let finish = try await connector.finish(answer.message, peerConnectionId: binding.hostConnectionId)
                let mac = try await answer.pending.confirm(finish.message), viewer = finish.channel
                let label = "video=\(video) files=\(files) viewer offers=\(offers) screen answers=\(answers)"
                XCTAssertEqual(mac.supportsLatencyProbe, offers && answers, label)
                XCTAssertEqual(viewer.supportsLatencyProbe, offers && answers, label)
                // Nothing else changes with it.
                XCTAssertEqual(mac.supportsDirectVideo, video, label); XCTAssertEqual(viewer.supportsDirectVideo, video, label)
                XCTAssertEqual(mac.supportsFiles, files, label); XCTAssertEqual(viewer.supportsFiles, files, label)
                XCTAssertEqual(mac.supportsFilePull, files, label); XCTAssertEqual(viewer.supportsFilePull, files, label)
                XCTAssertTrue(mac.supportsCursorShapes && viewer.supportsCursorShapes, label)
            }
        }

        // A phone asks for nothing of the kind, even if its caller passes the flag.
        let phone = try f.authorization(hostKey: P256.Signing.PrivateKey().publicKey, operation: f.client.publicKey, kind: "mobile",
                                        caps: ["screen.view", "screen.control"])
        let use = try f.session(phone)
        let mobile = try CommunityScreenClientHandshake(authority: f.authority, own: phone, session: use, target: receiver, signer: f.mobile,
            channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: true,
            enableDirectVideo: true, enableFiles: true, enableLatencyProbe: true)
        let host = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init(),
                                                    acceptsFiles: true, answersLatencyProbe: true) { _, _ in }
        let mobileAnswer = try await host.respond(mobile.hello, binding: binding)
        let mobileFinish = try await mobile.finish(mobileAnswer.message, peerConnectionId: binding.hostConnectionId)
        let mobileMac = try await mobileAnswer.pending.confirm(mobileFinish.message)
        XCTAssertFalse(mobileMac.supportsLatencyProbe || mobileFinish.channel.supportsLatencyProbe)

        // The flag rides only beside a stamp, and a peer that knew only the flags before it reads the same nonce unchanged.
        func offered(_ nonce: Data) -> ScreenSessionCapabilities {
            ScreenSessionCapabilities(stamp: VersionStamp.version(in: nonce), extensions: ScreenSessionExtensions.flags(in: nonce))
        }
        let probe = ScreenSessionExtensions.latencyProbe
        XCTAssertEqual(probe, 1 << 3)
        for stamp: UInt16 in [7, 8, 9] {
            XCTAssertTrue(offered(VersionStamp.stamped(ScreenSessionExtensions.stamped(randomBytes(32), flags: probe), version: stamp)).latencyProbe)
        }
        XCTAssertFalse(offered(ScreenSessionExtensions.stamped(randomBytes(32), flags: probe)).latencyProbe, "no stamp, no extensions")
        XCTAssertEqual(ScreenSessionCapabilities(directVideo: false, files: false, latencyProbe: true).stamp, nil,
                       "without video or files there is no stamp to carry it beside")
        let known = ScreenSessionExtensions.cursorShapes | ScreenSessionExtensions.videoResume | ScreenSessionExtensions.filePull
        let olderReading = ScreenSessionExtensions.flags(in: VersionStamp.stamped(ScreenSessionExtensions.stamped(randomBytes(32),
                                                                                                                   flags: known | probe), version: 9)) & known
        XCTAssertEqual(olderReading, known)
        for _ in 0..<256 {
            XCTAssertFalse(offered(VersionStamp.stamped(randomBytes(32), version: 9)).latencyProbe)
            XCTAssertFalse(offered(randomBytes(32)).latencyProbe)
        }
    }
    #endif

    func testExplicitBothDesktopTrustSurvivesRealKeyConfirmationAndKeepsRequestedViewOnly() async throws {
        let f=Fixture(),binding=f.binding
        let receiver=try f.authorization(hostKey:f.host.publicKey,operation:P256.Signing.PrivateKey().publicKey,kind:"desktop",caps:["screen.receive.view","screen.receive.control","screen.desktop-trust"])
        let client=try f.authorization(hostKey:P256.Signing.PrivateKey().publicKey,operation:f.client.publicKey,kind:"desktop",caps:["screen.view","screen.control","screen.desktop-trust"])
        for requestedControl in [false,true] {
            let connector=try CommunityScreenClientHandshake(authority:f.authority,own:client,target:receiver,signer:f.client,channelId:binding.channelId,connectionId:binding.clientConnectionId,requestedControl:requestedControl)
            let host=try CommunityScreenHostHandshake(authority:f.authority,own:receiver,signer:f.host,replay:.init()){auth,use in guard auth.body==client.body,use==nil else {throw HandshakeError.unknownDevice} }
            let answer=try await host.respond(connector.hello,binding:binding)
            let finish=try await connector.finish(answer.message,peerConnectionId:binding.hostConnectionId)
            let server=try await answer.pending.confirm(finish.message)
            XCTAssertEqual(finish.admission.canControl,requestedControl)
            let trust=try XCTUnwrap(finish.admission.desktopTrust)
            XCTAssertEqual(trust.channelId,binding.channelId);XCTAssertEqual(trust.controller,client.body);XCTAssertEqual(trust.receiver,receiver.body)
            XCTAssertEqual(answer.pending.admission.desktopTrust,trust)
            XCTAssertEqual(try server.open(finish.channel.seal(.input,Data("software only".utf8))).payload,Data("software only".utf8))
        }
    }
    func testMobileSessionKeyIsRequiredAndTransportConnectionSubstitutionFailsBeforeClientSigns() async throws {
        let f = Fixture(), binding = f.binding
        let receiver = try f.authorization(hostKey: f.host.publicKey, operation: P256.Signing.PrivateKey().publicKey, kind: "desktop", caps: ["screen.receive.view"])
        let client = try f.authorization(hostKey: P256.Signing.PrivateKey().publicKey, operation: f.client.publicKey, kind: "mobile", caps: ["screen.view", "screen.control"])
        let use = try f.session(client)
        XCTAssertThrowsError(try CommunityScreenClientHandshake(authority: f.authority, own: client, session: use, target: receiver, signer: f.client,
            channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: true))
        let connector = try CommunityScreenClientHandshake(authority: f.authority, own: client, session: use, target: receiver, signer: f.mobile,
            channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: true)
        let host = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init()) { _, _ in }
        let answer = try await host.respond(connector.hello, binding: binding)
        do { _ = try await connector.finish(answer.message, peerConnectionId: UUID().uuidString.lowercased()); XCTFail("relay connection substitution") }
        catch HandshakeError.badSignature { }
        let second = try CommunityScreenClientHandshake(authority: f.authority, own: client, session: use, target: receiver, signer: f.mobile,
            channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: true)
        let next = try await host.respond(second.hello, binding: binding)
        let finished = try await second.finish(next.message, peerConnectionId: binding.hostConnectionId)
        XCTAssertFalse(finished.admission.canControl, "receiver view-only overrides mobile control selection")
        do { _ = try await next.pending.confirm(finished.message, now: f.now.addingTimeInterval(90)); XCTFail("expired authority") }
        catch ScreenCommunityError.expired { }
    }
    func testHostAdmissionAndScreenSignerNeverGrantUnselectedTeamsOrAdministrativeSignatures() async throws {
        let f = Fixture(), binding = f.binding
        let receiver = try f.authorization(hostKey: f.host.publicKey, operation: P256.Signing.PrivateKey().publicKey, kind: "desktop", caps: ["screen.receive.view"])
        let client = try f.authorization(hostKey: P256.Signing.PrivateKey().publicKey, operation: f.client.publicKey, kind: "desktop", caps: ["screen.view"])
        let signer = try CommunityPurposeSigner(inner: f.client, authorization: client, capability: .screenView)
        let connector = try CommunityScreenClientHandshake(authority: f.authority, own: client, target: receiver, signer: signer,
            channelId: binding.channelId, connectionId: binding.clientConnectionId, requestedControl: false)
        let host = try CommunityScreenHostHandshake(authority: f.authority, own: receiver, signer: f.host, replay: .init()) { _, _ in throw HandshakeError.unknownDevice }
        do { _ = try await host.respond(connector.hello, binding: binding); XCTFail("admission must run before host signs") } catch HandshakeError.unknownDevice { }
        let denied = try CommunityAccessRequest(operation: .relayTicket, actor: client.body.enrollmentId,
            argumentsJSON: JSONSerialization.data(withJSONObject: [f.community, "teams", UUID().uuidString.lowercased(), "client", NSNull()]))
        do { _ = try await denied.signed(by: signer); XCTFail("wrong purpose") } catch ScreenCommunityError.malformed { }
    }
}
#endif
