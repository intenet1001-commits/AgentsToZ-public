import CryptoKit
import Foundation
import os

/// The ordered channel fences the one direct-input interval allowed in a session.
enum ScreenInputPathSignal: UInt8 {
    case begin = 1, accepted, refused, end, ended

    init(decoding payload: Data) throws {
        guard payload.count == 1, let byte = payload.first, let signal = Self(rawValue: byte) else {
            throw ChannelError.malformed
        }
        self = signal
    }

    var sender: ChannelRole { self == .begin || self == .end ? .device : .mac }
    var encoded: Data { Data([rawValue]) }
}

enum ScreenDirectInputPacket {
    // Video's first byte is always zero (its counter is < 2^32). The direct-input
    // keys and nonce space are separate from both video and the reliable channel.
    static let marker: UInt8 = 0xFF
    private static let label = Data("AgentsToZ community screen / UDP input 1".utf8)
    enum Kind: UInt8 { case input = 1, receipt }
    struct Packet {
        let kind: Kind
        let counter: UInt64
        let sequence: UInt64
        let payload: Data
    }

    static func key(from key: SymmetricKey) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: key, info: label, outputByteCount: 32)
    }

    static func seal(_ packet: Packet, key: SymmetricKey) -> Data? {
        guard valid(packet) else { return nil }
        let header = Data([marker, packet.kind.rawValue]) + packet.counter.bigEndianData + packet.sequence.bigEndianData
        guard let box = try? AES.GCM.seal(packet.payload, using: key, nonce: SecureChannel.nonce(packet.counter),
                                          authenticating: label + header) else { return nil }
        return header + box.ciphertext + box.tag
    }

    static func open(_ bytes: Data, key: SymmetricKey) -> Packet? {
        let headerSize = 18, tagSize = SecureChannel.tagSize
        guard (headerSize + tagSize...headerSize + tagSize + 17).contains(bytes.count),
              bytes.first == marker, let tag = bytes.dropFirst().first, let kind = Kind(rawValue: tag) else { return nil }
        let header = bytes.prefix(headerSize)
        let counter = header.dropFirst(2).prefix(8).reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
        let sequence = header.suffix(8).reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
        guard counter < SecureChannel.maxRecords,
              let box = try? AES.GCM.SealedBox(nonce: SecureChannel.nonce(counter),
                ciphertext: bytes.dropFirst(headerSize).dropLast(tagSize), tag: bytes.suffix(tagSize)),
              let payload = try? AES.GCM.open(box, using: key, authenticating: label + header) else { return nil }
        let packet = Packet(kind: kind, counter: counter, sequence: sequence, payload: payload)
        return valid(packet) ? packet : nil
    }

    private static func valid(_ packet: Packet) -> Bool {
        packet.counter < SecureChannel.maxRecords && packet.sequence > 0 && packet.sequence < SecureChannel.maxRecords
            && (packet.kind == .receipt ? packet.payload.isEmpty : (3...17).contains(packet.payload.count))
    }
}

extension InputEvent {
    var permitsDirectInput: Bool {
        switch self {
        case .pointerMove, .scroll, .button, .key: true
        case .text, .textAndReturn: false
        }
    }
}

/// One input may be in flight. A receipt means the host settled that sequence through its existing input gate.
/// The transport never asks the peer to retry an unresolved input. Closing the direct interval is an ordered fence.
final class ScreenDirectInput: Sendable {
    static let log = Logger(subsystem: "com.intenet.agentstozbycs.screen", category: "direct-input")
    struct Host: Sendable {
        let ready: @Sendable () -> Bool
        let input: @Sendable (Data) -> Bool
        let release: @Sendable () -> Void
    }

    struct Reply: Sendable {
        let stream: AsyncStream<Bool>
        let sink: AsyncStream<Bool>.Continuation

        init() { (stream, sink) = AsyncStream.makeStream(bufferingPolicy: .bufferingOldest(1)) }

        func wait(for timeout: Duration) async -> Bool? {
            let timer = Task {
                do { try await Task.sleep(for: timeout) } catch { return }
                sink.finish()
            }
            defer { timer.cancel() }
            var iterator = stream.makeAsyncIterator()
            return await iterator.next()
        }

        func finish(_ result: Bool) { sink.yield(result); sink.finish() }
    }

    enum Stage: Sendable { case idle, beginning, active, refused, ending, restored, retired }
    private struct State {
        var stage = Stage.idle
        var reply: Reply?
        var host: Host?
        var hostEnded = false
        var sequence: UInt64 = 0
        var counter: UInt64 = 0
        var lastCounter: UInt64?
        var sentAt: ContinuousClock.Instant?
        var samples: [Duration] = []
    }

    private let role: ChannelRole
    private let sendingKey: SymmetricKey
    private let receivingKey: SymmetricKey
    private let state = OSAllocatedUnfairLock(initialState: State())

    init(channel: SecureChannel) {
        role = channel.role
        sendingKey = ScreenDirectInputPacket.key(from: channel.sendKey)
        receivingKey = ScreenDirectInputPacket.key(from: channel.receiveKey)
    }

    var stage: Stage { state.withLock { $0.stage } }
    var roundTrip: Duration? {
        state.withLock {
            let sorted = $0.samples.sorted()
            return sorted.isEmpty ? nil : sorted[(sorted.count - 1) / 2]
        }
    }

