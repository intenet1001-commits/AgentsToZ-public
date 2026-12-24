#if os(macOS)
import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// Fixed stage + OS domain/code only. No error userInfo, key material or certificate is displayed.
public struct CommunityBiometricPreparationError: Error, Equatable, Sendable {
    public enum Stage: String, Codable, Sendable {
        case accountRead, accessControl, ownerAuthentication, createKeyAuthorization, protectedKeyCreate, createdKeyVerification, createdPublicKeyCapture
        case storedPublicKeyReopen, publicBindingValidate, accountPersist, accountVerify
    }
    public let stage: Stage
    public let domain: String
    public let code: Int
    public init(stage: Stage, underlying: any Error) {
        let error = underlying as NSError
        self.stage = stage
        let domains = ["com.apple.LocalAuthentication", "NSOSStatusErrorDomain", "kCFErrorDomainOSStatus",
                       "com.apple.CryptoKit.CryptoKitError", "AgentsToZ.CommunityBiometricCandidate"]
        domain = domains.contains(error.domain) ? error.domain : "native-key"
        code = error.code
    }
    public static func invalid(_ stage: Stage) -> Self {
        Self(stage: stage, underlying: NSError(domain: "AgentsToZ.CommunityBiometricCandidate", code: 1))
    }
}

/// Public provisioning data for an unapproved plan, never an authenticated signer or device grant.
public enum CommunityBiometricKeyCandidate {
    public struct Context: Equatable, Sendable {
        public let profileId: String, deviceId: String
        public let hostPublicKey: Data
        public init(profileId: String, deviceId: String, hostPublicKey: Data) {
            self.profileId = profileId; self.deviceId = deviceId; self.hostPublicKey = hostPublicKey
        }
    }
    public struct Material: Sendable {
        /// Kept only in the Viewer's existing private Keychain account, never an IPC/JS result.
        public let wrappedBlob: Data
        public let publicKey: Data
        public let policy: CommunityOwnerVerificationPolicy
        public init(wrappedBlob: Data, publicKey: Data, policy: CommunityOwnerVerificationPolicy = .biometric) throws {
            guard (1...8192).contains(wrappedBlob.count),
                  (try? P256.Signing.PublicKey(x963Representation: publicKey)) != nil else {
                throw CommunityBiometricPreparationError.invalid(.createdPublicKeyCapture)
            }
            self.wrappedBlob = wrappedBlob; self.publicKey = publicKey; self.policy = policy
        }
        public func binding(to context: Context) throws -> Binding {
            let binding = Binding(version: policy == .biometric ? 1 : 2, profileId: context.profileId, deviceId: context.deviceId,
                hostPublicKey: context.hostPublicKey, publicKey: publicKey, wrappedBlobHash: Data(SHA256.hash(data: wrappedBlob)), authenticationPolicy: policy == .biometric ? nil : policy.rawValue)
            _ = try binding.checkedPublicKey(blob: wrappedBlob, context: context, boundViewerKey: nil)
            return binding
        }
    }
    public struct Binding: Codable, Equatable, Sendable {
        public let version: Int
        public let profileId: String, deviceId: String
        public let hostPublicKey: Data, publicKey: Data, wrappedBlobHash: Data
        public let authenticationPolicy: String?
        public var ownerVerificationPolicy: CommunityOwnerVerificationPolicy? { try? .checked(version: version, authenticationPolicy: authenticationPolicy, kind: .desktop) }
        public init(version: Int, profileId: String, deviceId: String, hostPublicKey: Data, publicKey: Data, wrappedBlobHash: Data, authenticationPolicy: String? = nil) {
            self.version = version; self.profileId = profileId; self.deviceId = deviceId; self.hostPublicKey = hostPublicKey
            self.publicKey = publicKey; self.wrappedBlobHash = wrappedBlobHash; self.authenticationPolicy = authenticationPolicy
        }
        public func checkedPublicKey(blob: Data, context: Context, boundViewerKey: Data?) throws -> Data {
            guard ownerVerificationPolicy != nil, profileId == context.profileId, deviceId == context.deviceId,
                  UUID(uuidString: profileId)?.uuidString.lowercased() == profileId,
                  UUID(uuidString: deviceId)?.uuidString.lowercased() == deviceId,
                  hostPublicKey == context.hostPublicKey, publicKey != hostPublicKey,
                  (try? P256.Signing.PublicKey(x963Representation: hostPublicKey)) != nil,
                  (try? P256.Signing.PublicKey(x963Representation: publicKey)) != nil,
                  (1...8192).contains(blob.count), wrappedBlobHash == Data(SHA256.hash(data: blob)),
                  boundViewerKey == nil || boundViewerKey == publicKey else {
                throw CommunityBiometricPreparationError.invalid(.publicBindingValidate)
            }
            return publicKey
        }
    }
    static var creationFlags: SecAccessControlCreateFlags {
        var flags: SecAccessControlCreateFlags = [.privateKeyUsage, .biometryCurrentSet, .or]
        if #available(macOS 15.0, *) { flags.insert(.companion) } else { flags.insert(.watch) }
        return flags
    }
    static func creationFlags(for policy: CommunityOwnerVerificationPolicy) -> SecAccessControlCreateFlags {
        policy == .biometric ? creationFlags : [.privateKeyUsage, .userPresence]
    }
    /// Default BIO creation keeps the unchanged ControllerKeyFactory ACL and create-only lifecycle.
    /// A distinct explicit first-Mac owner policy authenticates via the OS and probes its new presence-gated key.
    /// Neither path is enrollment approval, an existing-key conversion, or a background refresh operation.
    public static func make(policy: CommunityOwnerVerificationPolicy = .biometric) async throws -> Material {
        let task = Task.detached {
            try Task.checkCancellation()
            return try await make(using: NativeCommunityKeyCreation(policy: policy), policy: policy)
        }
        return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
    }

