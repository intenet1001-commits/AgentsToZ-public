import Foundation
import os
#if !CORE_CHECKS
@testable import ScreenControlCore
#endif

// The receiver refresh gate (CommunityAccessRefreshGate): read-only polls share one status + directory refresh instead
// of each forcing two requests (2026-11-08, 3호: one refresh every 2.8 s while idle). Clock and fetch are injected.

/// A settable clock for the gate.
final class GateClock: Sendable {
    private let value = OSAllocatedUnfairLock(initialState: Date(timeIntervalSince1970: 1_800_000_000))
    var now: Date { value.withLock { $0 } }
    func advance(_ seconds: TimeInterval) { value.withLock { $0 = $0.addingTimeInterval(seconds) } }
}

/// Counts fetches; a fetch can be made to wait until `release` and to fail.
final class GateFetches: Sendable {
    private struct State: Sendable { var count = 0, held = false, failing = false; var waiting: [CheckedContinuation<Void, Never>] = [] }
    private let state = OSAllocatedUnfairLock(initialState: State())
    var count: Int { state.withLock { $0.count } }
    func hold() { state.withLock { $0.held = true } }
    func fail(_ value: Bool) { state.withLock { $0.failing = value } }
    /// Lets the waiting fetches go; with `holdingNext` the fetches after them wait again.
    func release(holdingNext: Bool = false) {
        let waiting = state.withLock { s in defer { s.waiting = []; s.held = holdingNext }; return s.waiting }
        waiting.forEach { $0.resume() }
    }
    func fetch() async throws {
        let held = state.withLock { s in s.count += 1; return s.held }
        if held {
            await withCheckedContinuation { continuation in
                let resumeNow = state.withLock { s in if s.held { s.waiting.append(continuation); return false }; return true }
                if resumeNow { continuation.resume() }
            }
        }
        if state.withLock({ $0.failing }) { throw ScreenCommunityError.service("SERVICE_UNAVAILABLE") }
    }
}

extension ScreenControlChecks {
    static var accessRefreshGateChecks: [(String, (ScreenControlChecks) -> () async throws -> Void)] { [
        ("refresh gate: two concurrent read-only polls make one fetch", { $0.testRefreshGateTwoConcurrentPollsMakeOneFetch }),
        ("refresh gate: within 60 s and 20 s left no fetch, otherwise one", { $0.testRefreshGateSkipsOnlyWhileYoungAndNotNearExpiry }),
        ("refresh gate: forced refresh always asks after it was asked", { $0.testRefreshGateForcedRefreshAlwaysAsksAfterItWasAsked }),
        ("refresh gate: a failed refresh leaves nothing cached", { $0.testRefreshGateFailedRefreshLeavesNothingCached }),
        ("refresh gate: a forced refresh never joins an older one, whatever the clock says", { $0.testRefreshGateForcedRefreshNeverJoinsAnOlderOneWhateverTheClock }),
    ] }

    private static func gate(_ clock: GateClock) -> CommunityAccessRefreshGate {
        CommunityAccessRefreshGate(maxAge: 60, minimumRemaining: 20, now: { clock.now })
    }
    /// Waits until `count` callers have joined the refresh in flight.
    private func joined(_ gate: CommunityAccessRefreshGate, _ count: Int) async throws {
        _ = try await within(3) { while await gate.joins < count { try await Task.sleep(for: .milliseconds(5)) }; return true }
    }
    /// Waits until `count` forced callers are waiting out a refresh that began before they asked.
    private func waited(_ gate: CommunityAccessRefreshGate, _ count: Int) async throws {
        _ = try await within(3) { while await gate.waits < count { try await Task.sleep(for: .milliseconds(5)) }; return true }
    }
    private func untilFetched(_ fetches: GateFetches, _ count: Int) async throws {
        _ = try await within(3) { while fetches.count < count { try await Task.sleep(for: .milliseconds(5)) }; return true }
    }

    func testRefreshGateTwoConcurrentPollsMakeOneFetch() async throws {
        let clock = GateClock(), fetches = GateFetches(), gate = Self.gate(clock)
        fetches.hold()
        // Nothing is stored yet, so each poll alone would ask.
        let first = Task { try await gate.refreshIfStale(expiresAt: nil) { try await fetches.fetch() } }
        try await untilFetched(fetches, 1)
        let second = Task { try await gate.refreshIfStale(expiresAt: nil) { try await fetches.fetch() } }
        try await joined(gate, 1)
        fetches.release()
        try await first.value; try await second.value
        try check(fetches.count == 1, "two concurrent polls share one refresh, fetched \(fetches.count)")
    }

