import {afterEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OpsRequestStore} from '../src/opsRequestStore';
import {OPS_QUESTION_STALL_MS, OPS_REQUEST_ABANDONED_MS, OPS_REQUEST_ATTENTION_ABANDONED_MS, OpsRequestHost} from '../src/opsRequestHost';
import {OPS_EXTERNAL_QUESTION_ACCESS, normalizeOpsReceipt} from '../src/opsRequestProtocol';
import {opsFanoutText} from '../src/opsRequestFanout';
import {OPS_ATTENTION_ABANDONED_MESSAGES, OPS_ATTENTION_KINDS, OPS_ATTENTION_MESSAGES, OPS_ATTENTION_QUIET_MESSAGE, OPS_QUESTION_STALL_MESSAGES,
  OPS_QUESTION_STALL_OPEN_MESSAGES, opsAttentionReason, opsWorkerScreenVerdict, withOpsAttention, type OpsAttentionKind} from '../src/opsAttention';
import type {AiTerminalSummary} from '../src/aiTerminalProtocol';

/**
 * 2026-12-11, cross-device P0 (docs/claude/community.md 「OPS 작업자가 받는 기기의 줄을 막지 않는다」): a read-only question sent to
 * 3호 stopped its Codex worker 32 s after start and held the whole OPS queue. No worker may stall a receiver's queue, and none of
 * these bounds ever presses a key — the host has no key path at all; it only reads the screen, writes the receipt and may close.
 */
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });
const origin = {endpointId: '30000000-0000-4000-8000-000000000009', deviceId: 'source-device', name: '1호 · Claude'};
const provider = {read: async () => Buffer.alloc(32, 5), create: async () => Buffer.alloc(32, 5)};

function receiver() {
  const dir = mkdtempSync(join(tmpdir(), 'atz-ops-no-stall-'));roots.push(dir);
  const store = new OpsRequestStore(dir, provider);
  let now = 1000, lastOutputAt: number | null = null;
  const screen: {awaitingAnswer: boolean; attention?: OpsAttentionKind} = {awaitingAnswer: false};
  const launches: {prompt: string; access?: string}[] = [], closed: string[] = [], typed = new Set<string>();
  // `typeAfter(n)`: a person types into the session right after the host's n-th revision read from now on.
  let typeAfter: {id: string; left: number} | null = null;
  const host = new OpsRequestHost({store, binding: () => ({scope: 'scope-no-stall', targetId: 'registered_ops', agent: 'codex'}), peerActive: async () => true,
    start: async input => {launches.push(input);return {id: 'session_' + launches.length, targetId: input.targetId, agent: input.agent, state: 'running',
      createdAt: new Date(now).toISOString(), exitCode: null, cols: 100, rows: 28} as AiTerminalSummary;},
    inspect: async () => ({state: 'running', ...screen, lastOutputAt}),
    revision: id => {
      const value = typed.has(id) ? 1 : 0;
      if (typeAfter?.id === id && --typeAfter.left === 0) {typed.add(id);typeAfter = null;}
      return value;
    }, close: async id => {closed.push(id);}, now: () => now});
  const status = (requestId: string) => host.readReceivedReceipt(requestId, origin.deviceId);
  const submit = async (question: boolean) => {
    const requestId = crypto.randomUUID();
    await host.receive({kind: 'ops-request', operation: 'submit', requestId, text: question ? opsFanoutText('3호는 지금 무엇을 하나요?') : '상태 확인',
      ...(question ? {access: OPS_EXTERNAL_QUESTION_ACCESS} : {})}, origin);
    return requestId;
  };
  return {host, store, screen, launches, closed, typed, status, submit, typeAfter: (id: string, left: number) => {typeAfter = {id, left};}, advance: (ms: number) => {now += ms;}, output: () => {lastOutputAt = now;}};
}

