import {test,expect} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const app=(name:string)=>readFileSync(join(import.meta.dir,'../mobile/ios/App',name),'utf8');
test('the original iPad comparison and expiry appear beside the waiting header, before manager actions',()=>{
  const view=app('ScreenUnifiedEnrollment.swift').split('struct ScreenUnifiedEnrollmentView: View')[1]!;
  expect(view.indexOf('Section("이 기기의 등록 코드")')).toBeGreaterThan(view.indexOf('Text(center.unified.message)'));
  expect(view.indexOf('Section("이 기기의 등록 코드")')).toBeLessThan(view.indexOf('Section("관리 역할·승인 요청")'));
  expect(view.match(/Section\("이 기기의 등록 코드"\)/g)).toHaveLength(1);
  expect(view).toContain('if center.unified.review == nil, let code = center.unified.registrationCode');
  expect(view).toContain('accessibilityIdentifier("screenCommunityRegistrationCode")');
  expect(view).toContain('accessibilityIdentifier("screenCommunityRegistrationExpiry")');
});
test('only a successful v2 pending lookup followed by a failed legacy certificate lookup can retain the comparison',()=>{
  const source=app('ScreenCommunityDevices.swift'),refresh=source.split('func refresh() async {')[1]!.split('func receive(')[0]!;
  expect(refresh.indexOf('try await unified.refresh(account: account')).toBeLessThan(refresh.indexOf('unifiedRefreshSucceeded = true'));
  const legacyLookup=refresh.match(/legacyCertificateLookupFailed\s*=\s*true\b([\s\S]*?)legacyCertificateLookupFailed\s*=\s*false\b/)![1]!;
  const observation=refresh.match(/\blet\s+([A-Za-z_]\w*)\s*=\s*unified\.registrationObservation\b/)![1]!;
  const verified=legacyLookup.match(/\blet\s+([A-Za-z_]\w*)\s*=\s*try\s+await\s+model\.refreshSelfCertificate\(\)/)!;
  const fence=legacyLookup.match(/guard\s+unified\.registrationObservationIsCurrent\(([A-Za-z_]\w*)\)\s+else\s*\{\s*return\s*\}/)!;
  const assignment=legacyLookup.match(new RegExp(`\\bcertificate\\s*=\\s*${verified[1]}\\b`))!;
  // The actual verified result must be assigned only after this read's revision is still current.
  expect(fence[1]).toBe(observation);
  expect(verified.index).toBeGreaterThanOrEqual(0);
  expect(fence.index).toBeGreaterThan(verified.index!);
  expect(assignment.index).toBeGreaterThan(fence.index!);
  expect(legacyLookup.slice(0,assignment.index)).not.toMatch(/\bcertificate\s*=/);
  expect(refresh.indexOf('if error is MobileRegistrationObservationError { return }')).toBeGreaterThanOrEqual(0);
  expect(refresh.indexOf('if error is MobileRegistrationObservationError { return }')).toBeLessThan(refresh.indexOf('unified.pendingUnavailable()'));
  expect(refresh).toContain('preservesPending(afterLegacyError: code,');
  expect(refresh).toContain('unifiedRefreshSucceeded: unifiedRefreshSucceeded, legacyCertificateLookupFailed: legacyCertificateLookupFailed');
  expect(refresh).toContain('hasAuthorization: unified.authorization != nil');
  expect(refresh).toContain('else { unified.endLocally() }');
  expect(refresh).toContain('["NOT_ENROLLED", "REGISTRATION_REVOKED"].contains(code)');
  expect(refresh).toContain('macs = []; registered = false; administrator = false; directory = nil; certificate = nil; pending = []; expiry?.cancel()');
  expect(refresh).toContain('if preservePending { message = unified.message; return }');
  expect(refresh).not.toContain('unified.request(');
});

