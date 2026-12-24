/**
 * Desk review 3921 ⑥b: after the app quits and reopens, the reopened session's 턴 기록 shows the turns of the sessions it
 * continues (the same conversation's earlier segments) — read-only, from the Mac's encrypted 14-day store — instead of
 * 「이 Mac에 기록된 턴이 없습니다」.
 *
 * Pure part: which segments are «earlier» (every one but the live session's own, matched by its exact start, never by
 * order) and how a stored row reads (a file count is 「파일 N개」, never an invented +0 −0). Client part: one
 * `sessions.get` (the live session's own conversation, this project only) then one `turns`; an older sidecar or any
 * failure is null (no group drawn). Integration: a real journal, store and recorder across a simulated quit → reopen.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { earlierWorkroomTurnSegments, earlierWorkroomTurnFilesText, fillWorkroomTurnRequests, readEarlierWorkroomTurns } from '../src/workroomEarlierTurns';
import type { WorkroomTurn } from '../src/workroomTurnModel';
import type { WorkroomHistoryTurns } from '../src/workroomHistoryTurnsProtocol';
import { WORKROOM_HISTORY_VERSION, normalizeWorkroomHistoryRequest, normalizeWorkroomHistoryResult, type WorkroomHistoryRequest } from '../src/workroomConversationProtocol';
import { WorkroomConversationJournal } from '../src/workroomConversationJournal';
import { WorkroomConversationService } from '../src/workroomConversationService';
import { WorkroomPhoneTurnsRecorder } from '../src/workroomPhoneTurnsRecorder';
import { WorkroomTurnSink, WorkroomTurnStore } from '../src/workroomTurnStore';
import { workroomSessionContext } from '../src/workroomConversationIdentity';
import type { WorkroomSessionContext } from '../src/workroomConversationHost';
import type { PromptGuideKeyProvider } from '../src/promptGuideKeyProvider';

const turn = (index: number, request: string | null, startedAt: number, files: number | null = null) => ({
  index, request, startedAt, endedAt: startedAt + 5000, endExact: true, outcome: 'finished' as const, files, answer: null, answerTruncated: false,
});
const T = Date.parse('2026-12-06T23:47:30.000Z');
/** Shaped like the observed ⑥b data: the original session with 3 turns, two reopens that never got a request, the live one. */
const observed = (): WorkroomHistoryTurns => ({
  kind: 'turns', conversationId: 'conversation-2d91dbbf', revision: 7, answers: true, nextBefore: null,
  segments: [
    { startedAt: T, endedAt: T + 400_000, source: 'recorded', missing: null, earlier: 0,
      turns: [turn(1, '테스트 픽스처에 파일 하나 추가', T + 77_000, 1), turn(2, '그 파일을 고쳐 줘', T + 109_000, 2), turn(3, '세 번째 변경', T + 150_000, 3)] },
    { startedAt: T + 436_000, endedAt: T + 600_000, source: 'missing', missing: 'not-recorded', earlier: 0, turns: [] },
    { startedAt: T + 647_000, endedAt: T + 690_000, source: 'missing', missing: 'not-recorded', earlier: 0, turns: [] },
    { startedAt: T + 692_000, endedAt: null, source: 'recorded', missing: null, earlier: 0, turns: [turn(1, '지금 세션의 요청', T + 700_000)] },
  ],
});

describe('earlier segments (pure)', () => {
  test('every segment but the live one, oldest first; the stored request lines and counts come with them', () => {
    const earlier = earlierWorkroomTurnSegments(observed(), T + 692_000)!;
    expect(earlier.segments.map(s => s.startedAt)).toEqual([T, T + 436_000, T + 647_000]);
    expect(earlier.segments.flatMap(s => s.turns).map(t => t.request)).toEqual(['테스트 픽스처에 파일 하나 추가', '그 파일을 고쳐 줘', '세 번째 변경']);
    expect(earlier.segments.flatMap(s => s.turns).map(t => t.files)).toEqual([1, 2, 3]);
    expect(earlier.segments[1]!.missing).toBe('not-recorded');
    expect(earlier.more).toBe(false);
    // Read-only rows: their own keys, never the live list's.
    expect(earlier.segments[0]!.turns.every(t => t.key.startsWith(`earlier:${T}:`))).toBe(true);
  });
  test('a clock that went back: the live segment sorts first, and only it is dropped', () => {
    const page = observed();
    const live = { ...page.segments[3]!, startedAt: T - 60_000 };
    const earlier = earlierWorkroomTurnSegments({ ...page, segments: [live, ...page.segments.slice(0, 3)] }, T - 60_000)!;
    expect(earlier.segments.map(s => s.startedAt)).toEqual([T, T + 436_000, T + 647_000]);
  });
  test('no segment starts exactly when the live session did: nothing is shown (never a guess at which one is live)', () => {
    expect(earlierWorkroomTurnSegments(observed(), T + 692_001)).toBeNull();
    expect(earlierWorkroomTurnSegments(observed(), Number.NaN)).toBeNull();
  });
  test('a file count reads 「파일 N개」 — never an invented +0 −0; none when the Mac has no count', () => {
    expect(earlierWorkroomTurnFilesText(3)).toBe('파일 3개');
    expect(earlierWorkroomTurnFilesText(0)).toBe('변경 없음');
    expect(earlierWorkroomTurnFilesText(null)).toBeNull();
  });
  test('a missing segment keeps its reason; a page with older turns says so', () => {
    const page = observed();
    page.segments[1] = { ...page.segments[1]!, missing: 'locked' };
    page.segments[2] = { ...page.segments[2]!, missing: 'expired' };
    const earlier = earlierWorkroomTurnSegments({ ...page, nextBefore: 't0001-000000' }, T + 692_000)!;
    expect(earlier.segments.map(s => s.missing)).toEqual([null, 'locked', 'expired']);
    expect(earlier.more).toBe(true);
  });
});

