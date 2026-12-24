import Foundation
#if !CORE_CHECKS
@testable import ComputerUseControlCore
import ComputerUseApproval
#endif

/// Control restarts itself into an update the main app swapped in only when it is a newer, readable version and nothing
/// would be lost (ControlBundleUpdate.swift).
struct ControlBundleUpdateChecks {
    static func testOnlyAStrictlyHigherReadableVersionIsAnUpdate() throws {
        try check(ControlBundleUpdate.version("2376.0.0") == [2376, 0, 0], "build version")
        try check(ControlBundleUpdate.version("2") == [2, 0, 0], "missing components are zero")
        try check(ControlBundleUpdate.version(" 0.1 ") == [0, 1, 0], "the template's 0.1 is readable")
        for unreadable in ["", "1..0", "1.0.0.0", "1.0.x", "-1", "1234567890", "+1", "1.0.0 beta"] {
            try check(ControlBundleUpdate.version(unreadable) == nil, "\(unreadable) cannot be ordered")
        }
        try check(ControlBundleUpdate.isNewer(installed: "2376.0.0", than: "2375.0.0"), "a later build is an update")
        try check(ControlBundleUpdate.isNewer(installed: "2375.0.1", than: "2375.0.0"), "every component counts")
        try check(!ControlBundleUpdate.isNewer(installed: "2375.0.0", than: "2375.0.0"), "the same build never restarts")
        try check(!ControlBundleUpdate.isNewer(installed: "2374.0.0", than: "2375.0.0"), "a rollback never restarts")
        try check(!ControlBundleUpdate.isNewer(installed: "garbage", than: "2375.0.0"), "an unreadable install never restarts")
        try check(!ControlBundleUpdate.isNewer(installed: "2376.0.0", than: "garbage"), "an unreadable running version never restarts")
    }

    static func testInfoPlistIsBoundedAndClosed() throws {
        let plist = try PropertyListSerialization.data(fromPropertyList: ["CFBundleVersion": "2376.0.0", "CFBundleIdentifier": "x"], format: .xml, options: 0)
        try check(ControlBundleUpdate.bundleVersion(infoPlist: plist) == "2376.0.0", "the version is read")
        let number = try PropertyListSerialization.data(fromPropertyList: ["CFBundleVersion": 2376], format: .xml, options: 0)
        try check(ControlBundleUpdate.bundleVersion(infoPlist: number) == nil, "a non-string version is refused")
        let array = try PropertyListSerialization.data(fromPropertyList: ["2376.0.0"], format: .xml, options: 0)
        try check(ControlBundleUpdate.bundleVersion(infoPlist: array) == nil, "only a dictionary plist is read")
        try check(ControlBundleUpdate.bundleVersion(infoPlist: Data()) == nil, "an empty file is refused")
        try check(ControlBundleUpdate.bundleVersion(infoPlist: Data("not a plist".utf8)) == nil, "garbage is refused")
        let large = try PropertyListSerialization.data(fromPropertyList: ["CFBundleVersion": "2376.0.0",
            "Padding": String(repeating: "a", count: ControlBundleUpdate.infoPlistLimit)], format: .xml, options: 0)
        try check(ControlBundleUpdate.bundleVersion(infoPlist: large) == nil, "an oversized file is never parsed")
    }

