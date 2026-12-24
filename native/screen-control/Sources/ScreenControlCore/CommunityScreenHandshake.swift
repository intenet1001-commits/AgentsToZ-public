import Foundation
import CryptoKit

/// Explicit community protocol 6. This is never negotiated through the legacy phone4/Mac5 handshake.
/// The complete issuer credentials, roles, target, transport channel, nonces and ephemeral keys enter both
/// signatures and HKDF. A relay's device name, admission ACK or substituted exchange key cannot grant a session.
public struct CommunityScreenBinding: Equatable, Sendable {
    public let channelId: String, clientConnectionId: String, hostConnectionId: String
    public init(channelId: String, clientConnectionId: String, hostConnectionId: String) throws {
        for id in [channelId, clientConnectionId, hostConnectionId] { _ = try AccessValue.id(id) }
        self.channelId = channelId; self.clientConnectionId = clientConnectionId; self.hostConnectionId = hostConnectionId
    }
}
public struct CommunityScreenAdmission: Sendable {
    public let controller: CommunityAuthorization, receiver: CommunityAuthorization
    public let useSession: CommunityUseSession?
    public let binding: CommunityScreenBinding
    public let canControl: Bool
    public let desktopTrust:CommunityDesktopScreenTrust?
    init(controller:CommunityAuthorization,receiver:CommunityAuthorization,useSession:CommunityUseSession?,binding:CommunityScreenBinding,canControl:Bool,desktopTrust:CommunityDesktopScreenTrust?=nil) {
        self.controller=controller;self.receiver=receiver;self.useSession=useSession;self.binding=binding;self.canControl=canControl;self.desktopTrust=desktopTrust
    }
    public var peerClass: ScreenPeerClass { controller.body.deviceKind == .mobile ? .phone : .controller }
    public var expiresAt: Date {
        Date(timeIntervalSince1970: Double(min(controller.body.expiresAt, receiver.body.expiresAt, useSession?.body.expiresAt ?? Int64.max)) / 1000)
    }
}
/// What a protocol-6 peer offers beside the session, stamped into its signed nonce. 7 was the first stamp (direct UDP video)
/// and keeps that meaning, so a peer from before files reads a Viewer that offers video alone as it always did. A peer from
/// before files does not read 8 or 9, so it offers neither; the session then runs as with a peer that offered nothing.
/// Later capabilities (`cursorShapes`) do not take new stamps: they ride in `ScreenSessionExtensions`, which every older
/// peer reads as random bytes, so adding one never costs an older peer its direct video or files.
public struct ScreenSessionCapabilities: Equatable, Sendable {
    public var directVideo: Bool
    public var files: Bool
    /// The Screen sends its pointer's shape and the Viewer draws the pointer itself (ScreenCursorShape.swift).
    public var cursorShapes: Bool
    /// After falling back to TCP the direct UDP lane stays open and video returns to it once it is steady again
    /// (ScreenVideoPath.swift). Only beside direct video: a peer that cannot take UDP pictures again after TCP
    /// (before 2026-11-22) drops them and its picture would freeze, so neither end resumes unless both offered it.
    public var videoResume: Bool
    /// The Viewer may ask the Screen for files back (가져오기, ScreenFilePull.swift, 2026-11-22). Only beside files: a
    /// peer that does not take files never reads it, and a peer from before it ignores the flag and sends no pull tags.
    public var filePull: Bool
    /// The Viewer sends round-trip probes and the Screen answers them (2-V, ScreenLinkQuality.swift, 2026-11-22). A peer
    /// from before it ignores the flag, sends no probe and answers none, and is never sent one.
    public var latencyProbe: Bool
    public var directInput: Bool
    public init(directVideo: Bool, files: Bool, cursorShapes: Bool = false, videoResume: Bool = false, filePull: Bool = false,
                latencyProbe: Bool = false, directInput: Bool = false) {
        self.directVideo = directVideo; self.files = files; self.cursorShapes = cursorShapes
        self.videoResume = videoResume && directVideo
        self.filePull = filePull && files
        self.latencyProbe = latencyProbe
        self.directInput = directInput && directVideo
    }
    init(stamp: UInt16?, extensions: UInt16 = 0) {
        let cursorShapes = stamp != nil && extensions & ScreenSessionExtensions.cursorShapes != 0
        let resume = stamp != nil && extensions & ScreenSessionExtensions.videoResume != 0
        let pull = stamp != nil && extensions & ScreenSessionExtensions.filePull != 0
        let probe = stamp != nil && extensions & ScreenSessionExtensions.latencyProbe != 0
        let input = extensions & ScreenSessionExtensions.directInput != 0
        switch stamp {
        case 7?: self.init(directVideo: true, files: false, cursorShapes: cursorShapes, videoResume: resume,
                           latencyProbe: probe, directInput: input)
        case 8?: self.init(directVideo: false, files: true, cursorShapes: cursorShapes, filePull: pull, latencyProbe: probe)
        case 9?: self.init(directVideo: true, files: true, cursorShapes: cursorShapes, videoResume: resume, filePull: pull,
                           latencyProbe: probe, directInput: input)
        default: self.init(directVideo: false, files: false, cursorShapes: cursorShapes, latencyProbe: probe)
        }
    }
    var stamp: UInt16? {
        switch (directVideo, files) {
        case (true, false): 7
        case (false, true): 8
        case (true, true): 9
        case (false, false): nil
        }
    }
    var extensions: UInt16 {
        (cursorShapes ? ScreenSessionExtensions.cursorShapes : 0) | (videoResume ? ScreenSessionExtensions.videoResume : 0)
            | (filePull ? ScreenSessionExtensions.filePull : 0) | (latencyProbe ? ScreenSessionExtensions.latencyProbe : 0)
            | (directInput ? ScreenSessionExtensions.directInput : 0)
    }
}

