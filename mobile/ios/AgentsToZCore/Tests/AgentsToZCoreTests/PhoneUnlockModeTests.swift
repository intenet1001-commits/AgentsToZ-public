#if !CORE_CHECKS
@testable import AgentsToZCore
#endif
import Foundation
import LocalAuthentication

/// 「기기 암호도 허용」 (PhoneUnlockMode.swift): OFF is exactly the old per-site behaviour; ON only widens; ON only after a
/// biometric success now; OFF free; biometric-only keys never take the passcode; a change of enrolled biometrics turns it back OFF; nothing cached.
struct PhoneUnlockModeChecks {
    final class MemoryStore: PhoneUnlockStore, @unchecked Sendable {
        var record: PhoneUnlockRecord?
        var failWrite = false
        var writes = 0
        func read() -> PhoneUnlockRecord? { record }
        func write(_ record: PhoneUnlockRecord) throws {
            if failWrite { throw CheckFailure.failed("write") }
            writes += 1
            self.record = record
        }
        func clear() throws { record = nil }
    }

    let enrolled = Data("faces-a".utf8)

    func runAll() async throws {
        try testDefaultIsOff()
        try testOffIsExactlyTheOldPerSitePolicy()
        try await testEnableNeedsAFreshBiometricSuccess()
        try await testEnableIsRefusedWithAReasonWhenBiometricsCannotBeUsed()
        try await testDisableIsImmediateAndNeedsNoPrompt()
        try testOnOnlyWidensAndOnlyWhereTheWorkroomForcedBiometrics()
        try await testAChangedBiometricEnrollmentTurnsItBackOff()
        try await testTheModeIsReadAtEachUse()
    }

    func testDefaultIsOff() throws {
        let store = MemoryStore()
        try checkEqual(PhoneUnlockPolicy.mode(store, currentBiometryState: { enrolled }), .biometricsOnly)
        // An unreadable or unknown record is OFF (fail closed).
        store.record = PhoneUnlockRecord(biometryState: enrolled)
        store.record?.version = 2
        try checkEqual(PhoneUnlockPolicy.mode(store, currentBiometryState: { enrolled }), .biometricsOnly)
    }

    /// What each site evaluated on origin/main before the switch existed (933d9c315): nil = the key's own prompt.
    static func oldPolicy(_ site: PhoneAuthSite, keyAllowsPasscode: Bool?) -> LAPolicy? {
        switch site {
        // ScreenWorkroomConnector.open / .peerEnroll: `policy: .deviceOwnerAuthenticationWithBiometrics` for every key.
        case .workroomOpen, .peerEnroll: return .deviceOwnerAuthenticationWithBiometrics
        // LANWorkroomView `local`: evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics).
        case .lanWorkroomReopen: return .deviceOwnerAuthenticationWithBiometrics
        // FaceIDApprovedSigner.approve(... authentication: mac.authentication) with no policy.
        case .screenConnect, .pushSubscribe, .remoteStop, .livePushBinding: return nil
        // BiometricApproval.request(authentication: mac.authentication): `.deviceOwner` evaluates .deviceOwnerAuthentication.
        case .screenControlOff: return keyAllowsPasscode == true ? .deviceOwnerAuthentication : .deviceOwnerAuthenticationWithBiometrics
        }
    }

    static func keyKinds(_ site: PhoneAuthSite) -> [Bool?] {
        site == .lanWorkroomReopen ? [nil] : [true, false]
    }

    func testOffIsExactlyTheOldPerSitePolicy() throws {
        for site in PhoneAuthSite.allCases {
            for key in Self.keyKinds(site) {
                try checkEqual(PhoneUnlockPolicy.policy(at: site, .biometricsOnly, keyAllowsPasscode: key), Self.oldPolicy(site, keyAllowsPasscode: key))
            }
        }
        // So with the switch OFF a 「기기 암호 또는 생체 인증」 Mac still takes the passcode where it did since 2026-10-27…
        for site: PhoneAuthSite in [.screenConnect, .pushSubscribe, .remoteStop, .livePushBinding, .screenControlOff] {
            try checkTrue(PhoneUnlockPolicy.acceptsPasscode(at: site, .biometricsOnly, keyAllowsPasscode: true))
        }
        // …and the Workroom stays biometric-only.
        for site: PhoneAuthSite in [.workroomOpen, .lanWorkroomReopen, .peerEnroll] {
            for key in Self.keyKinds(site) { try checkFalse(PhoneUnlockPolicy.acceptsPasscode(at: site, .biometricsOnly, keyAllowsPasscode: key)) }
        }
    }

