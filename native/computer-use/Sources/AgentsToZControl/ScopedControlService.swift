import AppKit
import ComputerUseApproval
import ComputerUseControlCore
import ComputerUseEngine
import Foundation
import LocalAuthentication
import Observation
import OSLog

@MainActor enum ScopedControlShared { static let service = ScopedControlService() }
enum ScopedControlLog {
    static let approval = Logger(subsystem: "com.intenet.agentstozbycs.control", category: "scope-approval")
    static let bar = Logger(subsystem: "com.intenet.agentstozbycs.control", category: "control-bar")
    /// Codes and results only: never the purpose, the target's title or anything the person typed.
    static let secret = Logger(subsystem: "com.intenet.agentstozbycs.control", category: "secret-entry")
    /// Codes and results only: never the alert's text or picture.
    static let protected = Logger(subsystem: "com.intenet.agentstozbycs.control", category: "protected-approval")
}

/// Scoped requests are separate from window grants. This class cannot approve from an XPC call: only the native
/// review panel calls approve, which always requires the person's device-owner authentication and enclave signature.
@MainActor @Observable
final class ScopedControlService {
    @ObservationIgnored let state = ScopeControlState(now: nowMs)
    @ObservationIgnored private var session: ScopedNativeSession?
    /// The person's secret entry window while it waits (SecretEntryPanel), and whether its value is being typed now.
    @ObservationIgnored private var secretPanel: SecretEntryPanel?
    @ObservationIgnored private var secretTyping = false
    /// The person's protected approval window while it waits (ProtectedApprovalPanel), whether it is being prepared (the
    /// alert read again and pictured) and whether its one press is running now.
    @ObservationIgnored private var protectedPanel: ProtectedApprovalPanel?
    @ObservationIgnored private var protectedOpening = false
    @ObservationIgnored private var protectedPressing = false
    @ObservationIgnored private let authentication = ApprovalAuthentication()
    private(set) var pending: [ScopedApprovalEntry] = []
    private(set) var grant: ScopedGrantEntry?
    var applicationOccupancies: [String: ScopedApplicationOccupancy] { state.applicationOccupancies }
    private(set) var approving: String?
    private(set) var problem: String?
    /// The last action that reached the target, for the control bar only (never sent anywhere).
    private(set) var lastAction: (operation: String, at: Date, target: ScopedNativeSession.ActionTarget?)?
    private(set) var activeActionTarget: ScopedNativeSession.ActionTarget?
    /// The app the host's own Hands reading named (`mark` on observe), for the control bar's outline only.
    private(set) var marked: (target: ScopedNativeSession.ActionTarget, at: Date)?
    /// What the outline shows between actions: the newer of the last action's window and the app Hands last read.
    var shownTarget: (target: ScopedNativeSession.ActionTarget, at: Date)? {
        let last = lastAction.flatMap { action in action.target.map { (target: $0, at: action.at) } }
        guard let marked else { return last }
        guard let last else { return marked }
        return marked.at > last.at ? marked : last
    }
    var finishingHandoff: Bool { state.finishingHandoff }
    @ObservationIgnored var updateOccupancyPresentation: () -> Void = {}
    /// The person's standing allowance (상시 허용), read from its Secure Enclave key; nil when off.
    private(set) var standing: StandingAllowance?
    @ObservationIgnored private var standingOffUnconfirmed = false
    @ObservationIgnored private var standingRestrictionData: Data?
    private(set) var enablingStanding = false
    @ObservationIgnored private var standingChange = 0
    /// The person's 「중단」 while the allowance is on (2026-11-14, D3): nothing is approved by the allowance until it ends.
    /// Kept in Control's keychain group, so restarting Control does not end it early.
    private(set) var pause: StandingPause?
    static let standingKeyTag = ControlKeychainQuery.standingKeyTag

    init() { syncStandingAuthorization() }
    /// The pause still running, or nil. Seconds left for the bar and the menu.
    var activePause: StandingPause? { pause.flatMap { $0.active(now: nowMs()) ? $0 : nil } }
    var pauseSecondsLeft: Int? { activePause?.secondsLeft(now: nowMs()) }
    /// The open grant as a ready update sees it (ControlApp's `activity`, after this tick's `refresh`, which fenced a grant
    /// whose standing key is gone, replaced or paused). Any secret or protected window counts as busy.
    var updateHold: ControlBundleUpdate.GrantHold? {
        state.updateHold(standingActive: standing != nil && activePause == nil,
                         nativeBusy: secretPanel != nil || secretTyping || protectedPanel != nil || protectedOpening || protectedPressing)
    }
    /// Settings and the LaunchAgent can be separate processes. The on-disk allowance and pause decide whether a
    /// standing approval may be signed, opened or used, including after an async capture or input guard.
    @discardableResult private func syncStandingAuthorization() -> (key: SecKey, publicKey: Data)? {
        var current: StandingAllowance?, currentPause: StandingPause?
        var key: (key: SecKey, publicKey: Data)?
        defer {
            if standing != current { standing = current }
            if pause != currentPause { pause = currentPause }
            state.fenceStanding(currentPublicKey: key?.publicKey)
        }
        let data: Data?
        do { data = try ComputerUseApproval.readStandingPause() } catch { data = Data() }
        standingRestrictionData = data
        let restriction = StandingRestriction.stored(data, now: nowMs())
        guard !standingOffUnconfirmed, restriction != .disabled,
              let found = try? ComputerUseApproval.standingKey(tag: Self.standingKeyTag),
              let allowance = StandingAllowance.parse(found.label),
              let publicKey = try? ComputerUseApproval.publicPoint(of: found.key) else { return nil }
        current = allowance
        if case .paused(let pause) = restriction { currentPause = pause }
        guard restriction == .none else { return nil }
        key = (found.key, publicKey)
        return key
    }
    func standingForReception() -> Bool { syncStandingAuthorization() != nil }

