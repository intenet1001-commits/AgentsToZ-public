/**
 * M5-2: the desktop's local `turns` operation — a saved conversation's earlier turns, every segment, through the existing
 * WORKROOM_HISTORY_PATH (no new route, so the Rust allow list and its test stay as they are), and the one assembler both
 * the desktop and the phone use (src/workroomHistoryTurnsHost.ts). Real SQLite journal in a temp folder; the boot's memory
 * is a real WorkroomPhoneTurnsRecorder fed by hand. No CLI, app or network.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WorkroomConversationJournal } from '../src/workroomConversationJournal';
import { WorkroomConversationService } from '../src/workroomConversationService';
import { workroomSessionContext } from '../src/workroomConversationIdentity';
import { WORKROOM_HISTORY_PATH, WORKROOM_HISTORY_VERSION, normalizeWorkroomHistoryRequest, normalizeWorkroomHistoryResult } from '../src/workroomConversationProtocol';
import { handleWorkroomConversationRequest } from '../src/workroomConversationApi';
import { WorkroomPhoneTurnsRecorder } from '../src/workroomPhoneTurnsRecorder';
import { assembleWorkroomHistoryTurns, type WorkroomHistoryTurnRow } from '../src/workroomHistoryTurnsHost';
import { normalizeWorkroomHistoryTurns, WORKROOM_HISTORY_TURNS_DESKTOP_FIT, WORKROOM_HISTORY_TURNS_PHONE_FIT, workroomHistoryTurnsBytes, workroomHistoryTurnsCursor } from '../src/workroomHistoryTurnsProtocol';
import { WorkroomTurnChanges, type WorkroomTurnGitRun, type WorkroomTurnGitRunner } from '../src/workroomTurnChanges';
import { workroomReplyWireBytes } from '../src/workroomLastReplyProtocol';
import type { WorkroomSessionContext } from '../src/workroomConversationHost';
import type { AiTerminalAgent } from '../src/aiTerminalProtocol';

const directories: string[] = [];
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const c of closers.splice(0).reverse()) { try { await c(); } catch { /* closed */ } } for (const d of directories.splice(0)) rmSync(d, { recursive: true, force: true }); });

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workroom-turns-local-'))); directories.push(root);
  const cwd = join(root, 'project'); mkdirSync(cwd);
  const env = { HOME: root, CLAUDE_CONFIG_DIR: join(root, '.claude'), CODEX_HOME: join(root, '.codex') };
  let clock = Date.parse('2026-12-04T05:00:00.000Z');
  const now = () => new Date(clock).toISOString();
  const context = (agent: AiTerminalAgent = 'claude', extra: Partial<WorkroomSessionContext> = {}): WorkroomSessionContext => {
    const summary = { id: randomUUID(), targetId: 'project-target-001', agent, state: 'running' as const, createdAt: now(), exitCode: null, cols: 100, rows: 30, accountId: 'host-default' };
    return { ...workroomSessionContext(summary, cwd, env, false, agent === 'claude' ? summary.id : undefined), ...extra };
  };
  const journal = new WorkroomConversationJournal(root, now, 'boot-aaaa-0001', { build: '700', pid: 4_000_000, alive: () => false, osBootedAt: () => clock - 86_400_000 });
  closers.push(() => journal.close());
  const recorder = new WorkroomPhoneTurnsRecorder();
  const service = new WorkroomConversationService({ appDataDir: root, journal, platform: 'darwin', contexts: () => [], tickMs: 0, now: () => clock,
    prepare: async () => { throw new Error('unused'); }, launch: async () => { throw new Error('unused'); },
    historyTurns: { memory: async sessionId => recorder.history(sessionId) } });
  closers.push(() => service.shutdown());
  /** n finished turns in a session, each with a request and (for Claude/Codex) an answer. */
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
  return { root, journal, recorder, service, context, turns, now, advance: (ms: number) => { clock += ms; }, at: () => clock };
}
const ask = (body: object) => ({ protocolVersion: WORKROOM_HISTORY_VERSION, ...body });

