#if os(macOS) && !CORE_CHECKS
import CryptoKit
import Foundation
import LocalAuthentication
import Security
import XCTest
@testable import ScreenControlCore

private final class SoftwareKeyCreationSession: CommunityAutoJoinKeySession, @unchecked Sendable {
    private struct State { var events: [String] = []; var operations: [Int] = [] }
    private let lock = NSLock()
    private var state = State()
    let material: CommunityBiometricKeyCandidate.Material
    let authorize: @Sendable () async throws -> Void
    let createFailure: CommunityBiometricPreparationError?
    private let signingKey: P256.Signing.PrivateKey?
    init(material: CommunityBiometricKeyCandidate.Material,
         createFailure: CommunityBiometricPreparationError? = nil,
         signingKey: P256.Signing.PrivateKey? = nil,
         authorize: @escaping @Sendable () async throws -> Void = {}) {
        self.material = material; self.authorize = authorize; self.createFailure = createFailure; self.signingKey = signingKey
    }
    var events: [String] { lock.withLock { state.events } }
    var operations: [Int] { lock.withLock { state.operations } }
    func evaluateOwner() async throws { lock.withLock { state.events.append("owner-auth") }; try await authorize() }
    func evaluate(operation: LAAccessControlOperation) async throws {
        lock.withLock { state.events.append("evaluate"); state.operations.append(operation.rawValue) }
        try await authorize()
    }
    func createAndCapture() throws -> CommunityBiometricKeyCandidate.Material {
        lock.withLock { state.events.append("create-capture") }
        if let createFailure { throw createFailure }
        return material
    }
    func invalidate() { lock.withLock { state.events.append("invalidate") } }
    func signAutoJoin(_ bytes: Data) throws -> Data {
        lock.withLock { state.events.append("sign-exact-join") }
        guard let signingKey else { throw ScreenCommunityError.invalidSignature }
        return try signingKey.signature(for: bytes).rawRepresentation
    }
}
private actor SoftwareCreationGate {
    private var continuation: CheckedContinuation<Void, Never>?
    func wait() async { await withCheckedContinuation { continuation = $0 } }
    func release() { continuation?.resume(); continuation = nil }
    var waiting: Bool { continuation != nil }
}