    func refresh() {
        if state.hasStandingAuthority { syncStandingAuthorization() }
        if let pause, !pause.active(now: nowMs()) {
            self.pause = nil; ScopedControlLog.approval.notice("standing allowance pause ended")
        }
        state.prune()
        settleSecretWait()
        settleProtectedWait()
        if let id = authentication.approvalId {
            authentication.cancelUnlessPending(state.approvals[id]?.state == .pending, now: nowMs())
        }
        if state.grant == nil || state.grant?.halted == true { session?.stop(); session = nil }
        let ownershipChanged = grant?.id != state.grant?.id || grant?.person != state.grant?.person
            || grant?.halted != state.grant?.halted
        pending = state.pending; grant = state.grant
        if grant?.person == true && !finishingHandoff { lastAction = nil; marked = nil }
        if ownershipChanged { updateOccupancyPresentation() }
    }

    /// A v2 request reaches this only after strict channel/shape decoding on the signed main-app XPC connection.
    /// No XPC operation can invoke the native approval UI's `approve` method.
    func handle(_ request: ScopeControlRequest, owner: ControlOwner) async -> Data {
        defer { refresh() }
        guard ProcessGeneration.alive(owner) else { state.end(owner: owner); session?.stop(); session = nil; return ControlResponse.failure(.refuse("owner-unavailable")) }
        do { return try await run(request, owner: owner) }
        catch let error as ControlError { return ControlResponse.failure(error, halted: state.grant?.halted ?? false) }
        catch { return ControlResponse.failure(ControlError("native-operation-unconfirmed", notDispatched: true), halted: state.grant?.halted ?? false) }
    }

