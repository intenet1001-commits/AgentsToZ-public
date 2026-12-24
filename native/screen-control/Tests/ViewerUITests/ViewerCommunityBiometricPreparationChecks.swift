#if os(macOS)
import CryptoKit
import Foundation
import XCTest
import ScreenControlCore
@testable import AgentsToZViewer

private final class CandidateMemoryBackend: ViewerTargetsBackend, @unchecked Sendable {
    var data: Data?
    var writes = 0
    var failure: String?
    func read() throws -> Data? {
        if failure == "read" { throw NSError(domain: "NSOSStatusErrorDomain", code: -25308) }
        return data
    }
    func write(_ bytes: Data) throws {
        writes += 1
        if failure == "before" { throw NSError(domain: "NSOSStatusErrorDomain", code: -25308) }
        data = bytes
        if failure == "after" { throw NSError(domain: "NSOSStatusErrorDomain", code: -25308) }
    }
}

@MainActor
private final class CandidateCreationGate {
    var continuation: CheckedContinuation<Void, Never>?
    var released = false
    func wait() async { if !released { await withCheckedContinuation { continuation = $0 } } }
    func release() { released = true; continuation?.resume(); continuation = nil }
}

/// All material and storage are software fixtures. No SE creation, Keychain, LA, Screen IPC or network.
@MainActor
final class ViewerCommunityBiometricPreparationChecks: XCTestCase {
    private func unwrap<T>(_ value: T?) throws -> T { try XCTUnwrap(value) }
    private func assertFailure<T>(_ operation: @MainActor () async throws -> T, _ inspect: (Error) -> Void = { _ in },
                                  file: StaticString = #filePath, line: UInt = #line) async {
        do { _ = try await operation(); XCTFail("Expected rejection", file: file, line: line) }
        catch { inspect(error) }
    }
    private func fixture() throws -> (CommunityBiometricKeyCandidate.Context, CommunityBiometricKeyCandidate.Material) {
        let context = CommunityBiometricKeyCandidate.Context(profileId: UUID().uuidString.lowercased(),
            deviceId: UUID().uuidString.lowercased(), hostPublicKey: P256.Signing.PrivateKey().publicKey.x963Representation)
        let material = try CommunityBiometricKeyCandidate.Material(wrappedBlob: Data("software-wrapped-fixture-only".utf8),
            publicKey: P256.Signing.PrivateKey().publicKey.x963Representation)
        return (context, material)
    }
    func testFailedFirstBiometricCreationPreservesHostIdentityThenExplicitOwnerChoiceCanPrepare() async throws {
        let (context, _) = try fixture(), backend = CandidateMemoryBackend()
        let hostBefore = context.hostPublicKey
        let owner = try CommunityBiometricKeyCandidate.Material(wrappedBlob: Data("software-owner-only".utf8), publicKey: P256.Signing.PrivateKey().publicKey.x963Representation, policy: .macOSOwnerPresence)
        var attempts = 0
        let prep = ViewerCommunityBiometricPreparation(make: {
            attempts += 1
            throw CommunityBiometricPreparationError(stage: .protectedKeyCreate, underlying: NSError(domain: "com.apple.LocalAuthentication", code: -1000))
        }, makeOwner: { owner })
        await assertFailure({ try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true) })
        XCTAssertNil(backend.data); XCTAssertFalse(prep.hasPendingCandidate)
        let ready = try unwrap(await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true, policy: .macOSOwnerPresence))
        XCTAssertEqual(context.hostPublicKey, hostBefore); XCTAssertEqual(ready.keyBlob, owner.wrappedBlob)
        XCTAssertEqual(ready.biometricCandidate?.ownerVerificationPolicy, .macOSOwnerPresence)
        XCTAssertEqual(ready.biometricCandidate?.hostPublicKey, hostBefore); XCTAssertEqual(attempts, 1)
        let saved = backend.data
        let reopened = ViewerCommunityBiometricPreparation(make: { XCTFail(); return owner }, makeOwner: { XCTFail(); return owner })
        let again = try unwrap(await reopened.prepare(backend: backend, context: context, boundViewerKey: owner.publicKey, name: "1호", create: true))
        XCTAssertEqual(again.keyBlob, ready.keyBlob); XCTAssertEqual(backend.data, saved)
    }
    func testExistingBiometricAndPendingCandidatesCannotChangeToOwnerPolicy() async throws {
        let (context, material) = try fixture(), backend = CandidateMemoryBackend()
        let prep = ViewerCommunityBiometricPreparation(make: { material }, makeOwner: { XCTFail("Do not replace an existing BIO candidate"); return material })
        _ = try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true)
        let original = backend.data
        await assertFailure({ try await prep.prepare(backend: backend, context: context, boundViewerKey: material.publicKey, name: "1호", create: true, policy: .macOSOwnerPresence) })
        XCTAssertEqual(backend.data, original)
        let pendingBackend = CandidateMemoryBackend(); pendingBackend.failure = "before"
        let pending = ViewerCommunityBiometricPreparation(make: { material }, makeOwner: { XCTFail(); return material })
        await assertFailure({ try await pending.prepare(backend: pendingBackend, context: context, boundViewerKey: nil, name: "1호", create: true) })
        XCTAssertTrue(pending.hasPendingCandidate)
        await assertFailure({ try await pending.prepare(backend: pendingBackend, context: context, boundViewerKey: nil, name: "1호", create: true, policy: .macOSOwnerPresence) })
        XCTAssertTrue(pending.hasPendingCandidate); XCTAssertNil(pendingBackend.data)
    }
    func testOwnerPolicyMetadataLossCannotBackfillAFalseBiometricClaim() async throws {
        let (context, _) = try fixture(), backend = CandidateMemoryBackend()
        let owner = try CommunityBiometricKeyCandidate.Material(wrappedBlob: Data("software-owner-lifecycle".utf8), publicKey: P256.Signing.PrivateKey().publicKey.x963Representation, policy: .macOSOwnerPresence)
        let prep = ViewerCommunityBiometricPreparation(make: { XCTFail(); return owner }, makeOwner: { owner })
        _ = try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true, policy: .macOSOwnerPresence)
        var account = try JSONDecoder().decode(ViewerCommunityAccount.Account.self, from: backend.data!)
        XCTAssertEqual(account.authenticationPolicy, "macos-owner-presence-v1")
        account.biometricCandidate = nil
        backend.data = try JSONEncoder().encode(account); let original = backend.data
        let restarted = ViewerCommunityBiometricPreparation(make: { XCTFail(); return owner }, reopen: { _ in XCTFail("Never reopen missing owner metadata as legacy BIO"); return owner.publicKey }, makeOwner: { XCTFail(); return owner })
        await assertFailure({ try await restarted.prepare(backend: backend, context: context, boundViewerKey: owner.publicKey, name: "1호", create: false) })
        XCTAssertEqual(backend.data, original)
    }
    func testExistingOperationCandidateIsPreservedWhileOwnerPlanStagingKeepsPolicyAndLocksChoice() throws {
        let backend = CandidateMemoryBackend(), store = ViewerUnifiedStore(backend: backend)
        let path = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path:"Fixtures/community-macos-owner-presence-v2.json")
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: path)) as? [String: Any])
        let plan = try JSONDecoder().decode(CommunityAccessPlan.self, from: JSONSerialization.data(withJSONObject: object["plan"]!))
        let existingOperation = Data("already-created-software-operation".utf8)
        try store.install(ViewerUnifiedStore.State(operationBlob: existingOperation))
        try store.stage(plan, expectedAcceptedPlan: nil)
        XCTAssertEqual(try store.read()?.operationBlob, existingOperation)
        let authorityValue = try XCTUnwrap(object["authority"] as? [String: String])
        let authority = try ScreenCommunityAuthority(origin: URL(string: authorityValue["origin"]!)!, issuer: P256.Signing.PublicKey(x963Representation: ScreenCommunityRequest.decodeBase64(authorityValue["issuerPublicKey"]!, max: 87)), profileID: plan.profileId)
        let account = ViewerCommunityAccount(unifiedStore: store, authority: authority)
        XCTAssertEqual(account.registrationKeyPolicy, .macOSOwnerPresence)
        XCTAssertFalse(account.canChooseKeyPolicy); XCTAssertFalse(account.canPerformBiometricApproval)
        account.selectRegistrationKeyPolicy(.biometric)
        XCTAssertEqual(account.registrationKeyPolicy, .macOSOwnerPresence)
    }
    func testFreshCandidateCapturesPublicKeyWithoutReopeningAndRestartReusesExactBlob() async throws {
        let (context, material) = try fixture(), backend = CandidateMemoryBackend()
        var creates = 0, reopens = 0
        let first = ViewerCommunityBiometricPreparation(make: { creates += 1; return material }, reopen: { _ in
            reopens += 1; throw NSError(domain: "com.apple.LocalAuthentication", code: -1000)
        })
        let prepared = try unwrap(await first.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true))
        XCTAssertEqual(creates, 1); XCTAssertEqual(reopens, 0); XCTAssertEqual(backend.writes, 1)
        XCTAssertEqual(prepared.keyBlob, material.wrappedBlob)
        XCTAssertEqual(try prepared.biometricCandidate?.checkedPublicKey(blob: prepared.keyBlob, context: context, boundViewerKey: material.publicKey), material.publicKey)
        let original = backend.data
        let restarted = ViewerCommunityBiometricPreparation(make: { XCTFail("Persisted candidate must not regenerate"); return material },
            reopen: { _ in XCTFail("Cached public metadata must not reopen a protected key"); return material.publicKey })
        let again = try unwrap(await restarted.prepare(backend: backend, context: context, boundViewerKey: material.publicKey, name: "changed", create: true))
        XCTAssertEqual(again.keyBlob, material.wrappedBlob); XCTAssertEqual(again.displayName, "1호")
        XCTAssertEqual(backend.data, original); XCTAssertEqual(backend.writes, 1)
        XCTAssertNil(again.enrollment) // Provisioning metadata is not an accepted certificate or grant.
    }
    func testOldAccountBackfillsOnceWithoutReplacingItsKeyOrChangingItsName() async throws {
        let (context, material) = try fixture(), backend = CandidateMemoryBackend()
        let original = ViewerCommunityAccount.Account(keyBlob: material.wrappedBlob, displayName: "old", enrollment: nil)
        backend.data = try JSONEncoder().encode(original)
        let legacyJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: backend.data!) as? [String: Any])
        XCTAssertNil(legacyJSON["biometricCandidate"])
        var reopens = 0
        let prep = ViewerCommunityBiometricPreparation(make: { XCTFail("Never rotate an old account key"); return material },
            reopen: { blob in reopens += 1; XCTAssertEqual(blob, material.wrappedBlob); return material.publicKey })
        let updated = try unwrap(await prep.prepare(backend: backend, context: context, boundViewerKey: material.publicKey, name: "new", create: true))
        XCTAssertEqual(updated.keyBlob, original.keyBlob); XCTAssertEqual(updated.displayName, original.displayName)
        XCTAssertNotNil(updated.biometricCandidate); XCTAssertEqual(reopens, 1)
        _ = try await prep.prepare(backend: backend, context: context, boundViewerKey: material.publicKey, name: "new", create: true)
        XCTAssertEqual(reopens, 1)
    }
    func testOldReopenFailurePreservesOriginalBytesAndNeverCreatesReplacement() async throws {
        let (context, material) = try fixture(), backend = CandidateMemoryBackend()
        backend.data = try JSONEncoder().encode(ViewerCommunityAccount.Account(keyBlob: material.wrappedBlob, displayName: "old", enrollment: nil))
        let original = backend.data
        let prep = ViewerCommunityBiometricPreparation(make: { XCTFail("No replacement after a legacy reopen error"); return material }, reopen: { _ in
            throw CommunityBiometricPreparationError(stage: .storedPublicKeyReopen,
                underlying: NSError(domain: "com.apple.LocalAuthentication", code: -1000, userInfo: ["private": "never-display"]))
        })
        await assertFailure({ try await prep.prepare(backend: backend, context: context, boundViewerKey: material.publicKey, name: "old", create: true) }) {
            XCTAssertEqual(($0 as? CommunityBiometricPreparationError)?.stage, .storedPublicKeyReopen)
            XCTAssertEqual(($0 as? CommunityBiometricPreparationError)?.code, -1000)
        }
        XCTAssertEqual(backend.data, original); XCTAssertEqual(backend.writes, 0)
    }
    func testUncertainWriteAfterApplyAndRestartReuseOriginalCandidate() async throws {
        let (context, material) = try fixture(), backend = CandidateMemoryBackend()
        backend.failure = "after"; var creates = 0
        let prep = ViewerCommunityBiometricPreparation(make: { creates += 1; return material }, reopen: { _ in XCTFail(); return material.publicKey })
        await assertFailure({ try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true) }) {
            XCTAssertEqual(($0 as? CommunityBiometricPreparationError)?.stage, .accountPersist)
        }
        let persisted = try XCTUnwrap(backend.data)
        backend.failure = nil
        let restarted = ViewerCommunityBiometricPreparation(make: { XCTFail("An unknown storage outcome is not a new key request"); return material }, reopen: { _ in XCTFail(); return material.publicKey })
        _ = try await restarted.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true)
        XCTAssertEqual(creates, 1); XCTAssertEqual(backend.data, persisted); XCTAssertEqual(backend.writes, 1)
        _ = try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true)
        XCTAssertFalse(prep.hasPendingCandidate); XCTAssertEqual(creates, 1)
    }
    func testUncertainWriteBeforeApplyRetriesSameRAMCandidateAndRejectsDifferentStoredKey() async throws {
        let (context, material) = try fixture(), backend = CandidateMemoryBackend()
        backend.failure = "before"; var creates = 0
        let prep = ViewerCommunityBiometricPreparation(make: { creates += 1; return material }, reopen: { _ in XCTFail(); return material.publicKey })
        await assertFailure({ try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true) })
        XCTAssertTrue(prep.hasPendingCandidate); XCTAssertNil(backend.data)
        backend.failure = nil
        let ready = try unwrap(await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "different", create: true))
        XCTAssertEqual(creates, 1); XCTAssertEqual(ready.displayName, "1호"); XCTAssertEqual(ready.keyBlob, material.wrappedBlob)
        // A concurrent different private record must never be overwritten by the old retry.
        let otherBackend = CandidateMemoryBackend(); otherBackend.failure = "before"
        let pending = ViewerCommunityBiometricPreparation(make: { material }, reopen: { _ in material.publicKey })
        await assertFailure({ try await pending.prepare(backend: otherBackend, context: context, boundViewerKey: nil, name: "original", create: true) })
        let other = ViewerCommunityAccount.Account(keyBlob: Data("another-stored-key".utf8), displayName: "other", enrollment: nil)
        otherBackend.failure = nil; otherBackend.data = try JSONEncoder().encode(other)
        let bytes = otherBackend.data, writes = otherBackend.writes
        await assertFailure({ try await pending.prepare(backend: otherBackend, context: context, boundViewerKey: nil, name: "original", create: true) })
        XCTAssertEqual(otherBackend.data, bytes); XCTAssertEqual(otherBackend.writes, writes)
    }
    func testCachedBindingCannotMoveToAnotherDeviceOrBlobAndMissingReadyAccountDoesNotRegenerate() async throws {
        let (context, material) = try fixture(), backend = CandidateMemoryBackend()
        let prep = ViewerCommunityBiometricPreparation(make: { material }, reopen: { _ in XCTFail(); return material.publicKey })
        let account = try unwrap(await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true))
        let other = CommunityBiometricKeyCandidate.Context(profileId: context.profileId, deviceId: UUID().uuidString.lowercased(), hostPublicKey: context.hostPublicKey)
        await assertFailure({ try await prep.prepare(backend: backend, context: other, boundViewerKey: material.publicKey, name: "1호", create: true) })
        XCTAssertThrowsError(try account.biometricCandidate?.checkedPublicKey(blob: Data("changed".utf8), context: context, boundViewerKey: material.publicKey))
        let empty = CandidateMemoryBackend()
        let missing = ViewerCommunityBiometricPreparation(make: { XCTFail("Ready key loss is not first installation"); return material }, reopen: { _ in XCTFail(); return material.publicKey })
        await assertFailure({ try await missing.prepare(backend: empty, context: context, boundViewerKey: material.publicKey, name: "1호", create: true) })
        XCTAssertNil(empty.data); XCTAssertEqual(empty.writes, 0)
    }
    func testBackgroundReadAndLockedStorageNeverCreateAndDiagnosticsExposeOnlyFixedStageDomainCode() async throws {
        let (context, material) = try fixture(), backend = CandidateMemoryBackend()
        let prep = ViewerCommunityBiometricPreparation(make: { XCTFail("Background read must not create"); return material }, reopen: { _ in XCTFail(); return material.publicKey })
        let absent = try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: false); XCTAssertNil(absent)
        backend.failure = "read"
        await assertFailure({ try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true) }) {
            XCTAssertEqual(($0 as? CommunityBiometricPreparationError)?.stage, .accountRead)
        }
        let fake = NSError(domain: "credential-value-must-not-display", code: -1000, userInfo: ["secret": "private"])
        let error = CommunityBiometricPreparationError(stage: .protectedKeyCreate, underlying: fake)
        XCTAssertEqual(error.domain, "native-key"); XCTAssertEqual(error.code, -1000)
        XCTAssertEqual(error.stage.rawValue, "protectedKeyCreate")
        XCTAssertFalse(String(describing: error).contains("private"))
    }
    func testAwaitingCreationRefusesDuplicateAndCannotOverwriteAnotherStoredAccount() async throws {
        let (context, material) = try fixture(), backend = CandidateMemoryBackend(), gate = CandidateCreationGate()
        var creates = 0
        let prep = ViewerCommunityBiometricPreparation(make: { creates += 1; await gate.wait(); return material },
            reopen: { _ in XCTFail("No old key read expected"); return material.publicKey })
        let first = Task { try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true) }
        while gate.continuation == nil { await Task.yield() }
        await assertFailure({ try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "duplicate", create: true) }) {
            guard case ScreenCommunityError.service("BUSY") = $0 else { return XCTFail("Expected creation admission refusal") }
        }
        let other = try JSONEncoder().encode(ViewerCommunityAccount.Account(keyBlob: Data("concurrent-key".utf8), displayName: "other", enrollment: nil))
        backend.data = other; gate.release()
        await assertFailure({ try await first.value }) {
            XCTAssertEqual(($0 as? CommunityBiometricPreparationError)?.stage, .accountVerify)
        }
        XCTAssertEqual(creates, 1); XCTAssertEqual(backend.data, other); XCTAssertEqual(backend.writes, 0)
        XCTAssertTrue(prep.hasPendingCandidate)
    }
    func testCancellationAfterMaterialExistsPreservesSameCandidateForExplicitRetry() async throws {
        let (context, material) = try fixture(), backend = CandidateMemoryBackend(), gate = CandidateCreationGate()
        var creates = 0
        let prep = ViewerCommunityBiometricPreparation(make: { creates += 1; await gate.wait(); return material },
            reopen: { _ in XCTFail("No protected reopen"); return material.publicKey })
        let first = Task { try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "original", create: true) }
        while gate.continuation == nil { await Task.yield() }
        first.cancel(); gate.release()
        await assertFailure({ try await first.value }) { XCTAssertTrue($0 is CancellationError) }
        XCTAssertTrue(prep.hasPendingCandidate); XCTAssertNil(backend.data); XCTAssertEqual(backend.writes, 0)
        let saved = try unwrap(await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "changed", create: true))
        XCTAssertEqual(creates, 1); XCTAssertEqual(saved.displayName, "original"); XCTAssertEqual(saved.keyBlob, material.wrappedBlob)
        XCTAssertEqual(backend.writes, 1); XCTAssertFalse(prep.hasPendingCandidate)
    }
    func testFailedOSCreationAuthorizationHasNoAutomaticRefreshRetry() async throws {
        let (context, material) = try fixture(), backend = CandidateMemoryBackend()
        var creates = 0
        let failure = CommunityBiometricPreparationError(stage: .createKeyAuthorization,
            underlying: NSError(domain: "com.apple.LocalAuthentication", code: -1000))
        let prep = ViewerCommunityBiometricPreparation(make: { creates += 1; throw failure }, reopen: { _ in XCTFail(); return material.publicKey })
        await assertFailure({ try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true) }) {
            XCTAssertEqual($0 as? CommunityBiometricPreparationError, failure)
        }
        let absent = try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: false)
        XCTAssertNil(absent); XCTAssertEqual(creates, 1); XCTAssertEqual(backend.writes, 0); XCTAssertFalse(prep.hasPendingCandidate)
    }
    func testProtectedCreationFailureRetainsItsExactStageAndCannotPersistOrBecomePendingAuthority() async throws {
        let (context, material) = try fixture(), backend = CandidateMemoryBackend()
        let failure = CommunityBiometricPreparationError(stage: .protectedKeyCreate,
            underlying: NSError(domain: "com.apple.LocalAuthentication", code: -1000, userInfo: ["secret": "not-shown"]))
        let prep = ViewerCommunityBiometricPreparation(make: { throw failure }, reopen: { _ in XCTFail(); return material.publicKey })
        await assertFailure({ try await prep.prepare(backend: backend, context: context, boundViewerKey: nil, name: "1호", create: true) }) {
            XCTAssertEqual($0 as? CommunityBiometricPreparationError, failure)
        }
        XCTAssertNil(backend.data); XCTAssertEqual(backend.writes, 0); XCTAssertFalse(prep.hasPendingCandidate)
        XCTAssertThrowsError(try CommunityBiometricKeyCandidate.Material(wrappedBlob: material.wrappedBlob, publicKey: Data([0]))) {
            XCTAssertEqual(($0 as? CommunityBiometricPreparationError)?.stage, .createdPublicKeyCapture)
        }
    }
}
#endif
