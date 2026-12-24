import CryptoKit
import Foundation

// Sending files from a Mac controller (AgentsToZ Viewer) to the Mac it controls (AgentsToZ Screen), phase 1 of
// docs/plans/rustdesk-benchmark-2026-11-21.md. SR-17 was relaxed for this on 2026-11-21 by the person, and only this:
// no clipboard and no folder browsing. One way, Viewer → Screen; the Viewer may then ask the Screen to open, or show in
// Finder, a file it saved in the same session — nothing else on that Mac. The Screen alone chooses where a file lands (a fixed folder
// under the person's home on that Mac); the Viewer only names the file. Both ends must offer it in the protocol-6 key exchange
// (`ScreenFileCapability`), so an older peer never sees a `.file` record.
//
// Wire: each `.file` record is one message, a tag byte, then exactly the bytes that tag defines. The Viewer offers a file,
// sends it in order in chunks of at most `chunkSize`, then names its SHA-256. The Screen answers each chunk with how many
// bytes it holds, so no more than `window` chunks are ever in flight and screen input never waits behind a file.
//
// 가져오기 (2026-11-22, ScreenFilePull.swift) is the same steps the other way, under tags of its own, and only on a channel
// both ends agreed to it on (`SecureChannel.supportsFilePull`): the Viewer asks (`pull`), the Screen shows its open panel and
// sends what the person picked there (`pullPicked`, then `pullOffer`/`pullChunk`/`pullFinish` per file), and the Viewer
// answers each step as the Screen answers a sent file. A peer that did not agree to it never sees these tags.

/// Why the Screen did not save a file. The Viewer shows `text`.
public enum ScreenFileRefusal: UInt8, CaseIterable, Sendable {
    /// The session may only watch, or the person at that Mac holds its input (「원격 입력 멈추기」·「보기만」).
    case notAllowed = 1
    case tooLarge = 2
    case noSpace = 3
    /// Another file is still arriving.
    case busy = 4
    case badName = 5
    case writeFailed = 6
    /// The bytes that arrived do not hash to what the Viewer named.
    case corrupted = 7
    case cancelled = 8
    case outOfOrder = 9
    /// 「상대 Mac에서 열기」 named a file this session did not save, or it was moved or deleted since.
    case notFound = 10

    public var text: String {
        switch self {
        case .notAllowed: "상대 Mac이 지금 파일을 받지 않습니다. 보기만 연결이거나 그 Mac에서 원격 입력을 멈춘 상태입니다."
        case .tooLarge: "파일이 너무 큽니다. 한 번에 4GB까지 보낼 수 있습니다."
        case .noSpace: "상대 Mac의 저장 공간이 부족합니다."
        case .busy: "상대 Mac이 다른 파일을 받는 중입니다."
        case .badName: "이 파일 이름은 상대 Mac에 저장할 수 없습니다."
        case .writeFailed: "상대 Mac에 저장하지 못했습니다."
        case .corrupted: "받은 내용이 원본과 달라 저장하지 않았습니다."
        case .cancelled: "보내기를 취소했습니다."
        case .outOfOrder: "전송 순서가 어긋나 저장하지 않았습니다."
        case .notFound: "상대 Mac에서 그 파일을 찾지 못했습니다. 옮겨졌거나 지워졌을 수 있습니다."
        }
    }
}

/// Why the Screen ended a 가져오기 before every picked file was handled (`ScreenFileMessage.pullEnded`). Sent only in a
/// pull, never in a `refused`, so a peer from before pulls never reads one. The Viewer shows `text`.
public enum ScreenFilePullStop: UInt8, CaseIterable, Sendable {
    /// The session may only watch there, the person at that Mac paused remote input, or its screen is not ready yet.
    case notAllowed = 1
    /// Another 가져오기 is still running there.
    case busy = 2
    /// The person closed the panel there without picking a file.
    case cancelled = 3
    /// A picked file could not be read there, or changed while it was read.
    case readFailed = 4
    /// This Mac stopped answering.
    case noAnswer = 5
    /// This Mac answered something the Screen did not ask.
    case mismatched = 6

