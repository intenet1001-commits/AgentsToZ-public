/**
 * TestFlight 3921 (iPhone 13), 「아젠투지 커뮤니티」 card on an unregistered phone: it read 「기존 요청이 없거나 만료되었음을 확인했습니다.
 * 같은 기기 키로 다시 등록 요청할 수 있습니다.」 — a background recovery result, with jargon, about a request this phone never made —
 * and then 「이 기기는 등록 전이므로 관리자 승인 요청 목록을 조회하지 않습니다.」, what the app does not do. The card now says what the
 * phone is and what to press, and the approval-queue line is only for a member or a manager.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

const app = (name: string) => readFileSync(join(import.meta.dir, '../mobile/ios/App', name), 'utf8');

test('a verified absence shows the purpose-written unregistered sentence, not the recovery result', () => {
  const refresh = app('ScreenCommunityDevices.swift').split('func refresh() async {')[1]!.split('func receive(')[0]!;
  const unregistered = refresh.split('case .unregistered:')[1]!.split('case .failure:')[0]!;
  expect(unregistered).toContain('managementStatus = "이 기기 등록 전"; message = CommunityUnregisteredPresentation.notRequestedMessage');
  expect(unregistered).not.toContain('message = unified.message');
});

test('a verified absence always replaces the sheet message: 「expired」 only when this phone had a request, in plain words', () => {
  const source = app('ScreenUnifiedEnrollment.swift');
  const absent = source.split('case .absent(let proof):')[1]!.split('return proof')[0]!;
  // Always assigned — otherwise 「관리 기기의 승인을 기다리는 중입니다…」 or an earlier failure stays on the sheet while the card says
  // there is no request (review of TestFlight 3921 fix).
  expect(absent).toContain('message = hadRequest ? "보낸 등록 요청이 만료됐습니다. 사용할 기능을 골라 다시 등록을 요청하세요." : CommunityUnregisteredPresentation.notRequestedMessage');
  expect(absent).not.toContain('if original != nil { message =');
  expect(source).not.toContain('같은 기기 키로');
});

test('both paths where this phone sent a request say so to the lookup; the never-requested path does not', () => {
  const source = app('ScreenUnifiedEnrollment.swift');
  // recover(): the journaled in-flight prepare.
  expect(source).toContain('try await lookupRegistration(plan: plan, host: host, transport: transport, original: journal, hadRequest: true, observation: observation, duringOwnRequest: duringOwnRequest); return');
  // refreshStored: the stored prepared request came back REQUEST_EXPIRED — the common expiry path.
  const expired = source.split('catch ScreenCommunityError.service("REQUEST_EXPIRED") {')[1]!.split('}')[0]!;
  expect(expired).toContain('verifiedAbsence = try await lookupRegistration(plan: plan, host: host, transport: transport, hadRequest: true, observation: observation, duringOwnRequest: duringOwnRequest)');
  // A plan that was never requested: no `hadRequest`, so it reads the not-requested sentence.
  expect(source).toContain('} else { verifiedAbsence = try await lookupRegistration(plan: plan, host: host, transport: transport, observation: observation, duringOwnRequest: duringOwnRequest) }');
});

test('the approval-queue status is drawn only for a member or a manager', () => {
  const controls = app('ScreenCommunityDevices.swift').split('struct ScreenCommunityControls: View {')[1]!;
  expect(controls).toContain('if center.registered || center.administrator { Text(center.unified.pendingStatus).font(.caption).foregroundStyle(.secondary) }');
  expect(controls).not.toMatch(/^\s*Text\(center\.unified\.pendingStatus\)/m);
});
