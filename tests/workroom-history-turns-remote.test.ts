/**
 * M5-3: the phone's `history.turns.v1` — design §10.1 ①–⑥. Real SQLite journal and service in a temp folder, the boot's
 * memory a real WorkroomPhoneTurnsRecorder fed by hand, the real Mac host and the real mobile workspace normalizers on both
 * sides. No CLI, app, phone or network.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, realpathSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WorkroomConversationJournal } from '../src/workroomConversationJournal';
import { WorkroomConversationService } from '../src/workroomConversationService';
import { workroomSessionContext } from '../src/workroomConversationIdentity';
import { WorkroomPhoneTurnsRecorder } from '../src/workroomPhoneTurnsRecorder';
import { normalizeMobileWorkspaceRequest, normalizeMobileWorkspaceResult, type MobileWorkspaceRequest, type MobileWorkspaceResult } from '../src/mobileWorkspaceProtocol';
import { createMobileWorkspaceGateway } from '../src/mobileWorkspaceGateway';
import {
  REMOTE_HISTORY_ACTIONS, REMOTE_HISTORY_RECENT_LIMIT, REMOTE_HISTORY_RECENT_ROW_KEYS, REMOTE_HISTORY_RESULT_BYTES, REMOTE_HISTORY_TURNS_ACTION,
  normalizeRemoteHistoryRequest, normalizeRemoteHistoryResult, remoteHistoryScopeFor,
} from '../src/workroomHistoryRemoteProtocol';
import { WORKROOM_HISTORY_TURNS_CURSOR, workroomHistoryTurnsBytes } from '../src/workroomHistoryTurnsProtocol';
import { createRemoteWorkroomHistoryHost, type RemoteHistoryAccess } from '../src/workroomHistoryRemoteHost';
import { listRemoteRecentHistory, readRemoteHistoryTurns } from '../src/remoteWorkroomHistoryClient';
import { olderHostRefused, REMOTE_OLDER_HOST_MESSAGES } from '../src/remoteOlderHostRefusal';
import { workroomEffortUnsupported } from '../src/workroomEffortView';
import { isBackgroundTerminalRequest, readOnlyTerminalProbe } from '../src/remoteControlRelayController';
import { workroomReplyWireBytes } from '../src/workroomLastReplyProtocol';
import { AI_TERMINAL_REQUEST_INVALID_CODE } from '../src/aiTerminalProtocol';
import { normalizeRemoteHistoryRequestV1 } from './fixtures/workroom-history-remote-request-v1';
import type { WorkroomSessionContext } from '../src/workroomConversationHost';
import type { AiTerminalAgent } from '../src/aiTerminalProtocol';

const TARGET = 'project-target-001', OTHER = 'project-target-002', HIDDEN = 'project-target-003';
const CONTROL = 'control_' + 'T'.repeat(36), CONTROL_OTHER = 'control_' + 'O'.repeat(36);
const OLD_MAC_REFUSAL = '모바일 작업 요청 형식이 올바르지 않습니다.';
const directories: string[] = [];
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const c of closers.splice(0).reverse()) { try { await c(); } catch { /* closed */ } } for (const d of directories.splice(0)) rmSync(d, { recursive: true, force: true }); });

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workroom-turns-remote-'))); directories.push(root);
  const cwd = join(root, 'project'); mkdirSync(cwd);
  const env = { HOME: root, CLAUDE_CONFIG_DIR: join(root, '.claude'), CODEX_HOME: join(root, '.codex') };
  let clock = Date.parse('2026-12-04T05:00:00.000Z');
  const now = () => new Date(clock).toISOString();
  const journal = new WorkroomConversationJournal(root, now, 'boot-aaaa-0001', { build: '700', pid: 4_000_000, alive: () => false, osBootedAt: () => clock - 86_400_000 });
  closers.push(() => journal.close());
  const recorder = new WorkroomPhoneTurnsRecorder();
  const service = new WorkroomConversationService({ appDataDir: root, journal, platform: 'darwin', contexts: () => [], tickMs: 0, now: () => clock,
    prepare: async () => { throw new Error('unused'); }, launch: async () => { throw new Error('unused'); },
    historyTurns: { memory: async sessionId => recorder.history(sessionId) } });
  closers.push(() => service.shutdown());
  const host = createRemoteWorkroomHistoryHost(service);
  const context = (agent: AiTerminalAgent = 'claude', targetId = TARGET, extra: Partial<WorkroomSessionContext> = {}): WorkroomSessionContext => {
    const summary = { id: randomUUID(), targetId, agent, state: 'running' as const, createdAt: now(), exitCode: null, cols: 100, rows: 30, accountId: 'host-default' };
    return { ...workroomSessionContext(summary, cwd, env, false, agent === 'claude' ? summary.id : undefined), ...extra };
  };
  const turns = (sessionId: string, n: number, answer = (i: number) => `답 ${i}`) => {
    for (let i = 1; i <= n; i++) {
      const at = clock; clock += 1000;
      recorder.request(sessionId, `요청 ${i}\n둘째 줄`, at);
      recorder.observe({ sessionId, state: 'working', since: at + 10, turn: i, exact: true } as any);
      clock += 5000;
      recorder.observe({ sessionId, state: 'turn-finished', since: clock, turn: i, exact: true } as any);
      recorder.answer(sessionId, i, answer(i));
      clock += 1000;
    }
  };
  /** A conversation that ran and ended, with n turns. */
  const ended = (n: number, agent: AiTerminalAgent = 'claude', targetId = TARGET, extra: Partial<WorkroomSessionContext> = {}) => {
    const c = context(agent, targetId, extra), record = journal.started(c);
    turns(c.summary.id, n);
    journal.observe({ ...c, summary: { ...c.summary, state: 'exited' }, exitedAt: now() }, null);
    clock += 60_000;
    return { context: c, id: record.id };
  };
  return { root, journal, recorder, service, host, context, turns, ended, now, advance: (ms: number) => { clock += ms; } };
}
const access = (o: Partial<RemoteHistoryAccess> = {}): RemoteHistoryAccess => ({ canResume: true, accountSelect: false, allowed: () => true,
  targets: new Set([TARGET, OTHER]), controlIds: new Map([[TARGET, CONTROL], [OTHER, CONTROL_OTHER]]), ...o });