    public var text: String {
        switch self {
        case .notAllowed: "상대 Mac이 지금 파일을 보내지 않습니다. 보기만 연결이거나 그 Mac에서 원격 입력을 멈춘 상태입니다."
        case .busy: "상대 Mac이 다른 파일을 보내는 중입니다."
        case .cancelled: "상대 Mac에서 파일 고르기를 취소했습니다."
        case .readFailed: "상대 Mac에서 파일을 읽지 못해 멈췄습니다. 보내는 동안 파일이 바뀌었을 수 있습니다."
        case .noAnswer: "이 Mac이 제때 답하지 않아 상대 Mac이 보내기를 멈췄습니다."
        case .mismatched: "이 Mac의 답이 맞지 않아 상대 Mac이 보내기를 멈췄습니다."
        }
    }
}

/// One `.file` record.
public enum ScreenFileMessage: Equatable, Sendable {
    /// Viewer → Screen. `id` is nonzero and new for each file of the session; `name` is the file's name only.
    case offer(id: UInt32, size: UInt64, name: String)
    /// Viewer → Screen. The bytes at `offset`, right after the last chunk; 1...`chunkSize` bytes.
    case chunk(id: UInt32, offset: UInt64, data: Data)
    /// Viewer → Screen. Every byte was sent; this is their SHA-256.
    case finish(id: UInt32, sha256: Data)
    /// Viewer → Screen. Stop and keep nothing.
    case cancel(id: UInt32)
    /// Screen → Viewer. The offer is taken; send the bytes.
    case accepted(id: UInt32)
    /// Screen → Viewer. How many bytes of the file the Screen has written.
    case received(id: UInt32, bytes: UInt64)
    /// Screen → Viewer. Saved, under this name in the Screen's folder (a name only, never a path).
    case saved(id: UInt32, name: String)
    /// Screen → Viewer. Nothing of the file was kept, or (after `open`/`reveal`) nothing was shown.
    case refused(id: UInt32, ScreenFileRefusal)
    /// Viewer → Screen. Open this file, saved earlier in the same session, on that Mac — or, when it is a kind that could
    /// run something (an app, script, installer), show it in Finder instead.
    case open(id: UInt32)
    /// Viewer → Screen. Show in Finder every file this session saved there, this one among them.
    case reveal(id: UInt32)
    /// Screen → Viewer. Done: `opened` when the file itself opened, false when Finder shows it.
    case shown(id: UInt32, opened: Bool)

    // 가져오기 (ScreenFilePull.swift). `id` names the Viewer's request, random and nonzero; `file` numbers the picked
    // files from 1 in the order the Screen sends them.

    /// Viewer → Screen. Show the open panel on that Mac; send here what the person picks in it.
    case pull(id: UInt32)
    /// Viewer → Screen. File `file` is taken; send its bytes.
    case pullAccepted(id: UInt32, file: UInt8)
    /// Viewer → Screen. How many bytes of file `file` this Mac has written.
    case pullReceived(id: UInt32, file: UInt8, bytes: UInt64)
    /// Viewer → Screen. File `file` is in place here.
    case pullSaved(id: UInt32, file: UInt8)
    /// Viewer → Screen. Nothing of file `file` was kept here; the Screen goes on with the next one.
    case pullRefused(id: UInt32, file: UInt8, ScreenFileRefusal)
    /// Viewer → Screen. Stop the whole request; this Mac keeps nothing still arriving.
    case pullCancel(id: UInt32)
    /// Screen → Viewer. The person picked files: `count` follow, numbered 1…`count`; `skipped` were left out (folders, links,
    /// files that cannot be read or are too large, and any past `maxPullFiles`).
    case pullPicked(id: UInt32, count: UInt8, skipped: UInt16)
    /// Screen → Viewer. File `file` comes next: its size and name (a name only, never a path).
    case pullOffer(id: UInt32, file: UInt8, size: UInt64, name: String)
    /// Screen → Viewer. The bytes of file `file` at `offset`, right after the last chunk; 1...`chunkSize` bytes.
    case pullChunk(id: UInt32, file: UInt8, offset: UInt64, data: Data)
    /// Screen → Viewer. Every byte of file `file` was sent; this is their SHA-256.
    case pullFinish(id: UInt32, file: UInt8, sha256: Data)
    /// Screen → Viewer. The request is over before every picked file was handled, or nothing was picked.
    case pullEnded(id: UInt32, ScreenFilePullStop)

