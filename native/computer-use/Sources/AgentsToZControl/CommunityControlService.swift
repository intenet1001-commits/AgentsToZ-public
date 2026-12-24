import ComputerUseApproval
import ComputerUseControlCore
import AppKit
import Foundation
import CryptoKit
import LocalAuthentication
import Observation
import Security

/// Candidate key and antirollback record belong exclusively to Control's signed Keychain access group.
private enum CommunityControlKeychain {
    static let tag = ControlKeychainQuery.communityCandidateTag
    static func label(profile: String, device: String, agent: String?) -> String { "agentstoz-community-candidate profile=\(profile) device=\(device) agent=\(agent ?? "none")" }
    /// The binding item, named in Control's own group (ControlKeychainQuery).
    static var query: [String: Any] { ControlKeychainQuery.binding }
    /// Every failure is `community-store-unavailable` to a caller; only the first load tells a lock apart (CommunityStoreLoad).
    static func read() throws -> CommunityControlBinding? {
        do { return try CommunityBindingStore.read() } catch { throw ControlError.refuse("community-store-unavailable") }
    }
    static func write(_ binding: CommunityControlBinding) throws {
        guard binding.valid else { throw ControlError.refuse("community-store-unavailable") }
        let data = try JSONEncoder().encode(binding)
        let update = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return }
        guard update == errSecItemNotFound else { throw ControlError.refuse("community-store-unavailable") }
        var item = query; item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw ControlError.refuse("community-store-unavailable") }
    }
    static func key(for binding: CommunityControlBinding) throws -> SecKey {
        // Never regenerate a missing key after the record exists, including after a partial prepare.
        guard let found = try ComputerUseApproval.standingKey(tag: tag),
              found.label == label(profile: binding.profileID, device: binding.deviceID, agent: binding.agentDeviceID),
              CommunityControlLease.encodeURL(try ComputerUseApproval.publicPoint(of: found.key)) == binding.publicKey else {
            throw ControlError.refuse("community-key-lost")
        }
        return found.key
    }
    static func prepare(profile: String, device: String, agentDevice: String, admission: CommunityAnchorAdmission) throws -> CommunityControlBinding {
        if let binding = try read() {
            guard binding.profileID == profile, binding.deviceID == device, binding.agentDeviceID == agentDevice else { throw ControlError.refuse("community-binding-refused") }
            try admission.check(binding)
            _ = try key(for: binding); return binding
        }
        let expected = label(profile: profile, device: device, agent: agentDevice)
        let key: SecKey
        if let orphan = try ComputerUseApproval.standingKey(tag: tag) {
            // A crash between key creation and record save leaves only a candidate, never authority.
            guard orphan.label == expected else { throw ControlError.refuse("community-binding-refused") }
            key = orphan.key
        } else {
            // Same non-presence Secure Enclave attributes as a standing key, but a distinct tag and NO allowance.
            key = try ComputerUseApproval.makeStandingKey(tag: tag, label: expected)
        }
        let binding = CommunityControlBinding(profileID: profile, deviceID: device,
            publicKey: CommunityControlLease.encodeURL(try ComputerUseApproval.publicPoint(of: key)), agentDeviceID: agentDevice,
            anchorDigest: admission.anchorDigest)
        try write(binding); return binding
    }
    /// Only 「내 커뮤니티 연결 해제」, after its tombstone committed (Phase 1 C2): the binding names the anchor it was prepared
    /// under, so it cannot outlive that anchor. False when it could not be removed.
    static func delete() -> Bool {
        let status = SystemControlKeychainItems().delete(ControlKeychainQuery.binding)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}

/// The two anchor prompts (Phase 1 C2), a fresh LAContext each: Touch ID or a paired Watch to connect (never the password a
/// remote-desktop visitor could type), the device owner (password allowed) to leave.
enum CommunityAnchorPrompt {
    static func laPolicy(_ policy: CommunityAnchorAuthenticationPolicy) -> LAPolicy {
        switch policy {
        case .biometricsOrWatch: .deviceOwnerAuthenticationWithBiometricsOrWatch
        case .deviceOwner: .deviceOwnerAuthentication
        }
    }
    static func authenticate(_ reason: String, _ policy: CommunityAnchorAuthenticationPolicy) async -> Bool {
        let context = LAContext()
        return await withCheckedContinuation { continuation in
            context.evaluatePolicy(laPolicy(policy), localizedReason: reason) { ok, _ in continuation.resume(returning: ok) }
        }
    }
}

