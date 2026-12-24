#if os(macOS)
import Foundation
import ScreenControlCore

/// Phase 1 B7: a runtime-marked Viewer resolves its community configuration once, when it opens, and keeps that until it
/// closes. When this Mac's resolution moves while it runs (its anchor went away, or one was confirmed after it opened), the
/// account stops and asks for a reopen; nothing reconnects by itself. A sealed, unmarked or malformed Viewer reads nothing
/// here and has no watch.
@MainActor enum ViewerCommunityTrustLaunch {
    static let watchInterval: Duration = .seconds(5)
    nonisolated static let pinAccount = "community-anchor-pin-v1"

    /// Before `ViewerCommunityAccount` is built, which reads the authority as it is built: installs the Viewer's own pin
    /// reader and freezes the launch resolution. nil for any other build, which installs and reads nothing.
    static func freeze(info: [String: Any] = Bundle.main.infoDictionary ?? [:], cache: ScreenCommunityTrustCache = ScreenCommunityTrust.shared,
                       readPin: @escaping @Sendable () throws -> Data? = { try KeychainTargets.anchorPin(account: pinAccount).read() }) -> ScreenCommunityTrustCache? {
        guard let trust = ScreenCommunityTrust.runtimeCache(info: info, cache: cache) else { return nil }
        trust.usePin { ScreenCommunityTrustAnchor.pinRead(readPin) }
        trust.freezeAtLaunch()
        return trust
    }
    /// Looks every `interval`; the first time the resolution is no longer the launch one it tells the account, once.
    static func watch(_ trust: ScreenCommunityTrustCache, account: ViewerCommunityAccount, interval: Duration = watchInterval) -> Task<Void, Never> {
        Task { @MainActor [weak account] in
            while !Task.isCancelled {
                try? await Task.sleep(for: interval)
                guard !Task.isCancelled, let account else { return }
                if check(trust, account: account) { return }
            }
        }
    }
    /// One look of the watch (internal for checks): true once it told the account.
    @discardableResult
    static func check(_ trust: ScreenCommunityTrustCache, account: ViewerCommunityAccount) -> Bool {
        guard trust.movedSinceLaunch() else { return false }
        account.communityConfigurationChanged()
        return true
    }
}
#endif
