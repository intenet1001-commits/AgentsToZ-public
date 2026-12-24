import Foundation
#if !CORE_CHECKS
import ComputerUseApproval
#endif

/// Pure v2 state. This does not authenticate, create a UI, capture, post events, or expose a live capability.
public struct ScopedSignedApproval: Sendable {
    public let payload: ScopeApprovalPayload
    public let signature: Data
    public let publicKey: Data
    public init(payload: ScopeApprovalPayload, signature: Data, publicKey: Data) {
        self.payload = payload; self.signature = signature; self.publicKey = publicKey
    }
    public var json: [String: Any]? {
        guard let data = try? JSONEncoder().encode(payload), var fields = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        fields["signature"] = signature.base64EncodedString()
        return fields
    }
}
public struct ScopedApprovalEntry: Sendable {
    public let approvalId: String
    public let scope: ScopeApprovalScope
    public let caller: ControlCaller
    public let label: String
    public let expiresAt: Int64
    public let owner: ControlOwner
    public internal(set) var state: ApprovalState = .pending
    public internal(set) var signed: ScopedSignedApproval?
    public internal(set) var standingPublicKey: Data?
    public internal(set) var decidedAt: Int64?
}
public struct ScopedGrantEntry: Sendable {
    public let id: String
    public let approvalId: String
    public let scope: ScopeApprovalScope
    public let caller: ControlCaller
    public let owner: ControlOwner
    public let label: String
    public let expiresAt: Int64
    public let standingPublicKey: Data?
    public internal(set) var halted = false
    /// The person took the Mac from the on-screen control bar: every agent operation but a receipt is refused, and the
    /// grant stays until they hand it back from the bar or end it. Only the native bar sets or clears this.
    public internal(set) var person = false
    /// The grant's last agent request (open and every `access`): a ready update waits until one the standing allowance
    /// opened has gone unused this long (ControlBundleUpdate.standingGrantIdleSeconds).
    public internal(set) var lastUsedAt: Int64 = 0
    var snapshotId: String?
    var snapshotAt: Int64 = 0
    /// Only the newest `ControlLimits.scopeReceiptsKept`, in `receiptOrder` (oldest first).
    var receipts: [String: Receipt] = [:]
    var receiptOrder: [String] = []
    /// Every request ID this grant consumed, so one whose full receipt was dropped is still never dispatched again.
    var spent: Set<String> = []
}
/// An occupied application no longer holds a grant, an observation, or permission to post input.
public struct ScopedApplicationOccupancy: Sendable {
    public let id: String
    public let application: ScopeApplicationIdentity
    public let owner: ControlOwner
    public let label: String
    let standingPublicKey: Data?
    public internal(set) var person: Bool
}
public struct ScopedMutationTicket: Equatable, Sendable { public let grantId: String; public let requestId: String }
/// The one secret entry window Control may be showing (SecretEntry.swift): which request, what the AI said it is for,
/// and when it ends by itself. While it waits it holds the grant's action slot: nothing else is observed or sent.
public struct ScopedSecretWait: Equatable, Sendable {
    public let ticket: ScopedMutationTicket
    public let purpose: String
    public let deadline: Int64
}

/// The one protected approval window Control may be showing (ProtectedApproval.swift): which request, the alert it is
/// for, the button the person is asked about, and when it ends by itself. Like a secret entry it holds the action slot.
public struct ScopedProtectedWait: Equatable, Sendable {
    public let ticket: ScopedMutationTicket
    public let dialogId: String
    public let button: String
    public let deadline: Int64
}
/// The alert this grant last read (`scope-protected-inspect`): a press names exactly it, within five minutes, once.
public struct ScopedProtectedReading: Equatable, Sendable {
    public let grantId: String
    public let dialogId: String
    public let buttons: [String]
    public let at: Int64
}

