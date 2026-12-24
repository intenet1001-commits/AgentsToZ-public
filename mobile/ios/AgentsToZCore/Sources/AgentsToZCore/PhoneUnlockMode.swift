import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// How this phone proves the person before it opens a Mac's key or a Workroom (owner request 2026-12-20, 「기기 암호도 허용」).
///
/// Default `biometricsOnly`: exactly the behaviour before the switch existed. `biometricsOrPasscode` only widens it: the
/// Screen-registered Workroom open (for a `userPresence` key) and the same-Wi-Fi Workroom reopen, which used to force
/// biometrics, also take the iPhone's own device passcode. iOS asks and checks it (`.deviceOwnerAuthentication`); the app
/// never sees, stores, compares or sends it. Sites that already took the passcode for a `userPresence` key keep doing so.
///
/// Rules (docs/claude/remote-control.md 「휴대폰 인증 방식」):
/// - Turning it ON needs a fresh biometric-only success at that moment (`PhoneUnlockToggle.enable`). Without biometrics
///   (unavailable, not enrolled, locked out) it is refused with the reason. Turning it OFF needs nothing.
/// - It is stored on this device only (a `ThisDeviceOnly`, non-synchronizable Keychain item): never synced, and a backup
///   restored onto another iPhone starts at Face ID only.
/// - Every site reads it at the moment it asks (`PhoneUnlockPolicy.mode(_:currentBiometryState:)`); no LAContext or success
///   is kept. An ON setting made under one set of enrolled faces/fingers reads as OFF once that set changes.
/// - A key whose Secure Enclave ACL is biometric-only (`biometryCurrentSet`) stays biometric-only whatever the setting:
///   iOS cannot open it with the passcode, and a Secure Enclave key's ACL cannot be changed after creation. Per site:
///   `PhoneUnlockPolicy.policy(at:_:keyAllowsPasscode:)`.
public enum PhoneUnlockMode: String, Equatable, Sendable {
    case biometricsOnly
    case biometricsOrPasscode
}

/// What is stored: that ON was confirmed, and a hash of the enrolled biometrics at that moment (never the passcode).
public struct PhoneUnlockRecord: Codable, Equatable, Sendable {
    public var version: Int
    /// SHA-256 (hex) of `LAContext.evaluatedPolicyDomainState` from the biometric confirmation, or nil when iOS gave none.
    public var biometryState: String?

    public init(biometryState: Data?) {
        version = 1
        self.biometryState = biometryState.map(PhoneUnlockRecord.hash)
    }

    static func hash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
}

/// Where the record lives. The app uses `KeychainPhoneUnlockStore`; checks use memory.
public protocol PhoneUnlockStore: Sendable {
    /// Nil when OFF or unreadable (fail closed).
    func read() -> PhoneUnlockRecord?
    func write(_ record: PhoneUnlockRecord) throws
    func clear() throws
}

public enum PhoneUnlockPolicy {
    /// The mode now. `currentBiometryState` is a no-prompt read of the enrolled-biometrics state (nil when iOS cannot say,
    /// e.g. while biometry is locked out: then the stored ON stands, because that is when the passcode is needed).
    public static func mode(_ store: PhoneUnlockStore, currentBiometryState: () -> Data?) -> PhoneUnlockMode {
        guard let record = store.read(), record.version == 1 else { return .biometricsOnly }
        if let saved = record.biometryState, let now = currentBiometryState(), PhoneUnlockRecord.hash(now) != saved {
            // Someone changed the enrolled faces/fingers since ON was confirmed: back to Face ID only, and stay there.
            try? store.clear()
            return .biometricsOnly
        }
        return .biometricsOrPasscode
    }

    /// The prompt `site` uses now. Nil: no separate policy, the protected key's own ACL prompt decides (a `userPresence` key
    /// takes the passcode, a `biometryCurrentSet` key does not). `keyAllowsPasscode` is that key's ACL (`userPresence` true);
    /// nil for a site that opens no key.
    ///
    /// The switch only ever widens (coordinator decision 2026-12-20): OFF is exactly the behaviour before it existed, and ON
    /// adds the passcode only at the two sites that used to force biometrics for a person's own Workroom.
    public static func policy(at site: PhoneAuthSite, _ mode: PhoneUnlockMode, keyAllowsPasscode: Bool?) -> LAPolicy? {
        let on = mode == .biometricsOrPasscode
        switch site {
        case .workroomOpen:
            return on && keyAllowsPasscode == true ? .deviceOwnerAuthentication : .deviceOwnerAuthenticationWithBiometrics
        case .lanWorkroomReopen:
            return on ? .deviceOwnerAuthentication : .deviceOwnerAuthenticationWithBiometrics
        case .peerEnroll:
            return .deviceOwnerAuthenticationWithBiometrics
        case .screenConnect, .pushSubscribe, .remoteStop, .livePushBinding:
            return nil
        case .screenControlOff:
            return keyAllowsPasscode == true ? .deviceOwnerAuthentication : .deviceOwnerAuthenticationWithBiometrics
        }
    }

