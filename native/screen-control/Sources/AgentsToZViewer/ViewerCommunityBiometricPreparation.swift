#if os(macOS)
import Foundation
import ScreenControlCore

/// Pure native storage lifecycle. A failed/uncertain write retains the original candidate in RAM;
/// the next attempt can only adopt the matching stored bytes or persist the same candidate.
/// The injected creation step may ask the OS to prepare a new key. It never signs, grants or replaces one.
@MainActor
final class ViewerCommunityBiometricPreparation {
    typealias Account = ViewerCommunityAccount.Account
    private struct Pending { let account: Account; let original: Data?; let encoded: Data }
    private var pending: Pending?
    private let make: @MainActor () async throws -> CommunityBiometricKeyCandidate.Material
    private let reopen: (Data) throws -> Data
    private let makeOwner: @MainActor () async throws -> CommunityBiometricKeyCandidate.Material
    private var preparing = false
    var hasPendingCandidate: Bool { pending != nil }
    init(make: @escaping @MainActor () async throws -> CommunityBiometricKeyCandidate.Material = { try await CommunityBiometricKeyCandidate.make() },
         reopen: @escaping (Data) throws -> Data = { try CommunityBiometricKeyCandidate.publicKey(ofStoredBlob: $0) },
         makeOwner: @escaping @MainActor () async throws -> CommunityBiometricKeyCandidate.Material = { try await CommunityBiometricKeyCandidate.make(policy: .macOSOwnerPresence) }) {
        self.make = make; self.reopen = reopen; self.makeOwner = makeOwner
    }
    private func read(_ backend: any ViewerTargetsBackend) throws -> Data? {
        do { return try backend.read() }
        catch { throw CommunityBiometricPreparationError(stage: .accountRead, underlying: error) }
    }
    private func check(_ account: Account, context: CommunityBiometricKeyCandidate.Context, boundViewerKey: Data?) throws -> Account {
        guard let binding = account.biometricCandidate else { throw CommunityBiometricPreparationError.invalid(.publicBindingValidate) }
        guard account.authenticationPolicy == binding.authenticationPolicy else { throw CommunityBiometricPreparationError.invalid(.publicBindingValidate) }
        _ = try binding.checkedPublicKey(blob: account.keyBlob, context: context, boundViewerKey: boundViewerKey)
        return account
    }
    private func commit(_ value: Pending, backend: any ViewerTargetsBackend,
                        context: CommunityBiometricKeyCandidate.Context, boundViewerKey: Data?) throws -> Account {
        _ = try check(value.account, context: context, boundViewerKey: boundViewerKey)
        let current = try read(backend)
        if current != value.encoded {
            guard current == value.original else { throw CommunityBiometricPreparationError.invalid(.accountVerify) }
            do { try backend.write(value.encoded) }
            catch { throw CommunityBiometricPreparationError(stage: .accountPersist, underlying: error) }
        }
        guard try read(backend) == value.encoded else { throw CommunityBiometricPreparationError.invalid(.accountVerify) }
        pending = nil
        return value.account
    }
    func prepare(backend: any ViewerTargetsBackend, context: CommunityBiometricKeyCandidate.Context,
                 boundViewerKey: Data?, name: String, create: Bool, policy: CommunityOwnerVerificationPolicy? = nil,
                 makeFreshBiometric: (@MainActor (CommunityBiometricKeyCandidate.Context) async throws -> CommunityBiometricKeyCandidate.Material)? = nil) async throws -> Account? {
        try Task.checkCancellation()
        guard !preparing else { throw ScreenCommunityError.service("BUSY") }
        preparing = true
        defer { preparing = false }
        if let pending {
            guard policy == nil || pending.account.biometricCandidate?.ownerVerificationPolicy == policy else { throw ScreenCommunityError.service("EXISTING_KEY_POLICY_PRESERVED") }
            return try commit(pending, backend: backend, context: context, boundViewerKey: boundViewerKey)
        }
        let original = try read(backend)
        var account: Account
        if let original {
            account = try JSONDecoder().decode(Account.self, from: original)
            if let binding = account.biometricCandidate {
                guard policy == nil || binding.ownerVerificationPolicy == policy else { throw ScreenCommunityError.service("EXISTING_KEY_POLICY_PRESERVED") }
                return try check(account, context: context, boundViewerKey: boundViewerKey)
            }
            guard account.authenticationPolicy == nil, policy == nil || policy == .biometric else { throw ScreenCommunityError.service("EXISTING_KEY_POLICY_PRESERVED") }
            // One legacy reopen for a public cache backfill, never a new key or a BIO signature.
            let material = try CommunityBiometricKeyCandidate.Material(wrappedBlob: account.keyBlob, publicKey: reopen(account.keyBlob))
            account.biometricCandidate = try material.binding(to: context)
        } else {
            guard create else { return nil }
            // A ready Screen binding with no Viewer account is key loss, not a fresh installation.
            guard boundViewerKey == nil else { throw CommunityBiometricPreparationError.invalid(.publicBindingValidate) }
            let chosen = policy ?? .biometric
            let material: CommunityBiometricKeyCandidate.Material
            if chosen == .macOSOwnerPresence { material = try await makeOwner() }
            else if let makeFreshBiometric { material = try await makeFreshBiometric(context) }
            else { material = try await make() }
            guard material.policy == chosen else { throw CommunityBiometricPreparationError.invalid(.publicBindingValidate) }
            account = Account(keyBlob: material.wrappedBlob, displayName: name, enrollment: nil,
                              biometricCandidate: try material.binding(to: context), authenticationPolicy: material.policy == .biometric ? nil : material.policy.rawValue)
        }
        _ = try check(account, context: context, boundViewerKey: boundViewerKey)
        let value = Pending(account: account, original: original, encoded: try JSONEncoder().encode(account))
        pending = value // Before attempting any storage write; unknown writes never generate another candidate.
        try Task.checkCancellation() // Keep complete material in RAM if cancellation raced key creation.
        return try commit(value, backend: backend, context: context, boundViewerKey: boundViewerKey)
    }
}
#endif
