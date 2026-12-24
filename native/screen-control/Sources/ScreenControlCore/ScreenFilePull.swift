import CryptoKit
import Darwin
import Foundation

// 가져오기 (2026-11-22): files from the Mac a Viewer controls (AgentsToZ Screen) back to the Viewer's Mac, the reverse of
// ScreenFileTransfer.swift, asked for by the person. It is a trust boundary on both ends, so each end decides alone:
//
// - The Screen sends only what the person picked in an open panel it showed for that one request (files, not folders, at
//   most `ScreenFileMessage.maxPullFiles`), each opened once without following a link and read only through that
//   descriptor (on a queue of its own, so a slow disk holds up nothing else), and only while the session may control,
//   this Mac has neither paused remote input nor lowered the session to 「보기만」, and its screen is ready — the conditions
//   it receives files under (`InputReceiver.allowsFiles`). Either press stops a pull and closes the panel, as it stops
//   receiving.
// - The Viewer writes only for the request it made in this session and is still waiting on: one at a time, a random id,
//   over when the Screen ends it, when the session ends, when the person cancels it, or after `idleLimit` without
//   progress. Anything else is refused and writes nothing. Files land in `~/AgentsToZ 받은 파일/<그 Mac 이름>/` with the
//   receiver's guarantees (`ScreenFileInbox`), and nothing here opens or runs them.
//
// Both ends must agree to it in the key exchange (`ScreenSessionExtensions.filePull`, only beside files), so a peer from
// before it never sees these tags. Flow control is the sender's: at most `window` chunks in flight, so input and control on
// the same connection never wait behind a file.

/// The Screen's half of 가져오기 as VideoPump sees it: the pump hands it each pull message the Viewer sends, in order.
public protocol ScreenFilePullServing: Sendable {
    /// One 가져오기 message from the Viewer. `allowed` is read again before each step of a pull; `send` carries this end's
    /// records while the pull runs. Returns the answers to send now.
    func receive(_ message: ScreenFileMessage, allowed: @escaping @Sendable () -> Bool,
                 send: @escaping @Sendable (ScreenFileMessage) async throws -> Void) async -> [ScreenFileMessage]
    /// The session ended: stop, and close the panel if it is still open.
    func sessionEnded() async
}

/// How one pulled file is coming along, for the Viewer's window.
public struct ScreenFilePullProgress: Equatable, Sendable {
    /// From 1.
    public var index: Int
    public var count: Int
    public var name: String
    public var received: UInt64
    public var size: UInt64

    public init(index: Int, count: Int, name: String, received: UInt64, size: UInt64) {
        self.index = index; self.count = count; self.name = name; self.received = received; self.size = size
    }
}

/// Why a 가져오기 ended before every picked file was handled.
public enum ScreenFilePullEnd: Equatable, Sendable {
    /// The Screen stopped it, and said why.
    case stopped(ScreenFilePullStop)
    /// The person here cancelled it.
    case cancelled
    /// Nothing moved for `ScreenFilePullReceiver.idleLimit`.
    case expired
    case sessionEnded
    /// The Screen sent something out of order; this Mac stopped and kept nothing more.
    case mismatched
}

extension ScreenFileRefusal {
    /// The reason in 가져오기's words, where this Mac is the one that did not keep the file.
    public var pullText: String {
        switch self {
        case .tooLarge: "파일이 너무 큽니다. 한 번에 4GB까지 가져올 수 있습니다."
        case .noSpace: "이 Mac의 저장 공간이 부족합니다."
        case .badName: "이 파일 이름은 이 Mac에 저장할 수 없습니다."
        case .writeFailed: "이 Mac에 저장하지 못했습니다."
        case .corrupted: "받은 내용이 원본과 달라 저장하지 않았습니다."
        case .outOfOrder: "전송 순서가 어긋나 저장하지 않았습니다."
        // Never this Mac's own reason in a pull; kept as the Screen would say it.
        case .notAllowed, .busy, .cancelled, .notFound: text
        }
    }
}

