import Foundation
import CryptoKit
import Security

public enum CommunityAutomaticKey {
    /// Only the authenticated issuer can turn this public key into device authority. Existing biometric keys
    /// remain unchanged. The wrapped key is stored only in the signed helper's private Keychain account.
    public static func make() throws -> Data {
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, &error) else {
            throw ScreenCommunityError.malformed
        }
        return try SecureEnclave.P256.Signing.PrivateKey(accessControl: access).dataRepresentation
    }
}
public struct CommunityAccessJournal: Codable, Equatable, Sendable {
    public let id: String
    public let operation: String
    public let actor: String?
    public let envelope: ScreenCommunityEnvelope
}
/// One durable unknown-result fence per registration/account. It never persists a mobile use-session key.
/// A verified reply is acknowledged only after the caller validates its exact subject and commits the result.
public actor CommunityAccessCoordinator {
    public typealias Exchange = @Sendable (ScreenCommunityEnvelope, String) async throws -> CommunityAccessReply
    private let authority: ScreenCommunityAuthority
    private let exchange: Exchange
    private let save: @Sendable (CommunityAccessJournal?) throws -> Void
    private var pending: CommunityAccessJournal?
    private var busy = false
    public init(authority: ScreenCommunityAuthority, pending: CommunityAccessJournal?, save: @escaping @Sendable (CommunityAccessJournal?) throws -> Void, exchange: Exchange? = nil) {
        self.authority = authority; self.pending = pending; self.save = save
        self.exchange = exchange ?? { try await CommunityAccessHTTP(authority: authority).send($0, requestId: $1) }
    }
    public func snapshot() -> CommunityAccessJournal? { pending }
    public func request(_ operation: CommunityAccessRequest.Operation, actor: String?, argumentsJSON: Data,
                        signer: any TranscriptSigner, mutation: Bool = false, observedAt: Date = Date(),
                        id: UUID = UUID(), nonce: Data? = nil) async throws -> CommunityAccessReply {
        guard !busy else { throw ScreenCommunityError.service("BUSY") }
        guard !mutation || pending == nil else { throw ScreenCommunityError.service("RECOVER_EXISTING_REQUEST") }
        busy = true; defer { busy = false }
        let request = try CommunityAccessRequest(operation: operation, actor: actor, argumentsJSON: argumentsJSON, now: observedAt, id: id, nonce: nonce)
        let envelope = try await request.signed(by: signer)
        if mutation {
            let intent = CommunityAccessJournal(id: request.id, operation: operation.rawValue, actor: actor, envelope: envelope)
            try save(intent); pending = intent
        }
        do { return try await exchange(envelope, request.id) }
        catch ScreenCommunityError.service(let code) where !["UNAVAILABLE", "SERVICE_UNAVAILABLE", "REQUEST_CONFLICT"].contains(code) {
            if mutation { try save(nil); pending = nil }
            throw ScreenCommunityError.service(code)
        }
    }
    /// Only a fresh issuer proof tied to the exact old signed prepare can close an expired staging fence.
    /// Approval/management/other unknown outcomes are never cleared here and no request is dispatched.
    public func resolveExpiredPrepare(using absence:CommunityRegistrationAbsence,now:Date=Date()) throws {
        guard let original=pending else { return }
        // An auto-join (revision 6) is fenced the same way: its absence proof binds that exact signed request.
        guard [CommunityAccessRequest.Operation.prepare,.autoJoin].map(\.rawValue).contains(original.operation),original.actor==nil else { throw ScreenCommunityError.service("RECOVER_EXISTING_REQUEST") }
        let checked=try CommunityOriginalPrepare(original.envelope)
        guard checked.id==original.id,absence.matches(checked.plan,authority:authority,now:now),absence.originalRequestId==checked.id,
              absence.originalRequestHash==checked.envelopeHash,absence.originalIssuedAt==checked.issuedAt,absence.issuedAt>checked.issuedAt+60_000 else { throw ScreenCommunityError.wrongCommunity }
        try save(nil);pending=nil
    }
    public func acknowledge(_ requestId: String) throws {
        guard let pending, pending.id == requestId else { throw ScreenCommunityError.wrongRequest }
        try save(nil); self.pending = nil
    }
    public func resolveOwnerAbsence(_ absence:CommunityOwnerAbsence,now:Date=Date())throws {
        guard let original=pending,absence.matches(original,authority:authority,now:now) else {throw ScreenCommunityError.wrongRequest}
        try save(nil);pending=nil
    }
    public func recover(using host: any TranscriptSigner) async throws -> CommunityAccessReply {
        guard !busy, let original = pending else { throw ScreenCommunityError.service("NO_PENDING_REQUEST") }
        busy = true; defer { busy = false }
        let args = try JSONSerialization.data(withJSONObject: [original.id])
        let request = try CommunityAccessRequest(operation: .receipt, actor: original.actor, argumentsJSON: args)
        let outer = try await exchange(request.signed(by: host), request.id)
        guard outer.kind == "receipt" else { throw ScreenCommunityError.wrongRequest }
        let object = try AccessValue.object(outer.value, ["originalRequestId", "result"])
        guard object["originalRequestId"] as? String == original.id else { throw ScreenCommunityError.wrongRequest }
        let envelope = try JSONDecoder().decode(ScreenCommunityEnvelope.self, from: JSONSerialization.data(withJSONObject: object["result"] as Any))
        let result = try CommunityAccessReply.verify(envelope, authority: authority)
        let expected: [String: String] = ["prepare": "prepared", "auto-join": "authorization", "approve": "authorization", "approve-management": "authorization", "session-open": "session", "activity": "session", "session-close": "session-closed", "owner-delegation-set":"owner-delegation", "owner-recovery-request":"owner-recovery", "owner-recovery-publish":"owner-recovery", "owner-recovery-approve":"owner-recovery", "owner-recovery-result":"owner-recovery"]
        guard result.requestId == original.id, result.kind == expected[original.operation] else { throw ScreenCommunityError.wrongRequest }
        return result // Caller validates and commits the exact result, then acknowledges the original ID.
    }
}

