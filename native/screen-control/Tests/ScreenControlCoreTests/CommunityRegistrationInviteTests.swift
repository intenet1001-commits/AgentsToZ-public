#if !CORE_CHECKS && os(macOS)
import CryptoKit
import Foundation
@testable import ScreenControlCore
import XCTest

@MainActor final class CommunityRegistrationInviteTests: XCTestCase {
    private struct Fixture {
        let mac = SoftwareSigner()
        let phone = SoftwareSigner()
        let issuer = SoftwareSigner()
        let profile = UUID().uuidString.lowercased()
        let code = RegistrationCode.generate()
        var anchor: ScreenCommunityAnchor {
            .init(origin: "https://fixture.workers.dev", issuerPublicKey: ScreenCommunityRequest.key(issuer), profileId: profile)
        }
        func registered(_ selected: ScreenCommunityAnchor? = nil, state: ScreenCommunityAnchorState = .active,
                        adoption: Int64 = 1, sealed: Bool = false, profileID: String? = nil) -> RegisteredCommunityInviteAnchor? {
            let anchor = selected ?? self.anchor
            let digest = ScreenCommunityTrustAnchor.digest(anchor)
            let record = ScreenCommunityAnchorRecord(adoption: adoption, anchor: anchor, digest: digest,
                                                    generation: adoption + 1, previous: nil, setAt: 1, state: state)
            let pin = ScreenCommunityAnchorPin(adoption: adoption, confirmedAt: 1, digest: digest)
            let info: [String: Any] = sealed ? [ScreenCommunityBundleConfiguration.infoKey: anchor.fields]
                : [ScreenCommunityBundleConfiguration.runtimeTrustKey: "runtime"]
            let resolved = ScreenCommunityTrustAnchor.resolve(info: info, entitled: { true },
                                                             readRecord: { .record(record) }, readPin: { .pin(pin) })
            return RegisteredCommunityInviteAnchor(resolution: resolved, record: record, expectedProfileID: profileID ?? profile)
        }
        func nearby(name: String = "Mac", capabilities: RegistrationInvite.Capabilities = []) throws -> RegistrationInvite {
            let key = ScreenControlIdentity.fingerprint(of: mac.publicKey)
            return try .init(macFingerprint: key, code: code, macName: name, hostName: "mac.local",
                             nearbyRegistrationService: ScreenNearby.registrationService(codeID: code.id),
                             nearbyScreenService: ScreenNearby.screenService(fingerprint: key), capabilities: capabilities)
        }
        func invite(name: String = "Mac") throws -> CommunityRegistrationInvite {
            try CommunityRegistrationInvite(nearby: nearby(name: name), registeredAnchor: XCTUnwrap(registered()))
        }
        func window(_ invite: CommunityRegistrationInvite) throws -> RegistrationWindow {
            let current = try XCTUnwrap(registered())
            return try RegistrationWindow(communityInvite: invite, currentRegistration: { current }, checkWorkroom: { _, _ in }, signer: mac, openedAt: .now,
                                          attestationVerifier: EchoAttester())
        }
        func submit(_ record: RegistrationRecord, to window: RegistrationWindow, proof: Data? = nil,
                    attestation: Data? = nil, now: ContinuousClock.Instant = .now) async throws -> RegistrationAcceptance {
            try await window.verify(record: record.encoded(), proof: proof ?? RegistrationProof.proof(for: record, code: code),
                                    attestation: attestation ?? record.attestationClientDataHash, attestationKeyID: Data([1]), now: now)
        }
    }

