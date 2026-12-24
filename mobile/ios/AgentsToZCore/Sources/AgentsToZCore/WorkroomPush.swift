import CryptoKit
import Foundation

// A tapped lock-screen Workroom notice opens exactly that Workroom session (journey ④, C9–C11). The pure parts live here:
// the tap value the page is handed, which Mac each saved workspace page proved it reaches (`WorkroomPushBindings`), the
// one-shot hand-off to the current page (`WorkroomPushHandoff`) and where a tap goes (`WorkroomPushRoute`). The page opens a
// session only on a host whose identity, read fresh in that page life, equals `mac`: a binding here only says which saved
// workspace to open, never that a session may be opened. Nothing here types or sends anything to a session.

/// Local evidence of a single pinned Mac's APNs registration. Delivery and the Mac's settings are separate.
public enum WorkroomPushSubscriptionState: Equatable, Sendable {
    case missing, needsRenewal, stored

    public init(saved: Bool, tokenChanged: Bool) {
        if tokenChanged { self = .needsRenewal }
        else { self = saved ? .stored : .missing }
    }

    public var detail: String {
        switch self {
        case .missing: "이 기기에 저장된 알림 구독을 찾지 못했습니다."
        case .needsRenewal: "이 기기의 알림 토큰이 바뀌었습니다."
        case .stored: "이 기기에 이 Mac의 알림 구독이 저장되어 있습니다."
        }
    }

    public func actionTitle(method: String) -> String {
        self == .needsRenewal ? "알림 다시 켜기 · \(method)" : "알림 받기 · \(method)"
    }
}

/// A verified Workroom tap as the page receives it: `{mac, session, turn, kind}` exactly, plus its one-use `id`.
public struct WorkroomPushTap: Sendable, Equatable {
    /// Older than this (since `receivedAt`): dropped at every hop. Matches the tap slot's ten minutes.
    public static let maxAge: TimeInterval = 600
    public static let kinds: Set<String> = ["needs-answer", "turn-finished", "turn-stalled", "exited"]
    /// The largest integer JSON and the page read exactly (2^53 - 1).
    static let maxTurn: UInt64 = 9_007_199_254_740_991

    /// 32 lowercase hex: the notice's nonce. Changes for every tap.
    public let id: String
    /// 64 lowercase hex: SHA-256 of the signing Mac's X9.63 key.
    public let mac: String
    /// 32 lowercase hex: the Mac's 16-byte session hash.
    public let session: String
    /// Decimal, for the page only; nothing chooses by it.
    public let turn: String
    public let kind: String
    public let receivedAt: Date

    public init?(id: String, mac: String, session: String, turn: String, kind: String, receivedAt: Date) {
        guard Self.isHex(id, count: 32), Self.isHex(mac, count: 64), Self.isHex(session, count: 32), Self.isTurn(turn),
              Self.kinds.contains(kind) else { return nil }
        self.id = id; self.mac = mac; self.session = session; self.turn = turn; self.kind = kind; self.receivedAt = receivedAt
    }

    /// Beyond `maxAge` either way (a clock jump backwards counts too).
    public func isExpired(at now: Date) -> Bool { abs(now.timeIntervalSince(receivedAt)) > Self.maxAge }

    /// What `ready` replies: `{id, tap: {mac, session, turn, kind}}`, strings only.
    public var envelope: [String: Any] {
        ["id": id, "tap": ["mac": mac, "session": session, "turn": turn, "kind": kind]]
    }

    /// The tap's `mac` from the signing Mac's X9.63 public key: lowercase hex of its SHA-256. The Mac derives its own
    /// identity the same way (`ScreenControlIdentity.fingerprint`, printed by `--workroom-viewer-fingerprint` and returned by
    /// `push.identity`); if either side changed its encoding every tap would quietly stop matching, so a golden test pins it.
    public static func macFingerprint(x963PublicKey: Data) -> String {
        hex(Data(SHA256.hash(data: x963PublicKey)))
    }

    public static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

