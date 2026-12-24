#if os(macOS)
import Foundation

/// The effective community configuration of this Screen or Viewer build (Phase 1), the twin of Control's
/// CommunityControlTrust. A sealed build answers its seal with no keychain, pin or SecTask read; a build with neither key, or
/// a malformed marker, has none. Only a runtime-marked build reads the shared anchor record and this component's own pin
/// (each component installs its reader: Screen's ScreenStore, the Viewer's KeychainTargets). macOS only.
public enum ScreenCommunityTrust {
    public static let shared = ScreenCommunityTrustCache(clock: { ProcessInfo.processInfo.systemUptime },
        readGeneration: { ScreenCommunityAnchorKeychain().readGeneration() },
        resolve: { readPin in ScreenCommunityTrustCache.resolveRuntime(keychain: ScreenCommunityAnchorKeychain(), entitled: entitled, readPin: readPin) })
    /// Signed into the bundle, so read once per process; only a runtime build ever asks.
    private static let entitled: @Sendable () -> Bool = {
        let valid = ScreenCommunityTrustAnchor.entitlementValid(groups: ScreenCommunityAnchorKeychain.entitledGroups(),
                                                                own: ownGroup(bundle: Bundle.main.bundleIdentifier),
                                                                shared: ScreenCommunityAnchorKeychain.sharedGroup)
        return { valid }
    }()
    /// A component's own group is its team-prefixed bundle identifier (Screen's ScreenStore and the Viewer's KeychainTargets).
    static func ownGroup(bundle: String?) -> String { "DA8QKAQ2C9." + (bundle ?? "") }

    public static func resolution(info: [String: Any], cache: ScreenCommunityTrustCache = shared) -> ScreenCommunityTrustResolution {
        switch ScreenCommunityTrustAnchor.mode(info: info) {
        case .sealed: .sealed(ScreenCommunityBundleConfiguration.parse(info: info))
        case .none: .none
        case .malformed: .malformed
        case .runtime: cache.current()
        }
    }
    /// `ScreenCommunityAuthority.configured` outside the QA build: the seal itself (today's value, no read) in a sealed
    /// build, nothing in an unmarked or malformed one, and the pinned anchor in a runtime one.
    public static func configured(sealed: ScreenCommunityAuthority?, info: [String: Any], cache: ScreenCommunityTrustCache = shared) -> ScreenCommunityAuthority? {
        switch ScreenCommunityTrustAnchor.mode(info: info) {
        case .sealed: return sealed
        case .none, .malformed: return nil
        case .runtime:
            guard let config = cache.effective().configuration else { return nil }
            return try? ScreenCommunityAuthority(origin: config.origin, issuer: config.issuer, profileID: config.profileID)
        }
    }
    /// A runtime build's watch over its own resolution (Screen's 5-second timer, the Viewer's relaunch line); nil for a
    /// sealed, unmarked or malformed build, which never creates a watcher.
    public static func runtimeCache(info: [String: Any], cache: ScreenCommunityTrustCache = shared) -> ScreenCommunityTrustCache? {
        ScreenCommunityTrustAnchor.mode(info: info) == .runtime ? cache : nil
    }
}

/// One runtime resolution with the generation it was read at: under a second old it is the answer; after that one
/// attributes-only read of the record's generation decides (the same generation keeps it, another resolves again in full).
/// A failed generation read keeps what is held and never resolves, so it cannot turn unconfirmed into anchored. A pin write
/// or delete `forget()`s it. A process that must not change its configuration while it runs (the Viewer) freezes it at
/// launch: from then on it answers the launch value until its own resolution moves, and nothing after that.
public final class ScreenCommunityTrustCache: @unchecked Sendable {
    public typealias Resolved = (generation: Int64?, resolution: ScreenCommunityTrustResolution)
    public typealias PinReader = @Sendable () -> ScreenCommunityAnchorPinRead
    public static let window: TimeInterval = 1
    private let lock = NSLock()
    private let clock: @Sendable () -> TimeInterval
    private let readGeneration: @Sendable () -> ScreenCommunityAnchorGenerationRead
    private let resolve: @Sendable (_ readPin: PinReader) -> Resolved
    private var readPin: PinReader = { .absent }
    private var held: (generation: Int64?, resolution: ScreenCommunityTrustResolution, checkedAt: TimeInterval)?
    private var expired = false
    private var frozen: ScreenCommunityTrustResolution?
    private var moved = false

