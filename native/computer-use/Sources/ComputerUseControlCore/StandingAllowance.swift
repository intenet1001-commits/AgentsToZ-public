import Foundation
#if !CORE_CHECKS
import ComputerUseApproval
#endif

/// The standing allowance (상시 허용): while it exists, Control approves a request of any AgentsToZ AI on this Mac by itself,
/// without asking the person each time. Only the person turns it on, in Control's own window with Touch ID or the login
/// password; it lives in a Secure Enclave key whose label is `label`, so it survives app and Control restarts and updates.
/// Turning it off deletes the key; the person's 「중단」 pauses it (StandingPause) and leaves the key (2026-11-14, D3).
public struct StandingAllowance: Equatable, Sendable {
    public let since: Int64
    public let applicationConsent: Bool
    public init(since: Int64, applicationConsent: Bool = false) {
        self.since = since
        self.applicationConsent = applicationConsent
    }

    private static let prefix = "agentstoz-standing scope=desktop since="
    private static let expandedPrefix = "agentstoz-standing scope=desktop,application since="
    public var label: String { (applicationConsent ? Self.expandedPrefix : Self.prefix) + String(since) }
    public static func parse(_ label: String) -> StandingAllowance? {
        let expanded = label.hasPrefix(expandedPrefix)
        let scopePrefix = expanded ? expandedPrefix : prefix
        guard label.hasPrefix(scopePrefix) else { return nil }
        let digits = label.dropFirst(scopePrefix.count)
        guard (1...16).contains(digits.count), digits.allSatisfy({ $0.isASCII && $0.isNumber }), digits.first != "0",
              let since = Int64(digits) else { return nil }
        return StandingAllowance(since: since, applicationConsent: expanded)
    }
    /// The whole Mac and, since 2026-11-14 (the owner's D1: one consent, kept until the person turns it off), an
    /// application scope too. The allowance signs exactly the scope a request names, never a wider one: an application
    /// scope still names one process generation (bundle, team, code hash, pid, start), which the service checks against the
    /// running app before signing, and a protected target (AgentsToZ and Control, OS security surfaces, remote-desktop
    /// clients) is never covered — `ScopeControlState.submit` refuses it before it can wait. The caller's own host app is
    /// refused by the main app before a request is sent and again on every action.
    public static func covers(_ scope: ScopeApprovalScope) -> Bool {
        switch scope {
        case .desktop: return true
        case .application(let app): return !ScopedProtectedTargets.refuses(bundleId: app.bundleId)
        }
    }
    public func allows(_ scope: ScopeApprovalScope) -> Bool {
        scope == .desktop || (applicationConsent && Self.covers(scope))
    }
    public var scopeKinds: [String] { applicationConsent ? ["application", "desktop"] : ["desktop"] }
    /// What `scope-status` advertises as `standingScopes`: the main app reads it to know this Control approves an
    /// application scope by itself (an older Control sends nothing and covers the whole Mac only).
    /// Unchanged since 2026-11-01: the main app reads exactly `{scope:{kind:'desktop'},since}`.
    public var json: [String: Any] { ["scope": ["kind": "desktop"], "since": since] }
}

/// The person's 「중단」 while the standing allowance is on (2026-11-14, D3): the open grant halts and Control approves
/// nothing by itself until `until`, `durationMs` after the press, or until the person's 「다시 맡기기」 on the control bar
/// (the bar's hardware-click rule, no authentication). The allowance itself stays; turning computer use off deletes it.
/// Control keeps the deadline in its own keychain group, so restarting Control or another process cannot end it early.
public struct StandingPause: Equatable, Sendable {
    public static let durationMs: Int64 = 600_000
    public let until: Int64
    public init(until: Int64) { self.until = until }
    public static func starting(now: Int64) -> StandingPause { StandingPause(until: now + durationMs) }
    public func active(now: Int64) -> Bool { now < until }
    public func secondsLeft(now: Int64) -> Int { Int(max(0, (until - now + 999) / 1000)) }
    /// Stored as exactly `{"until":<ms>,"v":1}`.
    public var data: Data { Data("{\"until\":\(until),\"v\":1}".utf8) }
}

/// A disabled record holds the same private slot so a racing key creation cannot turn the allowance back on.
public enum StandingRestriction: Equatable, Sendable {
    case none, paused(StandingPause), disabled, unreadable
    public static func disabledData() -> Data {
        Data("{\"disabled\":\"\(UUID().uuidString.lowercased())\",\"v\":1}".utf8)
    }

    public static func stored(_ data: Data?, now: Int64) -> Self {
        guard let data else { return .none }
        guard data.count <= 64, let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              ControlRequest.integer(object["v"]) == 1 else { return .unreadable }
        if Set(object.keys) == ["disabled", "v"], let value = object["disabled"] as? String,
           let marker = UUID(uuidString: value), marker.uuidString.lowercased() == value { return .disabled }
        guard Set(object.keys) == ["until", "v"],
              let until = ControlRequest.integer(object["until"]), until > 0 else { return .unreadable }
        let pause = StandingPause(until: min(until, now + StandingPause.durationMs))
        return pause.active(now: now) ? .paused(pause) : .none
    }
}