const ask = (f: ReturnType<typeof fixture>, history: Record<string, unknown> = {}, target = TARGET, a: RemoteHistoryAccess = access()) =>
  f.host({ action: REMOTE_HISTORY_TURNS_ACTION, history }, target, 'device:h:c', a);
const envelope = (history: unknown, action = REMOTE_HISTORY_TURNS_ACTION) => ({ operation: 'workspace' as const, requestId: 'request-' + randomUUID(), targetId: CONTROL, workspace: { action, history } as any });
/** The phone's transport, through both real normalisers, to the real host (the gateway's control id → runtime target). */
const transportFor = (f: ReturnType<typeof fixture>, a: RemoteHistoryAccess = access(), sent: string[] = []) => async (request: MobileWorkspaceRequest): Promise<MobileWorkspaceResult> => {
  normalizeMobileWorkspaceRequest(request);
  const { action, history } = request.workspace as { action: string; history: unknown };
  sent.push(`${action}:${request.targetId}:${JSON.stringify(history)}`);
  const target = request.targetId === CONTROL ? TARGET : request.targetId === CONTROL_OTHER ? OTHER : 'unknown';
  return normalizeMobileWorkspaceResult({ kind: 'workspace', action: action as any, history: await f.host({ action, history }, target, 'device:h:c', a) });
};