    static func testRestartWaitsForEveryQuietSignal() throws {
        let quiet = ControlBundleUpdate.Activity(launchedAsAgent: true, pendingApprovals: 0, openGrants: 0, approving: false,
            visibleWindows: 0, requestsInFlight: 0, secondsSinceLastRequest: ControlBundleUpdate.quietSeconds)
        try check(ControlBundleUpdate.mayRestart(updateReady: true, quiet), "a quiet agent restarts into the update")
        try check(!ControlBundleUpdate.mayRestart(updateReady: false, quiet), "no update, no restart")
        var busy = quiet; busy.launchedAsAgent = false
        try check(!ControlBundleUpdate.mayRestart(updateReady: true, busy), "a copy the person opened is never restarted")
        busy = quiet; busy.pendingApprovals = 1
        try check(!ControlBundleUpdate.mayRestart(updateReady: true, busy), "a waiting approval keeps the old version")
        busy = quiet; busy.openGrants = 1
        try check(!ControlBundleUpdate.mayRestart(updateReady: true, busy), "an open grant keeps the old version")
        busy = quiet; busy.approving = true
        try check(!ControlBundleUpdate.mayRestart(updateReady: true, busy), "an approval in progress keeps the old version")
        busy = quiet; busy.visibleWindows = 1
        try check(!ControlBundleUpdate.mayRestart(updateReady: true, busy), "a visible window keeps the old version")
        busy = quiet; busy.requestsInFlight = 1
        try check(!ControlBundleUpdate.mayRestart(updateReady: true, busy), "a request being answered keeps the old version")
        busy = quiet; busy.secondsSinceLastRequest = ControlBundleUpdate.quietSeconds - 0.5
        try check(!ControlBundleUpdate.mayRestart(updateReady: true, busy), "a request that just ended keeps the old version")
        busy = quiet; busy.secondsSinceLastRequest = .nan
        try check(!ControlBundleUpdate.mayRestart(updateReady: true, busy), "an unreadable clock keeps the old version")
    }

    /// 3호 2026-11-08: the main app's repeated status reads kept Control on 2486 behind the installed 2487 until it quit.
    static func testStatusReadsDoNotHoldTheQuietPeriod() throws {
        func request(_ body: [String: Any]) throws -> Data { try JSONSerialization.data(withJSONObject: body) }
        for op in ["status", "catalog", "approvals", "scope-status", "scope-catalog", "community-status", "community-receive-status"] {
            try check(!ControlBundleUpdate.countsAsWork(try request(["v": 2, "channel": "management", "op": op])), "\(op) is a status read")
        }
        // The community identity exchanges the sidecar renews every five seconds are self-contained, so neither.
        for op in ["community-sign", "community-refresh", "community-authorize"] {
            try check(!ControlBundleUpdate.countsAsWork(try request(["v": 2, "channel": "management", "op": op])), "\(op) is an identity exchange")
        }
        // Work, and polls for something a person is answering, still count.
        for op in ["observe", "click", "request-approval", "approval-status", "open-grant", "scope-observe", "scope-type-text",
                   "scope-request-approval", "scope-approval-status", "show-review", "community-receive-review",
                   "community-receive-review-status", "community-prepare", "community-install", "community-disable", "revoke"] {
            try check(ControlBundleUpdate.countsAsWork(try request(["v": 1, "channel": "agent", "op": op])), "\(op) counts as work")
        }
        // Anything not readable as a request naming a status read counts.
        try check(ControlBundleUpdate.countsAsWork(Data()), "empty bytes count")
        try check(ControlBundleUpdate.countsAsWork(Data("not json".utf8)), "garbage counts")
        try check(ControlBundleUpdate.countsAsWork(try request(["operation": "status"])), "no op counts")
        try check(ControlBundleUpdate.countsAsWork(try JSONSerialization.data(withJSONObject: ["status"])), "a non-object counts")
        try check(ControlBundleUpdate.countsAsWork(try request(["op": 7])), "a non-string op counts")
        let oversized = try request(["op": "status", "pad": String(repeating: "a", count: ControlLimits.requestBytes)])
        try check(ControlBundleUpdate.countsAsWork(oversized), "an oversized request is never parsed and counts")
        // Only a short lowercase operation name is ever kept for the update log.
        try check(ControlBundleUpdate.operation(try request(["op": "community-sign", "payload": ["secret": "x"]])) == "community-sign", "the name only")
        for op in ["", "Status", "status;rm", String(repeating: "a", count: 41), "상태"] {
            try check(ControlBundleUpdate.operation(try request(["op": op])) == nil, "\(op.prefix(12)) is not kept")
            try check(ControlBundleUpdate.countsAsWork(try request(["op": op])), "\(op.prefix(12)) counts as work")
        }
    }

