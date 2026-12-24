#if os(macOS)
@testable import ScreenHost
import XCTest

final class CaptureStartupTests: XCTestCase {
    func testBlockedConstructorTimesOutAndNoOtherConstructorStartsWhileItIsBlocked() async throws {
        let startup = CaptureStartup()
        let release = DispatchSemaphore(value: 0)
        let entered = expectation(description: "entered the synchronous constructor")
        let first = Task {
            try await startup.construct(within: .milliseconds(200)) {
                entered.fulfill()
                release.wait()
                return 1
            }
        }
        defer { release.signal() }
        await fulfillment(of: [entered], timeout: 2)
        do {
            _ = try await first.value
            XCTFail("A blocked constructor must time out")
        } catch let error as CaptureStartup.Unavailable {
            XCTAssertEqual(error, .timedOut)
        }

        do {
            _ = try await startup.construct(within: .seconds(1)) {
                XCTFail("A reconnect must not add another blocked worker")
                return 2
            }
            XCTFail("The constructor slot should still be in use")
        } catch let error as CaptureStartup.Unavailable {
            XCTAssertEqual(error, .stillStarting)
        }

        release.signal()
        let deadline = ContinuousClock.now + .seconds(2)
        while ContinuousClock.now < deadline {
            do {
                let value = try await startup.construct(within: .seconds(1)) { 3 }
                XCTAssertEqual(value, 3)
                return
            } catch CaptureStartup.Unavailable.stillStarting {
                try await Task.sleep(for: .milliseconds(10))
            }
        }
        XCTFail("A late result should release the slot without being reused by the next connection")
    }

    func testCancellationReleasesTheCallerWithoutWaitingForTheConstructor() async throws {
        let startup = CaptureStartup()
        let release = DispatchSemaphore(value: 0)
        let entered = expectation(description: "entered the synchronous constructor")
        let cancelled = expectation(description: "caller returned before releasing the worker")
        let first = Task {
            do {
                _ = try await startup.construct(within: .seconds(30)) {
                    entered.fulfill()
                    release.wait()
                    return 1
                }
                XCTFail("A cancelled caller received a value")
            } catch {
                XCTAssertTrue(error is CancellationError)
            }
            cancelled.fulfill()
        }
        defer { release.signal() }
        await fulfillment(of: [entered], timeout: 2)
        first.cancel()
        await fulfillment(of: [cancelled], timeout: 2)
    }
}
#endif
