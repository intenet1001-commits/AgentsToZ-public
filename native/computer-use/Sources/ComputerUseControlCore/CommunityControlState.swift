import Foundation
#if !CORE_CHECKS
import ComputerUseApproval
#endif

/// Stored only in Control's private Keychain. A candidate is not consent; the last revision fences rollback/local off.
public struct CommunityControlBinding: Codable, Equatable, Sendable {
    public let profileID: String, deviceID: String, publicKey: String
    public let agentDeviceID: String?
    public private(set) var communityID: String?, enrollmentID: String?, capabilities: Set<CommunityControlCapability>?
    public private(set) var revision: Int64 = 0, keyEpoch: Int64 = 0, newestIssuedAt: Int64 = 0
    public private(set) var disabledThroughRevision: Int64 = 0
    public private(set) var policyDigest: String?
    /// A runtime build's binding names the anchor it was prepared under (CommunityControlTrustAnchor.digest); a sealed
    /// build's never does. Nil is left out of the stored JSON, so an older record decodes, and one without it encodes, as before.
    public private(set) var anchorDigest: String?
    public init(profileID: String, deviceID: String, publicKey: String, agentDeviceID: String? = nil, anchorDigest: String? = nil) {
        self.profileID = profileID; self.deviceID = deviceID; self.publicKey = publicKey; self.agentDeviceID = agentDeviceID
        self.anchorDigest = anchorDigest
    }
    public var valid: Bool {
        CommunityControlLease.validID(profileID) && CommunityControlLease.validID(deviceID)
        && (agentDeviceID.map(CommunityControlLease.validID) ?? true)
        && revision >= 0 && keyEpoch >= 0 && newestIssuedAt >= 0 && disabledThroughRevision >= 0
        && (revision == 0 ? keyEpoch == 0 && policyDigest == nil : keyEpoch > 0 && policyDigest?.count == 64)
        && (anchorDigest.map(Self.isAnchorDigest) ?? true)
    }
    static func isAnchorDigest(_ value: String) -> Bool { value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) } }
    fileprivate mutating func install(_ lease: CommunityControlLease) {
        revision = lease.revision; keyEpoch = lease.keyEpoch; newestIssuedAt = lease.issuedAt; policyDigest = lease.policyDigest
        communityID = lease.communityID; enrollmentID = lease.enrollmentID; capabilities = lease.capabilities
    }
    fileprivate mutating func disable() { disabledThroughRevision = max(disabledThroughRevision, revision) }
    fileprivate mutating func raiseFence(to fence: Int64) { disabledThroughRevision = max(disabledThroughRevision, fence) }
    /// The same registration: identity, key and anchor match, whatever its revision.
    public func sameRegistration(_ other: CommunityControlBinding) -> Bool {
        profileID == other.profileID && deviceID == other.deviceID && publicKey == other.publicKey && agentDeviceID == other.agentDeviceID
            && anchorDigest == other.anchorDigest
    }
    /// Locally off: the person turned the community connection off for every revision installed so far.
    public var locallyOff: Bool { revision > 0 && disabledThroughRevision >= revision }

    public func matchesReceivingRegistration(_ stored: CommunityControlBinding) -> Bool {
        sameRegistration(stored) && revision > 0 && revision == stored.revision && keyEpoch == stored.keyEpoch
            && policyDigest == stored.policyDigest && enrollmentID == stored.enrollmentID && communityID == stored.communityID
            && !locallyOff && !stored.locallyOff
    }
}

