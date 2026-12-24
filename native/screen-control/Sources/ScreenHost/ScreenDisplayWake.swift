#if os(macOS)
import CoreGraphics
import Foundation
import IOKit.pwr_mgt

enum ScreenDisplayWake {
    /// Report remote activity once. The system keeps its own display sleep timer and account lock.
    static func request() async -> (@Sendable () -> Void)? {
        let display = CGMainDisplayID()
        guard display != 0, CGDisplayIsAsleep(display) != 0, !Task.isCancelled else { return nil }
        var assertion = IOPMAssertionID(kIOPMNullAssertionID)
        let result = IOPMAssertionDeclareUserActivity("AgentsToZ Screen remote session" as CFString,
                                                      kIOPMUserActiveRemote, &assertion)
        guard result == kIOReturnSuccess, assertion != kIOPMNullAssertionID else { return nil }
        let activeAssertion = assertion
        let release: @Sendable () -> Void = { _ = IOPMAssertionRelease(activeAssertion) }
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .milliseconds(750))
        while CGDisplayIsAsleep(display) != 0 && clock.now < deadline {
            do { try await Task.sleep(for: .milliseconds(50)) }
            catch { release(); return nil }
        }
        return release
    }
}
#endif