    /// A fresh biometric key may sign only this enrollment's first exact auto-join transcript. The detached
    /// operation owns the LAContext; no credential, LAContext or general-purpose signer crosses the boundary.
    public static func makeForAutoJoin(context: Context) async throws -> AutoJoinCandidate {
        let task = Task.detached {
            let session = try NativeCommunityKeyCreation(policy: .biometric)
            return try await makeForAutoJoin(using: session, context: context)
        }
        return try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
    }

    static func makeForAutoJoin(using session: any CommunityAutoJoinKeySession, context: Context) async throws -> AutoJoinCandidate {
        var retained = false
        defer { if !retained { session.invalidate() } }
        let result = try await withTaskCancellationHandler {
            try Task.checkCancellation()
            do { try await session.evaluate(operation: .createKey) }
            catch {
                if Task.isCancelled { throw CancellationError() }
                throw CommunityBiometricPreparationError(stage: .createKeyAuthorization, underlying: error)
            }
            try Task.checkCancellation()
            let material = try session.createAndCapture()
            guard material.policy == .biometric else { throw CommunityBiometricPreparationError.invalid(.createdPublicKeyCapture) }
            return AutoJoinCandidate(material: material, session: session, context: context)
        } onCancel: {
            session.invalidate()
        }
        retained = true
        return result
    }

    public final class AutoJoinCandidate: Sendable {
        public let material: Material
        private let session: any CommunityAutoJoinKeySession
        private let context: Context
        private let createdAt = ContinuousClock.now
        private let used = Once()
        private let expiry: Task<Void, Never>

        fileprivate init(material: Material, session: any CommunityAutoJoinKeySession, context: Context) {
            self.material = material
            self.session = session
            self.context = context
            expiry = Task.detached {
                do { try await Task.sleep(for: .seconds(45)); session.invalidate() }
                catch { /* Signing or disposal owns invalidation now. */ }
            }
        }

        public func prepare(plan: CommunityAccessPlan, ticketId: String) async throws -> CommunityAutoJoin.Prepared {
            guard used.claim() else { throw HandshakeError.alreadyUsed }
            defer { expiry.cancel(); session.invalidate() }
            try Task.checkCancellation()
            guard ContinuousClock.now - createdAt < .seconds(45),
                  plan.kind == .desktop, plan.authenticationPolicy == nil,
                  plan.profileId == context.profileId, plan.deviceId == context.deviceId,
                  plan.hostKey == ScreenCommunityRequest.base64(context.hostPublicKey),
                  plan.biometricKey == ScreenCommunityRequest.base64(material.publicKey) else {
                throw ScreenCommunityError.expired
            }
            let id = UUID(), nonce = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
            let bytes = try CommunityAutoJoin.ownerBytes(requestId: id.uuidString.lowercased(),
                nonce: ScreenCommunityRequest.base64(nonce), profileId: plan.profileId, digest: plan.digest, ticketId: ticketId)
            let signature = try session.signAutoJoin(CommunityAutoJoin.ownerDomain + bytes)
            try Task.checkCancellation()
            return .init(id: id, nonce: nonce, values: try CommunityAutoJoin.arguments(plan: plan, ticketId: ticketId, ownerSignature: signature))
        }