/// Main-actor service owns this state. No method creates a standing allowance or a CGEvent/window grant.
public final class CommunityControlState {
    public private(set) var binding: CommunityControlBinding
    private var active: CommunityControlLease?
    private var owner: ControlOwner?
    private var deadline: TimeInterval = 0
    private var lastTick: TimeInterval = 0
    private var disabled = false
    public init(binding: CommunityControlBinding) { self.binding = binding }
    /// The lease's length is measured from its own issuedAt, never from this Mac's clock (2026-11-06). The issuer stamps
    /// expiresAt = its now + 90 s, so `expiresAt <= now + 90_000` refused every lease that came back faster than this
    /// Mac's clock lagged the issuer — 3호 ran 0.38 s behind and its fast inbox polls were refused every time while slower
    /// sends sometimes passed. Verification already bounds issuedAt to ±60 s of this clock; local use is still at most 90 s.
    ///
    /// Returns false when the lease was superseded (2026-11-07). One sidecar refreshes from several callers at once (the
    /// inbox poll, its receipt acks, computer use), each asking the issuer for a fresh lease, and the replies can reach
    /// Control in either order; the issuer's own clock can also differ by milliseconds between its servers. 3호's inbox
    /// poll was refused five times after the clock fix because an older reply arrived after a newer one was installed.
    /// An older lease is still never installed — rollback protection holds — but when it carries the very policy that is
    /// installed and the newer lease is still usable by the same owner, the caller already has what it asked for.
    /// Only a refresh may answer superseded; registration still requires its own lease to be installed.
    @discardableResult
    public func install(_ lease: CommunityControlLease, localPublicKey: String, owner: ControlOwner,
                        now: Int64, tick: TimeInterval, allowSuperseded: Bool = false,
                        save: (CommunityControlBinding) throws -> Void) throws -> Bool {
        if allowSuperseded, lease.issuedAt < binding.newestIssuedAt {
            guard binding.valid, tick.isFinite, tick >= 0, !disabled, let current = active, self.owner == owner,
                  lease.profileID == binding.profileID, lease.deviceID == binding.deviceID,
                  lease.controlKey == binding.publicKey, localPublicKey == binding.publicKey,
                  lease.agentDeviceID == binding.agentDeviceID,
                  lease.revision == binding.revision, lease.keyEpoch == binding.keyEpoch, lease.policyDigest == binding.policyDigest,
                  current.revision == binding.revision, lease.revision > binding.disabledThroughRevision,
                  lease.issuedAt <= now + 60_000, lease.expiresAt > now, lease.expiresAt > lease.issuedAt,
                  lease.expiresAt <= lease.issuedAt + 90_000, now < current.expiresAt, tick >= lastTick, tick < deadline else {
                throw ControlError.refuse("community-binding-refused")
            }
            return false
        }
        guard binding.valid, tick.isFinite, tick >= 0, lease.profileID == binding.profileID, lease.deviceID == binding.deviceID,
              lease.controlKey == binding.publicKey, localPublicKey == binding.publicKey,
              lease.agentDeviceID == binding.agentDeviceID,
              lease.revision >= binding.revision, lease.keyEpoch >= binding.keyEpoch,
              lease.issuedAt >= binding.newestIssuedAt, lease.issuedAt <= now + 60_000,
              lease.expiresAt > now, lease.expiresAt > lease.issuedAt, lease.expiresAt <= lease.issuedAt + 90_000,
              lease.revision > binding.disabledThroughRevision,
              lease.revision != binding.revision || lease.policyDigest == binding.policyDigest else {
            throw ControlError.refuse("community-binding-refused")
        }
        var next = binding; next.install(lease)
        try save(next) // Commit antirollback metadata before making the lease usable.
        binding = next; active = lease; self.owner = owner; disabled = false
        deadline = tick + Double(min(lease.expiresAt - now, 90_000)) / 1000; lastTick = tick
        return true
    }
    public func authorize(_ capability: CommunityControlCapability, owner: ControlOwner, now: Int64,
                          tick: TimeInterval, personHoldsControl: Bool) throws -> CommunityControlLease {
        guard !disabled, !personHoldsControl, self.owner == owner, let lease = active, lease.capabilities.contains(capability),
              now >= lease.issuedAt - 60_000, now < lease.expiresAt, tick.isFinite, tick >= lastTick, tick < deadline else {
            throw ControlError.refuse("community-not-authorized")
        }
        lastTick = tick
        return lease
    }
    /// Ends in RAM before durable storage. A failed save cannot leave an active lease in this process.
    public func disable(save: (CommunityControlBinding) throws -> Void) throws {
        disabled = true; active = nil; owner = nil
        var next = binding; next.disable(); try save(next); binding = next
    }
    public func end(owner: ControlOwner) { if self.owner == owner { active = nil; self.owner = nil } }
    /// The person's off can be written by another Control process (a settings window opened from Finder writes the same
    /// Keychain record). The process serving requests adopts that fence before it uses its RAM lease, so
    /// 「커뮤니티 연결 끄기」 holds from any window. A stored record can only raise the fence here, never lower it.
    public func adoptOffFence(from stored: CommunityControlBinding) {
        guard binding.sameRegistration(stored), stored.disabledThroughRevision > binding.disabledThroughRevision else { return }
        binding.raiseFence(to: stored.disabledThroughRevision)
        if binding.locallyOff { disabled = true; active = nil; owner = nil }
    }
    /// Only status can refresh an expired component lease. It cannot register, change scopes or undo local off.
    public func mayRefresh(_ capability: CommunityControlCapability) -> Bool {
        !disabled && binding.revision > 0 && binding.revision > binding.disabledThroughRevision
            && binding.capabilities?.contains(capability) == true && binding.communityID != nil && binding.enrollmentID != nil
    }
    public var status: [String: Any] {
        ["candidatePrepared": true, "profileId": binding.profileID, "deviceId": binding.deviceID, "controlKey": binding.publicKey,
         "revision": binding.revision, "localOff": disabled || binding.locallyOff]
            .merging(["agentDeviceId": binding.agentDeviceID as Any? ?? NSNull(), "communityId": binding.communityID as Any? ?? NSNull(),
                "enrollmentId": binding.enrollmentID as Any? ?? NSNull(), "capabilities": (binding.capabilities ?? []).map(\.rawValue).sorted()]) { _, value in value }
    }
}

