/**
 * C7: the scope a Screen-registered device holds, as the Mac dialog edits it. Pure contract — the args the dialog sends (and
 * Touch ID signs), what counts as widening, the default taken from the SAS approval screen, the strict status reader and the
 * Mac notice's words.
 */
import { describe, expect, test } from 'bun:test';
import { MOBILE_WORKSPACE_SCOPES } from '../src/mobileWorkspaceProtocol';
import { parseInternetApprovalPreset } from '../src/internetApprovalPreset';
import { ALL_WORKROOM_TARGETS } from '../src/workroomApprovalScope';
import {
  SCREEN_WORKROOM_PATHS,
  SCREEN_WORKROOM_SCOPE_ARGS_MAX_BYTES,
  SCREEN_WORKROOM_SCOPE_FEATURES,
  normalizeScreenWorkroomStatus,
  parseScreenWorkroomScopeArgs,
  screenWorkroomDraftFor,
  screenWorkroomHeldNotice,
  screenWorkroomOpenedNotice,
  screenWorkroomScopeArgs,
  screenWorkroomScopeWidens,
  serializeScreenWorkroomScopeArgs,
  type ScreenWorkroomScopeArgs,
} from '../src/screenWorkroomScope';

const SESSION = '6f1c2b8e-3a4d-4e5f-9a6b-7c8d9e0f1a2b';
const args = (patch: Partial<ScreenWorkroomScopeArgs> = {}): ScreenWorkroomScopeArgs => ({
  sessionId: SESSION, expectedRevision: null, enabled: true, targetIds: ['project-a'], workspaceScopes: ['tester.read'], ...patch,
});

