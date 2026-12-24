#if !CORE_CHECKS
import XCTest
import Foundation
import CryptoKit
@testable import ScreenControlCore

/// Revision 6 (docs/design/community-desktop-trust-2026-11-03.md): the Viewer's half of a Mac joining by itself.
private struct AutoJoinFixture: @unchecked Sendable {
    let issuer = P256.Signing.PrivateKey(), host = SoftwareSigner(), bio = P256.Signing.PrivateKey(), operation = SoftwareSigner()
    let profile = UUID().uuidString.lowercased(), device = UUID().uuidString.lowercased(), community = UUID().uuidString.lowercased()
    let ticket = UUID().uuidString.lowercased(), now = Date(timeIntervalSince1970: 1_800_000_000)
    var authority: ScreenCommunityAuthority { try! ScreenCommunityAuthority(origin: URL(string: "https://auto-join-fixture.workers.dev")!, issuer: issuer.publicKey, profileID: profile) }
    func plan(device: String? = nil) throws -> CommunityAccessPlan {
        try .init(profileId: profile, deviceId: device ?? self.device, name: "1호", kind: .desktop, hostKey: host.publicKey.x963Representation,
                  biometricKey: bio.publicKey.x963Representation, operationKey: operation.publicKey.x963Representation, capabilities: [.screenView, .receiveView])
    }
    /// What the Viewer sends: the owner signs the exact id, nonce and ticket before the request is built around them.
    func request(plan: CommunityAccessPlan, owner: P256.Signing.PrivateKey? = nil, ticket: String? = nil, signedTicket: String? = nil, actor: String? = nil) throws -> CommunityAccessRequest {
        let id = UUID(), nonce = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        let bytes = try CommunityAutoJoin.ownerBytes(requestId: id.uuidString.lowercased(), nonce: ScreenCommunityRequest.base64(nonce),
                                                     profileId: profile, digest: plan.digest, ticketId: signedTicket ?? ticket ?? self.ticket)
        let signature = try (owner ?? bio).signature(for: CommunityAutoJoin.ownerDomain + bytes).rawRepresentation
        return try CommunityAccessRequest(operation: .autoJoin, actor: actor, argumentsJSON: CommunityAutoJoin.arguments(plan: plan, ticketId: ticket ?? self.ticket, ownerSignature: signature),
                                          now: now, id: id, nonce: nonce)
    }
    func validate(_ request: CommunityAccessRequest) throws {
        try CommunityAccessRequest.validateHostProof(Data("agentstoz.community-access.request/v2\0".utf8) + request.bytes, profileId: profile, deviceId: device,
            hostKey: host.publicKey.x963Representation, biometricKey: bio.publicKey.x963Representation, certificate: nil, now: now)
    }
    func reply(_ kind: String, _ value: Any, id: String = UUID().uuidString.lowercased(), date: Date? = nil) throws -> ScreenCommunityEnvelope {
        let bytes = try JSONSerialization.data(withJSONObject: [2, kind, id, Int64((date ?? now).timeIntervalSince1970 * 1000), value], options: .withoutEscapingSlashes)
        let sig = try issuer.signature(for: Data("agentstoz.community-access.response/v2\0".utf8) + bytes)
        return .init(payload: ScreenCommunityRequest.base64(bytes), signature: ScreenCommunityRequest.base64(sig.rawRepresentation))
    }
}
private final class AutoJoinJournal: @unchecked Sendable {
    private let lock = NSLock(); private var value: CommunityAccessJournal?
    func save(_ journal: CommunityAccessJournal?) { lock.withLock { value = journal } }
    func read() -> CommunityAccessJournal? { lock.withLock { value } }
}
private actor LostAutoJoin {
    let fixture: AutoJoinFixture
    var original: (id: String, envelope: ScreenCommunityEnvelope)?, joins = 0
    init(_ fixture: AutoJoinFixture) { self.fixture = fixture }
    func send(_ envelope: ScreenCommunityEnvelope, _ id: String) throws -> CommunityAccessReply {
        let fields = try JSONSerialization.jsonObject(with: ScreenCommunityRequest.decodeBase64(envelope.payload)) as! [Any]
        if fields[1] as? String == "auto-join" {
            joins += 1; original = (id, try fixture.reply("authorization", ["admitted": true], id: id, date: Date()))
            throw URLError(.networkConnectionLost)
        }
        guard fields[1] as? String == "receipt", let original else { throw ScreenCommunityError.malformed }
        let result: [String: Any] = ["payload": original.envelope.payload, "signature": original.envelope.signature]
        return try .verify(fixture.reply("receipt", ["originalRequestId": original.id, "result": result], id: id, date: Date()), authority: fixture.authority, requestId: id)
    }
}