    func testRefreshGateSkipsOnlyWhileYoungAndNotNearExpiry() async throws {
        let clock = GateClock(), fetches = GateFetches(), gate = Self.gate(clock)
        let fresh = { clock.now.addingTimeInterval(90) } // A newly issued authorization lasts 90 s.
        try await gate.refreshIfStale(expiresAt: fresh()) { try await fetches.fetch() }
        try check(fetches.count == 1, "the first poll asks")
        let issued = clock.now.addingTimeInterval(90)
        clock.advance(59)
        try await gate.refreshIfStale(expiresAt: issued) { try await fetches.fetch() }
        try check(fetches.count == 1, "59 s old with 31 s left: no request")
        clock.advance(1)
        try await gate.refreshIfStale(expiresAt: issued) { try await fetches.fetch() }
        try check(fetches.count == 2, "60 s old: one request")
        clock.advance(10)
        try await gate.refreshIfStale(expiresAt: clock.now.addingTimeInterval(19)) { try await fetches.fetch() }
        try check(fetches.count == 3, "10 s old but under 20 s left: one request")
        try await gate.refreshIfStale(expiresAt: nil) { try await fetches.fetch() }
        try check(fetches.count == 4, "no stored authorization: one request")
        clock.advance(-5)
        try await gate.refreshIfStale(expiresAt: fresh()) { try await fetches.fetch() }
        try check(fetches.count == 5, "a clock set back is never read as young")
    }

    func testRefreshGateForcedRefreshAlwaysAsksAfterItWasAsked() async throws {
        let clock = GateClock(), fetches = GateFetches(), gate = Self.gate(clock)
        try await gate.refreshIfStale(expiresAt: nil) { try await fetches.fetch() }
        clock.advance(1)
        try await gate.refresh { try await fetches.fetch() }
        try check(fetches.count == 2, "forced asks even when a young refresh exists")
        // A read-only refresh is in flight; forced callers asked after it began wait it out, then share one more request.
        fetches.hold()
        clock.advance(61)
        let poll = Task { try await gate.refreshIfStale(expiresAt: nil) { try await fetches.fetch() } }
        try await untilFetched(fetches, 3)
        clock.advance(1)
        let forced = Task { try await gate.refresh { try await fetches.fetch() } }
        let alsoForced = Task { try await gate.refresh { try await fetches.fetch() } }
        try await waited(gate, 2)
        try check(fetches.count == 3, "the forced callers wait for the older refresh first")
        fetches.release(holdingNext: true) // The forced callers' own refresh waits too.
        try await poll.value
        try await untilFetched(fetches, 4)
        // That refresh began after both asked, so the caller that did not start it joins it.
        try await joined(gate, 1)
        fetches.release()
        try await forced.value; try await alsoForced.value
        try check(fetches.count == 4, "forced callers made one request after the older one, fetched \(fetches.count)")
        try await gate.refreshIfStale(expiresAt: clock.now.addingTimeInterval(90)) { try await fetches.fetch() }
        try check(fetches.count == 4, "and a read-only poll right after reuses it")
    }

    func testRefreshGateFailedRefreshLeavesNothingCached() async throws {
        let clock = GateClock(), fetches = GateFetches(), gate = Self.gate(clock)
        try await gate.refreshIfStale(expiresAt: nil) { try await fetches.fetch() }
        clock.advance(61)
        fetches.fail(true); fetches.hold()
        let first = Task { try await gate.refreshIfStale(expiresAt: clock.now.addingTimeInterval(29)) { try await fetches.fetch() } }
        try await untilFetched(fetches, 2)
        let second = Task { try await gate.refreshIfStale(expiresAt: clock.now.addingTimeInterval(29)) { try await fetches.fetch() } }
        try await joined(gate, 1)
        fetches.release()
        var failures = 0
        for task in [first, second] { do { try await task.value } catch { failures += 1 } }
        try check(failures == 2 && fetches.count == 2, "both callers see the one failure")
        fetches.fail(false)
        clock.advance(1)
        try await gate.refreshIfStale(expiresAt: clock.now.addingTimeInterval(80)) { try await fetches.fetch() }
        try check(fetches.count == 3, "after a failure the next poll asks again")
    }

    /// A refresh already in flight when a forced caller asks began before it, even if the clock reads the same instant or
    /// was set back meanwhile (NTP, a person, a VM resuming). The forced caller waits for it and then asks once more.
    func testRefreshGateForcedRefreshNeverJoinsAnOlderOneWhateverTheClock() async throws {
        for shift: TimeInterval in [0, -30] {
            let clock = GateClock(), fetches = GateFetches(), gate = Self.gate(clock)
            fetches.hold()
            let poll = Task { try await gate.refreshIfStale(expiresAt: nil) { try await fetches.fetch() } }
            try await untilFetched(fetches, 1)
            clock.advance(shift)
            let forced = Task { try await gate.refresh { try await fetches.fetch() } }
            // Joining instead of waiting would leave `waits` at 0 and time out here.
            try await waited(gate, 1)
            let joins = await gate.joins
            try check(joins == 0 && fetches.count == 1, "clock shift \(shift): the forced caller joined a refresh that began before it asked")
            fetches.release(holdingNext: true) // The forced caller's own refresh waits too.
            try await poll.value
            try await untilFetched(fetches, 2)
            fetches.release()
            try await forced.value
            try check(fetches.count == 2, "clock shift \(shift): the forced caller asks once itself, fetched \(fetches.count)")
        }
    }
}