    public static func isHex(_ value: String, count: Int) -> Bool {
        value.utf8.count == count && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    static func isTurn(_ value: String) -> Bool {
        guard (1...16).contains(value.utf8.count), value.utf8.allSatisfy({ (48...57).contains($0) }),
              let number = UInt64(value) else { return false }
        return number <= maxTurn && String(number) == value
    }
}

/// Which Macs each saved internet workspace's page proved it is connected to, so a tap can reopen the workspace that
/// reaches its Mac. LAN workspaces are never stored. A binding is a routing hint only: the page checks the Mac again
/// before it opens anything.
public struct WorkroomPushBindings {
    static let key = "agentstoz.workroom.push-bindings"
    public static let macsPerWorkspace = 16
    public static let maxWorkspaces = 4

    private struct Entry: Codable, Equatable { var mac: String; var at: Int64 }
    private struct Document: Codable { var version: Int; var workspaces: [String: [Entry]] }

    private let store: WorkroomPreferenceStore
    public init(store: WorkroomPreferenceStore) { self.store = store }

    /// `bundled:<portal origin>|<supabase url>` or `web:<origin>`; nil for a LAN workspace.
    public static func workspaceKey(_ workspace: SavedWorkspace) -> String? {
        switch workspace {
        case .bundled(let config): config.projectStorageKey
        case .web(let origin): "web:" + origin
        case .lan: nil
        }
    }

    /// Records that this workspace's page reaches `mac`. False when nothing was stored (LAN, a malformed `mac`).
    @discardableResult
    public func bind(mac: String, workspace: SavedWorkspace, at: Date) -> Bool {
        guard let key = Self.workspaceKey(workspace), WorkroomPushTap.isHex(mac, count: 64) else { return false }
        var workspaces = load()
        var entries = (workspaces[key] ?? []).filter { $0.mac != mac }
        entries.append(Entry(mac: mac, at: Int64(at.timeIntervalSince1970.rounded(.down))))
        // Least recently used first: stable by `at`, so binds within one second keep their order.
        entries = Self.byAge(entries)
        if entries.count > Self.macsPerWorkspace { entries.removeFirst(entries.count - Self.macsPerWorkspace) }
        workspaces[key] = entries
        while workspaces.count > Self.maxWorkspaces {
            // The workspace whose newest binding is oldest goes; never the one just bound.
            guard let oldest = workspaces.filter({ $0.key != key })
                .min(by: { ($0.value.map(\.at).max() ?? .min, $0.key) < ($1.value.map(\.at).max() ?? .min, $1.key) })?.key else { break }
            workspaces[oldest] = nil
        }
        save(workspaces)
        return true
    }

    public func isBound(mac: String, workspace: SavedWorkspace) -> Bool {
        guard let key = Self.workspaceKey(workspace) else { return false }
        return load()[key]?.contains { $0.mac == mac } ?? false
    }

    /// Keeps only the bindings of these workspaces: a replaced bundled configuration or a forgotten workspace loses its own.
    public func prune(keeping workspaces: [SavedWorkspace]) {
        guard store.data(forKey: Self.key) != nil else { return }
        let kept = Set(workspaces.compactMap(Self.workspaceKey))
        let current = load()
        let pruned = current.filter { kept.contains($0.key) }
        if pruned.count != current.count || store.data(forKey: Self.key).flatMap(Self.decode) == nil { save(pruned) }
    }

    public func forget(_ workspace: SavedWorkspace) {
        guard let key = Self.workspaceKey(workspace) else { return }
        var workspaces = load()
        guard workspaces.removeValue(forKey: key) != nil else { return }
        save(workspaces)
    }

    private static func byAge(_ entries: [Entry]) -> [Entry] {
        entries.enumerated().sorted { ($0.element.at, $0.offset) < ($1.element.at, $1.offset) }.map(\.element)
    }

    private static func decode(_ data: Data) -> [String: [Entry]]? {
        guard let document = try? JSONDecoder().decode(Document.self, from: data), document.version == 1 else { return nil }
        return document.workspaces
    }

    /// Unreadable data or another version reads as empty and is overwritten by the next write.
    private func load() -> [String: [Entry]] {
        guard let data = store.data(forKey: Self.key), let workspaces = Self.decode(data) else { return [:] }
        var clean: [String: [Entry]] = [:]
        for (key, entries) in workspaces {
            let valid = Self.byAge(entries.filter { WorkroomPushTap.isHex($0.mac, count: 64) })
            if !valid.isEmpty { clean[key] = Array(valid.suffix(Self.macsPerWorkspace)) }
        }
        return clean
    }