describe('scope args (what the dialog sends and Touch ID signs)', () => {
  test('round-trips the exact keys and refuses anything else', () => {
    const text = serializeScreenWorkroomScopeArgs(args());
    expect(text).toBe(`{"sessionId":"${SESSION}","expectedRevision":null,"enabled":true,"targetIds":["project-a"],"workspaceScopes":["tester.read"]}`);
    expect(parseScreenWorkroomScopeArgs(text)).toEqual(args());
    expect(parseScreenWorkroomScopeArgs(serializeScreenWorkroomScopeArgs(args({ enabled: false, targetIds: [], workspaceScopes: [], expectedRevision: 3 }))))
      .toEqual(args({ enabled: false, targetIds: [], workspaceScopes: [], expectedRevision: 3 }));
    const bad = (value: unknown) => expect(() => parseScreenWorkroomScopeArgs(typeof value === 'string' ? value : JSON.stringify(value))).toThrow();
    bad({ ...args(), extra: true });
    bad({ ...args(), historyScopes: ['history.read'] });
    bad({ sessionId: SESSION, enabled: true, targetIds: ['a'], workspaceScopes: [] });
    bad(args({ sessionId: 'not-a-session' }));
    bad(args({ expectedRevision: 0 }));
    bad(args({ expectedRevision: 1.5 }));
    bad(args({ targetIds: [] }));
    bad(args({ targetIds: ['a', 'a'] }));
    bad(args({ targetIds: [''] }));
    bad(args({ targetIds: Array.from({ length: 257 }, (_, i) => `p${i}`) }));
    bad(args({ enabled: false }));
    bad(args({ enabled: false, targetIds: [], workspaceScopes: ['tester.read'] }));
    bad(args({ workspaceScopes: ['tester.read', 'tester.read'] }));
    for (const consent of ['files.read', 'automation.manage', 'external-sessions.read', 'voice.remote-ops', 'nope']) {
      bad(args({ workspaceScopes: [consent as never] }));
    }
    bad('[]');
    bad('not json');
    bad(JSON.stringify({ ...args(), targetIds: ['x'.repeat(5000)] }));
  });

  test('builds the args from a dialog choice: one project, every listed project, or off', () => {
    const options = [{ value: ALL_WORKROOM_TARGETS, label: '전체' }, { value: 'target:a', label: 'A' }, { value: 'target:b', label: 'B' }];
    expect(screenWorkroomScopeArgs(SESSION, 4, { scope: 'target:b', workspaceScopes: ['voice.use'] }, options))
      .toEqual({ sessionId: SESSION, expectedRevision: 4, enabled: true, targetIds: ['b'], workspaceScopes: ['voice.use'] });
    expect(screenWorkroomScopeArgs(SESSION, null, { scope: ALL_WORKROOM_TARGETS, workspaceScopes: [] }, options).targetIds).toEqual(['a', 'b']);
    expect(screenWorkroomScopeArgs(SESSION, 4, null, options)).toEqual({ sessionId: SESSION, expectedRevision: 4, enabled: false, targetIds: [], workspaceScopes: [] });
    expect(() => screenWorkroomScopeArgs(SESSION, 4, { scope: '', workspaceScopes: [] }, options)).toThrow('허용할 프로젝트');
    expect(() => screenWorkroomScopeArgs(SESSION, 4, { scope: 'root:r1', workspaceScopes: [] }, [...options, { value: 'root:r1', label: 'R' }])).toThrow('허용할 프로젝트');
  });

  test('args that would not fit the 4 KiB management request ask for one project instead', () => {
    const many = [{ value: ALL_WORKROOM_TARGETS, label: '전체' }, ...Array.from({ length: 120 }, (_, i) => ({ value: `target:project-${'x'.repeat(24)}-${i}`, label: `P${i}` }))];
    expect(() => screenWorkroomScopeArgs(SESSION, 4, { scope: ALL_WORKROOM_TARGETS, workspaceScopes: [] }, many)).toThrow('프로젝트를 하나');
    expect(SCREEN_WORKROOM_SCOPE_ARGS_MAX_BYTES).toBeLessThanOrEqual(3_000);
    const args = screenWorkroomScopeArgs(SESSION, 4, { scope: many[1]!.value, workspaceScopes: [...SCREEN_WORKROOM_SCOPE_FEATURES] }, many);
    // Escaped inside the request body with the proof fields, the largest accepted args still fit 4 KiB.
    const body = JSON.stringify({ argsJson: 'a"'.repeat(SCREEN_WORKROOM_SCOPE_ARGS_MAX_BYTES / 4) + 'x'.repeat(SCREEN_WORKROOM_SCOPE_ARGS_MAX_BYTES / 2), issuedAt: 1_700_000_000_000, nonce: '0'.repeat(32), proof: '0'.repeat(64) });
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(4096);
    expect(parseScreenWorkroomScopeArgs(serializeScreenWorkroomScopeArgs(args))).toEqual(args);
  });
});

describe('widening (needs Touch ID) and narrowing (does not)', () => {
  const current = { targetIds: ['a', 'b'], workspaceScopes: ['tester.read', 'voice.use'] as const };
  test('from nothing, any scope widens; turning off never does', () => {
    expect(screenWorkroomScopeWidens(null, args())).toBe(true);
    expect(screenWorkroomScopeWidens(null, args({ workspaceScopes: [] }))).toBe(true);
    expect(screenWorkroomScopeWidens(null, args({ enabled: false, targetIds: [], workspaceScopes: [] }))).toBe(false);
    expect(screenWorkroomScopeWidens(current, args({ enabled: false, targetIds: [], workspaceScopes: [] }))).toBe(false);
  });
  test('a subset narrows; another project or another feature widens', () => {
    expect(screenWorkroomScopeWidens(current, args({ targetIds: ['a', 'b'], workspaceScopes: ['tester.read', 'voice.use'] }))).toBe(false);
    expect(screenWorkroomScopeWidens(current, args({ targetIds: ['b'], workspaceScopes: [] }))).toBe(false);
    expect(screenWorkroomScopeWidens(current, args({ targetIds: ['a', 'c'], workspaceScopes: [] }))).toBe(true);
    expect(screenWorkroomScopeWidens(current, args({ targetIds: ['a'], workspaceScopes: ['tester.run'] }))).toBe(true);
  });
});