    /// Whether the device passcode can stand for the person there. A policy that allows it still cannot open a
    /// `biometryCurrentSet` key (the key is opened on that context with interaction off), so the key's ACL caps it.
    public static func acceptsPasscode(at site: PhoneAuthSite, _ mode: PhoneUnlockMode, keyAllowsPasscode: Bool?) -> Bool {
        switch policy(at: site, mode, keyAllowsPasscode: keyAllowsPasscode) {
        case nil: return keyAllowsPasscode == true
        case .deviceOwnerAuthentication?: return keyAllowsPasscode != false
        default: return false
        }
    }
}

/// Every place the phone asks the person (docs/claude/remote-control.md 「휴대폰 인증 방식」). Community keys, the
/// cross-device approver key and the Mac password vault are not here: they are biometric-only keys outside this switch.
public enum PhoneAuthSite: String, CaseIterable, Sendable {
    /// Opening a Screen-registered Mac's Workroom (`ScreenWorkroomConnector.open`).
    case workroomOpen
    /// 「다른 기기 승인 준비」: binds a standing possession key (`ScreenWorkroomConnector.peerEnroll`).
    case peerEnroll
    /// Reopening a same-Wi-Fi Workroom on this phone (`LANWorkroomView` `local`), no key.
    case lanWorkroomReopen
    /// 「화면 보기」 connection (`ScreenViewerView`).
    case screenConnect
    /// 「알림 받기」 (`ScreenPushCenter.subscribe`).
    case pushSubscribe
    /// Remote stop sent from the phone (`ScreenPushCenter.send`).
    case remoteStop
    /// Live completion-report push binding (`LANWorkroomView` `sign`).
    case livePushBinding
    /// Turning Screen control off from the phone (`BiometricApproval.request`), no key.
    case screenControlOff
}

/// The switch. ON is the weaker mode, so it takes a biometric-only confirmation now; OFF is free and immediate.
public enum PhoneUnlockToggle {
    public enum Outcome: Equatable, Sendable {
        case on
        case off
        case refused(String)
    }

    /// `biometryUnavailable` is a no-prompt check (`canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics)`): the
    /// error when biometrics cannot be used now, else nil. `confirmBiometrics` runs a fresh biometric-only prompt (no
    /// passcode fallback) and returns that context's `evaluatedPolicyDomainState`; it throws on cancel or failure.
    public static func enable(store: PhoneUnlockStore, method: String,
                              biometryUnavailable: () -> Error?,
                              confirmBiometrics: () async throws -> Data?) async -> Outcome {
        if let error = biometryUnavailable() { return .refused(refusal(for: error, method: method)) }
        let state: Data?
        do { state = try await confirmBiometrics() } catch { return .refused(refusal(for: error, method: method)) }
        do { try store.write(PhoneUnlockRecord(biometryState: state)) } catch {
            return .refused("설정을 저장하지 못했습니다. 다시 시도해 주세요.")
        }
        return .on
    }

    public static func disable(store: PhoneUnlockStore) -> Outcome {
        do { try store.clear() } catch {
            return .refused("설정을 끄지 못했습니다. 다시 시도해 주세요.")
        }
        return .off
    }

    /// Korean reason, for a refusal to turn ON. `method` is the hardware name (Face ID / Touch ID / 생체 인증).
    public static func refusal(for error: Error, method: String) -> String {
        if error is CancellationError { return "\(method) 확인을 취소해 켜지 않았습니다." }
        guard let error = error as? LAError else { return "\(method)를 확인하지 못해 켜지 않았습니다." }
        switch error.code {
        case .biometryNotAvailable:
            return "\(method)를 사용할 수 없어 켤 수 없습니다. 설정 앱 › AgentsToZ에서 \(method) 사용을 허용한 뒤 다시 시도해 주세요."
        case .biometryNotEnrolled:
            return "등록된 \(method) 정보가 없어 켤 수 없습니다. 기기 암호 허용을 켜려면 먼저 \(method)를 등록해 주세요."
        case .biometryLockout:
            return "\(method)가 잠겨 있어 켤 수 없습니다. 기기 잠금을 기기 암호로 한 번 풀어 \(method)를 다시 쓸 수 있게 한 뒤 \(method)로 켜 주세요."
        case .passcodeNotSet:
            return "이 기기에 암호가 설정되어 있지 않아 켤 수 없습니다."
        case .userCancel, .systemCancel, .appCancel, .userFallback:
            return "\(method) 확인을 취소해 켜지 않았습니다."
        default:
            return "\(method)를 확인하지 못해 켜지 않았습니다."
        }
    }
}

/// The switch's record in this app's Keychain: this device only, never synchronized, readable after the first unlock.
/// It holds no secret; the Keychain is used so a backup restored elsewhere does not carry ON (`ThisDeviceOnly`).
public struct KeychainPhoneUnlockStore: PhoneUnlockStore {
    public static let shared = KeychainPhoneUnlockStore()
    private let service: String
    private let account = "allow-device-passcode-v1"

    public init(service: String = "com.intenet.agentstoz.phone-unlock") { self.service = service }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
         kSecAttrAccount as String: account, kSecAttrSynchronizable as String: false]
    }

    public func read() -> PhoneUnlockRecord? {
        var request = query
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &value) == errSecSuccess, let data = value as? Data else { return nil }
        return try? JSONDecoder().decode(PhoneUnlockRecord.self, from: data)
    }

    public func write(_ record: PhoneUnlockRecord) throws {
        let data = try JSONEncoder().encode(record)
        try clear()
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }

    public func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
    }
}