    public init(clock: @escaping @Sendable () -> TimeInterval, readGeneration: @escaping @Sendable () -> ScreenCommunityAnchorGenerationRead,
                resolve: @escaping @Sendable (_ readPin: PinReader) -> Resolved) {
        self.clock = clock; self.readGeneration = readGeneration; self.resolve = resolve
    }

    /// This component's own pin. Installing it forgets what was resolved without it.
    public func usePin(_ reader: @escaping PinReader) { lock.lock(); readPin = reader; held = nil; expired = false; lock.unlock() }

    /// A new public invitation re-reads the live entitlement, record and this component's pin.
    /// Existing connections retain their normal bounded/frozen cache policy.
    public func currentForPhoneRegistration() -> ScreenCommunityTrustResolution {
        lock.lock(); defer { lock.unlock() }
        return resolve(readPin).resolution
    }

    public func current() -> ScreenCommunityTrustResolution {
        lock.lock(); defer { lock.unlock() }
        return locked()
    }
    private func locked() -> ScreenCommunityTrustResolution {
        let now = clock()
        if let held, !expired, now >= held.checkedAt, now - held.checkedAt < Self.window { return held.resolution }
        if let current = held {
            let generation: Int64
            switch readGeneration() {
            case .absent: generation = 0
            case .generation(let value): generation = value
            case .unavailable: return current.resolution // kept for its own generation; asked again next time
            }
            if generation == current.generation {
                self.held = (generation, current.resolution, now); expired = false
                return current.resolution
            }
        }
        let next = resolve(readPin)
        held = (next.generation, next.resolution, now); expired = false
        return next.resolution
    }
    public func invalidate() { lock.lock(); expired = true; lock.unlock() }
    public func forget() { lock.lock(); held = nil; expired = false; lock.unlock() }

    /// The Viewer: resolve once, now, and answer that until its own resolution moves.
    @discardableResult
    public func freezeAtLaunch() -> ScreenCommunityTrustResolution {
        lock.lock(); defer { lock.unlock() }
        if let frozen { return frozen }
        let value = locked(); frozen = value; return value
    }
    /// What `configured` answers: the live value, or in a frozen process the launch value until it moved (then nothing,
    /// at once: every read looks, not only the watch).
    public func effective() -> ScreenCommunityTrustResolution {
        lock.lock(); defer { lock.unlock() }
        guard let frozen else { return locked() }
        return lockedMoved(frozen) ? .unconfirmed(.unavailable) : frozen
    }
    /// A frozen process's watch: true once its own resolution is no longer the launch one (anchored to another adoption or
    /// anchor, or not anchored at all where it was, or anchored where it was not). It stays true until the process ends.
    public func movedSinceLaunch() -> Bool {
        lock.lock(); defer { lock.unlock() }
        guard let frozen else { return false }
        return lockedMoved(frozen)
    }
    private func lockedMoved(_ frozen: ScreenCommunityTrustResolution) -> Bool {
        if !moved, Self.identity(locked()) != Self.identity(frozen) { moved = true }
        return moved
    }
    /// What a change of configuration is: which anchor adoption is pinned, or that none is.
    public static func identity(_ resolution: ScreenCommunityTrustResolution) -> String? {
        if case let .anchored(_, digest, adoption) = resolution { return digest + ":" + String(adoption) }
        return nil
    }

    public static func resolveRuntime(keychain: ScreenCommunityAnchorKeychain, entitled: () -> Bool, readPin: () -> ScreenCommunityAnchorPinRead) -> Resolved {
        var generation: Int64?
        let resolution = ScreenCommunityTrustAnchor.resolve(info: [ScreenCommunityBundleConfiguration.runtimeTrustKey: "runtime"],
            entitled: entitled, readRecord: {
                let read = keychain.readRecord()
                switch read { case .absent: generation = 0; case .record(let record): generation = record.generation; case .unavailable: generation = nil }
                return read
            }, readPin: readPin)
        return (generation, resolution)
    }
}

public extension ScreenCommunityTrustAnchor {
    /// A component's pin item as stored: canonical bytes, or nothing.
    static func pinRead(_ read: () throws -> Data?) -> ScreenCommunityAnchorPinRead {
        do {
            guard let data = try read() else { return .absent }
            return parsePin(data).map { .pin($0) } ?? .unavailable
        } catch { return .unavailable }
    }
}
#endif
