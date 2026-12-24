#if os(macOS)
import Foundation
import os

/// ScreenCaptureKit constructs SCStream synchronously, and its CoreAudio clock lookup can wait indefinitely.
final class CaptureStartup: Sendable {
    enum Unavailable: Error, Equatable { case timedOut, stillStarting }

    private let worker = DispatchQueue(label: "agentstoz.screen-control.capture-startup", qos: .userInitiated)
    private let busy = OSAllocatedUnfairLock(initialState: false)

    func construct<Value: Sendable>(within deadline: Duration, _ make: @escaping @Sendable () throws -> Value) async throws -> Value {
        try Task.checkCancellation()
        guard busy.withLock({ busy in
            guard !busy else { return false }
            busy = true
            return true
        }) else { throw Unavailable.stillStarting }

        let (results, send) = AsyncThrowingStream<Value, any Error>.makeStream(bufferingPolicy: .bufferingOldest(1))
        let timeout = Task {
            try await Task.sleep(for: deadline)
            send.finish(throwing: Unavailable.timedOut)
        }
        defer { timeout.cancel() }
        worker.async { [busy] in
            let result = Result(catching: make)
            busy.withLock { $0 = false }
            switch result {
            case .success(let value):
                send.yield(value)
                send.finish()
            case .failure(let error):
                send.finish(throwing: error)
            }
        }
        for try await value in results {
            try Task.checkCancellation()
            return value
        }
        throw CancellationError()
    }
}
#endif
