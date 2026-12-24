import AppKit
import ComputerUseApproval
import ComputerUseControlCore
import CoreGraphics
import Foundation

/// One admitted scoped grant. All mutation outcomes remain unverified until a later observation confirms effect.
/// The service must supply a grant/owner/caller validator and record an unknown receipt before calling `act`.
@MainActor
public final class ScopedNativeSession {
    private struct Snapshot {
        let id: String
        let at: Date
        let displays: [ScopedDisplayGeometry]
        let applications: [String: ScopeApplicationIdentity]
        let foreground: ScopeApplicationIdentity?
        let physical: String
    }
    /// The app whose Accessibility elements the current observation read (`elements`), and their refs (ScopedElements).
    /// Kept beside the snapshot (an AX element is not Sendable) and dropped with it.
    private struct ElementsReading {
        let snapshotId: String
        let application: ScopeApplicationIdentity
        let refs: [String: ScopedElements.Ref]
    }
    private var elementsReading: ElementsReading?
    // One short-lived, non-actionable witness, private to this grant. No message text, usable ref or global cache.
    private var kakaoDraft: (app: ScopeApplicationIdentity, expires: TimeInterval, draft: ScopedElements.KakaoDraft)?
    private func currentKakaoDraft(_ app: ScopeApplicationIdentity) -> ScopedElements.KakaoDraft? {
        guard let pending = kakaoDraft, pending.app == app, pending.expires > ProcessInfo.processInfo.systemUptime else {
            kakaoDraft = nil
            return nil
        }
        return pending.draft
    }
    private let scope: ScopeApprovalScope
    private let validateGrant: () throws -> Void
    private let presentTarget: (ActionTarget) -> Void
    private var snapshot: Snapshot?
    private var capturedDisplay: String?
    private var busy = false
    private var stopped = false
    public private(set) var actionFailureCode: String?
    /// The validated application or window under the pointer, for Control's native occupancy presentation.
    public enum ActionTarget: Equatable, Sendable { case application(pid_t), point(CGPoint, pid_t) }
    public private(set) var actionTarget: ActionTarget?
    /** The app the last observation read elements of (still the same process), for a host's `mark`: Control outlines it. */
    public private(set) var readTarget: ActionTarget?
    /// Bounded idle-age and counter readings around the last action's events (ScopedGuardProbe); diagnostic only.
    public private(set) var actionGuardSamples: ScopedGuardSamples?

    public init(scope: ScopeApprovalScope, validateGrant: @escaping () throws -> Void,
                presentTarget: @escaping (ActionTarget) -> Void) {
        self.scope = scope; self.validateGrant = validateGrant; self.presentTarget = presentTarget
    }
    /// Also turns back off the Electron accessibility trees this session turned on before keyboard input (ElectronAccessibility).
    public func stop() { stopped = true; kakaoDraft = nil; snapshot = nil; elementsReading = nil; capturedDisplay = nil; ElectronAccessibility.restore() }
    /// The admission a secret entry request gets before its window (the same as every operation's: not stopped, the
    /// grant's own check with the standing allowance synced, the app scope's process unchanged).
    public func validateForSecret() throws { try validate() }
    private func validate() throws {
        guard !stopped else { throw ControlError.refuse("worker-halted") }
        try validateGrant()
        if case .application(let app) = scope {
            guard ScopedGuardDiagnostics.unchanged(try ScopedApplicationCatalog.identity(pid: app.pid) == app, at: .scopeIdentity) else { throw ControlError.refuse("target-changed") }
        }
    }
    private func checkAction(_ check: () throws -> Void) throws {
        do { try check() }
        catch let error as ControlError { actionFailureCode = error.code; throw error }
        catch { actionFailureCode = "native-guard-unavailable"; throw error }
    }
    private func current(_ id: String) throws -> Snapshot {
        try validate()
        guard let snapshot, snapshot.id == id, Date().timeIntervalSince(snapshot.at) >= 0,
              Date().timeIntervalSince(snapshot.at) <= Double(ControlLimits.observationMs) / 1000 else {
            throw ControlError.refuse("stale-observation")
        }
        return snapshot
    }
    private func layout(_ existing: [ScopedDisplayGeometry]) throws -> [ScopedDisplayGeometry] {
        let system = try ScopedOSGuard.displayLayout()
        guard system.count == existing.count else { throw ControlError.refuse("display-changed") }
        return try system.map { item in
            guard let previous = existing.first(where: { $0.nativeID == item.nativeID }) else { throw ControlError.refuse("display-changed") }
            return ScopedDisplayGeometry(id: previous.id, nativeID: item.nativeID, frame: item.frame, scale: item.scale, rotation: item.rotation)
        }
    }
    private func requireCurrentLayout(_ snap: Snapshot) throws {
        guard try layout(snap.displays) == snap.displays else { throw ControlError.refuse("display-changed") }
    }
    private func scopeAllows(_ identity: ScopeApplicationIdentity) -> Bool { Self.allows(identity, in: scope) }
    /// Whole Mac admits any unprotected app; an app scope admits exactly the approved running process.
    nonisolated static func allows(_ identity: ScopeApplicationIdentity, in scope: ScopeApprovalScope) -> Bool {
        if ScopedProtectedTargets.refuses(bundleId: identity.bundleId) { return false }
        if case .application(let selected) = scope { return identity == selected }
        return true
    }