    public static let chunkSize = 64 * 1024
    /// Chunks the Viewer sends before it waits for the Screen to say it wrote them: 256 KiB in flight at most. The Screen
    /// keeps to the same window when it sends a pulled file.
    public static let window = 4
    public static let maxFileSize: UInt64 = 4 << 30
    public static let maxNameBytes = 255
    /// Files one 가져오기 sends at most.
    public static let maxPullFiles = 32

    private enum Tag: UInt8 {
        case offer = 1, chunk, finish, cancel, open, reveal
        case pull = 7, pullAccepted, pullReceived, pullSaved, pullRefused, pullCancel
        case accepted = 0x81, received, saved, refused, shown
        case pullPicked = 0x86, pullOffer, pullChunk, pullFinish, pullEnded
    }

    public var id: UInt32 {
        switch self {
        case let .offer(id, _, _), let .chunk(id, _, _), let .finish(id, _), let .cancel(id), let .accepted(id),
             let .received(id, _), let .saved(id, _), let .refused(id, _), let .open(id), let .reveal(id), let .shown(id, _): id
        case let .pull(id), let .pullAccepted(id, _), let .pullReceived(id, _, _), let .pullSaved(id, _), let .pullRefused(id, _, _),
             let .pullCancel(id), let .pullPicked(id, _, _), let .pullOffer(id, _, _, _), let .pullChunk(id, _, _, _),
             let .pullFinish(id, _, _), let .pullEnded(id, _): id
        }
    }

    public var sender: ChannelRole {
        switch self {
        case .offer, .chunk, .finish, .cancel, .open, .reveal: .device
        case .accepted, .received, .saved, .refused, .shown: .mac
        case .pull, .pullAccepted, .pullReceived, .pullSaved, .pullRefused, .pullCancel: .device
        case .pullPicked, .pullOffer, .pullChunk, .pullFinish, .pullEnded: .mac
        }
    }

    /// A 가져오기 message: sent and read only on a channel both ends agreed to pulls on, anything else ends the session.
    public var isPull: Bool {
        switch self {
        case .pull, .pullAccepted, .pullReceived, .pullSaved, .pullRefused, .pullCancel,
             .pullPicked, .pullOffer, .pullChunk, .pullFinish, .pullEnded: true
        case .offer, .chunk, .finish, .cancel, .open, .reveal, .accepted, .received, .saved, .refused, .shown: false
        }
    }

