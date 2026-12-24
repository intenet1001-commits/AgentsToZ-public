import Foundation

/// C0 ownership decisions only. The native coordinator must execute stop effects and verify OS idle evidence.
/// This type does not request permission, activate AVAudioSession, start media, or grant project access.
public struct CallAudioOwnership: Sendable {
    public enum Owner: Equatable, Sendable {
        case webView(id: UUID, navigationEpoch: UInt64)
        case call(id: UUID)
    }
    public enum Phase: Equatable, Sendable { case reserved, active, releasing, unconfirmed }
    public enum Resource: Equatable, Sendable { case capture, playback }
    public enum Failure: Error, Equatable { case busy, staleLease, notActivated, resourceBusy, unknownPreparation, releaseNotStarted, generationExhausted }
    public struct Lease: Equatable, Sendable {
        public let id: UUID
        public let owner: Owner
        public let generation: UInt64
        fileprivate init(owner: Owner, generation: UInt64) { self.id = UUID(); self.owner = owner; self.generation = generation }
    }
    public enum Effect: Equatable, Sendable { case none, stopMedia(Lease) }
    public struct Snapshot: Equatable, Sendable {
        public let lease: Lease
        public let phase: Phase
        public let pendingPreparations: Int
        public let captureActive: Bool
        public let playbackActive: Bool
        public let systemAudioActive: Bool
    }
    private struct Entry: Sendable {
        let lease: Lease
        var phase: Phase = .reserved
        var pending: [UUID: Resource] = [:]
        var captureActive = false
        var playbackActive = false
        var systemAudioActive = false
    }
    private var entry: Entry?
    private var generation: UInt64 = 1
    public init() {}
    public var snapshot: Snapshot? {
        guard let e = entry else { return nil }
        return Snapshot(lease: e.lease, phase: e.phase, pendingPreparations: e.pending.count,
                        captureActive: e.captureActive, playbackActive: e.playbackActive, systemAudioActive: e.systemAudioActive)
    }
    private func owned(_ lease: Lease) throws -> Entry {
        guard let e = entry, e.lease == lease else { throw Failure.staleLease }
        return e
    }
    public func allowsMedia(_ lease: Lease) -> Bool {
        guard let e = try? owned(lease), e.phase == .reserved || e.phase == .active else { return false }
        switch e.lease.owner { case .webView: return true; case .call: return e.phase == .active && e.systemAudioActive }
    }
    public mutating func reserve(_ owner: Owner) throws -> Lease {
        guard entry == nil else { throw Failure.busy }
        guard generation < UInt64.max else { throw Failure.generationExhausted }
        let lease = Lease(owner: owner, generation: generation); generation += 1
        entry = Entry(lease: lease); return lease
    }
    /// Called only by the trusted CallKit didActivate coordinator, never by a WebView message.
    public mutating func systemActivated(_ lease: Lease) throws {
        var e = try owned(lease)
        guard case .call = e.lease.owner, e.phase == .reserved || e.phase == .active else { throw Failure.notActivated }
        e.systemAudioActive = true; e.phase = .active; entry = e
    }
    public mutating func beginPreparation(_ lease: Lease, resource: Resource) throws -> UUID {
        var e = try owned(lease)
        guard allowsMedia(lease) else { throw Failure.notActivated }
        guard !e.pending.values.contains(resource), !(resource == .capture ? e.captureActive : e.playbackActive) else { throw Failure.resourceBusy }
        let token = UUID(); e.pending[token] = resource; entry = e; return token
    }
    /// A late getUserMedia/AudioContext result remains owned until that exact resource has stopped.
    public mutating func preparationFinished(_ lease: Lease, token: UUID, running: Bool) throws -> Effect {
        var e = try owned(lease)
        guard let resource = e.pending.removeValue(forKey: token) else { throw Failure.unknownPreparation }
        if resource == .capture { e.captureActive = running } else { e.playbackActive = running }
        let stop = running && (e.phase == .releasing || e.phase == .unconfirmed)
        if running && e.phase == .reserved { e.phase = .active }
        entry = e; return stop ? .stopMedia(lease) : .none
    }
    public mutating func resourceStopped(_ lease: Lease, resource: Resource) throws {
        var e = try owned(lease)
        if resource == .capture { e.captureActive = false } else { e.playbackActive = false }
        entry = e
    }
    public mutating func requestRelease(_ lease: Lease) throws -> Effect {
        var e = try owned(lease)
        if e.phase == .releasing || e.phase == .unconfirmed { return .none }
        e.phase = .releasing; entry = e; return .stopMedia(lease)
    }
    /// Initial C0 ends on system deactivation. A later didActivate cannot revive the retired attempt.
    public mutating func systemDeactivated(_ lease: Lease) throws -> Effect {
        var e = try owned(lease)
        guard case .call = e.lease.owner else { throw Failure.notActivated }
        e.systemAudioActive = false
        let stop = e.phase != .releasing && e.phase != .unconfirmed
        if stop { e.phase = .releasing }
        entry = e; return stop ? .stopMedia(lease) : .none
    }
    public mutating func teardownUnconfirmed(_ lease: Lease) throws {
        var e = try owned(lease)
        guard e.phase == .releasing || e.phase == .unconfirmed else { throw Failure.releaseNotStarted }
        e.phase = .unconfirmed; entry = e
    }
    /// nativeIdle must come from the native coordinator's checks, not an elapsed timer or a JS claim.
    @discardableResult public mutating func completeRelease(_ lease: Lease, nativeIdle: Bool) throws -> Bool {
        let e = try owned(lease)
        guard e.phase == .releasing || e.phase == .unconfirmed else { throw Failure.releaseNotStarted }
        guard nativeIdle, e.pending.isEmpty, !e.captureActive, !e.playbackActive, !e.systemAudioActive else { return false }
        entry = nil; return true
    }
}