describe('a question worker never waits for a person', () => {
  test.each(OPS_ATTENTION_KINDS.filter(kind => kind !== 'unreadable'))('at a %s screen it fails after two minutes, its untouched session closes and the queue moves on', async kind => {
    const r = receiver();
    const question = await r.submit(true), next = await r.submit(false);
    await r.host.tick();expect(r.launches).toHaveLength(1);
    r.screen.awaitingAnswer = true;r.screen.attention = kind;
    r.advance(3000);await r.host.tick();
    r.advance(OPS_QUESTION_STALL_MS - 1);await r.host.tick();
    expect(await r.status(question)).toMatchObject({state: 'needs-attention', message: OPS_ATTENTION_MESSAGES[kind]});
    expect(r.closed).toEqual([]);
    r.advance(1);await r.host.tick();
    const failed = await r.status(question);
    expect(failed).toMatchObject({state: 'failed', message: OPS_QUESTION_STALL_MESSAGES[kind]});
    expect(normalizeOpsReceipt(failed).state).toBe('failed');
    // The sender reads the kind; the screen's own words never travel.
    expect(opsAttentionReason(failed)).toBe(kind);
    expect(withOpsAttention<Record<string, unknown>>({receipt: failed})).toEqual({receipt: failed, attention: kind});
    expect(r.closed).toEqual(['session_1']);
    // The queue moves on at once, and the closed worker is never retired a second time.
    r.screen.awaitingAnswer = false;delete r.screen.attention;r.output();
    await r.host.tick();expect(r.launches).toHaveLength(2);
    r.advance(16_000);await r.host.tick();await r.host.tick();
    expect(r.closed).toEqual(['session_1']);
    expect(['starting', 'running']).toContain((await r.status(next)).state);
    // Not retried: the question ran once.
    expect(r.launches.filter(l => l.access === OPS_EXTERNAL_QUESTION_ACCESS)).toHaveLength(1);
  });

  test('a session a person typed into fails the same way but stays open for that person', async () => {
    const r = receiver();
    const question = await r.submit(true);
    await r.host.tick();r.typed.add('session_1');
    r.screen.awaitingAnswer = true;r.screen.attention = 'approval';
    r.advance(3000);await r.host.tick();r.advance(OPS_QUESTION_STALL_MS);await r.host.tick();
    // The receipt says the Workroom was left open, not that it was closed, and the sender still reads the kind.
    const failed = await r.status(question);
    expect(failed).toMatchObject({state: 'failed', message: OPS_QUESTION_STALL_OPEN_MESSAGES.approval});
    expect(failed.message).not.toContain('닫아');
    expect(opsAttentionReason(failed)).toBe('approval');
    r.advance(16_000);await r.host.tick();await r.host.tick();
    expect(r.closed).toEqual([]);
  });

  test('a person who types after the stall is decided but before the close keeps the session, and the receipt says so', async () => {
    const r = receiver();
    const question = await r.submit(true);
    await r.host.tick();
    r.screen.awaitingAnswer = true;r.screen.attention = 'question';
    r.advance(3000);await r.host.tick();r.advance(OPS_QUESTION_STALL_MS);
    // The first read (before the lock) still sees the untouched session; the person types right after it.
    r.typeAfter('session_1', 1);
    await r.host.tick();
    expect(r.closed).toEqual([]);
    const failed = await r.status(question);
    expect(failed).toMatchObject({state: 'failed', message: OPS_QUESTION_STALL_OPEN_MESSAGES.question});
    expect(opsAttentionReason(failed)).toBe('question');
    // Never closed later either: the person owns it now.
    r.advance(16_000);await r.host.tick();await r.host.tick();
    expect(r.closed).toEqual([]);
  });

  test('an unreadable screen with no output fails it after two minutes; output keeps it running', async () => {
    const r = receiver();
    const question = await r.submit(true);
    await r.host.tick();
    r.screen.attention = 'unreadable';
    // Printing output: a screen capture gap is not a stall.
    for (let i = 0; i < 6; i++) {r.advance(60_000);r.output();await r.host.tick();}
    expect((await r.status(question)).state).toBe('running');expect(r.closed).toEqual([]);
    r.advance(OPS_QUESTION_STALL_MS - 1);await r.host.tick();expect((await r.status(question)).state).toBe('running');
    r.advance(1);await r.host.tick();
    const failed = await r.status(question);
    expect(failed).toMatchObject({state: 'failed', message: OPS_QUESTION_STALL_MESSAGES.unreadable});
    expect(opsAttentionReason(failed)).toBe('unreadable');
    expect(r.closed).toEqual(['session_1']);
  });
});

