#if os(macOS)
import CoreServices
import CryptoKit
import Darwin
import Foundation

/// Where arriving files are written, one at a time, into one fixed folder: the part the Screen's receiver (files a Viewer
/// sends, ScreenHost/ScreenFileReceiver.swift) and the Viewer's 가져오기 (files a Screen sends back, ScreenFilePull.swift)
/// share, so both ends keep the same guarantees. Moved here from ScreenFileReceiver on 2026-11-22 without changing them.
///
/// A file arrives into a hidden part file beside its final place and appears under its name only once every byte is there
/// and hashes to what the sender named. It never replaces a file: a taken name becomes 「이름 2.확장자」. It carries macOS's
/// quarantine mark, so an app or script received this way is checked by Gatekeeper the first time someone opens it. The
/// folder must be one Mac's folder right inside the inbox (`isMacFolder`) and a real folder (a link would send the file
/// elsewhere), every name a plain one (`ScreenFileName.isSafeComponent`), and a file must leave `spaceMargin` free.
///
/// Not Sendable: each instance belongs to one actor (the receiver of one session), which calls it in order.
public final class ScreenFileInbox {
    public static let folderName = "AgentsToZ 받은 파일"
    /// Free space a file must leave on the volume.
    public static let spaceMargin: Int64 = 1 << 30

    /// `~/AgentsToZ 받은 파일/<그 Mac 이름>/`: one folder per other Mac, the same name on both ends.
    public static func folder(forSender name: String, home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
        home.appending(path: folderName, directoryHint: .isDirectory)
            .appending(path: ScreenFileName.folder(forSender: name), directoryHint: .isDirectory)
    }

    /// Whether `folder` is one other Mac's folder right inside an inbox: `<home>/AgentsToZ 받은 파일/<one safe name>`, spelled
    /// with no `.` or `..` anywhere, so neither a strange Mac name nor a strange path can put a file anywhere else. Checked
    /// before every file, whatever made the folder: a Mac named 「. ..」 once made it `~` itself (2026-11-22 review).
    public static func isMacFolder(_ folder: URL) -> Bool {
        guard folder.isFileURL else { return false }
        let parts = folder.pathComponents
        guard parts.count >= 3, parts.first == "/",
              !parts.dropFirst().contains(where: { $0.isEmpty || $0 == "." || $0 == ".." }) else { return false }
        return parts[parts.count - 2] == folderName && ScreenFileName.isSafeComponent(parts[parts.count - 1])
    }