/// One instance for the app's voice surfaces. SDK effects must be fenced synchronously on this same actor.
@MainActor public final class CallAudioOwnershipBroker {
    public static let shared = CallAudioOwnershipBroker()
    private var state = CallAudioOwnership()
    private init() {}
    public var snapshot: CallAudioOwnership.Snapshot? { state.snapshot }
    public func reserve(_ owner: CallAudioOwnership.Owner) throws -> CallAudioOwnership.Lease { try state.reserve(owner) }
    public func systemActivated(_ lease: CallAudioOwnership.Lease) throws { try state.systemActivated(lease) }
    public func beginPreparation(_ lease: CallAudioOwnership.Lease, resource: CallAudioOwnership.Resource) throws -> UUID { try state.beginPreparation(lease, resource: resource) }
    public func preparationFinished(_ lease: CallAudioOwnership.Lease, token: UUID, running: Bool) throws -> CallAudioOwnership.Effect { try state.preparationFinished(lease, token: token, running: running) }
    public func resourceStopped(_ lease: CallAudioOwnership.Lease, resource: CallAudioOwnership.Resource) throws { try state.resourceStopped(lease, resource: resource) }
    public func requestRelease(_ lease: CallAudioOwnership.Lease) throws -> CallAudioOwnership.Effect { try state.requestRelease(lease) }
    public func systemDeactivated(_ lease: CallAudioOwnership.Lease) throws -> CallAudioOwnership.Effect { try state.systemDeactivated(lease) }
    public func teardownUnconfirmed(_ lease: CallAudioOwnership.Lease) throws { try state.teardownUnconfirmed(lease) }
    public func completeRelease(_ lease: CallAudioOwnership.Lease, nativeIdle: Bool) throws -> Bool { try state.completeRelease(lease, nativeIdle: nativeIdle) }
    public func performMedia(_ lease: CallAudioOwnership.Lease, _ effect: () throws -> Void) throws {
        guard state.allowsMedia(lease) else { throw CallAudioOwnership.Failure.notActivated }
        try effect()
    }
}
