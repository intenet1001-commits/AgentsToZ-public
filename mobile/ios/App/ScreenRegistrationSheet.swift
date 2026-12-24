import CryptoKit
import DeviceCheck
import Network
import ScreenControlCore
import SwiftUI
import UIKit

/// Registers this device with a Mac for screen control (DESIGN 「켜기와 기기 등록」): the QR from AgentsToZ Screen,
/// a new Face ID key, an App Attest attestation, the six digits to compare, and the person at the Mac approves.
struct ScreenRegistrationSheet: View {
    let invite: RegistrationInvite
    /// True from the first step (device key) until the registration ends: a QR handed over meanwhile must not replace it.
    var busy: Binding<Bool> = .constant(false)
    var registered: (SavedScreenMac) throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var deviceName = UIDevice.current.name
    @State private var authentication: ScreenDeviceAuthentication = .deviceOwner
    @State private var phase = Phase.ready
    @State private var registrationTask: Task<Void, Never>?
    @State private var contactStage = ContactStage.preparing
    /// The Mac just registered, so its 「알림 받기」 can be turned on before the sheet closes.
    @State private var registeredMac: SavedScreenMac?
    @State private var alertNotice: String?
    @State private var subscribing = false

    private enum ContactStage: Equatable { case preparing, nearby, relay, registering, decision }

