#if os(macOS)
import Foundation
import ScreenControlCore
import UniformTypeIdentifiers

/// Saves files a Mac controller sends during a session (ScreenFileTransfer.swift), into one fixed folder per sending Mac:
/// `~/AgentsToZ 받은 파일/<그 Mac 이름>/`. The Viewer never names a folder. Not `~/Downloads`: macOS asks the person at this
/// Mac before an app first writes there, and a remote click cannot answer that prompt, so an unattended Mac would never
/// receive anything.
///
/// The writing itself is `ScreenFileInbox` (ScreenControlCore), shared with the Viewer's 가져오기: a hidden part file, the
/// hash checked before the file takes its name, never over another file, with macOS's quarantine mark. This actor adds what
/// is the Screen's alone: whether the session may send files right now, and 「상대 Mac에서 열기」 for what it saved.
public actor ScreenFileReceiver: ScreenFileReceiving {
    public static let folderName = ScreenFileInbox.folderName
    /// Free space a file must leave on the volume.
    static let spaceMargin: Int64 = ScreenFileInbox.spaceMargin

    public static func folder(forSender name: String, home: URL = FileManager.default.homeDirectoryForCurrentUser) -> URL {
        ScreenFileInbox.folder(forSender: name, home: home)
    }

    private let inbox: ScreenFileInbox
    private let saved: @Sendable (URL) -> Void
    private let present: @Sendable (ScreenFilePresentation) async -> Void
    /// What this session saved, by the id the Viewer used: the only files 「상대 Mac에서 열기」 may name.
    private var placed: [(id: UInt32, url: URL)] = []

    /// `saved` hears each file once it is in place under its final name; `present` opens one or shows files in Finder.
    public init(folder: URL, freeSpace: @escaping @Sendable (URL) -> Int64? = ScreenFileReceiver.availableSpace,
                saved: @escaping @Sendable (URL) -> Void = { _ in },
                present: @escaping @Sendable (ScreenFilePresentation) async -> Void = { _ in }) {
        inbox = ScreenFileInbox(folder: folder, agent: "AgentsToZ Screen", freeSpace: freeSpace)
        self.saved = saved
        self.present = present
    }

    public func receive(_ message: ScreenFileMessage, allowed: Bool) async -> [ScreenFileMessage] {
        switch message {
        case let .offer(id, size, name):
            guard allowed else { return [.refused(id: id, .notAllowed)] }
            if let refusal = inbox.offer(id: id, size: size, name: name) { return [.refused(id: id, refusal)] }
            return [.accepted(id: id)]
        case let .chunk(id, offset, data):
            // A chunk still in flight after a refusal or a cancel is about a file that is gone.
            guard inbox.arrivingID == id else { return [] }
            guard allowed else { inbox.discard(); return [.refused(id: id, .notAllowed)] }
            switch inbox.chunk(id: id, offset: offset, data: data) {
            case .written(let bytes): return [.received(id: id, bytes: bytes)]
            case .refused(let reason): return [.refused(id: id, reason)]
            case .notArriving, .saved: return []
            }
        case let .finish(id, digest):
            guard inbox.arrivingID == id else { return [] }
            guard allowed else { inbox.discard(); return [.refused(id: id, .notAllowed)] }
            switch inbox.finish(id: id, sha256: digest) {
            case .saved(let url):
                self.placed.append((id, url))
                saved(url)
                return [.saved(id: id, name: url.lastPathComponent)]
            case .refused(let reason): return [.refused(id: id, reason)]
            case .notArriving, .written: return []
            }
        case let .cancel(id):
            if inbox.arrivingID == id { inbox.discard() }
            return []
        case let .open(id), let .reveal(id):
            // The same as the person at the Viewer double-clicking it in Finder on that Mac, so only while they may control.
            guard allowed else { return [.refused(id: id, .notAllowed)] }
            let existing = placed.filter { FileManager.default.fileExists(atPath: $0.url.path) }
            guard let file = existing.first(where: { $0.id == id }) else { return [.refused(id: id, .notFound)] }
            if case .open = message, ScreenFileOpening.opensDirectly(file.url) {
                await present(.open(file.url))
                return [.shown(id: id, opened: true)]
            }
            await present(.reveal(message == .reveal(id: id) ? existing.map(\.url) : [file.url]))
            return [.shown(id: id, opened: false)]
        case .accepted, .received, .saved, .refused, .shown:
            return []
        case .pull, .pullAccepted, .pullReceived, .pullSaved, .pullRefused, .pullCancel,
             .pullPicked, .pullOffer, .pullChunk, .pullFinish, .pullEnded:
            // 가져오기 goes to ScreenFilePullHost (VideoPump routes it), never here.
            return []
        }
    }

    public func sessionEnded() async { inbox.discard() }

    /// The mark Safari and Mail put on downloads, so Gatekeeper checks a received app or script when it is first opened.
    static func quarantine(_ url: URL) -> Bool { ScreenFileInbox.quarantine(url, agent: "AgentsToZ Screen") }

    public static let availableSpace: @Sendable (URL) -> Int64? = ScreenFileInbox.availableSpace
}

/// What 「상대 Mac에서 열기」 does on this Mac.
public enum ScreenFilePresentation: Equatable, Sendable {
    /// Open with its default app.
    case open(URL)
    /// Select in Finder, opening nothing.
    case reveal([URL])
}

/// Which received files open straight away. Documents, pictures, movies, sound and archives do; anything that could run
/// code when opened (apps, scripts, installers, disk images, Terminal and Shortcuts files, profiles, links) is only shown in
/// Finder, where the person decides. An unknown type is shown, not opened.
public enum ScreenFileOpening {
    static let neverOpened: [UTType] = [.application, .applicationBundle, .executable, .script, .shellScript, .package, .bundle,
                                        .diskImage, .internetLocation, .internetShortcut, .unixExecutable, .appleScript, .osaScript]
        + ["com.apple.installer-package-archive", "com.apple.terminal.shell-script", "com.apple.terminal.settings",
           "com.apple.shortcut", "com.apple.mobileconfig", "com.apple.finder.fileloc", "com.sun.java-archive",
           "com.apple.automator-workflow", "com.apple.systempreference.prefpane"].compactMap(UTType.init)

    public static func opensDirectly(_ url: URL) -> Bool {
        guard let type = UTType(filenameExtension: url.pathExtension), url.pathExtension.isEmpty == false else { return false }
        guard type.conforms(to: .content) || type.conforms(to: .archive) else { return false }
        return !neverOpened.contains { type.conforms(to: $0) }
    }
}
#endif
