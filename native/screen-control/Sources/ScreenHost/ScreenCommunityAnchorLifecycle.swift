#if os(macOS)
import Foundation
import ScreenControlCore

/// When a runtime-marked Screen opens or closes its community registration while it runs (Phase 1 B6). Pure, so the whole
/// table is checked without a broker, socket or keychain (ScreenCommunityRegistrationLifecycleTests). A sealed or unmarked
/// build never asks: it has no watch and opens its registration once at launch, as before.
enum ScreenCommunityAnchorLifecycle {
    /// The watch looks every five seconds; only Screen's own confirmation (Slice C) is `confirmed`.
    enum Trigger: Equatable { case watch, confirmed }
    enum Action: Equatable { case keep, stop, start, restart }
    static let watchInterval: Duration = .seconds(5)

    /// `open`: a registration is open. `running`: the anchor adoption (`ScreenCommunityTrustCache.identity`) it was opened
    /// under, nil when that was not anchored. An open registration stays exactly while this Mac's resolution is still that
    /// adoption of that anchor; anything else closes it (A→nil). The watch never opens one: a newly anchored Mac waits for
    /// Screen's own confirmation, which opens (nil→A) or reopens under the new adoption.
    static func decide(open: Bool, running: String?, observed: ScreenCommunityTrustResolution, trigger: Trigger) -> Action {
        let now = ScreenCommunityTrustCache.identity(observed)
        if open {
            if let running, now == running { return .keep }
            return trigger == .confirmed && now != nil ? .restart : .stop
        }
        return trigger == .confirmed && now != nil ? .start : .keep
    }
    /// The directory authority a confirmed anchor gives (`environment.communityDirectoryAuthority`).
    static func authority(_ observed: ScreenCommunityTrustResolution) -> ScreenCommunityAuthority? {
        guard case .anchored(let config, _, _) = observed else { return nil }
        return try? ScreenCommunityAuthority(origin: config.origin, issuer: config.issuer, profileID: config.profileID)
    }

    /// Phase 1 C3 tombstone: Screen forgets its pin and community membership only when the cleared record's `previous` is
    /// exactly the anchor Screen itself was pinned to. Another anchor's reset, or no pin, deletes nothing.
    static func forgets(after record: ScreenCommunityAnchorRecord, pin: ScreenCommunityAnchorPin?) -> Bool {
        guard record.state == .cleared, let previous = record.previous, let pin else { return false }
        return pin.digest == previous
    }
    /// Security review 2026-11-10 (finding 3): a pin is stale when there is no record any more, or the record is provisional or
    /// active under another (digest, adoption). A cleared record stays with `forgets(after:pin:)`; no pin is never stale.
    static func stale(record: ScreenCommunityAnchorRecord?, pin: ScreenCommunityAnchorPin?) -> Bool {
        guard let pin else { return false }
        guard let record else { return true }
        guard record.state != .cleared else { return false }
        return !ScreenCommunityTrustAnchor.pinned(record: record, pin: pin)
    }
}

/// Phase 1 C3: the status window's 「내 커뮤니티 연결 확인」 row. Only a runtime Screen whose record is provisional or active
/// and that is not itself pinned to it shows one; what the person confirms is exactly this generation, digest and adoption.
public struct ScreenCommunityAnchorOffer: Equatable, Sendable {
    public let host: String, profileId: String, fingerprint: String, digest: String
    public let generation: Int64, adoption: Int64
    init?(_ record: ScreenCommunityAnchorRecord) {
        guard record.state != .cleared, let anchor = record.anchor, let digest = record.digest,
              let fingerprint = ScreenCommunityTrustAnchor.fingerprint(digest: digest),
              let host = URL(string: anchor.origin)?.host, !host.isEmpty else { return nil }
        self.host = host; profileId = anchor.profileId; self.fingerprint = fingerprint; self.digest = digest
        generation = record.generation; adoption = record.adoption
    }
    /// The OS prompt's reason, which names what is confirmed (the Control window's words, for Screen).
    public var reason: String { "AgentsToZ Screen을 내 커뮤니티(\(host))에 연결합니다. 확인 코드 \(fingerprint)" }
    /// Whether `record` is still exactly what was offered: the record the person saw, not one written during the prompt.
    func same(_ record: ScreenCommunityAnchorRecord) -> Bool {
        record.state != .cleared && record.generation == generation && record.digest == digest && record.adoption == adoption
    }
}
#endif