/// Capabilities after the stamp's (2026-11-21, cursor shapes first). Bytes 14..<22 of a stamped nonce, which a peer from
/// before them reads as part of the random bytes: a marker, then flags. Only a nonce that also carries `VersionStamp`
/// carries these, so a plain random nonce from a version-1 peer is never read as offering anything (the marker then has to
/// match by chance as well, once in 2^48), and unknown flags are ignored. 14 random bytes stay in front; the ephemeral keys,
/// not the nonce, make each session's keys fresh, and the replay cache still refuses a repeated nonce.
enum ScreenSessionExtensions {
    static let marker = Data("AZExt1".utf8)
    static let offset = 14
    static let cursorShapes: UInt16 = 1 << 0
    static let videoResume: UInt16 = 1 << 1
    static let filePull: UInt16 = 1 << 2
    static let latencyProbe: UInt16 = 1 << 3
    static let directInput: UInt16 = 1 << 4

    /// `nonce` with `flags` written in place, or `nonce` as it was when there is nothing to offer.
    static func stamped(_ nonce: Data, flags: UInt16) -> Data {
        guard flags != 0, nonce.count >= offset + marker.count + 2 + VersionStamp.size else { return nonce }
        var bytes = [UInt8](nonce)
        bytes.replaceSubrange(offset..<(offset + marker.count + 2), with: [UInt8](marker) + [UInt8](flags.bigEndianData))
        return Data(bytes)
    }

    /// The flags a stamped nonce offers; 0 without `VersionStamp` or without the marker.
    static func flags(in nonce: Data) -> UInt16 {
        let bytes = [UInt8](nonce)
        let end = offset + marker.count + 2
        guard VersionStamp.version(in: nonce) != nil, bytes.count >= end + VersionStamp.size,
              Data(bytes[offset..<(offset + marker.count)]) == marker else { return 0 }
        return UInt16(bytes[end - 2]) << 8 | UInt16(bytes[end - 1])
    }
}