describe('① the request: three modes, a numeric cursor, never a session id in it', () => {
  test('{}, {conversationId, before?} and {sessionId, before?}; nothing else', () => {
    const id = randomUUID();
    expect(REMOTE_HISTORY_ACTIONS).toContain('history.turns.v1');
    expect(remoteHistoryScopeFor(REMOTE_HISTORY_TURNS_ACTION)).toBe('history.read');
    const ok = (history: object) => normalizeMobileWorkspaceRequest(envelope(history)).workspace.history;
    expect(ok({})).toEqual({});
    expect(ok({ conversationId: id })).toEqual({ conversationId: id });
    expect(ok({ conversationId: id, before: 't0001-000004' })).toEqual({ conversationId: id, before: 't0001-000004' });
    expect(ok({ sessionId: id, before: 't0000-000002' })).toEqual({ sessionId: id, before: 't0000-000002' });
    for (const bad of [{ before: 't0001-000004' }, { conversationId: id, sessionId: id }, { conversationId: id, before: randomUUID() }, { conversationId: id, before: 't1-4' },
      { conversationId: '../etc/passwd' }, { sessionId: 'short' }, { conversationId: id, expectedRevision: 1 }, { detail: true }, { conversationId: id, before: 4 }]) {
      expect(() => normalizeRemoteHistoryRequest(REMOTE_HISTORY_TURNS_ACTION, bad)).toThrow('대화 기록 요청 형식이 올바르지 않습니다.');
      expect(() => normalizeMobileWorkspaceRequest(envelope(bad))).toThrow(OLD_MAC_REFUSAL);
    }
  });
  test('the cursor the Mac hands back is two numbers: no session or conversation id rides it', async () => {
    const f = fixture(), c = f.ended(34);
    const page = (await ask(f, { conversationId: c.id })).turns!;
    expect(page.kind).toBe('turns');
    if (page.kind !== 'turns') return;
    expect(page.nextBefore).toMatch(WORKROOM_HISTORY_TURNS_CURSOR);
    expect(page.nextBefore!.includes(c.context.summary.id) || page.nextBefore!.includes(c.id)).toBe(false);
  });
});

