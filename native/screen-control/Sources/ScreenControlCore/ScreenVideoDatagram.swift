#if os(macOS) && canImport(CLibJuice)
import CryptoKit
import Foundation

/// Independent authenticated records for video only. They do not use the ordered
/// control channel's nonce, keys or counter. A lost packet cannot close TCP.
enum ScreenVideoDatagram {
    static let limit = 1200
    static let headerSize = 18
    static let fragmentSize = limit - headerSize - SecureChannel.tagSize
    static let maxFrameSize = 512 * 1024
    static let maxFragments = (maxFrameSize + fragmentSize - 1) / fragmentSize
    private static let label = Data("AgentsToZ community screen / UDP video 1".utf8)

    struct Packet {
        let counter: UInt64
        let frame: UInt32
        let fragment: UInt16
        let count: UInt16
        let payload: Data
    }

    static func key(from key: SymmetricKey) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: key, info: label, outputByteCount: 32)
    }

    static func seal(_ packet: Packet, with key: SymmetricKey) -> Data? {
        guard packet.counter < SecureChannel.maxRecords, packet.payload.count <= fragmentSize else { return nil }
        var header = packet.counter.bigEndianData
        header += packet.frame.bigEndianData
        header += packet.fragment.bigEndianData
        header += packet.count.bigEndianData
        header += UInt16(packet.payload.count).bigEndianData
        guard let box = try? AES.GCM.seal(packet.payload, using: key, nonce: SecureChannel.nonce(packet.counter),
                                          authenticating: label + header) else { return nil }
        return header + box.ciphertext + box.tag
    }

    static func open(_ datagram: Data, with key: SymmetricKey) -> Packet? {
        guard (headerSize + SecureChannel.tagSize...limit).contains(datagram.count) else { return nil }
        let header = datagram.prefix(headerSize)
        func number<T: FixedWidthInteger>(_ offset: Int, _ end: Int, _: T.Type) -> T {
            header.dropFirst(offset).prefix(end - offset).reduce(0) { $0 << 8 | T($1) }
        }
        let counter = number(0, 8, UInt64.self), length = number(16, 18, UInt16.self)
        guard counter < SecureChannel.maxRecords, Int(length) == datagram.count - headerSize - SecureChannel.tagSize,
              let box = try? AES.GCM.SealedBox(nonce: SecureChannel.nonce(counter),
                    ciphertext: datagram.dropFirst(headerSize).prefix(Int(length)), tag: datagram.suffix(SecureChannel.tagSize)),
              let payload = try? AES.GCM.open(box, using: key, authenticating: label + header) else { return nil }
        return Packet(counter: counter, frame: number(8, 12, UInt32.self), fragment: number(12, 14, UInt16.self),
                      count: number(14, 16, UInt16.self), payload: payload)
    }
}

/// One in-flight frame. Late fragments cannot hold up newer frames. A decoder
/// starts again on a keyframe after any skipped dependent picture.
struct ScreenVideoAssembly {
    private var frame: UInt32 = 0
    private var fragments: [Data?] = []
    private var remaining = 0
    private var bytes = 0
    private(set) var completed: UInt32 = 0

    mutating func receive(_ packet: ScreenVideoDatagram.Packet) -> Data? {
        let index = Int(packet.fragment), count = Int(packet.count)
        guard packet.frame > completed, packet.frame >= frame,
              (1...ScreenVideoDatagram.maxFragments).contains(count), index < count,
              !packet.payload.isEmpty, packet.payload.count <= ScreenVideoDatagram.fragmentSize,
              index == count - 1 || packet.payload.count == ScreenVideoDatagram.fragmentSize else { return nil }
        if packet.frame > frame {
            frame = packet.frame
            fragments = Array(repeating: nil, count: count)
            remaining = count
            bytes = 0
        }
        guard fragments.count == count, fragments[index] == nil,
              bytes + packet.payload.count <= ScreenVideoDatagram.maxFrameSize else { return nil }
        fragments[index] = packet.payload
        bytes += packet.payload.count
        remaining -= 1
        guard remaining == 0 else { return nil }
        completed = frame
        var result = Data(capacity: bytes)
        for fragment in fragments { if let fragment { result.append(fragment) } }
        fragments.removeAll()
        return result
    }
}
#endif