/// What the person sees in Control: one line and at most one button.
enum CommunityConnection: Equatable { case notRegistered, on, off, unavailable }

@MainActor @Observable
final class CommunityControlService {
    static let shared = CommunityControlService()
    private var state: CommunityControlState?
    /// Whether this process has read the binding item (R2, 2026-11-10). A locked first read leaves it unread and the next
    /// request reads again; any other read failure and every deliberate fail-closed fence below is permanent.
    @ObservationIgnored private var store = CommunityStoreLoad()
    private(set) var connection: CommunityConnection = .notRegistered
    private(set) var problem: String?
    /// Phase 1 C1–C2. A proposal is only ever shown in Control's own review window, which the person opens; nothing about
    /// a proposal opens, raises or activates a window.
    /// `entitled` is wrapped so the SecTask read happens only when a runtime build asks, never in a sealed one.
    private let anchorBook = CommunityAnchorBook(mode: CommunityControlService.anchorMode, keychain: CommunityControlAnchorKeychain(),
        entitled: { CommunityControlTrust.entitled() }, forget: { CommunityControlTrust.shared.forget() })
    private(set) var anchorProposal: CommunityAnchorProposal?
    private(set) var anchorProblem: String?
    private(set) var anchorResetOffered = false
    private(set) var anchorPrompting = false
    private init() {
        loadStore()
        publish()
    }
    /// One bounded attempt to read the binding item while it is unread (CommunityStoreLoad.retryInterval).
    private func loadStore() {
        store.load(tick: ProcessInfo.processInfo.systemUptime) {
            if let binding = try CommunityBindingStore.read() { state = CommunityControlState(binding: binding) }
        }
    }
    func handle(_ request: CommunityControlRequest, owner: ControlOwner) -> Data {
        guard ProcessGeneration.alive(owner) else { return ControlResponse.failure(.refuse("owner-unavailable")) }
        // One resolution per request: a runtime build reads the anchor's generation once here; a sealed one reads nothing.
        CommunityControlTrust.shared.beginRequest()
        defer { CommunityControlTrust.shared.endRequest(); publish() }
        syncStoredFence()
        do { return try run(request, owner: owner) }
        catch let e as ControlError { return ControlResponse.failure(e) }
        catch { return ControlResponse.failure(.refuse("community-authorization-refused")) }
    }
    /// The Keychain record is the authority for the person's off. Another Control process (the settings window opened
    /// from Finder) may have written it after this process loaded, so every request adopts it first. An unreadable
    /// store (a locked Mac) keeps this process's own state: reading can raise a fence, never lift one. A store not read
    /// yet (the first read found the keychain locked) is read now instead, and what it holds is the starting state.
    private func syncStoredFence() {
        switch store.phase {
        case .failed: return
        case .unread: loadStore()
        case .loaded:
            guard let stored = try? CommunityControlKeychain.read() else { return }
            if let state { state.adoptOffFence(from: stored) } else { state = CommunityControlState(binding: stored) }
        }
    }
    /// For the settings window and the menu: read the stored record again, then publish one state.
    func refreshConnection() { syncStoredFence(); publish() }
    private func publish() {
        let next: CommunityConnection
        if !store.loaded { next = .unavailable }
        else if let state, state.binding.revision > 0 { next = (state.status["localOff"] as? Bool) == true ? .off : .on }
        else { next = .notRegistered }
        if next != connection { connection = next }
    }
    /// 「커뮤니티 연결 끄기」: the person's explicit switch. It is the same durable fence as before; turning back on needs a
    /// new revision the management device approves (Viewer → 「커뮤니티 기기 등록·승인」).
    func turnOffByPerson() {
        do { try disable(); problem = nil }
        catch { problem = "커뮤니티 연결을 이 실행에서는 끊었지만 저장 결과를 확인하지 못했습니다. Control을 다시 연 뒤 상태를 확인하세요." }
        publish()
    }
    func dismissProblem() { problem = nil }
    /// Opens AgentsToZ Viewer, whose 「커뮤니티 기기 등록·승인」 registers this Mac or asks to turn the connection back on. Only
    /// the installed, signed copy at its fixed place (ControlViewerLaunch, 2026-11-09): never the copy LaunchServices names for
    /// the bundle id, which can be the one carried inside AgentsToZ_byCS.app. Nothing is quit.
    func openViewer() {
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: ControlViewerLaunch.bundleIdentifier)
            .filter { !$0.isTerminated }.map { $0.bundleURL?.resolvingSymlinksInPath() }
        let decision = ControlViewerLaunch.decide(home: FileManager.default.homeDirectoryForCurrentUser,
            exists: { FileManager.default.fileExists(atPath: $0.path) },
            plain: { $0.standardizedFileURL == $0.resolvingSymlinksInPath().standardizedFileURL },
            signed: { HelperSigning.bundle(at: $0, satisfies: ControlViewerLaunch.requirement) }, running: running)
        switch decision {
        case .notInstalled: problem = ControlViewerLaunch.notInstalledLine
        case .otherRunning: problem = ControlViewerLaunch.otherRunningLine
        case .open(let app):
            let launch = NSWorkspace.OpenConfiguration()
            launch.activates = true; launch.createsNewApplicationInstance = false; launch.arguments = []; launch.promptsUserIfNeeded = false
            problem = nil
            Task { [weak self] in
                do { _ = try await NSWorkspace.shared.openApplication(at: app, configuration: launch) }
                catch { self?.problem = ControlViewerLaunch.failedLine }
            }
        }
    }
    /// This build's anchor mode. The QA build has none, so it never reads an anchor.
    private static var anchorMode: CommunityControlTrustMode {
#if CONTROL_COMMUNITY_QA
        .none
#else
        CommunityControlTrustAnchor.mode(info: Bundle.main.infoDictionary ?? [:])
#endif
    }
    /// This build's trust for the gate. A sealed or unmarked build answers from its Info.plist with no keychain read.
    private static var anchorTrust: CommunityAnchorTrust {
#if CONTROL_COMMUNITY_QA
        .none
#else
        CommunityAnchorTrust(CommunityControlTrust.resolution(info: Bundle.main.infoDictionary ?? [:]))
#endif
    }
    private func run(_ request: CommunityControlRequest, owner: ControlOwner) throws -> Data {
        let admission = try CommunityAnchorGate.decide(op: request.operation, trust: Self.anchorTrust)
        switch request.operation {
        case "community-status":
            return ControlResponse.success(CommunityStatusResponse.make(authority: CommunityControlAuthority.configured,
                                                                        storeAvailable: store.loaded, binding: state?.status))
        case "community-disable":
            try disable(); return ControlResponse.success(["disabled": true])
        case "community-anchor-status":
            publishAnchor()
            return ControlResponse.success(anchorBook.status(now: nowMs()))
        case "community-anchor-propose":
            // Opens nothing: the proposal waits in Control's review window for the person (C2).
            guard let proposalId = request.body["proposalId"] as? String else { throw ControlError.invalid }
            defer { publishAnchor() }
            return ControlResponse.success(try anchorBook.propose(proposalId: proposalId, anchor: request.body["anchor"], now: nowMs()))
        case "community-receive-status":
            return ControlResponse.success(try CommunityReceiveService.shared.status(owner: owner, legacyRestricted: request.body["legacyRestricted"] as? Bool ?? true,
                                                                                    version: request.receiveStatusVersion))
        case "community-receive-restrict":
            guard let change = request.body["change"] as? [String: Any] else { throw ControlError.invalid }
            return ControlResponse.success(try CommunityReceiveService.shared.restrict(change, owner: owner))
        case "community-receive-review":
            guard let id = request.body["requestId"] as? String, let revision = CommunityControlLease.integer(request.body["expectedRevision"]),
                  let change = request.body["change"] as? [String: Any] else { throw ControlError.invalid }
            return ControlResponse.success(try CommunityReceiveService.shared.review(requestID: id, expected: revision, raw: change, owner: owner))
        case "community-receive-review-status":
            guard let id = request.body["reviewId"] as? String else { throw ControlError.invalid }
            return ControlResponse.success(CommunityReceiveService.shared.reviewStatus(id, owner: owner))
        case "community-prepare":
            guard store.loaded, let authority = CommunityControlAuthority.configured,
                  let profile = request.body["profileId"] as? String, profile == authority.profileID,
                  let device = request.body["deviceId"] as? String, let agentDevice = request.body["agentDeviceId"] as? String else { throw ControlError.refuse("community-not-configured") }
            let binding = try CommunityControlKeychain.prepare(profile: profile, device: device, agentDevice: agentDevice, admission: admission)
            // Repeated preparation never replaces a current state, lease, off fence or candidate.
            if state == nil { state = CommunityControlState(binding: binding) }
            return ControlResponse.success(["controlKey": binding.publicKey, "profileId": profile, "deviceId": device, "agentDeviceId": agentDevice, "candidateOnly": true])
        case "community-install", "community-refresh":
            guard store.loaded, let authority = CommunityControlAuthority.configured, let state,
                  let requestID = request.body["requestId"] as? String,
                  let envelope = request.body["envelope"] as? [String: Any] else { throw ControlError.refuse("community-not-prepared") }
            guard request.operation != "community-refresh" || state.binding.revision > 0 else { throw ControlError.refuse("community-not-enrolled") }
            try admission.check(state.binding)
            let lease = try CommunityControlLease.verify(envelope: envelope, requestID: requestID, authority: authority, now: nowMs())
            let key = try CommunityControlKeychain.key(for: state.binding)
            // A refresh whose reply arrived after a newer one is answered with installed:false; the newer lease stays active.
            let installed = try state.install(lease, localPublicKey: CommunityControlLease.encodeURL(try ComputerUseApproval.publicPoint(of: key)),
                owner: owner, now: nowMs(), tick: ProcessInfo.processInfo.systemUptime,
                allowSuperseded: request.operation == "community-refresh", save: CommunityControlKeychain.write)
            if let pinned = CommunityAnchorGate.activation(op: request.operation, admission: admission, installed: installed) {
                Self.activateAnchor(digest: pinned.digest, adoption: pinned.adoption)
            }
            return ControlResponse.success(["installed": installed, "revision": lease.revision, "expiresAt": lease.expiresAt])
        case "community-authorize":
            guard store.loaded, let state, let name = request.body["capability"] as? String,
                  let capability = CommunityControlCapability(rawValue: name) else { throw ControlError.refuse("community-not-authorized") }
            try admission.check(state.binding)
            _ = try CommunityControlKeychain.key(for: state.binding)
            let lease = try state.authorize(capability, owner: owner, now: nowMs(), tick: ProcessInfo.processInfo.systemUptime,
                personHoldsControl: (capability == .agentSettings || capability == .browser) && ScopedControlShared.service.state.grant?.person == true)
            return ControlResponse.success(["authorized": true, "capability": capability.rawValue, "communityId": lease.communityID,
                "profileId": lease.profileID, "deviceId": lease.deviceID, "revision": lease.revision,
                "expiresAt": lease.expiresAt, "desktopGrant": false])
        case "community-sign":
            guard store.loaded, let state, let authority = CommunityControlAuthority.configured,
                  let purpose = request.body["purpose"] as? String, let payload = request.body["payload"] as? [String: Any],
                  let kind = payload["kind"] as? String, let community = state.binding.communityID,
                  let enrollment = state.binding.enrollmentID else { throw ControlError.refuse("community-not-enrolled") }
            try admission.check(state.binding)
            let capability = try CommunityComponentProof.capability(purpose)
            guard state.mayRefresh(capability) else { throw ControlError.refuse("community-not-authorized") }
            let key = try CommunityControlKeychain.key(for: state.binding)
            if kind == "access" {
                let bytes = try CommunityComponentProof.accessBytes(payload, communityID: community, enrollmentID: enrollment, purpose: purpose, now: nowMs())
                if (payload["request"] as? [String: Any])?["operation"] as? String != "component-status" {
                    _ = try state.authorize(capability, owner: owner, now: nowMs(), tick: ProcessInfo.processInfo.systemUptime, personHoldsControl: false)
                }
                let signature = try CommunityComponentProof.sign(Data("agentstoz.community-access.request/v2\0".utf8) + bytes, key: key)
                return ControlResponse.success(["publicKey": state.binding.publicKey, "payload": CommunityControlLease.encodeURL(bytes), "signature": CommunityControlLease.encodeURL(signature)])
            }
            let own = try state.authorize(capability, owner: owner, now: nowMs(), tick: ProcessInfo.processInfo.systemUptime, personHoldsControl: false)
            let bytes: Data
            if kind == "relay-bind" { bytes = try CommunityComponentProof.relayBytes(payload, authority: authority, own: own, purpose: purpose, now: nowMs()) }
            else if kind == "mobile-host-handshake" { bytes = try CommunityComponentProof.mobileHostHandshakeMessage(payload, authority: authority, own: own, purpose: purpose, now: nowMs()) }
            else if kind == "handshake" { bytes = try CommunityComponentProof.handshakeMessage(payload, authority: authority, own: own, purpose: purpose, now: nowMs()) }
            else if kind == "approval-challenge", purpose == "mobile-agent" { bytes = try CommunityComponentProof.approvalChallengeBytes(payload, ownDeviceID: own.deviceID, now: nowMs()) }
            else { throw ControlError.invalid }
            return ControlResponse.success(["publicKey": state.binding.publicKey, "signature": CommunityControlLease.encodeURL(try CommunityComponentProof.sign(bytes, key: key))])
        default: throw ControlError.invalid
        }
    }
    // MARK: Phase 1 C2 — the person's window only

    /// The pending proposal for the review window, the menu count and the update check. Reads no keychain.
    func publishAnchor() {
        let next = anchorBook.pending(now: nowMs())
        if next != anchorProposal { anchorProposal = next }
    }
    var anchorProposalPending: Bool { publishAnchor(); return anchorProposal != nil }
    /// Whether this build is runtime-marked: an Info.plist read only. The app delegate's once-a-second tick, the menu, the
    /// update check and reopen ask through `runtimeAnchorProposalPending`, so a sealed or unmarked Control does not create
    /// this service at launch (its init reads the binding item; a read on a locked Mac used to mark the store unavailable
    /// until Control restarts — the owner-review finding of 2026-11-10 — and still costs a keychain read per tick).
    static let anchorsInThisBuild: Bool = anchorMode == .runtime
    /// False without touching `shared` unless the build is runtime-marked.
    static var runtimeAnchorProposalPending: Bool { anchorsInThisBuild && shared.anchorProposalPending }
    /// For the settings window: whether 「내 커뮤니티 연결 해제」 is offered (a runtime build whose record is provisional or
    /// active). A sealed or unmarked build reads nothing.
    func refreshAnchor() {
        publishAnchor()
        let offered = anchorBook.resetOffered()
        if offered != anchorResetOffered { anchorResetOffered = offered }
    }
    func dismissAnchorProblem() { anchorProblem = nil }
    /// 「거절」: nothing is written.
    func declineAnchor(_ proposalId: String) { anchorBook.decline(proposalId, now: nowMs()); anchorProblem = nil; publishAnchor() }
    /// 「연결」: one Touch ID or Watch prompt naming the host and check code. After it the record is read again; nothing is
    /// written unless it is still the one the prompt named.
    func confirmAnchor(_ proposalId: String) async {
        guard !anchorPrompting else { return }
        switch anchorBook.beginConfirm(proposalId, now: nowMs()) {
        case .failure(let refusal): anchorProblem = refusal.line; publishAnchor(); return
        case .success(let ticket):
            anchorPrompting = true
            let authenticated = await CommunityAnchorPrompt.authenticate(ticket.reason, ticket.policy)
            anchorPrompting = false
            switch anchorBook.finishConfirm(ticket, authenticated: authenticated, now: nowMs()) {
            case .confirmed: anchorProblem = nil
            case .cancelled: anchorProblem = nil
            case .refused(let refusal): anchorProblem = refusal.line
            case .reset: break
            }
            refreshAnchor()
        }
    }
    /// 「내 커뮤니티 연결 해제」, after the settings window's confirmation: one prompt that allows the password, then the
    /// tombstone. Only once it committed: off, Control's pin, the binding, the candidate key, any pending proposal.
    func resetAnchor() async {
        guard !anchorPrompting else { return }
        switch anchorBook.beginReset(now: nowMs()) {
        case .failure(let refusal): anchorProblem = refusal.line; refreshAnchor(); return
        case .success(let ticket):
            anchorPrompting = true
            let authenticated = await CommunityAnchorPrompt.authenticate(ticket.reason, ticket.policy)
            anchorPrompting = false
            var bindingGone = false
            let steps = CommunityAnchorResetSteps(disable: { try? self.disable() },
                deleteBinding: { bindingGone = CommunityControlKeychain.delete() },
                deleteCandidateKey: { try? ComputerUseApproval.deleteStandingKey(tag: CommunityControlKeychain.tag) })
            switch anchorBook.finishReset(ticket, authenticated: authenticated, now: nowMs(), steps: steps) {
            case .reset:
                state = nil; store.settle(failed: !bindingGone)
                anchorProblem = bindingGone ? nil : "연결은 해제했지만 이 Mac의 커뮤니티 등록 기록을 지우지 못했습니다. Control을 다시 연 뒤 확인하세요."
            case .cancelled: anchorProblem = nil
            case .refused(let refusal): anchorProblem = refusal.line
            case .confirmed: break
            }
            refreshAnchor(); publish()
        }
    }

    /// provisional → active once a lease verified under the pinned anchor is installed. A failed compare-and-swap leaves it
    /// provisional for the next install or refresh; nothing here changes the answer.
    private static func activateAnchor(digest: String, adoption: Int64) {
        let keychain = CommunityControlAnchorKeychain()
        guard case .record(let record) = keychain.readRecord() else { return }
        let decision = CommunityControlTrustAnchor.transition(record, .activate(digest: digest, adoption: adoption, now: nowMs()))
        guard case .write = decision else { return }
        _ = try? keychain.commit(decision)
    }
    /// A local stop/off cannot be undone by refreshing the same signed policy. A new owner-reviewed revision is needed.
    func disable() throws {
        try store.require("community-store-unavailable")
        // A settings-window process may hold a record older than the background service's last install. Fence the newest
        // stored record so an older revision is never written back over it.
        if let stored = try? CommunityControlKeychain.read(), state.map({ !$0.binding.sameRegistration(stored)
            || stored.revision > $0.binding.revision || stored.disabledThroughRevision > $0.binding.disabledThroughRevision }) ?? true {
            state = CommunityControlState(binding: stored)
        }
        guard let state else { return }
        do { try state.disable(save: CommunityControlKeychain.write) }
        catch {
            // If the record cannot commit, delete the private candidate as a second durable fail-closed fence.
            try? ComputerUseApproval.deleteStandingKey(tag: CommunityControlKeychain.tag)
            store.fail()
            throw ControlError.refuse("community-disable-unconfirmed")
        }
    }
    func end(owner: ControlOwner) { CommunityReceiveService.shared.end(owner: owner); state?.end(owner: owner) }
    /// A common communication certificate never substitutes for the separately approved full desktop allowance.
    func receiveContext(owner: ControlOwner) throws -> CommunityReceiveContext {
        let admission = try CommunityAnchorGate.decide(op: CommunityAnchorGate.receiveContext, trust: Self.anchorTrust)
        loadStore()
        guard store.loaded, let state, let stored = try CommunityControlKeychain.read(),
              ScopedControlShared.service.standingForReception() else { throw ControlError.refuse("receive-not-authorized") }
        state.adoptOffFence(from: stored)
        guard state.binding.matchesReceivingRegistration(stored) else { throw ControlError.refuse("receive-not-authorized") }
        try admission.check(state.binding)
        _ = try CommunityControlKeychain.key(for: state.binding)
        let lease = try state.authorize(.agentCommunicate, owner: owner, now: nowMs(), tick: ProcessInfo.processInfo.systemUptime, personHoldsControl: false)
        let bytes = try JSONSerialization.data(withJSONObject: [lease.profileID, lease.communityID, lease.enrollmentID, lease.deviceID, lease.controlKey, lease.keyEpoch], options: [.withoutEscapingSlashes])
        let key = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        return CommunityReceiveContext(bindingKey: key, communityID: lease.communityID, profileID: lease.profileID, deviceID: lease.deviceID, revision: lease.revision, expiresAt: lease.expiresAt)
    }
    /// A failed negative write cannot revive the old positive record after a restart.
    func receiveStorageFailed() {
        try? state?.disable(save: CommunityControlKeychain.write)
        try? ComputerUseApproval.deleteStandingKey(tag: CommunityControlKeychain.tag)
        store.fail()
        publish()
    }
}