    /// Anything short, long, out of range or unknown is malformed: the receiver ends the session, as for a control message.
    public init(decoding payload: Data) throws {
        let bytes = [UInt8](payload)
        guard bytes.count >= 5, let tag = Tag(rawValue: bytes[0]) else { throw ScreenControlWireError.malformed }
        let id = Self.uint32(bytes, at: 1)
        guard id != 0 else { throw ScreenControlWireError.malformed }
        switch tag {
        case .offer:
            guard bytes.count >= 15 else { throw ScreenControlWireError.malformed }
            let size = Self.uint64(bytes, at: 5), length = Int(bytes[13]) << 8 | Int(bytes[14])
            guard size <= Self.maxFileSize, (1...Self.maxNameBytes).contains(length), bytes.count == 15 + length,
                  let name = String(bytes: bytes[15...], encoding: .utf8) else { throw ScreenControlWireError.malformed }
            self = .offer(id: id, size: size, name: name)
        case .chunk:
            guard bytes.count > 13, bytes.count - 13 <= Self.chunkSize else { throw ScreenControlWireError.malformed }
            self = .chunk(id: id, offset: Self.uint64(bytes, at: 5), data: Data(bytes[13...]))
        case .finish:
            guard bytes.count == 37 else { throw ScreenControlWireError.malformed }
            self = .finish(id: id, sha256: Data(bytes[5...]))
        case .cancel:
            guard bytes.count == 5 else { throw ScreenControlWireError.malformed }
            self = .cancel(id: id)
        case .open:
            guard bytes.count == 5 else { throw ScreenControlWireError.malformed }
            self = .open(id: id)
        case .reveal:
            guard bytes.count == 5 else { throw ScreenControlWireError.malformed }
            self = .reveal(id: id)
        case .shown:
            guard bytes.count == 6, bytes[5] <= 1 else { throw ScreenControlWireError.malformed }
            self = .shown(id: id, opened: bytes[5] == 1)
        case .accepted:
            guard bytes.count == 5 else { throw ScreenControlWireError.malformed }
            self = .accepted(id: id)
        case .received:
            guard bytes.count == 13 else { throw ScreenControlWireError.malformed }
            self = .received(id: id, bytes: Self.uint64(bytes, at: 5))
        case .saved:
            guard bytes.count >= 7 else { throw ScreenControlWireError.malformed }
            let length = Int(bytes[5]) << 8 | Int(bytes[6])
            guard (1...Self.maxNameBytes).contains(length), bytes.count == 7 + length,
                  let name = String(bytes: bytes[7...], encoding: .utf8) else { throw ScreenControlWireError.malformed }
            self = .saved(id: id, name: name)
        case .refused:
            guard bytes.count == 6, let reason = ScreenFileRefusal(rawValue: bytes[5]) else { throw ScreenControlWireError.malformed }
            self = .refused(id: id, reason)
        case .pull:
            guard bytes.count == 5 else { throw ScreenControlWireError.malformed }
            self = .pull(id: id)
        case .pullCancel:
            guard bytes.count == 5 else { throw ScreenControlWireError.malformed }
            self = .pullCancel(id: id)
        case .pullPicked:
            guard bytes.count == 8 else { throw ScreenControlWireError.malformed }
            let count = bytes[5], skipped = UInt16(bytes[6]) << 8 | UInt16(bytes[7])
            // Something was picked: at least one file follows or was left out.
            guard Int(count) <= Self.maxPullFiles, count > 0 || skipped > 0 else { throw ScreenControlWireError.malformed }
            self = .pullPicked(id: id, count: count, skipped: skipped)
        case .pullEnded:
            guard bytes.count == 6, let stop = ScreenFilePullStop(rawValue: bytes[5]) else { throw ScreenControlWireError.malformed }
            self = .pullEnded(id: id, stop)
        case .pullAccepted, .pullReceived, .pullSaved, .pullRefused, .pullOffer, .pullChunk, .pullFinish:
            // Each names one picked file, 1...maxPullFiles.
            guard bytes.count >= 6, (1...Self.maxPullFiles).contains(Int(bytes[5])) else { throw ScreenControlWireError.malformed }
            let file = bytes[5]
            switch tag {
            case .pullAccepted:
                guard bytes.count == 6 else { throw ScreenControlWireError.malformed }
                self = .pullAccepted(id: id, file: file)
            case .pullReceived:
                guard bytes.count == 14 else { throw ScreenControlWireError.malformed }
                self = .pullReceived(id: id, file: file, bytes: Self.uint64(bytes, at: 6))
            case .pullSaved:
                guard bytes.count == 6 else { throw ScreenControlWireError.malformed }
                self = .pullSaved(id: id, file: file)
            case .pullRefused:
                guard bytes.count == 7, let reason = ScreenFileRefusal(rawValue: bytes[6]) else { throw ScreenControlWireError.malformed }
                self = .pullRefused(id: id, file: file, reason)
            case .pullOffer:
                guard bytes.count >= 16 else { throw ScreenControlWireError.malformed }
                let size = Self.uint64(bytes, at: 6), length = Int(bytes[14]) << 8 | Int(bytes[15])
                guard size <= Self.maxFileSize, (1...Self.maxNameBytes).contains(length), bytes.count == 16 + length,
                      let name = String(bytes: bytes[16...], encoding: .utf8) else { throw ScreenControlWireError.malformed }
                self = .pullOffer(id: id, file: file, size: size, name: name)
            case .pullChunk:
                guard bytes.count > 14, bytes.count - 14 <= Self.chunkSize else { throw ScreenControlWireError.malformed }
                self = .pullChunk(id: id, file: file, offset: Self.uint64(bytes, at: 6), data: Data(bytes[14...]))
            case .pullFinish:
                guard bytes.count == 38 else { throw ScreenControlWireError.malformed }
                self = .pullFinish(id: id, file: file, sha256: Data(bytes[6...]))
            default: throw ScreenControlWireError.malformed
            }
        }
    }