    /// Phase 1 C1: the anchor's status is read as often as community-status; a proposal waits for the person like an approval.
    static func testAnchorStatusIsAReadAndAPendingProposalWaits() throws {
        func request(_ op: String) throws -> Data { try JSONSerialization.data(withJSONObject: ["v": 3, "channel": "management", "op": op]) }
        try check(!ControlBundleUpdate.countsAsWork(try request("community-anchor-status")), "community-anchor-status is a status read")
        try check(ControlBundleUpdate.countsAsWork(try request("community-anchor-propose")), "community-anchor-propose counts as work")
        let model = ControlKeychainModel(entitled: [ControlKeychainQuery.ownGroup, ControlKeychainQuery.sharedGroup])
        let book = CommunityAnchorBook(mode: .runtime, keychain: CommunityControlAnchorKeychain(items: model), entitled: { true }, forget: {})
        let now = CommunityTrustAnchorChecks.now
        _ = try book.propose(proposalId: "0f8fad5b-d9cb-469f-a165-70867728950e", anchor: CommunityTrustAnchorChecks.good, now: now)
        func activity(at time: Int64) -> ControlBundleUpdate.Activity {
            ControlBundleUpdate.Activity(launchedAsAgent: true,
                pendingApprovals: ControlBundleUpdate.pendingForPerson(approvals: 0, anchorProposalPending: book.pending(now: time) != nil),
                openGrants: 0, approving: false, visibleWindows: 0, requestsInFlight: 0, secondsSinceLastRequest: 30)
        }
        try check(!ControlBundleUpdate.mayRestart(updateReady: true, activity(at: now + 1)) && ControlBundleUpdate.waitingFor(activity(at: now + 1)) == ["pending-approvals"],
                  "a pending proposal keeps a ready update from restarting")
        try check(ControlBundleUpdate.mayRestart(updateReady: true, activity(at: now + CommunityAnchorBook.proposalLifetimeMs)), "an expired one does not")
        try check(ControlBundleUpdate.pendingForPerson(approvals: 2, anchorProposalPending: true) == 3
                  && ControlBundleUpdate.pendingForPerson(approvals: 2, anchorProposalPending: false) == 2, "approvals and the proposal add up")
    }

    static func testWaitingForNamesEachBlocker() throws {
        let quiet = ControlBundleUpdate.Activity(launchedAsAgent: true, pendingApprovals: 0, openGrants: 0, approving: false,
                                                 visibleWindows: 0, requestsInFlight: 0, secondsSinceLastRequest: 30)
        try check(ControlBundleUpdate.waitingFor(quiet).isEmpty, "nothing waits when quiet")
        try check(ControlBundleUpdate.mayRestart(updateReady: true, quiet), "quiet restarts")
        try check(!ControlBundleUpdate.mayRestart(updateReady: false, quiet), "no update, no restart")
        var busy = quiet
        busy.launchedAsAgent = false; busy.pendingApprovals = 1; busy.openGrants = 2; busy.approving = true
        busy.visibleWindows = 1; busy.requestsInFlight = 1; busy.secondsSinceLastRequest = 3
        try check(ControlBundleUpdate.waitingFor(busy) == ["opened-by-person", "pending-approvals", "open-grants", "approving",
            "visible-windows", "requests-in-flight", "recent-work"], "every blocker is named in order")
        var forever = quiet; forever.secondsSinceLastRequest = .infinity
        try check(ControlBundleUpdate.waitingFor(forever) == ["recent-work"], "an unknown quiet time waits")
    }