        deinit { expiry.cancel(); session.invalidate() }
    }
    /// The injectable lifecycle keeps software checks entirely outside LA, Secure Enclave and Keychain.
    static func make(using session: any CommunityKeyCreationSession, policy: CommunityOwnerVerificationPolicy = .biometric) async throws -> Material {
        defer { session.invalidate() }
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            if policy == .macOSOwnerPresence {
                do { try await session.evaluateOwner() }
                catch {
                    if Task.isCancelled { throw CancellationError() }
                    throw CommunityBiometricPreparationError(stage: .ownerAuthentication, underlying: error)
                }
                try Task.checkCancellation()
            }
            do { try await session.evaluate(operation: .createKey) }
            catch {
                if Task.isCancelled { throw CancellationError() }
                throw CommunityBiometricPreparationError(stage: .createKeyAuthorization, underlying: error)
            }
            try Task.checkCancellation()
            // A completed material must reach the caller even if cancellation races this synchronous step:
            // its exact bytes are retained as a candidate, never discarded in favor of a replacement key.
            let material = try session.createAndCapture()
            guard material.policy == policy else { throw CommunityBiometricPreparationError.invalid(.createdPublicKeyCapture) }
            return material
        } onCancel: { session.invalidate() }
    }
    /// Old accounts without a cache must use their exact existing key once. Never replace it on failure.
    public static func publicKey(ofStoredBlob blob: Data) throws -> Data {
        do { return try SecureEnclaveTranscriptSigner(dataRepresentation: blob).publicKey.x963Representation }
        catch { throw CommunityBiometricPreparationError(stage: .storedPublicKeyReopen, underlying: error) }
    }
}

protocol CommunityKeyCreationSession: Sendable {
    func evaluateOwner() async throws
    func evaluate(operation: LAAccessControlOperation) async throws
    func createAndCapture() throws -> CommunityBiometricKeyCandidate.Material
    func invalidate()
}

protocol CommunityAutoJoinKeySession: CommunityKeyCreationSession {
    func signAutoJoin(_ bytes: Data) throws -> Data
}

/// One operation owns both objects. Cancellation and the local deadline only call LAContext's invalidate().
/// Neither the context nor the protected key is returned to another component.
private final class NativeCommunityKeyCreation: CommunityAutoJoinKeySession, @unchecked Sendable {
    private let access: SecAccessControl
    private let context: LAContext
    private let policy: CommunityOwnerVerificationPolicy
    private var createdKey: SecureEnclave.P256.Signing.PrivateKey?
    private let reason = "커뮤니티 등록용 이 Mac의 보호된 기기 키를 준비합니다."
    init(policy: CommunityOwnerVerificationPolicy) throws {
        self.policy = policy
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                                                          CommunityBiometricKeyCandidate.creationFlags(for: policy), &error) else {
            throw error.map { CommunityBiometricPreparationError(stage: .accessControl, underlying: $0.takeRetainedValue() as Error) }
                ?? .invalid(.accessControl)
        }
        self.access = access
        context = LAContext()
        context.localizedReason = reason
        context.touchIDAuthenticationAllowableReuseDuration = 0
    }
    func evaluateOwner() async throws {
        guard policy == .macOSOwnerPresence else { throw CommunityBiometricPreparationError.invalid(.ownerAuthentication) }
        try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "이 Mac을 커뮤니티에 처음 등록합니다. macOS 소유자 인증을 완료해 주세요.")
    }
    func evaluate(operation: LAAccessControlOperation) async throws {
        try await context.evaluateAccessControl(access, operation: operation, localizedReason: reason)
    }
    func createAndCapture() throws -> CommunityBiometricKeyCandidate.Material {
        let key: SecureEnclave.P256.Signing.PrivateKey
        do { key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access, authenticationContext: context) }
        catch { throw CommunityBiometricPreparationError(stage: .protectedKeyCreate, underlying: error) }
        if policy == .macOSOwnerPresence {
            do {
                let nonce = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
                let probe = Data("agentstoz.community-key-provisioning.owner-presence/v1\n".utf8) + nonce
                let signature = try key.signature(for: probe)
                guard key.publicKey.isValidSignature(signature, for: probe) else { throw CommunityBiometricPreparationError.invalid(.createdKeyVerification) }
            } catch { throw CommunityBiometricPreparationError(stage: .createdKeyVerification, underlying: error) }
        }
        do {
            let material = try CommunityBiometricKeyCandidate.Material(wrappedBlob: key.dataRepresentation,
                publicKey: key.publicKey.x963Representation, policy: policy)
            createdKey = key
            return material
        }
        catch { throw CommunityBiometricPreparationError(stage: .createdPublicKeyCapture, underlying: error) }
    }
    func signAutoJoin(_ bytes: Data) throws -> Data {
        guard let key = createdKey, policy == .biometric, bytes.starts(with: CommunityAutoJoin.ownerDomain) else {
            throw ScreenCommunityError.malformed
        }
        // A prior evaluation may be usable for this retained key. If macOS needs further interaction, fail closed.
        context.interactionNotAllowed = true
        return try key.signature(for: bytes).rawRepresentation
    }
    func invalidate() { context.invalidate() }
}
#endif