/// What one 가져오기 brought.
public struct ScreenFilePullResult: Equatable, Sendable {
    /// In place on this Mac, in the order they came.
    public var saved: [URL] = []
    /// Files this Mac kept nothing of, and why.
    public var refused: [ScreenFileRefusal] = []
    /// Files the Screen left out: folders, links, unreadable or too large files, any past the limit.
    public var skipped = 0
    /// Nil when every file the Screen sent was handled.
    public var end: ScreenFilePullEnd?

    public init(saved: [URL] = [], refused: [ScreenFileRefusal] = [], skipped: Int = 0, end: ScreenFilePullEnd? = nil) {
        self.saved = saved; self.refused = refused; self.skipped = skipped; self.end = end
    }
}

#if os(macOS)
/// What one read of a picked file gave.
enum ScreenFilePullRead: Equatable, Sendable {
    /// Empty at the end of the file.
    case bytes(Data)
    case failed
}

/// A picked file as the Screen sends it. `ScreenFilePullSource` is the real one; checks stand in a disk that hangs.
/// Read only from its pull's `ScreenFilePullDisk`, one read after another.
protocol ScreenFilePullReadable: AnyObject, Sendable {
    var name: String { get }
    var size: UInt64 { get }
    func read(upToCount count: Int) -> ScreenFilePullRead
}

/// One picked file as the Screen sends it: opened once, without following a link, and read only through that descriptor,
/// so a path swapped after it was opened cannot change what is sent.
///
/// What this guarantees, exactly: `lstat` finds a regular file, `open` with `O_NOFOLLOW` refuses a link in the last place
/// of the path, and `fstat` of what opened must be the same device and inode `lstat` saw. A swap of the file itself between
/// the two is refused. A swap before `lstat` (between the person's pick and the open, which comes as soon as the panel
/// closes) or of a folder above it is not seen; from the open on, only that file's bytes are sent.
final class ScreenFilePullSource: ScreenFilePullReadable, @unchecked Sendable {
    let name: String
    let size: UInt64
    /// Used only on its pull's disk queue, one read at a time.
    private let handle: FileHandle

    private init(name: String, size: UInt64, handle: FileHandle) {
        self.name = name; self.size = size; self.handle = handle
    }

    func read(upToCount count: Int) -> ScreenFilePullRead {
        do { return .bytes(try handle.read(upToCount: count) ?? Data()) } catch { return .failed }
    }

    /// Nil for anything but a regular file: a link, a folder, a device or pipe, an unreadable file, one over 4 GiB or one
    /// whose name is over 255 bytes or has nothing usable left.
    static func open(_ url: URL) -> ScreenFilePullSource? {
        guard url.isFileURL else { return nil }
        let raw = url.lastPathComponent
        guard raw.utf8.count <= ScreenFileMessage.maxNameBytes, let name = ScreenFileName.sanitized(raw) else { return nil }
        var before = stat()
        guard lstat(url.path, &before) == 0, before.st_mode & S_IFMT == S_IFREG else { return nil }
        // O_NOFOLLOW: a link put in its place since fails here. O_NONBLOCK: a pipe put there cannot hold the open.
        let fd = Darwin.open(url.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_dev == before.st_dev, info.st_ino == before.st_ino,
              info.st_size >= 0, UInt64(info.st_size) <= ScreenFileMessage.maxFileSize else {
            Darwin.close(fd)
            return nil
        }
        let flags = fcntl(fd, F_GETFL)
        guard flags >= 0, fcntl(fd, F_SETFL, flags & ~O_NONBLOCK) == 0 else {
            Darwin.close(fd)
            return nil
        }
        return ScreenFilePullSource(name: name, size: UInt64(info.st_size), handle: FileHandle(fileDescriptor: fd, closeOnDealloc: true))
    }
}

/// Where one pull's opens and reads run: a serial queue of its own, never the host's actor. VideoPump hands every pull
/// message to that actor from the one loop that also carries input and control, so a file on a share that stopped
/// answering, or one a file provider downloads on first read, must hold up only itself (2026-11-22 review). Whoever waits
/// stops waiting as soon as its task is cancelled; the work then finishes alone, its result is dropped, and the file closes
/// when it does.
final class ScreenFilePullDisk: Sendable {
    private let queue: DispatchQueue