public final class ScopeControlState {
    private let now: () -> Int64
    private let newId: () -> String
    private let ownerAlive: (ControlOwner) -> Bool
    private let applicationAlive: (ScopeApplicationIdentity) -> Bool
    public private(set) var approvals: [String: ScopedApprovalEntry] = [:]
    public private(set) var grant: ScopedGrantEntry?
    public private(set) var applicationOccupancies: [String: ScopedApplicationOccupancy] = [:]
    private var mutation: ScopedMutationTicket?
    /// Keep the shield up until an interrupted mutation has released its keys or pointer button.
    public var finishingHandoff: Bool {
        guard let grant, let mutation else { return false }
        return grant.person && mutation.grantId == grant.id
    }
    public private(set) var secretWait: ScopedSecretWait?
    public private(set) var protectedWait: ScopedProtectedWait?
    private var protectedReading: ScopedProtectedReading?

    public init(now: @escaping () -> Int64, newId: @escaping () -> String = ControlState.randomId,
                ownerAlive: @escaping (ControlOwner) -> Bool = ProcessGeneration.alive,
                applicationAlive: @escaping (ScopeApplicationIdentity) -> Bool = {
                    ProcessGeneration.start($0.pid).map(String.init) == $0.processStart
                }) {
        self.now = now; self.newId = newId; self.ownerAlive = ownerAlive
        self.applicationAlive = applicationAlive
    }
    public func prune() {
        let time = now()
        for (id, entry) in approvals {
            var current = entry
            if [.pending, .approved].contains(entry.state), !ownerAlive(entry.owner) {
                current.state = .cancelled; current.signed = nil; current.decidedAt = time
            } else if [.pending, .approved].contains(entry.state), time > entry.expiresAt {
                current.state = .expired; current.signed = nil; current.decidedAt = time
            } else if ![.pending, .approved].contains(entry.state), let decided = entry.decidedAt,
                      time - decided > ControlLimits.decidedRetentionMs {
                approvals[id] = nil; continue
            }
            approvals[id] = current
        }
        if let current = grant, time >= current.expiresAt || !ownerAlive(current.owner) { grant = nil }
        applicationOccupancies = applicationOccupancies.filter { ownerAlive($0.value.owner) && applicationAlive($0.value.application) }
    }
    public var pending: [ScopedApprovalEntry] { approvals.values.filter { $0.state == .pending }.sorted { $0.expiresAt < $1.expiresAt } }