describe('the live session\'s own lines the Mac kept (a request sent by MCP send_workroom_instruction)', () => {
  const live = (index: number, request: string | null, startedAt: number): WorkroomTurn => ({
    key: `live:${startedAt}`, index, request, startedAt, endedAt: startedAt + 1000, endExact: true, outcome: 'finished', laterSameRequest: 0, changes: null });
  test('only the live segment\'s lines, by their exact start — never an earlier session\'s', () => {
    expect(earlierWorkroomTurnSegments(observed(), T + 692_000)!.liveRequests).toEqual([{ startedAt: T + 700_000, request: '지금 세션의 요청' }]);
  });
  test('two Mac turns at one start, or a turn without a line, give nothing for that start', () => {
    const page = observed();
    page.segments[3] = { ...page.segments[3]!, turns: [turn(1, '첫째', T + 700_000), turn(2, '둘째', T + 700_000), turn(3, null, T + 710_000), turn(4, '넷째', T + 720_000)] };
    expect(earlierWorkroomTurnSegments(page, T + 692_000)!.liveRequests).toEqual([{ startedAt: T + 720_000, request: '넷째' }]);
  });
  test('a window turn without a line takes the Mac\'s line for exactly its start; a line the window recorded is kept', () => {
    const turns = [live(1, null, 1000), live(2, '창에서 보낸 요청', 2000), live(3, null, 3000), live(4, null, 4000)];
    const filled = fillWorkroomTurnRequests(turns, [{ startedAt: 1000, request: 'MCP 요청' }, { startedAt: 2000, request: '다른 줄' }, { startedAt: 3001, request: '어긋난 시각' }, { startedAt: 4000, request: 'MCP 요청' }]);
    expect(filled.map(t => t.request)).toEqual(['MCP 요청', '창에서 보낸 요청', null, 'MCP 요청']);
    // The jump counts the same line from the end (src/workroomTurnModel.ts): recounted with the filled lines.
    expect(filled.map(t => t.laterSameRequest)).toEqual([1, 0, 0, 0]);
    expect(turns[0]!.request).toBeNull();
    // Nothing to fill: the very same list (the drawer's «최근 N개» marker and memo stay).
    expect(fillWorkroomTurnRequests(turns, [])).toBe(turns);
    expect(fillWorkroomTurnRequests(turns, undefined)).toBe(turns);
    expect(fillWorkroomTurnRequests(turns, [{ startedAt: 2000, request: '다른 줄' }])).toBe(turns);
  });
});