    private func run(_ request: ScopeControlRequest, owner: ControlOwner) async throws -> Data {
        let body = request.body
        if let caller = request.caller, caller.lane == "remote",
           !["scope-receipt", "scope-revoke"].contains(request.operation),
           !CommunityReceiveService.shared.allows(sessionID: caller.sessionId, owner: owner) { throw ControlError.refuse("remote-receive-not-authorized") }
        switch request.operation {
        case "scope-status":
            syncStandingAuthorization()
            state.prune()
            let screenRecording = CGPreflightScreenCaptureAccess()
            // This process keeps its launch-time answer: watch for the person's switch and start again when it is on.
            if !screenRecording { ControlShared.service.watchScreenRecording() }
            return ControlResponse.success(["scopeProtocolVersion": 2,
                "operations": Array(ScopeControlRequest.agentOperations.union(ScopeControlRequest.managementOperations)).sorted(),
                "accessibility": ComputerUseEngine.accessibilityTrusted,
                "screenRecording": screenRecording, "secureInput": ComputerUseEngine.secureInput,
                // Who holds the open grant (the control bar): the host shows it and waits instead of halting.
                "control": state.grant.map { $0.halted ? "halted" : $0.person ? "person" : "agent" } as Any? ?? NSNull(),
                "applicationOccupancies": state.applicationOccupancies.values.filter { $0.owner == owner }
                    .map { ["id": $0.id, "person": $0.person] },
                "standing": standing?.json as Any? ?? NSNull(),
                // 2026-11-14: what the allowance approves by itself, and the person's 「중단」 deadline while it runs.
                // Absent from an older Control, which the main app reads as the whole Mac only and never paused.
                "standingScopes": standing?.scopeKinds ?? [],
                "standingPausedUntil": activePause?.until as Any? ?? NSNull(),
                "owner": ["pid": owner.pid, "start": String(owner.start)]])
        case "scope-catalog": return ControlResponse.success(["applications": ScopedApplicationCatalog.list()])
        case "scope-request-approval":
            guard let id = body["approvalId"] as? String, let scope = request.parsedScope, let caller = request.caller,
                  let label = body["label"] as? String, let expires = (body["expiresAt"] as? NSNumber)?.int64Value else { throw ControlError.invalid }
            if case .application(let app) = scope, (try? ScopedApplicationCatalog.identity(pid: app.pid)) != app { throw ControlError.refuse("target-changed") }
            try state.submit(approvalId: id, scope: scope, caller: caller, label: label, expiresAt: expires, owner: owner)
            approveByStanding(id)
            return ControlResponse.success(["state": (state.approvals[id]?.state ?? .pending).rawValue])
        case "scope-approval-status":
            guard let id = body["approvalId"] as? String, let caller = request.caller else { throw ControlError.invalid }
            if state.approvals[id]?.standingPublicKey != nil { syncStandingAuthorization() }
            // A request the allowance could not approve yet (another grant was still open) is tried again here.
            if state.entry(id, caller: caller, owner: owner)?.state == .pending { approveByStanding(id) }
            guard let entry = state.entry(id, caller: caller, owner: owner) else { return ControlResponse.success(["state": "unknown"]) }
            var response: [String: Any] = ["state": entry.state.rawValue]
            if entry.state == .approved, let signed = entry.signed, let json = signed.json {
                response["approval"] = json; response["helperPublicKey"] = signed.publicKey.base64EncodedString()
            }
            return ControlResponse.success(response)
        case "scope-open-grant":
            guard let id = body["approvalId"] as? String, let scope = request.parsedScope, let caller = request.caller else { throw ControlError.invalid }
            if state.approvals[id]?.standingPublicKey != nil { syncStandingAuthorization() }
            try ScopedOSGuard.requireConsentEnvironment()
            if case .application(let app) = scope, try ScopedApplicationCatalog.identity(pid: app.pid) != app { throw ControlError.refuse("target-changed") }
            let bound = try state.open(id, scope: scope, caller: caller, owner: owner,
                                       legacyActive: !ControlShared.service.state.grants.isEmpty,
                                       occupancyId: body["occupancyId"] as? String)
            lastAction = nil; marked = nil
            session = ScopedNativeSession(scope: scope, validateGrant: { [weak self] in
                guard let self else { throw ControlError.refuse("worker-halted") }
                if caller.lane == "remote", !CommunityReceiveService.shared.allows(sessionID: caller.sessionId, owner: owner) { throw ControlError.refuse("remote-receive-not-authorized") }
                if bound.standingPublicKey != nil { self.syncStandingAuthorization() }
                _ = try self.state.access(bound.id, caller: caller, owner: owner)
            }, presentTarget: { [weak self] target in
                guard let self else { return }
                self.activeActionTarget = target
                self.updateOccupancyPresentation()
            })
            return ControlResponse.success(["bound": true, "grant": bound.id, "expiresAt": bound.expiresAt,
                "scopeProtocolVersion": 2, "operations": Array(ScopeControlRequest.agentOperations.union(ScopeControlRequest.managementOperations)).sorted(),
                "elementFeatures": ScopeControlRequest.elementFeatures,
                "scope": try JSONSerialization.jsonObject(with: JSONEncoder().encode(scope)), "permissions": ComputerUseScopeApproval.permissions])
        case "scope-observe":
            guard let grant = body["grant"] as? String, let caller = request.caller else { throw ControlError.invalid }
            _ = try state.access(grant, caller: caller, owner: owner)
            guard let session else { throw ControlError.refuse("worker-halted") }
            let result = try await session.observe(elements: body["elements"] as? Bool == true, bundleId: body["bundleId"] as? String,
                                                     find: body["find"] as? String, waitMs: (body["waitMs"] as? NSNumber)?.intValue,
                                                     gone: body["gone"] as? Bool == true, windows: body["windows"] as? Bool == true,
                                                     claudeCode: body["claudeCode"] as? Bool == true, windowOnly: body["windowOnly"] as? Bool == true,
                                                     pageContext: body["pageContext"] as? Bool == true)
            guard let snapshot = result["snapshotId"] as? String else { throw ControlError.refuse("observation-discarded") }
            try state.recordObservation(grant, caller: caller, owner: owner, snapshotId: snapshot)
            // The host's own Hands reading (never an AI's observe): the app it read is the window the AI works in now.
            if body["mark"] as? Bool == true, let target = session.readTarget, state.grant?.id == grant, state.grant?.person == false {
                marked = (target, Date())
                updateOccupancyPresentation()
            }
            return ControlResponse.success(result)
        case "scope-capture":
            guard let grant = body["grant"] as? String, let caller = request.caller,
                  let snapshot = body["snapshotId"] as? String, let display = body["displayId"] as? String else { throw ControlError.invalid }
            _ = try state.access(grant, caller: caller, owner: owner)
            guard let session else { throw ControlError.refuse("worker-halted") }
            let result = try await session.capture(snapshotId: snapshot, displayId: display, maxBytes: (body["maxBytes"] as? NSNumber)?.intValue)
            _ = try state.access(grant, caller: caller, owner: owner)
            return ControlResponse.success(result)
        case "scope-click", "scope-type-text", "scope-key", "scope-scroll", "scope-drag", "scope-focus-app", "scope-act":
            guard let grant = body["grant"] as? String, let caller = request.caller,
                  let requestID = body["requestId"] as? String, let snapshot = body["snapshotId"] as? String else { throw ControlError.invalid }
            guard let session else { throw ControlError.refuse("worker-halted") }
            let ticket = try state.beginMutation(grant, caller: caller, owner: owner, requestId: requestID, snapshotId: snapshot)
            defer {
                activeActionTarget = nil
                refresh()
                updateOccupancyPresentation()
            }
            var outcome: MutationResult
            do { outcome = try await session.act(operation: request.operation, body: body) }
            catch let error as ControlError where error.notDispatched { outcome = .refused(error.code) }
            catch { outcome = .unknown }
            if case .refused = outcome, state.grant?.id == grant, state.grant?.person == true {
                outcome = .refused("person-has-control")
            }
            state.finishMutation(ticket, result: outcome, diagnosticReason: session.actionFailureCode,
                                 guardSamples: session.actionGuardSamples)
            if (outcome == .confirmed || outcome == .dispatchedUnverified), state.grant?.person == false {
                lastAction = (request.operation, Date(), session.actionTarget)
            }
            guard let receipt = try state.receipt(grant, caller: caller, owner: owner, requestId: requestID) else {
                throw ControlError("native-operation-unconfirmed")
            }
            return ControlResponse.success(["receipt": receipt.json], halted: state.grant?.halted ?? true)
        case "scope-request-secret":
            guard let grant = body["grant"] as? String, let caller = request.caller, let requestID = body["requestId"] as? String,
                  let purpose = body["purpose"] as? String, let targetPid = (body["targetPid"] as? NSNumber)?.int32Value,
                  let targetStart = body["targetProcessStart"] as? String else { throw ControlError.invalid }
            // Another Mac's AI never opens this window: the person it asks is not at this Mac (phase 2 is the remote window).
            guard caller.lane != "remote" else { throw ControlError.refuse("remote-secret-unsupported") }
            // A request ID asks once. Sent again, it reads the same receipt and never shows the window again.
            if let receipt = try? state.secretReceipt(grant, caller: caller, owner: owner, requestId: requestID) {
                return ControlResponse.success(["receipt": receipt.json], halted: state.grant?.halted ?? true)
            }
            // Before the window nothing is shown or typed, so whatever stops the request here (a grant Control no longer
            // has, a halted session, the standing allowance paused or removed) is a refusal, never an unknown outcome.
            let ticket: ScopedMutationTicket
            do {
                guard let session else { throw ControlError.refuse("worker-halted") }
                // The admission every operation gets (the standing allowance's state, the app scope's identity).
                try session.validateForSecret()
                ticket = try state.beginSecret(grant, caller: caller, owner: owner, requestId: requestID, purpose: purpose)
            } catch let error as ControlError { throw ControlError.refuse(error.code) }
            openSecret(ticket, purpose: purpose, targetPid: targetPid, targetStart: targetStart)
            // `waiting` while the window is up (the AI polls scope-secret-status), or the refusal that kept it closed.
            let receipt = try state.secretReceipt(grant, caller: caller, owner: owner, requestId: requestID)
            return ControlResponse.success(["receipt": receipt.json], halted: state.grant?.halted ?? true)
        case "scope-secret-status":
            guard let grant = body["grant"] as? String, let caller = request.caller, let requestID = body["requestId"] as? String else {
                throw ControlError.invalid
            }
            let receipt = try state.secretReceipt(grant, caller: caller, owner: owner, requestId: requestID)
            return ControlResponse.success(["receipt": receipt.json], halted: state.grant?.halted ?? true)
        case "scope-protected-inspect":
            guard let grant = body["grant"] as? String, let caller = request.caller,
                  let hosts = body["hostBundles"] as? [String] else { throw ControlError.invalid }
            // The person who would approve is at this Mac: another Mac's AI never reads or presses a prompt here.
            guard caller.lane != "remote" else { throw ControlError.refuse("remote-protected-unsupported") }
            _ = try state.access(grant, caller: caller, owner: owner)
            guard let session else { throw ControlError.refuse("worker-halted") }
            try session.validateForSecret()
            guard protectedPanel == nil, !protectedOpening, !protectedPressing else { throw ControlError.refuse("process-busy") }
            // Reads and pictures the one alert; presses nothing and spends no request ID.
            let found = try ScopedConsentDialog.read(hostBundles: hosts)
            let picture = await ScopedConsentDialog.image(of: found)
            try state.recordProtectedReading(grant, caller: caller, owner: owner, dialogId: found.dialogId, buttons: found.dialog.buttons)
            var dialog = found.dialog.json
            dialog["dialogId"] = found.dialogId
            var reply: [String: Any] = ["dialog": dialog]
            if let image = picture.payload { reply["image"] = image } else { reply["imageUnavailable"] = picture.unavailable ?? "capture-failed" }
            ScopedControlLog.protected.notice("consent alert read (image: \(picture.payload != nil, privacy: .public))")
            return ControlResponse.success(reply)
        case "scope-protected-press":
            guard let grant = body["grant"] as? String, let caller = request.caller, let requestID = body["requestId"] as? String,
                  let dialogId = body["dialogId"] as? String, let button = body["button"] as? String,
                  let hosts = body["hostBundles"] as? [String] else { throw ControlError.invalid }
            guard caller.lane != "remote" else { throw ControlError.refuse("remote-protected-unsupported") }
            // A request ID asks once. Sent again, it reads the same receipt and never shows the window again.
            if let receipt = try? state.protectedReceipt(grant, caller: caller, owner: owner, requestId: requestID) {
                return ControlResponse.success(["receipt": receipt.json], halted: state.grant?.halted ?? true)
            }
            // Before the window nothing is shown or pressed, so whatever stops the request here is a refusal.
            let ticket: ScopedMutationTicket
            do {
                guard let session else { throw ControlError.refuse("worker-halted") }
                try session.validateForSecret()
                guard protectedPanel == nil, !protectedOpening, !protectedPressing else { throw ControlError.refuse("process-busy") }
                ticket = try state.beginProtected(grant, caller: caller, owner: owner, requestId: requestID, dialogId: dialogId, button: button)
            } catch let error as ControlError { throw ControlError.refuse(error.code) }
            await openProtected(ticket, dialogId: dialogId, button: button, hosts: hosts)
            // `waiting` while the window is up (the AI polls scope-protected-status), or the refusal that kept it closed.
            let receipt = try state.protectedReceipt(grant, caller: caller, owner: owner, requestId: requestID)
            return ControlResponse.success(["receipt": receipt.json], halted: state.grant?.halted ?? true)
        case "scope-protected-status":
            guard let grant = body["grant"] as? String, let caller = request.caller, let requestID = body["requestId"] as? String else {
                throw ControlError.invalid
            }
            let receipt = try state.protectedReceipt(grant, caller: caller, owner: owner, requestId: requestID)
            return ControlResponse.success(["receipt": receipt.json], halted: state.grant?.halted ?? true)
        case "scope-receipt":
            guard let grant = body["grant"] as? String, let caller = request.caller, let id = body["requestId"] as? String,
                  let receipt = try state.receipt(grant, caller: caller, owner: owner, requestId: id) else { throw ControlError.refuse("receipt-unknown") }
            return ControlResponse.success(["receipt": receipt.json], halted: state.grant?.halted ?? true)
        case "scope-revoke":
            guard let grant = body["grant"] as? String, let caller = request.caller else { throw ControlError.invalid }
            if let occupancyId = body["occupancyId"] as? String,
               let current = state.grant, case .application(let app) = current.scope,
               (try? ScopedApplicationCatalog.identity(pid: app.pid)) == app {
                let retired = try state.retireApplicationGrant(grant, caller: caller, owner: owner, occupancyId: occupancyId)
                if retired.revoked { session?.stop(); session = nil }
                return ControlResponse.success(["revoked": retired.revoked, "personHadControl": retired.person,
                                                "applicationOccupied": retired.occupied], halted: true)
            }
            let personHadControl = state.grant?.person == true
            let revoked = try state.revoke(grant, caller: caller, owner: owner)
            if revoked { session?.stop(); session = nil }
            return ControlResponse.success(["revoked": revoked, "personHadControl": revoked && personHadControl], halted: true)
        case "scope-release-application":
            guard let id = body["occupancyId"] as? String, let takeBack = body["takeBack"] as? Bool else {
                throw ControlError.invalid
            }
            state.releaseApplication(id, owner: owner, takeBack: takeBack)
            return ControlResponse.success([:])
        case "scope-revoke-session":
            guard let sessionID = body["sessionId"] as? String else { throw ControlError.invalid }
            end(owner: owner, sessionId: sessionID); return ControlResponse.success(["revoked": true])
        case "scope-disconnect-owner":
            end(owner: owner); return ControlResponse.success(["revoked": true])
        case "scope-standing-off":
            guard disableStanding() else { throw ControlError.refuse("standing-key-removal-failed") }
            return ControlResponse.success(["standing": NSNull()])
        default: throw ControlError.invalid
        }
    }
    // MARK: The person's secret entry window (SecretEntry.swift, phase 1: this Mac only)