    /// 1호 2026-12-13 (4318): an idle AI connection's grant, opened at once by the standing allowance, kept Control on the old
    /// version for hours (`waiting for open-grants`). Only such a grant, unused for two minutes and free, is waived.
    static func testIdleStandingGrantIsWaivedOthersWait() throws {
        try check(ControlBundleUpdate.standingGrantIdleSeconds == 120, "the same two minutes as the main app's idle takeover")
        let idle = ControlBundleUpdate.GrantHold(byStanding: true, remote: false, person: false, halted: false, busy: false,
                                                 secondsSinceUse: ControlBundleUpdate.standingGrantIdleSeconds)
        try check(ControlBundleUpdate.restartMayEnd(idle), "an idle grant of the standing allowance may end")
        var held = idle; held.byStanding = false
        try check(!ControlBundleUpdate.restartMayEnd(held), "a grant a person approved by a click still waits")
        held = idle; held.remote = true
        try check(!ControlBundleUpdate.restartMayEnd(held), "another Mac's grant still waits")
        held = idle; held.person = true
        try check(!ControlBundleUpdate.restartMayEnd(held), "a grant the person holds from the bar still waits")
        held = idle; held.halted = true
        try check(!ControlBundleUpdate.restartMayEnd(held), "a halted grant (a receipt to review) still waits")
        held = idle; held.busy = true
        try check(!ControlBundleUpdate.restartMayEnd(held), "a busy grant still waits")
        held = idle; held.secondsSinceUse = ControlBundleUpdate.standingGrantIdleSeconds - 0.5
        try check(!ControlBundleUpdate.restartMayEnd(held), "a recently used grant still waits")
        for clock in [TimeInterval.nan, .infinity, -.infinity] {
            held = idle; held.secondsSinceUse = clock
            try check(!ControlBundleUpdate.restartMayEnd(held), "an unreadable idle time still waits")
        }

        let quiet = ControlBundleUpdate.Activity(launchedAsAgent: true, pendingApprovals: 0, openGrants: 1, approving: false,
            visibleWindows: 0, requestsInFlight: 0, secondsSinceLastRequest: 30, waivedGrants: 1)
        try check(ControlBundleUpdate.mayRestart(updateReady: true, quiet) && quiet.endedGrants == 1,
                  "a ready update restarts over the waived grant and counts it")
        var blocked = quiet; blocked.openGrants = 2
        try check(ControlBundleUpdate.waitingFor(blocked) == ["open-grants"] && blocked.endedGrants == 1,
                  "a v1 window or other grant beside it still waits")
        blocked = quiet; blocked.waivedGrants = 5
        try check(blocked.blockingGrants == 0 && blocked.endedGrants == 1, "a waiver never counts beyond the open grants")
        blocked = quiet; blocked.openGrants = 0
        try check(blocked.endedGrants == 0 && ControlBundleUpdate.mayRestart(updateReady: true, blocked), "no grant, nothing ended")
        blocked = quiet; blocked.waivedGrants = -1
        try check(ControlBundleUpdate.waitingFor(blocked) == ["open-grants"], "a negative waiver waives nothing")
        // Every other reason keeps its place beside a waived grant.
        blocked = quiet; blocked.pendingApprovals = 1
        try check(ControlBundleUpdate.waitingFor(blocked) == ["pending-approvals"], "a waiting approval still waits")
        blocked = quiet; blocked.requestsInFlight = 1
        try check(ControlBundleUpdate.waitingFor(blocked) == ["requests-in-flight"], "a request in flight still waits")
        blocked = quiet; blocked.secondsSinceLastRequest = ControlBundleUpdate.quietSeconds - 1
        try check(ControlBundleUpdate.waitingFor(blocked) == ["recent-work"], "the ten quiet seconds still hold")
        blocked = quiet; blocked.approving = true; blocked.visibleWindows = 1
        try check(ControlBundleUpdate.waitingFor(blocked) == ["approving", "visible-windows"], "approving and a window still wait")
    }

