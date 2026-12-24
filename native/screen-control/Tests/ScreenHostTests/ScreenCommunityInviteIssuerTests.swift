#if os(macOS) && !CORE_CHECKS
import CryptoKit
import Foundation
import os
import XCTest
@testable import ScreenHost
@testable import ScreenControlCore

final class ScreenCommunityInviteIssuerTests: XCTestCase {
    func testLiveSignedMacKeyAndPinnedAccountRequiredAtEveryRead() throws {
        let now = Date(), issuer = P256.Signing.PrivateKey(), mac = P256.Signing.PrivateKey()
        let profile = UUID().uuidString.lowercased()
        let authority = try ScreenCommunityAuthority(origin: URL(string: "https://fixture.workers.dev")!, issuer: issuer.publicKey, profileID: profile)
        let anchor = ScreenCommunityAnchor(origin: authority.origin.absoluteString, issuerPublicKey: ScreenCommunityRequest.base64(issuer.publicKey.x963Representation), profileId: profile)
        let digest = ScreenCommunityTrustAnchor.digest(anchor)
        let row = ScreenCommunityAnchorRecord(adoption: 1, anchor: anchor, digest: digest, generation: 2, previous: nil, setAt: 1, state: .active)
        let pin = ScreenCommunityAnchorPin(adoption: 1, confirmedAt: 1, digest: digest)
        let runtime = ScreenCommunityTrustAnchor.resolve(info: [ScreenCommunityBundleConfiguration.runtimeTrustKey: "runtime"],
                                                        entitled: { true }, readRecord: { .record(row) }, readPin: { .pin(pin) })
        let time = OSAllocatedUnfairLock(initialState: now), signed = ScreenCommunityInviteIssuer()
        let date: @Sendable () -> Date = { time.withLock { $0 } }
        let template = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().appending(path:"Fixtures/community-desktop-trust-v1.json"))) as? [String:Any])
        var body = try XCTUnwrap(template["receiver"] as? [String:Any])
        let stamp = Int64(now.timeIntervalSince1970 * 1000)
        body["hostPublicKey"] = ScreenCommunityRequest.base64(mac.publicKey.x963Representation)
        body["profileId"] = profile; body["issuedAt"] = stamp; body["expiresAt"] = stamp + 90_000
        func grant(_ values: [String:Any]) throws -> CommunityAuthorization {
            let bytes = try JSONSerialization.data(withJSONObject: [2,"authorization",UUID().uuidString.lowercased(),stamp,values], options: .withoutEscapingSlashes)
            let sig = try issuer.signature(for: Data("agentstoz.community-access.response/v2\0".utf8) + bytes)
            let envelope = ScreenCommunityEnvelope(payload: ScreenCommunityRequest.base64(bytes), signature: ScreenCommunityRequest.base64(sig.rawRepresentation))
            return try CommunityAccessReply.verify(envelope, authority: authority, now: now).authorization(authority: authority, now: now)
        }
        let lease = try grant(body)
        XCTAssertThrowsError(try signed.reader(for: mac.publicKey, now: date, runtime: { runtime }, record: { .record(row) }))
        signed.update(lease, held: false)
        let read = try signed.reader(for: mac.publicKey, now: date, runtime: { runtime }, record: { .record(row) })
        XCTAssertEqual(read()?.anchor, anchor)
        XCTAssertThrowsError(try signed.reader(for: issuer.publicKey, now: date, runtime: { runtime }, record: { .record(row) }))
        XCTAssertThrowsError(try signed.reader(for: mac.publicKey, now: date, runtime: { .none }, record: { .record(row) }))
        XCTAssertThrowsError(try signed.reader(for: mac.publicKey, now: date, runtime: { runtime }, record: { .unavailable }))
        signed.update(lease, held: true); XCTAssertNil(read())
        signed.update(lease, held: false); time.withLock { $0 = now.addingTimeInterval(91) }; XCTAssertNil(read())
        time.withLock { $0 = now }
        body["enrollmentId"] = UUID().uuidString.lowercased()
        signed.update(try grant(body), held: false); XCTAssertNil(read())
        body["revision"] = 42
        signed.update(try grant(body), held: false); XCTAssertNil(read())
    }
}
#endif

#if os(macOS) && !CORE_CHECKS
import Network
import Security

private struct InviteFixtureAttester: AppAttestationVerifying {
    func verify(_ attestation: Data, keyID: Data, clientDataHash: Data, at date: Date) throws -> AppAttestation {
        guard attestation == clientDataHash else { throw AppAttestError.nonceMismatch }
        return AppAttestation(publicKey: P256.Signing.PrivateKey().publicKey, keyID: keyID, receipt: Data())
    }
}
private final class InviteFixtureListener: ScreenRegistrationSource, Sendable {
    let (outcomes, sink) = AsyncStream<RegistrationListener.Outcome>.makeStream()
    func start() async throws -> NWEndpoint.Port { .any }
    func stop() { sink.finish() }
}

