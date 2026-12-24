import Foundation

private final class OwnedCommunityScreenTransport: ScreenFrameTransport, Sendable {
    let stream: CommunityRelayFrameTransport
    let owner: CommunityRelayMultiplexer
    init(stream: CommunityRelayFrameTransport, owner: CommunityRelayMultiplexer) { self.stream = stream; self.owner = owner }
    func setMaxFrame(_ value: Int) { stream.setMaxFrame(value) }
    func receive() async throws -> Data { try await stream.receive() }
    func send(_ payload: Data) async throws { try await stream.send(payload) }
    func enqueue(_ payload: Data, completion: @escaping @Sendable (TransportError?) -> Void) { stream.enqueue(payload, completion: completion) }
    func cancel() { stream.cancel(); owner.cancel() }
}
public enum CommunityScreenConnector {
    public struct Incoming: Sendable { public let session: MacSession, admission: CommunityScreenAdmission }
    /// Called only from the human Viewer's existing guarded connection action. No biometric prompt or legacy route
    /// fallback is hidden here. Native private-key proof replaces repeat biometric proof for an enrolled desktop.
    public static func connect(authority: ScreenCommunityAuthority, own: CommunityAuthorization, session: CommunityUseSession? = nil,
                               target: CommunityAuthorization, signer: any TranscriptSigner,
                               ticketProvider: @escaping CommunityRelayMultiplexer.TicketProvider,
                               signerProvider: (@Sendable () async throws -> any TranscriptSigner)? = nil,
                               firstPictureVideoQuality: ScreenVideoQuality? = nil,
                               enableDirectVideo: Bool = false,
                               enableFiles: Bool = false,
                               enableCursorShapes: Bool = false,
                               enableFilePull: Bool = false,
                               enableLatencyProbe: Bool = false,
                               enableDirectInput: Bool = false,
                               timeout: Duration = .seconds(10),
                               routeOpened: (@Sendable () -> Void)? = nil) async throws -> ScreenTargetConnector.Connected {
        if enableDirectInput { ScreenDirectInput.log.notice("Direct input pilot selected role=viewer") }
        let context = try CommunityRelayContext(communityID: own.body.communityId, enrollmentID: own.body.enrollmentId, deviceID: own.body.deviceId,
            publicKey: session?.body.publicKey ?? own.body.publicKey, role: .client, sessionID: session?.body.sessionId)
        let log = CommunityScreenDiagnostics.client
        let mux: CommunityRelayMultiplexer
        do {
            mux = try await CommunityRelayMultiplexer.open(authority: authority, context: context, ticketProvider: ticketProvider,
                proofSigner: { proof in
                    let current = try await signerProvider?() ?? signer
                    return try await proof.signed(by: current)
                })
        } catch {
            let code = CommunityScreenDiagnostics.code(error)
            log.error("connect relay-open failed code=\(code, privacy: .public)")
            // A registration/credential refusal keeps its own words; only a network failure becomes 「relay」.
            if error is ScreenCommunityError || error is CancellationError { throw error }
            throw CommunityScreenConnectError(.relay, code: "relay-open." + code)
        }
        do {
            let stream = try await mux.openChannel(to: target.body.deviceId)
            // The relay and its channel to B are open; what follows is B's authentication (the connection's timeline).
            routeOpened?()
            let transport = OwnedCommunityScreenTransport(stream: stream, owner: mux)
            let handshake = try CommunityScreenClientHandshake(authority: authority, own: own, session: session, target: target, signer: signer,
                channelId: stream.channelID, connectionId: stream.ownConnectionID, requestedControl: own.body.capabilities.contains(.screenControl), enableDirectVideo: enableDirectVideo,
                enableFiles: enableFiles, enableCursorShapes: enableCursorShapes, enableFilePull: enableFilePull,
                enableLatencyProbe: enableLatencyProbe, enableDirectInput: enableDirectInput)
            let settled = Once()
            let deadline = Task { if (try? await Task.sleep(for: timeout)) != nil, settled.claim() { transport.cancel() } }
            defer { deadline.cancel() }
            var stage = ConnectStage.hello
            do {
                try await transport.send(handshake.hello)
                stage = .answer
                let response = try await transport.receive()
                stage = .verify
                guard let connection = stream.binding.peerConnectionID else { throw HandshakeError.badSignature }
                let finish = try await handshake.finish(response, peerConnectionId: connection)
                stage = .finish
                try await transport.send(finish.message)
                guard settled.claim() else { throw TransportError.timedOut }
                log.notice("connect established")
                if enableDirectInput {
                    let capability = finish.channel.supportsDirectInput ? "negotiated" : "unavailable"
                    ScreenDirectInput.log.notice("Direct input capability role=viewer result=\(capability, privacy: .public)")
                }
                let viewer = ScreenViewer(connection: SecureConnection(framed: transport, channel: finish.channel),
                                          firstPictureVideoQuality: firstPictureVideoQuality)
                if firstPictureVideoQuality == nil { try? viewer.desktopControl(.setVideoQuality(.balanced)) }
                return ScreenTargetConnector.Connected(viewer: viewer, path: .communityCloudflare(deviceId: target.body.deviceId), unreachable: [],desktopTrust:finish.admission.desktopTrust)
            } catch {
                let timedOut = !settled.claim()
                let ending = stream.ending
                transport.cancel()
                let failure = classify(error, stage: stage, ending: ending, timedOut: timedOut)
                log.error("connect failed stage=\(stage.rawValue, privacy: .public) ending=\(ending?.rawValue ?? "none", privacy: .public) timedOut=\(timedOut, privacy: .public) code=\(failure.code, privacy: .public)")
                throw failure
            }
        } catch let error as CommunityScreenConnectError { mux.cancel(); throw error }
        catch {
            mux.cancel()
            let code = CommunityScreenDiagnostics.code(error)
            log.error("connect channel failed code=\(code, privacy: .public)")
            throw error is ScreenCommunityError || error is HandshakeError ? error : CommunityScreenConnectError(.relay, code: "channel." + code)
        }
    }
    enum ConnectStage: String { case hello, answer, verify, finish }
    /// Which sentence a failed handshake earns. The stream's ending is the relay's account of what happened to it.
    static func classify(_ error: Error, stage: ConnectStage, ending: CommunityRelayEnding?, timedOut: Bool) -> CommunityScreenConnectError {
        let code = "\(stage.rawValue).\(ending?.rawValue ?? (timedOut ? "deadline" : CommunityScreenDiagnostics.code(error)))"
        if stage == .verify || error is HandshakeError || error is ScreenCommunityError, ending == nil || ending == .local, !timedOut {
            return CommunityScreenConnectError(.verification, code: stage.rawValue + "." + CommunityScreenDiagnostics.code(error))
        }
        switch ending {
        case .peerUnreachable: return CommunityScreenConnectError(.notListening, code: code)
        case .peerClosed: return CommunityScreenConnectError(.refused, code: code)
        case .relayClosed, .unacknowledged, .malformed: return CommunityScreenConnectError(.relay, code: code)
        case .local, nil:
            return timedOut ? CommunityScreenConnectError(.silent, code: code) : CommunityScreenConnectError(.relay, code: code)
        }
    }
    public static func accept(over stream: CommunityRelayFrameTransport, handshake: CommunityScreenHostHandshake,
                              peer: PeerKey, gate: PreAuthGate, timeout: Duration = .seconds(5)) async throws -> Incoming {
        let ticket: PreAuthTicket
        switch await gate.admit(peer, at: .now) {
        case .success(let admitted): ticket = admitted
        case .failure(let error):
            CommunityScreenDiagnostics.host.error("accept gate refused code=\(CommunityScreenDiagnostics.code(error), privacy: .public)")
            stream.cancel(); throw error
        }
        let settled = Once()
        let deadline = Task { if (try? await Task.sleep(for: timeout)) != nil, settled.claim() { stream.cancel() } }
        defer { deadline.cancel() }
        var stage = "hello"
        do {
            let hello = try await stream.receive(), binding = stream.binding
            stage = "respond"
            guard let connection = binding.peerConnectionID else { throw HandshakeError.badSignature }
            let authenticatedBinding = try CommunityScreenBinding(channelId: binding.channelID, clientConnectionId: connection, hostConnectionId: binding.ownConnectionID)
            let response = try await handshake.respond(hello, binding: authenticatedBinding)
            guard response.pending.admission.controller.body.deviceId == binding.peerDeviceID else { throw HandshakeError.badSignature }
            stage = "answer"
            try await stream.send(response.message)
            stage = "confirm"
            let channel = try await response.pending.confirm(stream.receive())
            guard settled.claim() else { throw TransportError.timedOut }
            _ = await gate.finish(ticket, succeeded: true, at: .now)
            let admission = response.pending.admission
            // Arbitration identifies the enrolled device, rather than its changing mobile episode key. A fresh
            // episode from the same device replaces its interrupted stream; the handshake still proves the RAM key.
            let key = try CommonScreenCredentialKey.key(for: admission.controller)
            CommunityScreenDiagnostics.host.notice("accept established class=\(admission.peerClass.rawValue, privacy: .public)")
            return Incoming(session: MacSession(deviceID: ScreenControlIdentity.fingerprint(of: key), peer: peer, peerClass: admission.peerClass,
                connection: SecureConnection(framed: stream, channel: channel)), admission: admission)
        } catch {
            let timedOut = !settled.claim(), ending = stream.ending
            CommunityScreenDiagnostics.host.error("accept failed stage=\(stage, privacy: .public) ending=\(ending?.rawValue ?? "none", privacy: .public) timedOut=\(timedOut, privacy: .public) code=\(CommunityScreenDiagnostics.code(error), privacy: .public)")
            _ = await gate.finish(ticket, succeeded: false, at: .now); stream.cancel()
            throw timedOut ? TransportError.timedOut : error
        }
    }
}

import CryptoKit
private enum CommonScreenCredentialKey {
    static func key(for authorization: CommunityAuthorization) throws -> P256.Signing.PublicKey {
        try P256.Signing.PublicKey(x963Representation: AccessValue.key(authorization.body.publicKey))
    }
}