    private func save(_ workspaces: [String: [Entry]]) {
        guard !workspaces.isEmpty else { return store.removeObject(forKey: Self.key) }
        guard let data = try? JSONEncoder().encode(Document(version: 1, workspaces: workspaces)) else { return }
        store.set(data, forKey: Self.key)
    }
}

/// The public notification's workspace and its current website data store generation.
public struct WorkroomPushWorkspaceScope: Sendable, Equatable {
    public let projectKey: String
    public let storeIdentifier: UUID
    private let originalStoreIdentifier: UUID

    public init?(workspace: SavedWorkspace, storeIdentifier: UUID) {
        guard case .bundled(let config) = workspace else { return nil }
        projectKey = config.projectStorageKey
        originalStoreIdentifier = workspace.webDataStoreIdentifier
        self.storeIdentifier = storeIdentifier
    }

    /// Older subscriptions lack a generation and are usable only before the workspace is erased.
    public func admitsSubscription(generation: UUID?) -> Bool {
        (generation ?? originalStoreIdentifier) == storeIdentifier
    }
}

/// The one-shot hand-off of a tap to the current workspace page. A tap is handed over at most once, only when the page asks
/// (`ready`), and never put back: a new document, a missing ack or a page that never asks gets the plain notice instead.
public struct WorkroomPushHandoff: Sendable {
    /// A loaded document that has not asked for the tap by then gets the notice.
    public static let readyTimeout: TimeInterval = 20
    /// No document loaded this long after the tap: the notice.
    public static let unloadedLimit: TimeInterval = 60
    /// Handed over and not acknowledged this long: the notice, nothing redelivered.
    public static let ackTimeout: TimeInterval = 30
    public static let handedLimit = 16

    public enum Enqueued: Sendable, Equatable {
        /// Too old, or this id was handed over already.
        case dropped
        /// Waiting for the page to ask.
        case held
        /// Waiting, and the page already listens: wake it.
        case wake
    }

    private struct Pending: Sendable { let tap: WorkroomPushTap; let enqueuedAt: Date }
    private struct InFlight: Sendable { let tap: WorkroomPushTap; let handedAt: Date }

    private var pending: Pending?
    private var inFlight: InFlight?
    private var handed: [String] = []
    /// This document asked for a tap at least once.
    public private(set) var listening = false
    /// When the current document finished loading; nil before.
    public private(set) var loadedAt: Date?

    public init() {}

    /// There is something a `tick` may still have to settle.
    public var needsTicks: Bool { pending != nil || inFlight != nil }
    public var pendingTap: WorkroomPushTap? { pending?.tap }
    public var inFlightID: String? { inFlight?.tap.id }

    /// A newer tap replaces one not yet handed over (that one is dropped silently).
    public mutating func enqueue(_ tap: WorkroomPushTap, now: Date) -> Enqueued {
        guard !tap.isExpired(at: now), !handed.contains(tap.id) else { return .dropped }
        pending = Pending(tap: tap, enqueuedAt: now)
        return listening ? .wake : .held
    }

    /// The page asks. Returns the tap to hand over, once; nil when none waits.
    public mutating func ready(now: Date) -> WorkroomPushTap? {
        listening = true
        guard let waiting = pending else { return nil }
        pending = nil
        guard !waiting.tap.isExpired(at: now), !handed.contains(waiting.tap.id) else { return nil }
        inFlight = InFlight(tap: waiting.tap, handedAt: now)
        remember(waiting.tap.id)
        return waiting.tap
    }

    /// True only for the id in flight, which it clears.
    public mutating func ack(_ id: String) -> Bool {
        guard let current = inFlight, current.tap.id == id else { return false }
        inFlight = nil
        return true
    }

    /// A new document (or the old one released): it must ask again. A tap in flight is not redelivered; one never handed
    /// over stays pending.
    public mutating func documentCommitted() {
        listening = false
        inFlight = nil
        loadedAt = nil
    }

    public mutating func documentLoaded(now: Date) {
        loadedAt = now
    }

    /// The tap that now needs the plain notice, if any; it is settled by this call.
    public mutating func tick(now: Date) -> WorkroomPushTap? {
        if let current = inFlight, now.timeIntervalSince(current.handedAt) >= Self.ackTimeout {
            inFlight = nil
            if !current.tap.isExpired(at: now) { return current.tap }
        }
        guard let waiting = pending else { return nil }
        if waiting.tap.isExpired(at: now) { pending = nil; return nil }
        let due: Bool
        if let loadedAt {
            due = now.timeIntervalSince(max(waiting.enqueuedAt, loadedAt)) >= Self.readyTimeout
        } else {
            due = now.timeIntervalSince(waiting.enqueuedAt) >= Self.unloadedLimit
        }
        guard due else { return nil }
        pending = nil
        remember(waiting.tap.id)
        return waiting.tap
    }

