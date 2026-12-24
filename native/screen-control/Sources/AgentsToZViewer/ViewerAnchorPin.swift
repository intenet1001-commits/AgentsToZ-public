#if os(macOS)
import Foundation
import ScreenControlCore

/// Phase 1 C4: the Viewer's pin by proxy. There is no third prompt: at launch a runtime-marked Viewer reads the shared
/// record and, at most `launchBound` later, asks Screen over the existing signed socket which adoption Screen confirmed
/// with its own prompt (`anchor-pin`, read-only). Only when Screen's answer is exactly the record's (digest, adoption) does
/// the Viewer write its own pin (`KeychainTargets(account: "community-anchor-pin-v1")`), before the launch configuration
/// is frozen (ViewerCommunityTrustLaunch). A sealed, unmarked or malformed Viewer reads nothing and never asks.
@MainActor enum ViewerAnchorPin {
    static let launchBound: Duration = .seconds(2)
    enum Outcome: Equatable { case notRuntime, nothingToPin, alreadyPinned, pinned, unconfirmed }

    /// Whether this bundle is runtime-marked: an Info.plist read only.
    static func runtime(info: [String: Any] = Bundle.main.infoDictionary ?? [:]) -> Bool {
        ScreenCommunityTrustAnchor.mode(info: info) == .runtime
    }

    static func adopt(info: [String: Any] = Bundle.main.infoDictionary ?? [:],
                      readRecord: @escaping @Sendable () -> ScreenCommunityAnchorRead = { ScreenCommunityAnchorKeychain().readRecord() },
                      readPin: @escaping @Sendable () throws -> Data? = { try KeychainTargets.anchorPin(account: ViewerCommunityTrustLaunch.pinAccount).read() },
                      writePin: @escaping @Sendable (Data) throws -> Void = { try KeychainTargets.anchorPin(account: ViewerCommunityTrustLaunch.pinAccount).write($0) },
                      deletePin: @escaping @Sendable () throws -> Void = { try KeychainTargets.anchorPin(account: ViewerCommunityTrustLaunch.pinAccount).delete() },
                      ask: @escaping @Sendable () async -> ScreenCommunityAnchorPinAnswer? = { await askScreen() },
                      bound: Duration = launchBound,
                      now: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }) async -> Outcome {
        guard runtime(info: info) else { return .notRuntime }
        let read = readRecord()
        guard case .record(let record) = read, record.state != .cleared, let digest = record.digest else {
            // Security review 2026-11-10 (finding 4): with no record, or a cleared one, a leftover pin could match a later
            // adoption that restarts at the same number; it goes. An unreadable record deletes nothing.
            let gone: Bool
            switch read { case .absent: gone = true; case .record(let record): gone = record.state == .cleared; case .unavailable: gone = false }
            if gone, case .pin = ScreenCommunityTrustAnchor.pinRead(readPin) { try? deletePin() }
            return .nothingToPin
        }
        switch ScreenCommunityTrustAnchor.pinRead(readPin) {
        case .pin(let pin) where ScreenCommunityTrustAnchor.pinned(record: record, pin: pin): return .alreadyPinned
        case .pin: try? deletePin() // names another adoption: it can never match this record
        default: break
        }
        let answer = await bounded(bound, ask)
        guard ScreenCommunityAnchorPinAnswer.matches(answer, record),
              let pin = ScreenCommunityTrustAnchor.serialize(ScreenCommunityAnchorPin(adoption: record.adoption, confirmedAt: now(), digest: digest)) else { return .unconfirmed }
        do { try writePin(pin) } catch { return .unconfirmed }
        return .pinned
    }

    /// The `anchor-pin` question itself, with the socket's own send and receive bounded too.
    nonisolated static func askScreen() async -> ScreenCommunityAnchorPinAnswer? {
        guard let request = try? JSONEncoder().encode(ScreenCommunityCommand(.anchorPin)),
              let data = try? await ScreenCommunitySocket.call(request, timeout: 2),
              let reply = try? JSONDecoder().decode(ScreenCommunityBrokerReply.self, from: data) else { return nil }
        return ScreenCommunityAnchorPinAnswer.parse(reply)
    }

    /// `work`'s answer, or nil once `bound` has passed; the launch never waits longer, whatever `work` does.
    nonisolated static func bounded<T: Sendable>(_ bound: Duration, _ work: @escaping @Sendable () async -> T?) async -> T? {
        let once = Once<T?>()
        return await withCheckedContinuation { continuation in
            once.start(continuation)
            Task.detached { once.finish(await work()) }
            Task.detached { try? await Task.sleep(for: bound); once.finish(nil) }
        }
    }
    /// Resumes the launch exactly once, with whichever of the answer and the deadline comes first.
    private final class Once<T: Sendable>: @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: CheckedContinuation<T, Never>?
        private var result: T?
        private var finished = false
        func start(_ continuation: CheckedContinuation<T, Never>) {
            lock.lock()
            if finished, let result { lock.unlock(); continuation.resume(returning: result); return }
            self.continuation = continuation; lock.unlock()
        }
        func finish(_ value: T) {
            lock.lock()
            guard !finished else { lock.unlock(); return }
            finished = true
            guard let waiting = continuation else { result = value; lock.unlock(); return }
            continuation = nil; lock.unlock()
            waiting.resume(returning: value)
        }
    }
}
#endif