    /// `elements` also reads one app's Accessibility elements (ScopedElements): the app with `bundleId` among this
    /// observation's apps (exactly one), else the approved app of an app scope, else the foreground app. A reading that
    /// cannot be made leaves the observation valid and names why in `elementsRefused`.
    /// `find` keeps the reading's lines that hold it; `waitMs` re-reads (every 100 ms, within that time) until one does,
    /// or with `gone` until none is left, and says whether that happened (`elementsWaitMet`).
    public func observe(elements: Bool = false, bundleId: String? = nil, find: String? = nil, waitMs: Int? = nil,
                        gone: Bool = false, windows: Bool = false, claudeCode: Bool = false, windowOnly: Bool = false,
                        pageContext: Bool = false) async throws -> [String: Any] {
        guard !busy else { throw ControlError.refuse("process-busy") }
        busy = true; defer { busy = false }
        snapshot = nil; elementsReading = nil; capturedDisplay = nil; readTarget = nil
        // Seeing the screen does not need the person to be idle: background input never shares the pointer with them.
        // The counters are kept so that pointer input can still tell that the person moved since this observation.
        try validate()
        let (initialForeground, physical) = try ScopedOSGuard.observationEvidence()
        let systemDisplays = try ScopedOSGuard.displayLayout()
        let displays = systemDisplays.map { item in
            ScopedDisplayGeometry(id: "display_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased(),
                                  nativeID: item.nativeID, frame: item.frame, scale: item.scale, rotation: item.rotation)
        }
        var apps: [String: ScopeApplicationIdentity] = [:], output: [[String: Any]] = []
        let allowedPid: Int32?
        if case .application(let selected) = scope { allowedPid = selected.pid } else { allowedPid = nil }
        for (name, identity) in ScopedApplicationCatalog.entries(only: allowedPid) where scopeAllows(identity) {
            let id = "app_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
            apps[id] = identity
            output.append(["id": id, "name": name, "bundleId": identity.bundleId])
        }
        if case .application(let selected) = scope, !ScopedGuardDiagnostics.unchanged(apps.values.contains(selected), at: .observationApplication) { throw ControlError.refuse("target-changed") }
        let foreground = try ScopedOSGuard.currentForegroundIdentity()
        guard foreground == initialForeground else { throw ControlError.refuse("observation-discarded") }
        let frontId = apps.first(where: { $0.value == foreground })?.key
        let front: [String: Any]? = frontId.map { ["applicationId": $0, "bundleId": foreground.bundleId,
                                                   "pid": foreground.pid, "processStart": foreground.processStart] }
        var reading: (key: String, app: ScopeApplicationIdentity, elements: ScopedElements.Reading)?
        var elementsRefused: String?
        var waitMet: Bool?
        if elements {
            let approved: ScopeApplicationIdentity? = { if case .application(let app) = scope { return app }; return nil }()
            var chosen: (key: String, value: ScopeApplicationIdentity)?
            if let bundleId {
                let matches = apps.filter { $0.value.bundleId.lowercased() == bundleId.lowercased() }
                if matches.count == 1 { chosen = matches.first } else { elementsRefused = matches.isEmpty ? "elements-app-unavailable" : "elements-app-ambiguous" }
            } else if let match = apps.first(where: { $0.value == (approved ?? foreground) }) {
                chosen = match
            } else { elementsRefused = "elements-app-unavailable" }
            if let chosen {
                // An Electron app shows Accessibility only its window frame until its tree is turned on (as for keys).
                await ElectronAccessibility.prepare(pid: chosen.value.pid)
                try validate()
                let proveClaudeConversation = claudeCode && approved == chosen.value && chosen.value.bundleId == "com.anthropic.claudefordesktop"
                if claudeCode, !proveClaudeConversation { throw ControlError.refuse("target-refused") }
                let applicationGrantBundleID = approved == chosen.value ? chosen.value.bundleId : nil
                var read = ScopedElements.read(pid: chosen.value.pid, displays: systemDisplays.map(\.frame), find: find, windows: windows, windowOnly: windowOnly, pageContext: pageContext,
                                               claudeConversationProof: proveClaudeConversation, applicationGrantBundleID: applicationGrantBundleID,
                                               observedBundleID: chosen.value.bundleId, kakaoDraft: currentKakaoDraft(chosen.value))
                if let waitMs {
                    // A truncated reading cannot show that nothing is left.
                    func met(_ r: ScopedElements.Reading) -> Bool { gone ? r.elements.isEmpty && !r.truncated : !r.elements.isEmpty }
                    let deadline = ProcessInfo.processInfo.systemUptime + Double(waitMs) / 1000
                    while !met(read), ProcessInfo.processInfo.systemUptime < deadline {
                        try await Task.sleep(nanoseconds: 100_000_000)
                        try validate()
                        read = ScopedElements.read(pid: chosen.value.pid, displays: systemDisplays.map(\.frame), find: find, windows: windows, windowOnly: windowOnly, pageContext: pageContext,
                                                   claudeConversationProof: proveClaudeConversation, applicationGrantBundleID: applicationGrantBundleID,
                                                   observedBundleID: chosen.value.bundleId, kakaoDraft: currentKakaoDraft(chosen.value))
                    }
                    waitMet = met(read)
                }
                if (try? ScopedApplicationCatalog.identity(pid: chosen.value.pid)) == chosen.value {
                    reading = (chosen.key, chosen.value, read)
                } else { elementsRefused = "target-changed" }
            }
        }
        try validate()
        try ScopedOSGuard.requireConsentEnvironment()
        guard try ScopedOSGuard.currentForegroundIdentity() == foreground,
              try ScopedOSGuard.displayLayout() == systemDisplays else {
            throw ControlError.refuse("observation-discarded")
        }
        let id = "scope_" + UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        snapshot = Snapshot(id: id, at: Date(), displays: displays, applications: apps, foreground: foreground, physical: physical)
        elementsReading = reading.map { ElementsReading(snapshotId: id, application: $0.app, refs: $0.elements.refs) }
        readTarget = reading.map { .application($0.app.pid) }
        let scopeData = try JSONEncoder().encode(scope)
        let scopeJSON = try JSONSerialization.jsonObject(with: scopeData)
        var extra: [String: Any] = [:]
        if let reading {
            extra = ["elements": reading.elements.elements, "elementsApplicationId": reading.key]
            if reading.elements.truncated { extra["elementsTruncated"] = true }
            if let composer = reading.elements.paseoComposer {
                extra["paseoServerId"] = composer.serverId
                extra["paseoAgentId"] = composer.agentId
                extra["paseoDraftDigest"] = composer.draftDigest
            }
            if let waitMet { extra["elementsWaitMet"] = waitMet }
        } else if let elementsRefused { extra["elementsRefused"] = elementsRefused }
        // The control bar is left out of every capture; name the area it covers (display-relative points) so the AI knows
        // a point there lands on Control's bar, which steps aside before a pointer action (2026-12-01).
        if let bar = ScopedOwnStatusWindows.barFrame(),
           let (display, region) = displays.lazy.compactMap({ d in ControlBarOccupancy.barRegion(bar: bar, display: d.frame).map { (d, $0) } }).first {
            extra["controlBar"] = ["displayId": display.id, "x": region.minX, "y": region.minY,
                                   "width": region.width, "height": region.height]
        }
        return extra.merging(["snapshotId": id, "scope": scopeJSON, "applications": output,
                "displays": displays.map { ["id": $0.id, "originX": $0.frame.origin.x, "originY": $0.frame.origin.y,
                                             "width": $0.frame.width, "height": $0.frame.height,
                                             "scale": $0.scale, "rotation": $0.rotation] },
                "foreground": front as Any? ?? NSNull()]) { _, new in new }
    }

