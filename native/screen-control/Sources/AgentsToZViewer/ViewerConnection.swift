#if os(macOS)
import Foundation
import LocalAuthentication
import Network
import os
import ScreenControlCore

// Reaching a target from this Mac (docs/design/mac-to-mac-2026-11-01/DESIGN.md 6.4): the person's biometric approval of
// the target's own key first, then `ScreenTargetConnector` over the real network. Nothing here starts on its own: the
// list's 「연결」 runs it, after `HumanActions` judged the click.
enum ViewerConnection {
    /// Touch ID, or Apple Watch when the key allows it (D-6), for this target's key; never the account password. The
    /// approval signs one transcript and is spent (SR-26).
    static func approve(_ target: ViewerTarget) async throws -> any TranscriptSigner {
        try await FaceIDApprovedSigner.approve(dataRepresentation: target.controllerKeyBlob,
                                               reason: "‘\(target.displayName)’에 연결합니다",
                                               authentication: .biometricsOnly)
    }

    static func connect(_ target: ViewerTarget,
                        progress: @escaping @Sendable (ScreenConnectionPhase) async -> Void = { _ in }) async throws -> ScreenTargetConnector.Connected {
        try await ScreenTargetConnector.connect(target, approve: { try await approve(target) }, progress: progress)
    }

    /// The Viewer list's own button that reads the community list again (TargetList draws it with this exact title). The shared
    /// community sentences name it only through here: the phone, which reads the same sentences, has no such button.
    static let listRefresh = "커뮤니티 목록 새로 고침"

    /// The wording for a failed community (Cloudflare) connection: which side and which step, never one sentence for
    /// every cause (2026-11-08). Each ends with a public code the person can read back to us.
    static func communityMessage(for error: Error, name: String) -> String {
        if let error = error as? CommunityScreenConnectError { return error.message(name: name, listRefresh: listRefresh) }
        let code = CommunityScreenDiagnostics.code(error)
        let text: String
        switch error {
        case ScreenCommunityError.service("DESKTOP_TRUST_REQUIRED"):
            text = "\(name)와의 기기 신뢰가 지금 유효하지 않습니다. 커뮤니티 관리 기기에서 두 Mac의 기기 신뢰를 다시 확인하세요."
        case ScreenCommunityError.service("NOT_ENROLLED"):
            text = "\(name)가 이 커뮤니티의 현재 등록 기기로 확인되지 않습니다. 「\(listRefresh)」을 누른 뒤 다시 시도하세요."
        case ScreenCommunityError.notConfigured:
            text = "이 Mac의 커뮤니티 등록을 아직 읽지 못했습니다. 잠시 뒤 다시 시도하세요."
        case ScreenCommunityError.expired, ScreenCommunityError.staleRevision:
            text = "이 Mac의 커뮤니티 권한이 만료되었거나 바뀌었습니다. 「\(listRefresh)」을 누른 뒤 다시 시도하세요."
        case is CancellationError:
            text = "연결을 취소했습니다."
        default:
            text = "\(name)에 Cloudflare로 연결하지 못했습니다."
        }
        return "\(text) (코드: \(code))"
    }

    /// The wording for a failed connection. The nearby `pv` hint is read only after a nearby path opened and went
    /// unanswered, for the message; it never decides anything.
    static func message(for error: Error, target: ViewerTarget) async -> String {
        if let error = error as? ScreenTargetConnectError {
            var hint = ScreenNearbyVersionHint.unknown
            if case .refused(.nearby(let name), .unanswered) = error { hint = await NearbyVersionLookup.hint(serviceName: name) }
            return ScreenTargetText.connectFailure(error, nearbyHint: hint)
        }
        if let error = error as? LAError {
            switch error.code {
            case .userCancel, .appCancel, .systemCancel: return "생체 인증을 취소해 연결하지 않았습니다"
            case .biometryNotAvailable, .biometryNotEnrolled, .biometryNotPaired: return ScreenTargetText.biometryUnavailable
            case .biometryLockout: return "Touch ID가 잠겼습니다. 시스템 설정에서 잠금을 푼 뒤 다시 연결하세요"
            default: break
            }
        }
        return "생체 인증을 마치지 못해 연결하지 않았습니다. 지문 등록이 바뀌었다면 B 앞에서 다시 등록하세요"
    }
}

/// Reads the `pv` entry of one nearby advertisement (DESIGN 7.7), for wording only. Browsing sends nothing to B.
enum NearbyVersionLookup {
    static func hint(serviceName: String, within timeout: Duration = .milliseconds(1500)) async -> ScreenNearbyVersionHint {
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: ScreenNearby.serviceType, domain: nil), using: .tcp)
        let settled = OSAllocatedUnfairLock(initialState: false)
        return await withCheckedContinuation { (continuation: CheckedContinuation<ScreenNearbyVersionHint, Never>) in
            @Sendable func finish(_ hint: ScreenNearbyVersionHint) {
                guard settled.withLock({ done in defer { done = true }; return !done }) else { return }
                browser.cancel()
                continuation.resume(returning: hint)
            }
            browser.browseResultsChangedHandler = { results, _ in
                for result in results {
                    guard case .service(let name, _, _, _) = result.endpoint, name == serviceName else { continue }
                    if case .bonjour(let record) = result.metadata { finish(ScreenNearbyVersionHint.from(txt: record.dictionary)) }
                }
            }
            browser.stateUpdateHandler = { state in
                if case .failed = state { finish(.unknown) }
            }
            browser.start(queue: .global(qos: .userInitiated))
            Task {
                try? await Task.sleep(for: timeout)
                finish(.unknown)
            }
        }
    }
}
#endif