    func testMacChecksWorkroomDeviceSignatureBeforeSASAndConsumesItOnlyAfterApproval() async throws {
        let f = Fixture(), invite = try f.invite(), registered = try XCTUnwrap(f.registered())
        let record = try invite.record(devicePublicKey: f.phone.publicKey, deviceName: "Phone", deviceModel: "Test")
        let bytes = try invite.workroomDeviceBinding(for: record)
        let signature = try await f.phone.signature(for: bytes)
        let reply = ["ok": true, "deviceSignature": ScreenCommunityRequest.base64(signature.rawRepresentation)] as [String:Any]
        try CommunityEnrollmentTransport.verifyCommunityDevice(receipt: reply, invite: invite, record: record)
        let other = try invite.record(devicePublicKey: f.mac.publicKey, deviceName: "Phone", deviceModel: "Test")
        XCTAssertThrowsError(try CommunityEnrollmentTransport.verifyCommunityDevice(receipt: reply, invite: invite, record: other))
        let different = try f.invite(name: "Next invitation")
        XCTAssertThrowsError(try different.workroomDeviceBinding(for: record))
        XCTAssertThrowsError(try CommunityEnrollmentTransport.verifyCommunityDevice(receipt: ["ok": 1, "deviceSignature": ScreenCommunityRequest.base64(signature.rawRepresentation)], invite: invite, record: record))
        actor Workroom {
            var current = true, consumed = false
            func revoke() { current = false }
            func check(_ incoming: RegistrationRecord, _ final: Bool, expected: RegistrationRecord) throws {
                guard current, !consumed, expected == incoming else { throw RegistrationError.refused }
                if final { consumed = true }
            }
        }
        func submit(_ workroom: Workroom) async throws -> RegistrationAcceptance {
            let window = try RegistrationWindow(communityInvite: invite, currentRegistration: { registered },
                checkWorkroom: { try await workroom.check($0, $1, expected: record) }, signer: f.mac,
                openedAt: .now, attestationVerifier: EchoAttester())
            return try await f.submit(record, to: window)
        }
        let active = Workroom(), accepted = try await submit(active)
        XCTAssertTrue(accepted.isCommunityInvitation)
        let proposal = try invite.openAcknowledgement(accepted.acknowledgement, for: record, expectedProfileID: f.profile)
        let approval = try await accepted.approval(signer: f.mac)
        XCTAssertTrue(proposal.verifiesMacApproval(approval))
        do { _ = try await accepted.approval(signer: f.mac); XCTFail("reused transaction") } catch {}
        let revoked = Workroom(), before = try await submit(revoked)
        await revoked.revoke()
        do { _ = try await before.approval(signer: f.mac); XCTFail("approved a revoked Workroom") } catch {}
        do { _ = try await submit(revoked); XCTFail("showed SAS without a current Workroom") } catch {}
    }

    func testPhoneTransportReviewsOnlySignedProposalAndReturnsOnlyMacApprovedRecord() async throws {
        let f = Fixture(), invite = try f.invite()
        let record = try invite.record(devicePublicKey:f.phone.publicKey,deviceName:"Fixture phone",deviceModel:"iPhone")
        let shown = Collector<String>()
        let (phone, mac) = framePipe()
        let registered = try XCTUnwrap(f.registered())
        let signature = try await f.phone.signature(for: invite.workroomDeviceBinding(for: record))
        let signedBinding = ScreenCommunityRequest.base64(signature.rawRepresentation)
        let checks = Collector<Bool>()
        let window = try RegistrationWindow(communityInvite: invite, currentRegistration: { registered },
            checkWorkroom: { incoming, consume in
                try CommunityEnrollmentTransport.verifyCommunityDevice(receipt: ["ok": true, "deviceSignature": signedBinding],
                                                                       invite: invite, record: incoming)
                checks.add(consume)
            }, signer:f.mac, openedAt:.now, attestationVerifier:EchoAttester())
        let peer = try XCTUnwrap(PeerKey(host:"192.0.2.1"))
        let host = Task { try await RegistrationHost.accept(over:mac,peer:peer,window:window,signer:f.mac,
                                                               gate:PreAuthGate(),privacyCode:f.code) }
        let handset = Task {
            try await RegistrationClient.registerCommunity(over:RegistrationPrivacyTransport(over:phone,code:f.code,role:.device),
                record:record,invite:invite,expectedMac:invite.macFingerprint,expectedDigest:invite.anchorDigest,expectedProfileID:f.profile,
                attestation:record.attestationClientDataHash,attestationKeyID:Data(repeating:1,count:32),
                review:{ shown.add($0.sas) },timeout:.seconds(3),decisionTimeout:.seconds(3))
        }
        let pending = try await host.value
        XCTAssertTrue(pending.acceptance.isCommunityInvitation)
        try await pending.approve()
        let confirmed = try await handset.value
        XCTAssertEqual(checks.all,[false,true])
        XCTAssertEqual(shown.all,[pending.acceptance.sas])
        XCTAssertEqual(confirmed.anchor,f.anchor)

        let (unmatched, _) = framePipe()
        do {
            _ = try await RegistrationClient.registerCommunity(over:unmatched,record:record,invite:invite,
                expectedMac:Data(repeating:0,count:32),expectedDigest:invite.anchorDigest,expectedProfileID:f.profile,
                attestation:Data(),attestationKeyID:Data(),review:{ _ in XCTFail("unmatched Mac") })
            XCTFail("unmatched Mac reached adoption")
        } catch { XCTAssertEqual(error as? RegistrationError,.mismatch) }
        XCTAssertTrue(unmatched.sent.all.isEmpty)
    }

