#if os(macOS) && !CORE_CHECKS
import CryptoKit
import Foundation
import XCTest
@testable import ScreenControlCore
@testable import ScreenHost

private struct UnifiedPushFixture: Sendable {
    let issuer = P256.Signing.PrivateKey(), host = HostTestSigner(), client = HostTestSigner(), ram = HostTestSigner()
    let now = Date(), profile = UUID().uuidString.lowercased(), community = UUID().uuidString.lowercased()
    var authority: ScreenCommunityAuthority { try! .init(origin:URL(string:"https://fixture.workers.dev")!,issuer:issuer.publicKey,profileID:profile) }
    func reply(_ kind: String,_ body: [String:Any]) throws -> CommunityAccessReply {
        let at = Int64(now.timeIntervalSince1970 * 1000), bytes = try JSONSerialization.data(withJSONObject:[2,kind,UUID().uuidString.lowercased(),at,body])
        let envelope = ScreenCommunityEnvelope(payload:ScreenCommunityRequest.base64(bytes),signature:ScreenCommunityRequest.base64(try issuer.signature(for:Data("agentstoz.community-access.response/v2\0".utf8)+bytes).rawRepresentation))
        return try .verify(envelope,authority:authority,now:now)
    }
    func authorization(kind: CommunityDeviceKind, name: String, receiving: Bool = false) throws -> CommunityAuthorization {
        let at = Int64(now.timeIntervalSince1970 * 1000), operation = receiving ? HostTestSigner():client
        let hostKey = receiving ? host.publicKey:HostTestSigner().publicKey
        let caps: [CommunityCapability] = receiving ? [.receiveView,.receiveControl]:[.screenView,.screenControl]
        return try reply("authorization",["version":1,"communityId":community,"profileId":profile,"enrollmentId":UUID().uuidString.lowercased(),"deviceId":UUID().uuidString.lowercased(),"deviceKind":kind.rawValue,"name":name,
            "hostPublicKey":ScreenCommunityRequest.base64(hostKey.x963Representation),"publicKey":ScreenCommunityRequest.base64(operation.publicKey.x963Representation),"biometricPublicKey":ScreenCommunityRequest.base64(HostTestSigner().publicKey.x963Representation),"controlKey":NSNull(),"agentDeviceId":NSNull(),"capabilities":caps.map(\.rawValue),"revision":1,"keyEpoch":1,"issuedAt":at,"expiresAt":at+90_000]).authorization(authority:authority,now:now)
    }
    func admission(kind: CommunityDeviceKind, name: String = "이름이 같은 실제 기기") async throws -> CommunityScreenAdmission {
        let receiver = try authorization(kind:.desktop,name:"받는 Mac",receiving:true), sender = try authorization(kind:kind,name:name)
        let use: CommunityUseSession?
        if kind == .mobile {
            let at = Int64(now.timeIntervalSince1970 * 1000)
            use = try reply("session",["version":1,"communityId":community,"enrollmentId":sender.body.enrollmentId,"sessionId":UUID().uuidString.lowercased(),"publicKey":ScreenCommunityRequest.base64(ram.publicKey.x963Representation),"capabilities":["screen.view","screen.control"],"revision":1,"sequence":0,"lastHumanAt":at,"idleExpiresAt":at+3_600_000,"issuedAt":at,"expiresAt":at+90_000]).session(for:sender,now:now)
        } else { use = nil }
        let binding = try CommunityScreenBinding(channelId:UUID().uuidString.lowercased(),clientConnectionId:UUID().uuidString.lowercased(),hostConnectionId:UUID().uuidString.lowercased())
        let signer = kind == .mobile ? ram:client
        let caller = try CommunityScreenClientHandshake(authority:authority,own:sender,session:use,target:receiver,signer:signer,channelId:binding.channelId,connectionId:binding.clientConnectionId,requestedControl:true,now:now)
        let receiverHandshake = try CommunityScreenHostHandshake(authority:authority,own:receiver,signer:host,replay:.init()) { actual,session in
            guard actual.body == sender.body, session?.body.sessionId == use?.body.sessionId else { throw HandshakeError.unknownDevice }
        }
        let answer = try await receiverHandshake.respond(caller.hello,binding:binding,now:now)
        let finished = try await caller.finish(answer.message,peerConnectionId:binding.hostConnectionId,now:now)
        _ = try await answer.pending.confirm(finished.message,now:now)
        return finished.admission
    }
    func phone(_ signer: HostTestSigner = .init(), at date: Date? = nil) throws -> RegisteredDevice {
        let record = try RegistrationRecord(macFingerprint:host.fingerprint,codeID:Data(repeating:9,count:RegistrationCode.idSize),devicePublicKey:signer.publicKey,deviceName:"주인 iPad",deviceModel:"iPad16,1")
        return .init(record:record,attestationKeyID:Data(repeating:1,count:32),at:date ?? now)
    }
}
/// The sentences the poller delivered, for waiting on one without a sleep.
private actor UnifiedSentenceGate {
    private var seen: [String] = [], waiting: [(String, CheckedContinuation<Void, Never>)] = []
    func note(_ notice: String) {
        seen.append(notice)
        for (index, item) in waiting.enumerated().reversed() where item.0 == notice { waiting.remove(at: index).1.resume() }
    }
    func wait(for notice: String) async throws {
        if seen.contains(notice) { return }
        await withCheckedContinuation { waiting.append((notice, $0)) }
    }
}
private final class UnifiedPushRecorder: PushTransport, @unchecked Sendable {
    private let lock = NSLock(); private var bodies: [Data] = []
    var all: [Data] { lock.withLock { bodies } }
    func post(_ body: Data,to url: URL) async throws -> (status: Int,body: Data) { lock.withLock { bodies.append(body) }; return (200,Data("{}".utf8)) }
}
/// The existing normal profile's ControllerSessionTests filter also includes this class.
final class UnifiedControllerSessionTests: XCTestCase {
    @MainActor func testVerifiedDesktopAndMobileSessionsProjectTheirActualKeysIntoUnchangedH10Events() async throws {
        for kind in [CommunityDeviceKind.desktop,.mobile] {
            let f = UnifiedPushFixture(), admission = try await f.admission(kind:kind), phone = try f.phone()
            let notice = try XCTUnwrap(ScreenCommunityConnectionNotification(admission:admission,receivingKey:f.host.publicKey,at:f.now))
            let event = try XCTUnwrap(notice.event(macKey:f.host.publicKey,macName:"받는 Mac",devices:[phone,phone],at:f.now))
            XCTAssertEqual(event.kind,kind == .mobile ? .connected:.controllerConnected)
            XCTAssertEqual(event.actorID,kind == .mobile ? f.ram.fingerprint:f.client.fingerprint)
            XCTAssertEqual(event.actorName,admission.controller.body.name)
            XCTAssertEqual(event.recipients,[try XCTUnwrap(Data(hexPush:phone.id))])
            let signed = try await event.signed(by:f.host), pinned = try PinnedMac(publicKey:f.host.publicKey,fingerprint:f.host.fingerprint)
            XCTAssertEqual(ScreenEvent.open(signed,mac:pinned),event)
            XCTAssertEqual(try ScreenEvent.decode(signed.message),event,"same H10 wire and signature, no new server protocol")
        }
    }
    @MainActor func testDifferentHostExpiredAdmissionAndMissingOwnerPhonesCannotEmit() async throws {
        let f = UnifiedPushFixture(), admission = try await f.admission(kind:.desktop)
        XCTAssertNil(ScreenCommunityConnectionNotification(admission:admission,receivingKey:HostTestSigner().publicKey,at:f.now))
        XCTAssertNil(ScreenCommunityConnectionNotification(admission:admission,receivingKey:f.host.publicKey,at:f.now.addingTimeInterval(90)))
        let notice = try XCTUnwrap(ScreenCommunityConnectionNotification(admission:admission,receivingKey:f.host.publicKey,at:f.now))
        XCTAssertNil(notice.event(macKey:HostTestSigner().publicKey,macName:"Mac",devices:[try f.phone()],at:f.now))
        XCTAssertNil(notice.event(macKey:f.host.publicKey,macName:"Mac",devices:[],at:f.now))
        XCTAssertNotNil(notice.event(macKey:f.host.publicKey,macName:"Mac",devices:[try f.phone(at:f.now.addingTimeInterval(-10*365*24*3600))],at:f.now),"D11: an owner phone unused for years is still told until it is revoked")
    }
    @MainActor func testLongCommunityNamesFitLegacyFieldsWithoutChangingTheAuthenticatedActor() async throws {
        let f = UnifiedPushFixture(), admission = try await f.admission(kind:.desktop,name:String(repeating:"가",count:40))
        let notice = try XCTUnwrap(ScreenCommunityConnectionNotification(admission:admission,receivingKey:f.host.publicKey,at:f.now))
        let event = try XCTUnwrap(notice.event(macKey:f.host.publicKey,macName:String(repeating:"Mac",count:30),devices:[try f.phone()],at:f.now))
        XCTAssertEqual(event.actorID,f.client.fingerprint); XCTAssertLessThanOrEqual(event.actorName.utf8.count,64)
        XCTAssertLessThanOrEqual(event.actorName.count,32); XCTAssertTrue(event.actorName.hasSuffix("…"))
        XCTAssertTrue(RegistrationInvite.isShowableName(event.macName)); XCTAssertEqual(try ScreenEvent.decode(event.encoded()),event)
    }
    @MainActor func testOneSignedNotificationIsSentWithoutCreatingLegacyRegistrationOrRetryingDelivery() async throws {
        let f = UnifiedPushFixture(), admission = try await f.admission(kind:.mobile), owner = try f.phone(), transport = UnifiedPushRecorder()
        let phones = [owner], original = phones
        let push = ScreenPush(client:ScreenPushClient(endpoint:PushEndpoint("https://fixture.invalid/screen-push"),transport:transport))
        push.adopt(identity:f.host); push.notify(admission,among:phones,at:f.now); push.notify(admission,among:phones,at:f.now)
        for _ in 0..<100 { if !transport.all.isEmpty { break }; try await Task.sleep(for:.milliseconds(5)) }
        XCTAssertEqual(transport.all.count,1); XCTAssertEqual(phones,original)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with:try XCTUnwrap(transport.all.first)) as? [String:String])
        XCTAssertEqual(body["type"],"notify")
        let bytes = try XCTUnwrap(Data(base64Encoded:try XCTUnwrap(body["message"]))), signature = try XCTUnwrap(Data(base64Encoded:try XCTUnwrap(body["signature"])))
        XCTAssertTrue(SignedPushMessage(message:bytes,signature:signature).isValid(for:f.host.publicKey))
        let event = try ScreenEvent.decode(bytes); XCTAssertEqual(event.actorID,f.ram.fingerprint); XCTAssertEqual(event.recipients,[owner.publicKey].compactMap { try? P256.Signing.PublicKey(x963Representation:$0) }.map(ScreenControlIdentity.fingerprint(of:)))
    }
    /// 2026-11-08: this Mac's own QR phone may be the watcher that let a Cloudflare connection in, so its 「해제」 has to reach
    /// that connection. The notice names a phone's use-episode key, the session its enrolled key: both must name it.
    @MainActor func testAPhonesRevokeFromTheConnectionNoticeReachesTheOpenCloudflareSession() async throws {
        for kind in [CommunityDeviceKind.desktop,.mobile] {
            let f = UnifiedPushFixture(), admission = try await f.admission(kind:kind), owner = HostTestSigner()
            let sessionID = ScreenService.hex(f.client.fingerprint)
            let ids = ScreenService.communitySessionIDs(admission,sessionDeviceID:sessionID)
            let notice = try XCTUnwrap(ScreenCommunityConnectionNotification(admission:admission,receivingKey:f.host.publicKey,at:f.now))
            let event = try XCTUnwrap(notice.event(macKey:f.host.publicKey,macName:"받는 Mac",devices:[try f.phone(owner)],at:f.now))
            XCTAssertEqual(ids.first,f.client.fingerprint,"the session's own ID first")
            XCTAssertTrue(ids.contains(event.actorID),"the actor the phone's notice names")
            XCTAssertEqual(ids.count,kind == .mobile ? 2:1)
            XCTAssertEqual(ScreenService.communitySessionIDs(admission,sessionDeviceID:"not hex"),[])

            let since = f.now, mac = try PinnedMac(publicKey:f.host.publicKey,fingerprint:f.host.fingerprint)
            let state = ScreenPush.remoteStopState(onSince:since.addingTimeInterval(-60),session:(sessionID,since),devices:[],controllers:[],
                                                   communitySessionIDs:ids)
            let named = try RemoteCommand(mac:mac,deviceKey:owner.publicKey,action:.revokeDevice(event.actorID),issuedAt:since.addingTimeInterval(5))
            XCTAssertEqual(RemoteStopDecision.decide(named,state:state).effect,.revoke(event.actorID))
            let connected = try RemoteCommand(mac:mac,deviceKey:owner.publicKey,action:.revokeConnected,issuedAt:since.addingTimeInterval(5))
            XCTAssertEqual(RemoteStopDecision.decide(connected,state:state).effect,.revoke(f.client.fingerprint))
            // A command sent before the connection began never reaches it (same rule as a registration approved here).
            let stale = try RemoteCommand(mac:mac,deviceKey:owner.publicKey,action:.revokeDevice(event.actorID),
                                          issuedAt:since.addingTimeInterval(-RemoteStopClock.skew-30))
            XCTAssertEqual(RemoteStopDecision.decide(stale,state:state).outcome,.superseded)
            // Without an open Cloudflare connection the same 해제 names nothing.
            let idle = ScreenPush.remoteStopState(onSince:since,session:nil,devices:[],controllers:[],communitySessionIDs:ids)
            XCTAssertEqual(RemoteStopDecision.decide(named,state:idle).outcome,.nothingToDo)
        }
    }
    /// 2026-11-08: admission let a Cloudflare connection in on this Mac's own QR phone, but the 20-second renewal asked for
    /// the community watcher alone, so the connection ended as 「해지」 after about 20 seconds and rewrote the watcher's line.
    @MainActor func testTheRenewalKeepsAConnectionOnTheWatcherThatAdmittedItAndEndsItWithoutOne() async throws {
        for kind in [CommunityDeviceKind.desktop,.mobile] {
            let f = UnifiedPushFixture(), admission = try await f.admission(kind:kind)
            let admitted = ScreenUnifiedRenewal.Registrations(admission)
            // A renewal moves the expiry and issue times; the same registrations are still the same.
            let renewed = ScreenUnifiedRenewal.Registrations(receiver:admitted.receiver.renewed(),controller:admitted.controller.renewed(),
                                                             session:admitted.session?.renewed())
            func decide(community: Bool, phone: Bool, _ current: ScreenUnifiedRenewal.Registrations?) -> ScreenUnifiedRenewal.Outcome {
                ScreenUnifiedRenewal.decide(communityWatcherReady:community,phoneWatching:phone,current:current,admitted:admitted)
            }
            XCTAssertEqual(decide(community:false,phone:true,renewed),.keep,"the QR phone that let it in keeps it on")
            XCTAssertEqual(decide(community:true,phone:false,renewed),.keep,"the community watcher, as before")
            XCTAssertEqual(decide(community:true,phone:true,renewed),.keep)
            XCTAssertEqual(decide(community:false,phone:false,renewed),.end(invalidatesCommunityWatcher:false),
                           "no watcher: it ends, and the watcher's own line (why it is not ready) is not rewritten")
            // Another revision of this Mac's enrolment ends it whichever watcher watches; only a ready watcher falls with it.
            let revised = ScreenUnifiedRenewal.Registrations(receiver:admitted.receiver.renewed(revision:admitted.receiver.revision+1),
                                                             controller:admitted.controller,session:admitted.session)
            XCTAssertEqual(decide(community:false,phone:true,revised),.end(invalidatesCommunityWatcher:false))
            XCTAssertEqual(decide(community:true,phone:true,revised),.end(invalidatesCommunityWatcher:true))
            let rekeyed = ScreenUnifiedRenewal.Registrations(receiver:admitted.receiver.renewed(hostPublicKey:"other"),
                                                             controller:admitted.controller,session:admitted.session)
            XCTAssertEqual(decide(community:false,phone:true,rekeyed),.end(invalidatesCommunityWatcher:false))
            let controllerRevised = ScreenUnifiedRenewal.Registrations(receiver:admitted.receiver,
                controller:admitted.controller.renewed(revision:admitted.controller.revision+1),session:admitted.session)
            XCTAssertEqual(decide(community:false,phone:true,controllerRevised),.end(invalidatesCommunityWatcher:false))
            if let session = admitted.session {
                let otherSession = ScreenUnifiedRenewal.Registrations(receiver:admitted.receiver,controller:admitted.controller,
                                                                      session:session.renewed(publicKey:"other"))
                XCTAssertEqual(decide(community:false,phone:true,otherSession),.end(invalidatesCommunityWatcher:false))
                let noSession = ScreenUnifiedRenewal.Registrations(receiver:admitted.receiver,controller:admitted.controller,session:nil)
                XCTAssertEqual(decide(community:true,phone:true,noSession),.end(invalidatesCommunityWatcher:true))
            }
            // The issuer could not be asked: it ends, as before; the watcher's witness falls only when it was ready.
            XCTAssertEqual(decide(community:true,phone:false,nil),.end(invalidatesCommunityWatcher:true))
            XCTAssertEqual(decide(community:false,phone:true,nil),.end(invalidatesCommunityWatcher:false))
        }
    }
    /// 2026-11-08: 3호's Screen 2525 was built without `AgentsToZScreenPushURL`, so no QR phone could ever watch it, and the
    /// window still told the person to turn on 「알림 받기」. A build without the relay knows it and says so.
    @MainActor func testABuildWithoutAPhoneAlertRelaySaysSoInsteadOfSendingThePersonToTurnOnAlerts() throws {
        let rig = try HostRig()
        let bare = rig.makeService()
        XCTAssertFalse(bare.phoneWatchAvailable, "no push relay in this build: no QR phone can watch this Mac")
        rig.pushTransport = RecordingPushTransport()
        XCTAssertTrue(rig.makeService().phoneWatchAvailable)
        // The safety watcher's own lines pass through; only the no-watcher steps, which end at 「알림 받기」, are replaced.
        XCTAssertEqual(bare.unifiedSafetyLine, bare.unifiedSafetyNotice)
        let noWatcher = ScreenCommunitySafetyPoller.noWatcherNotice
        XCTAssertTrue(noWatcher.contains("「\(CommunityApprovalGuide.phoneAlertAction)」"))
        let without = CommunityApprovalGuide.receivingSafetyLine(notice:noWatcher,reason:.noWatcher,phoneWatchAvailable:false)
        XCTAssertEqual(without,CommunityApprovalGuide.noPhoneRelayLine)
        XCTAssertFalse(without.contains("「\(CommunityApprovalGuide.phoneAlertAction)」"),"the per-Mac QR alert is unavailable without its relay")
        XCTAssertTrue(without.contains(CommunityApprovalGuide.commonAlertAction))
        XCTAssertEqual(CommunityApprovalGuide.receivingSafetyLine(notice:noWatcher,reason:.noWatcher,phoneWatchAvailable:true),noWatcher)
        let other = ScreenCommunitySafetyPoller.notice(for:ScreenCommunityError.expired)
        XCTAssertEqual(CommunityApprovalGuide.receivingSafetyLine(notice:other,reason:.other,phoneWatchAvailable:false),other)
    }
    /// 2026-11-09: the window's no-relay line depended on the poller's sentence equalling `noWatcherNotice` exactly, so
    /// rewording it would have brought back 「알림 받기」 in a build without a relay. It now follows the failed poll's typed
    /// reason, through the real poller, whatever sentence arrives with it; a later sentence (stopped, expired, renewal) or a
    /// poll the poller no longer reports leaves it.
    @MainActor func testTheNoRelayLineFollowsTheFailedPollsTypedReasonNotItsSentence() async throws {
        let rig = try HostRig(), bare = rig.makeService()
        // Through the production poller: SAFETY_NO_WATCHER from the poll the service started.
        let delivered = UnifiedSentenceGate()
        let poller = ScreenCommunitySafetyPoller(pause:{ try await Task.sleep(for:.seconds(3600)) },changed:{ ready,notice in
            bare.safetyWatcherChanged(ready:ready,notice:notice);Task { await delivered.note(notice) }
        })
        let run = bare.safetyPollRun
        poller.start(binding:"b",poll:{
            do { throw ScreenCommunityError.service("SAFETY_NO_WATCHER") } catch { bare.noteSafetyPoll(failure:error,run:run);throw error }
        },apply:{ _ in })
        try await delivered.wait(for:ScreenCommunitySafetyPoller.noWatcherNotice)
        XCTAssertEqual(bare.unifiedSafetyReason,.noWatcher)
        XCTAssertEqual(bare.unifiedSafetyLine,CommunityApprovalGuide.noPhoneRelayLine)
        let stopped = poller.stop();stopped?.cancel()
        XCTAssertEqual(bare.unifiedSafetyReason,.other,"stopping says its own sentence")
        // A reworded no-watcher sentence keeps the build-specific line: the reason came from the error.
        bare.noteSafetyPoll(failure:ScreenCommunityError.service("SAFETY_NO_WATCHER"),run:bare.safetyPollRun)
        bare.safetyWatcherChanged(ready:false,notice:"다른 기기의 연결을 받지 않습니다 · 바뀐 문장입니다.")
        XCTAssertEqual(bare.unifiedSafetyLine,CommunityApprovalGuide.noPhoneRelayLine)
        // The next sentence is not that failure's: it is shown as it is.
        bare.safetyWatcherChanged(ready:false,notice:"등록 유지 · 공통 수신 안전 확인이 만료되었습니다.")
        XCTAssertEqual(bare.unifiedSafetyLine,"등록 유지 · 공통 수신 안전 확인이 만료되었습니다.")
        // Another failure, or a poll the poller will no longer report, never borrows the no-watcher line.
        bare.noteSafetyPoll(failure:URLError(.timedOut),run:bare.safetyPollRun)
        bare.safetyWatcherChanged(ready:false,notice:ScreenCommunitySafetyPoller.notice(for:URLError(.timedOut)))
        XCTAssertEqual(bare.unifiedSafetyReason,.other)
        bare.noteSafetyPoll(failure:ScreenCommunityError.service("SAFETY_NO_WATCHER"),run:bare.safetyPollRun &- 1)
        bare.safetyWatcherChanged(ready:false,notice:"등록 완료 · 모바일 알림·원격 중지 통로를 확인하는 중…")
        XCTAssertEqual(bare.unifiedSafetyLine,"등록 완료 · 모바일 알림·원격 중지 통로를 확인하는 중…")
        // A poll that answered clears what an earlier failure left.
        bare.noteSafetyPoll(failure:ScreenCommunityError.service("SAFETY_NO_WATCHER"),run:bare.safetyPollRun)
        bare.noteSafetyPoll(failure:nil,run:bare.safetyPollRun)
        bare.safetyWatcherChanged(ready:false,notice:"등록 유지 · 공통 수신 안전 확인이 만료되었습니다.")
        XCTAssertEqual(bare.unifiedSafetyReason,.other)
        // With a relay the no-watcher steps stay: they end at 「알림 받기」, which works in that build.
        rig.pushTransport = RecordingPushTransport()
        let relayed = rig.makeService()
        relayed.noteSafetyPoll(failure:ScreenCommunityError.service("SAFETY_NO_WATCHER"),run:relayed.safetyPollRun)
        relayed.safetyWatcherChanged(ready:false,notice:ScreenCommunitySafetyPoller.noWatcherNotice)
        XCTAssertEqual(relayed.unifiedSafetyReason,.noWatcher)
        XCTAssertEqual(relayed.unifiedSafetyLine,ScreenCommunitySafetyPoller.noWatcherNotice)
    }
    /// 2026-11-09 (review): an older poll leaves nothing behind only because the service moves to a new run when it stops the
    /// poller or gives it a new binding. The check above passed a stale run by hand, so dropping either step went unnoticed.
    @MainActor func testStoppingOrRebindingTheSafetyPollerLeavesAnOlderPollsReasonBehind() throws {
        let rig = try HostRig(), bare = rig.makeService()
        let before = bare.safetyPollRun
        // Receiving ends (no current registration): the real lifecycle stops the poller.
        bare.unifiedAccessChanged(nil,peers:[],held:false)
        XCTAssertGreaterThan(bare.safetyPollRun,before,"stopping the poller starts a new run")
        // A no-watcher poll of the stopped run finishing late leaves nothing for the next sentence.
        bare.noteSafetyPoll(failure:ScreenCommunityError.service("SAFETY_NO_WATCHER"),run:before)
        bare.safetyWatcherChanged(ready:false,notice:"등록 유지 · 공통 수신 안전 확인이 만료되었습니다.")
        XCTAssertEqual(bare.unifiedSafetyReason,.other)
        XCTAssertEqual(bare.unifiedSafetyLine,"등록 유지 · 공통 수신 안전 확인이 만료되었습니다.")
        // A new binding restarts the poller (ScreenCommunitySafetyPoller.start stops it first): the service moves to a new
        // run before it hands the poller the closure that records the run.
        let root = URL(fileURLWithPath:#filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let source = try String(contentsOf:root.appending(path:"Sources/ScreenHost/ScreenService.swift"),encoding:.utf8)
        let rebind = "if safetyPollBinding != binding { safetyPollRun += 1; safetyPollBinding = binding; safetyPollFailure = nil }\n"
            + "            let run = safetyPollRun\n            safetyPoller.start(binding:binding,poll:{"
        XCTAssertTrue(source.contains(rebind),"a new binding moves to a new run before the poller restarts")
        XCTAssertTrue(source.contains("private func stopSafetyPoller() {\n        safetyPollRun += 1; safetyPollBinding = nil; safetyPollFailure = nil\n        safetyPoller?.stop()"))
        XCTAssertEqual(source.components(separatedBy:"safetyPoller?.stop()").count,2,"every stop goes through stopSafetyPoller")
    }
    /// The renewal loop reads the decision above and never the community watcher alone again.
    func testTheRenewalLoopUsesTheAdmissionWatcherCondition() throws {
        let root = URL(fileURLWithPath:#filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let source = try String(contentsOf:root.appending(path:"Sources/ScreenHost/ScreenService.swift"),encoding:.utf8)
        let start = try XCTUnwrap(source.range(of:"private func watchUnifiedSession(")), end = try XCTUnwrap(source.range(of:"private func unifiedRenewalOutcome("))
        let loop = source[start.lowerBound..<end.lowerBound]
        XCTAssertFalse(loop.contains("safetyPoller?.isReady == true"),"the renewal must accept the same watchers as admission")
        XCTAssertTrue(loop.contains("guard self.unifiedRenewalOutcome(current, admitted: admitted) == .keep"))
        XCTAssertTrue(loop.contains("if outcome == .end(invalidatesCommunityWatcher: true) {\n                            self.safetyPoller?.invalidate("))
        XCTAssertTrue(source.contains("ScreenUnifiedRenewal.decide(communityWatcherReady: safetyPoller?.isReady == true, phoneWatching: peerKeys.phoneWatchOpen,"))
        XCTAssertTrue(source.contains("private var unifiedWatched: Bool { safetyPoller?.isReady == true || peerKeys.phoneWatchOpen }"))
    }
}
private extension CommunityAuthorization.Body {
    func renewed(revision: Int64? = nil, hostPublicKey: String? = nil) -> Self {
        .init(version:version,communityId:communityId,profileId:profileId,enrollmentId:enrollmentId,deviceId:deviceId,deviceKind:deviceKind,
              name:name,hostPublicKey:hostPublicKey ?? self.hostPublicKey,publicKey:publicKey,biometricPublicKey:biometricPublicKey,
              controlKey:controlKey,agentDeviceId:agentDeviceId,capabilities:capabilities,revision:revision ?? self.revision,keyEpoch:keyEpoch,
              issuedAt:issuedAt+20_000,expiresAt:expiresAt+20_000,authenticationPolicy:authenticationPolicy)
    }
}
private extension CommunityUseSession.Body {
    func renewed(publicKey: String? = nil) -> Self {
        .init(version:version,communityId:communityId,enrollmentId:enrollmentId,sessionId:sessionId,publicKey:publicKey ?? self.publicKey,
              capabilities:capabilities,revision:revision,sequence:sequence+1,lastHumanAt:lastHumanAt,idleExpiresAt:idleExpiresAt,
              issuedAt:issuedAt+20_000,expiresAt:expiresAt+20_000)
    }
}
private extension Data {
    init?(hexPush text: String) {
        guard text.count == 64 else { return nil }; var bytes = [UInt8](); var index = text.startIndex
        while index < text.endIndex { let next = text.index(index,offsetBy:2); guard let byte = UInt8(text[index..<next],radix:16) else { return nil }; bytes.append(byte); index = next }; self.init(bytes)
    }
}
#endif