    public func submit(approvalId: String, scope: ScopeApprovalScope, caller: ControlCaller, label: String,
                       expiresAt: Int64, owner: ControlOwner) throws {
        prune()
        guard ComputerUseApproval.lowerHexString(approvalId, length: 64), approvals[approvalId] == nil,
              ComputerUseScopeApproval.validScope(scope), ControlRequest.label(label) != nil,
              ComputerUseScopeApproval.validCaller(ScopeApprovalCaller(sessionId: caller.sessionId, lane: caller.lane, generation: caller.generation)),
              ownerAlive(owner) else { throw ControlError.invalid }
        if case .application(let app) = scope, ScopedProtectedTargets.refuses(bundleId: app.bundleId) {
            throw ControlError.refuse("target-refused")
        }
        guard expiresAt > now(), expiresAt <= now() + ControlLimits.approvalMs + ControlLimits.skewMs else { throw ControlError("approval-expired") }
        guard pending.count < ControlLimits.pendingApprovals else { throw ControlError("approval-limit") }
        approvals[approvalId] = ScopedApprovalEntry(approvalId: approvalId, scope: scope, caller: caller,
                                                    label: label, expiresAt: expiresAt, owner: owner)
    }
    public func entry(_ id: String, caller: ControlCaller, owner: ControlOwner) -> ScopedApprovalEntry? {
        prune(); guard let current = approvals[id], current.caller == caller, current.owner == owner else { return nil }; return current
    }
    public func deny(_ id: String) {
        guard var current = approvals[id], current.state == .pending else { return }
        current.state = .denied; current.decidedAt = now(); current.signed = nil; approvals[id] = current
    }
    /// The native path has rechecked identity and TCC and either authenticated the owner or checked their standing key.
    public func approve(_ id: String, signed: ScopedSignedApproval, legacyActive: Bool, standing: Bool = false) throws {
        prune()
        guard var current = approvals[id], current.state == .pending else { throw ControlError("approval-unknown") }
        guard !legacyActive && grant == nil && mutation == nil else { throw ControlError("scope-conflict") }
        let payload = signed.payload
        let caller = ScopeApprovalCaller(sessionId: current.caller.sessionId, lane: current.caller.lane, generation: current.caller.generation)
        let owner = ScopeApprovalOwner(pid: current.owner.pid, start: String(current.owner.start))
        guard payload.approvalId == id, payload.scope == current.scope, payload.caller == caller, payload.owner == owner,
              payload.expiresAt == current.expiresAt, payload.issuedAt <= now(), payload.expiresAt > now(),
              (try? ComputerUseScopeApproval.bytes(payload)) != nil, signed.publicKey.count == 65, !signed.signature.isEmpty else {
            throw ControlError.invalid
        }
        current.state = .approved; current.signed = signed; current.decidedAt = now()
        current.standingPublicKey = standing ? signed.publicKey : nil; approvals[id] = current
    }
    public func open(_ id: String, scope: ScopeApprovalScope, caller: ControlCaller, owner: ControlOwner,
                     legacyActive: Bool, occupancyId: String? = nil) throws -> ScopedGrantEntry {
        prune()
        guard var entry = approvals[id], entry.state == .approved, entry.caller == caller, entry.owner == owner else {
            throw ControlError("approval-unknown")
        }
        guard entry.scope == scope else { throw ControlError("target-changed") }
        guard !legacyActive && grant == nil && mutation == nil else { throw ControlError("scope-conflict") }
        if case .application(let app) = scope,
           let held = applicationOccupancies.values.first(where: {
               $0.application.bundleId.caseInsensitiveCompare(app.bundleId) == .orderedSame
           }) {
            guard held.application == app, held.owner == owner, held.id == occupancyId else {
                throw ControlError.refuse("application-occupied")
            }
            guard !held.person else { throw ControlError.refuse("person-has-control") }
        } else if case .desktop = scope, !applicationOccupancies.isEmpty {
            throw ControlError.refuse("application-occupied")
        }
        let id = newId()
        guard ComputerUseApproval.lowerHexString(id, length: 32) else { throw ControlError.invalid }
        var bound = ScopedGrantEntry(id: id, approvalId: entry.approvalId, scope: entry.scope, caller: caller,
                                     owner: owner, label: entry.label, expiresAt: now() + ControlLimits.scopeGrantMs,
                                     standingPublicKey: entry.standingPublicKey)
        bound.lastUsedAt = now()
        grant = bound; entry.state = .consumed; entry.signed = nil; entry.decidedAt = now(); approvals[entry.approvalId] = entry
        return bound
    }
    /// Dispatch checks use strict access, including checks after an asynchronous step.
    public func access(_ id: String, caller: ControlCaller, owner: ControlOwner,
                       allowHalted: Bool = false) throws -> ScopedGrantEntry {
        prune()
        guard var current = grant, current.id == id, current.caller == caller, current.owner == owner else { throw ControlError("grant-unknown") }
        guard allowHalted || !current.halted else { throw ControlError("worker-halted") }
        guard allowHalted || !current.person else { throw ControlError.refuse("person-has-control") }
        // In place and on the copy, so a caller that writes its copy back keeps it. Only the scalar changes: the spent set
        // is never copied for this.
        let used = now()
        grant?.lastUsedAt = used; current.lastUsedAt = used
        return current
    }
    /// The open grant as a ready update sees it (ControlBundleUpdate.restartMayEnd), or nil when none is open.
    /// `standingActive`: the allowance is on and not paused now; `nativeBusy`: a secret or protected window of the
    /// service is up or being prepared. Only a grant whose standing key is still current counts as the allowance's own:
    /// `fenceStanding` halts any other.
    public func updateHold(standingActive: Bool, nativeBusy: Bool) -> ControlBundleUpdate.GrantHold? {
        guard let current = grant else { return nil }
        let used = Double(now() - current.lastUsedAt) / 1000
        return ControlBundleUpdate.GrantHold(byStanding: standingActive && current.standingPublicKey != nil,
            remote: current.caller.lane == "remote", person: current.person || finishingHandoff, halted: current.halted,
            busy: nativeBusy || mutation != nil || secretWait != nil || protectedWait != nil,
            secondsSinceUse: used >= 0 ? used : -.infinity)
    }
    /// Immediately close the dispatch gate. The current action may only finish releasing input it already posted.
    @discardableResult public func handToPerson() -> Bool {
        guard var current = grant, !current.halted, !current.person else { return false }
        current.person = true; current.snapshotId = nil; grant = current; return true
    }
    /// The person's 「AI에게 넘기기」 on the control bar, after the bar checked the click. The agent starts from a new
    /// observation; a halted grant never comes back this way.
    public func handToAgent() throws {
        prune()
        guard var current = grant, !current.halted else { throw ControlError("grant-unknown") }
        guard current.person, mutation == nil else { throw ControlError.refuse("process-busy") }
        // The agent is about to go on: a ready update counts its idle time from here (ControlBundleUpdate.restartMayEnd).
        current.person = false; current.snapshotId = nil; current.lastUsedAt = now(); grant = current
    }
    public func recordObservation(_ id: String, caller: ControlCaller, owner: ControlOwner, snapshotId: String) throws {
        var current = try access(id, caller: caller, owner: owner)
        guard mutation == nil, ControlRequest.token(snapshotId, ControlLimits.snapshotBytes) != nil else { throw ControlError.refuse("process-busy") }
        current.snapshotId = snapshotId; current.snapshotAt = now(); grant = current
    }
    /// Creates an unknown receipt before native dispatch. A consumed observation or request ID is never replayed.
    public func beginMutation(_ id: String, caller: ControlCaller, owner: ControlOwner, requestId: String,
                              snapshotId: String) throws -> ScopedMutationTicket {
        let observed: Bool
        do { // The copy ends here, so the in-place changes below never copy the spent set of a long grant.
            let current = try access(id, caller: caller, owner: owner)
            guard ControlRequest.requestId(requestId) != nil, !current.spent.contains(requestId) else { throw ControlError.refuse("duplicate-request") }
            guard current.spent.count < ControlLimits.scopeActionsPerGrant else { throw ControlError.refuse("receipt-limit") }
            guard mutation == nil else { throw ControlError.refuse("process-busy") }
            let elapsed = now() - current.snapshotAt
            observed = current.snapshotId == snapshotId && elapsed >= 0 && elapsed <= ControlLimits.observationMs
        }
        grant?.snapshotId = nil
        guard observed else { throw ControlError.refuse("stale-observation") }
        grant?.spent.insert(requestId)
        grant?.receipts[requestId] = Receipt(requestId: requestId, state: .unknown, reason: nil)
        grant?.receiptOrder.append(requestId)
        // Only a settled receipt is dropped: an unknown or takeover halts the grant, so it is always the newest.
        if (grant?.receiptOrder.count ?? 0) > ControlLimits.scopeReceiptsKept, let oldest = grant?.receiptOrder.removeFirst() {
            grant?.receipts[oldest] = nil
        }
        let ticket = ScopedMutationTicket(grantId: id, requestId: requestId); mutation = ticket; return ticket
    }
    public func finishMutation(_ ticket: ScopedMutationTicket, result: MutationResult, diagnosticReason: String? = nil,
                               guardSamples: ScopedGuardSamples? = nil) {
        guard mutation == ticket else { return }
        mutation = nil
        guard grant?.id == ticket.grantId else { return }
        // Metadata only: never return exception messages, paths or event contents.
        let diagnostic = diagnosticReason.flatMap { code in
            (1...60).contains(code.utf8.count) && code.utf8.allSatisfy { (97...122).contains($0) || $0 == 45 } ? code : nil
        }
        let state: ReceiptState, reason: String?
        var guardReason: String?
        switch result {
        case .confirmed: state = .confirmed; reason = nil
        // `reason` stays the generic refusal (for example guard-refused); the failing guard check rides beside it.
        case .refused(let code): state = .refused; reason = code; guardReason = diagnostic
        // A fully released sequence may be sent successfully without proving its UI effect. The consumed snapshot
        // still forces a fresh observation, and this exact request ID stays non-replayable.
        case .dispatchedUnverified: state = .dispatchedUnverified; reason = nil
        case .unknown: state = .unknown; reason = nil; grant?.halted = true
        case .humanTakeover: state = .humanTakeover; grant?.halted = true; reason = diagnostic
        }
        // Content-free by construction; it explains a receipt and never changes its state, halt or replay rule.
        grant?.receipts[ticket.requestId] = Receipt(requestId: ticket.requestId, state: state, reason: reason,
                                                    guardSamples: guardSamples, guardReason: guardReason)
    }
    /// Starts a secret entry: like `beginMutation` (a new request ID, the grant held by the agent, no other action running)
    /// but without an observation — the person, not the AI, supplies what goes in. The observation is consumed all the
    /// same, and the receipt reads `waiting` until `finishSecret`. A request ID is never asked twice: a repeat is read with
    /// `secretReceipt` and never shows the window again.
    public func beginSecret(_ id: String, caller: ControlCaller, owner: ControlOwner, requestId: String,
                            purpose: String) throws -> ScopedMutationTicket {
        do {
            let current = try access(id, caller: caller, owner: owner)
            guard ControlRequest.requestId(requestId) != nil, SecretEntryPurpose.valid(purpose) else { throw ControlError.invalid }
            guard !current.spent.contains(requestId) else { throw ControlError.refuse("duplicate-request") }
            guard current.spent.count < ControlLimits.scopeActionsPerGrant else { throw ControlError.refuse("receipt-limit") }
            guard mutation == nil, secretWait == nil, protectedWait == nil else { throw ControlError.refuse("process-busy") }
        }
        grant?.snapshotId = nil
        grant?.spent.insert(requestId)
        grant?.receipts[requestId] = Receipt(requestId: requestId, state: .unknown, reason: nil, secret: "waiting")
        grant?.receiptOrder.append(requestId)
        if (grant?.receiptOrder.count ?? 0) > ControlLimits.scopeReceiptsKept, let oldest = grant?.receiptOrder.removeFirst() {
            grant?.receipts[oldest] = nil
        }
        let ticket = ScopedMutationTicket(grantId: id, requestId: requestId)
        mutation = ticket
        secretWait = ScopedSecretWait(ticket: ticket, purpose: purpose, deadline: now() + SecretEntryLimits.waitMs)
        return ticket
    }
    /// Ends the waiting entry once. A late second end (the timer after the person's button) changes nothing.
    public func finishSecret(_ ticket: ScopedMutationTicket, outcome: SecretEntryOutcome) {
        guard mutation == ticket, secretWait?.ticket == ticket else { return }
        mutation = nil; secretWait = nil
        guard grant?.id == ticket.grantId else { return }
        grant?.receipts[ticket.requestId] = outcome.receipt(ticket.requestId)
        if outcome.halts { grant?.halted = true; grant?.snapshotId = nil }
    }
    /// The entry's receipt, read again by its request ID (also while the person holds the Mac or after a halt). Only a
    /// secret entry's receipt answers; any other request ID is `secret-unknown`, so a lost or foreign ID never opens a window.
    public func secretReceipt(_ id: String, caller: ControlCaller, owner: ControlOwner, requestId: String) throws -> Receipt {
        let current = try access(id, caller: caller, owner: owner, allowHalted: true)
        if let receipt = current.receipts[requestId] {
            guard receipt.secret != nil else { throw ControlError.refuse("secret-unknown") }
            return receipt
        }
        if current.spent.contains(requestId) { throw ControlError.refuse("receipt-evicted") }
        throw ControlError.refuse("secret-unknown")
    }
    /// Records the alert this grant just read (nothing pressed, no request ID spent). Only while no action, secret entry or
    /// approval window holds the slot; a new reading replaces the previous one.
    public func recordProtectedReading(_ id: String, caller: ControlCaller, owner: ControlOwner, dialogId: String,
                                       buttons: [String]) throws {
        _ = try access(id, caller: caller, owner: owner)
        guard ProtectedApprovalDigest.valid(dialogId), ProtectedApprovalLimits.buttons.contains(buttons.count),
              buttons.allSatisfy(ProtectedDialogClassifier.validButton) else { throw ControlError.invalid }
        guard mutation == nil, secretWait == nil, protectedWait == nil else { throw ControlError.refuse("process-busy") }
        grant?.snapshotId = nil
        protectedReading = ScopedProtectedReading(grantId: id, dialogId: dialogId, buttons: buttons, at: now())
    }
    /// Starts a press request: a new request ID, the grant held by the agent, the slot free, and this grant's own reading of
    /// exactly that alert (five minutes, used once) with that button among its buttons. The receipt reads `waiting` until
    /// `finishProtected`. A request ID is never asked twice: a repeat is read with `protectedReceipt`.
    public func beginProtected(_ id: String, caller: ControlCaller, owner: ControlOwner, requestId: String,
                               dialogId: String, button: String) throws -> ScopedMutationTicket {
        do {
            let current = try access(id, caller: caller, owner: owner)
            guard ControlRequest.requestId(requestId) != nil, ProtectedApprovalDigest.valid(dialogId),
                  ProtectedDialogClassifier.validButton(button) else { throw ControlError.invalid }
            guard !current.spent.contains(requestId) else { throw ControlError.refuse("duplicate-request") }
            guard current.spent.count < ControlLimits.scopeActionsPerGrant else { throw ControlError.refuse("receipt-limit") }
            guard mutation == nil, secretWait == nil, protectedWait == nil else { throw ControlError.refuse("process-busy") }
            guard let reading = protectedReading, reading.grantId == id, reading.dialogId == dialogId,
                  now() - reading.at >= 0, now() - reading.at <= ProtectedApprovalLimits.readingMs else {
                throw ControlError.refuse(ProtectedApprovalRefusal.dialogChanged.rawValue)
            }
            guard reading.buttons.contains(button) else { throw ControlError.refuse(ProtectedApprovalRefusal.unknownButton.rawValue) }
        }
        protectedReading = nil
        grant?.snapshotId = nil
        grant?.spent.insert(requestId)
        grant?.receipts[requestId] = Receipt(requestId: requestId, state: .unknown, reason: nil, approval: "waiting")
        grant?.receiptOrder.append(requestId)
        if (grant?.receiptOrder.count ?? 0) > ControlLimits.scopeReceiptsKept, let oldest = grant?.receiptOrder.removeFirst() {
            grant?.receipts[oldest] = nil
        }
        let ticket = ScopedMutationTicket(grantId: id, requestId: requestId)
        mutation = ticket
        protectedWait = ScopedProtectedWait(ticket: ticket, dialogId: dialogId, button: button,
                                            deadline: now() + ProtectedApprovalLimits.waitMs)
        return ticket
    }
    /// Ends the waiting request once. A late second end changes nothing.
    public func finishProtected(_ ticket: ScopedMutationTicket, outcome: ProtectedApprovalOutcome) {
        guard mutation == ticket, protectedWait?.ticket == ticket else { return }
        mutation = nil; protectedWait = nil
        guard grant?.id == ticket.grantId else { return }
        grant?.receipts[ticket.requestId] = outcome.receipt(ticket.requestId)
        if outcome.halts { grant?.halted = true; grant?.snapshotId = nil }
    }
    /// The press request's receipt, read again by its request ID (also while the person holds the Mac or after a halt).
    /// Only a press request's receipt answers; any other ID is `approval-unknown`, so a lost or foreign ID never shows a window.
    public func protectedReceipt(_ id: String, caller: ControlCaller, owner: ControlOwner, requestId: String) throws -> Receipt {
        let current = try access(id, caller: caller, owner: owner, allowHalted: true)
        if let receipt = current.receipts[requestId] {
            guard receipt.approval != nil else { throw ControlError.refuse("approval-unknown") }
            return receipt
        }
        if current.spent.contains(requestId) { throw ControlError.refuse("receipt-evicted") }
        throw ControlError.refuse("approval-unknown")
    }
    /// A spent ID whose full receipt was dropped answers `receipt-evicted`, never absent: it was settled and is never resent.
    public func receipt(_ id: String, caller: ControlCaller, owner: ControlOwner, requestId: String) throws -> Receipt? {
        let current = try access(id, caller: caller, owner: owner, allowHalted: true)
        if let receipt = current.receipts[requestId] { return receipt }
        if current.spent.contains(requestId) { throw ControlError.refuse("receipt-evicted") }
        return nil
    }
    public func stop() {
        for (id, var entry) in approvals where [.pending, .approved].contains(entry.state) {
            entry.state = .cancelled; entry.signed = nil; entry.decidedAt = now(); approvals[id] = entry
        }
        if var current = grant { current.halted = true; current.snapshotId = nil; grant = current }
        applicationOccupancies.removeAll()
    }
    /// A pause, missing key or replaced key retires its own approvals and grants. Keep receipts for the halted grant.
    public var hasStandingAuthority: Bool {
        (grant.map { !$0.halted && $0.standingPublicKey != nil } ?? false)
            || approvals.values.contains { $0.state == .approved && $0.standingPublicKey != nil }
            || applicationOccupancies.values.contains { $0.standingPublicKey != nil }
    }
    public func fenceStanding(currentPublicKey: Data?) {
        for (id, var entry) in approvals where entry.state == .approved {
            guard let key = entry.standingPublicKey, key != currentPublicKey else { continue }
            entry.state = .cancelled; entry.signed = nil; entry.decidedAt = now(); approvals[id] = entry
        }
        if var current = grant, let key = current.standingPublicKey, key != currentPublicKey {
            current.halted = true; current.snapshotId = nil; grant = current
        }
        applicationOccupancies = applicationOccupancies.filter {
            $0.value.standingPublicKey == nil || $0.value.standingPublicKey == currentPublicKey
        }
    }
    public func retireApplicationGrant(_ id: String, caller: ControlCaller, owner: ControlOwner,
                                       occupancyId: String) throws -> (revoked: Bool, person: Bool, occupied: Bool) {
        prune()
        guard let current = grant else { return (false, false, false) }
        guard current.id == id, current.caller == caller, current.owner == owner else {
            throw ControlError("grant-unknown")
        }
        grant = nil
        guard case .application(let app) = current.scope, applicationAlive(app), mutation == nil,
              !current.halted || current.person else { return (true, current.person, false) }
        let existing = applicationOccupancies[occupancyId]
        guard existing == nil || existing?.owner == owner && existing?.application == app,
              !applicationOccupancies.values.contains(where: {
                  $0.id != occupancyId && $0.application.bundleId.caseInsensitiveCompare(app.bundleId) == .orderedSame
              }),
              applicationOccupancies.count < ControlLimits.scopeApplicationOccupancies || existing != nil else { return (true, current.person, false) }
        let person = current.person || existing?.person == true
        applicationOccupancies[occupancyId] = ScopedApplicationOccupancy(
            id: occupancyId, application: app, owner: owner, label: current.label,
            standingPublicKey: current.standingPublicKey, person: person)
        return (true, person, !person)
    }
    @discardableResult public func takeBackApplication(_ id: String) -> Bool {
        prune()
        guard var held = applicationOccupancies[id], !held.person else { return false }
        guard grant.map({ $0.scope != .application(held.application) }) ?? true else { return false }
        held.person = true
        applicationOccupancies[id] = held
        return true
    }
    public func releaseApplication(_ id: String, owner: ControlOwner, takeBack: Bool) {
        guard applicationOccupancies[id]?.owner == owner else { return }
        if takeBack { takeBackApplication(id) } else { applicationOccupancies.removeValue(forKey: id) }
    }
    @discardableResult public func revoke(_ id: String, caller: ControlCaller, owner: ControlOwner) throws -> Bool {
        prune(); guard let current = grant else { return false }
        guard current.id == id, current.caller == caller, current.owner == owner else { throw ControlError("grant-unknown") }
        grant = nil; return true
    }
    public func end(owner: ControlOwner, sessionId: String? = nil) {
        for (id, entry) in approvals where entry.owner == owner && (sessionId == nil || entry.caller.sessionId == sessionId!) && [.pending, .approved].contains(entry.state) {
            var current = entry; current.state = .cancelled; current.signed = nil; current.decidedAt = now(); approvals[id] = current
        }
        if let current = grant, current.owner == owner, sessionId == nil || current.caller.sessionId == sessionId { grant = nil }
        if sessionId == nil { applicationOccupancies = applicationOccupancies.filter { $0.value.owner != owner } }
    }
}