describe('② the result: exact keys, ranges, order, 7,000 B, and pages that add up', () => {
  test('a long conversation comes in pages: newest answer up to 2,400 B, the rest 480 B, every turn exactly once', async () => {
    const f = fixture(), c = f.ended(34, 'claude', TARGET, {}), answer = (i: number) => `답 ${i} ` + '가'.repeat(1200);
    // Rewrite the answers long (the recorder keeps the last answer per revision).
    for (let i = 1; i <= 34; i++) f.recorder.answer(c.context.summary.id, i, answer(i));
    const seen: string[] = [];
    let before: string | undefined, pages = 0;
    do {
      const result = await ask(f, { conversationId: c.id, ...(before ? { before } : {}) });
      expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThanOrEqual(REMOTE_HISTORY_RESULT_BYTES);
      expect(normalizeMobileWorkspaceResult({ kind: 'workspace', action: REMOTE_HISTORY_TURNS_ACTION, history: result }).history).toEqual(result);
      const page = result.turns!;
      if (page.kind !== 'turns') throw new Error('expected turns');
      expect(Object.keys(page).sort()).toEqual(['answers', 'conversationId', 'kind', 'nextBefore', 'revision', 'segments']);
      const all = page.segments.flatMap(s => s.turns);
      const newest = pages === 0 ? all.at(-1) : undefined;
      if (newest) expect(workroomReplyWireBytes(newest.answer!)).toBeGreaterThan(2000);
      for (const t of all) {
        // The boot's memory keeps the newest answers only (WORKROOM_PHONE_TURNS_ANSWERS); an older turn may have none.
        if (t.answer === null) continue;
        expect(workroomReplyWireBytes(t.answer)).toBeLessThanOrEqual(t === newest ? 2400 : 480);
        if (t !== newest) expect(t.answerTruncated).toBe(true);
        expect(t.endedAt! >= t.startedAt).toBe(true);
      }
      seen.unshift(...all.map(t => t.request!));
      before = page.nextBefore ?? undefined;
      pages++;
    } while (before && pages < 20);
    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(Array.from({ length: 34 }, (_, i) => `요청 ${i + 1}`));
  });
  test('malformed answers are refused whole', () => {
    const turns = { kind: 'turns', conversationId: randomUUID(), revision: 1, answers: true, nextBefore: null,
      segments: [{ startedAt: 1000, endedAt: 2000, source: 'recorded', missing: null, earlier: 0, turns: [{ index: 1, request: '요청', startedAt: 1000, endedAt: 1500, endExact: true, outcome: 'finished', files: null, answer: '답', answerTruncated: false }] }] };
    expect(normalizeRemoteHistoryResult(REMOTE_HISTORY_TURNS_ACTION, { turns }).turns).toEqual(turns as any);
    const row = { id: randomUUID(), project: CONTROL, title: '대화', agent: 'claude', state: 'ended', resumable: true, updatedAt: new Date().toISOString(), revision: 2 };
    expect(normalizeRemoteHistoryResult(REMOTE_HISTORY_TURNS_ACTION, { turns: { kind: 'recent', rows: [row] } }).turns).toEqual({ kind: 'recent', rows: [row] } as any);
    for (const bad of [
      { turns, records: [] }, { turns: { ...turns, sessionId: randomUUID() } }, { turns: { ...turns, segments: [{ ...turns.segments[0], startedAt: 3000 }] } },
      { turns: { ...turns, segments: [{ ...turns.segments[0], turns: [{ ...turns.segments[0]!.turns[0], runtime: null }] }] } },
      { turns: { ...turns, segments: [{ ...turns.segments[0], turns: [{ ...turns.segments[0]!.turns[0], answer: '가'.repeat(900) }] }] } },
      { turns: { ...turns, nextBefore: randomUUID() } },
      { turns: { kind: 'recent', rows: [{ ...row, state: 'running' }] } }, { turns: { kind: 'recent', rows: [{ ...row, targetId: TARGET }] } },
      { turns: { kind: 'recent', rows: [row, row] } }, { turns: { kind: 'recent', rows: Array.from({ length: REMOTE_HISTORY_RECENT_LIMIT + 1 }, () => ({ ...row, id: randomUUID() })) } },
      { turns: { kind: 'recent', rows: [{ ...row, title: '가'.repeat(97) }] } }, {},
    ]) expect(() => normalizeRemoteHistoryResult(REMOTE_HISTORY_TURNS_ACTION, bad)).toThrow('대화 기록 응답을 확인하세요.');
  });
  test('recent: ended conversations of every project this phone may use, named by its own control ids', async () => {
    const f = fixture();
    const mine = f.ended(2), theirs = f.ended(1, 'codex', OTHER), hidden = f.ended(1, 'claude', HIDDEN);
    const use = f.ended(1, 'claude', TARGET, { restricted: true });
    const running = f.context(); f.journal.started(running);
    const result = await ask(f);
    const recent = result.turns!;
    if (recent.kind !== 'recent') throw new Error('expected recent');
    expect(recent.rows.map(r => [r.id, r.project])).toEqual([[theirs.id, CONTROL_OTHER], [mine.id, CONTROL]]);
    for (const r of recent.rows) expect(Object.keys(r).sort()).toEqual([...REMOTE_HISTORY_RECENT_ROW_KEYS].sort());
    const text = JSON.stringify(result);
    for (const secret of [f.root, TARGET, OTHER, HIDDEN, hidden.id, use.id, mine.context.summary.id, 'host-default']) expect(text.includes(secret)).toBe(false);
    // The phone side: a row named by a control id this phone does not hold is a format error.
    const sent: string[] = [];
    expect((await listRemoteRecentHistory(transportFor(f, access(), sent), CONTROL, [CONTROL, CONTROL_OTHER])).map(r => r.id)).toEqual([theirs.id, mine.id]);
    await expect(listRemoteRecentHistory(transportFor(f), CONTROL, [CONTROL])).rejects.toThrow('대화 기록 응답을 확인하세요.');
    expect(sent).toEqual([`history.turns.v1:${CONTROL}:{}`]);
  });
  test('at most eight rows, within the reply', async () => {
    const f = fixture();
    for (let i = 0; i < 12; i++) f.ended(1);
    const recent = (await ask(f)).turns!;
    expect(recent.kind === 'recent' && recent.rows.length).toBe(REMOTE_HISTORY_RECENT_LIMIT);
  });
});

