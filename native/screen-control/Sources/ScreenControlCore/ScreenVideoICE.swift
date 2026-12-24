#if os(macOS) && canImport(CLibJuice)
import CLibJuice
import Foundation
import os

/// ICE owns address discovery and authenticated connectivity checks. Only the
/// separate, session-keyed video datagrams may be sent through its UDP socket.
final class ScreenVideoICE: @unchecked Sendable {
    enum Event: Sendable {
        case gathered
        case datagram(Data)
    }

    let events: AsyncStream<Event>
    private final class Callbacks: Sendable {
        let sink: AsyncStream<Event>.Continuation
        init(_ sink: AsyncStream<Event>.Continuation) { self.sink = sink }
    }

    private let handle: OSAllocatedUnfairLock<OpaquePointer?>
    private let callbacks: Unmanaged<Callbacks>

    init?(stun: String?, bind: String? = nil) {
        let (events, sink) = AsyncStream.makeStream(of: Event.self, bufferingPolicy: .bufferingOldest(1024))
        let callbacks = Unmanaged.passRetained(Callbacks(sink))
        var config = juice_config_t()
        config.concurrency_mode = JUICE_CONCURRENCY_MODE_THREAD
        config.stun_server_port = 3478
        config.user_ptr = callbacks.toOpaque()
        config.cb_gathering_done = { _, user in
            guard let user else { return }
            _ = Unmanaged<Callbacks>.fromOpaque(user).takeUnretainedValue().sink.yield(.gathered)
        }
        config.cb_recv = { _, packet, size, user in
            guard let packet, let user, (1...ScreenVideoDatagram.limit).contains(size) else { return }
            _ = Unmanaged<Callbacks>.fromOpaque(user).takeUnretainedValue().sink.yield(.datagram(Data(bytes: packet, count: size)))
        }
        let agent = (stun ?? "").withCString { server in
            (bind ?? "").withCString { address in
                config.stun_server_host = stun == nil ? nil : server
                config.bind_address = bind == nil ? nil : address
                return juice_create(&config)
            }
        }
        guard let agent else { callbacks.release(); return nil }
        self.events = events
        self.callbacks = callbacks
        handle = OSAllocatedUnfairLock(uncheckedState: agent)
    }

    func start() -> Bool {
        handle.withLockUnchecked { $0.map { juice_gather_candidates($0) == 0 } ?? false }
    }

    func localDescription() -> Data? {
        handle.withLockUnchecked { agent in
            guard let agent else { return nil }
            var sdp = [CChar](repeating: 0, count: Int(JUICE_MAX_SDP_STRING_LEN))
            guard juice_get_local_description(agent, &sdp, sdp.count) == 0 else { return nil }
            return Data(sdp.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) })
        }
    }

    func setRemoteDescription(_ data: Data) -> Bool {
        guard !data.isEmpty, data.count < Int(JUICE_MAX_SDP_STRING_LEN), !data.contains(0),
              let sdp = String(data: data, encoding: .utf8) else { return false }
        return handle.withLockUnchecked { agent in
            guard let agent else { return false }
            return sdp.withCString { juice_set_remote_description(agent, $0) == 0 }
        }
    }

    func send(_ datagram: Data) -> Bool {
        handle.withLockUnchecked { agent in
            guard let agent else { return false }
            let state = juice_get_state(agent)
            guard state == JUICE_STATE_CONNECTED || state == JUICE_STATE_COMPLETED else { return false }
            return datagram.withUnsafeBytes { bytes in
                juice_send(agent, bytes.baseAddress?.assumingMemoryBound(to: CChar.self), bytes.count) == 0
            }
        }
    }

    func close() {
        let agent = handle.withLockUnchecked { value in
            let agent = value
            value = nil
            return agent
        }
        guard let agent else { return }
        // This joins the C agent's thread before releasing its callback context.
        juice_destroy(agent)
        callbacks.takeUnretainedValue().sink.finish()
        callbacks.release()
    }

    deinit { close() }
}
#endif