    /// The wire form. Values outside the ranges above produce bytes no receiver accepts; senders check with `isValid`.
    public var encoded: Data {
        switch self {
        case let .offer(id, size, name):
            let text = Data(name.utf8)
            return Data([Tag.offer.rawValue]) + id.bigEndianData + size.bigEndianData + UInt16(clamping: text.count).bigEndianData + text
        case let .chunk(id, offset, data): return Data([Tag.chunk.rawValue]) + id.bigEndianData + offset.bigEndianData + data
        case let .finish(id, digest): return Data([Tag.finish.rawValue]) + id.bigEndianData + digest
        case let .cancel(id): return Data([Tag.cancel.rawValue]) + id.bigEndianData
        case let .accepted(id): return Data([Tag.accepted.rawValue]) + id.bigEndianData
        case let .received(id, bytes): return Data([Tag.received.rawValue]) + id.bigEndianData + bytes.bigEndianData
        case let .saved(id, name):
            let text = Data(name.utf8)
            return Data([Tag.saved.rawValue]) + id.bigEndianData + UInt16(clamping: text.count).bigEndianData + text
        case let .refused(id, reason): return Data([Tag.refused.rawValue]) + id.bigEndianData + Data([reason.rawValue])
        case let .open(id): return Data([Tag.open.rawValue]) + id.bigEndianData
        case let .reveal(id): return Data([Tag.reveal.rawValue]) + id.bigEndianData
        case let .shown(id, opened): return Data([Tag.shown.rawValue]) + id.bigEndianData + Data([opened ? 1 : 0])
        case let .pull(id): return Data([Tag.pull.rawValue]) + id.bigEndianData
        case let .pullAccepted(id, file): return Data([Tag.pullAccepted.rawValue]) + id.bigEndianData + Data([file])
        case let .pullReceived(id, file, bytes):
            return Data([Tag.pullReceived.rawValue]) + id.bigEndianData + Data([file]) + bytes.bigEndianData
        case let .pullSaved(id, file): return Data([Tag.pullSaved.rawValue]) + id.bigEndianData + Data([file])
        case let .pullRefused(id, file, reason):
            return Data([Tag.pullRefused.rawValue]) + id.bigEndianData + Data([file, reason.rawValue])
        case let .pullCancel(id): return Data([Tag.pullCancel.rawValue]) + id.bigEndianData
        case let .pullPicked(id, count, skipped):
            return Data([Tag.pullPicked.rawValue]) + id.bigEndianData + Data([count]) + skipped.bigEndianData
        case let .pullOffer(id, file, size, name):
            let text = Data(name.utf8)
            return Data([Tag.pullOffer.rawValue]) + id.bigEndianData + Data([file]) + size.bigEndianData
                + UInt16(clamping: text.count).bigEndianData + text
        case let .pullChunk(id, file, offset, data):
            return Data([Tag.pullChunk.rawValue]) + id.bigEndianData + Data([file]) + offset.bigEndianData + data
        case let .pullFinish(id, file, digest): return Data([Tag.pullFinish.rawValue]) + id.bigEndianData + Data([file]) + digest
        case let .pullEnded(id, stop): return Data([Tag.pullEnded.rawValue]) + id.bigEndianData + Data([stop.rawValue])
        }
    }

    /// Whether the wire form decodes back to this message.
    public var isValid: Bool { (try? ScreenFileMessage(decoding: encoded)) == self }

    private static func uint32(_ bytes: [UInt8], at index: Int) -> UInt32 {
        bytes[index..<index + 4].reduce(UInt32(0)) { $0 << 8 | UInt32($1) }
    }

    private static func uint64(_ bytes: [UInt8], at index: Int) -> UInt64 {
        bytes[index..<index + 8].reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
    }
}