/// Shares one receiver refresh (status + directory, two requests) between Screen's callers. 2026-11-08 on 3호 an idle Screen
/// refreshed every 2.8 s, because the owner-recovery tick and each Viewer's poll forced one and nothing coalesced them.
/// Read-only polls call `refreshIfStale`: it reuses a refresh younger than `maxAge` while the stored authorization still has
/// `minimumRemaining` left, and otherwise starts one refresh that every concurrent caller joins. `refresh` is for turning on,
/// session renewal and releasing an input hold: it always waits for a refresh that started after it was asked. A failed
/// refresh leaves nothing cached, so the next caller asks again. The gate decides only when to ask; the caller's fetch
/// still verifies every reply against the issuer.
public actor CommunityAccessRefreshGate {
    public typealias Fetch = @Sendable () async throws -> Void
    private struct Flight { let id: UInt64, startedAt: Date, task: Task<Void, Error> }
    private let maxAge: TimeInterval, minimumRemaining: TimeInterval
    private let now: @Sendable () -> Date
    private var flight: Flight?
    private var refreshedAt: Date?
    private var flights: UInt64 = 0
    /// Callers that waited on a refresh already in flight instead of asking themselves (checks only).
    private(set) var joins = 0
    /// Forced callers that waited out a refresh which began before they asked (checks only).
    private(set) var waits = 0

    public init(maxAge: TimeInterval = 60, minimumRemaining: TimeInterval = 20, now: @escaping @Sendable () -> Date = { Date() }) {
        self.maxAge = maxAge; self.minimumRemaining = minimumRemaining; self.now = now
    }

    /// `expiresAt` is the stored authorization's expiry when the caller asks; nil (none stored) always refreshes.
    public func refreshIfStale(expiresAt: Date?, _ fetch: @escaping Fetch) async throws {
        if let flight { joins += 1; return try await flight.task.value }
        let at = now()
        if let refreshedAt, let expiresAt, refreshedAt <= at, at.timeIntervalSince(refreshedAt) < maxAge,
           expiresAt.timeIntervalSince(at) >= minimumRemaining { return }
        try await run(fetch)
    }

    public func refresh(_ fetch: @escaping Fetch) async throws {
        // Flights are numbered as they start, so every flight above `asked` began after this call. Not the clock: one that
        // reads the same instant, or was set back during a flight, would let this join a refresh that began before it.
        let asked = flights
        while let flight {
            if flight.id > asked { joins += 1; return try await flight.task.value }
            waits += 1
            _ = try? await flight.task.value // Cleared by the flight itself before this resumes, so the loop moves on.
        }
        try await run(fetch)
    }

    private func run(_ fetch: @escaping Fetch) async throws {
        flights &+= 1
        let id = flights, startedAt = now()
        // Isolated to this actor: it lands before any caller awaiting its value resumes.
        let task = Task<Void, Error> { [self] in
            do { try await fetch() } catch { land(id, startedAt: startedAt, succeeded: false); throw error }
            land(id, startedAt: startedAt, succeeded: true)
        }
        flight = Flight(id: id, startedAt: startedAt, task: task)
        try await task.value
    }
    private func land(_ id: UInt64, startedAt: Date, succeeded: Bool) {
        guard flight?.id == id else { return }
        flight = nil; refreshedAt = succeeded ? startedAt : nil
    }
}