describe('③ permissions and ownership', () => {
  test('a restricted (USE) conversation, another project\'s, an unknown session: «not found», whatever the id', async () => {
    const f = fixture();
    const use = f.ended(1, 'claude', TARGET, { restricted: true }), other = f.ended(1, 'claude', OTHER), generic = f.context('gemini' as AiTerminalAgent);
    for (const history of [{ conversationId: use.id }, { conversationId: other.id }, { sessionId: use.context.summary.id }, { sessionId: other.context.summary.id },
      { sessionId: generic.summary.id }, { conversationId: randomUUID() }])
      await expect(ask(f, history)).rejects.toThrow('이 기기에 허용된 프로젝트의 대화 기록을 찾지 못했습니다');
    // Through its own project it is found.
    expect((await ask(f, { conversationId: other.id }, OTHER)).turns!.kind).toBe('turns');
  });
  test('the gateway needs ‘워크룸 대화 기록 보기’; another device never relays it', async () => {
    const calls: string[] = [];
    const gateway = (historyScopes?: string[]) => createMobileWorkspaceGateway({
      terminal: async () => ({ sessions: [] }), active: () => true,
      resolve: async () => [{ controlId: CONTROL, runtimeTargetId: TARGET }],
      consent: async () => ({ targetIds: new Set([TARGET]), workspaceScopes: [], historyScopes: historyScopes as any, isActive: () => true, requestOwner: 'device:h:c' }),
      perform: async () => { throw new Error('workspace perform must not run for history'); },
      history: async (request: any) => { calls.push(request.workspace.action); return { turns: { kind: 'recent', rows: [] } }; },
      forward: async () => { calls.push('forward'); return { sessions: [] } as any; }, opsRuntimeTargetId: () => TARGET,
    });
    for (const scopes of [undefined, []]) await expect(gateway(scopes)(envelope({}) as any, [], 'internet:x')).rejects.toThrow('대화 기록');
    expect(calls).toEqual([]);
    expect(((await gateway(['history.read'])(envelope({}) as any, [], 'internet:x')) as any).history).toEqual({ turns: { kind: 'recent', rows: [] } });
    await expect(gateway(['history.read', 'history.resume'])(envelope({}) as any, [], 'internet:x', () => true, 'device-ref-0001')).rejects.toThrow('대화 기록');
    expect(calls).toEqual([REMOTE_HISTORY_TURNS_ACTION]);
  });
});

describe('④ an older Mac refuses it, and the phone knows that refusal', () => {
  test('the first-release normaliser refuses the action, and so does an older workspace check (fixed sentence)', () => {
    expect(() => normalizeRemoteHistoryRequestV1(REMOTE_HISTORY_TURNS_ACTION, {})).toThrow('대화 기록 요청 형식이 올바르지 않습니다.');
    // Any Mac before M5 knows neither the action nor its field: its workspace check fails on the action alone, the same
    // way today's check fails on the next unknown one.
    let refusal: unknown;
    try { normalizeMobileWorkspaceRequest(envelope({}, 'history.turns.v2' as any)); } catch (error) { refusal = error; }
    expect((refusal as Error).message).toBe(OLD_MAC_REFUSAL);
    expect(olderHostRefused(refusal)).toBe(true);
  });
  test('the same answer as the effort view\'s test, for every sentence, the code, and things that are not it', () => {
    const cases: unknown[] = [...REMOTE_OLDER_HOST_MESSAGES].map(message => new Error(message));
    cases.push(Object.assign(new Error('anything'), { code: AI_TERMINAL_REQUEST_INVALID_CODE }), new Error('네트워크 연결을 확인하세요.'),
      new Error('이 기기에 허용된 프로젝트의 대화 기록을 찾지 못했습니다. 목록을 다시 확인하세요.'), new Error('대화 기록 응답을 확인하세요.'), null, 'string', {});
    for (const value of cases) expect(olderHostRefused(value)).toBe(workroomEffortUnsupported(value));
    expect(REMOTE_OLDER_HOST_MESSAGES.size).toBe(5);
    expect(REMOTE_OLDER_HOST_MESSAGES.has(OLD_MAC_REFUSAL)).toBe(true);
  });
});