    func testReleasedRegistrationAndControllerPathsStillWork() async throws {
        let released = ScreenControlChecks()
        try await released.testRegistrationInviteTextIsStrict()
        try await released.testRegistrationQRIsAURLTheAppOpens()
        try await released.testRegistrationOverTCPNeedsTheMacsApproval()
        try await released.testDeviceRegistrationRejectsControllerInvitations()
        try await released.testBrokeredRegistrationUsesItsOwnLabelsEndToEnd()
    }

    func testMacRepliesToExactV4RecordAndDeviceAfterAttestation() async throws {
        let f = Fixture()
        let invite = try CommunityRegistrationInvite(text: f.invite().text)
        XCTAssertEqual(invite.anchorDigest, ScreenCommunityTrustAnchor.digestBytes(f.anchor))
        let record = try invite.record(devicePublicKey: f.phone.publicKey, deviceName: "My Phone", deviceModel: "iPhone")
        let window = try f.window(invite)
        let accepted = try await f.submit(record, to: window)
        let candidate = try invite.openAcknowledgement(accepted.acknowledgement, for: record, expectedProfileID: f.profile)
        XCTAssertEqual(candidate.sas, accepted.sas)
        XCTAssertEqual(candidate.anchor, f.anchor)
        let approval = try await accepted.approval(signer: f.mac)
        XCTAssertTrue(candidate.verifiesMacApproval(approval))
        do { _ = try await f.submit(record, to: window); XCTFail("reused window") }
        catch { XCTAssertEqual(error as? RegistrationError, .alreadyUsed) }

        let otherRecord = try invite.record(devicePublicKey: SoftwareSigner().publicKey, deviceName: "Other", deviceModel: "iPad")
        XCTAssertThrowsError(try invite.openAcknowledgement(accepted.acknowledgement, for: otherRecord, expectedProfileID: f.profile))
        let otherAccepted = try await f.submit(otherRecord, to: f.window(invite))
        let otherApproval = try await otherAccepted.approval(signer: f.mac)
        XCTAssertFalse(candidate.verifiesMacApproval(otherApproval))
        do { _ = try await accepted.approval(signer: f.issuer); XCTFail("wrong Mac signer") }
        catch { XCTAssertEqual(error as? RegistrationError, .mismatch) }
        do { _ = try await RegistrationApproval.make(for: record, signer: f.mac); XCTFail("legacy approval issued for v4") }
        catch { XCTAssertEqual(error as? RegistrationError, .wrongPurpose) }
        XCTAssertThrowsError(try RegistrationAcknowledgement.open(accepted.acknowledgement, for: record, code: f.code))
    }

