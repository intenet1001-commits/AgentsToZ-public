import Foundation

/// AgentsToZ Control's own update (2026-11-07). The main app carries Control in `Contents/Helpers` and swaps the
/// installed files even while Control runs (src-tauri/src/screen_helper.rs, `replace_while_running`): it never stops
/// Control, because a stop could end a person's approval or an agent's work. The running process keeps its old code
/// (its files moved to a backup the main app removes after it exits), so Control itself notices the newer signed
/// bundle at the path it was launched from and starts again only when nothing would be lost.
///
/// Pure decisions only: reading the file and checking its signature stay in the app (ControlApp.swift).
public enum ControlBundleUpdate {
    /// A real Control Info.plist is about 2 KB; anything this large is not one and is never parsed.
    public static let infoPlistLimit = 65_536
    /// How often, in one-second ticks, the agent looks at the installed bundle.
    public static let checkEveryTicks = 30
    /// No request may have ended this recently: an agent's next step usually follows its last reply within seconds.
    public static let quietSeconds: TimeInterval = 10

    /// CFBundleVersion as the builds write it (`N.0.0` from the git build number), read the way the installer reads it:
    /// at most three decimal components of 1–9 digits, missing ones zero. Anything else cannot be ordered.
    public static func version(_ text: String) -> [UInt64]? {
        let parts = text.trimmingCharacters(in: .whitespaces).split(separator: ".", omittingEmptySubsequences: false)
        guard (1...3).contains(parts.count) else { return nil }
        var result: [UInt64] = [0, 0, 0]
        for (index, part) in parts.enumerated() {
            guard (1...9).contains(part.utf8.count), part.utf8.allSatisfy({ (0x30...0x39).contains($0) }),
                  let value = UInt64(part) else { return nil }
            result[index] = value
        }
        return result
    }

    /// Only a strictly higher, readable version is an update. An unreadable or equal one never restarts Control, and a
    /// lower one (an older main app rolled the files back) is left to the person.
    public static func isNewer(installed: String, than running: String) -> Bool {
        guard let installed = version(installed), let running = version(running) else { return false }
        return running.lexicographicallyPrecedes(installed)
    }