describe('⑤ how the relay treats it', () => {
  test('a quiet probe in every mode; in the background only when a resumed session reads on its own', () => {
    const recent = normalizeMobileWorkspaceRequest(envelope({}));
    const record = normalizeMobileWorkspaceRequest(envelope({ conversationId: randomUUID() }));
    const session = normalizeMobileWorkspaceRequest(envelope({ sessionId: randomUUID() }));
    for (const request of [recent, record, session]) expect(readOnlyTerminalProbe(request)).toBe(true);
    expect([recent, record, session].map(isBackgroundTerminalRequest)).toEqual([false, false, true]);
  });
});

describe('⑥ the earlier segments of a resumed session, and Hermes', () => {
  test('sessionId mode returns only the segments before that session', async () => {
    const f = fixture(), first = f.ended(3);
    const second = f.context(); f.journal.started(second, first.id); f.turns(second.summary.id, 1);
    const before = (await ask(f, { sessionId: second.summary.id })).turns!;
    if (before.kind !== 'turns') throw new Error('expected turns');
    expect(before.segments.map(s => s.turns.map(t => t.request))).toEqual([['요청 1', '요청 2', '요청 3']]);
    const whole = await readRemoteHistoryTurns(transportFor(f), CONTROL, { conversationId: first.id });
    expect(whole.segments.map(s => s.turns.length)).toEqual([3, 1]);
    // The first session of a conversation has nothing before it.
    expect((await readRemoteHistoryTurns(transportFor(f), CONTROL, { sessionId: first.context.summary.id })).segments).toEqual([]);
  });
  test('Hermes keeps requests and outcomes, never answers', async () => {
    const f = fixture(), h = f.ended(2, 'hermes');
    const page = await readRemoteHistoryTurns(transportFor(f), CONTROL, { conversationId: h.id });
    expect(page.answers).toBe(false);
    expect(page.segments[0]!.turns.map(t => [t.request, t.answer])).toEqual([['요청 1', null], ['요청 2', null]]);
    expect(workroomHistoryTurnsBytes({ turns: page })).toBeLessThanOrEqual(REMOTE_HISTORY_RESULT_BYTES);
  });
});

describe('M5-4: the phone view of a saved conversation', () => {
  test('an older page joins the shown one; a segment split across pages becomes one again', async () => {
    const { mergeOlderHistoryTurns, remoteHistorySegmentLabel } = await import('../src/RemoteWorkroomHistoryTurns');
    const turn = (index: number) => ({ index, request: `요청 ${index}`, startedAt: 1000 + index, endedAt: 1100 + index, endExact: true, outcome: 'finished' as const, files: null, answer: null, answerTruncated: false });
    const segment = (startedAt: number, turns: number[], earlier = 0) => ({ startedAt, endedAt: startedAt + 5000, source: 'recorded' as const, missing: null, earlier, turns: turns.map(turn) });
    const base = { kind: 'turns' as const, conversationId: 'c', revision: 1, answers: true };
    const shown = { ...base, segments: [segment(1000, [3, 4], 2), segment(9000, [1])], nextBefore: 't0000-000002' };
    const older = { ...base, segments: [segment(100, [1]), segment(1000, [1, 2])], nextBefore: null };
    const merged = mergeOlderHistoryTurns(shown, older);
    expect(merged.segments.map(s => [s.startedAt, s.turns.map(t => t.index), s.earlier])).toEqual([[100, [1], 0], [1000, [1, 2, 3, 4], 0], [9000, [1], 0]]);
    expect(merged.nextBefore).toBeNull();
    const day = new Date(2026, 11, 4, 14, 2).getTime();
    expect(remoteHistorySegmentLabel({ startedAt: day, endedAt: day + 68 * 60_000 }, false, day)).toBe('이전 세션 · 12월 4일 14:02–15:10');
    expect(remoteHistorySegmentLabel({ startedAt: day, endedAt: null }, true, day)).toBe('마지막 세션 · 12월 4일 14:02');
  });
});