describe('the features a Screen-registered device can be given here', () => {
  test('are the ones the SAS approval card remembers — never the per-project consents', () => {
    for (const consent of ['files.read', 'automation.manage', 'external-sessions.read', 'voice.remote-ops']) {
      expect(SCREEN_WORKROOM_SCOPE_FEATURES).not.toContain(consent as never);
    }
    const remembered = parseInternetApprovalPreset(JSON.stringify({ workroom: true, scope: 'target:a', workspaceScopes: [...MOBILE_WORKSPACE_SCOPES], historyScopes: [], task: false }));
    expect([...SCREEN_WORKROOM_SCOPE_FEATURES].sort()).toEqual([...remembered!.workspaceScopes].sort());
  });

  test('the default is the SAS approval screen’s: the remembered approval, else nothing ticked', () => {
    const options = [{ value: ALL_WORKROOM_TARGETS, label: '전체' }, { value: 'target:a', label: 'A' }];
    const preset = parseInternetApprovalPreset(JSON.stringify({ workroom: true, scope: 'target:a', workspaceScopes: ['tester.read', 'voice.use'], historyScopes: ['history.read'], task: false }));
    expect(screenWorkroomDraftFor(null, preset, options)).toEqual({ scope: 'target:a', workspaceScopes: ['tester.read', 'voice.use'] });
    expect(screenWorkroomDraftFor(null, null, options)).toEqual({ scope: '', workspaceScopes: [] });
    const gone = parseInternetApprovalPreset(JSON.stringify({ workroom: true, scope: 'target:zz', workspaceScopes: ['tester.read'], historyScopes: [], task: false }));
    expect(screenWorkroomDraftFor(null, gone, options)).toEqual({ scope: '', workspaceScopes: ['tester.read'] });
    // A device with a scope starts from its own scope, not the preset.
    expect(screenWorkroomDraftFor({ targetIds: ['a'], workspaceScopes: ['memory.save'], revision: 2 }, preset, options)).toEqual({ scope: 'target:a', workspaceScopes: ['memory.save'] });
    expect(screenWorkroomDraftFor({ targetIds: ['a'], workspaceScopes: [], revision: 2 }, preset, [...options, { value: 'target:b', label: 'B' }]).scope).toBe('target:a');
    expect(screenWorkroomDraftFor({ targetIds: ['a', 'b'], workspaceScopes: [], revision: 2 }, preset, [...options.slice(0, 1), { value: 'target:a', label: 'A' }, { value: 'target:b', label: 'B' }]).scope).toBe(ALL_WORKROOM_TARGETS);
    expect(screenWorkroomDraftFor({ targetIds: ['a', 'b'], workspaceScopes: [], revision: 2 }, preset, [...options, { value: 'target:b', label: 'B' }, { value: 'target:c', label: 'C' }]).scope).toBe('');
  });
});

