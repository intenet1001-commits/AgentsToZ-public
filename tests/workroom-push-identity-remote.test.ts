/**
 * journey ④ `push.identity` on the wire: one read-only workspace action with no fields, a three-key answer, a Mac-level
 * grant (at least one granted project), refused through a community device, answered like an older Mac without the reader,
 * and a background read whose refusal the page handles itself. No DTO gains a key; the protocol version is unchanged.
 */
import {expect, test} from 'bun:test';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {normalizeMobileWorkspaceRequest, normalizeMobileWorkspaceResult, workspaceScope, type MobileWorkspaceRequest} from '../src/mobileWorkspaceProtocol';
import {isBackgroundTerminalRequest, readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {olderHostRefused} from '../src/remoteOlderHostRefusal';
import {WORKROOM_PUSH_IDENTITY_ACTION} from '../src/workroomPushTap';
import {MOBILE_EXTERNAL_SESSION_VIEWER_ACTION} from '../src/mobileExternalSessions';
import {WORKROOM_STATS_ACTION} from '../src/workroomStats';

const MAC = 'a'.repeat(64);
const ask: MobileWorkspaceRequest = {operation: 'workspace', targetId: 'control_1234', requestId: 'request_push_1', workspace: {action: WORKROOM_PUSH_IDENTITY_ACTION}};

test('the request is exactly the action: any other workspace key is refused', () => {
  expect(normalizeMobileWorkspaceRequest(structuredClone(ask))).toEqual(ask);
  for (const extra of [{sessionId: 'term_12345678'}, {query: ''}, {focusRequestId: 'focus_12345678'}, {set: true}, {mac: MAC}]) {
    expect(() => normalizeMobileWorkspaceRequest({...ask, workspace: {...ask.workspace, ...extra}})).toThrow('모바일 작업 요청 형식이 올바르지 않습니다.');
  }
  expect(() => normalizeMobileWorkspaceRequest({...ask, extra: 1})).toThrow('모바일 작업 요청 형식이 올바르지 않습니다.');
});

test('the answer is exactly {kind, action, screenFingerprint}: a 64-hex value or null', () => {
  expect(normalizeMobileWorkspaceResult({kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: MAC}))
    .toEqual({kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: MAC});
  expect(normalizeMobileWorkspaceResult({kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: null}))
    .toEqual({kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: null});
  for (const bad of [
    {kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION},
    {kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: MAC.toUpperCase()},
    {kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: MAC.slice(1)},
    {kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: ''},
    {kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: 7},
    {kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: undefined},
  ]) expect(() => normalizeMobileWorkspaceResult(bad)).toThrow('Mac 알림 확인 응답 형식 오류');
  // An extra key is refused (the allowlist names it, or the exact count does).
  expect(() => normalizeMobileWorkspaceResult({kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: MAC, stats: {}})).toThrow();
  expect(() => normalizeMobileWorkspaceResult({kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: MAC, mac: MAC})).toThrow();
  // `screenFingerprint` on any other action stays refused.
  expect(() => normalizeMobileWorkspaceResult({kind: 'workspace', action: WORKROOM_STATS_ACTION, screenFingerprint: MAC})).toThrow('Viewer 기기 응답 형식 오류');
  expect(() => normalizeMobileWorkspaceResult({kind: 'workspace', action: 'memory.status', screenFingerprint: null})).toThrow('Viewer 기기 응답 형식 오류');
  // …and the viewer's own answer is unchanged.
  expect(normalizeMobileWorkspaceResult({kind: 'workspace', action: MOBILE_EXTERNAL_SESSION_VIEWER_ACTION, screenFingerprint: MAC}).screenFingerprint).toBe(MAC);
});

test('a page-owned background read whose refusal the page handles, with no project scope', () => {
  expect(isBackgroundTerminalRequest(ask)).toBe(true);
  expect(readOnlyTerminalProbe(ask)).toBe(true);
  expect(workspaceScope(WORKROOM_PUSH_IDENTITY_ACTION)).toBeNull();
});

function gateway(over: {pushIdentity?: () => Promise<string | null>; live?: () => boolean; targetIds?: string[]} = {}) {
  const calls = {forward: 0, identity: 0};
  return {calls, gateway: createMobileWorkspaceGateway({
    terminal: async () => ({sessions: []}), active: () => true,
    resolve: async () => [{controlId: 'control_1234', runtimeTargetId: 'runtime_1234'}],
    consent: async () => ({targetIds: new Set(over.targetIds ?? ['runtime_1234']), workspaceScopes: [], isActive: over.live ?? (() => true), requestOwner: 'device_1234'}),
    perform: async () => { throw new Error('perform must not run'); },
    opsRuntimeTargetId: () => 'runtime_1234',
    forward: async () => { calls.forward++; throw new Error('forward must not run'); },
    ...(over.pushIdentity ? {pushIdentity: async () => { calls.identity++; return over.pushIdentity!(); }} : {}),
  })};
}

test('the Mac answers its identity, or null, for a phone holding a project', async () => {
  const {gateway: ok, calls} = gateway({pushIdentity: async () => MAC});
  expect(await ok(structuredClone(ask), [], 'owner')).toEqual({kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: MAC});
  expect(calls.identity).toBe(1);
  const {gateway: none} = gateway({pushIdentity: async () => null});
  expect(await none(structuredClone(ask), [], 'owner')).toEqual({kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: null});
  // Mac-level: the project it is asked through is only a channel, so another granted project serves too.
  const {gateway: other} = gateway({pushIdentity: async () => MAC, targetIds: ['runtime_other']});
  expect(await other(structuredClone(ask), [], 'owner')).toEqual({kind: 'workspace', action: WORKROOM_PUSH_IDENTITY_ACTION, screenFingerprint: MAC});
});

test('consent with at least one granted project is required, and it is checked again after the read', async () => {
  const {gateway: none, calls} = gateway({pushIdentity: async () => MAC, targetIds: []});
  await expect(none(structuredClone(ask), [], 'owner')).rejects.toThrow('프로젝트 범위를 허용하세요');
  expect(calls.identity).toBe(0);
  const noConsent = createMobileWorkspaceGateway({
    terminal: async () => ({sessions: []}), active: () => true, resolve: async () => [{controlId: 'control_1234', runtimeTargetId: 'runtime_1234'}],
    consent: async () => null as never, perform: async () => { throw new Error('perform must not run'); }, pushIdentity: async () => MAC,
  });
  await expect(noConsent(structuredClone(ask), [], 'owner')).rejects.toThrow('프로젝트 범위를 허용하세요');
  let live = true;
  const {gateway: revoked} = gateway({live: () => live, pushIdentity: async () => { live = false; return MAC; }});
  await expect(revoked(structuredClone(ask), [], 'owner')).rejects.toThrow('권한이 변경');
});

test('a Mac without the reader refuses it like an older Mac', async () => {
  const {gateway: old} = gateway();
  const error = await old(structuredClone(ask), [], 'owner').then(() => null, (e: unknown) => e);
  expect((error as Error).message).toBe('지원하지 않는 모바일 작업입니다.');
  expect(olderHostRefused(error)).toBe(true);
  // An older Mac's request check refuses the unknown action with its own fixed sentence, which is recognised too.
  expect(olderHostRefused(new Error('모바일 작업 요청 형식이 올바르지 않습니다.'))).toBe(true);
});

test('through a community device it is refused here and never forwarded', async () => {
  const {gateway: community, calls} = gateway({pushIdentity: async () => MAC});
  await expect(community(structuredClone(ask), [], 'owner', () => true, 'device_other_1234'))
    .rejects.toThrow('워크룸 알림의 Mac 확인은 이 휴대폰이 직접 연결한 Mac에서만 합니다.');
  expect(calls.forward).toBe(0);
  expect(calls.identity).toBe(0);
});