    init(label: String) { queue = DispatchQueue(label: label) }

    /// `work`'s result, or nil once the waiting task is cancelled.
    func run<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T? {
        let once = ScreenFilePullOnce<T>()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { (continuation: CheckedContinuation<T?, Never>) in
                guard once.wait(continuation) else { return }
                queue.async { once.resume(work()) }
            }
        } onCancel: {
            once.resume(nil)
        }
    }
}

/// Resumes one continuation once, with whichever comes first: the work's result, or nil for a cancel.
private final class ScreenFilePullOnce<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<T?, Never>?
    private var done = false
    private var value: T?

    /// False when it is already over (cancelled before the wait began): resumed at once, and the work need not run.
    func wait(_ continuation: CheckedContinuation<T?, Never>) -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard !done else { continuation.resume(returning: value); return false }
        self.continuation = continuation
        return true
    }

    func resume(_ value: T?) {
        lock.lock(); defer { lock.unlock() }
        guard !done else { return }
        done = true
        self.value = value
        continuation?.resume(returning: value)
        continuation = nil
    }
}

/// The Screen's half: for each request, the open panel (`pick`), then the picked files one after another, each only after
/// the Viewer took the last. One request at a time; the Viewer's cancel, a refusal of control or the session's end stops it.
public actor ScreenFilePullHost: ScreenFilePullServing {
    private let pick: @Sendable () async -> [URL]?
    private let open: @Sendable (URL) -> (any ScreenFilePullReadable)?
    private let timeout: Duration
    private let watchInterval: Duration
    private var current: UInt32?
    private var task: Task<Void, Never>?
    private var replies = ScreenFileReplies()
    private var ended = false

    /// `pick` shows this Mac's open panel and returns what the person picked there, or nil when they closed it; it must end
    /// when its task is cancelled. `timeout`: how long the Viewer may take to answer one step.
    public init(timeout: Duration = .seconds(30), pick: @escaping @Sendable () async -> [URL]?) {
        self.init(timeout: timeout, watchInterval: .milliseconds(500), pick: pick)
    }

    /// `open` stands in for `ScreenFilePullSource.open` in checks.
    init(timeout: Duration, watchInterval: Duration,
         open: @escaping @Sendable (URL) -> (any ScreenFilePullReadable)? = { ScreenFilePullSource.open($0) },
         pick: @escaping @Sendable () async -> [URL]?) {
        self.pick = pick
        self.open = open
        self.timeout = timeout
        self.watchInterval = watchInterval
    }

    public func receive(_ message: ScreenFileMessage, allowed: @escaping @Sendable () -> Bool,
                        send: @escaping @Sendable (ScreenFileMessage) async throws -> Void) async -> [ScreenFileMessage] {
        switch message {
        case let .pull(id):
            guard !ended, allowed() else { return [.pullEnded(id: id, .notAllowed)] }
            guard current == nil else { return [.pullEnded(id: id, .busy)] }
            current = id
            let replies = ScreenFileReplies()
            self.replies = replies
            // A pull just called off may still be closing its panel: this one opens after it.
            let previous = task
            task = Task {
                await previous?.value
                await self.run(id, replies: replies, allowed: allowed, send: send)
            }
            return []
        case let .pullCancel(id):
            if id == current { await stop() }
            return []
        case .pullAccepted(let id, _), .pullReceived(let id, _, _), .pullSaved(let id, _), .pullRefused(let id, _, _):
            // An answer about a request that is over (late after a cancel) changes nothing.
            if id == current { await replies.deliver(message) }
            return []
        case .offer, .chunk, .finish, .cancel, .open, .reveal, .accepted, .received, .saved, .refused, .shown,
             .pullPicked, .pullOffer, .pullChunk, .pullFinish, .pullEnded:
            return []
        }
    }

    public func sessionEnded() async {
        ended = true
        await stop()
    }

    private func stop() async {
        current = nil
        task?.cancel()
        await replies.finish()
    }

    private func run(_ id: UInt32, replies: ScreenFileReplies, allowed: @escaping @Sendable () -> Bool,
                     send: @escaping @Sendable (ScreenFileMessage) async throws -> Void) async {
        let stop = await transfer(id, replies: replies, allowed: allowed, send: send)
        // Called off by the Viewer or the session's end: the Viewer already let go, and nothing more is sent.
        if let stop, !Task.isCancelled { try? await send(.pullEnded(id: id, stop)) }
        if current == id { current = nil }
    }

    /// How one file went.
    private enum Outcome {
        /// Sent, or refused by the Viewer: on with the next file.
        case next
        /// The pull stops, and the Viewer hears why.
        case stop(ScreenFilePullStop)
        /// Called off (the Viewer cancelled, or the session ended): nothing more is sent.
        case calledOff
    }

    /// Nil when every picked file was handled, or the pull was called off.
    private func transfer(_ id: UInt32, replies: ScreenFileReplies, allowed: @escaping @Sendable () -> Bool,
                          send: @escaping @Sendable (ScreenFileMessage) async throws -> Void) async -> ScreenFilePullStop? {
        let urls = await pickWhileAllowed(allowed)
        guard !Task.isCancelled else { return nil }
        guard allowed() else { return .notAllowed }
        guard let urls else { return .cancelled }
        // Opened and read on this pull's own queue: this actor keeps answering the Viewer while a disk takes its time.
        let disk = ScreenFilePullDisk(label: "AgentsToZ.ScreenFilePull.\(id)")
        let open = self.open
        let opened = await disk.run { () -> ([any ScreenFilePullReadable], Int) in
            var sources: [any ScreenFilePullReadable] = []
            var skipped = 0
            for url in urls {
                if sources.count < ScreenFileMessage.maxPullFiles, let source = open(url) {
                    sources.append(source)
                } else {
                    skipped += 1
                }
            }
            return (sources, skipped)
        }
        guard let (sources, skipped) = opened, !Task.isCancelled else { return nil }
        do { try await send(.pullPicked(id: id, count: UInt8(sources.count), skipped: UInt16(clamping: skipped))) } catch { return nil }
        for (index, source) in sources.enumerated() {
            switch await sendOne(source, file: UInt8(index + 1), id: id, disk: disk, replies: replies, allowed: allowed, send: send) {
            case .next: continue
            case .stop(let stop): return stop
            case .calledOff: return nil
            }
        }
        return nil
    }

    /// The panel, closed again as soon as the session may no longer control. Nil when nothing was picked.
    private func pickWhileAllowed(_ allowed: @escaping @Sendable () -> Bool) async -> [URL]? {
        let pick = self.pick, interval = watchInterval
        let picking = Task { await pick() }
        let watcher = Task {
            while !Task.isCancelled {
                guard (try? await Task.sleep(for: interval)) != nil else { return }
                if !allowed() { picking.cancel(); return }
            }
        }
        defer { watcher.cancel() }
        let urls = await withTaskCancellationHandler { await picking.value } onCancel: { picking.cancel() }
        return urls?.isEmpty == false ? urls : nil
    }

    private func sendOne(_ source: any ScreenFilePullReadable, file: UInt8, id: UInt32, disk: ScreenFilePullDisk,
                         replies: ScreenFileReplies,
                         allowed: @escaping @Sendable () -> Bool,
                         send: @escaping @Sendable (ScreenFileMessage) async throws -> Void) async -> Outcome {
        // No answer in time: the Viewer went quiet, unless the wait ended because the pull was called off.
        func silence() -> Outcome { Task.isCancelled ? .calledOff : .stop(.noAnswer) }
        guard !Task.isCancelled else { return .calledOff }
        guard allowed() else { return .stop(.notAllowed) }
        do { try await send(.pullOffer(id: id, file: file, size: source.size, name: source.name)) } catch { return .calledOff }
        switch await reply(file, replies) {
        case .pullAccepted(_, file)?: break
        case .pullRefused(_, file, _)?: return .next
        case nil: return silence()
        default: return .stop(.mismatched)
        }
        var hasher = SHA256()
        var offset: UInt64 = 0, written: UInt64 = 0
        let inFlight = UInt64(ScreenFileMessage.chunkSize * ScreenFileMessage.window)
        while written < source.size {
            while offset < source.size, offset - written < inFlight {
                guard !Task.isCancelled else { return .calledOff }
                guard allowed() else { return .stop(.notAllowed) }
                let want = Int(min(UInt64(ScreenFileMessage.chunkSize), source.size - offset))
                guard let read = await disk.run({ source.read(upToCount: want) }), !Task.isCancelled else { return .calledOff }
                // Shorter than it was when it was opened: not what the person picked.
                guard case .bytes(let data) = read, data.count == want else { return .stop(.readFailed) }
                hasher.update(data: data)
                do { try await send(.pullChunk(id: id, file: file, offset: offset, data: data)) } catch { return .calledOff }
                offset += UInt64(want)
            }
            switch await reply(file, replies) {
            case .pullReceived(_, file, let bytes)? where bytes > written && bytes <= offset: written = bytes
            case .pullRefused(_, file, _)?: return .next
            case nil: return silence()
            default: return .stop(.mismatched)
            }
        }
        // Longer than it was when it was opened: not what the person picked either.
        guard let tail = await disk.run({ source.read(upToCount: 1) }), !Task.isCancelled else { return .calledOff }
        guard tail == .bytes(Data()) else { return .stop(.readFailed) }
        guard !Task.isCancelled else { return .calledOff }
        guard allowed() else { return .stop(.notAllowed) }
        do { try await send(.pullFinish(id: id, file: file, sha256: Data(hasher.finalize()))) } catch { return .calledOff }
        switch await reply(file, replies, timeout: timeout * 4) {
        case .pullSaved(_, file)?, .pullRefused(_, file, _)?: return .next
        case nil: return silence()
        default: return .stop(.mismatched)
        }
    }

    /// The Viewer's next answer about `file`; answers about an earlier file (late after its refusal) are skipped.
    private func reply(_ file: UInt8, _ replies: ScreenFileReplies, timeout: Duration? = nil) async -> ScreenFileMessage? {
        while let message = await replies.next(timeout: timeout ?? self.timeout) {
            switch message {
            case .pullAccepted(_, let about), .pullReceived(_, let about, _), .pullSaved(_, let about), .pullRefused(_, let about, _):
                if about < file { continue }
                return message
            default: return message
            }
        }
        return nil
    }
}