/// The name a received file may take on the Screen: the offered name made safe for one path component of a Finder folder.
public enum ScreenFileName {
    /// Nil when nothing usable is left. Never a path: separators become 「-」, control characters go, and so do leading dots
    /// and spaces in any order, so 「..」, 「. ..」 and 「 . .zshenv」 are never the folder above nor a hidden file. The
    /// result is one `isSafeComponent` of at most `ScreenFileMessage.maxNameBytes` UTF-8 bytes, keeping a short extension.
    public static func sanitized(_ raw: String) -> String? {
        var text = raw.precomposedStringWithCanonicalMapping
        text = String(String.UnicodeScalarView(text.unicodeScalars.compactMap { scalar -> Unicode.Scalar? in
            if scalar == "/" || scalar == ":" || scalar == "\\" { return "-" }
            if scalar.properties.generalCategory == .control || scalar.properties.generalCategory == .format { return nil }
            return scalar
        }))
        // Scalar by scalar, until neither is left: trimming spaces, then dots, then spaces again once turned 「. ..」 into
        // 「..」 (2026-11-22 review). Scalars, not characters: a dot carrying a combining mark is still a leading dot byte.
        guard let start = text.unicodeScalars.firstIndex(where: { $0 != "." && !CharacterSet.whitespacesAndNewlines.contains($0) })
        else { return nil }
        text = String(text.unicodeScalars[start...]).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        let name = fitted(text, maxBytes: ScreenFileMessage.maxNameBytes)
        return isSafeComponent(name) ? name : nil
    }

    /// A folder name for the sending Mac: its name made safe, or 「다른 Mac」.
    public static func folder(forSender name: String) -> String {
        guard let name = sanitized(name).map({ fitted($0, maxBytes: 64) }), isSafeComponent(name) else { return "다른 Mac" }
        return name
    }

    /// One plain name inside a folder: not empty, not 「.」 or 「..」, no separator or NUL, not hidden (no leading dot), not
    /// starting with a space, and at most `ScreenFileMessage.maxNameBytes` bytes. What every name written into
    /// `~/AgentsToZ 받은 파일` must be, the folder for each Mac included (ScreenFileInbox checks it again before writing).
    public static func isSafeComponent(_ name: String) -> Bool {
        let bytes = Array(name.utf8)
        guard let first = name.unicodeScalars.first, bytes.count <= ScreenFileMessage.maxNameBytes,
              name != ".", name != "..", bytes.first != UInt8(ascii: "."),
              !bytes.contains(UInt8(ascii: "/")), !bytes.contains(0) else { return false }
        return !CharacterSet.whitespacesAndNewlines.contains(first)
    }

    /// 「보고서.pdf」, then 「보고서 2.pdf」, 「보고서 3.pdf」… for the `n`th try (1 is the name itself).
    public static func numbered(_ name: String, _ n: Int) -> String {
        guard n > 1 else { return name }
        let (stem, ext) = split(name)
        let suffix = " \(n)" + (ext.isEmpty ? "" : "." + ext)
        return fitted(stem, maxBytes: ScreenFileMessage.maxNameBytes - suffix.utf8.count) + suffix
    }

    private static func split(_ name: String) -> (stem: String, ext: String) {
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return (name, "") }
        let ext = String(name[name.index(after: dot)...])
        guard !ext.isEmpty, ext.utf8.count <= 16, !ext.contains(" ") else { return (name, "") }
        return (String(name[..<dot]), ext)
    }

    /// Cuts the stem, never the extension, to fit; whole characters only.
    private static func fitted(_ name: String, maxBytes: Int) -> String {
        guard name.utf8.count > maxBytes else { return name }
        let (stem, ext) = split(name)
        let tail = ext.isEmpty ? "" : "." + ext
        var kept = ""
        for character in stem {
            guard kept.utf8.count + String(character).utf8.count + tail.utf8.count <= maxBytes else { break }
            kept.append(character)
        }
        return kept.isEmpty ? String(name.prefix(1)) : kept + tail
    }
}