    /// The workspace closed (not merely backgrounded): what waits goes, silently.
    public mutating func end() {
        pending = nil
        inFlight = nil
        listening = false
        loadedAt = nil
    }

    private mutating func remember(_ id: String) {
        handed.removeAll { $0 == id }
        handed.append(id)
        if handed.count > Self.handedLimit { handed.removeFirst(handed.count - Self.handedLimit) }
    }
}

/// Where a tap goes. A loaded page is never switched away from; nothing opens for a Mac no saved workspace reaches.
public enum WorkroomPushRoute {
    public enum Decision: Sendable, Equatable {
        /// The app is not in front: keep the tap until it is.
        case hold
        /// Hand it to the open workspace, which reaches that Mac.
        case deliverToOpen
        /// The open workspace never loaded and holds no unused one-use link; close it and open this one, which reaches that Mac.
        case switchTo(SavedWorkspace)
        /// The open workspace does not reach that Mac (or may not be closed for it): the plain notice there.
        case noticeInOpen
        /// No workspace open and none opens: the plain notice on the first screen.
        case noticeOnHome
        /// No workspace open: open this one, which reaches that Mac, and hand the tap to it.
        case open(SavedWorkspace)
    }

    public struct OpenWorkspace: Sendable, Equatable {
        public let workspace: SavedWorkspace
        public let hasLoadedDocument: Bool
        /// The page was opened with a one-use link (a QR's `#pair=…` or a scanned portal fragment) it has not used yet.
        /// Closing it would throw that link away and the person would have to scan again, so a tap never switches it.
        public let opensWithOneUseLink: Bool
        public init(workspace: SavedWorkspace, hasLoadedDocument: Bool, opensWithOneUseLink: Bool = false) {
            self.workspace = workspace; self.hasLoadedDocument = hasLoadedDocument; self.opensWithOneUseLink = opensWithOneUseLink
        }
    }

    /// The saved internet workspaces to try, in order: the one reopened by itself, then bundled, then web; no duplicates.
    public static func candidates(resumeTarget: SavedWorkspace?, bundled: SavedWorkspace?, web: SavedWorkspace?) -> [SavedWorkspace] {
        var result: [SavedWorkspace] = []
        for workspace in [resumeTarget, bundled, web].compactMap({ $0 }) where !workspace.isLAN && !result.contains(workspace) {
            result.append(workspace)
        }
        return result
    }

    public static func decide(mac: String, sceneActive: Bool, open: OpenWorkspace?, blockingUI: Bool,
                              candidates: [SavedWorkspace], registeredScreenWorkspace: SavedWorkspace? = nil,
                              publicWorkspaceKey: String? = nil,
                              isBound: (String, SavedWorkspace) -> Bool) -> Decision {
        guard sceneActive else { return .hold }
        func matchesScope(_ workspace: SavedWorkspace) -> Bool {
            guard let publicWorkspaceKey else { return true }
            guard case .bundled(let config) = workspace else { return false }
            return config.projectStorageKey == publicWorkspaceKey
        }
        let eligible = candidates.filter(matchesScope)
        // Only the saved bundled workspace has the native Screen bridge. It still has to confirm the Mac
        // and authorize the Workroom connection before the page can request any sessions.
        let screenWorkspace = eligible.first {
            guard case .bundled = $0 else { return false }
            return $0 == registeredScreenWorkspace
        }
        if let open {
            if matchesScope(open.workspace) && (isBound(mac, open.workspace) || open.workspace == screenWorkspace) { return .deliverToOpen }
            if !open.hasLoadedDocument, !open.opensWithOneUseLink,
               let other = eligible.first(where: { $0 != open.workspace && isBound(mac, $0) }) ?? screenWorkspace {
                return .switchTo(other)
            }
            return .noticeInOpen
        }
        if blockingUI { return .noticeOnHome }
        if let target = eligible.first(where: { isBound(mac, $0) }) ?? screenWorkspace { return .open(target) }
        return .noticeOnHome
    }
}
