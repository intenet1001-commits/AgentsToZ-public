import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 1호 iPad (2026-11-07): the card said 「관리 기기의 등록 승인을 기다리는 중입니다.」 and 「등록 요청 조회 실패」 while the
// enrollment sheet said the request was gone. A "not a member" answer is a membership reply, not a failed lookup.
const read = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');
const core = read('native/screen-control/Sources/ScreenControlCore/CommunityPendingRegistrationPresentation.swift');
const ios = read('mobile/ios/App/ScreenCommunityDevices.swift');
const mac = read('native/screen-control/Sources/AgentsToZViewer/ViewerCommunityAccount.swift');

test('the shared decision covers only membership answers and never says waiting or failure for an unknown request', () => {
  const decision = core.split('public enum CommunityUnregisteredPresentation')[1]!;
  expect(decision).toContain('case "NOT_ENROLLED":');
  expect(decision).toContain('case "REGISTRATION_REVOKED":');
  expect(decision).toContain('default: return nil');
  const general = decision.match(/notEnrolledMessage = "([^"]+)"/)![1]!;
  expect(general).not.toContain('기다리는 중');
  expect(general).toContain('승인해 주세요');
  expect(general).toContain('등록을 요청하세요');
  expect(decision).not.toMatch(/Message = "[^"]*실패/);
});

test('the phone reads its own wait before ending locally and shows the membership answer instead of a lookup failure', () => {
  const refresh = ios.split('func refresh() async {')[1]!.split('func receive(')[0]!;
  const waiting = refresh.indexOf('let ownRequestWaiting: Bool? = unifiedRefreshSucceeded ? unified.isWaitingForApproval : nil');
  expect(waiting).toBeGreaterThan(0);
  expect(waiting).toBeLessThan(refresh.indexOf('else { unified.endLocally() }'));
  const display = refresh.indexOf('CommunityUnregisteredPresentation.display(afterLegacyError: code, ownRequestWaiting: ownRequestWaiting)');
  expect(display).toBeGreaterThan(refresh.indexOf('if preservePending { message = unified.message; return }'));
  expect(refresh).toContain('managementStatus = display.managementStatus; unified.registrationNotMember(display.approvalQueueStatus); message = display.message; return');
  expect(ios).toContain('case "NOT_ENROLLED": return CommunityUnregisteredPresentation.notEnrolledMessage');
  expect(ios).not.toContain('관리 기기의 등록 승인을 기다리는 중입니다.');
});

test('the Mac Viewer treats an unknown request outcome as unknown and replaces the failure text the same way', () => {
  const refresh = mac.split('func refresh() async -> ViewerRegistrationFeedback.Observation {')[1]!.split('func loadReview(')[0]!;
  const failure = refresh.split('unified?.pendingUnavailable()')[1]!;
  const waiting = failure.indexOf('let ownRequestWaiting: Bool? = unified.flatMap { $0.hasPendingMutation ? nil : $0.isWaitingForApproval }');
  expect(waiting).toBeGreaterThan(0);
  expect(waiting).toBeLessThan(failure.indexOf('unified?.endLocally()'));
  expect(failure).toContain('unified?.registrationNotMember(display.approvalQueueStatus)');
  expect(failure).toContain('return .failed(display.message)');
  expect(mac).toContain('case "NOT_ENROLLED": return CommunityUnregisteredPresentation.notEnrolledMessage');
  expect(mac).not.toContain('관리 기기의 승인을 확인해 주세요');
  for (const path of ['mobile/ios/App/ScreenUnifiedEnrollment.swift', 'native/screen-control/Sources/AgentsToZViewer/ViewerUnifiedEnrollment.swift']) {
    expect(read(path)).toContain('func registrationNotMember(_ status: String) { pending = []; pendingStatus = status }');
  }
});
