#if os(macOS)
import CryptoKit
import Foundation
import LocalAuthentication
import XCTest
@testable import ScreenControlCore
@testable import ScreenHost

@MainActor private final class TrustedOnBarrier {
    enum Failure:Error { case delayed }
    private let stream:AsyncStream<Void>
    private let sink:AsyncStream<Void>.Continuation
    private var reply:CheckedContinuation<Void,Error>?
    init() { (stream,sink)=AsyncStream.makeStream() }
    func hold() async throws { try await withCheckedThrowingContinuation { reply=$0;sink.yield(()) } }
    func entered() async { var iterator=stream.makeAsyncIterator();_ = await iterator.next() }
    func fail() { reply?.resume(throwing:Failure.delayed);reply=nil;sink.finish() }
    func succeed() { reply?.resume(returning:());reply=nil;sink.finish() }
}

/// Software credentials, in-memory Keychain backend and the existing no-capture/no-injection HostRig only.
@MainActor final class DesktopTrustHostTests:XCTestCase {
    private func authorizations(now:Date,revision:Int=1,receiverOwner: P256.Signing.PublicKey? = nil)throws->(ScreenCommunityAuthority,CommunityAuthorization,CommunityAuthorization) {
        let file=URL(fileURLWithPath:#filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path:"Fixtures/community-desktop-trust-v1.json")
        let f=try JSONSerialization.jsonObject(with:Data(contentsOf:file)) as! [String:Any]
        var raw=Data(repeating:0,count:32);raw[31]=7;let issuer=try P256.Signing.PrivateKey(rawRepresentation:raw)
        let a=f["authority"] as! [String:String],authority=try ScreenCommunityAuthority(origin:URL(string:a["origin"]!)!,issuer:issuer.publicKey,profileID:a["profileId"]!)
        let at=Int64(now.timeIntervalSince1970*1000)
        func signed(_ name:String)throws->CommunityAuthorization {
            var b=f[name] as! [String:Any];b["issuedAt"]=at;b["expiresAt"]=at+90_000;b["revision"]=revision
            if name == "receiver", let receiverOwner { b["biometricPublicKey"] = ScreenCommunityRequest.base64(receiverOwner.x963Representation) }
            let bytes=try JSONSerialization.data(withJSONObject:[2,"authorization",UUID().uuidString.lowercased(),at,b],options:.withoutEscapingSlashes)
            let e=ScreenCommunityEnvelope(payload:ScreenCommunityRequest.base64(bytes),signature:ScreenCommunityRequest.base64(try issuer.signature(for:Data("agentstoz.community-access.response/v2\0".utf8)+bytes).rawRepresentation))
            return try CommunityAccessReply.verify(e,authority:authority,now:now).authorization(authority:authority,now:now)
        }
        return (authority,try signed("controller"),try signed("receiver"))
    }
    func testLocalConsentIsRevisionBoundAndOffRetainsTheConsumedReceiptAndInputHold() async throws {
        let rig = try HostRig(), now = rig.clock.now
        let at = Int64(now.timeIntervalSince1970 * 1000)
        let key = P256.Signing.PrivateKey()
        let (_, _, current) = try authorizations(now: now, receiverOwner: key.publicKey)
        let (_, _, updated) = try authorizations(now: now, revision: 2, receiverOwner: key.publicKey)
        let b = try CommunityLocalConsent.binding(for: current, earliestIssuedAt: at, now: at)
        var local = ScreenLocalConsent()
        let intent = try local.begin(preferredId: nil, authorization: current, at: at)
        func receipt(_ items: [CommunityLocalConsent.Item]) throws -> CommunityLocalConsent.Envelope {
            let body = CommunityLocalConsent.Body(consentId: intent.id, communityId: b.communityId, profileId: b.profileId,
                deviceId: b.deviceId, planDigest: b.planDigest, keyEpoch: b.keyEpoch, items: items, issuedAt: at)
            let payload = try CommunityLocalConsent.payload(body)
            let signature = try key.signature(for: CommunityLocalConsent.signingBytes(payload))
            return .init(payload: ScreenCommunityRequest.base64(payload), signature: ScreenCommunityRequest.base64(signature.rawRepresentation))
        }
        let approved = try receipt([.trustedReceive])
        XCTAssertThrowsError(try local.verify(approved, authorization: updated, consumed: [], at: at))
        XCTAssertThrowsError(try local.verify(approved, authorization: current, consumed: [], at: at + 90_000))
        let result = try local.verify(approved, authorization: current, consumed: [], at: at)
        XCTAssertFalse(result.replay)
        sealPersonsHold(rig.store)
        let held = try rig.store.inputHoldData()
        let policy = try CommunityMobileControlPolicy.authorizationDigest(current)
        try rig.store.saveTrustedReceiveConsent(now, policy: policy, consuming: result.consumption)
        XCTAssertEqual(rig.store.trustedReceiveConsent().policy, policy)
        XCTAssertEqual(try rig.store.inputHoldData(), held)
        try rig.store.saveTrustedReceiveConsent(nil)
        local.cancel()
        let consumed = try rig.store.trustedReceiveConsumptions()
        XCTAssertNil(rig.store.trustedReceiveConsent().since)
        XCTAssertThrowsError(try local.begin(preferredId: intent.id, authorization: current, consumed: consumed, at: at))
        XCTAssertTrue(try local.verify(approved, authorization: current, consumed: consumed, at: at).replay)
        XCTAssertThrowsError(try local.verify(try receipt([.instructions, .trustedReceive]), authorization: current, consumed: consumed, at: at))
        XCTAssertThrowsError(try local.verify(approved, authorization: current, consumed: [], at: at), "Unused receipt cannot survive OFF")
        XCTAssertEqual(try rig.store.inputHoldData(), held)
    }
    private func consent(_ now:Date,revision:Int=1)throws->CommunityDesktopReceiveTrust {
        let (a,_,r)=try authorizations(now:now,revision:revision)
        return try .verified(authority:a,authorization:r,deviceID:r.body.deviceId,hostKey:r.body.hostPublicKey,now:now)
    }
    /// Owner prompts for releasing a hold, told apart from the turning-on prompt that shares its LAPolicy.
    private func holdPrompts(_ rig:HostRig)->Int { rig.prompts.filter { $0.reason.contains("보류") }.count }
    /// A 「직접 하기」 a person pressed here in an earlier Screen process, sealed in the durable record.
    private func sealPersonsHold(_ store:ScreenStore) {
        let earlier=ScreenPersistentInputHold(store:store);earlier.arm();earlier.engage();earlier.sealAfterClosingInput()
    }
    func testAllNativeInputAndControlEffectsStopAtTheSameLeaseBoundary() throws {
        let now=Date(),(a,c,r)=try authorizations(now:now)
        let lease=try CommunityDesktopTrustLease(CommunityDesktopScreenTrust.verified(authority:a,controller:c,receiver:r,channelId:UUID().uuidString.lowercased(),now:now))
        let posts=Recorded<InputEvent>(),actions=Recorded<String>()
        let input=InputReceiver(physicalInput:{PhysicalInputSnapshot(available:true)},compound:{_,_ in actions.add("text-return");return .posted},desktopTrust:lease,inject:{posts.add($0)})
        try input.receive(InputCodec.encode(.pointerMove(x:0.2,y:0.3)))
        XCTAssertTrue(input.performControlInput { actions.add("Caps/TIS/Spaces") })
        XCTAssertEqual(posts.all.count,1);XCTAssertEqual(actions.all,["Caps/TIS/Spaces"])
        lease.invalidate()
        try input.receive(InputCodec.encode(.pointerMove(x:0.4,y:0.5)))
        let result=try input.receive(InputCodec.encode(.textAndReturn(id:1,text:"no effect")))
        XCTAssertEqual(result?.1,.blocked)
        XCTAssertFalse(input.performControlInput { actions.add("late Caps/TIS/Spaces") })
        XCTAssertEqual(posts.all.count,1);XCTAssertEqual(actions.all,["Caps/TIS/Spaces"])
        XCTAssertFalse(ReleaseGate.controlOpen(flags:ScreenBuildFlags(macControl:true),pushLive:true,desktopTrust:lease),"An expired opted-in connection never falls back to legacy calibration")
    }
    /// 「각 데스크탑에서 모바일로 큐알인증하면 다 승인」 (2026-11-12): the community registration already approved remote input.
    func testFirstSwitchToDeviceTrustAndAnUnsealedExitAskTheOwnerForNothing() async throws {
        let rig=try HostRig(),service=rig.makeService(),trust=try consent(rig.clock.now)
        let nothingHeld=await service.confirmTrustedInputOwner(consent:trust)
        XCTAssertFalse(nothingHeld,"There is nothing to release");XCTAssertEqual(rig.policies,[],"No owner prompt at all")
        XCTAssertNil(service.inputProtectionNotice)
        let first=try ScreenInputHoldRecord.decode(XCTUnwrap(try rig.store.inputHoldData()))
        XCTAssertFalse(first.held);XCTAssertFalse(first.ownerConfirmed);XCTAssertNotNil(first.instance)
        XCTAssertEqual(first.version,ScreenInputHoldRecord.currentVersion)
        // A new process over that unsealed record (a crash or a kill) starts unheld as well.
        let replacement=rig.makeService()
        XCTAssertFalse(try ScreenInputHoldRecord.decode(XCTUnwrap(try rig.store.inputHoldData())).held)
        XCTAssertNil(replacement.inputProtectionNotice)
        await replacement.turnOn()
        XCTAssertFalse(try ScreenInputHoldRecord.decode(XCTUnwrap(try rig.store.inputHoldData())).held)
        XCTAssertEqual(holdPrompts(rig),0,"Only the turning-on prompt the person asked for")
        await replacement.quit();await service.quit()
    }
    func testOnlyAPersonsHoldHereOutlivesTheProcessAndTurningOnHereStillReleasesIt() async throws {
        let rig=try HostRig(),phone=HostTestSigner();try rig.seed(phones:[rig.phone(phone)])
        let service=rig.makeService();await service.turnOn();let peer=try await rig.connect(service,phone,as:.phone)
        // 「직접 하기」 pressed before the durable record was armed is still this person's hold.
        service.pauseRemoteInput();XCTAssertEqual(service.sessionInput?.mode,.paused)
        let released=await service.confirmTrustedInputOwner(consent:try consent(rig.clock.now))
        XCTAssertTrue(released);XCTAssertEqual(holdPrompts(rig),1);XCTAssertEqual(service.sessionInput?.mode,.remote)
        XCTAssertFalse(try ScreenInputHoldRecord.decode(XCTUnwrap(try rig.store.inputHoldData())).held)
        service.pauseRemoteInput()
        XCTAssertTrue(try ScreenInputHoldRecord.decode(XCTUnwrap(try rig.store.inputHoldData())).held)
        await service.quit();peer.close()
        let next=rig.makeService()
        XCTAssertTrue(try ScreenInputHoldRecord.decode(XCTUnwrap(try rig.store.inputHoldData())).held,"A person's hold survives a restart")
        XCTAssertNotNil(next.inputProtectionNotice)
        // The ordinary ON is this person at this Mac with its own fresh OS prompt, as before: it releases the hold.
        await next.turnOn()
        XCTAssertFalse(try ScreenInputHoldRecord.decode(XCTUnwrap(try rig.store.inputHoldData())).held)
        XCTAssertEqual(holdPrompts(rig),1)
        await next.quit()
    }
    func testDelayedOwnerCannotClearANewerNegativeOrAReplacementConnection() async throws {
        let rig=try HostRig(),phone=HostTestSigner();try rig.seed(phones:[rig.phone(phone)])
        let service=rig.makeService();await service.turnOn();let first=try await rig.connect(service,phone,as:.phone)
        service.pauseRemoteInput()
        var resume:CheckedContinuation<Bool,Never>?
        rig.authenticationReply={_ in await withCheckedContinuation { resume=$0 }}
        let task=Task { await service.confirmTrustedInputOwner(consent:try self.consent(rig.clock.now)) }
        for _ in 0..<100 where resume==nil { await Task.yield() };XCTAssertNotNil(resume)
        service.pauseRemoteInput();let negative=try ScreenInputHoldRecord.decode(XCTUnwrap(try rig.store.inputHoldData()))
        resume?.resume(returning:true);let taskResult=try await task.value;XCTAssertFalse(taskResult)
        XCTAssertEqual(try ScreenInputHoldRecord.decode(XCTUnwrap(try rig.store.inputHoldData())),negative)
        XCTAssertEqual(service.sessionInput?.mode,.paused)
        resume=nil
        let next=Task { await service.confirmTrustedInputOwner(consent:try self.consent(rig.clock.now)) }
        for _ in 0..<100 where resume==nil { await Task.yield() };XCTAssertNotNil(resume)
        let second=try await rig.connect(service,phone,as:.phone)
        resume?.resume(returning:true);let nextResult=try await next.value;XCTAssertFalse(nextResult);XCTAssertEqual(service.sessionInput?.mode,.paused)
        first.close();second.close();await service.quit()
    }
    func testNilToSessionAndQuitWhileOwnerIsPendingRemainViewOnly() async throws {
        let rig=try HostRig(),phone=HostTestSigner();try rig.seed(phones:[rig.phone(phone)])
        let service=rig.makeService();await service.turnOn();sealPersonsHold(rig.store)
        var resume:CheckedContinuation<Bool,Never>?
        rig.authenticationReply={_ in await withCheckedContinuation { resume=$0 }}
        let task=Task { await service.confirmTrustedInputOwner(consent:try self.consent(rig.clock.now)) }
        for _ in 0..<100 where resume==nil { await Task.yield() };XCTAssertNotNil(resume)
        let peer=try await rig.connect(service,phone,as:.phone)
        resume?.resume(returning:true);let taskResult=try await task.value;XCTAssertFalse(taskResult);XCTAssertEqual(service.sessionInput?.mode,.paused)
        resume=nil
        let quitting=Task { await service.confirmTrustedInputOwner(consent:try self.consent(rig.clock.now)) }
        for _ in 0..<100 where resume==nil { await Task.yield() };XCTAssertNotNil(resume)
        await service.quit();let sealed=try rig.store.inputHoldData()
        resume?.resume(returning:true);let quitResult=try await quitting.value;XCTAssertFalse(quitResult)
        XCTAssertEqual(try rig.store.inputHoldData(),sealed);XCTAssertNil(service.session)
        let afterQuit=await service.confirmTrustedInputOwner(consent:try consent(rig.clock.now));XCTAssertFalse(afterQuit)
        peer.close()
    }
    func testOwnerPolicyChangeAndStorageFailureNeverUnpauseTheLiveSession() async throws {
        let rig=try HostRig(),phone=HostTestSigner();try rig.seed(phones:[rig.phone(phone)])
        let service=rig.makeService();await service.turnOn();let peer=try await rig.connect(service,phone,as:.phone)
        service.pauseRemoteInput()
        let trust=try consent(rig.clock.now),changed=try consent(rig.clock.now,revision:2)
        let changedResult=await service.confirmTrustedInputOwner(consent:trust,refreshConsent:{changed});XCTAssertFalse(changedResult)
        XCTAssertEqual(service.sessionInput?.mode,.paused)
        rig.items.fail(["input-hold-v1"])
        let failedWrite=await service.confirmTrustedInputOwner(consent:trust);XCTAssertFalse(failedWrite);XCTAssertEqual(service.sessionInput?.mode,.paused)
        XCTAssertNotNil(service.inputProtectionNotice)
        rig.items.fail([]);await service.quit();peer.close()
    }
    func testLegacySessionWithPriorOptInUsesFreshOwnerToClearTheSameDurableGenerationOnly() async throws {
        let rig=try HostRig(),phone=HostTestSigner();try rig.seed(phones:[rig.phone(phone)])
        let service=rig.makeService();await service.turnOn();let peer=try await rig.connect(service,phone,as:.phone)
        // A person's 「직접 하기」 on this already-running legacy phone session; the typed opted-in grant arms the durable
        // record and keeps that hold in it.
        service.pauseRemoteInput()
        rig.authenticates=false;let denied=await service.confirmTrustedInputOwner(consent:try consent(rig.clock.now));XCTAssertFalse(denied)
        XCTAssertEqual(service.sessionInput?.mode,.paused)
        rig.authenticates=true
        let resumed=await service.resumeRemoteInput(refusal:nil);XCTAssertTrue(resumed)
        XCTAssertEqual(rig.policies.last,.deviceOwnerAuthentication)
        XCTAssertEqual(service.sessionInput?.mode,.remote)
        XCTAssertFalse(try ScreenInputHoldRecord.decode(XCTUnwrap(try rig.store.inputHoldData())).held)
        service.lowerSessionToView();XCTAssertEqual(service.sessionInput?.mode,.viewOnly)
        let confirmed=await service.confirmTrustedInputOwner(consent:try consent(rig.clock.now));XCTAssertTrue(confirmed)
        XCTAssertEqual(service.sessionInput?.mode,.viewOnly,"Owner recovery never raises this session's deliberate view-only choice")
        await service.quit();peer.close()
    }
    func testOldTrustedOnFailureAfterOffAndNewOnPreservesTheNewListenerAndSession() async throws {
        for phase in 0..<3 { // Actual lifecycle: consent, openNearby, final refresh await.
            let rig=try HostRig(),phone=HostTestSigner();try rig.seed(phones:[rig.phone(phone)])
            let service=rig.makeService(),own=try consent(Date()),barrier=TrustedOnBarrier()
            if phase==1 { rig.beforeOpenNearby={try await barrier.hold()} }
            let old=Task { await service.turnOnFromTrustedCommunity(consent:{ if phase==0 {try await barrier.hold()};return own },refresh:{ if phase==2 {try await barrier.hold()} }) }
            await barrier.entered()
            if phase==0 {
                XCTAssertEqual(service.power,.starting)
                var duplicateEntered=false
                await service.turnOnFromTrustedCommunity(consent:{duplicateEntered=true;return own},refresh:{})
                XCTAssertFalse(duplicateEntered,"A pending ON exclusively claims its epoch before verifying consent")
            }
            service.turnOff();rig.beforeOpenNearby=nil
            await service.turnOnFromTrustedCommunity(consent:{own},refresh:{})
            let replacement=try XCTUnwrap(rig.opened.last),power=service.power
            XCTAssertFalse(replacement.isStopped)
            let peer=try await rig.connect(service,phone,as:.phone),session=try XCTUnwrap(service.session)
            barrier.fail();await old.value
            XCTAssertEqual(service.power,power,"Old failure phase \(phase) cannot switch a replacement OFF")
            XCTAssertFalse(replacement.isStopped,"Old failure phase \(phase) cannot stop the new listener")
            XCTAssertEqual(service.session,session);XCTAssertTrue(rig.policies.isEmpty)
            await service.quit();peer.close()
        }
    }
    func testCurrentTrustedOnFailureStopsOnlyItsOwnListenerWithoutRetrying() async throws {
        let rig=try HostRig(),service=rig.makeService(),own=try consent(Date())
        await service.turnOnFromTrustedCommunity(consent:{own},refresh:{throw TrustedOnBarrier.Failure.delayed})
        XCTAssertEqual(rig.opened.count,1);XCTAssertTrue(try XCTUnwrap(rig.opened.first).isStopped)
        if case .off(let reason)=service.power { XCTAssertTrue(reason?.contains("기기 신뢰 수신 권한을 확인하지 못했습니다") == true) }
        else { XCTFail("The current failed startup must be OFF") }
        XCTAssertTrue(rig.policies.isEmpty);await service.quit()
    }
    func testExpiredConsentReleasesItsOwnStartingClaimWithoutOpeningAnything() async throws {
        let rig=try HostRig(),service=rig.makeService(),expired=try consent(Date().addingTimeInterval(-1_000))
        await service.turnOnFromTrustedCommunity(consent:{expired},refresh:{XCTFail("Expired consent must not refresh/open")})
        if case .off=service.power {} else { XCTFail("An expired own attempt cannot remain stuck in starting") }
        XCTAssertTrue(rig.opened.isEmpty);XCTAssertTrue(rig.policies.isEmpty);await service.quit()
    }
    func testReceivingHoldDuringConsentReleasesOnlyItsOwnStartingClaim() async throws {
        let rig=try HostRig(),service=rig.makeService(),own=try consent(Date()),barrier=TrustedOnBarrier()
        let pending=Task { await service.turnOnFromTrustedCommunity(consent:{try await barrier.hold();return own},refresh:{XCTFail("A held receiver cannot proceed to refresh/open")}) }
        await barrier.entered();XCTAssertEqual(service.power,.starting)
        // Exactly the callback invoked by the production broker; this does not end/change the power epoch itself.
        service.unifiedAccessChanged(nil,peers:[],held:true)
        XCTAssertEqual(service.power,.starting)
        barrier.succeed();await pending.value
        if case .off=service.power {} else { XCTFail("The same-attempt receive hold cannot strand startup") }
        XCTAssertTrue(rig.opened.isEmpty);XCTAssertTrue(rig.policies.isEmpty)
        service.unifiedAccessChanged(nil,peers:[],held:false)
        await service.turnOnFromTrustedCommunity(consent:{own},refresh:{})
        XCTAssertFalse(try XCTUnwrap(rig.opened.last).isStopped,"A later permitted explicit ON remains reachable")
        await service.quit()
    }
    func testKnownReceivingHoldDisablesPresentationAndExplainsTheExistingLocalRecoveryWithoutEffects() async throws {
        let rig=try HostRig(),now=Date()
        rig.clock.advance(now.timeIntervalSince(rig.clock.now)) // The production presentation reads the real current time.
        let service=rig.makeService(),(authority,_,own)=try authorizations(now:now)
        let trust=try CommunityDesktopReceiveTrust.verified(authority:authority,authorization:own,deviceID:own.body.deviceId,hostKey:own.body.hostPublicKey,now:now)
        service.unifiedAccessChanged(own,peers:[],held:true)
        XCTAssertTrue(service.offersTrustedCommunityTurnOn)
        XCTAssertFalse(service.canTurnOnFromTrustedCommunity)
        XCTAssertEqual(service.trustedCommunityTurnOnNotice,ScreenService.receivingHoldRecoveryNotice)
        XCTAssertTrue(service.trustedCommunityTurnOnNotice?.contains("고급 · 이전 직접 등록 관리") == true)
        XCTAssertTrue(service.trustedCommunityTurnOnNotice?.contains("Touch ID 또는 Apple Watch") == true)
        await service.turnOnFromTrustedCommunity(consent:{XCTFail("A held receiver cannot request positive consent");return trust},refresh:{XCTFail("A held receiver cannot refresh/open")})
        if case .off=service.power {} else {XCTFail("Known receiving hold must leave power OFF")}
        XCTAssertEqual(service.problem,ScreenService.receivingHoldRecoveryNotice)
        XCTAssertTrue(rig.opened.isEmpty);XCTAssertTrue(rig.policies.isEmpty)
        // A user action, issuer renewal, and an input-resume delegation do not implicitly clear this hold.
        XCTAssertFalse(service.canTurnOnFromTrustedCommunity)
        service.unifiedAccessChanged(own,peers:[],held:false) // Fixture invokes the existing native callback only.
        XCTAssertNil(service.trustedCommunityTurnOnNotice);XCTAssertTrue(service.canTurnOnFromTrustedCommunity)
        await service.turnOnFromTrustedCommunity(consent:{trust},refresh:{})
        XCTAssertEqual(rig.opened.count,1);XCTAssertFalse(try XCTUnwrap(rig.opened.first).isStopped)
        XCTAssertTrue(rig.policies.isEmpty);await service.quit()
    }
    func testUnknownOrRevokedTrustedAuthorityNeverLooksReadyOrStartsAListener() async throws {
        for error in [ScreenCommunityError.service("NOT_ENROLLED"),.service("REVOKED")] {
            let rig=try HostRig(),service=rig.makeService()
            service.unifiedAccessChanged(nil,peers:[],held:false)
            XCTAssertFalse(service.offersTrustedCommunityTurnOn);XCTAssertFalse(service.canTurnOnFromTrustedCommunity)
            await service.turnOnFromTrustedCommunity() // Missing broker is also a stated refusal, not a silent no-op.
            XCTAssertTrue(service.problem?.contains("등록 상태를 새로 고침") == true)
            await service.turnOnFromTrustedCommunity(consent:{throw error},refresh:{XCTFail("Unknown/revoked authority cannot refresh/open")})
            if case .off(let reason)=service.power {XCTAssertTrue(reason?.contains("기기 신뢰 수신 권한을 확인하지 못했습니다") == true)}
            else {XCTFail("Unknown/revoked authority must remain OFF")}
            XCTAssertTrue(rig.opened.isEmpty);XCTAssertTrue(rig.policies.isEmpty)
            await service.quit()
        }
    }

    // MARK: Revision 5 — 「한 번 허용하면 끌 때까지 켜 둠」 (2026-11-07, the person: 「Allow once at entry」)

    private func eventually(_ condition:@MainActor () -> Bool) async throws {
        for _ in 0..<300 { if condition() { return };try await Task.sleep(for:.milliseconds(10)) }
    }
    /// A rig whose clock reads now, a verified own desktop-trust + receive grant delivered through the broker callback, and
    /// the trusted turning on wired to the real lifecycle with only its broker awaits replaced.
    private func keptRig(resumes:Bool=false,rig existing:HostRig?=nil)throws->(HostRig,ScreenService,CommunityAuthorization) {
        let rig=try existing ?? HostRig(),now=Date()
        if existing == nil { rig.clock.advance(now.timeIntervalSince(rig.clock.now)) }
        rig.resumesTrustedReceiving=resumes
        let service=rig.makeService(),(authority,_,own)=try authorizations(now:now)
        let trust=try CommunityDesktopReceiveTrust.verified(authority:authority,authorization:own,deviceID:own.body.deviceId,hostKey:own.body.hostPublicKey,now:now)
        service.trustedTurnOn={ [unowned service] in await service.turnOnFromTrustedCommunity(consent:{trust},refresh:{}) }
        return (rig,service,own)
    }
    func testAllowingOnceAsksTheOwnerOnceAndKeepsReceivingUntilThePersonsOff() async throws {
        let (rig,service,own)=try keptRig()
        service.unifiedAccessChanged(own,peers:[],held:false)
        XCTAssertFalse(service.keepsTrustedReceiving)
        let allowed=await service.allowTrustedReceiving()
        XCTAssertTrue(allowed);XCTAssertEqual(rig.policies,[.deviceOwnerAuthentication],"one OS owner confirmation, never a code or an AI answer")
        XCTAssertTrue(service.keepsTrustedReceiving);XCTAssertNotNil(rig.store.trustedReceiveConsent().since)
        XCTAssertEqual(rig.opened.count,1);XCTAssertTrue(service.isOn)
        XCTAssertEqual(ControllerSectionModel(service.controllerSectionState()).quit.keepingOnTitle,"켜 둔 채 끝내기 · \(ControllerSectionModel.trustedReceiveQuitNotice)")
        // The person's own 끄기 lets the consent go; the same button then asks again.
        service.turnOff()
        XCTAssertFalse(service.keepsTrustedReceiving);XCTAssertNil(rig.store.trustedReceiveConsent().since)
        XCTAssertNil(ControllerSectionModel(service.controllerSectionState()).quit.keepingOnTitle)
        rig.authenticates=false
        let refused=await service.allowTrustedReceiving()
        XCTAssertFalse(refused);XCTAssertEqual(rig.policies.count,2);XCTAssertEqual(rig.opened.count,1,"a cancelled confirmation turns nothing on")
        XCTAssertNil(rig.store.trustedReceiveConsent().since)
        await service.quit()
    }
    func testKeptReceivingTurnsItselfOnAfterARelaunchWithoutAskingAndOncePerGrant() async throws {
        let (rig,first,own)=try keptRig()
        first.unifiedAccessChanged(own,peers:[],held:false)
        _ = await first.allowTrustedReceiving()
        await first.quit(keepingOn:true) // 「켜 둔 채 끝내기」 (an update or a restart quits the same way)
        XCTAssertNotNil(rig.store.trustedReceiveConsent().since)
        let (_,relaunched,_)=try keptRig(resumes:true,rig:rig)
        XCTAssertTrue(relaunched.keepsTrustedReceiving);XCTAssertFalse(relaunched.isOn)
        relaunched.unifiedAccessChanged(own,peers:[],held:false)
        try await eventually { relaunched.isOn }
        XCTAssertTrue(relaunched.isOn,"a freshly verified own grant turns kept receiving on by itself")
        XCTAssertEqual(rig.policies,[.deviceOwnerAuthentication],"no new prompt at launch")
        XCTAssertEqual(rig.opened.count,2)
        await relaunched.quit()
        XCTAssertNil(rig.store.trustedReceiveConsent().since,"「끄고 끝내기」 lets it go")
    }
    func testKeptReceivingNeverStartsHeldStoppedOrInChecksAndNeverRetriesTheSameGrant() async throws {
        // Held by the community: nothing starts.
        let (rig,service,own)=try keptRig(resumes:true)
        try rig.store.saveTrustedReceiveConsent(Date())
        let (_,relaunched,_)=try keptRig(resumes:true,rig:rig)
        var tries=0
        relaunched.trustedTurnOn={ tries+=1 }
        relaunched.unifiedAccessChanged(own,peers:[],held:true)
        try await Task.sleep(for:.milliseconds(50));XCTAssertEqual(tries,0)
        // Released: one try for this grant, however often the same grant is delivered again.
        relaunched.unifiedAccessChanged(own,peers:[],held:false)
        relaunched.unifiedAccessChanged(own,peers:[],held:false)
        try await eventually { tries > 0 };try await Task.sleep(for:.milliseconds(50))
        relaunched.unifiedAccessChanged(own,peers:[],held:false)
        try await Task.sleep(for:.milliseconds(50))
        XCTAssertEqual(tries,1,"one try per grant, never a retry loop");XCTAssertTrue(rig.policies.isEmpty)
        await relaunched.quit(keepingOn:true);await service.quit(keepingOn:true)
        // The person's power hold (a 끄기 whose release could not be saved) wins over the stored consent.
        try PowerHold.hold(at:rig.powerHoldURL)
        let (_,held,_)=try keptRig(resumes:true,rig:rig)
        XCTAssertFalse(held.keepsTrustedReceiving)
        var heldTries=0;held.trustedTurnOn={ heldTries+=1 }
        held.unifiedAccessChanged(own,peers:[],held:false)
        try await Task.sleep(for:.milliseconds(50));XCTAssertEqual(heldTries,0)
        await held.quit(keepingOn:true)
        // Checks never turn anything on by themselves, whatever the store says.
        PowerHold.release(at:rig.powerHoldURL)
        let (_,quiet,_)=try keptRig(resumes:false,rig:rig)
        var quietTries=0;quiet.trustedTurnOn={ quietTries+=1 }
        quiet.unifiedAccessChanged(own,peers:[],held:false)
        try await Task.sleep(for:.milliseconds(50));XCTAssertEqual(quietTries,0)
        await quiet.quit(keepingOn:true)
    }
    func testAnUnreadableOrForeignConsentIsOff() throws {
        XCTAssertNil(ScreenStore.decodeTrustedReceive(Data("{\"format\":2,\"on\":true,\"since\":0}".utf8)))
        XCTAssertNil(ScreenStore.decodeTrustedReceive(Data("{\"format\":1,\"on\":true}".utf8)),"on without a time is not consent")
        XCTAssertNil(ScreenStore.decodeTrustedReceive(Data("garbage".utf8)))
        let since=Date(timeIntervalSince1970:1_800_000_000)
        XCTAssertEqual(ScreenStore.decodeTrustedReceive(try ScreenStore.encodeTrustedReceive(since)),since)
        XCTAssertNil(ScreenStore.decodeTrustedReceive(try ScreenStore.encodeTrustedReceive(nil)))
    }
}

@MainActor final class ScreenPersistentInputHoldTests:XCTestCase {
    private func legacy(version:Int,held:Bool,ownerConfirmed:Bool=false,instance:String?)throws->Data {
        var object:[String:Any]=["version":version,"held":held,"generation":UUID().uuidString.lowercased(),"ownerConfirmed":ownerConfirmed,"instance":instance ?? NSNull()]
        if version != 1 { object["delegatedConfirmationHash"]=NSNull() }
        return try JSONSerialization.data(withJSONObject:object)
    }
    func testOnlyAPersonsHoldCarriesOverAndAMissingOrUnsealedRecordStartsUnheld() throws {
        let items=HostTestItems(),store=ScreenStore(items:items),a=ScreenPersistentInputHold(store:store)
        a.arm();XCTAssertTrue(a.armed);XCTAssertFalse(a.held,"The first switch to device trust holds nothing");XCTAssertNil(a.issue)
        let b=ScreenPersistentInputHold(store:store);b.arm();XCTAssertFalse(b.held,"An unsealed record is not a person's hold")
        XCTAssertThrowsError(try a.clearAfterOwnerConfirmation(expectedGeneration:XCTUnwrap(a.record?.generation)))
        b.engage();XCTAssertTrue(b.held)
        let c=ScreenPersistentInputHold(store:store);c.arm();XCTAssertTrue(c.held,"A person's hold outlives an unsealed exit");XCTAssertNotNil(c.issue)
        try c.clearAfterOwnerConfirmation(expectedGeneration:XCTUnwrap(c.record?.generation));c.sealAfterClosingInput()
        let d=ScreenPersistentInputHold(store:store);d.arm();XCTAssertFalse(d.held);XCTAssertNotNil(d.record?.instance)
        d.engage();d.sealAfterClosingInput()
        let e=ScreenPersistentInputHold(store:store);e.arm();XCTAssertTrue(e.held,"and a clean one")
    }
    func testLegacyHoldsCannotBeToldApartFromAutomaticOnesSoTheyAreReleasedOnce() throws {
        for (version,instance) in [(1,nil),(1,UUID().uuidString.lowercased()),(2,nil),(2,UUID().uuidString.lowercased())] as [(Int,String?)] {
            let items=HostTestItems(),store=ScreenStore(items:items);try items.write("input-hold-v1",legacy(version:version,held:true,instance:instance))
            let hold=ScreenPersistentInputHold(store:store);hold.arm()
            XCTAssertTrue(hold.armed);XCTAssertFalse(hold.held,"v\(version) held, instance \(instance == nil ? "sealed":"unsealed")")
            XCTAssertEqual(hold.record?.version,ScreenInputHoldRecord.currentVersion)
            hold.engage();hold.sealAfterClosingInput()
            let next=ScreenPersistentInputHold(store:store);next.arm();XCTAssertTrue(next.held,"From version 3 a held record is a person's own")
        }
        let items=HostTestItems(),store=ScreenStore(items:items)
        try items.write("input-hold-v1",legacy(version:2,held:false,ownerConfirmed:true,instance:nil))
        let confirmed=ScreenPersistentInputHold(store:store);confirmed.arm();XCTAssertFalse(confirmed.held);XCTAssertEqual(confirmed.record?.ownerConfirmed,true)
        // An unheld legacy record with nothing behind it was never valid and still fails closed, unchanged.
        let invalid=try legacy(version:2,held:false,instance:nil);_=items.items.withLock{$0.removeValue(forKey:"input-hold-v1")};try items.write("input-hold-v1",invalid)
        let refused=ScreenPersistentInputHold(store:store);refused.arm();XCTAssertTrue(refused.held);XCTAssertFalse(refused.armed)
        XCTAssertEqual(try items.read("input-hold-v1"),invalid)
    }
    func testCorruptLockedArmingAndNegativeWriteFailuresNeverProduceACleanUnheldSeal() throws {
        let items=HostTestItems(),store=ScreenStore(items:items)
        try items.write("input-hold-v1",Data("corrupt".utf8));let corrupt=ScreenPersistentInputHold(store:store);corrupt.arm();XCTAssertTrue(corrupt.held);XCTAssertFalse(corrupt.armed)
        XCTAssertEqual(try items.read("input-hold-v1"),Data("corrupt".utf8))
        _=items.items.withLock{$0.removeValue(forKey:"input-hold-v1")};items.fail(["input-hold-v1"])
        let locked=ScreenPersistentInputHold(store:store);locked.arm();XCTAssertTrue(locked.held);XCTAssertFalse(locked.armed)
        items.fail([]);locked.arm();XCTAssertFalse(locked.held,"No record yet is not a hold")
        items.fail(["input-hold-v1"]);locked.engage();XCTAssertTrue(locked.held,"A hold whose write failed still blocks this process")
        items.fail([]);locked.sealAfterClosingInput()
        let restarted=ScreenPersistentInputHold(store:store);restarted.arm();XCTAssertTrue(restarted.held,"Closing writes the hold the failed write could not")
        // A store that fails through the close as well keeps nothing durable: the honest limit the notice states.
        try restarted.clearAfterOwnerConfirmation(expectedGeneration:XCTUnwrap(restarted.record?.generation))
        items.fail(["input-hold-v1"]);restarted.engage();XCTAssertNotNil(restarted.issue);restarted.sealAfterClosingInput()
        items.fail([]);let after=ScreenPersistentInputHold(store:store);after.arm();XCTAssertFalse(after.held)
    }
    func testOldInstanceAndPostSealActionsCannotOverwriteTheNewGeneration() throws {
        let items=HostTestItems(),store=ScreenStore(items:items),old=ScreenPersistentInputHold(store:store);old.arm()
        let pending=try XCTUnwrap(old.record?.generation),replacement=ScreenPersistentInputHold(store:store);replacement.arm()
        let current=try store.inputHoldData();XCTAssertThrowsError(try old.clearAfterOwnerConfirmation(expectedGeneration:pending))
        old.engage();old.sealAfterClosingInput();XCTAssertEqual(try store.inputHoldData(),current)
        replacement.sealAfterClosingInput();let sealed=try store.inputHoldData()
        XCTAssertThrowsError(try replacement.clearAfterOwnerConfirmation(expectedGeneration:XCTUnwrap(replacement.record?.generation)))
        replacement.engage();replacement.arm();XCTAssertEqual(try store.inputHoldData(),sealed)
    }
}
#endif