    /// Pins the target the AI observed (`targetPid`/`targetStart`, its observation's front app) and shows the window; a
    /// target that cannot be pinned settles the entry as that refusal at once.
    private func openSecret(_ ticket: ScopedMutationTicket, purpose: String, targetPid: Int32, targetStart: String) {
        guard let grant = state.grant else { state.finishSecret(ticket, outcome: .refused(.humanTookOver)); return }
        let entry: ScopedSecretEntry
        do { entry = try ScopedSecretEntry.pin(scope: grant.scope, observedPid: targetPid, observedStart: targetStart, owner: grant.owner.pid) }
        catch {
            let code = (error as? ControlError)?.code ?? "unknown"
            ScopedControlLog.secret.notice("secret entry refused before the window: \(code, privacy: .public)")
            state.finishSecret(ticket, outcome: .refused(SecretEntryOutcome.refusal(code: code)))
            return
        }
        let keys = ScopedSecretEntry.keys()
        let panel = SecretEntryPanel(destination: entry.shown, purpose: purpose,
                                     icon: NSRunningApplication(processIdentifier: entry.identity.pid)?.icon, keys: keys) { [weak self] choice in
            self?.secretChosen(choice, ticket: ticket, entry: entry, keys: keys)
        }
        secretPanel = panel
        panel.show()
        ScopedControlLog.secret.notice("secret entry window shown")
    }
    /// The person's answer in the window. Every end settles the entry exactly once (`state.finishSecret`).
    private func secretChosen(_ choice: SecretEntryPanel.Choice, ticket: ScopedMutationTicket, entry: ScopedSecretEntry,
                              keys: SecretEntryKeys) {
        closeSecretPanel()
        guard state.secretWait?.ticket == ticket, !secretTyping else { return }
        switch choice {
        case .cancel:
            state.finishSecret(ticket, outcome: .cancelled)
            ScopedControlLog.secret.notice("secret entry ended: cancelled")
        case .direct:
            // 「직접 하기」: the person types it themselves and holds the Mac, as on the control bar.
            state.finishSecret(ticket, outcome: .refused(.humanTookOver))
            ScopedControlLog.secret.notice("secret entry ended: the person took over")
            handToPerson()
        case .enter(let value, let submit):
            secretTyping = true
            Task { @MainActor [weak self] in
                let outcome = await entry.type(value, submit: submit, keys: keys, grant: { self?.secretGrant(ticket) ?? .gone })
                guard let self else { return }
                self.secretTyping = false
                self.state.finishSecret(ticket, outcome: outcome)
                ScopedControlLog.secret.notice("secret entry ended: \(outcome.result, privacy: .public)")
                self.refresh()
                self.updateOccupancyPresentation()
            }
        }
        refresh()
    }
    /// Who holds the entry's grant now; read before every key while it is typed.
    private func secretGrant(_ ticket: ScopedMutationTicket) -> SecretEntryReading.Grant {
        guard let grant = state.grant, grant.id == ticket.grantId, nowMs() < grant.expiresAt,
              ProcessGeneration.alive(grant.owner) else { return .gone }
        return grant.halted ? .halted : grant.person ? .person : .live
    }
    /// Once a second and after every request: a waiting window ends when its five minutes are up, or when its grant ended,
    /// halted or went to the person (control bar, menu or the AI's revoke). Never while its value is being typed: the
    /// typing reads the same state before every key and ends itself.
    private func settleSecretWait() {
        guard let wait = state.secretWait, !secretTyping else { return }
        let reason: SecretEntryRefusal?
        switch secretGrant(wait.ticket) {
        case .gone, .halted, .person: reason = .humanTookOver
        case .live: reason = nowMs() >= wait.deadline ? .timeout : secretPanel == nil ? .noHumanSurface : nil
        }
        guard let reason else { return }
        closeSecretPanel()
        state.finishSecret(wait.ticket, outcome: .refused(reason))
        ScopedControlLog.secret.notice("secret entry ended: \(SecretEntryOutcome.refused(reason).result, privacy: .public)")
    }
    private func closeSecretPanel() { secretPanel?.close(); secretPanel = nil }