describe('the local `turns` operation', () => {
  test('the request is exact: a conversation id and, optionally, a numeric cursor — never a session id', () => {
    const id = randomUUID();
    expect(normalizeWorkroomHistoryRequest(ask({ operation: 'turns', conversationId: id })).operation).toBe('turns');
    expect(normalizeWorkroomHistoryRequest(ask({ operation: 'turns', conversationId: id, before: 't0001-000004' })).operation).toBe('turns');
    for (const bad of [{ conversationId: id, before: randomUUID() }, { conversationId: id, sessionId: id }, { conversationId: '../x' }, {}, { conversationId: id, before: 't1-4' }])
      expect(() => normalizeWorkroomHistoryRequest(ask({ operation: 'turns', ...bad }))).toThrow();
  });
  test('every segment comes back oldest first, with requests and answers; a segment this boot never saw is «not recorded»', async () => {
    const f = fixture();
    const first = f.context(), record = f.journal.started(first);
    f.journal.observe({ ...first, summary: { ...first.summary, state: 'exited' } }, null);
    f.advance(60_000);
    const second = f.context(); f.journal.started(second, record.id);
    f.turns(second.summary.id, 3);
    const result = normalizeWorkroomHistoryResult(await f.service.perform(ask({ operation: 'turns', conversationId: record.id })));
    expect(Object.keys(result).sort()).toEqual(['protocolVersion', 'storeInstanceId', 'turns']);
    const turns = result.turns!;
    expect(turns.answers).toBe(true);
    expect(turns.segments.map(s => [s.source, s.missing, s.turns.length])).toEqual([['missing', 'not-recorded', 0], ['recorded', null, 3]]);
    expect(turns.segments[1]!.turns.map(t => [t.request, t.answer, t.outcome])).toEqual([['요청 1', '답 1', 'finished'], ['요청 2', '답 2', 'finished'], ['요청 3', '답 3', 'finished']]);
    expect(turns.nextBefore).toBeNull();
    // Other operations never carry the key.
    const listed = normalizeWorkroomHistoryResult(await f.service.perform(ask({ operation: 'list', archived: false })));
    expect(Object.keys(listed)).not.toContain('turns');
  });
  test('the same route answers it; a sub-path is still refused (405); an unknown operation is a 400 the client falls back on', async () => {
    const f = fixture(), c = f.context(), record = f.journal.started(c); f.turns(c.summary.id, 1);
    const post = (path: string, body: object) => handleWorkroomConversationRequest(new Request(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body) }), f.service);
    const ok = await post(WORKROOM_HISTORY_PATH, ask({ operation: 'turns', conversationId: record.id }));
    expect(ok.status).toBe(200);
    expect(normalizeWorkroomHistoryResult(await ok.json()).turns!.segments).toHaveLength(1);
    expect((await post(WORKROOM_HISTORY_PATH + '/turns', ask({ operation: 'turns', conversationId: record.id }))).status).toBe(405);
    const old = await post(WORKROOM_HISTORY_PATH, ask({ operation: 'turns.v9', conversationId: record.id }));
    expect(old.status).toBe(400);
    expect((await old.json()).error).toBe('대화 기록 요청 형식을 확인하세요.');
  });
  test('a restricted (USE) conversation is «not found»; Hermes says it keeps no answers', async () => {
    const f = fixture();
    const use = f.context('claude', { restricted: true }), restricted = f.journal.started(use);
    await expect(f.service.perform(ask({ operation: 'turns', conversationId: restricted.id }))).rejects.toThrow('원래 대화 기록을 찾지 못했습니다.');
    const hermes = f.context('hermes'), h = f.journal.started(hermes); f.turns(hermes.summary.id, 2);
    const turns = normalizeWorkroomHistoryResult(await f.service.perform(ask({ operation: 'turns', conversationId: h.id }))).turns!;
    expect(turns.answers).toBe(false);
    expect(turns.segments[0]!.turns.every(t => t.answer === null && t.request !== null)).toBe(true);
  });
  test('a segment that ended more than 14 days ago with nothing kept says «expired»', async () => {
    const f = fixture(), c = f.context(), record = f.journal.started(c);
    f.journal.observe({ ...c, summary: { ...c.summary, state: 'exited' }, exitedAt: f.now() }, null);
    f.advance(15 * 24 * 3600_000);
    const turns = (await f.service.historyTurns(record.id));
    expect(turns.segments.map(s => s.missing)).toEqual(['expired']);
  });
});