    enum Phase: Equatable {
        case ready, working(String), comparing(String), done, failed(String)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Label(invite.macName, systemImage: "desktopcomputer").font(.headline)
                    Text(invite.nearbyRegistrationService == nil ? "\(invite.hostName) · \(invite.address)" : "근거리 직접 연결" + (invite.registrationRelay == nil ? "" : " · 인터넷 연결 가능"))
                        .font(.caption).foregroundStyle(.secondary)
                }
                switch phase {
                case .ready:
                    Section {
                        TextField("이 기기 이름", text: $deviceName)
                        Picker("연결 인증", selection: $authentication) {
                            Text("기기 암호 또는 생체 인증").tag(ScreenDeviceAuthentication.deviceOwner)
                            Text("생체 인증만").tag(ScreenDeviceAuthentication.biometricsOnly)
                        }
                        Button("이 기기 등록") { registrationTask = Task { await register() } }
                            .disabled(invite.purpose != .device || !RegistrationInvite.isShowableName(deviceName))
                    } footer: {
                        Text("연결할 때마다 선택한 방식으로 승인합니다. 「기기 암호 또는 생체 인증」으로 등록하면 홈의 「기기 암호도 허용」을 켰을 때 워크룸 열기에서도 기기 암호를 받습니다. 인증 방식을 바꾸려면 Mac의 새 QR로 다시 등록한 뒤, Mac의 등록 기기 목록에서 이전 등록을 해지해 주세요. 등록 시각으로 구분할 수 있습니다.")
                        if invite.nearbyRegistrationService != nil, invite.registrationRelay == nil {
                            Text("이 QR은 근거리에서 등록합니다. Mac과 iPhone·iPad의 Wi‑Fi를 켜고 가까이에서 등록하세요. 5G만으로 등록할 수는 없습니다. " + Self.outsideLine(pushEnabled: ScreenPushConfig.isEnabled))
                        }
                    }
                case .working(let step):
                    Section { ProgressView(step) }
                case .comparing(let sas):
                    Section {
                        Text(sas.prefix(3) + " " + sas.suffix(3)).font(.system(size: 44, weight: .semibold, design: .monospaced))
                            .frame(maxWidth: .infinity)
                        Text("Mac 화면의 숫자와 같으면 Mac에서 「승인 (Touch ID)」를 누르세요. 다르면 「거절」을 누르세요.")
                    }
                case .done:
                    Section {
                        Label("등록했습니다", systemImage: "checkmark.seal.fill")
                        if ScreenPushConfig.isEnabled, let mac = registeredMac {
                            let subscription = ScreenPushCenter.shared.subscriptionState(for: mac)
                            if subscription == .stored {
                                Label(subscription.detail, systemImage: "bell.badge")
                            } else {
                                let buttonTitle = subscription == .needsRenewal ? subscription.actionTitle(method: BiometricApproval.methodName) : Self.alertButtonTitle
                                Button(buttonTitle, systemImage: "bell") {
                                    subscribing = true
                                    Task { alertNotice = await ScreenPushCenter.shared.subscribe(mac); subscribing = false }
                                }
                                .disabled(subscribing)
                                .accessibilityIdentifier("registeredMacAlerts")
                            }
                            if let alertNotice { Text(alertNotice).font(.caption) }
                        }
                        Button("닫기") { dismiss() }
                    } footer: {
                        if ScreenPushConfig.isEnabled {
                            Text(Self.alertFooter)
                        }
                    }
                case .failed(let message):
                    Section {
                        Text(message)
                        Button("닫기") { dismiss() }
                    } footer: {
                        Text("다시 하려면 Mac \(ScreenMacsSection.macQRPlace)로 새 QR을 띄우세요. QR은 한 번만 쓸 수 있습니다.")
                    }
                }
            }
            .navigationTitle("Mac 화면 등록")
            .toolbar { Button("닫기") { dismiss() } }
            .interactiveDismissDisabled(isUnderWay)
            .onChange(of: isUnderWay, initial: true) { _, underWay in busy.wrappedValue = underWay }
            .onDisappear { busy.wrappedValue = false; registrationTask?.cancel(); registrationTask = nil }
        }
    }

    private var isFailed: Bool { if case .failed = phase { true } else { false } }
    private var isUnderWay: Bool { phase != .ready && phase != .done && !isFailed }

    private func register() async {
        do {
            // Recheck at the action boundary before creating any key, contacting App Attest or opening a transport.
            try invite.requireDeviceRegistration()
            phase = .working("기기 키를 만드는 중…")
            let deviceKey = try FaceIDApprovedSigner.createDeviceKey(authentication: authentication)
            let publicKey = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: deviceKey).publicKey
            let record = try RegistrationRecord(macFingerprint: invite.macFingerprint, codeID: invite.code.id,
                                                devicePublicKey: publicKey, deviceName: deviceName, deviceModel: Self.model)
            phase = .working("이 앱이 정품인지 확인하는 중…")
            let attestService = DCAppAttestService.shared
            guard attestService.isSupported else { return phase = .failed("이 기기는 App Attest를 지원하지 않아 등록할 수 없습니다.") }
            let keyID = try await attestService.generateKey()
            let attestation = try await attestService.attestKey(keyID, clientDataHash: record.attestationClientDataHash)
            guard let keyIDData = Data(base64Encoded: keyID) else { return phase = .failed("App Attest 키를 읽지 못했습니다.") }
            let transport: any ScreenFrameTransport
            if let nearby = invite.nearbyRegistrationService {
                contactStage = .nearby
                phase = .working("가까운 Mac을 찾는 중…")
                do { transport = try await ScreenNearby.open(serviceName: nearby, maxFrame: 16 * 1024) }
                catch {
                    guard let relay = invite.registrationRelay else { throw error }
                    contactStage = .relay
                    phase = .working("인터넷으로 Mac을 찾는 중…")
                    transport = try await ScreenRelayTransport.open(route: relay, purpose: .registration)
                }
            } else {
                contactStage = .nearby
                phase = .working("같은 네트워크에서 Mac을 찾는 중…")
                guard let port = NWEndpoint.Port(rawValue: invite.registrationPort) else { throw RegistrationError.malformed }
                transport = try await ScreenClient.open(to: .hostPort(host: .init(invite.address), port: port), maxFrame: 16 * 1024)
            }
            // Fallback above happens only while opening; never resend a QR proof after an uncertain registration.
            let registrationTransport: any ScreenFrameTransport = invite.nearbyRegistrationService == nil ? transport
                : RegistrationPrivacyTransport(over: transport, code: invite.code, role: .device)
            contactStage = .registering
            phase = .working("Mac에 등록을 요청하는 중…")
            let mac = try await RegistrationClient.register(
                over: registrationTransport, record: record, code: invite.code, attestation: attestation, attestationKeyID: keyIDData,
                showSAS: { sas in await MainActor.run { contactStage = .decision; phase = .comparing(sas) } })
            let saved = SavedScreenMac(id: mac.fingerprint.map { String(format: "%02x", $0) }.joined(), macName: invite.macName,
                                       macPublicKey: mac.publicKey.x963Representation, hostName: invite.hostName,
                                       address: invite.address, port: invite.screenPort, deviceKey: deviceKey,
                                       deviceName: deviceName, registeredAt: Date(),
                                       nearbyService: invite.nearbyScreenService, relay: invite.screenRelay,
                                       authentication: authentication)
            try Task.checkCancellation()
            try registered(saved)
            registeredMac = saved
            phase = .done
        } catch {
            if contactStage == .nearby, case TransportError.timedOut = error {
                phase = .failed("근거리에서 Mac을 찾지 못했습니다. 두 기기의 Wi‑Fi와 iPhone·iPad의 AgentsToZ 로컬 네트워크 권한을 확인하세요. 5G만 사용 중이면 Mac과 같은 Wi‑Fi에 연결하고 새 QR로 등록해 주세요.")
            } else if contactStage == .relay, case TransportError.timedOut = error {
                phase = .failed("인터넷 중계로 Mac을 찾지 못했습니다. Mac의 자체 중계 연결 상태와 등록 QR을 확인해 주세요. 등록 요청을 다시 보내지는 않았습니다.")
            } else if contactStage == .decision, case TransportError.timedOut = error {
                phase = .failed("Mac의 등록 승인 시간이 지났습니다. Mac에서 실제 등록 여부를 확인한 뒤 필요하면 새 QR로 시작해 주세요.")
            } else {
                phase = .failed(Self.message(for: error))
            }
        }
    }

    /// The finished registration's 「알림 받기」 button, named by the same title wherever a sentence points to it.
    static var alertButtonTitle: String { "이 Mac의 \(CommunityApprovalGuide.phoneAlertAction) · \(BiometricApproval.methodName)" }
    /// Outside (5G) a registered Mac opens over the community (Cloudflare) route once this phone watches it, not over a
    /// private network: the footer used to send the person to set up Cloudflare private networking (2026-11-09).
    static let outsideRoute = "밖(5G)에서는 커뮤니티(Cloudflare) 연결로 엽니다."
    /// The 「알림 받기」 button exists only in a build with the push relay, so only that build names it.
    static func outsideLine(pushEnabled: Bool) -> String {
        pushEnabled ? outsideRoute + " 등록이 끝나면 나오는 「\(alertButtonTitle)」를 켜 두세요." : outsideRoute
    }

    /// Why 「알림 받기」 matters right after registering: only a phone that turned it on watches this Mac, so only then does
    /// the Mac take other devices' internet (Cloudflare) connections (ScreenHost `PushLiveness.isWatching`).
    static let alertFooter = "「\(CommunityApprovalGuide.phoneAlertAction)」를 켜야 이 기기가 이 Mac의 연결 알림을 받고 원격으로 끊을 수 있습니다. "
        + "그래야 이 Mac이 다른 Mac·기기의 인터넷(Cloudflare) 연결을 받습니다. 나중에 Mac 목록의 ⋯ 메뉴에서도 켤 수 있습니다."

    static func message(for error: Error) -> String {
        switch error {
        case RegistrationError.wrongPurpose: "Mac 컨트롤러 전용 QR은 이 기기를 등록하는 데 사용할 수 없습니다."
        case RegistrationError.refused: "Mac에서 거절했거나 QR이 이미 쓰였습니다."
        case RegistrationError.badAcknowledgement, RegistrationError.mismatch: "QR을 띄운 Mac이 답하지 않았습니다. 등록하지 않았습니다."
        case TransportError.timedOut: "Mac이 제때 답하지 않았습니다. Mac의 화면 제어와 QR을 열어 두고, 두 기기의 Wi‑Fi를 켠 채 Mac 가까이에서 등록해 주세요."
        case TransportError.closed, TransportError.failed: "Mac에 연결하지 못했습니다. Mac 화면 제어가 켜져 있고 등록 QR이 아직 열려 있는지 확인해 주세요."
        default: "등록하지 못했습니다: \(error.localizedDescription)"
        }
    }

    /// The hardware model, such as iPad14,1.
    static var model: String {
        var info = utsname()
        uname(&info)
        let machine = withUnsafeBytes(of: &info.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        return RegistrationInvite.isShowableName(machine) ? machine : UIDevice.current.model
    }
}