/// The Screen's half: decides about each message and writes the file. VideoPump hands it every `.file` message of a
/// session in order, with whether the session may send files right now, and sends back what it returns.
public protocol ScreenFileReceiving: Sendable {
    func receive(_ message: ScreenFileMessage, allowed: Bool) async -> [ScreenFileMessage]
    /// The session ended: throw away a file still arriving.
    func sessionEnded() async
}

/// How one file went, for the Viewer's window.
public enum ScreenFileSendResult: Equatable, Sendable {
    /// `id` names it to the Screen afterwards, for 「상대 Mac에서 열기」.
    case saved(id: UInt32, name: String)
    case refused(ScreenFileRefusal)
    /// Never reached the Screen's decision: unreadable here, the session ended, or the Screen stopped answering.
    case failed(String)
}

public enum ScreenFileShowFailure: Error, Equatable, Sendable {
    case refused(ScreenFileRefusal)
    /// The session ended or the Screen did not answer.
    case failed
}

public struct ScreenFileProgress: Equatable, Sendable {
    /// From 1.
    public var index: Int
    public var count: Int
    public var name: String
    public var sent: UInt64
    public var size: UInt64
}

/// Replies from the Screen, in order, for the sender to wait on. The session's receive loop delivers them.
actor ScreenFileReplies {
    private var buffered: [ScreenFileMessage] = []
    private var waiter: CheckedContinuation<ScreenFileMessage?, Never>?
    private var finished = false

    func deliver(_ message: ScreenFileMessage) {
        guard !finished else { return }
        if let waiter { self.waiter = nil; waiter.resume(returning: message); return }
        // More than the window's worth of unread replies means the Screen answers what was never asked.
        guard buffered.count < 64 else { return finish() }
        buffered.append(message)
    }

    func finish() {
        finished = true
        buffered.removeAll()
        waiter?.resume(returning: nil)
        waiter = nil
    }

    /// The next reply, or nil when the session ended or `timeout` passed first. One waiter at a time (the sender's).
    func next(timeout: Duration) async -> ScreenFileMessage? {
        if !buffered.isEmpty { return buffered.removeFirst() }
        guard !finished else { return nil }
        generation &+= 1
        let mine = generation
        let timer = Task { [weak self] in
            guard (try? await Task.sleep(for: timeout)) != nil else { return }
            await self?.expire(mine)
        }
        defer { timer.cancel() }
        return await withCheckedContinuation { waiter = $0 }
    }

    private var generation: UInt64 = 0

    /// A timer that fired late, after its wait was answered, never ends the next wait.
    private func expire(_ wait: UInt64) {
        guard wait == generation else { return }
        waiter?.resume(returning: nil)
        waiter = nil
    }
}

