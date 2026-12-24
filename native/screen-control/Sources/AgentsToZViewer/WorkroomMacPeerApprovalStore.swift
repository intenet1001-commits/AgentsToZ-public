#if os(macOS)
import Foundation
import ScreenControlCore

/// Only the Viewer loads the Secure Enclave representation. The community carrier receives the public enrollment and proof.
@MainActor
struct WorkroomMacPeerApprovalStore {
    struct Nomination: Equatable {
        let publicKey: Data
        let fingerprint: String
    }

    private struct Key: Codable, Equatable {
        let hostID: String
        let representation: Data
    }

    private struct Pin: Codable, Equatable {
        let hostID: String
        let hostPublicKey: Data
        let approverFingerprint: String
    }

    private let read: (String) throws -> Data?
    private let insert: (String, Data) throws -> Bool
    private let makeKey: () throws -> Data
    private let readPublicKey: (Data) throws -> Data

    init(
        read: @escaping (String) throws -> Data? = { try KeychainTargets(account: $0).read() },
        insert: @escaping (String, Data) throws -> Bool = { try KeychainTargets(account: $0).insert($1) },
        makeKey: @escaping () throws -> Data = WorkroomPeerBiometricApproval.createKey,
        readPublicKey: @escaping (Data) throws -> Data = WorkroomPeerBiometricApproval.publicKey(for:)
    ) {
        self.read = read
        self.insert = insert
        self.makeKey = makeKey
        self.readPublicKey = readPublicKey
    }

    nonisolated static func keyAccount(_ deviceID: String) -> String { "workroom-approval-key-v1/" + deviceID }
    nonisolated static func pinAccount(_ deviceID: String) -> String { "workroom-approval-pin-v1/" + deviceID }

    /// The peer and host ID come from the authenticated community directory and its identify reply.
    func prepare(deviceID: String, hostID: String) throws -> Nomination {
        try validate(deviceID)
        try validate(hostID)
        let account = Self.keyAccount(deviceID)
        let pin = try load(Pin.self, Self.pinAccount(deviceID))
        let key: Key
        if let saved = try load(Key.self, account) {
            key = saved
        } else {
            guard pin == nil else { throw WorkroomPeerApprovalError.wrongApprover }
            let pending = Key(hostID: hostID, representation: try makeKey())
            if try insert(account, JSONEncoder().encode(pending)) {
                key = pending
            } else if let winner = try load(Key.self, account) {
                key = winner
            } else {
                throw WorkroomPeerApprovalError.wrongApprover
            }
        }
        guard key.hostID == hostID else { throw WorkroomPeerApprovalError.wrongHost }
        let nomination = try nomination(key)
        if let pin, pin.hostID != hostID || pin.approverFingerprint != nomination.fingerprint {
            throw WorkroomPeerApprovalError.wrongHost
        }
        return nomination
    }

    /// This stores only the verified enrollment reply and will never replace a different pinned host key.
    func pin(deviceID: String, hostID: String, hostPublicKey: Data, approverFingerprint: String) throws {
        try validate(deviceID)
        try validate(hostID)
        guard let key = try load(Key.self, Self.keyAccount(deviceID)), key.hostID == hostID else {
            throw WorkroomPeerApprovalError.wrongHost
        }
        _ = try ScreenControlIdentity.fingerprint(ofEncodedPublicKey: hostPublicKey)
        guard try nomination(key).fingerprint == approverFingerprint else {
            throw WorkroomPeerApprovalError.wrongApprover
        }
        let pin = Pin(hostID: hostID, hostPublicKey: hostPublicKey, approverFingerprint: approverFingerprint)
        let account = Self.pinAccount(deviceID)
        if let current = try load(Pin.self, account) {
            guard current == pin else { throw WorkroomPeerApprovalError.wrongHost }
            return
        }
        if try insert(account, JSONEncoder().encode(pin)) { return }
        guard try load(Pin.self, account) == pin else { throw WorkroomPeerApprovalError.wrongHost }
    }

    func pinnedFingerprint(deviceID: String) throws -> String? {
        try validate(deviceID)
        guard let pin = try load(Pin.self, Self.pinAccount(deviceID)) else { return nil }
        guard let key = try load(Key.self, Self.keyAccount(deviceID)), key.hostID == pin.hostID,
              try nomination(key).fingerprint == pin.approverFingerprint else {
            throw WorkroomPeerApprovalError.wrongApprover
        }
        return pin.approverFingerprint
    }

    /// Validate a request before the Viewer shows the Workroom label or opens a Touch ID prompt.
    func verifyForReview(deviceID: String, request: WorkroomPeerApprovalChallenge, hostSignature: String) throws {
        let (_, pin) = try registeredCredential(deviceID: deviceID, request: request)
        try request.verifyHost(signature: hostSignature, enrolledHostId: pin.hostID, hostPublicKey: pin.hostPublicKey,
                               now: Int64(Date().timeIntervalSince1970 * 1000))
    }

    /// Call from the approval button for the selected request. The established biometric signer verifies the host,
    /// requires Touch ID, and signs only these approval bytes.
    func approve(deviceID: String, request: WorkroomPeerApprovalChallenge, hostSignature: String,
                 hostDisplayName: String, proof _: HumanProof) async throws -> WorkroomPeerApprovalProof {
        let (key, pin) = try registeredCredential(deviceID: deviceID, request: request)
        let proof = try await WorkroomPeerBiometricApproval.approve(
            request, hostSignature: hostSignature, enrolledHostId: pin.hostID, hostPublicKey: pin.hostPublicKey,
            enrolledKey: key.representation, hostDisplayName: hostDisplayName
        )
        guard try load(Key.self, Self.keyAccount(deviceID)) == key, try load(Pin.self, Self.pinAccount(deviceID)) == pin else {
            throw WorkroomPeerApprovalError.wrongApprover
        }
        return proof
    }

    private func registeredCredential(deviceID: String, request: WorkroomPeerApprovalChallenge) throws -> (Key, Pin) {
        try validate(deviceID)
        guard let key = try load(Key.self, Self.keyAccount(deviceID)),
              let pin = try load(Pin.self, Self.pinAccount(deviceID)),
              key.hostID == pin.hostID, pin.approverFingerprint == request.approverKeyFingerprint,
              try nomination(key).fingerprint == pin.approverFingerprint else {
            throw WorkroomPeerApprovalError.wrongApprover
        }
        return (key, pin)
    }

    private func nomination(_ key: Key) throws -> Nomination {
        let publicKey = try readPublicKey(key.representation)
        let fingerprint = try ScreenControlIdentity.fingerprint(ofEncodedPublicKey: publicKey)
        return Nomination(publicKey: publicKey, fingerprint: fingerprint.map { String(format: "%02x", $0) }.joined())
    }

    private func validate(_ id: String) throws {
        guard UUID(uuidString: id)?.uuidString.lowercased() == id else { throw WorkroomPeerApprovalError.malformed }
    }

    private func load<Value: Decodable>(_ type: Value.Type, _ account: String) throws -> Value? {
        guard let bytes = try read(account) else { return nil }
        guard bytes.count <= 4096 else { throw WorkroomPeerApprovalError.malformed }
        return try JSONDecoder().decode(type, from: bytes)
    }
}
#endif