extension ScreenCommunityInviteIssuerTests {
    @MainActor func testActualMacRegistrationEntryDisplaysScopedQRRequiresSASAndLeavesExistingDevicesAlone() async throws {
        let rig = try HostRig(), prior = try rig.phone(rig.ownerPhone), phone = HostTestSigner()
        try rig.seed(phones: [prior])
        let priorDevices = try rig.store.devices()
        let issuer = P256.Signing.PrivateKey(), now = rig.clock.now
        let a = ScreenCommunityAnchor(origin: "https://fixture.workers.dev", issuerPublicKey: ScreenCommunityRequest.base64(issuer.publicKey.x963Representation), profileId: UUID().uuidString.lowercased())
        let authority = try ScreenCommunityAuthority(origin: URL(string: a.origin)!, issuer: issuer.publicKey, profileID: a.profileId)
        let digest = ScreenCommunityTrustAnchor.digest(a), pin = ScreenCommunityAnchorPin(adoption: 1, confirmedAt: 1, digest: ScreenCommunityTrustAnchor.digest(a))
        let row = ScreenCommunityAnchorRecord(adoption: 1, anchor: a, digest: digest, generation: 2, previous: nil, setAt: 1, state: .active)
        let resolution = ScreenCommunityTrustAnchor.resolve(info: [ScreenCommunityBundleConfiguration.runtimeTrustKey: "runtime"], entitled:{true}, readRecord:{.record(row)}, readPin:{.pin(pin)})
        let cache = ScreenCommunityTrustCache(clock: {0}, readGeneration: {.generation(2)}, resolve: { _ in (2,resolution) })
        let rawRow = try XCTUnwrap(ScreenCommunityTrustAnchor.serialize(row))
        let keychain = ScreenCommunityAnchorKeychain { _ in
            (errSecSuccess, [kSecValueData as String: rawRow, kSecAttrGeneric as String: Data("2".utf8)] as CFDictionary)
        }
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().appending(path:"Fixtures/community-desktop-trust-v1.json"))) as? [String:Any])
        var body = try XCTUnwrap(fixture["receiver"] as? [String:Any])
        let stamp = Int64(now.timeIntervalSince1970 * 1000)
        body["hostPublicKey"] = ScreenCommunityRequest.key(rig.mac); body["profileId"] = a.profileId; body["issuedAt"] = stamp; body["expiresAt"] = stamp+90_000
        let bytes = try JSONSerialization.data(withJSONObject:[2,"authorization",UUID().uuidString.lowercased(),stamp,body],options:.withoutEscapingSlashes)
        let sig = try issuer.signature(for: Data("agentstoz.community-access.response/v2\0".utf8) + bytes)
        let envelope = ScreenCommunityEnvelope(payload: ScreenCommunityRequest.base64(bytes), signature: ScreenCommunityRequest.base64(sig.rawRepresentation))
        let own = try CommunityAccessReply.verify(envelope, authority: authority, now: now).authorization(authority: authority, now: now)
        let ready = OSAllocatedUnfairLock(initialState: false)
        let window = OSAllocatedUnfairLock(initialState: Optional<RegistrationWindow>.none)
        let final = OSAllocatedUnfairLock(initialState: false)
        let listener = InviteFixtureListener()
        let service = rig.makeService(directoryAuthority: authority, communityTrust: cache, communityAnchorRecords: keychain) { env in
            env.phoneInvite.currentAuthorization = { _ in own }
            env.phoneInvite.open = { _,profile in guard ready.withLock({ $0 }), profile == a.profileId else { throw RegistrationError.refused } }
            env.phoneInvite.check = { invite, record, consume in
                let signature = try await phone.signature(for: invite.workroomDeviceBinding(for: record))
                try CommunityEnrollmentTransport.verifyCommunityDevice(receipt: ["ok":true,"deviceSignature":ScreenCommunityRequest.base64(signature.rawRepresentation)], invite:invite, record:record)
                guard ready.withLock({ $0 }), !final.withLock({ $0 }) else { throw RegistrationError.refused }
                if consume { final.withLock { $0 = true } }
            }
            env.phoneInvite.close = { _ in }
            env.phoneInvite.verifier = InviteFixtureAttester()
            env.registrationSource = { candidate,_,_,_,_ in window.withLock { $0 = candidate }; return listener }
        }
        await service.turnOn()
        service.unifiedAccessChanged(own, peers: [], held: false)
        XCTAssertTrue(service.offersCommunityInvite)
        await service.startRegistration(community: true)
        XCTAssertNil(service.communityInvite, "a signed-in Mac alone cannot expose a community QR")
        XCTAssertNil(window.withLock { $0 })
        ready.withLock { $0 = true }
        await service.startRegistration(community: true)
        guard case .showing = service.registration else { return XCTFail("no QR in the registration panel") }
        let invite = try XCTUnwrap(service.communityInvite)
        XCTAssertEqual(service.proposedCommunity, a)
        let fromQR = try CommunityRegistrationInvite(text: invite.text)
        let record = try fromQR.record(devicePublicKey:phone.publicKey, deviceName:"QA Phone", deviceModel:"Test")
        let accepted = try await XCTUnwrap(window.withLock { $0 }).verify(record: record.encoded(),
            proof: RegistrationProof.proof(for: record, code: fromQR.code), attestation: record.attestationClientDataHash,
            attestationKeyID: Data([1]), now: .now)
        let proposal = try fromQR.openAcknowledgement(accepted.acknowledgement, for: record, expectedProfileID:a.profileId)
        let (host, client) = HostPipeEnd.pair()
        listener.sink.yield(.pending(PendingRegistration(acceptance:accepted,peer:.connector,framed:host,signer:rig.mac)))
        for _ in 0..<100 { if case .confirming = service.registration {break}; try await Task.sleep(for:.milliseconds(5)) }
        guard case .confirming(_,_,let sas) = service.registration else {return XCTFail("no Mac SAS")}
        XCTAssertEqual(sas,proposal.sas)
        XCTAssertFalse(final.withLock { $0 })
        await service.approvePending()
        let reply = try await client.receive()
        XCTAssertEqual(reply.first,1); XCTAssertTrue(proposal.verifiesMacApproval(Data(reply.dropFirst())))
        XCTAssertTrue(final.withLock { $0 })
        XCTAssertEqual(try rig.store.devices(), priorDevices)
        XCTAssertEqual(rig.prompts.suffix(2).map(\.policy), [ScreenAuthentication.phoneInvite,ScreenAuthentication.phoneInvite])
        service.turnOff()
    }
}
#endif