describe('an unreadable screen is its own kind, not 「waiting for an answer」', () => {
  test('inspect reports no screen as unreadable without awaitingAnswer; a readable screen keeps its verdict', () => {
    expect(opsWorkerScreenVerdict(null)).toEqual({awaitingAnswer: false, attention: 'unreadable'});
    expect(opsWorkerScreenVerdict(undefined)).toEqual({awaitingAnswer: false, attention: 'unreadable'});
    expect(opsWorkerScreenVerdict(['⏺ Bash(rm -rf build)', ' Do you want to proceed?', ' ❯ 1. Yes', '2. No, and tell Claude what to do differently (esc)']))
      .toEqual({awaitingAnswer: true, attention: 'approval'});
    expect(opsWorkerScreenVerdict(['⏺ 끝났습니다.', '>', '? for shortcuts'])).toEqual({awaitingAnswer: false});
  });

  test('the sidecar inspect uses that verdict', () => {
    const source = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
    const inspect = source.slice(source.indexOf('  inspect:async(sessionId,targetId)=>{'), source.indexOf('  thread:async({threadId'));
    expect(inspect).toContain('opsWorkerScreenVerdict(screen?.rows??null)');
    expect(inspect).not.toContain('awaitingAnswer:attention!==null');
  });

  test('an ordinary worker on an unreadable screen is bounded by its output: it says so when quiet and gives the queue back at 60 minutes', async () => {
    const r = receiver();
    const task = await r.submit(false), next = await r.submit(false);
    await r.host.tick();r.screen.attention = 'unreadable';
    r.advance(9 * 60_000);await r.host.tick();expect((await r.status(task)).state).toBe('running');
    r.advance(60_000);await r.host.tick();
    const quiet = await r.status(task);
    expect(quiet).toMatchObject({state: 'needs-attention', message: OPS_ATTENTION_MESSAGES.unreadable});
    expect(opsAttentionReason(quiet)).toBe('unreadable');
    r.advance(51 * 60_000);await r.host.tick();
    expect((await r.status(task)).state).toBe('unknown');
    await r.host.tick();expect(r.launches).toHaveLength(2);expect((await r.status(next)).state).not.toBe('queued');
    expect(r.closed).toEqual([]);
  });

  test('an inspect that still reports awaitingAnswer with no screen kind keeps the waiting behaviour, now bounded at 30 minutes', async () => {
    const r = receiver();
    const task = await r.submit(false);
    await r.host.tick();r.screen.awaitingAnswer = true;r.screen.attention = 'unreadable';
    r.advance(3000);await r.host.tick();
    expect(await r.status(task)).toMatchObject({state: 'needs-attention', message: OPS_ATTENTION_MESSAGES.unreadable});
    r.advance(OPS_REQUEST_ATTENTION_ABANDONED_MS);await r.host.tick();
    const given = await r.status(task);
    expect(given).toMatchObject({state: 'unknown', message: OPS_ATTENTION_ABANDONED_MESSAGES.unreadable});
    expect(opsAttentionReason(given)).toBe('unreadable');
    expect(r.closed).toEqual([]);
  });
});

test('every no-stall sentence is fixed, distinct, carries no screen text and fits the receipt', () => {
  const all = [...OPS_ATTENTION_KINDS.flatMap(kind => [OPS_ATTENTION_MESSAGES[kind], OPS_QUESTION_STALL_MESSAGES[kind], OPS_QUESTION_STALL_OPEN_MESSAGES[kind],
    OPS_ATTENTION_ABANDONED_MESSAGES[kind]]), OPS_ATTENTION_QUIET_MESSAGE];
  expect(new Set(all).size).toBe(all.length);
  for (const sentence of all) {expect(new TextEncoder().encode(sentence).length).toBeLessThanOrEqual(1200);expect(sentence).not.toMatch(/[\x00-\x1f]/);}
  const at = {version: 'ops-request-v1', requestId: crypto.randomUUID(), createdAt: 1, updatedAt: 2, windowOpened: true} as const;
  // Only the exact sentences map back to a kind; another failure or unknown says nothing.
  expect(opsAttentionReason({...at, state: 'failed', message: '다른 실패'})).toBeUndefined();
  expect(opsAttentionReason({...at, state: 'unknown', message: OPS_QUESTION_STALL_MESSAGES.trust})).toBeUndefined();
  expect(opsAttentionReason({...at, state: 'failed', message: OPS_ATTENTION_ABANDONED_MESSAGES.trust})).toBeUndefined();
  expect(opsAttentionReason({...at, state: 'completed', message: OPS_QUESTION_STALL_MESSAGES.trust} as never)).toBeUndefined();
  for (const kind of OPS_ATTENTION_KINDS) {
    expect(opsAttentionReason({...at, state: 'failed', message: OPS_QUESTION_STALL_OPEN_MESSAGES[kind]})).toBe(kind);
    expect(opsAttentionReason({...at, state: 'unknown', message: OPS_QUESTION_STALL_OPEN_MESSAGES[kind]})).toBeUndefined();
    // Only the closed variant says it closed the Workroom; the open one says it left it.
    expect(OPS_QUESTION_STALL_MESSAGES[kind]).toContain('닫아');
    expect(OPS_QUESTION_STALL_OPEN_MESSAGES[kind]).toContain('닫지 않고');
  }
});

test('a waiting sentence never says the queue is held until the task ends: the hold is bounded', () => {
  for (const kind of OPS_ATTENTION_KINDS) {
    expect(OPS_ATTENTION_MESSAGES[kind]).not.toContain('끝날 때까지');
    expect(OPS_ATTENTION_MESSAGES[kind]).toContain('다음 작업에 차례를 넘기고');
  }
  for (const kind of ['trust', 'approval', 'question'] as const) expect(OPS_ATTENTION_MESSAGES[kind]).toContain(`${OPS_REQUEST_ATTENTION_ABANDONED_MS / 60_000}분`);
  expect(OPS_ATTENTION_MESSAGES.unreadable).toContain(`${OPS_REQUEST_ABANDONED_MS / 60_000}분`);
});