    func testOnOnlyWidensAndOnlyWhereTheWorkroomForcedBiometrics() throws {
        var widened: [String] = []
        for site in PhoneAuthSite.allCases {
            for key in Self.keyKinds(site) {
                let off = PhoneUnlockPolicy.acceptsPasscode(at: site, .biometricsOnly, keyAllowsPasscode: key)
                let on = PhoneUnlockPolicy.acceptsPasscode(at: site, .biometricsOrPasscode, keyAllowsPasscode: key)
                if off { try checkTrue(on) } // never narrows
                if on && !off { widened.append("\(site.rawValue):\(key.map(String.init) ?? "none")") }
                // A biometric-only key never takes the passcode, whatever the switch.
                if key == false { try checkFalse(on) }
            }
        }
        try checkEqual(widened, ["workroomOpen:true", "lanWorkroomReopen:none"])
        try checkEqual(PhoneUnlockPolicy.policy(at: .workroomOpen, .biometricsOrPasscode, keyAllowsPasscode: true), .deviceOwnerAuthentication)
        try checkEqual(PhoneUnlockPolicy.policy(at: .workroomOpen, .biometricsOrPasscode, keyAllowsPasscode: false), .deviceOwnerAuthenticationWithBiometrics)
        try checkEqual(PhoneUnlockPolicy.policy(at: .lanWorkroomReopen, .biometricsOrPasscode, keyAllowsPasscode: nil), .deviceOwnerAuthentication)
        try checkEqual(PhoneUnlockPolicy.policy(at: .peerEnroll, .biometricsOrPasscode, keyAllowsPasscode: true), .deviceOwnerAuthenticationWithBiometrics)
    }

    func testEnableNeedsAFreshBiometricSuccess() async throws {
        let store = MemoryStore()
        var prompts = 0
        let outcome = await PhoneUnlockToggle.enable(store: store, method: "Face ID", biometryUnavailable: { nil },
                                                     confirmBiometrics: { prompts += 1; return enrolled })
        try checkEqual(outcome, .on)
        try checkEqual(prompts, 1)
        try checkEqual(PhoneUnlockPolicy.mode(store, currentBiometryState: { enrolled }), .biometricsOrPasscode)
        // The stored record holds a hash of the biometric state, never the raw state and nothing like a passcode.
        try checkTrue(store.record?.biometryState?.count == 64)
        try checkFalse(store.record?.biometryState == String(decoding: enrolled, as: UTF8.self))

        // A failed or cancelled Face ID leaves it OFF and writes nothing.
        let second = MemoryStore()
        for error: Error in [LAError(.userCancel), LAError(.authenticationFailed), LAError(.userFallback), CancellationError()] {
            let refused = await PhoneUnlockToggle.enable(store: second, method: "Face ID", biometryUnavailable: { nil },
                                                         confirmBiometrics: { throw error })
            guard case .refused(let reason) = refused else { throw CheckFailure.failed("enabled without Face ID") }
            try checkTrue(reason.contains("Face ID") && reason.contains("켜지 않았습니다"))
            try checkEqual(second.writes, 0)
            try checkEqual(PhoneUnlockPolicy.mode(second, currentBiometryState: { enrolled }), .biometricsOnly)
        }
        // A store that cannot save says so and stays OFF.
        let broken = MemoryStore()
        broken.failWrite = true
        let unsaved = await PhoneUnlockToggle.enable(store: broken, method: "Face ID", biometryUnavailable: { nil }, confirmBiometrics: { enrolled })
        try checkEqual(unsaved, .refused("설정을 저장하지 못했습니다. 다시 시도해 주세요."))
        try checkEqual(PhoneUnlockPolicy.mode(broken, currentBiometryState: { enrolled }), .biometricsOnly)
    }