final class CommunityAutoJoinChecks: XCTestCase {
    func testOwnerBytesAreExactlyWhatTheWorkerStringifies() throws {
        let id = "11111111-1111-4111-8111-111111111111", profile = "22222222-2222-4222-8222-222222222222", ticket = "33333333-3333-4333-8333-333333333333"
        let nonce = ScreenCommunityRequest.base64(Data(repeating: 0xfb, count: 32)), digest = String(repeating: "ab", count: 32)
        let bytes = try CommunityAutoJoin.ownerBytes(requestId: id, nonce: nonce, profileId: profile, digest: digest, ticketId: ticket)
        // JSON.stringify([1,requestId,nonce,profileId,digest,ticketId]) in cloud/screen-community/src/accessProtocol.ts.
        XCTAssertEqual(String(decoding: bytes, as: UTF8.self), "[1,\"\(id)\",\"\(nonce)\",\"\(profile)\",\"\(digest)\",\"\(ticket)\"]")
        XCTAssertTrue(nonce.contains("_") || nonce.contains("-"), "base64url, never an escaped slash")
        XCTAssertThrowsError(try CommunityAutoJoin.ownerBytes(requestId: id, nonce: nonce, profileId: profile, digest: digest.uppercased(), ticketId: ticket))
        XCTAssertThrowsError(try CommunityAutoJoin.ownerBytes(requestId: id, nonce: "short", profileId: profile, digest: digest, ticketId: ticket))
    }
    func testTheScreenHostSignsAnAutoJoinOnlyWithThisMacsOwnApprovalOfThatExactRequest() async throws {
        let f = AutoJoinFixture(), plan = try f.plan()
        try f.validate(f.request(plan: plan))
        // The Viewer's own path: prepare() signs with this Mac's BIO key and fixes the id and nonce the request then carries.
        let prepared = try await CommunityAutoJoin.prepare(plan: plan, ticketId: f.ticket, owner: SoftwareSigner(key: f.bio))
        try f.validate(CommunityAccessRequest(operation: .autoJoin, actor: nil, argumentsJSON: prepared.values, now: f.now, id: prepared.id, nonce: prepared.nonce))
        XCTAssertThrowsError(try f.validate(CommunityAccessRequest(operation: .autoJoin, actor: nil, argumentsJSON: prepared.values, now: f.now, id: prepared.id)), "a fresh nonce breaks the owner proof")
        // Another key, another ticket than the one signed, an actor, or another device's plan: the host key never signs it.
        XCTAssertThrowsError(try f.validate(f.request(plan: plan, owner: P256.Signing.PrivateKey())))
        XCTAssertThrowsError(try f.validate(f.request(plan: plan, ticket: UUID().uuidString.lowercased(), signedTicket: f.ticket)))
        XCTAssertThrowsError(try f.validate(f.request(plan: plan, actor: UUID().uuidString.lowercased())))
        XCTAssertThrowsError(try f.validate(f.request(plan: try f.plan(device: UUID().uuidString.lowercased()))))
        // The owner proof binds the request's own nonce: the same arguments around a fresh nonce are refused.
        let signed = try f.request(plan: plan), fields = try JSONSerialization.jsonObject(with: signed.bytes) as! [Any]
        let rebuilt = try CommunityAccessRequest(operation: .autoJoin, actor: nil, argumentsJSON: JSONSerialization.data(withJSONObject: fields[6]), now: f.now, id: UUID(uuidString: signed.id)!)
        XCTAssertThrowsError(try f.validate(rebuilt))
        XCTAssertThrowsError(try CommunityAccessRequest(operation: .autoJoin, actor: nil, argumentsJSON: Data("[]".utf8), nonce: Data(count: 31)))
    }
    func testALostAutoJoinAnswerIsReadBackFromItsReceiptAndNeverSentAgain() async throws {
        let f = AutoJoinFixture(), plan = try f.plan(), box = AutoJoinJournal(), service = LostAutoJoin(f)
        let exchange: CommunityAccessCoordinator.Exchange = { try await service.send($0, $1) }
        let coordinator = CommunityAccessCoordinator(authority: f.authority, pending: nil, save: box.save, exchange: exchange)
        let request = try f.request(plan: plan), args = try JSONSerialization.data(withJSONObject: (try JSONSerialization.jsonObject(with: request.bytes) as! [Any])[6])
        do { _ = try await coordinator.request(.autoJoin, actor: nil, argumentsJSON: args, signer: f.host, mutation: true, id: UUID(uuidString: request.id)!, nonce: ScreenCommunityRequest.decodeBase64(request.nonce)); XCTFail("answer lost") }
        catch is URLError {}
        let pending = try XCTUnwrap(box.read()); XCTAssertEqual(pending.operation, "auto-join"); XCTAssertEqual(pending.id, request.id)
        do { _ = try await coordinator.request(.autoJoin, actor: nil, argumentsJSON: args, signer: f.host, mutation: true); XCTFail("must recover first") }
        catch ScreenCommunityError.service(let code) { XCTAssertEqual(code, "RECOVER_EXISTING_REQUEST") }
        let recovered = try await coordinator.recover(using: f.host)
        XCTAssertEqual(recovered.kind, "authorization"); XCTAssertEqual(recovered.requestId, pending.id)
        try await coordinator.acknowledge(pending.id); XCTAssertNil(box.read())
        let joins = await service.joins; XCTAssertEqual(joins, 1)
    }
    func testAnAutoJoinFenceClosesOnlyWithAnAbsenceProofBoundToThatSignedRequest() async throws {
        let f = AutoJoinFixture(), plan = try f.plan(), request = try f.request(plan: plan), envelope = try await request.signed(by: f.host)
        let original = try CommunityOriginalPrepare(envelope)
        XCTAssertEqual(original.operation, "auto-join"); XCTAssertEqual(original.id, request.id); XCTAssertEqual(try original.plan.digest, try plan.digest)
        let journal = CommunityAccessJournal(id: request.id, operation: "auto-join", actor: nil, envelope: envelope), box = AutoJoinJournal()
        box.save(journal)
        let coordinator = CommunityAccessCoordinator(authority: f.authority, pending: journal, save: box.save, exchange: { _, _ in XCTFail("no dispatch"); throw ScreenCommunityError.malformed })
        func absence(_ bound: CommunityOriginalPrepare?, after seconds: TimeInterval) throws -> CommunityRegistrationAbsence {
            let date = f.now.addingTimeInterval(seconds)
            let body: [String: Any] = ["communityId": f.community, "profileId": f.profile, "deviceId": f.device, "planDigest": try plan.digest,
                "originalRequestId": bound?.id as Any? ?? NSNull(), "originalRequestHash": bound?.envelopeHash as Any? ?? NSNull(), "originalIssuedAt": bound?.issuedAt as Any? ?? NSNull()]
            return try .verify(CommunityAccessReply.verify(f.reply("registration-absent", body, date: date), authority: f.authority, now: date), authority: f.authority, plan: plan, now: date)
        }
        do { try await coordinator.resolveExpiredPrepare(using: absence(nil, after: 61), now: f.now.addingTimeInterval(61)); XCTFail("unbound") } catch {}
        do { try await coordinator.resolveExpiredPrepare(using: absence(original, after: 59), now: f.now.addingTimeInterval(59)); XCTFail("still deliverable") } catch {}
        XCTAssertNotNil(box.read())
        try await coordinator.resolveExpiredPrepare(using: absence(original, after: 61), now: f.now.addingTimeInterval(61))
        XCTAssertNil(box.read())
        // The host signs the read-only lookup that carries this original, as it does for a prepare.
        let lookup = try CommunityAccessRequest(operation: .recoverRegistration, actor: nil,
            argumentsJSON: JSONSerialization.data(withJSONObject: [JSONSerialization.jsonObject(with: JSONEncoder().encode(plan)), ["payload": envelope.payload, "signature": envelope.signature]]), now: f.now)
        try CommunityAccessRequest.validateHostProof(Data("agentstoz.community-access.request/v2\0".utf8) + lookup.bytes, profileId: f.profile, deviceId: f.device,
            hostKey: f.host.publicKey.x963Representation, biometricKey: f.bio.publicKey.x963Representation, certificate: nil, now: f.now)
    }
    func testTheMainAppsTicketAnswerIsEitherOneTicketOrOneKnownCode() throws {
        let ticket = UUID().uuidString.lowercased()
        func answer(_ object: Any) throws -> String { try CommunityEnrollmentTransport.joinTicketAnswer(JSONSerialization.data(withJSONObject: object)) }
        XCTAssertEqual(try answer(["success": true, "ticketId": ticket]), ticket)
        for (code, expected) in [("not-configured", "JOIN_TICKET_NOT_CONFIGURED"), ("backend-missing", "JOIN_TICKET_BACKEND_MISSING"), ("main-unavailable", "JOIN_TICKET_MAIN_UNAVAILABLE")] {
            XCTAssertThrowsError(try answer(["success": false, "code": code])) { XCTAssertEqual($0 as? ScreenCommunityError, .service(expected)) }
        }
        let malformed: [[String: Any]] = [["success": true, "ticketId": ticket.uppercased()], ["success": true, "ticketId": ticket, "key": "x"], ["success": false, "code": "Not Configured"], ["success": false], ["ticketId": ticket]]
        for bad in malformed {
            XCTAssertThrowsError(try answer(bad)) { XCTAssertEqual($0 as? ScreenCommunityError, .malformed) }
        }
    }
    func testJoinNoticesAreReadStrictlyAndNeverOfferToUndoYourselfOrARemovedMac() throws {
        let f = AutoJoinFixture(), joined = UUID().uuidString.lowercased(), mine = UUID().uuidString.lowercased()
        func row(_ enrollment: String, removed: Bool, isSelf: Bool, revocable: Bool) -> [String: Any] {
            ["joinId": UUID().uuidString.lowercased(), "enrollmentId": enrollment, "name": "1호", "change": "joined", "at": 1_800_000_000_000, "removed": removed, "self": isSelf, "revocable": revocable]
        }
        let value: [String: Any] = ["communityId": f.community, "autoJoin": "on", "notices": [row(joined, removed: false, isSelf: false, revocable: true), row(mine, removed: false, isSelf: true, revocable: true), row(joined, removed: true, isSelf: false, revocable: true)]]
        let reply = try CommunityAccessReply.verify(f.reply("join-notices", value), authority: f.authority, now: f.now)
        let notices = try CommunityJoinNotices.checked(reply, communityId: f.community)
        XCTAssertEqual(notices.autoJoin, .on); XCTAssertEqual(notices.notices.map(\.revocable), [true, false, false])
        XCTAssertThrowsError(try CommunityJoinNotices.checked(reply, communityId: UUID().uuidString.lowercased()))
        var extra = value; extra["notices"] = [row(joined, removed: false, isSelf: false, revocable: true).merging(["role": "admin"]) { a, _ in a }]
        XCTAssertThrowsError(try CommunityJoinNotices.checked(CommunityAccessReply.verify(f.reply("join-notices", extra), authority: f.authority, now: f.now), communityId: f.community))
    }
}
#endif