    // MARK: The person's protected approval window (ProtectedApproval.swift, this Mac only)

    /// Reads the alert again (it must still be exactly the one the AI read), pictures it and shows Control's window; an
    /// alert that changed settles the request as that refusal at once.
    private func openProtected(_ ticket: ScopedMutationTicket, dialogId: String, button: String, hosts: [String]) async {
        protectedOpening = true
        defer { protectedOpening = false }
        let found: ScopedConsentDialog.Found
        do { found = try ScopedConsentDialog.read(hostBundles: hosts) }
        catch {
            let code = (error as? ControlError)?.code ?? "unknown"
            ScopedControlLog.protected.notice("protected approval refused before the window: \(code, privacy: .public)")
            state.finishProtected(ticket, outcome: .refused(ProtectedApprovalOutcome.refusal(code: code)))
            return
        }
        guard found.dialogId == dialogId, found.dialog.buttons.contains(button) else {
            state.finishProtected(ticket, outcome: .refused(.dialogChanged)); return
        }
        let picture = await ScopedConsentDialog.image(of: found)
        guard state.protectedWait?.ticket == ticket, protectedGrant(ticket) == .live else {
            state.finishProtected(ticket, outcome: .refused(.humanTookOver)); return
        }
        let panel = ProtectedApprovalPanel(connection: state.grant?.label ?? "", image: picture.image, text: found.dialog.text,
                                           button: button) { [weak self] choice in
            self?.protectedChosen(choice, ticket: ticket, dialogId: dialogId, button: button, hosts: hosts)
        }
        protectedPanel = panel
        panel.show()
        ScopedControlLog.protected.notice("protected approval window shown")
    }
    /// The person's answer. Only `.approve` — their own click on the window's button — reaches the one press.
    private func protectedChosen(_ choice: ProtectedApprovalPanel.Choice, ticket: ScopedMutationTicket, dialogId: String,
                                 button: String, hosts: [String]) {
        closeProtectedPanel()
        guard state.protectedWait?.ticket == ticket, !protectedPressing else { return }
        switch choice {
        case .decline:
            state.finishProtected(ticket, outcome: .declined)
            ScopedControlLog.protected.notice("protected approval ended: declined-by-person")
        case .approve:
            guard protectedGrant(ticket) == .live else { state.finishProtected(ticket, outcome: .refused(.humanTookOver)); break }
            protectedPressing = true
            Task { @MainActor [weak self] in
                guard let self else { return }
                let outcome = await ScopedConsentDialog.press(dialogId: dialogId, button: button, hostBundles: hosts,
                                                              live: { self.protectedGrant(ticket) == .live })
                self.protectedPressing = false
                self.state.finishProtected(ticket, outcome: outcome)
                ScopedControlLog.protected.notice("protected approval ended: \(outcome.result, privacy: .public)")
                self.refresh()
            }
        }
        refresh()
    }
    private func protectedGrant(_ ticket: ScopedMutationTicket) -> SecretEntryReading.Grant {
        guard let grant = state.grant, grant.id == ticket.grantId, nowMs() < grant.expiresAt,
              ProcessGeneration.alive(grant.owner) else { return .gone }
        return grant.halted ? .halted : grant.person ? .person : .live
    }
    /// Once a second and after every request: a waiting window ends after two minutes (`expired`), or when its grant ended,
    /// halted or went to the person. Never while it is being prepared or while its one press runs.
    private func settleProtectedWait() {
        guard let wait = state.protectedWait, !protectedOpening, !protectedPressing else { return }
        let outcome: ProtectedApprovalOutcome?
        switch protectedGrant(wait.ticket) {
        case .gone, .halted, .person: outcome = .refused(.humanTookOver)
        case .live: outcome = nowMs() >= wait.deadline ? .expired : protectedPanel == nil ? .refused(.noHumanSurface) : nil
        }
        guard let outcome else { return }
        closeProtectedPanel()
        state.finishProtected(wait.ticket, outcome: outcome)
        ScopedControlLog.protected.notice("protected approval ended: \(outcome.result, privacy: .public)")
    }
    private func closeProtectedPanel() { protectedPanel?.close(); protectedPanel = nil }

