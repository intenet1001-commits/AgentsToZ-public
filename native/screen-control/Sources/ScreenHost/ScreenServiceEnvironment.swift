#if os(macOS)
import CoreGraphics
import Foundation
import LocalAuthentication
import Network
import ScreenControlCore

/// The parts of one session that reach the system: the person's own input protection, the injector, the capture and the
/// lock state. The app's are real (`live`); checks pass fakes, so nothing captures the screen, posts an event or asks
/// for a permission.
struct ScreenSessionSystem {
    /// Starts the person's own input protection for one session; nil when it cannot run (no permission, the tap did not
    /// start). Without it nothing is injected (SR-7).
    var inputMonitor: @MainActor () -> PhysicalInputProbe?
    /// The streamer for one session. `physicalInput` is nil for a session that only watches; every input that reaches
    /// this Mac is noted on `marker` (DESIGN 6.7).
    var streamer: @MainActor (_ incoming: MacSession, _ plan: HostSessionPlan, _ physicalInput: PhysicalInputProbe?,
                              _ marker: RemoteInputMarker) -> HostStreamer
    var lockStates: (@Sendable () -> AsyncStream<Bool>)?
    var isUnlocked:@Sendable ()->Bool = {false}

    static var live: ScreenSessionSystem {
        ScreenSessionSystem(
            inputMonitor: {
                guard InputInjector.isAllowed, let monitor = LocalInputMonitor(), monitor.isRunning else { return nil }
                return { monitor.snapshot() }
            },
            streamer: { incoming, plan, physicalInput, marker in
                // The main display first; a version-2 phone may choose another, and input follows it (HostCapture).
                let injector = InputInjector(displayID: CGMainDisplayID())
                // A Mac controller reaches a locked Mac only when the plan opens it (D-3); every input is marked (6.7).
                let path = HostInputPath(plan: plan, marker: marker, locked: { ScreenLock.isLocked })
                let input = physicalInput.map { probe in
                    path.receiver(physicalInput: probe, inject: { injector.inject($0) }, release: { injector.releaseHeld($0) },
                                  type: { injector.injectTextAndReturn($0, physicalInput: $1, lockScreen: ScreenLock.isLocked == true) },
                                  lockScreen: { ScreenLock.isLocked == true })
                }
                let desktop = MarkedDesktopControls(DesktopController(input: input, injector: injector), marker: marker)
                return HostStreamer(connection: incoming.connection, input: input, onDisplay: { input?.releaseHeld(); injector.setDisplay($0.id) },
                                    limits: plan.limits, desktop: desktop, pointerPosition: { injector.currentPointerPosition() },
                                    wakeDisplay: ScreenDisplayWake.request)
            },
            lockStates: ScreenLock.states,isUnlocked:{ScreenLock.isLocked == false})
    }
}

/// The screen port's listener as the service uses it: `ScreenListener` in the app, a plain stream in checks.
protocol ScreenSessionSource: AnyObject, Sendable {
    var sessions: AsyncStream<MacSession> { get }
    func stop()
}

extension ScreenListener: ScreenSessionSource {}

protocol ScreenRegistrationSource: Sendable {
    var outcomes: AsyncStream<RegistrationListener.Outcome> { get }
    func start() async throws -> NWEndpoint.Port
    func stop()
}
extension RegistrationListener: ScreenRegistrationSource {}

/// External boundaries of the public phone enrollment window. Existing private/TestFlight registrations
/// keep their own attestation policy. This route admits only production App Attest for the public app.
struct ScreenPhoneInviteEnvironment: Sendable {
    var currentAuthorization: @Sendable (ScreenCommunityBroker?) async throws -> CommunityAuthorization = { broker in
        guard let broker else { throw RegistrationError.mismatch }
        return try await broker.phoneInviteAuthorization()
    }
    var open: @Sendable (CommunityRegistrationInvite, String) async throws -> Void = { try await CommunityEnrollmentTransport.openCommunityInvitation($0, profile: $1) }
    var check: @Sendable (CommunityRegistrationInvite, RegistrationRecord, Bool) async throws -> Void = { try await CommunityEnrollmentTransport.checkCommunityInvitation($0, record: $1, consume: $2) }
    var close: @Sendable (CommunityRegistrationInvite) async -> Void = { await CommunityEnrollmentTransport.closeCommunityInvitation($0) }
    var verifier: any AppAttestationVerifying = AppAttestVerifier(teamID: "DA8QKAQ2C9", bundleID: "com.intenet.agentstoz.mobile", environment: .production)
}