const between=(source:string,start:string,end:string)=>{
  const from=source.indexOf(start),to=source.indexOf(end,from+start.length);
  expect(from).toBeGreaterThan(-1);expect(to).toBeGreaterThan(from);
  return source.slice(from,to);
};
// D9 (2026-12-08): an approved phone that asked for one more feature lost every feature when nobody approved within the
// request's ten minutes. request() stores the new plan before anything is sent, and the old approval was then checked
// against that unapproved plan (capabilities differ → wrongCommunity) on every later read.
test('an approved phone keeps its approval while a change request waits and after it runs out',()=>{
  const source=app('ScreenUnifiedEnrollment.swift');
  const approved=between(source,'private func approvedPlan(of grant:','private static func approvalIsGone(');
  // The approval is checked against its own name and features, but only on the keys the stored plan already pins.
  expect(approved).toContain('if (try? validate(grant, plan: plan)) != nil { return plan }');
  expect(approved).toContain('profileId: plan.profileId, deviceId: plan.deviceId, name: grant.body.name, kind: .mobile,');
  expect(approved).toContain('hostKey: ScreenCommunityRequest.decodeBase64(plan.hostKey, max: 87), biometricKey: ScreenCommunityRequest.decodeBase64(plan.biometricKey, max: 87),');
  expect(approved).toContain('operationKey: ScreenCommunityRequest.decodeBase64(plan.operationKey, max: 87), capabilities: grant.body.capabilities)');
  expect(approved).toContain('try validate(grant, plan: approved)');
  expect(approved).not.toMatch(/grant\.body\.(hostPublicKey|publicKey|biometricPublicKey|deviceId|profileId)/);

  const renew=between(source,'private func renewApproval(','private func installPrepared(');
  expect(renew).toContain('let approved = try approvedPlan(of: previous, requested: plan)');
  // Approved between two reads: the answer is installed for what was asked.
  expect(renew).toContain('if approved != plan, (try? validate(reply.authorization(authority: authority), plan: plan)) != nil { try install(reply, plan: plan); return }');
  // A waiting request keeps its record, code and deadline; a request that is gone gives the stored plan back.
  expect(renew).toContain('let requestWaits = try store.read()?.prepared != nil');
  expect(renew).toContain('try install(reply, plan: approved, keepingRequest: requestWaits)');
  expect(renew).toContain('if approved != plan, !requestWaits { try store.update { $0.plan = approved } }');
  // The stored plan goes back only after the service answered for the old approval.
  expect(renew.indexOf('transport.request(.authorization')).toBeLessThan(renew.indexOf('$0.plan = approved'));
  const install=between(source,'private func install(_ reply: CommunityAccessReply, plan: CommunityAccessPlan, keepingRequest: Bool = false)','private func renewApproval(');
  expect(install).toContain('if !keepingRequest { $0.prepared = nil }');
  expect(install).toContain('if !keepingRequest { waiting = false; preparedDigest = nil; approvalDeadline = nil; registrationExpired = false }');

  const stored=between(source,'private func refreshStored(','func absentRegistrationDisposition(');
  // The old check that failed every read is gone from both branches.
  expect(stored).not.toContain('try validate(previous, plan: plan)');
  const waitingBranch=between(stored,'if let prepared = state.prepared {','} else if let saved = state.accepted {');
  expect(waitingBranch).toContain('if let after = try store.read(), let saved = after.accepted, saved != goneApproval, after.plan == plan, after.prepared != nil || verifiedAbsence != nil {');
  expect(waitingBranch.indexOf('transport.request(.status')).toBeLessThan(waitingBranch.indexOf('try await renewApproval('));
  // Still registered: the absence proves only that the change request is gone, so it is not reported as this phone's own.
  expect(waitingBranch).toContain('if verifiedAbsence != nil { verifiedAbsence = nil; changeRequestExpired = true }');
  // A phone that left or was removed and asked again is read as an applicant, as before.
  expect(waitingBranch).toContain('} catch where Self.approvalIsGone(error) {');
  const gone=between(source,'private static func approvalIsGone(','private func install(');
  expect(gone).toContain('error == .service("NOT_ENROLLED") || error == .service("REGISTRATION_REVOKED") || error == .wrongCommunity');
  // No request, an approval, and a stored plan nobody approved (a phone already broken by the old build): repaired here.
  const approvedBranch=between(stored,'} else if let saved = state.accepted {','} else { verifiedAbsence = try await lookupRegistration(');
  expect(approvedBranch).toContain('try await renewApproval(saved, requested: plan, operationBlob: state.operationBlob,');
  expect(stored).toContain('message = changeRequestExpired ? Self.changeRequestExpiredMessage');
  expect(stored).toContain(': isWaitingForApproval ? Self.changeRequestWaitingMessage');
  expect(source).toContain('static let changeRequestExpiredMessage = "기능 변경 요청이 승인 전에 만료됐습니다. 기존 승인은 그대로이며, 필요한 기능을 골라 다시 요청할 수 있습니다."');

  const request=between(source,'func request(account: MobileCommunityAccount) async {','func redeem(');
  // The press after an expired change sends the new request; a waiting or just-approved one still sends nothing.
  const earlyReturn=request.indexOf('if waiting || !(registrationExpired || changeRequestExpired) || (authorization != nil && !changeRequestExpired) { return }');
  expect(earlyReturn).toBeGreaterThan(-1);

  // Review of D9 (2026-12-08): the read that finds the expiry also heals the store, so the next read (every 30 seconds on a
  // phone with a legacy certificate) has nothing to report. Resetting the note at the top of each read left 「기능 변경 요청이
  // 승인 전에 만료됐습니다」 up for one read only. No read takes it down; only what replaces it does.
  expect(stored).not.toContain('changeRequestExpired = false');
  // The healed store is read by the approved branch, which writes the same line while the note stands.
  expect(stored.indexOf('message = changeRequestExpired ? Self.changeRequestExpiredMessage')).toBeGreaterThan(stored.indexOf('} else if let saved = state.accepted {'));
  // A new request: cleared once the press is past the early return and before anything is sent, so a request whose
  // answer is lost is never shown as 「만료」 while it waits.
  const cleared=request.indexOf('hasEnrollmentPlan = true; changeRequestExpired = false');
  expect(cleared).toBeGreaterThan(earlyReturn);
  expect(cleared).toBeLessThan(request.indexOf('transport.request(.prepare'));
  expect(request.match(/changeRequestExpired = false/g)).toHaveLength(1);
  // An approval for something other than what the phone held (the change was approved after all).
  expect(install).toContain('if let held = authorization, (try? validate(held, plan: plan)) == nil { changeRequestExpired = false }');
  expect(install.indexOf('changeRequestExpired = false')).toBeLessThan(install.indexOf('authorization = grant'));
  // Leaving the community.
  expect(between(source,'func endLocally() {','var isSafetyBusy')).toContain('changeRequestExpired = false;');
  expect(source.match(/changeRequestExpired = false/g)).toHaveLength(4); // the declaration and the three above
  expect(source.match(/changeRequestExpired = true/g)).toHaveLength(1);
});
// D10 (2026-12-08): the stop buttons are drawn from a signed Mac state that lives at most 90 seconds, and nothing redrew
// the screen when it ran out. A late 「중지 요청」 sent nothing, yet the screen said the result was unknown, told the person
// not to resend, and pointed at an 「원래 요청」 that was never recorded.
test('a stop that never left the phone says so, and the stop buttons leave when the Mac state runs out',()=>{
  const source=app('ScreenUnifiedEnrollment.swift');
  const stop=between(source,'func stopSafety(account:MobileCommunityAccount','private func storedSafetyReceiver(');
  const expiry=stop.indexOf('remote.expiresAt>Int64(Date().timeIntervalSince1970*1000) else {');
  const record=stop.indexOf('records.append(record);state.safetyRequests=records');
  const recorded=stop.indexOf('recorded=true'),sent=stop.indexOf('CommunityAccessHTTP(authority:authority).send(');
  expect(stop).toContain('var recorded=false');
  // The order that makes 「보내지 않았습니다」 true: expiry and Face ID before the record, the record before anything is sent.
  expect(expiry).toBeGreaterThan(-1);
  expect(stop.indexOf('try await safetyHumanUse(account:account)')).toBeGreaterThan(expiry);
  expect(record).toBeGreaterThan(stop.indexOf('try await safetyHumanUse(account:account)'));
  expect(recorded).toBeGreaterThan(record);
  expect(sent).toBeGreaterThan(recorded);
  // An expired state is dropped (its buttons go) and the next step is a new status read; no error is thrown for it.
  expect(stop).toContain('safetyStates[target.body.enrollmentId]=nil;safetyMessage=Self.safetyStateExpiredNotSent;return');
  expect(stop).not.toContain('throw ScreenCommunityError.expired');
  // 「결과 미확정 · 원래 요청」 only once that request exists.
  expect(stop).toContain('if recorded { safetyMessage="실행 결과를 확정하지 못했습니다. 새로 보내지 말고 원래 요청의 결과만 확인하세요. " + MobileScreenCommunity.describe(error) }');
  expect(stop).toContain('else if case ScreenCommunityError.service("SAFETY_RECEIPT_LIMIT")=error { safetyMessage=Self.safetyReceiptsFullNotSent }');
  expect(stop).toContain('else { safetyMessage=Self.safetyNotSentPrefix + MobileScreenCommunity.describe(error) }');
  expect(stop.match(/실행 결과를 확정하지 못했습니다/g)).toHaveLength(1);
  expect(source).toContain('static let safetyStateExpiredNotSent="Mac 상태 확인이 만료되어 중지 요청을 보내지 않았습니다. 「현재 Mac 상태 확인」을 누른 뒤 다시 중지하세요."');
  expect(source).toContain('static let safetyNotSentPrefix="중지 요청을 보내지 않았습니다. "');

  const drop=between(source,'func dropExpiredSafetyStates() {','private func storedSafetyReceiver(');
  expect(source).toContain('var nextSafetyExpiry:Int64? { safetyStates.values.map(\\.expiresAt).min() }');
  expect(drop).toContain('current=safetyStates.filter { $0.value.expiresAt>now }');
  expect(drop).toContain('safetyStates=current');
  // Review of D10 (2026-12-08): the same line shows a stop's result, and the state that stop used runs out seconds later.
  // The expiry replaces only the line that said the status was read; a receipt or 「새로 보내지 말고…」 stays up.
  expect(drop).toContain('if !safetyBusy,safetyMessage==Self.safetyStateRead { safetyMessage=Self.safetyStateExpired }');
  expect(drop.match(/safetyMessage=(?!=)/g)).toHaveLength(1); // the one write, behind that comparison
  expect(drop).not.toContain('if !safetyBusy { safetyMessage=');
  const read=between(source,'func refreshSafety(account:MobileCommunityAccount) async {','func stopSafety(account:MobileCommunityAccount');
  expect(read).toContain('safetyMessage=Self.safetyStateRead');
  expect(source).toContain('static let safetyStateRead="현재 공통 화면 상태를 확인했습니다. 알림의 실제 수신을 보증하는 표시는 아닙니다."');
  // No stop outcome is written with the status-read text, so none of them can match the comparison above.
  const outcomes=between(source,'func stopSafety(account:MobileCommunityAccount','static let safetyStateExpiredNotSent=')+between(source,'func readSafetyResult(','/// No status refresh requests OS permission or biometrics.');
  expect(outcomes).toContain('showSafetyReceipt(receipt)');
  expect(outcomes).toContain('case .result: safetyMessage="Mac 서명으로 확인한 결과: ');
  expect(outcomes).toContain('if recorded { safetyMessage="실행 결과를 확정하지 못했습니다. 새로 보내지 말고 원래 요청의 결과만 확인하세요. "');
  expect(outcomes).not.toContain('safetyStateRead');
  expect(outcomes).not.toContain('현재 공통 화면 상태를 확인했습니다');

  const view=source.split('struct ScreenCommunitySafetyView:View')[1]!;
  // The screen wakes at each expiry; the status button it names is the one above the rows.
  expect(view).toContain('.task(id:center.unified.nextSafetyExpiry) {');
  expect(view).toContain('while !Task.isCancelled,let expiry=center.unified.nextSafetyExpiry {');
  expect(view).toContain('if !Task.isCancelled { center.unified.dropExpiredSafetyStates() }');
  expect(view).toContain('Button("현재 Mac 상태 확인") { Task { await center.refreshCommonSafety() } }');
  // A state that was never read or ran out is not called 「오프라인」.
  expect(view).toContain('Text(remote == nil || !current ? "상태 확인 필요 · 위 「현재 Mac 상태 확인」을 누르세요." : remote?.state == nil ? "현재 상태 미확인 · 오프라인일 수 있습니다."');
  expect(view).toContain('if current,remote?.activationId != nil {');
});
// D11 (2026-12-08): approveUnified always refreshes, and the refresh rewrote the sheet's only status line with this
// phone's own standing — the same text as before the press. An approval's success and its failure both vanished; a
// press on a review that had run out (two minutes, button still enabled) ended with the review gone and nothing said.
test('what an approval came to stays on the sheet, and a review that ran out closes with the reason',()=>{
  const source=app('ScreenUnifiedEnrollment.swift'),devices=app('ScreenCommunityDevices.swift');
  expect(source).toContain('private(set) var reviewNotice: String?');
  const approve=between(source,'func approve(account: MobileCommunityAccount, certificate: ScreenCommunityCertificate, confirmedDigest: String,','func pendingUnavailable()');
  // Every early return that an expired review causes now says so; none is a bare return.
  expect(approve).toContain('guard confirmation.isConfirmed(for: review), ownerPolicyIsConfirmed(for: review) else { closeIfExpired(review); return }');
  expect(approve.match(/!Task\.isCancelled else \{ closeIfExpired\(review\); return \}/g)).toHaveLength(2);
  expect(approve).not.toMatch(/!Task\.isCancelled else \{ return \}/);
  // Success, refusal and an answer that never arrived are three different lines.
  expect(approve).toContain('reviewNotice = "‘\\(review.plan.name)’의 선택한 기능을 승인했습니다. 그 기기에서 준비 상태를 확인하세요."');
  expect(approve.indexOf('sent = true')).toBeGreaterThan(approve.indexOf('FaceIDApprovedSigner.approve('));
  expect(approve.indexOf('sent = true')).toBeLessThan(approve.indexOf('transport.request(review.approvalOperation'));
  expect(approve).toContain('if sent, await coordinator?.snapshot() != nil { unknown = true }');
  expect(approve).toContain('reviewNotice = (unknown ? "승인 결과를 확인하지 못했습니다. 다시 승인하지 말고 「등록 상태 새로 고침」으로 결과부터 확인하세요. " : "승인되지 않았습니다. ") + text');
  const expired=between(source,'@discardableResult private func closeIfExpired(','func approve(account: MobileCommunityAccount');
  expect(expired).toContain('guard review.expiresAt <= Int64(Date().timeIntervalSince1970 * 1000) else { return false }');
  expect(expired).toContain('if self.review?.digest == review.digest { cancelReview() }');
  expect(expired).toContain('reviewNotice = Self.reviewExpiredNotice');
  expect(expired).toContain('func expireReview() { if !busy, let review { closeIfExpired(review) } }');
  // The notice outlives the refresh and the closed review: only a newly loaded review or leaving the review clears it.
  expect(between(source,'func cancelReview() {','\n')).not.toContain('reviewNotice');
  expect(between(source,'func validateReviewContext(','func requireUse(')).not.toContain('reviewNotice');
  expect(between(source,'func loadReview(','func approve(account: MobileCommunityAccount')).toContain('review = checked; reviewNotice = nil');
  expect(devices).toContain('func cancelUnifiedReview() { reviewLifecycle.cancel(); unified.cancelReview(); unified.clearReviewNotice() }');
  const approveUnified=between(devices,'func approveUnified(confirmedDigest: String) async {','\n');
  expect(approveUnified).toContain('await unified.approve(account: account, certificate: certificate, confirmedDigest: confirmedDigest); await refresh()');
  expect(approveUnified).not.toContain('cancelUnifiedReview');

  const view=between(source,'struct ScreenUnifiedEnrollmentView: View','struct ScreenCommunitySafetyView:View');
  const requests=between(view,'Section("관리 역할·승인 요청") {','if let review = center.unified.review {');
  expect(requests).toContain('if let notice = center.unified.reviewNotice {');
  expect(requests).toContain('accessibilityIdentifier("screenCommunityReviewNotice")');
  expect(requests.indexOf('center.unified.reviewNotice')).toBeLessThan(requests.indexOf('Text(center.managementStatus)'));
  // The sheet wakes when the open review runs out, so the approve button does not stay up on it.
  const reviewView=source.split('struct ScreenCommunityRequestReview: View')[1]!;
  expect(reviewView).toContain('.task(id: review.expiresAt) {');
  expect(reviewView).toContain('if !Task.isCancelled { model.expireReview() }');

  // A phone that only approves others has a store without a plan (loading a review creates it). That is no enrollment
  // of its own, not a failed read: the refresh after its approval must not end in 「등록 상태 조회 실패」.
  const stored=between(source,'private func refreshStored(','func absentRegistrationDisposition(');
  expect(stored).toContain('guard let plan = state.plan else { return nil }');
  expect(stored.indexOf('guard let plan = state.plan else { return nil }')).toBeLessThan(stored.indexOf('else { throw ScreenCommunityError.wrongCommunity }'));
  expect(stored.indexOf('try await recover(host: host, transport: transport')).toBeLessThan(stored.indexOf('guard let plan = state.plan else { return nil }'));
});
// D12 (2026-12-08): a review press reads this phone's certificate over the network first. When that read failed, was
// refused as busy, or the guard returned early, the reason went to MobileScreenCommunity.message — a line the
// 커뮤니티 간편 등록 sheet never draws — and a management choice also closed the open review. The press looked dead.
test('a review press that cannot open the review says why in the sheet it was pressed in',()=>{
  const source=app('ScreenUnifiedEnrollment.swift'),devices=app('ScreenCommunityDevices.swift');
  const load=between(devices,'func loadUnifiedReview(','func approveUnified(confirmedDigest: String) async {');
  // No bare return: a busy press and a role that was never read each say what to do next.
  expect(load).not.toContain('else { return }');
  expect(load).toContain('guard !busy, !unified.busy else { unified.reportReview(Self.reviewBusy); return }');
  expect(load).toContain('guard let account, let model, let expected = certificate else { unified.reportReview(Self.reviewRoleUnread); return }');
  // A read refused as busy changed nothing, so the open review (code, approve button) stays.
  const busy=between(load,'} catch ScreenCommunityError.service("BUSY") {','} catch {');
  expect(busy).toContain('unified.reportReview(Self.reviewBusy)');
  expect(busy).not.toContain('cancelReview');
  // Any other failure still closes the review, and now says both why and that it was closed.
  const failed=load.split('} catch {')[1]!;
  expect(failed).toContain('let text = Self.describe(error), closed = unified.review != nil');
  expect(failed).toContain('unified.cancelReview(); message = text');
  expect(failed).toContain('unified.reportReview(closed ? text + " " + Self.reviewClosed : text)');
  expect(devices).toContain('nonisolated static let reviewBusy = "다른 확인을 마치는 중이라 검토를 열지 못했습니다. 잠시 뒤 다시 눌러 주세요."');
  expect(devices).toContain('nonisolated static let reviewRoleUnread = "이 기기의 승인 역할을 아직 확인하지 못해 검토를 열지 못했습니다. 「등록 상태 새로 고침」을 누른 뒤 다시 선택해 주세요."');
  expect(devices).toContain('nonisolated static let reviewClosed = "열려 있던 검토는 닫았습니다. 요청 목록에서 다시 선택해 주세요."');
  // The words do not blame the Mac or the network for what the phone cannot know.
  for(const name of ['reviewBusy','reviewRoleUnread','reviewClosed']) expect(between(devices,`nonisolated static let ${name} = "`,'"\n')).not.toMatch(/Mac|인터넷|네트워크/);
  // A failure inside the review read lands in the same place.
  const review=between(source,'func loadReview(','@discardableResult private func closeIfExpired(');
  expect(review).toContain('reviewNotice = MobileScreenCommunity.describe(error)');
  expect(review).toContain('func reportReview(_ text: String) { reviewNotice = text }');
  // A registration request that failed before it was sent is written on the line the sheet shows.
  expect(between(devices,'func requestUnified(managementOnly: Bool = false) async {','func redeemPhoneInvite(')).toContain('catch { let text = Self.describe(error); message = text; unified.reportRequestFailure(text) }');
  expect(review).toContain('func reportRequestFailure(_ text: String) { message = text }');

  const view=between(source,'struct ScreenUnifiedEnrollmentView: View','struct ScreenCommunitySafetyView:View');
  // Both kinds of review button are disabled while either object is busy, so the busy guard is the rare path.
  expect(view).toContain('Button("\\(item.name) · 선택 기능 검토") { Task { await center.loadUnifiedReview(item.id) } }.disabled(center.busy || center.unified.busy)');
  expect(view).toContain('load: { id, choice in await center.loadUnifiedReview(id, choice: choice) }');
  const reviewView=source.split('struct ScreenCommunityRequestReview: View')[1]!;
  expect(reviewView).toContain('{ Task { await load(review.planId, choice) } }.disabled(working || model.busy)');
  expect(view).not.toMatch(/loadUnifiedReview\([^\n]*\}\.disabled\(center\.unified\.busy\)/);
  // 「한 번 인증하고 사용 시작」: what the start came to is kept by the model and drawn under the button, so the sheet's
  // button (pinned by ios-screen-route.test.ts) can go on dropping the returned string.
  const start=between(devices,'private(set) var useStartNotice: String?','private func startUse() async -> String? {');
  expect(start).toContain('@discardableResult func startUnifiedUse() async -> String? {');
  expect(start).toContain('useStartNotice = nil');
  expect(start).toContain('let notice = await startUse()');
  expect(start).toContain('useStartNotice = notice; return notice');
  expect(start.indexOf('useStartNotice = nil')).toBeLessThan(start.indexOf('let notice = await startUse()'));
  expect(view).toContain('Button(MobileScreenCommunity.startUseAction) { Task { await center.startUnifiedUse() } }.disabled(center.unified.busy)');
  expect(view).toContain('if let notice = center.useStartNotice, notice != center.unified.message {');
  expect(view).toContain('accessibilityIdentifier("screenCommunityUseNotice")');
  expect(view.indexOf('center.startUnifiedUse()')).toBeLessThan(view.indexOf('center.useStartNotice'));
  // Closing the sheet takes the old refusal with it.
  expect(start).toContain('func clearUseStartNotice() { useStartNotice = nil }');
  expect(view).toContain('.onDisappear { center.cancelUnifiedReview(); center.clearUseStartNotice() }');
});