    /// The facts come from the grant itself: its standing key, its holder, its slot and its last agent request.
    static func testGrantHoldFollowsTheGrantsUse() throws {
        var time: Int64 = 1_000_000
        let owner = ControlOwner(pid: 10, start: 1234)
        let caller = ControlCaller(sessionId: "session_1", lane: "leader", generation: String(repeating: "a", count: 32))
        let remote = ControlCaller(sessionId: "session_2", lane: "remote", generation: String(repeating: "b", count: 32))
        var next = 0
        let state = ScopeControlState(now: { time }, newId: { next += 1; return String(format: "%032x", next) },
                                      ownerAlive: { _ in true })
        let key = Data(repeating: 4, count: 65)
        func open(_ digit: String, standing: Bool, as who: ControlCaller = caller) throws -> ScopedGrantEntry {
            let id = String(repeating: digit, count: 64), expires = time + 120_000
            try state.submit(approvalId: id, scope: .desktop, caller: who, label: "test", expiresAt: expires, owner: owner)
            let payload = ScopeApprovalPayload(approvalId: id, scope: .desktop,
                caller: ScopeApprovalCaller(sessionId: who.sessionId, lane: who.lane, generation: who.generation),
                owner: ScopeApprovalOwner(pid: owner.pid, start: String(owner.start)), issuedAt: time, expiresAt: expires)
            try state.approve(id, signed: ScopedSignedApproval(payload: payload, signature: Data([1]), publicKey: key),
                              legacyActive: false, standing: standing)
            return try state.open(id, scope: .desktop, caller: who, owner: owner, legacyActive: false)
        }
        func mayEnd(standingActive: Bool = true, nativeBusy: Bool = false) -> Bool {
            state.updateHold(standingActive: standingActive, nativeBusy: nativeBusy).map(ControlBundleUpdate.restartMayEnd) == true
        }
        let idleMs = Int64(ControlBundleUpdate.standingGrantIdleSeconds * 1000)
        try check(state.updateHold(standingActive: true, nativeBusy: false) == nil, "no grant, nothing to hold")

        let grant = try open("1", standing: true)
        try check(!mayEnd(), "a grant just opened is in use")
        time += idleMs - 1
        try check(!mayEnd(), "a grant used under two minutes ago still waits")
        time += 1
        try check(mayEnd(), "the standing allowance's grant unused for two minutes may end")
        try check(!mayEnd(standingActive: false), "not while the allowance is off or paused")
        try check(!mayEnd(nativeBusy: true), "not while a secret or protected window is up")
        try state.recordObservation(grant.id, caller: caller, owner: owner, snapshotId: "snap-1")
        try check(!mayEnd(), "an observation is use")
        time += idleMs
        try check(mayEnd(), "idle again two minutes after the observation")
        _ = try state.receipt(grant.id, caller: caller, owner: owner, requestId: "request_000")
        try check(!mayEnd(), "a receipt read is use")
        try state.recordObservation(grant.id, caller: caller, owner: owner, snapshotId: "snap-2")
        let ticket = try state.beginMutation(grant.id, caller: caller, owner: owner, requestId: "request_123", snapshotId: "snap-2")
        time += idleMs * 10
        try check(state.updateHold(standingActive: true, nativeBusy: false)?.busy == true && !mayEnd(),
                  "an action holding the slot keeps it, however long")
        state.finishMutation(ticket, result: .confirmed)
        try check(mayEnd(), "once the action settled and two minutes passed, it may end")
        try check(state.handToPerson() && !mayEnd(), "a grant the person holds from the bar still waits")
        try state.handToAgent()
        try check(!mayEnd(), "handed back to the agent, its idle time starts again")
        time += idleMs
        try check(mayEnd(), "handed back and unused for two minutes, it may end")
        _ = try state.access(grant.id, caller: caller, owner: owner)
        state.fenceStanding(currentPublicKey: nil)
        time += idleMs
        try check(state.grant?.halted == true && !mayEnd(), "a fenced (halted) grant still waits")
        _ = try state.revoke(grant.id, caller: caller, owner: owner)

        let manual = try open("2", standing: false)
        time += idleMs * 10
        try check(state.updateHold(standingActive: true, nativeBusy: false)?.byStanding == false && !mayEnd(),
                  "a grant a person approved by a click still waits, however idle")
        _ = try state.revoke(manual.id, caller: caller, owner: owner)

        let other = try open("3", standing: true, as: remote)
        time += idleMs * 10
        try check(state.updateHold(standingActive: true, nativeBusy: false)?.remote == true && !mayEnd(), "another Mac's grant still waits")
        _ = try state.revoke(other.id, caller: remote, owner: owner)

        _ = try open("4", standing: true)
        time -= 1
        try check(!mayEnd(), "a clock that went backwards still waits")
    }
}