// M5-11: the tester runs what proves ⑧ — the four contract files in the history check, the desktop screens in the workroom
// suite and the phone's restart/지난 대화 journey in the mobile suite (they ran in no check before, M5 critique M8).
describe('M5-11 tester coverage', () => {
  const root = join(import.meta.dir, '..');
  test('the history contracts check runs the M5 tests and watches their sources', () => {
    const manifest = JSON.parse(readFileSync(join(root, '.agentstoz', 'maintainer.json'), 'utf8')) as { checks: { id: string; argv: string[]; paths?: string[] }[] };
    const check = (id: string) => manifest.checks.find(entry => entry.id === id)!;
    const contracts = check('phone-workroom-history-contracts');
    for (const file of ['workroom-history-turns-remote', 'workroom-history-turns-restart', 'workroom-turn-store', 'workroom-turns-local'])
      expect(contracts.argv).toContain(`./tests/${file}.test.ts`);
    for (const path of ['src/workroomTurnStore.ts', 'src/remoteOlderHostRefusal.ts', 'src/WorkroomPastConversationView.tsx']) expect(contracts.paths).toContain(path);
    // M5 review R10: the sources those tests pin (reboot rule, `turns` operation, USE/generic-CLI gate, recorder sink) are
    // watched too, so `auto --changed-only` keeps this check when one of them changes. The list stays under its 32-entry cap.
    for (const path of ['src/workroomConversationJournal.ts', 'src/workroomConversationService.ts', 'src/workroomPhoneTurnsRecorder.ts', 'src/workroomConversationProtocol.ts'])
      expect(contracts.paths).toContain(path);
    expect(contracts.paths!.length).toBeLessThanOrEqual(32);
    expect(check('phone-workroom-history-screen').paths).toContain('src/RemoteWorkroomHistoryTurns.tsx');
    expect(check('web-mobile').paths).toContain('tests/remote-workroom-restart.e2e.mjs');
    expect(manifest.checks.length).toBe(96);
  });
  test('the web suites run the desktop and phone ⑧ screens', () => {
    const suites = readFileSync(join(root, 'scripts', 'check-maintainer-web.ts'), 'utf8');
    for (const file of ['workroom-finder-actions', 'workroom-open-conversation', 'workroom-restart-banner', 'workroom-footer-memory-chip', 'remote-workroom-restart'])
      expect(suites).toContain(`'tests/${file}.e2e.mjs'`);
  });
});