/// The Viewer's half: sends files one after another over one session, each only after the Screen took the last.
public actor ScreenFileSender {
    private let send: @Sendable (Data) async throws -> Void
    let replies = ScreenFileReplies()
    private var nextID: UInt32 = 1
    private var busy = false
    /// How long the Screen may take to answer one step before the file fails.
    private let timeout: Duration

    init(timeout: Duration = .seconds(30), send: @escaping @Sendable (Data) async throws -> Void) {
        self.timeout = timeout
        self.send = send
    }

    public var isSending: Bool { busy }

    /// Sends each file in turn; a folder or an unreadable file fails alone and the rest still go. Returns one result per
    /// URL, in order. Refuses a second batch while one runs.
    public func send(_ urls: [URL], progress: @escaping @Sendable (ScreenFileProgress) -> Void) async -> [ScreenFileSendResult]? {
        guard !busy else { return nil }
        busy = true
        defer { busy = false }
        var results: [ScreenFileSendResult] = []
        for (index, url) in urls.enumerated() {
            if Task.isCancelled { results.append(.failed("보내기를 멈췄습니다.")); continue }
            let id = nextID
            nextID = nextID == .max ? 1 : nextID + 1
            results.append(await sendOne(url, id: id) { sent, size in
                progress(ScreenFileProgress(index: index + 1, count: urls.count, name: url.lastPathComponent, sent: sent, size: size))
            })
        }
        return results
    }

    private func sendOne(_ url: URL, id: UInt32, progress: (UInt64, UInt64) -> Void) async -> ScreenFileSendResult {
        let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isDirectoryKey, .fileSizeKey])
        if values?.isDirectory == true { return .failed("폴더는 아직 보낼 수 없습니다. 파일을 골라 주세요.") }
        guard values?.isRegularFile == true, let rawSize = values?.fileSize, rawSize >= 0 else {
            return .failed("이 파일을 읽을 수 없습니다.")
        }
        let size = UInt64(rawSize)
        guard size <= ScreenFileMessage.maxFileSize else { return .refused(.tooLarge) }
        let name = ScreenFileName.sanitized(url.lastPathComponent) ?? "파일"
        guard let handle = try? FileHandle(forReadingFrom: url) else { return .failed("이 파일을 읽을 수 없습니다.") }
        defer { try? handle.close() }
        do {
            try await send(ScreenFileMessage.offer(id: id, size: size, name: name).encoded)
            switch await reply(for: id) {
            case .accepted?: break
            case .refused(_, let reason)?: return .refused(reason)
            default: return .failed("상대 Mac이 답하지 않습니다.")
            }
            var hasher = SHA256()
            var offset: UInt64 = 0, written: UInt64 = 0
            let inFlight = UInt64(ScreenFileMessage.chunkSize * ScreenFileMessage.window)
            progress(0, size)
            while written < size {
                while offset < size, offset - written < inFlight {
                    if Task.isCancelled { return await cancel(id, "보내기를 멈췄습니다.") }
                    let want = Int(min(UInt64(ScreenFileMessage.chunkSize), size - offset))
                    guard let data = try handle.read(upToCount: want), data.count == want else {
                        return await cancel(id, "보내는 동안 파일이 바뀌었습니다.")
                    }
                    hasher.update(data: data)
                    try await send(ScreenFileMessage.chunk(id: id, offset: offset, data: data).encoded)
                    offset += UInt64(want)
                }
                switch await reply(for: id) {
                case .received(_, let bytes)? where bytes > written && bytes <= offset:
                    written = bytes
                    progress(written, size)
                case .refused(_, let reason)?: return .refused(reason)
                case nil: return await cancel(id, "상대 Mac이 답하지 않습니다.")
                default: return await cancel(id, "상대 Mac의 답이 맞지 않습니다.")
                }
            }
            if let extra = try handle.read(upToCount: 1), !extra.isEmpty { return await cancel(id, "보내는 동안 파일이 바뀌었습니다.") }
            try await send(ScreenFileMessage.finish(id: id, sha256: Data(hasher.finalize())).encoded)
            switch await reply(for: id, timeout: timeout * 4) {
            case .saved(_, let saved)?: return .saved(id: id, name: saved)
            case .refused(_, let reason)?: return .refused(reason)
            default: return .failed("상대 Mac이 저장했는지 확인하지 못했습니다.")
            }
        } catch {
            return .failed("연결이 끊겨 보내지 못했습니다.")
        }
    }

    /// The next reply about `id`; replies about an earlier file (late after a cancel) are skipped.
    private func reply(for id: UInt32, timeout: Duration? = nil) async -> ScreenFileMessage? {
        while let message = await replies.next(timeout: timeout ?? self.timeout) {
            if message.id == id { return message }
        }
        return nil
    }

    /// Asks the Screen to open one saved file (`open`) or show this session's files in Finder. Nil while a batch is sending.
    public func show(_ id: UInt32, open: Bool) async -> Result<Bool, ScreenFileShowFailure>? {
        guard !busy else { return nil }
        busy = true
        defer { busy = false }
        do { try await send((open ? ScreenFileMessage.open(id: id) : .reveal(id: id)).encoded) } catch { return .failure(.failed) }
        switch await reply(for: id) {
        case .shown(_, let opened)?: return .success(opened)
        case .refused(_, let reason)?: return .failure(.refused(reason))
        default: return .failure(.failed)
        }
    }

    private func cancel(_ id: UInt32, _ reason: String) async -> ScreenFileSendResult {
        try? await send(ScreenFileMessage.cancel(id: id).encoded)
        return .failed(reason)
    }
}