describe('the assembler — budgets and pages', () => {
  const rows = (n: number, answerBytes: number): WorkroomHistoryTurnRow[] => Array.from({ length: n }, (_, i) => ({
    request: `요청 ${i + 1}`, startedAt: 1_000_000 + i * 10_000, endedAt: 1_000_000 + i * 10_000 + 5000, endExact: true, outcome: 'finished', files: i,
    answer: '가'.repeat(Math.floor(answerBytes / 3)),
  }));
  const segments = [
    { sessionId: 'session-aaaa-0001', createdAt: new Date(1_000_000).toISOString(), endedAt: new Date(1_900_000).toISOString(), state: 'ended' },
    { sessionId: 'session-bbbb-0002', createdAt: new Date(2_000_000).toISOString(), endedAt: null, state: 'running' },
  ];
  const sources = { memory: async (id: string) => id === 'session-aaaa-0001' ? rows(30, 2400) : rows(4, 2400).map(r => ({ ...r, startedAt: r.startedAt + 1_000_000, endedAt: r.endedAt! + 1_000_000 })) };
  const conversation = { id: 'conversation-0001', revision: 3, agent: 'claude' };
  test('the phone page stays under 7,000 B; the newest answer keeps 2,400 B and the rest 480 B; the cursor carries no id', async () => {
    const page = await assembleWorkroomHistoryTurns({ conversation, segments, sources, fit: WORKROOM_HISTORY_TURNS_PHONE_FIT, now: 3_000_000 });
    expect(workroomHistoryTurnsBytes(page)).toBeLessThanOrEqual(7000);
    normalizeWorkroomHistoryTurns(page, WORKROOM_HISTORY_TURNS_PHONE_FIT);
    const newest = page.segments.at(-1)!.turns.at(-1)!;
    expect(new TextEncoder().encode(JSON.stringify(newest.answer)).length).toBeGreaterThan(2000);
    expect(page.segments.flatMap(s => s.turns).slice(0, -1).every(t => workroomReplyWireBytes(t.answer!) <= 480 && t.answerTruncated)).toBe(true);
    expect(page.nextBefore).toMatch(/^t\d{4}-\d{6}$/);
    expect(JSON.stringify(page)).not.toContain('session-');
    // Following the cursor reads older turns until the first one, never twice.
    const seen = new Set<string>();
    for (let p: typeof page | null = page, guard = 0; p && guard < 20; guard++) {
      for (const s of p.segments) for (const t of s.turns) { const key = `${s.startedAt}:${t.index}`; expect(seen.has(key)).toBe(false); seen.add(key); }
      p = p.nextBefore ? await assembleWorkroomHistoryTurns({ conversation, segments, sources, fit: WORKROOM_HISTORY_TURNS_PHONE_FIT, now: 3_000_000, before: p.nextBefore }) : null;
    }
    expect(seen.size).toBe(34);
  });
  test('the desktop page keeps every answer at 2,400 B and fits 64 KB', async () => {
    const page = await assembleWorkroomHistoryTurns({ conversation, segments, sources, fit: WORKROOM_HISTORY_TURNS_DESKTOP_FIT, now: 3_000_000 });
    normalizeWorkroomHistoryTurns(page, WORKROOM_HISTORY_TURNS_DESKTOP_FIT);
    expect(workroomHistoryTurnsBytes(page)).toBeLessThanOrEqual(65_536);
    expect(page.segments.flatMap(s => s.turns).every(t => !t.answerTruncated)).toBe(true);
  });
  test('R2: a turn the memory holds without its answer or file count takes them from the store; a newer one still wins', async () => {
    const held = rows(4, 300).map((row, i) => i < 2 ? { ...row, answer: null, files: null } : i === 2 ? { ...row, answer: '새 답' } : row);
    const kept = rows(4, 300).map((row, i) => ({ ...row, answer: `저장된 답 ${i}`, files: 40 + i }));
    const one = [segments[0]!];
    const page = await assembleWorkroomHistoryTurns({ conversation, segments: one, fit: WORKROOM_HISTORY_TURNS_DESKTOP_FIT, now: 3_000_000,
      sources: { memory: async () => held, stored: async () => ({ state: 'ok' as const, turns: kept }) } });
    expect(page.segments[0]!.turns.map(t => [t.answer, t.files])).toEqual([['저장된 답 0', 40], ['저장된 답 1', 41], ['새 답', 2], [held[3]!.answer, 3]]);
  });
  test('R3: every page of a long one-segment conversation fits — Korean text, escapes, a real cursor — on the phone and the desktop', async () => {
    let seed = 7;
    const next = () => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return seed / 2_147_483_648; };
    const pool = ['가', '힣', '대화', '"', '\\', '\n', '\t', 'é', '😀', ' ', 'a', '\u0001', '<', '/'];
    const sizes = pool.map(piece => new TextEncoder().encode(piece).length);
    const text = (bytes: number) => { const out: string[] = []; for (let size = 0; size < bytes;) { const i = Math.floor(next() * pool.length); out.push(pool[i]!); size += sizes[i]!; } return out.join(''); };
    const one = [{ sessionId: 'session-aaaa-0001', createdAt: new Date(1_000_000).toISOString(), endedAt: new Date(9_000_000).toISOString(), state: 'ended' }];
    let pages = 0, over = 0;
    // Answers around the per-turn share, so a page fills to within a few bytes of its budget.
    for (const [fit, conversations, length, answerFrom, answerSpread] of [[WORKROOM_HISTORY_TURNS_PHONE_FIT, 600, 30, 40, 700], [WORKROOM_HISTORY_TURNS_DESKTOP_FIT, 150, 200, 100, 900]] as const) {
      for (let c = 0; c < conversations; c++) {
        const held: WorkroomHistoryTurnRow[] = Array.from({ length }, (_, i) => ({ request: text(2 + Math.floor(next() * 300)), startedAt: 1_000_000 + i * 10_000,
          endedAt: 1_000_000 + i * 10_000 + 5000, endExact: true, outcome: 'finished', files: Math.floor(next() * 3000), answer: text(answerFrom + Math.floor(next() * answerSpread)) }));
        const sources = { memory: async () => held };
        const seen = new Set<number>();
        for (let before: string | undefined, guard = 0; guard < 80; guard++) {
          const page = await assembleWorkroomHistoryTurns({ conversation, segments: one, sources, fit, now: 10_000_000, before });
          pages++;
          if (workroomHistoryTurnsBytes(page) > fit.bytes) over++;
          else normalizeWorkroomHistoryTurns(page, fit);
          for (const t of page.segments.flatMap(s => s.turns)) { expect(seen.has(t.index)).toBe(false); seen.add(t.index); }
          if (!page.nextBefore) break;
          before = page.nextBefore;
        }
        expect(seen.size).toBe(length);
      }
    }
    expect(pages).toBeGreaterThan(1000);
    expect(over).toBe(0);
  });
  test('R5: when the newest segment has no turns, the newest turn that exists still gets the long answer', async () => {
    const older = { sessionId: 'session-aaaa-0001', createdAt: new Date(1_000_000).toISOString(), endedAt: new Date(1_900_000).toISOString(), state: 'ended' };
    const newer = { sessionId: 'session-cccc-0003', createdAt: new Date(2_000_000).toISOString(), endedAt: new Date(2_100_000).toISOString(), state: 'ended' };
    for (const empty of [null, [] as WorkroomHistoryTurnRow[]]) {
      const sources = { memory: async (id: string) => id === older.sessionId ? rows(3, 2400) : empty };
      const page = await assembleWorkroomHistoryTurns({ conversation, segments: [older, newer], sources, fit: WORKROOM_HISTORY_TURNS_PHONE_FIT, now: 3_000_000 });
      expect(page.segments.map(s => [s.source, s.turns.length])).toEqual([['recorded', 3], [empty ? 'recorded' : 'missing', 0]]);
      const newest = page.segments[0]!.turns.at(-1)!;
      expect(workroomReplyWireBytes(newest.answer!)).toBeGreaterThan(2000);
      expect(newest.answerTruncated).toBe(false);
      expect(page.segments[0]!.turns.slice(0, -1).every(t => t.answerTruncated)).toBe(true);
    }
  });
  test('M5 review 2 F1: the store never fills a count or answer the memory withdrew when the turn reopened', async () => {
    const [quiet] = rows(1, 300).map(row => ({ ...row, endExact: false, files: 7, answer: '중간 답' }));
    const reopened = { ...quiet!, endedAt: null, outcome: 'running' as const, files: null, answer: null };
    const ended = { ...quiet!, endedAt: quiet!.endedAt! + 100_000, endExact: true, files: null, answer: '끝난 답' };
    const one = [{ ...segments[0]!, endedAt: null, state: 'running' }];
    for (const held of [reopened, ended]) {
      const page = await assembleWorkroomHistoryTurns({ conversation, segments: one, fit: WORKROOM_HISTORY_TURNS_DESKTOP_FIT, now: 3_000_000,
        sources: { memory: async () => [held], stored: async () => ({ state: 'ok' as const, turns: [quiet!] }) } });
      expect(page.segments[0]!.turns.map(t => [t.files, t.answer])).toEqual([[null, held.answer]]);
    }
  });
  test('M5 review 2 F2: a first page of only turn-less segments does not cost the newest turn its long answer', async () => {
    const all = Array.from({ length: 26 }, (_, s) => ({ sessionId: `session-${String(s).padStart(4, '0')}-x`, createdAt: new Date(1_000_000 + s * 1_000_000).toISOString(),
      endedAt: new Date(1_500_000 + s * 1_000_000).toISOString(), state: 'ended' }));
    const sources = { memory: async (id: string) => id === all[0]!.sessionId ? rows(3, 2400) : [] };
    const first = await assembleWorkroomHistoryTurns({ conversation, segments: all, sources, fit: WORKROOM_HISTORY_TURNS_PHONE_FIT, now: 99_000_000 });
    expect(first.segments.length).toBeLessThanOrEqual(WORKROOM_HISTORY_TURNS_PHONE_FIT.segments);
    expect(first.segments.flatMap(s => s.turns)).toEqual([]);
    expect(first.nextBefore).not.toBeNull();
    const second = await assembleWorkroomHistoryTurns({ conversation, segments: all, sources, fit: WORKROOM_HISTORY_TURNS_PHONE_FIT, now: 99_000_000, before: first.nextBefore! });
    normalizeWorkroomHistoryTurns(second, WORKROOM_HISTORY_TURNS_PHONE_FIT);
    const turns = second.segments.flatMap(s => s.turns);
    expect(turns.length).toBe(3);
    expect(workroomReplyWireBytes(turns.at(-1)!.answer!)).toBeGreaterThan(2000);
    expect(turns.at(-1)!.answerTruncated).toBe(false);
    expect(turns.slice(0, -1).every(t => t.answerTruncated)).toBe(true);
    // A page after a real turn stays «older»: its first turn is cut to 480 B.
    const paged = await assembleWorkroomHistoryTurns({ conversation, segments: all.slice(0, 1), sources, fit: { ...WORKROOM_HISTORY_TURNS_PHONE_FIT, turns: 1 }, now: 99_000_000 });
    const older = await assembleWorkroomHistoryTurns({ conversation, segments: all.slice(0, 1), sources, fit: WORKROOM_HISTORY_TURNS_PHONE_FIT, now: 99_000_000, before: paged.nextBefore! });
    expect(older.segments.flatMap(s => s.turns).every(t => t.answerTruncated)).toBe(true);
  });
  test('M5 review 3 MR2: an older page does not wait on a comparison still running in a newer segment, and still knows it is older', async () => {
    // Sources as the host wires them (api-server.ts): the memory waits (≤ 4 s) for the live session's file comparison;
    // whether a segment has turns at all comes from the memory's own count and the store, without that wait.
    const gate: { release?: (run: WorkroomTurnGitRun) => void } = {};
    const run: WorkroomTurnGitRunner = async (_cwd, args) => {
      if (args.includes('rev-parse')) { if (!gate.release && started) return await new Promise<WorkroomTurnGitRun>(resolve => { gate.release = resolve; }); return { code: 0, stdout: `/x/.git\n${'a'.repeat(40)}` }; }
      if (args.includes('--get-regexp')) return { code: 1, stdout: '' };
      return { code: 0, stdout: '' };
    };
    let started = false;
    const t = Date.parse('2026-12-04T05:00:00.000Z');
    const changes = new WorkroomTurnChanges({ run, files: { signature: () => 's', size: () => null, lines: () => 1 }, now: () => t + 400_000, globalExcludes: null });
    const recorder = new WorkroomPhoneTurnsRecorder();
    const A = 'session-mr2a-0001', B = 'session-mr2b-0002', C = 'session-mr2c-0003';
    for (let i = 1; i <= 3; i++) {
      const at = t + i * 10_000;
      recorder.request(A, `요청 ${i}`, at);
      recorder.observe({ sessionId: A, state: 'working', since: at + 10, turn: i, exact: true } as never);
      recorder.observe({ sessionId: A, state: 'turn-finished', since: at + 5000, turn: i, exact: true } as never);
      recorder.answer(A, i, '가'.repeat(800));
    }
    // The live session: one turn whose exact end's git picture hangs (a slow repository, or a queue behind other sessions).
    recorder.observe({ sessionId: C, state: 'working', since: t + 300_000, turn: 1, exact: true } as never);
    changes.observe(C, '/x', { state: 'working', since: t + 300_000, exact: true });
    await changes.read(C);
    started = true;
    recorder.observe({ sessionId: C, state: 'turn-finished', since: t + 305_000, turn: 1, exact: true } as never);
    changes.observe(C, '/x', { state: 'turn-finished', since: t + 305_000, exact: true });
    const iso = (ms: number) => new Date(ms).toISOString();
    const all = [
      { sessionId: A, createdAt: iso(t), endedAt: iso(t + 100_000), state: 'ended' },
      { sessionId: B, createdAt: iso(t + 200_000), endedAt: iso(t + 250_000), state: 'ended' },
      { sessionId: C, createdAt: iso(t + 299_000), endedAt: null, state: 'running' },
    ];
    let storedB: WorkroomHistoryTurnRow[] = [];
    const sources = {
      memory: async (id: string) => recorder.history(id, await changes.read(id)),
      held: (id: string) => recorder.held(id),
      stored: async (segment: { sessionId: string }) => segment.sessionId === B && storedB.length ? { state: 'ok' as const, turns: storedB } : { state: 'none' as const },
    };
    const page = async (before: string, until?: number) => {
      const from = performance.now();
      const result = await assembleWorkroomHistoryTurns({ conversation, segments: all, sources, fit: WORKROOM_HISTORY_TURNS_PHONE_FIT, now: t + 400_000, before, ...(until !== undefined ? { until } : {}) });
      normalizeWorkroomHistoryTurns(result, WORKROOM_HISTORY_TURNS_PHONE_FIT);
      return { result, ms: performance.now() - from, turns: result.segments.flatMap(s => s.turns) };
    };
    try {
      // Before the live session: C has a turn, so A's newest turn is not the conversation's latest (480 B).
      const older = await page(workroomHistoryTurnsCursor(2, 0));
      expect(older.ms).toBeLessThan(1000);
      expect(older.turns.length).toBe(3);
      expect(older.turns.every(turn => turn.answerTruncated)).toBe(true);
      // Only the segments before C (a resumed session's view): B has nothing, so A's newest turn is the latest (2,400 B)…
      const latest = await page(workroomHistoryTurnsCursor(1, 0), 2);
      expect(latest.ms).toBeLessThan(1000);
      expect(latest.turns.at(-1)!.answerTruncated).toBe(false);
      expect(workroomReplyWireBytes(latest.turns.at(-1)!.answer!)).toBe(2400);
      // …unless the store kept a turn of B that this boot's memory never saw.
      storedB = [{ request: '저장된 요청', startedAt: t + 210_000, endedAt: t + 215_000, endExact: true, outcome: 'finished', files: null, answer: '저장된 답' }];
      expect((await page(workroomHistoryTurnsCursor(1, 0), 2)).turns.every(turn => turn.answerTruncated)).toBe(true);
    } finally { gate.release?.({ code: null, stdout: '', timedOut: true }); }
  });
  test('`until` keeps only the segments before a resumed session', async () => {
    const page = await assembleWorkroomHistoryTurns({ conversation, segments, sources, fit: WORKROOM_HISTORY_TURNS_PHONE_FIT, now: 3_000_000, until: 1 });
    expect(page.segments.map(s => s.startedAt)).toEqual([1_000_000]);
  });
});