private enum CommonScreenWire {
    static let hello = Data("agentstoz.screen-control/v6/hello".utf8)
    static let answer = Data("agentstoz.screen-control/v6/answer".utf8)
    static let finish = Data("agentstoz.screen-control/v6/finish".utf8)
    static let labels = HandshakeLabels(version: 6)
    static let maxFrame = 24_000
    // Capability marker in the signed nonce. Legacy peers still see a normal
    // 32-byte nonce and keep the same v6 key exchange and record format.
    static func nonce(directVideo: Bool, files: Bool = false, cursorShapes: Bool = false, videoResume: Bool = false,
                      filePull: Bool = false, latencyProbe: Bool = false, directInput: Bool = false) -> Data {
        let random = randomBytes(32)
        let offer = ScreenSessionCapabilities(directVideo: directVideo, files: files, cursorShapes: cursorShapes,
                                              videoResume: videoResume, filePull: filePull, latencyProbe: latencyProbe,
                                              directInput: directInput)
        // Extensions ride only beside a stamp: without video or files there is none, and nothing else is offered.
        guard let stamp = offer.stamp else { return random }
        return VersionStamp.stamped(ScreenSessionExtensions.stamped(random, flags: offer.extensions), version: stamp)
    }
    static func offers(_ nonce: Data) -> ScreenSessionCapabilities {
        ScreenSessionCapabilities(stamp: VersionStamp.version(in: nonce), extensions: ScreenSessionExtensions.flags(in: nonce))
    }
    static func offersDirectVideo(_ nonce: Data) -> Bool { offers(nonce).directVideo }
    static func fields(_ data: Data, _ count: Int, _ tag: Data) throws -> [Data] {
        guard data.count <= maxFrame else { throw HandshakeError.malformed }
        let fields = try LengthPrefixed.decode(data, count: count)
        guard fields.first == tag else { throw HandshakeError.malformed }; return fields
    }
    static func text(_ data: Data) throws -> String {
        guard let value = String(data: data, encoding: .utf8) else { throw HandshakeError.malformed }; return value
    }
    static func credential(_ data: Data, authority: ScreenCommunityAuthority, now: Date) throws -> CommunityAuthorization {
        let envelope = try JSONDecoder().decode(ScreenCommunityEnvelope.self, from: data)
        return try CommunityAccessReply.verify(envelope, authority: authority, now: now).authorization(authority: authority, now: now)
    }
    static func session(_ data: Data, authorization: CommunityAuthorization, authority: ScreenCommunityAuthority, now: Date) throws -> CommunityUseSession? {
        if authorization.body.deviceKind == .desktop { guard data.isEmpty else { throw HandshakeError.malformed }; return nil }
        let envelope = try JSONDecoder().decode(ScreenCommunityEnvelope.self, from: data)
        return try CommunityAccessReply.verify(envelope, authority: authority, now: now).session(for: authorization, now: now)
    }
    static func controllerKey(_ auth: CommunityAuthorization, _ session: CommunityUseSession?) throws -> P256.Signing.PublicKey {
        try P256.Signing.PublicKey(x963Representation: AccessValue.key(session?.body.publicKey ?? auth.body.publicKey))
    }
    static func admission(controller: CommunityAuthorization, receiver: CommunityAuthorization, session: CommunityUseSession?, binding: CommunityScreenBinding, requestedControl: Bool,authority:ScreenCommunityAuthority,now:Date) throws -> CommunityScreenAdmission {
        let client = controller.body, host = receiver.body
        let scopes = session?.body.capabilities ?? client.capabilities
        guard client.communityId == host.communityId, client.profileId == host.profileId, client.deviceId != host.deviceId,
              host.deviceKind == .desktop, host.capabilities.contains(.receiveView), scopes.contains(.screenView) else { throw ScreenCommunityError.wrongCommunity }
        let trust:CommunityDesktopScreenTrust?
        if client.deviceKind == .desktop,client.capabilities.contains(.desktopTrust),host.capabilities.contains(.desktopTrust) {
            trust=try CommunityDesktopScreenTrust.verified(authority:authority,controller:controller,receiver:receiver,channelId:binding.channelId,now:now)
        } else { trust=nil }
        return .init(controller: controller, receiver: receiver, useSession: session, binding: binding,
                     canControl: requestedControl && scopes.contains(.screenControl) && host.capabilities.contains(.receiveControl),desktopTrust:trust)
    }
    static func hash(_ hello: Data, _ header: Data) -> Data {
        sha256(LengthPrefixed.encode([Data(ScreenControlProtocol.name.utf8), UInt16(6).bigEndianData, hello, header]))
    }
}
public actor CommunityScreenClientHandshake {
    private let authority: ScreenCommunityAuthority
    private let own: CommunityAuthorization, target: CommunityAuthorization
    private let session: CommunityUseSession?
    private let signer: any TranscriptSigner
    private let ephemeral = P256.KeyAgreement.PrivateKey()
    private let requestedControl: Bool
    private let enableDirectVideo: Bool
    private let enableFiles: Bool
    private let enableCursorShapes: Bool
    private let enableFilePull: Bool
    private let enableLatencyProbe: Bool
    private let enableDirectInput: Bool
    private let channelId: String, connectionId: String
    private var used = false
    public nonisolated let hello: Data
    public init(authority: ScreenCommunityAuthority, own: CommunityAuthorization, session: CommunityUseSession? = nil,
                target: CommunityAuthorization, signer: any TranscriptSigner, channelId: String, connectionId: String,
                requestedControl: Bool, enableDirectVideo: Bool = false, enableFiles: Bool = false, enableCursorShapes: Bool = false,
                enableFilePull: Bool = false, enableLatencyProbe: Bool = false, enableDirectInput: Bool = false,
                now: Date = Date()) throws {
        _ = try AccessValue.id(channelId); _ = try AccessValue.id(connectionId)
        let verifiedOwn = try CommonScreenWire.credential(JSONEncoder().encode(own.envelope), authority: authority, now: now)
        let verifiedSession = try CommonScreenWire.session(session.map { try JSONEncoder().encode($0.envelope) } ?? Data(), authorization: verifiedOwn, authority: authority, now: now)
        guard target.isCurrent(at: now), target.body.profileId == authority.profileID,
              try CommonScreenWire.controllerKey(verifiedOwn, verifiedSession).x963Representation == signer.publicKey.x963Representation else { throw ScreenCommunityError.wrongCommunity }
        self.authority = authority; self.own = verifiedOwn; self.target = target; self.session = verifiedSession; self.signer = signer
        self.channelId = channelId; self.connectionId = connectionId; self.requestedControl = requestedControl
        #if os(macOS) && canImport(CLibJuice)
        self.enableDirectVideo = enableDirectVideo && verifiedOwn.body.deviceKind == .desktop
        #else
        self.enableDirectVideo = false
        #endif
        // Files go from a desktop Viewer only (ScreenFileTransfer.swift).
        self.enableFiles = enableFiles && verifiedOwn.body.deviceKind == .desktop
        // The pointer drawn here in the Screen's shape: a desktop Viewer only (ScreenCursorShape.swift).
        self.enableCursorShapes = enableCursorShapes && verifiedOwn.body.deviceKind == .desktop
        // Files back from the Screen (가져오기): only beside files, so a desktop Viewer only (ScreenFilePull.swift).
        self.enableFilePull = enableFilePull && self.enableFiles
        // Round-trip probes (ScreenLinkQuality.swift): what the Mac's Viewer shows; a phone never asks for them.
        self.enableLatencyProbe = enableLatencyProbe && verifiedOwn.body.deviceKind == .desktop
        self.enableDirectInput = enableDirectInput && self.enableDirectVideo && requestedControl
        hello = try LengthPrefixed.encode([CommonScreenWire.hello, Data(target.body.deviceId.utf8), Data(channelId.utf8), Data(connectionId.utf8),
            JSONEncoder().encode(verifiedOwn.envelope), verifiedSession.map { try JSONEncoder().encode($0.envelope) } ?? Data(), CommonScreenWire.nonce(directVideo: self.enableDirectVideo, files: self.enableFiles, cursorShapes: self.enableCursorShapes,
                                  videoResume: self.enableDirectVideo, filePull: self.enableFilePull,
                                  latencyProbe: self.enableLatencyProbe, directInput: self.enableDirectInput),
            ephemeral.publicKey.x963Representation,
            Data([requestedControl ? 1 : 0])])
    }
    public func finish(_ response: Data, peerConnectionId: String, now: Date = Date()) async throws -> (message: Data, channel: SecureChannel, admission: CommunityScreenAdmission) {
        guard !used else { throw HandshakeError.alreadyUsed }; used = true
        let response = try LengthPrefixed.decode(response, count: 3)
        let header = try CommonScreenWire.fields(response[0], 6, CommonScreenWire.answer)
        let receiver = try CommonScreenWire.credential(header[1], authority: authority, now: now)
        guard own.isCurrent(at: now), session == nil || session!.body.expiresAt > Int64(now.timeIntervalSince1970 * 1000),
              header[2].count == 32, header[3].count == 65, header[5] == sha256(hello),
              receiver.body.deviceId == target.body.deviceId, receiver.body.enrollmentId == target.body.enrollmentId,
              receiver.body.hostPublicKey == target.body.hostPublicKey, receiver.body.revision >= target.body.revision,
              try CommonScreenWire.text(header[4]) == peerConnectionId else { throw HandshakeError.badSignature }
        let binding = try CommunityScreenBinding(channelId: channelId, clientConnectionId: connectionId, hostConnectionId: peerConnectionId)
        let admission = try CommonScreenWire.admission(controller: own, receiver: receiver, session: session, binding: binding, requestedControl: requestedControl,authority:authority,now:now)
        let hash = CommonScreenWire.hash(hello, response[0]), labels = CommonScreenWire.labels
        let key = try P256.Signing.PublicKey(x963Representation: AccessValue.key(receiver.body.hostPublicKey))
        guard key.isValidSignature(try signature(response[1]), for: labels.macSignature + hash) else { throw HandshakeError.badSignature }
        let keys = SessionKeys(secret: try ephemeral.sharedSecretFromKeyAgreement(with: ephemeralKey(header[3])), transcriptHash: hash, labels: labels)
        guard confirmationIsValid(response[2], keys.macConfirm, hash, response[1]) else { throw HandshakeError.badConfirmation }
        let proof = try await signer.signature(for: labels.deviceSignature + hash).rawRepresentation
        return (LengthPrefixed.encode([CommonScreenWire.finish, proof, confirmation(keys.deviceConfirm, hash, proof)]),
                SecureChannel(role: .device, sendKey: keys.deviceToMac, receiveKey: keys.macToDevice, version: 6,
                              supportsDirectVideo: enableDirectVideo && CommonScreenWire.offers(header[2]).directVideo,
                              supportsFiles: enableFiles && CommonScreenWire.offers(header[2]).files,
                              supportsCursorShapes: enableCursorShapes && CommonScreenWire.offers(header[2]).cursorShapes,
                              supportsVideoResume: enableDirectVideo && CommonScreenWire.offers(header[2]).videoResume,
                              supportsFilePull: enableFilePull && CommonScreenWire.offers(header[2]).filePull,
                              supportsLatencyProbe: enableLatencyProbe && CommonScreenWire.offers(header[2]).latencyProbe,
                              supportsDirectInput: enableDirectInput && admission.canControl && CommonScreenWire.offers(header[2]).directInput),
                admission)
    }
}
public struct CommunityScreenHostHandshake: Sendable {
    private let authority: ScreenCommunityAuthority, own: CommunityAuthorization
    private let signer: any TranscriptSigner
    private let replay: NonceReplayCache
    private let admits: @Sendable (CommunityAuthorization, CommunityUseSession?) async throws -> Void
    private let acceptsFiles: Bool
    private let sendsCursorShapes: Bool
    private let acceptsFilePull: Bool
    private let answersLatencyProbe: Bool
    private let acceptsDirectInput: Bool
    /// `acceptsFiles`: this Screen saves files a desktop Viewer sends (ScreenFileTransfer.swift), offered back only to a
    /// Viewer that offered them. `sendsCursorShapes`: this Screen tells a desktop Viewer that offered it its pointer's shape.
    /// `acceptsFilePull`: this Screen lets that Viewer ask for files back (ScreenFilePull.swift), only beside files.
    /// `answersLatencyProbe`: this Screen answers a desktop Viewer's round-trip probes (ScreenLinkQuality.swift).
    public init(authority: ScreenCommunityAuthority, own: CommunityAuthorization, signer: any TranscriptSigner, replay: NonceReplayCache,
                acceptsFiles: Bool = false, sendsCursorShapes: Bool = false, acceptsFilePull: Bool = false,
                answersLatencyProbe: Bool = false, acceptsDirectInput: Bool = false,
                admits: @escaping @Sendable (CommunityAuthorization, CommunityUseSession?) async throws -> Void) throws {
        guard own.body.deviceKind == .desktop, own.body.hostPublicKey == ScreenCommunityRequest.base64(signer.publicKey.x963Representation) else { throw ScreenCommunityError.wrongCommunity }
        self.authority = authority; self.own = own; self.signer = signer; self.replay = replay; self.admits = admits
        self.acceptsFiles = acceptsFiles
        self.sendsCursorShapes = sendsCursorShapes
        self.acceptsFilePull = acceptsFilePull
        self.answersLatencyProbe = answersLatencyProbe
        self.acceptsDirectInput = acceptsDirectInput
    }
    public func respond(_ hello: Data, binding: CommunityScreenBinding, now: Date = Date()) async throws -> (message: Data, pending: CommunityScreenPending) {
        let fields = try CommonScreenWire.fields(hello, 9, CommonScreenWire.hello)
        let receiver = try CommonScreenWire.credential(JSONEncoder().encode(own.envelope), authority: authority, now: now)
        guard try CommonScreenWire.text(fields[1]) == receiver.body.deviceId,
              try CommonScreenWire.text(fields[2]) == binding.channelId, try CommonScreenWire.text(fields[3]) == binding.clientConnectionId,
              fields[6].count == 32, fields[7].count == 65, fields[8].count == 1, fields[8].first == 0 || fields[8].first == 1 else { throw HandshakeError.malformed }
        let controller = try CommonScreenWire.credential(fields[4], authority: authority, now: now)
        let session = try CommonScreenWire.session(fields[5], authorization: controller, authority: authority, now: now)
        let admission = try CommonScreenWire.admission(controller: controller, receiver: receiver, session: session, binding: binding, requestedControl: fields[8].first == 1,authority:authority,now:now)
        try await admits(controller, session)
        guard await replay.insert(fields[6]) else { throw HandshakeError.replayedNonce }
        let ephemeral = P256.KeyAgreement.PrivateKey(), labels = CommonScreenWire.labels
        #if os(macOS) && canImport(CLibJuice)
        let directVideo = controller.body.deviceKind == .desktop && CommonScreenWire.offersDirectVideo(fields[6])
        #else
        let directVideo = false
        #endif
        let files = acceptsFiles && controller.body.deviceKind == .desktop && CommonScreenWire.offers(fields[6]).files
        let answerNonce = CommonScreenWire.nonce(directVideo: directVideo, files: files,
            cursorShapes: sendsCursorShapes && controller.body.deviceKind == .desktop && CommonScreenWire.offers(fields[6]).cursorShapes,
            videoResume: directVideo && CommonScreenWire.offers(fields[6]).videoResume,
            filePull: files && acceptsFilePull && CommonScreenWire.offers(fields[6]).filePull,
            latencyProbe: answersLatencyProbe && controller.body.deviceKind == .desktop && CommonScreenWire.offers(fields[6]).latencyProbe,
            directInput: acceptsDirectInput && directVideo && admission.canControl && CommonScreenWire.offers(fields[6]).directInput)
        // What the answer can carry is what is agreed: an answer with no stamp carries no extension either.
        let cursorShapes = CommonScreenWire.offers(answerNonce).cursorShapes
        let videoResume = CommonScreenWire.offers(answerNonce).videoResume
        let filePull = CommonScreenWire.offers(answerNonce).filePull
        let latencyProbe = CommonScreenWire.offers(answerNonce).latencyProbe
        let header = try LengthPrefixed.encode([CommonScreenWire.answer, JSONEncoder().encode(receiver.envelope),
                                               answerNonce, ephemeral.publicKey.x963Representation,
                                               Data(binding.hostConnectionId.utf8), sha256(hello)])
        let hash = CommonScreenWire.hash(hello, header)
        let keys = SessionKeys(secret: try ephemeral.sharedSecretFromKeyAgreement(with: ephemeralKey(fields[7])), transcriptHash: hash, labels: labels)
        let proof = try await signer.signature(for: labels.macSignature + hash).rawRepresentation
        return (LengthPrefixed.encode([header, proof, confirmation(keys.macConfirm, hash, proof)]),
                CommunityScreenPending(admission: admission, key: try CommonScreenWire.controllerKey(controller, session), hash: hash, keys: keys, directVideo: directVideo, files: files,
                                     cursorShapes: cursorShapes, videoResume: videoResume, filePull: filePull, latencyProbe: latencyProbe,
                                     directInput: CommonScreenWire.offers(answerNonce).directInput))
    }
}
public actor CommunityScreenPending {
    public nonisolated let admission: CommunityScreenAdmission
    private let key: P256.Signing.PublicKey, hash: Data, keys: SessionKeys
    private let directVideo: Bool
    private let files: Bool
    private let cursorShapes: Bool
    private let videoResume: Bool
    private let filePull: Bool
    private let latencyProbe: Bool
    private let directInput: Bool
    private var used = false
    fileprivate init(admission: CommunityScreenAdmission, key: P256.Signing.PublicKey, hash: Data, keys: SessionKeys, directVideo: Bool, files: Bool,
                     cursorShapes: Bool, videoResume: Bool, filePull: Bool, latencyProbe: Bool, directInput: Bool) {
        self.admission = admission; self.key = key; self.hash = hash; self.keys = keys; self.directVideo = directVideo; self.files = files
        self.cursorShapes = cursorShapes; self.videoResume = videoResume; self.filePull = filePull; self.latencyProbe = latencyProbe
        self.directInput = directInput
    }
    public func confirm(_ data: Data, now: Date = Date()) throws -> SecureChannel {
        guard !used else { throw HandshakeError.alreadyUsed }; used = true
        guard admission.expiresAt > now else { throw ScreenCommunityError.expired }
        let fields = try CommonScreenWire.fields(data, 3, CommonScreenWire.finish)
        guard key.isValidSignature(try signature(fields[1]), for: CommonScreenWire.labels.deviceSignature + hash) else { throw HandshakeError.badSignature }
        guard confirmationIsValid(fields[2], keys.deviceConfirm, hash, fields[1]) else { throw HandshakeError.badConfirmation }
        return SecureChannel(role: .mac, sendKey: keys.macToDevice, receiveKey: keys.deviceToMac, version: 6, supportsDirectVideo: directVideo,
                             supportsFiles: files, supportsCursorShapes: cursorShapes, supportsVideoResume: videoResume,
                             supportsFilePull: filePull, supportsLatencyProbe: latencyProbe, supportsDirectInput: directInput)
    }
}
