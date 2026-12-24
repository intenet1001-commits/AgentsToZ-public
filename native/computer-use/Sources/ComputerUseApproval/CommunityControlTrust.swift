import Foundation

/// The effective community configuration of this Control build (Phase 1). A sealed build answers from its seal with no
/// keychain, pin or SecTask read; a build with neither key, or a malformed marker, has none. Only a runtime-marked build
/// consults the shared anchor record and Control's own pin, through one process-wide cache.
public enum CommunityControlTrust {
    /// Process-wide, so every reader of `CommunityControlAuthority.configured` in one request sees one resolution.
    public static let shared = CommunityControlTrustCache(clock: { ProcessInfo.processInfo.systemUptime },
                                                          readGeneration: { CommunityControlAnchorKeychain().readGeneration() },
                                                          resolve: { CommunityControlTrustCache.resolveRuntime(keychain: CommunityControlAnchorKeychain(),
                                                                                                              entitled: entitled) })
    /// Signed into the bundle, so read once per process; only a runtime build ever asks (`resolve`'s `entitled`, and the
    /// anchor book's in Control's app, which is built only for a runtime mode).
    public static let entitled: @Sendable () -> Bool = {
        let valid = CommunityControlTrustAnchor.entitlementValid(groups: CommunityControlAnchorKeychain.entitledGroups(),
                                                                 own: ControlKeychainQuery.ownGroup, shared: ControlKeychainQuery.sharedGroup)
        return { valid }
    }()

    /// The resolution `info` (the bundle's Info.plist) selects. Sealed, none and malformed return before the cache is touched.
    public static func resolution(info: [String: Any], cache: CommunityControlTrustCache = shared) -> CommunityControlTrustResolution {
        switch CommunityControlTrustAnchor.mode(info: info) {
        case .sealed: .sealed(CommunityControlBundleConfiguration.parse(info: info))
        case .none: .none
        case .malformed: .malformed
        case .runtime: cache.current()
        }
    }
    /// What `CommunityControlAuthority.configured` uses outside the QA build: a valid seal, or a pinned anchor.
    public static func configured(info: [String: Any], cache: CommunityControlTrustCache = shared) -> CommunityControlBundleConfiguration? {
        resolution(info: info, cache: cache).configuration
    }
}

/// Holds one runtime resolution with the generation it was read at. `current()` answers from it while it is under a second
/// old (or while a request holds it); after that one attributes-only read of the record's generation decides: the same
/// generation keeps it, another generation resolves again in full. A failed generation read keeps what is held and never
/// resolves, so it cannot turn an unconfirmed result into an anchored one. Pin writes and deletes `forget()` it.
public final class CommunityControlTrustCache: @unchecked Sendable {
    public typealias Resolved = (generation: Int64?, resolution: CommunityControlTrustResolution)
    public static let window: TimeInterval = 1
    private let lock = NSLock()
    private let clock: @Sendable () -> TimeInterval
    private let readGeneration: @Sendable () -> CommunityControlAnchorGenerationRead
    private let resolve: @Sendable () -> Resolved
    /// `generation` 0 is "no record"; nil is "not known" (the read failed), which no later generation equals.
    private var held: (generation: Int64?, resolution: CommunityControlTrustResolution, checkedAt: TimeInterval)?
    private var expired = false
    private var holding = false

    public init(clock: @escaping @Sendable () -> TimeInterval, readGeneration: @escaping @Sendable () -> CommunityControlAnchorGenerationRead,
                resolve: @escaping @Sendable () -> Resolved) {
        self.clock = clock; self.readGeneration = readGeneration; self.resolve = resolve
    }

    public func current() -> CommunityControlTrustResolution {
        lock.lock(); defer { lock.unlock() }
        let now = clock()
        if let held, !expired, holding || (now >= held.checkedAt && now - held.checkedAt < Self.window) { return held.resolution }
        if let current = held {
            let generation: Int64?
            switch readGeneration() {
            case .absent: generation = 0
            case .generation(let value): generation = value
            case .unavailable:
                // Kept for the generation it was read at, never re-resolved: a failed read cannot raise trust. Not marked as
                // checked, so the next call outside the request asks again; inside a request the held value answers the rest.
                if holding { expired = false }
                return current.resolution
            }
            if let generation, generation == current.generation {
                self.held = (generation, current.resolution, now); expired = false
                return current.resolution
            }
        }
        let next = resolve()
        held = (next.generation, next.resolution, now); expired = false
        return next.resolution
    }
    /// The next `current()` reads the generation once, whatever the time (Control: the top of every request).
    public func invalidate() { lock.lock(); expired = true; lock.unlock() }
    /// The next `current()` resolves in full: a pin changed, which the record's generation does not show.
    public func forget() { lock.lock(); held = nil; expired = false; lock.unlock() }
    /// One request, one resolution: invalidates, then answers every read until `endRequest()` from the first one.
    public func beginRequest() { lock.lock(); expired = true; holding = true; lock.unlock() }
    public func endRequest() { lock.lock(); holding = false; lock.unlock() }

    /// The full runtime read: entitlement, record, then Control's pin, through the pure resolver. The generation is the
    /// record's own (0 when there is none, nil when it could not be read).
    public static func resolveRuntime(keychain: CommunityControlAnchorKeychain, entitled: () -> Bool) -> Resolved {
        var generation: Int64?
        let resolution = CommunityControlTrustAnchor.resolve(info: [CommunityControlBundleConfiguration.runtimeTrustKey: "runtime"],
            entitled: entitled, readRecord: {
                let read = keychain.readRecord()
                switch read { case .absent: generation = 0; case .record(let record): generation = record.generation; case .unavailable: generation = nil }
                return read
            }, readPin: { keychain.readPin() })
        return (generation, resolution)
    }
}
