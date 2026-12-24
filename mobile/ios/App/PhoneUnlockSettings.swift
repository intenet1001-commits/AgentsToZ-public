import AgentsToZCore
import Foundation
import LocalAuthentication
import ScreenControlCore
import SwiftUI

/// 「기기 암호도 허용」 (owner request 2026-12-20; docs/claude/remote-control.md 「휴대폰 인증 방식」).
///
/// The app never sees, stores, compares or sends the device passcode: iOS asks and checks it under
/// `.deviceOwnerAuthentication`, or a `userPresence` key's ACL. This only chooses which policy a prompt uses, reading the
/// switch at the moment it asks (no LAContext or success is kept between prompts).
enum PhoneUnlock {
    static var store: PhoneUnlockStore { KeychainPhoneUnlockStore.shared }

    /// The mode now. An ON confirmed under other enrolled faces/fingers reads as OFF.
    static var mode: PhoneUnlockMode { PhoneUnlockPolicy.mode(store, currentBiometryState: biometryState) }

    /// No-prompt read of the enrolled-biometrics state; nil when iOS cannot say (e.g. biometry locked out).
    static func biometryState() -> Data? {
        let context = LAContext()
        defer { context.invalidate() }
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else { return nil }
        return context.evaluatedPolicyDomainState
    }

    /// The policy `site` evaluates now for a Screen registration's key; nil keeps that key's own prompt.
    static func policy(at site: PhoneAuthSite, key authentication: ScreenDeviceAuthentication) -> LAPolicy? {
        PhoneUnlockPolicy.policy(at: site, mode, keyAllowsPasscode: authentication == .deviceOwner)
    }

    /// The policy of a site that opens no key (the same-Wi-Fi Workroom reopen).
    static func policy(at site: PhoneAuthSite) -> LAPolicy {
        PhoneUnlockPolicy.policy(at: site, mode, keyAllowsPasscode: nil) ?? .deviceOwnerAuthenticationWithBiometrics
    }

    /// ON: refused unless biometrics can be used now, then a fresh biometric-only prompt with no passcode button.
    static func enable() async -> PhoneUnlockToggle.Outcome {
        await PhoneUnlockToggle.enable(store: store, method: BiometricApproval.methodName, biometryUnavailable: {
            let context = LAContext()
            defer { context.invalidate() }
            var error: NSError?
            guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else {
                return error ?? LAError(.biometryNotAvailable) as NSError
            }
            return nil
        }, confirmBiometrics: {
            let context = LAContext()
            defer { context.invalidate() }
            context.localizedFallbackTitle = ""
            guard try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics,
                                                   localizedReason: "\(BiometricApproval.methodName)가 안 될 때 기기 암호로도 승인하도록 바꿉니다") else {
                throw LAError(.authenticationFailed)
            }
            return context.evaluatedPolicyDomainState
        })
    }

    /// OFF: immediate, no prompt.
    static func disable() -> PhoneUnlockToggle.Outcome { PhoneUnlockToggle.disable(store: store) }
}

/// The switch on the home screen, above 「앱 정보」, and per registered Mac whether the passcode can apply (from the stored
/// registration kind only: no prompt, no key opened).
struct PhoneUnlockSection: View {
    @State private var allowsPasscode = PhoneUnlock.mode == .biometricsOrPasscode
    @State private var busy = false
    @State private var notice: String?
    @State private var macs: [(name: String, passcodeCapable: Bool)] = []
    @AppStorage("screenControl.macDisplayNames") private var displayNamesJSON = "{}"
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        let method = BiometricApproval.methodName
        Section {
            Toggle("기기 암호도 허용", isOn: Binding(get: { allowsPasscode }, set: { change(to: $0) }))
                .disabled(busy)
                .accessibilityIdentifier("allowDevicePasscode")
                // The home toolbar's 「기기 인증」 scrolls to this row: the section sits below the Mac list, out of sight on first launch.
                .id(Self.sectionID)
            if let notice {
                Text(notice).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("allowDevicePasscodeNotice")
            }
            ForEach(Array(macs.enumerated()), id: \.offset) { _, mac in
                LabeledContent(mac.name, value: Self.macLine(passcodeCapable: mac.passcodeCapable, on: allowsPasscode))
                    .font(.footnote)
                    .accessibilityIdentifier("allowDevicePasscodeMac")
            }
        } header: {
            Text(Self.title)
        } footer: {
            Text("\(Self.explanation(method: method)) \(Self.reregistrationHint)")
        }
        .onAppear(perform: reload)
        .onChange(of: scenePhase) { _, phase in if phase == .active { reload() } }
    }

    /// What ON adds, exactly; everything else is unchanged by the switch.
    static func explanation(method: String) -> String {
        "켜면 화면 등록 Mac의 워크룸 열기와 같은 Wi‑Fi 워크룸 다시 열기에서도 \(method)가 안 될 때 이 기기의 암호로 열 수 있습니다. 켤 때는 \(method)가 필요하고, 끄는 것은 바로 됩니다. 암호는 iOS가 확인하며 앱은 알지 못합니다."
    }

    /// Device-neutral: the same words on an iPhone and an iPad (device lane 2026-12-21 showed 「휴대폰 인증」 on an iPad mini).
    static let title = "기기 인증"
    static let sectionID = "phoneUnlockSection"

    /// Plain words, no raw cut-off date: the per-Mac lines above already say which Mac needs a new QR.
    static let reregistrationHint = "예전에 등록했거나 「생체 인증만」으로 등록한 Mac은 기기 암호를 쓰려면 Mac의 새 QR로 다시 등록해야 합니다. 어느 Mac인지는 위 목록에 「다시 등록해야 암호 사용」으로 나옵니다."

    static func macLine(passcodeCapable: Bool, on: Bool) -> String {
        guard passcodeCapable else { return "생체 인증만 · 다시 등록해야 암호 사용" }
        return on ? "워크룸 열기까지 암호 가능" : "화면 보기·알림·원격 차단은 암호 가능"
    }

    private func reload() {
        allowsPasscode = PhoneUnlock.mode == .biometricsOrPasscode
        macs = ScreenMacStore.load().map { mac in
            (ScreenMacDisplayNames.displayName(json: displayNamesJSON, id: mac.id, fallback: mac.macName), mac.authentication == .deviceOwner)
        }
    }

    private func change(to on: Bool) {
        guard !busy, on != allowsPasscode else { return }
        notice = nil
        if !on {
            // Back to the stronger mode: no prompt.
            if case .refused(let reason) = PhoneUnlock.disable() { notice = reason } else { allowsPasscode = false }
            return
        }
        busy = true
        Task {
            let outcome = await PhoneUnlock.enable()
            busy = false
            switch outcome {
            case .on: allowsPasscode = true; notice = nil
            case .off: allowsPasscode = false
            case .refused(let reason): allowsPasscode = false; notice = reason
            }
        }
    }
}