/// The Viewer's half: asks for files and writes what comes back, only for the request it is waiting on. One request at a
/// time per session.
public actor ScreenFilePullReceiver {
    /// A request with nothing moving for this long is over: the Screen is asked to stop, and anything arriving is dropped.
    public static let idleLimit: Duration = .seconds(15 * 60)

    private struct Pull {
        let id: UInt32
        let inbox: ScreenFileInbox
        let progress: @Sendable (ScreenFilePullProgress) -> Void
        let waiter: CheckedContinuation<ScreenFilePullResult, Never>
        var count: UInt8?
        /// The file expected next; files before it are handled.
        var next: UInt8 = 1
        /// The file taken and arriving now.
        var arriving: (file: UInt8, name: String, size: UInt64)?
        var result = ScreenFilePullResult()
        var lastProgress: ContinuousClock.Instant
    }

    private let send: @Sendable (Data) async throws -> Void
    private let idleLimit: Duration
    private let freeSpace: @Sendable (URL) -> Int64?
    private let makeID: @Sendable () -> UInt32
    private var pull: Pull?
    private var idleTimer: Task<Void, Never>?
    private var ended = false

    init(idleLimit: Duration = ScreenFilePullReceiver.idleLimit,
         freeSpace: @escaping @Sendable (URL) -> Int64? = ScreenFileInbox.availableSpace,
         makeID: @escaping @Sendable () -> UInt32 = { UInt32.random(in: 1...UInt32.max) },
         send: @escaping @Sendable (Data) async throws -> Void) {
        self.send = send
        self.idleLimit = idleLimit
        self.freeSpace = freeSpace
        self.makeID = makeID
    }

    /// Whether a request is outstanding.
    public var isPulling: Bool { pull != nil }

    /// Asks the Screen to let the person there pick files, and saves what comes into `folder`. Returns once the request is
    /// over; nil when one is already outstanding or the session ended.
    public func pull(into folder: URL, progress: @escaping @Sendable (ScreenFilePullProgress) -> Void) async -> ScreenFilePullResult? {
        guard pull == nil, !ended else { return nil }
        let picked = makeID()
        let id = picked == 0 ? 1 : picked
        let inbox = ScreenFileInbox(folder: folder, agent: "AgentsToZ Viewer", freeSpace: freeSpace)
        return await withCheckedContinuation { waiter in
            pull = Pull(id: id, inbox: inbox, progress: progress, waiter: waiter, lastProgress: .now)
            watchIdle(id)
            Task { await self.ask(id) }
        }
    }

    /// The person here stopped it: what is arriving is dropped and the Screen is told.
    public func cancel() async {
        guard let id = pull?.id else { return }
        end(id, .cancelled)
        try? await send(ScreenFileMessage.pullCancel(id: id).encoded)
    }

    /// The session ended: what is arriving is dropped, and no request starts again.
    public func sessionEnded() {
        ended = true
        if let id = pull?.id { end(id, .sessionEnded) }
    }

    /// One 가져오기 message from the Screen, in order (ScreenViewer's receive loop); returns the answers to send. Only the
    /// request outstanding here writes anything, and only into the file it took last.
    func receive(_ message: ScreenFileMessage) -> [ScreenFileMessage] {
        switch message {
        case let .pullPicked(id, count, skipped):
            // Unknown or over: this Mac asked for nothing, so nothing of it is kept.
            guard var current = pull, current.id == id else { return [.pullCancel(id: id)] }
            guard current.count == nil else { return mismatch(id) }
            current.count = count
            current.result.skipped = Int(skipped)
            current.lastProgress = .now
            pull = current
            finishIfDone(id)
            return []
        case let .pullOffer(id, file, size, name):
            guard var current = pull, current.id == id else { return [.pullCancel(id: id)] }
            guard let count = current.count, file == current.next, file <= count, current.arriving == nil else { return mismatch(id) }
            current.lastProgress = .now
            if let refusal = current.inbox.offer(id: UInt32(file), size: size, name: name) {
                pull = current
                return refuse(id, file, refusal)
            }
            // Shown as it is saved: made safe like the name it takes, so nothing the Screen sends can dress up the window.
            let shown = ScreenFileName.sanitized(name) ?? "파일"
            current.arriving = (file, shown, size)
            pull = current
            current.progress(ScreenFilePullProgress(index: Int(file), count: Int(count), name: shown, received: 0, size: size))
            return [.pullAccepted(id: id, file: file)]
        case let .pullChunk(id, file, offset, data):
            // Late, after this request ended here: nothing is written.
            guard var current = pull, current.id == id else { return [] }
            // A chunk still in flight for a file this Mac refused is dropped; bytes for a file it never took stop the request.
            guard let arriving = current.arriving, arriving.file == file else { return file < current.next ? [] : mismatch(id) }
            switch current.inbox.chunk(id: UInt32(file), offset: offset, data: data) {
            case .written(let bytes):
                current.lastProgress = .now
                pull = current
                current.progress(ScreenFilePullProgress(index: Int(file), count: Int(current.count ?? 0), name: arriving.name,
                                                        received: bytes, size: arriving.size))
                return [.pullReceived(id: id, file: file, bytes: bytes)]
            case .refused(let reason): return refuse(id, file, reason)
            case .notArriving, .saved: return mismatch(id)
            }
        case let .pullFinish(id, file, digest):
            guard var current = pull, current.id == id else { return [] }
            guard let arriving = current.arriving, arriving.file == file else { return file < current.next ? [] : mismatch(id) }
            switch current.inbox.finish(id: UInt32(file), sha256: digest) {
            case .saved(let url):
                current.result.saved.append(url)
                current.arriving = nil
                current.next += 1
                current.lastProgress = .now
                pull = current
                finishIfDone(id)
                return [.pullSaved(id: id, file: file)]
            case .refused(let reason): return refuse(id, file, reason)
            case .notArriving, .written: return mismatch(id)
            }
        case let .pullEnded(id, stop):
            if pull?.id == id { end(id, .stopped(stop)) }
            return []
        case .offer, .chunk, .finish, .cancel, .open, .reveal, .accepted, .received, .saved, .refused, .shown,
             .pull, .pullAccepted, .pullReceived, .pullSaved, .pullRefused, .pullCancel:
            // The receive loop reads only the Screen's messages here.
            return []
        }
    }

    private func ask(_ id: UInt32) async {
        do { try await send(ScreenFileMessage.pull(id: id).encoded) } catch { end(id, .sessionEnded) }
    }

    /// This Mac keeps nothing of `file` (the inbox already dropped it) and waits for the next one.
    private func refuse(_ id: UInt32, _ file: UInt8, _ reason: ScreenFileRefusal) -> [ScreenFileMessage] {
        guard var current = pull, current.id == id else { return [] }
        current.result.refused.append(reason)
        current.arriving = nil
        current.next = max(current.next, file + 1)
        current.lastProgress = .now
        pull = current
        finishIfDone(id)
        return [.pullRefused(id: id, file: file, reason)]
    }

    /// The Screen broke the order: stop here, keep nothing more, and tell it.
    private func mismatch(_ id: UInt32) -> [ScreenFileMessage] {
        end(id, .mismatched)
        return [.pullCancel(id: id)]
    }

    private func finishIfDone(_ id: UInt32) {
        guard let current = pull, current.id == id, let count = current.count, current.next > count, current.arriving == nil else { return }
        end(id, nil)
    }

    private func end(_ id: UInt32, _ reason: ScreenFilePullEnd?) {
        guard let current = pull, current.id == id else { return }
        current.inbox.discard()
        pull = nil
        idleTimer?.cancel()
        idleTimer = nil
        var result = current.result
        result.end = reason
        current.waiter.resume(returning: result)
    }

    private func lastProgress(of id: UInt32) -> ContinuousClock.Instant? {
        guard let current = pull, current.id == id else { return nil }
        return current.lastProgress
    }

    private func expire(_ id: UInt32) async {
        guard pull?.id == id else { return }
        end(id, .expired)
        try? await send(ScreenFileMessage.pullCancel(id: id).encoded)
    }

    private func watchIdle(_ id: UInt32) {
        idleTimer?.cancel()
        let limit = idleLimit
        idleTimer = Task { [weak self] in
            while true {
                guard let since = await self?.lastProgress(of: id) else { return }
                let left = limit - (ContinuousClock.now - since)
                if left <= .zero { await self?.expire(id); return }
                guard (try? await Task.sleep(for: left)) != nil else { return }
            }
        }
    }
}
#endif