    func end(owner: ControlOwner, sessionId: String? = nil) {
        if sessionId == nil { CommunityControlService.shared.end(owner: owner) }
        let grantMatches = state.grant.map { $0.owner == owner && (sessionId == nil || $0.caller.sessionId == sessionId) } ?? false
        state.end(owner: owner, sessionId: sessionId)
        if grantMatches { session?.stop(); session = nil }
        refresh()
    }
    func endRemoteReception() {
        var entries = Array(state.approvals.values).filter { $0.caller.lane == "remote" }.map { ($0.owner, $0.caller.sessionId) }
        if let grant = state.grant, grant.caller.lane == "remote" { entries.append((grant.owner, grant.caller.sessionId)) }
        for (owner, id) in entries { end(owner: owner, sessionId: id) }
    }
    func matches(_ entry: ScopedApprovalEntry) -> Bool {
        guard ProcessGeneration.alive(entry.owner) else { return false }
        if case .application(let app) = entry.scope { return (try? ScopedApplicationCatalog.identity(pid: app.pid)) == app }
        return true
    }
    func title(_ entry: ScopedApprovalEntry) -> String {
        switch entry.scope {
        case .desktop: return "이 Mac의 전체 화면"
        case .application(let app):
            guard matches(entry) else { return app.bundleId }
            return NSRunningApplication(processIdentifier: app.pid)?.localizedName ?? app.bundleId
        }
    }
    func approve(_ id: String) async {
        problem = nil
        guard approving == nil, !enablingStanding, let entry = state.approvals[id], entry.state == .pending else { return }
        guard matches(entry) else { problem = "요청한 앱이 바뀌었거나 종료됐습니다. 다시 요청하세요."; return }
        guard entry.caller.lane != "remote" || CommunityReceiveService.shared.allows(sessionID: entry.caller.sessionId, owner: entry.owner) else { problem = "공통 권한관리에서 원격 AI 받기를 먼저 복구하세요."; return }
        guard ControlShared.service.state.grants.isEmpty, state.grant == nil else {
            problem = "이미 다른 창이나 범위를 제어 중입니다. 먼저 중단하세요."; return
        }
        do { try ScopedOSGuard.requireConsentEnvironment() }
        catch { problem = "화면 기록·손쉬운 사용 권한과 잠금 상태를 확인하세요."; return }
        let context = LAContext()
        guard authentication.begin(id, expiresAt: entry.expiresAt, cancel: { context.invalidate() }) else { return }
        approving = id
        defer { if approving == id { approving = nil }; authentication.complete(id, now: nowMs()); refresh() }
        let authenticated = await withCheckedContinuation { continuation in
            context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "컴퓨터 유즈를 끌 때까지 이 범위의 화면 읽기와 마우스·키보드 제어를 승인합니다") { okay, _ in
                continuation.resume(returning: okay)
            }
        }
        guard authentication.complete(id, now: nowMs()) else {
            problem = "인증하는 동안 요청이 끝났습니다. 현재 대기 중인 요청을 다시 확인하세요."; return
        }
        guard authenticated else { problem = "승인하지 않았습니다. 아무것도 허용되지 않았습니다."; return }
        // A typed password's secure field can still hold Secure Event Input when evaluatePolicy returns.
        let released = await ScopedOSGuard.awaitSecureInputRelease()
        guard let current = state.entry(id, caller: entry.caller, owner: entry.owner), current.state == .pending,
              current.scope == entry.scope, matches(current) else {
            ScopedControlLog.approval.notice("scope approval refused after authentication: request-ended")
            problem = "인증하는 동안 요청이 끝났거나 대상이 바뀌었습니다."; return
        }
        do {
            try ScopedOSGuard.requireConsentEnvironment()
            guard current.caller.lane != "remote" || CommunityReceiveService.shared.allows(sessionID: current.caller.sessionId, owner: current.owner) else { throw ControlError.refuse("remote-receive-not-authorized") }
            let key = try ComputerUseApproval.approvalKey(tag: ControlService.approvalKeyTag, authenticationContext: context)
            let payload = ScopeApprovalPayload(approvalId: id, scope: current.scope,
                caller: ScopeApprovalCaller(sessionId: current.caller.sessionId, lane: current.caller.lane, generation: current.caller.generation),
                owner: ScopeApprovalOwner(pid: current.owner.pid, start: String(current.owner.start)),
                issuedAt: nowMs(), expiresAt: current.expiresAt)
            let signed = ScopedSignedApproval(payload: payload, signature: try ComputerUseScopeApproval.sign(payload, with: key),
                                              publicKey: try ComputerUseApproval.publicPoint(of: key))
            // Recheck OS and target after key access too; approval can expire or the owner can end during auth.
            try ScopedOSGuard.requireConsentEnvironment()
            guard matches(current) else { throw ControlError.refuse("target-changed") }
            try state.approve(id, signed: signed, legacyActive: !ControlShared.service.state.grants.isEmpty)
            ScopedControlLog.approval.notice("scope approval signed")
        } catch {
            // Codes only: no caller, label or scope reaches the log, so a remote `log show` can say why it failed.
            let code = (error as? ControlError)?.code ?? "approval-signing-failed", secureInput = ComputerUseEngine.secureInput
            ScopedControlLog.approval.notice("scope approval refused after authentication: \(code, privacy: .public) secureInput=\(secureInput, privacy: .public) released=\(released, privacy: .public)")
            problem = ControlConsentText.scopeApprovalRefused(code: code, secureInput: secureInput)
        }
    }
    func deny(_ id: String) { state.deny(id); refresh() }

    /// Under the standing allowance Control approves a waiting request itself, with the standing key: the person allowed
    /// it once, in this window. The whole Mac or one named app (2026-11-14, D1), signed exactly as requested: an app scope
    /// must still be the same running process generation (`matches`), and a protected target is never covered. Never while
    /// the person's 「중단」 pause runs, never while another window or scope is controlled, never outside the same consent
    /// environment (permissions, unlocked, no secure input) a person's approval needs.
    /// A request it cannot approve yet stays pending; its next status read tries again.
    private func approveByStanding(_ id: String) {
        guard let key = syncStandingAuthorization(), let allowance = standing, let entry = state.approvals[id], entry.state == .pending,
              allowance.allows(entry.scope), matches(entry), ControlShared.service.state.grants.isEmpty, state.grant == nil,
              entry.caller.lane != "remote" || CommunityReceiveService.shared.allows(sessionID: entry.caller.sessionId, owner: entry.owner),
              ProcessGeneration.alive(entry.owner) else { return }
        do {
            try ScopedOSGuard.requireConsentEnvironment()
            let now = nowMs()
            let payload = ScopeApprovalPayload(approvalId: id, scope: entry.scope,
                caller: ScopeApprovalCaller(sessionId: entry.caller.sessionId, lane: entry.caller.lane, generation: entry.caller.generation),
                owner: ScopeApprovalOwner(pid: entry.owner.pid, start: String(entry.owner.start)), issuedAt: now, expiresAt: entry.expiresAt)
            let signed = ScopedSignedApproval(payload: payload, signature: try ComputerUseScopeApproval.sign(payload, with: key.key),
                                              publicKey: key.publicKey)
            guard syncStandingAuthorization()?.publicKey == key.publicKey else { return }
            try state.approve(id, signed: signed, legacyActive: !ControlShared.service.state.grants.isEmpty, standing: true)
            ScopedControlLog.approval.notice("scope approval by the standing allowance")
        } catch {
            let code = (error as? ControlError)?.code ?? "standing-signing-failed"
            ScopedControlLog.approval.notice("standing allowance did not approve: \(code, privacy: .public)")
        }
    }
    /// 「항상 허용」: the person turns the standing allowance on with Touch ID or the login password, in Control's own
    /// window or menu. `approving` is the waiting request they pressed it on, approved with the same authentication.
    func enableStanding(approving id: String? = nil) async {
        problem = nil
        let previousKey = syncStandingAuthorization()?.publicKey
        let previousRestriction = standingRestrictionData
        guard !enablingStanding, approving == nil else { return }
        let restriction = StandingRestriction.stored(previousRestriction, now: nowMs())
        guard restriction != .unreadable else {
            problem = "상시 허용 기록을 읽지 못했습니다. 이 Mac의 잠금을 푼 뒤 Control에서 상태를 확인하세요."; return
        }
        if case .paused = restriction { return }
        let change = standingChange
        enablingStanding = true
        defer { enablingStanding = false; refresh() }
        let context = LAContext()
        let authenticated = await withCheckedContinuation { continuation in
            context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "컴퓨터 유즈를 끌 때까지 이 Mac의 AgentsToZ AI가 다시 묻지 않고 전체 Mac이나 고른 앱을, 같은 커뮤니티 다른 Mac AI가 받기 설정에 따라 전체 Mac을 제어하도록 상시 허용합니다") { okay, _ in
                continuation.resume(returning: okay)
            }
        }
        guard authenticated else { problem = "상시 허용을 켜지 않았습니다. 아무것도 바뀌지 않았습니다."; return }
        let currentKey = syncStandingAuthorization()?.publicKey
        guard change == standingChange, activePause == nil, currentKey == previousKey,
              standingRestrictionData == previousRestriction else { return }
        do {
            try ComputerUseApproval.deleteStandingKey(tag: Self.standingKeyTag)
            let allowance = StandingAllowance(since: nowMs(), applicationConsent: true)
            let made = try ComputerUseApproval.makeStandingKey(tag: Self.standingKeyTag, label: allowance.label)
            if restriction == .disabled, let previousRestriction {
                try ComputerUseApproval.deleteStandingPause(expected: previousRestriction)
            }
            standingOffUnconfirmed = false
            guard syncStandingAuthorization()?.publicKey == (try ComputerUseApproval.publicPoint(of: made)) else {
                problem = "현재 상시 허용을 확인하지 못했습니다. Control에서 상태를 확인하세요."; return
            }
            ScopedControlLog.approval.notice("standing allowance turned on")
        } catch {
            syncStandingAuthorization()
            problem = "상시 허용 키를 만들지 못했습니다. 승인할 때마다 Touch ID로 승인하세요."; return
        }
        guard let id else { return }
        // A typed password's secure field can still hold Secure Event Input when evaluatePolicy returns.
        _ = await ScopedOSGuard.awaitSecureInputRelease()
        approveByStanding(id)
    }
    /// Turning it off ends what it allowed: the open grant halts and nothing is approved without the person again.
    /// It leaves the community registration alone (2026-11-06): other Macs and the phone keep reaching this Mac for
    /// messages, Teams and requests, and their desktop use is refused anyway without this allowance
    /// (`standingForReception`). Before, this also wrote the community off fence, so one switch silently cut the
    /// whole community until a management device approved again. 「커뮤니티 연결 끄기」 is that separate switch now.
    @discardableResult func disableStanding() -> Bool {
        problem = nil
        standingChange += 1
        let had = standing != nil
        standingOffUnconfirmed = true
        state.stop(); session?.stop()
        syncStandingAuthorization()
        defer { refresh() }
        // Publish Off first so an Enable already running elsewhere cannot activate a key it creates later.
        let restrictionSaved = (try? ComputerUseApproval.writeStandingDisabled(StandingRestriction.disabledData())) != nil
        let keyDeleted = (try? ComputerUseApproval.deleteStandingKey(tag: Self.standingKeyTag)) != nil
        guard restrictionSaved || keyDeleted else {
            problem = "상시 허용을 끈 상태를 저장하지 못했습니다. Control에서 다시 꺼 주세요."
            ScopedControlLog.approval.notice("standing allowance key and restriction could not be changed")
            return false
        }
        standingOffUnconfirmed = false
        if had { ScopedControlLog.approval.notice("standing allowance turned off") }
        return true
    }
    /// 「직접 하기」 closes the input gate before the bar releases the occupied window.
    func takeBackApplication(_ id: String) {
        _ = state.takeBackApplication(id)
    }

    func handToPerson() {
        if state.handToPerson() { ScopedControlLog.bar.notice("control bar: the person took control") }
        refresh()
    }
    /// 「AI에게 넘기기」 on the control bar. `click` is the bar's reading of the event that ran the button.
    func handToAgent(click refusal: String?) -> Bool {
        defer { refresh() }
        if let refusal {
            ScopedControlLog.bar.notice("control bar: hand-back refused: \(refusal, privacy: .public)"); return false
        }
        if state.hasStandingAuthority { syncStandingAuthorization() }
        do { try state.handToAgent() } catch {
            let code = (error as? ControlError)?.code ?? "hand-back-failed"
            ScopedControlLog.bar.notice("control bar: hand-back refused: \(code, privacy: .public)"); return false
        }
        ScopedControlLog.bar.notice("control bar: handed back to the agent"); return true
    }
    /// The person's 「중단」 (bar, menu, review window): the grant halts, and while the standing allowance is on it pauses
    /// for `StandingPause.durationMs` (2026-11-14, D3), so the AI cannot open a new grant by itself right after being
    /// stopped. The allowance stays: only turning computer use off deletes it, and 「다시 맡기기」 on the bar ends the pause.
    /// Pressing it again starts the 10 minutes again. It never turns the community connection off: stopping one
    /// computer-use action must not disconnect this Mac from the others.
    func stop() {
        standingChange += 1
        state.stop(); session?.stop()
        syncStandingAuthorization()
        if standing != nil {
            let next = StandingPause.starting(now: nowMs())
            pause = next
            do { try ComputerUseApproval.writeStandingPause(next.data, expected: standingRestrictionData) }
            catch {
                syncStandingAuthorization()
                if standing != nil, activePause == nil { disableStanding() }
                refresh()
                return
            }
            ScopedControlLog.approval.notice("standing allowance paused by the person")
        }
        refresh()
    }
    /// 「다시 맡기기」 on the control bar while the allowance is paused: the bar's hardware-click rule decides (`click`, as for
    /// 「AI에게 넘기기」), no authentication. A halted grant stays halted; the AI's next request is approved again.
    func resumeStanding(click refusal: String?) -> Bool {
        defer { refresh() }
        if let refusal {
            ScopedControlLog.bar.notice("control bar: resume refused: \(refusal, privacy: .public)"); return false
        }
        syncStandingAuthorization()
        guard standing != nil, activePause != nil, let previous = standingRestrictionData else { return false }
        do { try ComputerUseApproval.deleteStandingPause(expected: previous) }
        catch { return false }
        pause = nil
        ScopedControlLog.bar.notice("control bar: standing allowance resumed by the person"); return true
    }
    func dismissProblem() { problem = nil }
}