/// What `ScreenService` reaches outside itself. The app uses `system()`; checks pass memory, temporary folders and fakes,
/// so they never read the keychain, write the main app's status file, open port 52741, capture the screen or post an
/// event.
struct ScreenServiceEnvironment {
    var store: ScreenStore
    var phoneInvite = ScreenPhoneInviteEnvironment()
    var registrationSource: @Sendable (RegistrationWindow, any TranscriptSigner, PreAuthGate, String, RegistrationCode) throws -> any ScreenRegistrationSource = {
        try RegistrationListener(window: $0, signer: $1, gate: $2, nearbyServiceName: $3, privacyCode: $4)
    }
    /// Writes the status file the main app reads (ScreenStatusFile) and reads the system's settings for it.
    var publishesStatus: Bool
    /// Turns off on the app's termination (SR-16).
    var observesTermination: Bool
    /// Turns screen control on by itself at launch when it was kept on (SR-27).
    var resumesKeptOn: Bool
    /// Follows the network while kept on by itself.
    var watchesKeptOnNetwork: Bool
    var flags: ScreenBuildFlags
    var liveness: PushLiveness
    var push: @MainActor (PushLiveness) -> ScreenPush?
    var identity: @MainActor (ScreenStore) throws -> any TranscriptSigner
    /// The person's proof at this Mac with `policy`; false when they cancel.
    var authenticate: @MainActor (_ reason: String, _ policy: LAPolicy) async throws -> Bool
    var sessions: ScreenSessionSystem
    /// The screen port's nearby listener, started.
    var openNearby: @MainActor (_ handshake: MacHandshake, _ gate: PreAuthGate, _ serviceName: String) async throws -> any ScreenSessionSource
    /// The network this Mac is on now, when it can be told apart.
    var currentNetwork: @Sendable () async -> (identity: NetworkIdentity, label: String)?
    /// This Mac's addresses, for a controller's `addressHint`.
    var addresses: @Sendable () -> [String]
    var remoteInputURL: URL
    var powerHoldURL: URL
    var now: @Sendable () -> Date
    var communityDirectoryAuthority:ScreenCommunityAuthority? = ScreenCommunityAuthority.configured
    var openViewer:@MainActor (_ activate:Bool)async throws->Void = {try await ScreenViewerLauncher.open(activate:$0)}
    /// Turns trusted community receiving on by itself once the person allowed it to stay on (Revision 5). Off in checks.
    var resumesTrustedReceiving = false
    /// A runtime-marked build's community resolution, which the 5-second watch follows (Phase 1 B6). nil in a sealed,
    /// unmarked or malformed build, which reads no anchor and has no watch; nil in checks unless one passes a cache.
    var communityTrust: ScreenCommunityTrustCache? = nil
    /// The same build's read-only view of the shared record, for Screen's own confirmation row and the tombstone (Phase 1
    /// C3). nil exactly when `communityTrust` is nil: a sealed, unmarked or malformed Screen reads no record.
    var communityAnchorRecords: ScreenCommunityAnchorKeychain? = nil
    /// This process as `workroom-live-v1` names it (docs/claude/screen-workroom.md): the sidecar trusts the item only while
    /// this process runs. Nil: no item is written, and the one left by an earlier process reads as not running.
    var workroomProcess: @Sendable () -> ScreenWorkroomProcessID? = { ScreenWorkroomProcess.current() }
    /// Whether this Mac's input protection could run (`InputInjector.isAllowed`): without it the Workroom only reads.
    var inputProtectionAvailable: @MainActor () -> Bool = { InputInjector.isAllowed }
    /// Ends the Screen process: the last step when the live item could not be closed (contract (a)). Checks count calls.
    var terminate: @MainActor () -> Void = {}

    /// A runtime-marked Screen's resolution with Screen's own pin (ScreenStore `community-anchor-pin-v1`) installed; nil
    /// for any other build, which installs and reads nothing.
    static func runtimeCommunityTrust(info: [String: Any] = Bundle.main.infoDictionary ?? [:],
                                      cache: ScreenCommunityTrustCache = ScreenCommunityTrust.shared,
                                      store: ScreenStore = ScreenStore()) -> ScreenCommunityTrustCache? {
        guard let trust = ScreenCommunityTrust.runtimeCache(info: info, cache: cache) else { return nil }
        trust.usePin { ScreenCommunityTrustAnchor.pinRead { try store.read("community-anchor-pin-v1") } }
        return trust
    }

    @MainActor
    static func system() -> ScreenServiceEnvironment {
        // First, before anything below reads `ScreenCommunityAuthority.configured`: a runtime build resolves with its pin.
        let communityTrust = runtimeCommunityTrust()
        return ScreenServiceEnvironment(
            store: ScreenStore(), publishesStatus: true, observesTermination: true, resumesKeptOn: true, watchesKeptOnNetwork: true,
            flags: .fromBundle(), liveness: PushLiveness(),
            push: { ScreenPush.fromBundle(liveness: $0) },
            identity: { try $0.identity() },
            authenticate: { reason, policy in
                let context=LAContext()
                context.touchIDAuthenticationAllowableReuseDuration=0
                defer { context.invalidate() }
                do {
                    return try await context.evaluatePolicy(policy, localizedReason: reason)
                } catch let error as LAError where [.userCancel, .appCancel, .systemCancel].contains(error.code) {
                    return false
                }
            },
            sessions: .live,
            openNearby: { handshake, gate, serviceName in
                let listener = try ScreenListener(handshake: handshake, gate: gate, port: NWEndpoint.Port(rawValue: ScreenService.screenPort)!,
                                                  nearbyServiceName: serviceName, accepting: ScreenListenerClasses.screenPort,
                                                  nearbyTXT: ScreenNearbyAdvert.txt)
                do {
                    _ = try await listener.start()
                } catch {
                    listener.stop()
                    throw error
                }
                return listener
            },
            currentNetwork: {
                let reading = await ScreenService.readNetwork()
                return reading.network
            },
            addresses: { ScreenAddressHints.interfaceAddresses() },
            remoteInputURL: RemoteInputMarker.url, powerHoldURL: PowerHold.url, now: { Date() }, resumesTrustedReceiving: true,
            communityTrust: communityTrust, communityAnchorRecords: communityTrust == nil ? nil : ScreenCommunityAnchorKeychain(),
            terminate: { exit(EXIT_FAILURE) })
    }
}

/// What the screen port's nearby advertisement says before any authentication (DESIGN 7.7): the newest session version
/// this Screen speaks, so a Viewer can tell an older Screen apart. Phones ignore it.
public enum ScreenNearbyAdvert {
    public static let txt = ["pv": String(ScreenControlProtocol.version)]
}
#endif