describe('the client: sessions.get, then turns', () => {
  const session = { id: 'session-live-00000001', targetId: 'project-target-001', createdAt: new Date(T + 692_000).toISOString() };
  const record = { id: 'conversation-2d91dbbf', targetId: session.targetId, agent: 'claude', accountId: 'host-default', accountLabel: '현재 CLI 계정', title: '',
    createdAt: new Date(T).toISOString(), updatedAt: new Date(T).toISOString(), revision: 7, archived: false, state: 'running', sessionId: session.id, binding: 'verified' };
  const base = { protocolVersion: WORKROOM_HISTORY_VERSION, storeInstanceId: 'store-instance-0001' };
  test('two requests in order; the turns request names the conversation, never a session id', async () => {
    const asked: WorkroomHistoryRequest[] = [];
    const earlier = await readEarlierWorkroomTurns(session, async request => {
      asked.push(normalizeWorkroomHistoryRequest(request));
      if (request.operation === 'sessions.get') return normalizeWorkroomHistoryResult({ ...base, records: [record] });
      return normalizeWorkroomHistoryResult({ ...base, turns: observed() });
    });
    expect(asked.map(r => r.operation)).toEqual(['sessions.get', 'turns']);
    expect(asked[0]).toEqual({ protocolVersion: WORKROOM_HISTORY_VERSION, operation: 'sessions.get', sessions: [{ sessionId: session.id, targetId: session.targetId }] });
    expect(asked[1]).toEqual({ protocolVersion: WORKROOM_HISTORY_VERSION, operation: 'turns', conversationId: record.id });
    expect(earlier!.segments.flatMap(s => s.turns)).toHaveLength(3);
  });
  test('an older sidecar (400) or any failure is null — no group, no error line', async () => {
    expect(await readEarlierWorkroomTurns(session, async request => {
      if (request.operation === 'sessions.get') return normalizeWorkroomHistoryResult({ ...base, records: [record] });
      throw new Error('대화 기록 요청 형식을 확인하세요.');
    })).toBeNull();
    expect(await readEarlierWorkroomTurns(session, async () => { throw new Error('network'); })).toBeNull();
  });
  test('a session the journal does not know, or another project\'s record, has no earlier turns — and no turns request', async () => {
    for (const records of [[], [{ ...record, targetId: 'other-project-0001' }], [{ ...record, sessionId: 'session-other-0000001' }]]) {
      const asked: string[] = [];
      const earlier = await readEarlierWorkroomTurns(session, async request => {
        asked.push(request.operation);
        if (request.operation === 'sessions.get') return { ...base, records } as any;
        return normalizeWorkroomHistoryResult({ ...base, turns: observed() });
      });
      expect(earlier).toEqual({ segments: [], more: false, liveRequests: [] });
      expect(asked).toEqual(['sessions.get']);
    }
  });
  test('a page for another conversation than the one asked for is refused', async () => {
    expect(await readEarlierWorkroomTurns(session, async request => request.operation === 'sessions.get'
      ? normalizeWorkroomHistoryResult({ ...base, records: [record] })
      : normalizeWorkroomHistoryResult({ ...base, turns: { ...observed(), conversationId: 'conversation-other-01' } }))).toBeNull();
  });
  test('a conversation with only the live segment: an empty group', async () => {
    const page = observed();
    const earlier = await readEarlierWorkroomTurns(session, async request => request.operation === 'sessions.get'
      ? normalizeWorkroomHistoryResult({ ...base, records: [record] })
      : normalizeWorkroomHistoryResult({ ...base, turns: { ...page, segments: [page.segments[3]!] } }));
    expect(earlier!.segments).toEqual([]);
    // A fresh session still gets its own lines the Mac kept (an MCP-sent request this window never typed).
    expect(earlier!.liveRequests).toEqual([{ startedAt: T + 700_000, request: '지금 세션의 요청' }]);
  });
});

// ---- quit → reopen, end to end on the Mac side: real journal, store and recorder in a temp folder ----

const directories: string[] = [];
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const c of closers.splice(0).reverse()) { try { await c(); } catch { /* closed */ } } for (const d of directories.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workroom-earlier-turns-'))); directories.push(root);
  const cwd = join(root, 'project'); mkdirSync(cwd);
  const env = { HOME: root, CLAUDE_CONFIG_DIR: join(root, '.claude'), CODEX_HOME: join(root, '.codex') };
  let clock = Date.parse('2026-12-06T23:47:30.000Z');
  const now = () => new Date(clock).toISOString();
  const context = (targetId = 'project-target-001'): WorkroomSessionContext => {
    const summary = { id: randomUUID(), targetId, agent: 'claude' as const, state: 'running' as const, createdAt: now(), exitCode: null, cols: 100, rows: 30, accountId: 'host-default' };
    return workroomSessionContext(summary, cwd, env, false, summary.id);
  };
  const slot = { key: randomBytes(32) };
  const keys: PromptGuideKeyProvider = { async read() { return Buffer.from(slot.key); }, async create() { throw new Error('no new key'); } };
  /** One sidecar boot over the same folder. */
  const boot = (bootId: string, pid: number) => {
    const journal = new WorkroomConversationJournal(root, now, bootId, { build: '3921', pid, alive: () => false, osBootedAt: () => clock - 86_400_000 });
    const store = new WorkroomTurnStore({ appDataDir: root, keys, now: () => clock, platform: 'darwin', tmutil: async () => ({ ok: true, stdout: '' }), pruneEveryMs: 0 });
    let service!: WorkroomConversationService, recorder!: WorkroomPhoneTurnsRecorder;
    const sink = new WorkroomTurnSink({ store, segment: id => service.turnSegment(id), turns: async id => recorder.history(id), batchMs: 0, followUpMs: [] });
    recorder = new WorkroomPhoneTurnsRecorder((id, urgent, ended) => sink.notify(id, urgent, ended));
    service = new WorkroomConversationService({ appDataDir: root, journal, platform: 'darwin', contexts: () => [], tickMs: 0, now: () => clock,
      prepare: async () => { throw new Error('unused'); }, launch: async () => { throw new Error('unused'); },
      historyTurns: { memory: async id => recorder.history(id), stored: segment => store.read(segment) } });
    closers.push(() => { sink.close(); store.close(); journal.close(); });
    /** The window's transport: the same normalisers both ends use. */
    const ask = async (request: WorkroomHistoryRequest) => normalizeWorkroomHistoryResult(await service.perform(normalizeWorkroomHistoryRequest(request)));
    return { journal, recorder, service, ask };
  };
  return { context, boot, advance: (ms: number) => { clock += ms; }, at: () => clock };
}