    func installHost(_ host: Host) { state.withLock { $0.host = host } }

    func answer(_ signal: ScreenInputPathSignal, fresh: Bool) throws -> ScreenInputPathSignal {
        try state.withLock { state in
            guard role == .mac, signal.sender == .device else { throw ChannelError.wrongDirection }
            switch signal {
            case .begin:
                guard state.stage == .idle else { throw ChannelError.malformed }
                Self.log.notice("Direct input request received role=screen")
                guard fresh, state.host?.ready() == true else {
                    let reason = fresh ? "screen_not_ready" : "udp_proof_stale"
                    Self.log.notice("Direct input refused role=screen reason=\(reason, privacy: .public)")
                    state.stage = .retired
                    return .refused
                }
                Self.log.notice("Direct input accepted role=screen")
                state.stage = .active
                return .accepted
            case .end:
                guard !state.hostEnded else { throw ChannelError.malformed }
                if state.stage == .active { state.host?.release() }
                state.hostEnded = true
                state.stage = .retired
                return .ended
            default:
                throw ChannelError.malformed
            }
        }
    }

    func receive(_ signal: ScreenInputPathSignal) throws {
        try state.withLock { state in
            guard role == .device, signal.sender == .mac else { throw ChannelError.wrongDirection }
            switch (state.stage, signal) {
            case (.beginning, .accepted), (.beginning, .refused):
                let accepted = signal == .accepted
                let decision = accepted ? "accepted" : "refused"
                Self.log.notice("Direct input \(decision, privacy: .public) role=viewer")
                state.stage = accepted ? .active : .refused
                state.reply?.finish(accepted)
            case (.ending, .accepted), (.ending, .refused):
                // A late begin reply precedes the end receipt on the ordered channel.
                let decision = signal == .accepted ? "accepted" : "refused"
                Self.log.notice("Direct input \(decision, privacy: .public) role=viewer late=true")
                return
            case (.ending, .ended):
                state.stage = .restored
                state.reply?.finish(true)
            default:
                throw ChannelError.malformed
            }
            state.reply = nil
        }
    }

    func prepare(_ signal: ScreenInputPathSignal) throws -> Reply {
        try state.withLock {
            guard role == .device, signal.sender == .device else { throw ChannelError.wrongDirection }
            guard signal == .begin ? $0.stage == .idle : ($0.stage == .beginning || $0.stage == .active) else {
                throw ChannelError.closed
            }
            let reply = Reply()
            $0.reply?.sink.finish()
            $0.reply = reply
            $0.stage = signal == .begin ? .beginning : .ending
            return reply
        }
    }

    func prepareInput(_ payload: Data) -> (packet: Data, reply: Reply)? {
        state.withLock { state in
            guard role == .device, state.stage == .active, state.reply == nil,
                  state.sequence < SecureChannel.maxRecords - 1 else { return nil }
            let next = state.sequence + 1
            guard let packet = seal(.input, sequence: next, payload: payload, state: &state) else { return nil }
            state.sequence = next
            let reply = Reply()
            state.reply = reply
            state.sentAt = .now
            return (packet, reply)
        }
    }

    func receive(_ bytes: Data, fresh: Bool) -> Data? {
        guard fresh, let packet = ScreenDirectInputPacket.open(bytes, key: receivingKey) else { return nil }
        return state.withLock { state in
            guard state.stage == .active, state.lastCounter.map({ packet.counter > $0 }) ?? true else { return nil }
            switch (role, packet.kind) {
            case (.mac, .input):
                guard packet.sequence == state.sequence + 1,
                      let event = try? InputCodec.decode(packet.payload), event.permitsDirectInput else { return nil }
                guard state.host?.input(packet.payload) == true else {
                    state.host?.release()
                    state.stage = .retired
                    return nil
                }
                state.sequence = packet.sequence
                state.lastCounter = packet.counter
                return seal(.receipt, sequence: packet.sequence, payload: Data(), state: &state)
            case (.device, .receipt):
                guard packet.sequence == state.sequence, let reply = state.reply, let sentAt = state.sentAt else { return nil }
                state.lastCounter = packet.counter
                state.samples.append(sentAt.duration(to: .now))
                if state.samples.count > ScreenLinkProbe.samplesKept { state.samples.removeFirst() }
                state.sentAt = nil
                state.reply = nil
                reply.finish(true)
                return nil
            default:
                return nil
            }
        }
    }

    /// A stale lane or host-side protection retires the direct interval even if the Viewer has gone quiet.
    func retireHost() {
        state.withLock {
            guard role == .mac, $0.stage == .active else { return }
            $0.stage = .retired
            $0.host?.release()
        }
    }

    func close() {
        state.withLock {
            if role == .mac, $0.stage == .active { $0.host?.release() }
            $0.stage = .retired
            $0.host = nil
            $0.reply?.sink.finish()
            $0.reply = nil
        }
    }

    private func seal(_ kind: ScreenDirectInputPacket.Kind, sequence: UInt64, payload: Data, state: inout State) -> Data? {
        guard let packet = ScreenDirectInputPacket.seal(.init(kind: kind, counter: state.counter, sequence: sequence,
                                                             payload: payload), key: sendingKey) else { return nil }
        state.counter += 1
        return packet
    }
}