    func testScopeFieldsAndBothProtocolVersionsFailClosed() async throws {
        let f = Fixture(), invite = try f.invite()
        let record = try invite.record(devicePublicKey: f.phone.publicKey, deviceName: "Phone", deviceModel: "iPhone")
        let accepted = try await f.submit(record, to: f.window(invite))
        XCTAssertThrowsError(try invite.openAcknowledgement(accepted.acknowledgement, for: record, expectedProfileID: UUID().uuidString.lowercased()))
        for (original, replacement) in [
            (f.anchor.origin, "https://another.workers.dev"),
            (f.anchor.issuerPublicKey, ScreenCommunityRequest.key(f.phone)),
            (f.profile, UUID().uuidString.lowercased())
        ] {
            var modified = accepted.acknowledgement
            let range = try XCTUnwrap(modified.range(of: Data(original.utf8)))
            XCTAssertEqual(original.utf8.count, replacement.utf8.count)
            modified.replaceSubrange(range, with: Data(replacement.utf8))
            XCTAssertThrowsError(try invite.openAcknowledgement(modified, for: record, expectedProfileID: f.profile))
        }
        let wrongAnchor = ScreenCommunityAnchor(origin: f.anchor.origin, issuerPublicKey: ScreenCommunityRequest.key(f.phone), profileId: f.profile)
        let wrongRegistered = try XCTUnwrap(f.registered(wrongAnchor)), rightRegistered = try XCTUnwrap(f.registered())
        XCTAssertThrowsError(try RegistrationWindow(communityInvite: invite, currentRegistration: { wrongRegistered }, checkWorkroom: { _, _ in }, signer: f.mac, openedAt: .now, attestationVerifier: EchoAttester()))
        XCTAssertThrowsError(try RegistrationWindow(communityInvite: invite, currentRegistration: { rightRegistered }, checkWorkroom: { _, _ in }, signer: f.phone, openedAt: .now, attestationVerifier: EchoAttester()))
        let otherInvite = try CommunityRegistrationInvite(nearby: f.nearby(), registeredAnchor: wrongRegistered)
        XCTAssertThrowsError(try otherInvite.openAcknowledgement(accepted.acknowledgement, for: record, expectedProfileID: f.profile))
        let renamed = try f.invite(name: "Other Mac")
        do { _ = try await f.submit(record, to: f.window(renamed)); XCTFail("renamed route matched") }
        catch { XCTAssertEqual(error as? RegistrationError, .mismatch) }
        for text in [try f.nearby().text, try f.nearby(capabilities: .macController).text] {
            XCTAssertEqual(try RegistrationInvite(text: text).text, text)
            XCTAssertThrowsError(try CommunityRegistrationInvite(text: text))
        }
        XCTAssertThrowsError(try RegistrationInvite(text: invite.text))
        XCTAssertThrowsError(try RegistrationInvite(deviceRegistrationText: invite.text))
        XCTAssertThrowsError(try RegistrationRecord.decode(record.encoded()))
        XCTAssertThrowsError(try CommunityRegistrationInvite(nearby: f.nearby(capabilities: .macController), registeredAnchor: rightRegistered))
        XCTAssertThrowsError(try f.nearby(capabilities: .communityAnchor))
        XCTAssertThrowsError(try f.nearby(capabilities: [.macController, .communityAnchor]))
        let legacy = try RegistrationRecord(macFingerprint: invite.macFingerprint, codeID: f.code.id,
                                            devicePublicKey: f.phone.publicKey, deviceName: "Phone", deviceModel: "iPhone")
        XCTAssertNotEqual(legacy.attestationClientDataHash, record.attestationClientDataHash)
        do { _ = try await f.submit(legacy, to: f.window(invite)); XCTFail("legacy accepted by v4 window") }
        catch { XCTAssertEqual(error as? RegistrationError, .malformed) }
        let oldWindow = RegistrationWindow(code: f.code, signer: f.mac, openedAt: .now, attestationVerifier: EchoAttester())
        do { _ = try await f.submit(record, to: oldWindow); XCTFail("v4 accepted by legacy window") }
        catch { XCTAssertEqual(error as? RegistrationError, .malformed) }
        do { _ = try await f.submit(record, to: f.window(invite), proof: Data(repeating: 0, count: 32)); XCTFail("invalid possession") }
        catch { XCTAssertEqual(error as? RegistrationError, .invalidProof) }
        do { _ = try await f.submit(record, to: f.window(invite), attestation: legacy.attestationClientDataHash); XCTFail("legacy attestation") }
        catch { XCTAssertEqual(error as? RegistrationError, .untrustedApp(.nonceMismatch)) }
        do { _ = try await f.submit(record, to: f.window(invite), now: .now.advanced(by: .seconds(121))); XCTFail("expired") }
        catch { XCTAssertEqual(error as? RegistrationError, .expired) }
        var invalidSignature = accepted.acknowledgement
        invalidSignature[invalidSignature.count - 1] ^= 1
        XCTAssertThrowsError(try invite.openAcknowledgement(invalidSignature, for: record, expectedProfileID: f.profile))
        XCTAssertThrowsError(try invite.openAcknowledgement(accepted.acknowledgement + Data([0]), for: record, expectedProfileID: f.profile))
    }