describe('quit → reopen', () => {
  test('the reopened session reads its predecessor\'s 3 turns (request lines) read-only; the live segment is not repeated', async () => {
    const f = fixture();
    const a = f.boot('boot-aaaa-0001', 4_400_001);
    const s1 = f.context(); a.service.started(s1);
    const conversationId = a.journal.forSession(s1.summary.id)!.id;
    for (let i = 1; i <= 3; i++) {
      const at = f.at(); f.advance(1000);
      a.recorder.request(s1.summary.id, `요청 ${i}\n둘째 줄`, at);
      a.recorder.observe({ sessionId: s1.summary.id, state: 'working', since: at + 10, turn: i, exact: true } as any);
      f.advance(5000);
      a.recorder.observe({ sessionId: s1.summary.id, state: 'turn-finished', since: f.at(), turn: i, exact: true } as any);
      f.advance(1000);
      await tick(); await tick();
    }
    // The sink writes behind a microtask and an async key read; then quit with nothing closed or awaited (process.exit()).
    await new Promise(resolve => setTimeout(resolve, 50));
    f.advance(10_000);
    const b = f.boot('boot-bbbb-0002', 4_400_002);
    expect(b.journal.restartOffer()!.conversationIds).toEqual([conversationId]);
    // Reopened: a new session of the same conversation, as the restart banner's resume does.
    f.advance(30_000);
    const s2 = f.context(); b.service.started(s2, conversationId);
    const live = { id: s2.summary.id, targetId: s2.summary.targetId, createdAt: s2.summary.createdAt };
    const earlier = (await readEarlierWorkroomTurns(live, b.ask))!;
    expect(earlier.segments).toHaveLength(1);
    expect(earlier.segments[0]!.startedAt).toBe(Date.parse(s1.summary.createdAt));
    expect(earlier.segments[0]!.turns.map(t => [t.index, t.request, t.outcome])).toEqual([[1, '요청 1', 'finished'], [2, '요청 2', 'finished'], [3, '요청 3', 'finished']]);
    // The live session's own turns stay with the live list: a request now is not drawn as «earlier».
    b.recorder.request(s2.summary.id, '이어서 요청', f.at());
    b.recorder.observe({ sessionId: s2.summary.id, state: 'working', since: f.at() + 10, turn: 1, exact: true } as any);
    const again = (await readEarlierWorkroomTurns(live, b.ask))!;
    expect(again.segments.flatMap(s => s.turns).map(t => t.request)).toEqual(['요청 1', '요청 2', '요청 3']);
    // …it is the live session's own line, for the window to put on its own turn of that exact start.
    expect(again.liveRequests).toEqual([{ startedAt: f.at() + 10, request: '이어서 요청' }]);
  });
  test('another project\'s session asking with its own target never reads this conversation\'s turns', async () => {
    const f = fixture();
    const a = f.boot('boot-cccc-0003', 4_400_003);
    const s1 = f.context(); a.service.started(s1);
    a.recorder.request(s1.summary.id, '비밀 프로젝트 요청', f.at());
    a.recorder.observe({ sessionId: s1.summary.id, state: 'working', since: f.at() + 10, turn: 1, exact: true } as any);
    await new Promise(resolve => setTimeout(resolve, 50));
    f.advance(10_000);
    const b = f.boot('boot-dddd-0004', 4_400_004);
    const other = f.context('project-target-002'); b.service.started(other);
    // The other project's live session, and a forged pair (its session id with this project's target): nothing.
    expect(await readEarlierWorkroomTurns({ id: other.summary.id, targetId: other.summary.targetId, createdAt: other.summary.createdAt }, b.ask)).toEqual({ segments: [], more: false, liveRequests: [] });
    expect(await readEarlierWorkroomTurns({ id: other.summary.id, targetId: s1.summary.targetId, createdAt: other.summary.createdAt }, b.ask)).toEqual({ segments: [], more: false, liveRequests: [] });
  });
});
