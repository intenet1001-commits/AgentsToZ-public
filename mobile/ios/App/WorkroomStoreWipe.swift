import Foundation
import WebKit

/// A logical workspace keeps its original UUID until it is first erased. Recording the replacement
/// and the retired UUID together makes even a late WebKit callback harmless to later sign-ins.
@MainActor enum WorkroomStoreWipe {
    static let types = WKWebsiteDataStore.allWebsiteDataTypes()
    static let pendingKey = "agentstoz.workroom.pendingWipe" // previous versions' UUID array
    private static let generationsKey = "agentstoz.workroom.storeGenerations.v1"
    private static var running: [UUID: Removal] = [:]
    static let maximumConcurrentRemovals = 2
    static let maximumSweepSize = 8
    private static let cursorKey = "agentstoz.workroom.wipeCursor.v1"
    private static var sweep: Sweep?

    @MainActor private final class Sweep {
        let defaults: UserDefaults
        let erase: @MainActor (UUID) async -> Bool
        var candidates: ArraySlice<UUID>
        init(_ candidates: [UUID], defaults: UserDefaults, erase: @escaping @MainActor (UUID) async -> Bool) {
            self.candidates = candidates[...]
            self.defaults = defaults
            self.erase = erase
        }
    }

    // The first UUID is the current store; the rest are retired stores still awaiting erasure.
    private static func generations(_ defaults: UserDefaults) -> [String: [String]] {
        defaults.dictionary(forKey: generationsKey) as? [String: [String]] ?? [:]
    }

    static func currentIdentifier(for workspace: UUID, defaults: UserDefaults = .standard) -> UUID {
        generations(defaults)[workspace.uuidString]?.first.flatMap(UUID.init(uuidString:)) ?? workspace
    }

    /// The caller must still own precisely this generation. A stale session cannot rotate a newer one.
    @discardableResult static func retire(_ identifier: UUID, for workspace: UUID, defaults: UserDefaults = .standard) -> Bool {
        guard currentIdentifier(for: workspace, defaults: defaults) == identifier else { return false }
        let previous = generations(defaults)
        var records = previous
        let retired = records[workspace.uuidString]?.dropFirst() ?? []
        records[workspace.uuidString] = [UUID().uuidString, identifier.uuidString] + retired
        defaults.set(records, forKey: generationsKey)
        // Complete this security-relevant write before WebKit or the Mac is told to erase anything.
        guard defaults.synchronize() else {
            defaults.set(previous, forKey: generationsKey)
            return false
        }
        return true
    }

    static func openStore(_ workspace: UUID, defaults: UserDefaults = .standard) -> WKWebsiteDataStore {
        let identifier = currentIdentifier(for: workspace, defaults: defaults)
        // A deletion queued by the previous release stays isolated until its first retirement.
        return isPending(identifier, defaults: defaults) ? .nonPersistent() : WKWebsiteDataStore(forIdentifier: identifier)
    }

    /// Existence only. Never create a store merely to check it. A workspace that has deliberately
    /// erased its connection should never be prompted to recover a previous installation.
    static func hasPreviousStore(_ previous: UUID, for identifier: UUID, defaults: UserDefaults = .standard) async -> Bool {
        guard currentIdentifier(for: identifier, defaults: defaults) == identifier,
              !isPending(identifier, defaults: defaults), !isPending(previous, defaults: defaults) else { return false }
        return await WKWebsiteDataStore.allDataStoreIdentifiers.contains(previous)
    }

    /// About 6.3 s of retry delays. WebKit may take longer or never complete an individual call.
    nonisolated static let retryDelays: [Duration] = [.zero, .milliseconds(100), .milliseconds(200), .milliseconds(400),
                                           .milliseconds(800), .milliseconds(1200), .milliseconds(1600), .milliseconds(2000)]

    static func clearLive(_ store: WKWebsiteDataStore) async -> Int {
        await store.removeData(ofTypes: types, modifiedSince: .distantPast)
        return await store.dataRecords(ofTypes: types).count
    }

    // On a cold launch before the first view exists, desktop WebKit crashed in its internal
    // RunLoop during named deletion. Initialize WebKit once with an empty, transient view.
    private static let initializedWebKit: Void = {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        _ = WKWebView(frame: .zero, configuration: configuration)
    }()

    static func remove(_ identifier: UUID, delays: [Duration] = retryDelays) async -> Bool {
        _ = initializedWebKit
        for delay in delays {
            if delay > .zero { try? await Task.sleep(for: delay) }
            do { try await WKWebsiteDataStore.remove(forIdentifier: identifier); return true } catch {}
        }
        // The system may have finished an earlier request just before the app was terminated.
        return !(await WKWebsiteDataStore.allDataStoreIdentifiers.contains(identifier))
    }

    private static func pendingIDs(_ defaults: UserDefaults) -> Set<UUID> {
        let old = defaults.stringArray(forKey: pendingKey) ?? []
        let retired = generations(defaults).values.flatMap { $0.dropFirst() }
        return Set((old + retired).compactMap(UUID.init(uuidString:)))
    }