// RC 2026-12-07 (integration-20261206): the tests the RC and its phone branches added ran in no check — fold them into existing
// ones (the list is full at 96). The runner matches `paths` with Python's fnmatchcase on repo-relative names: `*` crosses `/`,
// `[..]` is a set, and a leading './' never matches.
describe('RC 2026-12-07 tester coverage', () => {
  const root = join(import.meta.dir, '..');
  type Check = { id: string; argv?: string[]; paths?: string[]; covers?: string[]; needs?: string[]; tags?: string[] };
  const manifest = JSON.parse(readFileSync(join(root, '.agentstoz', 'maintainer.json'), 'utf8')) as { checks: Check[]; limits?: string[] };
  const check = (id: string) => manifest.checks.find(entry => entry.id === id)!;
  const fnmatchcase = (path: string, pattern: string) => new RegExp('^' + pattern.replace(/\[!/g, '[^').split(/(\[[^\]]*\])/)
    .map(part => part.startsWith('[') ? part : part.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')).join('') + '$').test(path);
  test('the fnmatchcase stand-in agrees with the runner on the shapes used here', () => {
    expect(fnmatchcase('scripts/perf/journeys/fakes/desktopApi.mjs', 'scripts/perf/journeys/*')).toBe(true);
    expect(fnmatchcase('tests/remote-workroom-push-tap.e2e.mjs', 'tests/remote-workroom-[ip]*.e2e.mjs')).toBe(true);
    expect(fnmatchcase('tests/remote-workroom-restart.e2e.mjs', 'tests/remote-workroom-[ip]*.e2e.mjs')).toBe(false);
    expect(fnmatchcase('tests/hall-report.test.ts', './tests/hall-report.test.ts')).toBe(false);
  });
  test('each added test runs in a check, and its fixtures and sources select that check', () => {
    const runs = (id: string, file: string) => expect(check(id).argv).toContain(`./tests/${file}.test.ts`);
    const selects = (id: string, path: string) => expect(check(id).paths!.some(glob => fnmatchcase(path, glob))).toBe(true);
    for (const file of ['remote-history-groups', 'remote-last-session-return', 'remote-agents-activity', 'remote-fleet-activity']) {
      runs('phone-workroom-history-contracts', file);
      selects('phone-workroom-history-contracts', `tests/${file}.test.ts`);
    }
    for (const source of ['src/remoteHistoryGroups.ts', 'src/remoteLastSessionReturn.ts', 'src/remoteAgentsActivity.ts', 'src/remoteFleetActivity.ts'])
      selects('phone-workroom-history-contracts', source);
    for (const file of ['perf-journey-steps', 'perf-journey-desktop', 'perf-journey-phone']) {
      runs('community-threads', file);
      selects('community-threads', `tests/${file}.test.ts`);
    }
    for (const source of ['scripts/perf/journeys/run-journeys.ts', 'scripts/perf/journeys/scenarios/phone.mjs', 'scripts/perf/journeys/fakes/desktopApi.mjs'])
      selects('community-threads', source);
    // Journey ④'s tap screen runs in web-mobile's suite on the relay portal build, in Chromium; WebKit stays a hand run.
    const suites = readFileSync(join(root, 'scripts', 'check-maintainer-web.ts'), 'utf8');
    expect(suites).toContain("['bun','tests/remote-workroom-push-tap.e2e.mjs',relayDist,'chromium',");
    for (const path of ['tests/remote-workroom-push-tap.e2e.mjs', 'tests/remote-workroom-ios-zoom.e2e.mjs', 'tests/remote-workroom-restart.e2e.mjs',
      'tests/fixtures/remote-phone/index.mjs', 'tests/fixtures/remote-phone/copy-states.mjs', 'src/workroomPushTap.ts', 'src/useWorkroomPushTaps.ts',
      'src/remoteLastSessionReturn.ts', 'src/RemoteFleetCard.tsx', 'src/RemoteFleetWaiting.tsx', 'tests/remote-fleet-card.e2e.mjs',
      'tests/remote-fleet-waiting.e2e.mjs', 'src/RemoteAgentsList.tsx', 'src/RemoteAgentScreen.tsx'])
      selects('web-mobile', path);
    expect(manifest.limits!.some(line => line.startsWith("Journey ④'s tap screen check") && line.includes('runs in web-mobile in Chromium'))).toBe(true);
    // The merged globs kept the files they stood for in community-threads.
    for (const path of ['src/communitySeatProof.ts', 'src/communitySeatPlan.ts', 'src/mobileWorkspaceGateway.ts', 'src/MobileWorkspacePanel.tsx'])
      selects('community-threads', path);
  });
  test('the caps hold: 96 checks, every list field at 32 or fewer, argv at 128 or fewer, no path that starts with ./', () => {
    expect(manifest.checks.length).toBeLessThanOrEqual(96);
    for (const entry of manifest.checks) {
      for (const field of ['paths', 'covers', 'needs', 'tags'] as const) expect((entry[field] ?? []).length).toBeLessThanOrEqual(32);
      expect((entry.argv ?? []).length).toBeLessThanOrEqual(128);
      expect((entry.paths ?? []).filter(path => path.startsWith('./'))).toEqual([]);
    }
  });
});