    func testEnableIsRefusedWithAReasonWhenBiometricsCannotBeUsed() async throws {
        let cases: [(LAError.Code, String)] = [
            (.biometryNotAvailable, "사용할 수 없어 켤 수 없습니다"),
            (.biometryNotEnrolled, "등록된 Face ID 정보가 없어"),
            (.biometryLockout, "Face ID가 잠겨 있어 켤 수 없습니다"),
            (.passcodeNotSet, "암호가 설정되어 있지 않아"),
        ]
        for (code, expected) in cases {
            let store = MemoryStore()
            var prompted = false
            let outcome = await PhoneUnlockToggle.enable(store: store, method: "Face ID", biometryUnavailable: { LAError(code) },
                                                         confirmBiometrics: { prompted = true; return enrolled })
            guard case .refused(let reason) = outcome else { throw CheckFailure.failed("enabled without biometrics: \(code)") }
            try checkTrue(reason.contains(expected))
            // Refused before any prompt: the passcode cannot stand in for the confirmation.
            try checkFalse(prompted)
            try checkEqual(store.writes, 0)
        }
        // The hardware name is the one the device has.
        try checkTrue(PhoneUnlockToggle.refusal(for: LAError(.biometryLockout), method: "Touch ID").hasPrefix("Touch ID가 잠겨"))
    }

    func testDisableIsImmediateAndNeedsNoPrompt() async throws {
        let store = MemoryStore()
        _ = await PhoneUnlockToggle.enable(store: store, method: "Face ID", biometryUnavailable: { nil }, confirmBiometrics: { enrolled })
        try checkEqual(PhoneUnlockToggle.disable(store: store), .off)
        try checkEqual(store.record, nil)
        try checkEqual(PhoneUnlockPolicy.mode(store, currentBiometryState: { enrolled }), .biometricsOnly)
        // Turning off what is already off is fine.
        try checkEqual(PhoneUnlockToggle.disable(store: store), .off)
    }

    func testAChangedBiometricEnrollmentTurnsItBackOff() async throws {
        let store = MemoryStore()
        _ = await PhoneUnlockToggle.enable(store: store, method: "Face ID", biometryUnavailable: { nil }, confirmBiometrics: { enrolled })
        // While iOS cannot say (biometry locked out), the stored ON stands: that is when the passcode is needed.
        try checkEqual(PhoneUnlockPolicy.mode(store, currentBiometryState: { nil }), .biometricsOrPasscode)
        // A new face or finger enrolled since: OFF, and it stays OFF even if the state reads back as before.
        try checkEqual(PhoneUnlockPolicy.mode(store, currentBiometryState: { Data("faces-b".utf8) }), .biometricsOnly)
        try checkEqual(store.record, nil)
        try checkEqual(PhoneUnlockPolicy.mode(store, currentBiometryState: { enrolled }), .biometricsOnly)
    }

    func testTheModeIsReadAtEachUse() async throws {
        let store = MemoryStore()
        var reads = 0
        let state: () -> Data? = { reads += 1; return enrolled }
        try checkEqual(PhoneUnlockPolicy.mode(store, currentBiometryState: state), .biometricsOnly)
        _ = await PhoneUnlockToggle.enable(store: store, method: "Face ID", biometryUnavailable: { nil }, confirmBiometrics: { enrolled })
        try checkEqual(PhoneUnlockPolicy.mode(store, currentBiometryState: state), .biometricsOrPasscode)
        _ = PhoneUnlockToggle.disable(store: store)
        try checkEqual(PhoneUnlockPolicy.mode(store, currentBiometryState: state), .biometricsOnly)
        try checkEqual(reads, 1) // only an ON record needs the biometry state
    }
}

#if !CORE_CHECKS
import XCTest

final class PhoneUnlockModeTests: XCTestCase {
    func testPhoneUnlockMode() async throws { try await PhoneUnlockModeChecks().runAll() }
}
#endif