/// Separate management protocol, never accepted on the agent channel. It admits purpose-specific adapters only.
public struct CommunityControlRequest {
    public let operation: String
    public let body: [String: Any]
    public static func decode(_ data: Data) throws -> Self {
        let shapes: [String: Set<String>] = ["community-status": [], "community-prepare": ["profileId", "deviceId", "agentDeviceId"],
            "community-install": ["requestId", "envelope"], "community-refresh": ["requestId", "envelope"],
            "community-sign": ["purpose", "payload"], "community-authorize": ["capability"], "community-disable": [],
            "community-receive-status": ["legacyRestricted"], "community-receive-restrict": ["change"],
            "community-receive-review": ["requestId", "expectedRevision", "change"], "community-receive-review-status": ["reviewId"],
            // Phase 1 C1: an anchor is only ever read or proposed here; confirming or leaving is Control's own window.
            "community-anchor-status": [], "community-anchor-propose": ["proposalId", "anchor"]]
        // A field only a newer main app sends; an older one sends the exact shape above (CommunityReceiveStatus).
        let optional: [String: Set<String>] = ["community-receive-status": ["receiveProtocolVersion"]]
        guard data.count <= ControlLimits.requestBytes, let value = try? JSONSerialization.jsonObject(with: data),
              let body = value as? [String: Any], CommunityControlLease.integer(body["v"]) == 3,
              body["channel"] as? String == "management", let op = body["op"] as? String, let fields = shapes[op],
              Set(body.keys).subtracting(optional[op] ?? []) == fields.union(["v", "channel", "op"]) else { throw ControlError.invalid }
        for field in ["profileId", "deviceId", "agentDeviceId", "requestId", "reviewId", "proposalId"] where fields.contains(field) {
            guard let value = body[field] as? String, CommunityControlLease.validID(value) else { throw ControlError.invalid }
        }
        // The values are the propose operation's to judge (community-anchor-invalid); only the shape is closed here.
        if op == "community-anchor-propose" {
            guard let anchor = body["anchor"] as? [String: Any], Set(anchor.keys) == ["origin", "issuerPublicKey", "profileId"],
                  anchor.values.allSatisfy({ $0 is String }) else { throw ControlError.invalid }
        }
        if op == "community-install" || op == "community-refresh" {
            guard let envelope = body["envelope"] as? [String: Any], Set(envelope.keys) == ["payload", "signature"],
                  let payload = envelope["payload"] as? String, payload.utf8.count <= 12_000,
                  let signature = envelope["signature"] as? String, signature.utf8.count == 86 else { throw ControlError.invalid }
        }
        if op == "community-sign" {
            // The same purposes and kind pairing the main app's bridge admits (computer_use_bridge.rs). The phone-control
            // purposes were missing here, so every phone request died as invalid-request before Control looked at it (2026-11-18).
            guard let purpose = body["purpose"] as? String,
                  ["agent", "teams", "mobile-agent", "mobile-teams", "mobile-agent-settings", "mobile-browser"].contains(purpose),
                  let payload = body["payload"] as? [String: Any], let kind = payload["kind"] as? String,
                  ["access", "relay-bind", "handshake", "mobile-host-handshake", "approval-challenge"].contains(kind),
                  purpose.hasPrefix("mobile-") ? kind != "handshake" : kind != "mobile-host-handshake",
                  // 기기 간 결재 (2026-12-11): only the phone OPS channel's purpose signs an approval challenge.
                  kind != "approval-challenge" || purpose == "mobile-agent" else { throw ControlError.invalid }
        }
        if op == "community-authorize" {
            guard let value = body["capability"] as? String, CommunityControlCapability(rawValue: value) != nil else { throw ControlError.invalid }
        }
        if op == "community-receive-status" {
            guard let b = body["legacyRestricted"] as? NSNumber, CFGetTypeID(b) == CFBooleanGetTypeID() else { throw ControlError.invalid }
            if body["receiveProtocolVersion"] != nil {
                guard let version = CommunityControlLease.integer(body["receiveProtocolVersion"]),
                      CommunityReceiveStatus.requestVersions.contains(version) else { throw ControlError.invalid }
            }
        }
        if op == "community-receive-review" || op == "community-receive-restrict" {
            guard let change = body["change"] as? [String: Any] else { throw ControlError.invalid }
            _ = try CommunityReceiveChange.decode(change, restoring: op == "community-receive-review", now: 0)
            if op == "community-receive-review" { guard CommunityControlLease.integer(body["expectedRevision"]) != nil else { throw ControlError.invalid } }
        }
        return Self(operation: op, body: body)
    }
    /// The `community-receive-status` shape the caller reads: 2 only when it named 2, else the exact version 1.
    public var receiveStatusVersion: Int64 { CommunityControlLease.integer(body["receiveProtocolVersion"]) ?? 1 }
}