    public static let availableSpace: @Sendable (URL) -> Int64? = { url in
        (try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage
    }

    /// What one chunk or the last step did.
    public enum Step: Equatable {
        /// Not about the file arriving now (a late chunk of a file that is gone): nothing was written.
        case notArriving
        /// The file holds this many bytes now.
        case written(UInt64)
        /// In place under its final name.
        case saved(URL)
        /// Nothing of the file was kept.
        case refused(ScreenFileRefusal)
    }

    private struct Arriving {
        let id: UInt32
        let size: UInt64
        let name: String
        let part: URL
        let handle: FileHandle
        var written: UInt64 = 0
        var hasher = SHA256()
    }

    public let folder: URL
    private let agent: String
    private let freeSpace: @Sendable (URL) -> Int64?
    private var arriving: Arriving?

    /// `agent` names the app in the quarantine mark (「AgentsToZ Screen」, 「AgentsToZ Viewer」).
    public init(folder: URL, agent: String, freeSpace: @escaping @Sendable (URL) -> Int64? = ScreenFileInbox.availableSpace) {
        self.folder = folder
        self.agent = agent
        self.freeSpace = freeSpace
    }

    /// The id of the file arriving now, if one is.
    public var arrivingID: UInt32? { arriving?.id }

    /// Takes the offered file (nil) or says why not. Taken, it is now the file arriving; nothing is in the folder yet but
    /// its hidden part file.
    public func offer(id: UInt32, size: UInt64, name: String) -> ScreenFileRefusal? {
        guard arriving == nil else { return .busy }
        guard let safe = ScreenFileName.sanitized(name) else { return .badName }
        guard size <= ScreenFileMessage.maxFileSize else { return .tooLarge }
        guard Self.isMacFolder(folder), prepareFolder() else { return .writeFailed }
        if let free = freeSpace(folder), free < Int64(clamping: size) + Self.spaceMargin { return .noSpace }
        let part = folder.appending(path: ".atz-\(UUID().uuidString.lowercased()).part")
        let fd = open(part.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o644)
        guard fd >= 0 else { return .writeFailed }
        arriving = Arriving(id: id, size: size, name: safe, part: part, handle: FileHandle(fileDescriptor: fd, closeOnDealloc: true))
        return nil
    }

    /// Writes the bytes at `offset`, which must follow the last ones. A chunk out of order or past the size, or a failed
    /// write, throws the file away.
    public func chunk(id: UInt32, offset: UInt64, data: Data) -> Step {
        guard var file = arriving, file.id == id else { return .notArriving }
        guard offset == file.written, file.written + UInt64(data.count) <= file.size else {
            discard(); return .refused(.outOfOrder)
        }
        do { try file.handle.write(contentsOf: data) } catch { discard(); return .refused(.writeFailed) }
        file.hasher.update(data: data)
        file.written += UInt64(data.count)
        arriving = file
        return .written(file.written)
    }

    /// Every byte was sent: in place under its name, marked, when they all arrived and hash to `digest`.
    public func finish(id: UInt32, sha256 digest: Data) -> Step {
        guard let file = arriving, file.id == id else { return .notArriving }
        guard file.written == file.size else { discard(); return .refused(.outOfOrder) }
        guard Data(file.hasher.finalize()) == digest else { discard(); return .refused(.corrupted) }
        do {
            try file.handle.synchronize()
            try file.handle.close()
        } catch { discard(); return .refused(.writeFailed) }
        guard Self.quarantine(file.part, agent: agent), let placed = place(file.part, as: file.name) else {
            discard(); return .refused(.writeFailed)
        }
        arriving = nil
        return .saved(placed)
    }

    /// Throws away the file arriving now, part file and all.
    public func discard() {
        guard let file = arriving else { return }
        arriving = nil
        try? file.handle.close()
        unlink(file.part.path)
    }

    /// The folder exists and is a real folder, not a link that would send the file elsewhere; so is the folder above it.
    private func prepareFolder() -> Bool {
        do { try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true) } catch { return false }
        for url in [folder.deletingLastPathComponent(), folder] {
            var info = stat()
            guard lstat(url.path, &info) == 0, info.st_mode & S_IFMT == S_IFDIR else { return false }
        }
        return true
    }

    /// Moves the part file to `name`, or the first free 「name N」, never over an existing file, and only to a plain name in
    /// this folder itself.
    private func place(_ part: URL, as name: String) -> URL? {
        for n in 1...999 {
            let candidate = ScreenFileName.numbered(name, n)
            guard ScreenFileName.isSafeComponent(candidate) else { return nil }
            let target = folder.appending(path: candidate)
            guard target.deletingLastPathComponent().pathComponents == folder.pathComponents else { return nil }
            if renamex_np(part.path, target.path, UInt32(RENAME_EXCL)) == 0 { return target }
            guard errno == EEXIST else { return nil }
        }
        return nil
    }

    /// The mark Safari and Mail put on downloads, so Gatekeeper checks a received app or script when it is first opened.
    public static func quarantine(_ url: URL, agent: String) -> Bool {
        var values = URLResourceValues()
        values.quarantineProperties = [
            kLSQuarantineAgentNameKey as String: agent,
            kLSQuarantineTypeKey as String: kLSQuarantineTypeOtherDownload as String,
        ]
        var marked = url
        do { try marked.setResourceValues(values) } catch { return false }
        return getxattr(url.path, "com.apple.quarantine", nil, 0, 0, XATTR_NOFOLLOW) > 0
    }
}
#endif