    func testResetOrReadoptionRefusesPreviouslyAcceptedRecord() async throws {
        let f = Fixture(), invite = try f.invite()
        final class Source: @unchecked Sendable {
            private let lock = NSLock()
            private var value: RegisteredCommunityInviteAnchor?
            init(_ value: RegisteredCommunityInviteAnchor?) { self.value = value }
            func read() -> RegisteredCommunityInviteAnchor? { lock.withLock { value } }
            func set(_ updated: RegisteredCommunityInviteAnchor?) { lock.withLock { value = updated } }
        }
        let source = Source(f.registered())
        let window = try RegistrationWindow(communityInvite: invite, currentRegistration: { source.read() }, checkWorkroom: { _, _ in },
                                            signer: f.mac, openedAt: .now, attestationVerifier: EchoAttester())
        let record = try invite.record(devicePublicKey: f.phone.publicKey, deviceName: "Phone", deviceModel: "iPhone")
        let accepted = try await f.submit(record, to: window)
        XCTAssertTrue(accepted.isCurrentRegistration)
        source.set(nil)
        XCTAssertFalse(accepted.isCurrentRegistration)
        source.set(try XCTUnwrap(f.registered(adoption: 2)))
        XCTAssertFalse(accepted.isCurrentRegistration)
        do { _ = try await accepted.approval(signer: f.mac); XCTFail("approved stale adoption") }
        catch { XCTAssertEqual(error as? RegistrationError, .mismatch) }
    }

    func testStrictCapabilityDigestAndAnchorText() throws {
        let f = Fixture(), invite = try f.invite()
        let prefix = RegistrationInvite.prefix
        let payload = try ScreenCommunityRequest.decodeBase64(String(invite.text.dropFirst(prefix.count)))
        // Last two fields are LP(00 02) and LP(exactly 32 digest bytes).
        var badCapability = payload
        badCapability[badCapability.count - 37] = 3
        for bytes in [badCapability, Data(payload.dropLast()), payload + Data([0])] {
            XCTAssertThrowsError(try CommunityRegistrationInvite(text: prefix + ScreenCommunityRequest.base64(bytes)))
        }
        XCTAssertThrowsError(try CommunityRegistrationInvite(text: invite.text + "="))
        let invalid = ScreenCommunityAnchor(origin: f.anchor.origin + "/", issuerPublicKey: f.anchor.issuerPublicKey, profileId: f.profile)
        XCTAssertNil(ScreenCommunityTrustAnchor.parseAnchor(invalid.fields))
        XCTAssertNil(f.registered(invalid))
        XCTAssertNil(f.registered(state: .provisional))
        XCTAssertNil(f.registered(sealed: true))
        XCTAssertNil(f.registered(profileID: UUID().uuidString.lowercased()))
    }
}
#endif