    /// The observation's displays with the part a window may fill (not under the menu bar or the Dock), in the same
    /// top-left global points as their frames. A display AppKit does not list keeps its whole frame.
    static func screens(_ displays: [ScopedDisplayGeometry]) -> [ScopedElements.Screen] {
        let screens = NSScreen.screens
        let primary = screens.first(where: { $0.frame.origin == .zero })?.frame.height ?? screens.first?.frame.height ?? 0
        return displays.map { display in
            let screen = screens.first {
                ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == display.nativeID
            }
            let visible = screen.map { CGRect(x: $0.visibleFrame.minX, y: primary - $0.visibleFrame.maxY,
                                              width: $0.visibleFrame.width, height: $0.visibleFrame.height) }
                .map { $0.intersection(display.frame) }
            return ScopedElements.Screen(frame: display.frame, visible: visible.flatMap { $0.isNull || $0.isEmpty ? nil : $0 } ?? display.frame)
        }
    }

    public func capture(snapshotId: String, displayId: String, maxBytes: Int? = nil) async throws -> [String: Any] {
        guard !busy else { throw ControlError.refuse("process-busy") }
        busy = true; defer { busy = false }
        let snap = try current(snapshotId)
        capturedDisplay = nil
        let checks = ScopedCaptureChecks(validateGrant: { try self.validate() },
            observationCurrent: { (try? self.current(snapshotId)) != nil }, humanEvidence: { try ScopedOSGuard.foregroundEvidence() },
            protectedOverlaysAbsent: { try ScopedOSGuard.requireNoProtectedOverlays(); return true },
            displayLayout: { try self.layout(snap.displays) }, resolveApplication: { pid, bundle in
                let identity = try ScopedOSGuard.identity(pid: pid)
                // The catalog's empty WindowServer bundle resolves only through the signed-compositor check.
                guard ScopedGuardDiagnostics.unchanged(identity.bundleId == bundle || bundle.isEmpty && ScopedOSGuard.isVerifiedCompositor(identity), at: .captureOwner) else {
                    throw ControlError.refuse("target-changed")
                }
                return identity
            }, isProtectedApplication: {
                // The verified WindowServer compositor is not an input target or an agent-visible app; the desktop
                // filter must retain it so the menu bar and background remain present. Overlay checks are separate.
                ScopedOSGuard.isVerifiedCompositor($0) ? false : ScopedProtectedTargets.refuses(bundleId: $0.bundleId)
            })
        let result = try await captureScopedDisplay(scope: scope, displayID: displayId, layout: snap.displays, checks: checks, maxBytes: maxBytes)
        _ = try current(snapshotId); try requireCurrentLayout(snap); capturedDisplay = displayId
        return result
    }