    /// CFBundleVersion from the bytes of an Info.plist, or nil when they are too large, not a dictionary plist or carry
    /// no string version.
    public static func bundleVersion(infoPlist data: Data) -> String? {
        guard !data.isEmpty, data.count <= infoPlistLimit,
              let plist = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil),
              let dictionary = plist as? [String: Any], let value = dictionary["CFBundleVersion"] as? String else { return nil }
        return value
    }

    /// Plain status reads the main app's screens and sidecar repeat every few seconds (status, catalogs, the approvals
    /// list, community state). They are not anyone's work, so they never restart the quiet period: counted, an open main
    /// app kept Control on its old version for good (2026-11-08, 3호: 2486 ran from its backup behind the installed 2487
    /// and ended 10 seconds after the main app quit). Polls that belong to something waiting on a person (an approval,
    /// a receive review) are not in this list and still count. Unknown or undecodable requests count.
    /// `community-anchor-propose` is not one: a proposal waits for the person, like an approval.
    public static let statusReads: Set<String> = ["status", "catalog", "approvals", "scope-status", "scope-catalog",
        "community-status", "community-receive-status", "community-anchor-status"]

    /// The community identity exchanges the sidecar repeats while any community link is open: each authorization is
    /// cached for five seconds (src/authenticatedCommunityTransport.ts), and renewing it signs an access request and
    /// installs the refreshed envelope. Each is one self-contained request — counted in flight while answered — and
    /// leaves nothing in this process a restart could lose. Counted as work, they kept the quiet period from ever
    /// reaching ten seconds on a Mac in the community: 3호's Control 2490 stayed on its backup behind the installed 2492
    /// with no grant, approval or window open (2026-11-08).
    public static let identityExchanges: Set<String> = ["community-sign", "community-refresh", "community-authorize"]

    /// The operation a request names, when its bytes are a bounded JSON object with a short lowercase `op`.
    /// Only this name is ever kept (for the update log); nothing else about a request is.
    public static func operation(_ data: Data) -> String? {
        guard data.count <= ControlLimits.requestBytes, let object = try? JSONSerialization.jsonObject(with: data),
              let body = object as? [String: Any], let op = body["op"] as? String,
              (1...40).contains(op.utf8.count), op.utf8.allSatisfy({ (0x61...0x7a).contains($0) || $0 == 0x2d }) else { return nil }
        return op
    }

    /// Whether one request's bytes count as work for `secondsSinceLastRequest`. All three wire families carry the
    /// operation in the top-level `op`; anything that is not a bounded JSON object naming a status read or an identity
    /// exchange counts.
    public static func countsAsWork(_ data: Data) -> Bool {
        guard let op = operation(data) else { return true }
        return !statusReads.contains(op) && !identityExchanges.contains(op)
    }

    /// What `Activity.pendingApprovals` counts: the approvals waiting on the person, and a pending anchor proposal (Phase 1
    /// C1), which lives in RAM only, so a restart would drop it before the person answered it in Control's window.
    public static func pendingForPerson(approvals: Int, anchorProposalPending: Bool) -> Int { max(0, approvals) + (anchorProposalPending ? 1 : 0) }

    /// How long a grant the standing allowance opened must have gone unused before a ready update may end it (2026-12-13).
    /// The same two minutes after which the main app already lets another connection take such a grant over
    /// (`STANDING_IDLE_MS`, src/computerUseRuntime.ts): by then no observation of it is still usable (15 seconds,
    /// `ControlLimits.observationMs`), so its next step is a new observe either way, and the restart only turns that observe
    /// into 「Control이 다시 시작됨 … request-access를 한 번 보내고」, which the allowance grants again without a person.
    public static let standingGrantIdleSeconds: TimeInterval = 120

    /// One open v2 grant, as a ready update sees it (`ScopeControlState.updateHold`).
    public struct GrantHold: Equatable, Sendable {
        /// Opened by the standing allowance, which is still on and not paused: a restart's new grant needs no person.
        public var byStanding: Bool
        /// Another Mac's AI through the community: its next grant also needs this Mac's receive lease again, so it waits.
        public var remote: Bool
        /// The person holds the Mac from the control bar (「직접 하기」).
        public var person: Bool
        public var halted: Bool
        /// An action, a secret entry or a protected approval holds the grant's slot, or a native panel for one is up.
        public var busy: Bool
        /// Since the grant's last agent request (open, observe, action, receipt …).
        public var secondsSinceUse: TimeInterval
        public init(byStanding: Bool, remote: Bool, person: Bool, halted: Bool, busy: Bool, secondsSinceUse: TimeInterval) {
            self.byStanding = byStanding; self.remote = remote; self.person = person; self.halted = halted; self.busy = busy
            self.secondsSinceUse = secondsSinceUse
        }
    }

    /// Whether a ready update may end this grant (2026-12-13, 1호 4318). An AI connection keeps its grant for hours, so an
    /// idle one the standing allowance opened kept the old Control running for good (`waiting for open-grants`), and the
    /// new code never ran. Only such a grant, unused for `standingGrantIdleSeconds`, held by the agent and not busy, is
    /// waived; a person's own approval, a held, halted, busy, remote or recently used grant still waits.
    public static func restartMayEnd(_ grant: GrantHold) -> Bool {
        grant.byStanding && !grant.remote && !grant.person && !grant.halted && !grant.busy
            && grant.secondsSinceUse.isFinite && grant.secondsSinceUse >= standingGrantIdleSeconds
    }

    /// What a restart would lose. Every field must be quiet; one that is not keeps the old version running.
    /// `secondsSinceLastRequest` is since the last request that counts as work (`countsAsWork`).
    /// `waivedGrants`: how many of `openGrants` a restart may end (`restartMayEnd`); the rest still wait.
    public struct Activity: Equatable, Sendable {
        public var launchedAsAgent: Bool
        public var pendingApprovals: Int
        public var openGrants: Int
        public var approving: Bool
        public var visibleWindows: Int
        public var requestsInFlight: Int
        public var secondsSinceLastRequest: TimeInterval
        public var waivedGrants: Int
        public init(launchedAsAgent: Bool, pendingApprovals: Int, openGrants: Int, approving: Bool, visibleWindows: Int,
                    requestsInFlight: Int, secondsSinceLastRequest: TimeInterval, waivedGrants: Int = 0) {
            self.launchedAsAgent = launchedAsAgent; self.pendingApprovals = pendingApprovals; self.openGrants = openGrants
            self.approving = approving; self.visibleWindows = visibleWindows; self.requestsInFlight = requestsInFlight
            self.secondsSinceLastRequest = secondsSinceLastRequest; self.waivedGrants = waivedGrants
        }
        /// The open grants a restart would still cut short. A waiver never counts below zero or beyond the open grants.
        public var blockingGrants: Int { max(0, openGrants) - min(max(0, waivedGrants), max(0, openGrants)) }
        /// The waived grants that are really open, for the update log (a count only).
        public var endedGrants: Int { max(0, openGrants) - blockingGrants }
    }

    /// Only the LaunchAgent restarts for an update, and only by ending: launchd starts the installed (new) bundle on
    /// the main app's next request, as after a screen-recording restart. A copy the person opened from Finder shows
    /// settings and ends when its window closes, so it is never restarted under the person's hand.
    public static func mayRestart(updateReady: Bool, _ activity: Activity) -> Bool {
        updateReady && waitingFor(activity).isEmpty
    }

    /// What keeps a ready update from starting, in a fixed order and plain names, for the update log. Empty means it may
    /// restart. A copy opened from Finder (not the LaunchAgent) is never restarted and says so.
    public static func waitingFor(_ activity: Activity) -> [String] {
        var reasons: [String] = []
        if !activity.launchedAsAgent { reasons.append("opened-by-person") }
        if activity.pendingApprovals > 0 { reasons.append("pending-approvals") }
        if activity.blockingGrants > 0 { reasons.append("open-grants") }
        if activity.approving { reasons.append("approving") }
        if activity.visibleWindows > 0 { reasons.append("visible-windows") }
        if activity.requestsInFlight > 0 { reasons.append("requests-in-flight") }
        if !(activity.secondsSinceLastRequest.isFinite && activity.secondsSinceLastRequest >= quietSeconds) { reasons.append("recent-work") }
        return reasons
    }
}