/// Only fake sessions/software P256 keys: never construct LAContext, SecAccessControl, SE keys or Keychain items.
final class CommunityKeyCreationContextChecks: XCTestCase, @unchecked Sendable {
    private func material() throws -> CommunityBiometricKeyCandidate.Material {
        try .init(wrappedBlob: Data("software-candidate-no-secret".utf8),
                  publicKey: P256.Signing.PrivateKey().publicKey.x963Representation)
    }
    func testExactCreateOperationPrecedesCaptureAndSameSessionIsInvalidated() async throws {
        let expected = try material(), session = SoftwareKeyCreationSession(material: expected)
        let result = try await CommunityBiometricKeyCandidate.make(using: session)
        XCTAssertEqual(session.operations, [LAAccessControlOperation.createKey.rawValue])
        XCTAssertEqual(session.events, ["evaluate", "create-capture", "invalidate"])
        XCTAssertEqual(result.publicKey, expected.publicKey); XCTAssertEqual(result.wrappedBlob, expected.wrappedBlob)
    }
    func testFreshEnrollmentRetainsOneEvaluationForOnlyOneExactJoin() async throws {
        let owner = P256.Signing.PrivateKey()
        let material = try CommunityBiometricKeyCandidate.Material(wrappedBlob: Data([1]), publicKey: owner.publicKey.x963Representation)
        let session = SoftwareKeyCreationSession(material: material, signingKey: owner)
        let context = CommunityBiometricKeyCandidate.Context(profileId: UUID().uuidString.lowercased(),
            deviceId: UUID().uuidString.lowercased(), hostPublicKey: P256.Signing.PrivateKey().publicKey.x963Representation)
        let candidate = try await CommunityBiometricKeyCandidate.makeForAutoJoin(using: session, context: context)
        XCTAssertEqual(session.events, ["evaluate", "create-capture"])
        let plan = try CommunityAccessPlan(profileId: context.profileId, deviceId: context.deviceId,
            name: "Test Mac", kind: .desktop, hostKey: context.hostPublicKey,
            biometricKey: owner.publicKey.x963Representation, operationKey: P256.Signing.PrivateKey().publicKey.x963Representation,
            controlKey: nil, agentDeviceId: nil, capabilities: [.screenView])
        let ticket = UUID().uuidString.lowercased()
        let proof = try await candidate.prepare(plan: plan, ticketId: ticket)
        let arguments = try XCTUnwrap(JSONSerialization.jsonObject(with: proof.values) as? [Any])
        try CommunityAutoJoin.checkOwner(requestId: proof.id.uuidString.lowercased(), nonce: ScreenCommunityRequest.base64(proof.nonce),
            profileId: plan.profileId, digest: plan.digest, ticketId: arguments[1], signature: arguments[2], biometricKey: material.publicKey)
        XCTAssertEqual(session.events, ["evaluate", "create-capture", "sign-exact-join", "invalidate"])
        do { _ = try await candidate.prepare(plan: plan, ticketId: ticket); XCTFail("Owner proof must be single use") }
        catch { XCTAssertEqual(session.events.filter { $0 == "sign-exact-join" }.count, 1) }
    }
    func testAuthorizationFailureCannotGenerateCaptureOrProduceAuthority() async throws {
        let session = SoftwareKeyCreationSession(material: try material(), authorize: {
            throw NSError(domain: "com.apple.LocalAuthentication", code: -1000, userInfo: ["secret": "do-not-display"])
        })
        do { _ = try await CommunityBiometricKeyCandidate.make(using: session); XCTFail("Expected OS refusal") }
        catch let error as CommunityBiometricPreparationError {
            XCTAssertEqual(error.stage, .createKeyAuthorization); XCTAssertEqual(error.domain, "com.apple.LocalAuthentication")
            XCTAssertEqual(error.code, -1000); XCTAssertFalse(String(describing: error).contains("do-not-display"))
        }
        XCTAssertEqual(session.events, ["evaluate", "invalidate"])
    }
    func testRealCreationFailureRemainsDistinctFromAuthorizationFailure() async throws {
        let failure = CommunityBiometricPreparationError(stage: .protectedKeyCreate,
            underlying: NSError(domain: "com.apple.LocalAuthentication", code: -1000))
        let session = SoftwareKeyCreationSession(material: try material(), createFailure: failure)
        do { _ = try await CommunityBiometricKeyCandidate.make(using: session); XCTFail("Expected key creation refusal") }
        catch { XCTAssertEqual(error as? CommunityBiometricPreparationError, failure) }
        XCTAssertEqual(session.events, ["evaluate", "create-capture", "invalidate"])
    }
    func testLateAuthorizationAfterCancellationCannotGenerateAKey() async throws {
        let gate = SoftwareCreationGate(), session = SoftwareKeyCreationSession(material: try material(), authorize: { await gate.wait() })
        let task = Task { try await CommunityBiometricKeyCandidate.make(using: session) }
        while !(await gate.waiting) { await Task.yield() }
        task.cancel(); await gate.release()
        do { _ = try await task.value; XCTFail("Cancelled evaluation must not create a key") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(session.operations, [LAAccessControlOperation.createKey.rawValue])
        XCTAssertFalse(session.events.contains("create-capture")); XCTAssertTrue(session.events.contains("invalidate"))
    }
    func testAlreadyCancelledRequestDoesNotEvaluateOrCreate() async throws {
        let gate = SoftwareCreationGate(), session = SoftwareKeyCreationSession(material: try material())
        let task = Task { await gate.wait(); return try await CommunityBiometricKeyCandidate.make(using: session) }
        while !(await gate.waiting) { await Task.yield() }
        task.cancel(); await gate.release()
        do { _ = try await task.value; XCTFail("Cancelled request must not start authentication") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertFalse(session.events.isEmpty)
        XCTAssertTrue(session.events.allSatisfy { $0 == "invalidate" }) // cancellation and defer may both invalidate, idempotently.
    }
    func testExplicitOwnerPolicyAuthenticatesBeforeCreatingAndPreservesItsDeclaredMaterial() async throws {
        let owner = try CommunityBiometricKeyCandidate.Material(wrappedBlob: Data("software-owner".utf8), publicKey: P256.Signing.PrivateKey().publicKey.x963Representation, policy: .macOSOwnerPresence)
        let session = SoftwareKeyCreationSession(material: owner)
        let result = try await CommunityBiometricKeyCandidate.make(using: session, policy: .macOSOwnerPresence)
        XCTAssertEqual(session.events, ["owner-auth", "evaluate", "create-capture", "invalidate"])
        XCTAssertEqual(result.policy, .macOSOwnerPresence)
        let refused = SoftwareKeyCreationSession(material: owner, authorize: { throw CancellationError() })
        do { _ = try await CommunityBiometricKeyCandidate.make(using: refused, policy: .macOSOwnerPresence); XCTFail() }
        catch let error as CommunityBiometricPreparationError { XCTAssertEqual(error.stage, .ownerAuthentication) }
        XCTAssertFalse(refused.events.contains("create-capture"))
    }
    func testACLAndProductionContextBoundaryStayExactAndLegacyFactoryIsUntouched() throws {
        var expected: SecAccessControlCreateFlags = [.privateKeyUsage, .biometryCurrentSet, .or]
        if #available(macOS 15.0, *) { expected.insert(.companion) } else { expected.insert(.watch) }
        XCTAssertEqual(CommunityBiometricKeyCandidate.creationFlags, expected)
        XCTAssertFalse(CommunityBiometricKeyCandidate.creationFlags.contains(.userPresence))
        XCTAssertFalse(CommunityBiometricKeyCandidate.creationFlags.contains(.devicePasscode))
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "Sources/ScreenControlCore/CommunityBiometricKeyCandidate.swift")
        let source = try String(contentsOf: file, encoding: .utf8)
        XCTAssertTrue(source.contains("kSecAttrAccessibleWhenUnlockedThisDeviceOnly"))
        XCTAssertTrue(source.contains("context.evaluateAccessControl(access, operation: operation, localizedReason: reason)"))
        XCTAssertTrue(source.contains("PrivateKey(accessControl: access, authenticationContext: context)"))
        XCTAssertTrue(source.contains("touchIDAuthenticationAllowableReuseDuration = 0"))
        XCTAssertTrue(source.contains("if policy == .macOSOwnerPresence"))
        XCTAssertTrue(source.contains("context.evaluatePolicy(.deviceOwnerAuthentication"))
        XCTAssertTrue(source.contains("key.signature(for: probe)"))
        XCTAssertFalse(source.contains("setCredential("))
        XCTAssertEqual(CommunityBiometricKeyCandidate.creationFlags(for: .biometric), expected)
        XCTAssertEqual(CommunityBiometricKeyCandidate.creationFlags(for: .macOSOwnerPresence), [.privateKeyUsage, .userPresence])
    }
}
#endif