    static func isPending(_ identifier: UUID, defaults: UserDefaults = .standard) -> Bool {
        pendingIDs(defaults).contains(identifier)
    }

    private static func finish(_ identifier: UUID, defaults: UserDefaults) {
        let id = identifier.uuidString
        var records = generations(defaults)
        for (workspace, ids) in records where ids.dropFirst().contains(id) {
            records[workspace] = [ids[0]] + ids.dropFirst().filter { $0 != id }
        }
        defaults.set(records, forKey: generationsKey)
        let old = (defaults.stringArray(forKey: pendingKey) ?? []).filter { $0 != id }
        if old.isEmpty { defaults.removeObject(forKey: pendingKey) } else { defaults.set(old, forKey: pendingKey) }
    }

    /// One foreground pass admits a bounded slice of the durable journal. Keep at most two native
    /// requests alive, even if WebKit never calls back. Rotating the starting point lets another
    /// cold launch make progress when those same two stores consistently hang.
    static func purgePending(defaults: UserDefaults = .standard,
                             erase: @escaping @MainActor (UUID) async -> Bool = { await remove($0) }) {
        for old in defaults.stringArray(forKey: pendingKey) ?? [] {
            guard let id = UUID(uuidString: old) else { continue }
            retire(id, for: id, defaults: defaults)
        }
        scheduleSweep(defaults: defaults, erase: erase)
        drainSweep()
    }

    private static func scheduleSweep(defaults: UserDefaults, erase: @escaping @MainActor (UUID) async -> Bool) {
        let ids = pendingIDs(defaults).filter { running[$0] == nil }.sorted { $0.uuidString < $1.uuidString }
        let cursor = defaults.string(forKey: cursorKey) ?? ""
        let pivot = ids.firstIndex { $0.uuidString > cursor } ?? ids.endIndex
        let next = Array(ids[pivot...].prefix(maximumSweepSize))
        let candidates = next + ids[..<pivot].prefix(maximumSweepSize - next.count)
        sweep = candidates.isEmpty ? nil : Sweep(candidates, defaults: defaults, erase: erase)
    }

    private static func drainSweep() {
        guard let batch = sweep else { return }
        while running.count < maximumConcurrentRemovals, let id = batch.candidates.popFirst() {
            guard running[id] == nil, isPending(id, defaults: batch.defaults) else { continue }
            _ = startRemoval(id, defaults: batch.defaults, erase: batch.erase)
        }
        if batch.candidates.isEmpty { sweep = nil }
    }

    @MainActor final class Removal {
        private var done = false
        private(set) var removed = false
        private(set) var remainingRecords: Int?
        private var waiters: [UUID: () -> Void] = [:]
        private var clear: (@MainActor () async -> Int?)?

        fileprivate init(clear: (@MainActor () async -> Int?)?) { self.clear = clear }

        // Release the live WKWebsiteDataStore captured by the clear closure before named removal.
        fileprivate func clearRecords() async {
            let clear = self.clear
            self.clear = nil
            remainingRecords = await clear?()
        }

        fileprivate func finish(removed: Bool) {
            self.removed = removed
            done = true
            let pending = Array(waiters.values)
            waiters.removeAll()
            for resume in pending { resume() }
        }

        /// Never join the WebKit task here. It has no cancellation/deadline contract.
        func wait(upTo timeout: Duration = .seconds(8)) async {
            guard !done else { return }
            await withCheckedContinuation { (answer: CheckedContinuation<Void, Never>) in
                let key = UUID()
                let timer = Task { @MainActor in
                    do { try await Task.sleep(for: timeout) } catch { return }
                    waiters.removeValue(forKey: key)?()
                }
                waiters[key] = { timer.cancel(); answer.resume() }
            }
        }
    }

    static func startRemoval(_ retired: UUID, defaults: UserDefaults = .standard,
                             clear: (@MainActor () async -> Int?)? = nil,
                             erase: @escaping @MainActor (UUID) async -> Bool = { await remove($0) }) -> Removal {
        if let existing = running[retired] { return existing }
        let job = Removal(clear: clear)
        guard isPending(retired, defaults: defaults) else { job.finish(removed: false); return job }
        guard running.count < maximumConcurrentRemovals else {
            // The disk journal owns the backlog, never a growing list of retained UI/store closures.
            // This caller is free to return home and reopen another workspace immediately.
            if sweep == nil { scheduleSweep(defaults: defaults, erase: { await remove($0) }) }
            let deferred = Removal(clear: nil)
            deferred.finish(removed: false)
            return deferred
        }
        running[retired] = job
        defaults.set(retired.uuidString, forKey: cursorKey)
        Task { @MainActor in
            await job.clearRecords()
            let removed = await erase(retired)
            if removed { finish(retired, defaults: defaults) }
            running.removeValue(forKey: retired)
            job.finish(removed: removed)
            drainSweep()
        }
        return job
    }
}