describe('the dialog’s status reader', () => {
  const row = { sessionId: SESSION, name: '아이폰 13 Pro Max', startedAt: '2026-12-07T01:02:03.000Z', gate: 'open', grantRevision: 2, scope: { targetIds: ['a'], workspaceScopes: ['tester.read'], revision: 2 } };
  test('accepts exactly the status route’s shape', () => {
    const status = normalizeScreenWorkroomStatus({ success: true, screenWorkroom: { supported: true, running: true, sessions: [row, { ...row, sessionId: SESSION.replace('6f', '7f'), gate: 'paused', grantRevision: null, scope: null }] } });
    expect(status.sessions).toHaveLength(2);
    expect(status.sessions[1]!.scope).toBeNull();
    expect(normalizeScreenWorkroomStatus({ success: true, screenWorkroom: { supported: false, running: false, sessions: [] } }).supported).toBe(false);
  });
  test('refuses unknown keys, gates and malformed rows', () => {
    const refuse = (value: unknown) => expect(() => normalizeScreenWorkroomStatus(value)).toThrow();
    refuse({ success: true, screenWorkroom: { supported: true, running: true, sessions: [], extra: 1 } });
    refuse({ success: true, screenWorkroom: { supported: true, running: true, sessions: [{ ...row, deviceFp: 'ab' }] } });
    refuse({ success: true, screenWorkroom: { supported: true, running: true, sessions: [{ ...row, gate: 'wide-open' }] } });
    refuse({ success: true, screenWorkroom: { supported: true, running: true, sessions: [{ ...row, startedAt: 'yesterday' }] } });
    refuse({ success: true, screenWorkroom: { supported: true, running: true, sessions: [{ ...row, scope: { ...row.scope, extra: 1 } }] } });
    refuse({ success: false, screenWorkroom: { supported: true, running: true, sessions: [] } });
    refuse({ screenWorkroom: { supported: true, running: true, sessions: [] } });
  });
  test('the paths are the four Mac-local management routes (the fourth: the SAS default mirror, decisions 2 and 3)', () => {
    expect(Object.values(SCREEN_WORKROOM_PATHS)).toEqual([
      '/api/remote-control/screen-workroom/status',
      '/api/remote-control/screen-workroom/disconnect',
      '/api/remote-control/screen-workroom/scope',
      '/api/remote-control/screen-workroom/default-scope',
    ]);
  });
});

describe('the Mac notice when a Screen-registered session opens', () => {
  test('names the device with the right particle, sanitized, and says where to end it', () => {
    expect(screenWorkroomOpenedNotice('아이폰 13 Pro Max')).toEqual({
      title: 'AgentsToZ 워크룸',
      body: '아이폰 13 Pro Max가 화면 제어 등록으로 워크룸에 연결했습니다. 「QR 원격제어 · 이 Mac」에서 끊을 수 있습니다.',
    });
    expect(screenWorkroomOpenedNotice('회사 아이폰').body.startsWith('회사 아이폰이 화면 제어 등록으로')).toBe(true);
    expect(screenWorkroomOpenedNotice('iPhone 13').body.startsWith('iPhone 13이 ')).toBe(true);
    expect(screenWorkroomOpenedNotice('iPad 4').body.startsWith('iPad 4가 ')).toBe(true);
    expect(screenWorkroomOpenedNotice('').body.startsWith('등록된 기기가 ')).toBe(true);
    expect(screenWorkroomOpenedNotice('a\u0000b‮ c\n d').body.startsWith('a b c d가 ')).toBe(true);
    expect(Array.from(screenWorkroomOpenedNotice('가'.repeat(100)).body.split('가 화면')[0]!).length).toBeLessThanOrEqual(40);
  });

  test('a continued session (re-authenticated, or from another network) and the held-back count have their own words', () => {
    expect(screenWorkroomOpenedNotice('아이폰 13 Pro Max', 'opened')).toEqual(screenWorkroomOpenedNotice('아이폰 13 Pro Max'));
    expect(screenWorkroomOpenedNotice('회사 아이폰', 'rebind')).toEqual({
      title: 'AgentsToZ 워크룸',
      body: '회사 아이폰이 다시 인증해 워크룸 연결을 이어 열었습니다. 「QR 원격제어 · 이 Mac」에서 끊을 수 있습니다.',
    });
    expect(screenWorkroomOpenedNotice('iPad 4', 'resume-elsewhere')).toEqual({
      title: 'AgentsToZ 워크룸',
      body: 'iPad 4가 다른 네트워크에서 워크룸 연결을 이어 열었습니다. 「QR 원격제어 · 이 Mac」에서 끊을 수 있습니다.',
    });
    expect(screenWorkroomOpenedNotice('', 'rebind').body.startsWith('등록된 기기가 ')).toBe(true);
    expect(screenWorkroomHeldNotice(3)).toEqual({
      title: 'AgentsToZ 워크룸',
      body: '워크룸 연결 알림이 많아 3건을 모아 알립니다. 「QR 원격제어 · 이 Mac」에서 연결된 기기를 확인하고 끊을 수 있습니다.',
    });
  });
});