    /// Coordinates must reference the same display image from the same observation. `body` has already passed strict
    /// v2 decoding. A service receipt must be created before this method is invoked.
    public func act(operation: String, body: [String: Any]) async throws -> MutationResult {
        actionFailureCode = nil; actionGuardSamples = nil; actionTarget = nil
        guard !busy, let id = body["snapshotId"] as? String else { throw ControlError.refuse("process-busy") }
        busy = true; defer { busy = false; snapshot = nil; elementsReading = nil; capturedDisplay = nil }
        // Background input keeps the person's front app in front even when the app it acts on takes it (ScopedFrontKeeper).
        let front = ScopedFrontKeeper.begin()
        var keepFront = false
        defer { if keepFront, (try? validate()) != nil { front.finish() } }
        let present: (ActionTarget) -> Void = { target in
            guard self.actionTarget != target else { return }
            self.actionTarget = target
            self.presentTarget(target)
        }
        let snap = try current(id)
        let input = ScopedInputGuard(foreground: snap.foreground?.pid, observed: snap.physical)
        let checkInput: (pid_t?, Bool) throws -> Void = { target, afterPost in
            try self.checkAction {
                // Do not refresh the observation or grant here. The full validation just ran.
                // Even the last AX read can consume the remaining lifetime of an observation.
                let age = Date().timeIntervalSince(snap.at)
                guard !self.stopped, self.snapshot?.id == id, age >= 0,
                      age <= Double(ControlLimits.observationMs) / 1000 else { throw ControlError.refuse("stale-observation") }
                try input.check(target: target, afterPost: afterPost)
            }
        }
        let elements = elementsReading?.snapshotId == id ? elementsReading : nil
        let draft = elements.flatMap { currentKakaoDraft($0.application) }
        kakaoDraft = nil // an intervening action breaks the send sequence
        let coordinate = ["scope-click", "scope-scroll", "scope-drag"].contains(operation)
        let keyboard = ["scope-type-text", "scope-key"].contains(operation)
        let displayID = body["displayId"] as? String
        let selected = snap.displays.first(where: { $0.id == displayID })
        if coordinate, (displayID == nil || capturedDisplay != displayID || selected == nil) { return .refused("capture-required") }
        // applicationId on click/key/text aims the input at one app of this observation, in the background (ScopedAim).
        var aimed: ScopeApplicationIdentity?
        if ["scope-click", "scope-type-text", "scope-key"].contains(operation), let appId = body["applicationId"] as? String {
            guard let app = snap.applications[appId], scopeAllows(app) else {
                ScopedGuardDiagnostics.record(.aimTarget); actionFailureCode = "target-changed"
                return .refused("guard-refused")
            }
            aimed = app
        }
        let x = (body["x"] as? NSNumber)?.doubleValue ?? 0, y = (body["y"] as? NSNumber)?.doubleValue ?? 0
        let initialPoint = selected.flatMap { ScopedEventDispatcher.point(display: $0.frame, x: x, y: y) }
        if coordinate && initialPoint == nil { return .refused("coordinate-unavailable") }
        // Control's own bar steps aside when this pointer action lands on it (2026-12-01): a drag's whole path, else its point.
        // The window server needs a moment to list the bar at its new place before the target check reads the window list.
        var pointerPath: [CGPoint] = []
        if coordinate, let initialPoint, let display = selected?.frame {
            pointerPath = [initialPoint]
            if operation == "scope-drag", let endX = (body["endX"] as? NSNumber)?.doubleValue, let endY = (body["endY"] as? NSNumber)?.doubleValue,
               let end = ScopedEventDispatcher.point(display: display, x: endX, y: endY) {
                pointerPath = (0...32).map { step in
                    let t = CGFloat(step) / 32
                    return CGPoint(x: initialPoint.x + (end.x - initialPoint.x) * t, y: initialPoint.y + (end.y - initialPoint.y) * t)
                }
            }
            if ScopedOwnStatusWindows.yieldBar(pointerPath) { try? await Task.sleep(nanoseconds: 80_000_000) }
        }
        let pointerTarget: ScopeApplicationIdentity?
        if coordinate, let point = initialPoint {
            // Control's shield over a window it already acted on answers the accessibility hit-test until it lets the
            // pointer through. Real run 2026-12-13 19:50 (v4345): the effort helper's second click on Codex (a model row in
            // the picker its first click opened) resolved to Control and was refused `target-unavailable`, so no model
            // could be switched. The target is read through the same pass the action itself uses (withPointerPass).
            let precheckPass: ScopedOwnStatusWindows.PointerPass?
            do {
                // Even the read-only hit test can temporarily lower a window shield. Do not
                // open it in the middle of a click or drag on that window.
                if ScopedInputGuard.pointerHeld() { throw ControlError.refuse("human-active") }
                precheckPass = try ScopedOwnStatusWindows.passPointer(pointerPath)
            } catch let error as ControlError {
                actionFailureCode = error.code; return .refused("guard-refused")
            } catch { actionFailureCode = "native-guard-unavailable"; return .refused("guard-refused") }
            defer { precheckPass?.restore() }
            if precheckPass != nil { try? await Task.sleep(nanoseconds: 30_000_000) }
            do {
                _ = try current(id)
                try precheckPass?.validate()
                let target = try ScopedOSGuard.pointTargetIdentity(at: point, requireIdle: false)
                guard ScopedGuardDiagnostics.unchanged(scopeAllows(target), at: .inputScope),
                      ScopedGuardDiagnostics.unchanged(ScopedAim.pointMatches(aimed: aimed, pointTarget: target), at: .aimPoint) else {
                    actionFailureCode = "target-changed"; return .refused("guard-refused")
                }
                pointerTarget = target
                present(.point(point, target.pid))
            } catch let error as ControlError {
                actionFailureCode = error.code
                return .refused(error.code == "person-has-control" ? error.code : "guard-refused")
            } catch {
                actionFailureCode = "native-guard-unavailable"
                return .refused("guard-refused")
            }
        } else { pointerTarget = nil }

        // Only a raw pointer action needs mouse events to pass through an occupied window. AX can keep the shield up.
        var pointerPass: ScopedOwnStatusWindows.PointerPass?
        @MainActor
        func withPointerPass(_ run: @MainActor () async -> MutationResult) async -> MutationResult {
            do {
                try self.checkAction {
                    _ = try self.current(id)
                    try ScopedOSGuard.requireSamePhysicalCounters(try ScopedOSGuard.physicalEvidence(), observed: snap.physical)
                }
                try checkInput(nil, false)
                try self.checkAction { pointerPass = try ScopedOwnStatusWindows.passPointer(pointerPath) }
            } catch { return .refused("guard-refused") }
            defer { pointerPass?.restore(); pointerPass = nil }
            if pointerPass != nil { try? await Task.sleep(nanoseconds: 30_000_000) }
            return await run()
        }
        // Pointer input shares the person's pointer: before its first event the person must be idle (1.5 s) and unchanged
        // since the observation; after it the idle age is this action's own, so the counters alone show the person.
        let guardTarget: (CGPoint, Bool, ScopedDragSource?) throws -> Void = { point, afterPost, drag in
            try self.checkAction {
                let target = try ScopedOSGuard.pointTargetIdentity(at: point, requireIdle: !afterPost, drag: drag)
                guard self.scopeAllows(target) else { throw ControlError.refuse("target-refused") }
                if drag == nil, !ScopedGuardDiagnostics.unchanged(target == pointerTarget, at: .pointerTarget) { throw ControlError.refuse("target-changed") }
            }
        }
        let guardOperation: (Bool) throws -> Void = { afterPost in
            try self.checkAction {
            _ = try self.current(id); try self.requireCurrentLayout(snap)
            if afterPost { try ScopedOSGuard.requireConsentEnvironment() } else { try ScopedOSGuard.requireGeneral() }
            try ScopedOSGuard.requireSamePhysicalCounters(try ScopedOSGuard.physicalEvidence(requireIdle: false), observed: snap.physical)
            try ScopedOSGuard.requireNoProtectedOverlays(allowOwnForeground: operation == "scope-focus-app")
            if keyboard {
                try ScopedOSGuard.requireSafeFocus(forText: operation == "scope-type-text")
                let front = try ScopedOSGuard.foregroundIdentity()
                guard ScopedGuardDiagnostics.unchanged(front == snap.foreground, at: .inputForeground),
                      ScopedGuardDiagnostics.unchanged(self.scopeAllows(front), at: .inputScope) else { throw ControlError.refuse("target-changed") }
            }
            if operation == "scope-focus-app" {
                let front = try ScopedOSGuard.currentForegroundIdentity()
                let own = front.bundleId.lowercased() == "com.intenet.agentstozbycs" || front.bundleId.lowercased().hasPrefix("com.intenet.agentstozbycs.")
                guard ScopedGuardDiagnostics.unchanged(front == snap.foreground, at: .focusForeground),
                      ScopedGuardDiagnostics.unchanged(own || !ScopedProtectedTargets.refuses(bundleId: front.bundleId), at: .focusProtection) else {
                    throw ControlError.refuse("target-changed")
                }
            }
            if let initialPoint, coordinate {
                try pointerPass?.validate()
                if let aimed, NSWorkspace.shared.frontmostApplication?.processIdentifier != aimed.pid {
                    throw ControlError.refuse(ScopedAim.backgroundPointerRefusal)
                }
                try guardTarget(initialPoint, afterPost, nil)
            }
            }
        }
        // A person can keep working in a different foreground app. A background route targeting the actual
        // foreground app still shares that app with the person, so require idle input and unchanged HID evidence.
        let guardBackground: (ScopeApplicationIdentity, Bool) throws -> Void = { target, afterPost in
            try self.checkAction {
                _ = try self.current(id); try self.requireCurrentLayout(snap)
                // The overlay guard starts with the live consent check, then verifies the exact
                // foreground signature. Bind eligibility to that same read and check it again at exit.
                let call: ScopeApplicationIdentity?
                if operation == "scope-act", let action = body["action"] as? String,
                   let key = body["ref"] as? String, let ref = elements?.refs[key], ref.pid == target.pid,
                   let observed = snap.foreground, observed.bundleId == HelperSigning.appIdentifier {
                    call = observed
                    try ScopedOSGuard.requireNoProtectedOverlays(backgroundElement: .init(
                        observed: observed, target: target, action: action, role: ref.role, dialog: ref.dialog,
                        empty: ref.observedTextDigest == ScopedElements.textDigest("")))
                } else {
                    call = nil
                    try ScopedOSGuard.requireNoProtectedOverlays()
                }
                guard ScopedGuardDiagnostics.unchanged((try? ScopedApplicationCatalog.identity(pid: target.pid)) == target, at: .backgroundIdentity),
                      ScopedGuardDiagnostics.unchanged(self.scopeAllows(target), at: .backgroundScope) else {
                    throw ControlError.refuse("target-changed")
                }
                guard let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier else {
                    throw ControlError.refuse("human-state-unavailable")
                }
                if let call, frontPid != call.pid { throw ControlError.refuse("target-changed") }
                if frontPid == target.pid {
                    try ScopedOSGuard.requireSamePhysicalCounters(try ScopedOSGuard.physicalEvidence(requireIdle: !afterPost), observed: snap.physical)
                } else {
                    try ScopedOSGuard.requireNoPointerInteraction(try ScopedOSGuard.physicalEvidence(requireIdle: false), observed: snap.physical)
                }
                guard NSWorkspace.shared.frontmostApplication?.processIdentifier == frontPid else {
                    throw ControlError.refuse("target-changed")
                }
                if !coordinate { present(.application(target.pid)) }
            }
        }
        let background = { (result: MutationResult) -> MutationResult in result == .humanTakeover ? .unknown : result }
        // Keys and text go to the aimed app, else to the observed foreground app (or the approved app), without it having
        // to be or stay in front.
        let keyboardTarget: () throws -> ScopeApplicationIdentity = {
            // One app's scope has one keyboard target: the approved app, whichever app the person has in front.
            let approved: ScopeApplicationIdentity? = { if case .application(let app) = self.scope { return app }; return nil }()
            guard let target = aimed ?? approved ?? snap.foreground, self.scopeAllows(target) else {
                ScopedGuardDiagnostics.record(.keyboardTarget)
                throw ControlError.refuse("target-changed")
            }
            try guardBackground(target, false); return target
        }
        // Text as key events to the target process, never the session stream. With a named field, every event goes only
        // while that same element is still the app's focus, and the receipt is confirmed only when its value shows the text.
        @MainActor
        func typeKeys(_ text: String, target: ScopeApplicationIdentity, field: AXUIElement?, before: String?) async -> MutationResult {
            let keys = ScopedEventDispatcher(sink: ScopedProcessEventSink(pid: target.pid),
                                              checkInput: { try checkInput(target.pid, $0) }, validate: { afterPost in
                try guardBackground(target, afterPost)
                let focus = try ScopedOSGuard.backgroundFocus(of: target, forText: true)
                if let field, !ScopedGuardDiagnostics.unchanged(focus.map { CFEqual($0, field) } == true, at: .typeField) {
                    throw ControlError.refuse("focus-unverifiable")
                }
            })
            let sent = keys.typeText(text)
            guard sent == .dispatchedUnverified, let field, let before else { return sent }
            return await ScopedAccessibilityInput.watch(field, before: before, text: text,
                                                        seconds: ScopedAccessibilityInput.keysWatchSeconds).sentResult
        }
        let probe = ScopedGuardProbe.live(observedEvidence: snap.physical)
        defer { actionGuardSamples = probe.samples }
        // The pointer goes back after a pointer action only while the person has not touched an input since the observation
        // and the Mac is still unlocked without secure input; the same condition leaves the idle mark for the next action.
        let observedCounters = ScopedOSGuard.physicalCounters(evidence: snap.physical)
        let home = ScopedPointerHome(
            location: { CGEvent(source: nil)?.location },
            personStill: {
                guard let observedCounters, (try? self.validate()) != nil,
                      (try? ScopedOSGuard.requireConsentEnvironment()) != nil else { return false }
                return ScopedOSGuard.physicalCounters() == observedCounters
            },
            settled: { if let observedCounters { ScopedOwnPointerInput.note(counters: observedCounters) } })
        let dispatcher = ScopedEventDispatcher(sink: ScopedSessionEventSink(), probe: probe, home: home,
                                               checkInput: { try checkInput(nil, $0) }, validate: guardOperation)
        switch operation {
        case "scope-click":
            guard let display = selected, let button = body["button"] as? String, let count = (body["clickCount"] as? NSNumber)?.intValue else { return .refused("invalid-request") }
            // A single left click on a pressable control or a text field is done without the pointer. Anything else —
            // a right or double click, a spot with no such element, a dialog, or pointer:true — uses the pointer and its guards.
            if ScopedClickRoute.tryAccessibility(button: button, count: count, pointer: body["pointer"] as? Bool == true),
               let point = initialPoint, let target = pointerTarget {
                do { try guardBackground(target, false) } catch let error as ControlError { actionFailureCode = actionFailureCode ?? error.code; return .refused("guard-refused") }
                catch { actionFailureCode = "native-guard-unavailable"; return .refused("guard-refused") }
                // An Electron app (Grok Bot, 2026-11-07) shows only its menu bar to Accessibility until the tree is turned
                // on, so every click fell to the pointer and did nothing in it. Turn it on as keyboard input does.
                await ElectronAccessibility.prepare(pid: target.pid)
                let action: ScopedAccessibilityInput.Click?
                do { try guardBackground(target, false); action = ScopedAccessibilityInput.click(at: point, pid: target.pid) }
                catch let error as ControlError { actionFailureCode = actionFailureCode ?? error.code; return .refused("guard-refused") }
                catch { actionFailureCode = "native-guard-unavailable"; return .refused("guard-refused") }
                if let click = action {
                    do { try guardBackground(target, false); try checkInput(target.pid, false) }
                    catch { return .refused("guard-refused") }
                    keepFront = true
                    return ScopedAccessibilityInput.perform(click)
                }
            }
            // The pointer would raise an aimed app that is not in front over the person's work: refuse instead.
            if aimed != nil {
                let front = try? ScopedOSGuard.currentForegroundIdentity()
                guard ScopedAim.pointerAllowed(aimed: aimed, foreground: front) else { return .refused(ScopedAim.backgroundPointerRefusal) }
            }
            return await ScopedClickFallback.perform(accessibilityOnly: body["axOnly"] as? Bool == true) {
                await withPointerPass {
                    dispatcher.click(display: display.frame, x: x, y: y, right: button == "right", count: count)
                }
            }
        case "scope-scroll":
            guard let display = selected, let dx = (body["deltaX"] as? NSNumber)?.int32Value, let dy = (body["deltaY"] as? NSNumber)?.int32Value else { return .refused("invalid-request") }
            return await withPointerPass { dispatcher.scroll(display: display.frame, x: x, y: y, deltaX: dx, deltaY: dy) }
        case "scope-drag":
            guard let display = selected, let endX = (body["endX"] as? NSNumber)?.doubleValue, let endY = (body["endY"] as? NSNumber)?.doubleValue else { return .refused("invalid-request") }
            // The first point checked is the start, just before the button goes down: it records the drag source and the
            // windows then on screen. Every later point may look through that source's drag image (ScopedOSGuard.dragImage).
            var source: ScopedDragSource?
            return await withPointerPass {
                await dispatcher.drag(display: display.frame, x: x, y: y, endX: endX, endY: endY, validatePoint: { point in
                    if let source { try guardTarget(point, true, source); return }
                    try self.checkAction {
                        let start = try ScopedOSGuard.dragSource(at: point)
                        guard start.target == pointerTarget else { throw ControlError.refuse("target-changed") }
                        source = start
                    }
                })
            }
        case "scope-type-text":
            guard let text = body["text"] as? String, !text.isEmpty, !text.utf8.contains(0), text.utf8.count <= ControlLimits.valueBytes else { return .refused("invalid-request") }
            let target: ScopeApplicationIdentity, field: AXUIElement?
            do { target = try keyboardTarget() }
            catch let error as ControlError { actionFailureCode = actionFailureCode ?? error.code; return .refused("guard-refused") }
            catch { actionFailureCode = "native-guard-unavailable"; return .refused("guard-refused") }
            await ElectronAccessibility.prepare(pid: target.pid)
            do { field = try ScopedOSGuard.backgroundFocus(of: target, forText: true) }
            catch let error as ControlError { actionFailureCode = actionFailureCode ?? error.code; return .refused("guard-refused") }
            catch { actionFailureCode = "native-guard-unavailable"; return .refused("guard-refused") }
            // The value of a named field before the keys, to tell whether they arrived (compared in memory only).
            var before: String?
            if let field {
                do { try guardBackground(target, false) } catch { return .refused("guard-refused") }
                keepFront = true
                switch await ScopedAccessibilityInput.insert(text, into: field, beforeInput: {
                    try checkInput(target.pid, false)
                }) {
                case .finished(let result)?: return result
                // Chromium web content accepted the insert and dropped it (TextEntryEvidence): keys, once, to the same field.
                case .noEffect(let unchanged)?: before = unchanged
                case nil: before = ScopedAccessibilityInput.value(of: field)
                }
            }
            keepFront = true
            return background(await typeKeys(text, target: target, field: field, before: before))
        case "scope-key":
            guard let key = body["key"] as? String, let modifiers = body["modifiers"] as? [String] else { return .refused("invalid-request") }
            let target: ScopeApplicationIdentity
            do { target = try keyboardTarget() }
            catch let error as ControlError { actionFailureCode = actionFailureCode ?? error.code; return .refused("guard-refused") }
            catch { actionFailureCode = "native-guard-unavailable"; return .refused("guard-refused") }
            await ElectronAccessibility.prepare(pid: target.pid)
            do { _ = try ScopedOSGuard.backgroundFocus(of: target, forText: false) }
            catch let error as ControlError { actionFailureCode = actionFailureCode ?? error.code; return .refused("guard-refused") }
            catch { actionFailureCode = "native-guard-unavailable"; return .refused("guard-refused") }
            let keys = ScopedEventDispatcher(sink: ScopedProcessEventSink(pid: target.pid),
                                              checkInput: { try checkInput(target.pid, $0) }, validate: { afterPost in
                try guardBackground(target, afterPost); _ = try ScopedOSGuard.backgroundFocus(of: target, forText: false)
            })
            keepFront = true
            return background(keys.key(key, modifiers: modifiers))
        case "scope-act":
            // An element of this observation's elements reading, in its app, in the background (ScopedElements).
            guard let ref = body["ref"] as? String, let action = body["action"] as? String,
                  let element = elements?.refs[ref], let app = elements?.application else {
                actionFailureCode = "element-unavailable"; return .refused("guard-refused")
            }
            do { try guardBackground(app, false) }
            catch let error as ControlError { actionFailureCode = actionFailureCode ?? error.code; return .refused("guard-refused") }
            catch { actionFailureCode = "native-guard-unavailable"; return .refused("guard-refused") }
            let point = ["x", "y"].compactMap { (body[$0] as? NSNumber)?.doubleValue }
            let size = ["width", "height"].compactMap { (body[$0] as? NSNumber)?.doubleValue }
            keepFront = true
            if action == "press", let room = element.kakaoSend {
                guard draft?.permitsSend(room) == true else {
                    return .refused("composer-changed")
                }
            }
            let result = await ScopedElements.perform(action, on: element, text: body["text"] as? String,
                                                point: point.count == 2 ? CGPoint(x: point[0], y: point[1]) : nil,
                                                size: size.count == 2 ? CGSize(width: size[0], height: size[1]) : nil,
                                                screens: Self.screens(snap.displays),
                                                beforeDispatch: { try guardBackground(app, false) },
                                                beforeInput: { try checkInput(app.pid, false) },
                                                typeKeys: { text in
                                                    // ScopedElements reads the value back itself.
                                                    background(await typeKeys(text, target: app, field: element.element, before: nil))
                                                })
            if !stopped, action == "set-value", result == .confirmed, let room = element.kakaoComposer,
               room.digest == ScopedElements.textDigest(""), let text = body["text"] as? String, !text.isEmpty,
               let expected = ScopedElements.textDigest(text) {
                kakaoDraft = (app, ProcessInfo.processInfo.systemUptime + 15, .init(room: room, expected: expected, checking: false))
            } else if !stopped, action == "press", result == .dispatchedUnverified, let room = element.kakaoSend {
                kakaoDraft = (app, ProcessInfo.processInfo.systemUptime + 15, .init(room: room, expected: room.digest, checking: true))
            }
            return result
        case "scope-focus-app":
            guard let appId = body["applicationId"] as? String, let app = snap.applications[appId], scopeAllows(app),
                  (try? ScopedApplicationCatalog.identity(pid: app.pid)) == app,
                  let running = NSRunningApplication(processIdentifier: app.pid) else {
                ScopedGuardDiagnostics.record(.focusTarget)
                return .refused("target-changed")
            }
            do {
                try guardOperation(false)
                present(.application(app.pid))
                try guardOperation(false)
                guard try ScopedApplicationCatalog.identity(pid: app.pid) == app else { return .refused("target-changed") }
            } catch { return .refused("guard-refused") }
            // On the first action after approval Control itself may be foreground. In that case yield the explicit
            // request cooperatively; never yield on behalf of another foreground application or force activation.
            if NSApp.isActive && NSWorkspace.shared.frontmostApplication?.processIdentifier == ProcessInfo.processInfo.processIdentifier {
                do { try guardOperation(false) } catch { return .refused("guard-refused") }
                guard ScopedGuardDiagnostics.unchanged((try? ScopedApplicationCatalog.identity(pid: app.pid)) == app, at: .focusRecheck) else { return .refused("target-changed") }
                do { try checkInput(nil, false) } catch { return .refused("guard-refused") }
                NSApp.yieldActivation(to: running)
            }
            // The OS may deny focus or accept without making it visible; a fresh observation confirms the effect.
            do { try checkInput(nil, false) } catch { return .refused("guard-refused") }
            return running.activate(from: NSRunningApplication.current, options: []) ? .dispatchedUnverified : .refused("activation-refused")
        default: return .refused("invalid-request")
        }
    }
}
