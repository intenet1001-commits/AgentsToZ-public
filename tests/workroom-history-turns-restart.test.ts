/**
 * M5 (⑧ 지난 세션 다시 열기): a simulated app restart and a simulated Mac reboot, end to end on the Mac side.
 * Real SQLite journals in a temp folder, an injected clock, an injected `alive(pid)` and an injected `osBootedAt`. No CLI,
 * app, real Keychain, tmutil, phone or network.
 *
 * M5-1: a reboot is told from the computer's start time and this process's own pid, not from a heartbeat alone — so the
 * restart offer is there on the first screen after a reboot even when a recycled pid answers.
 * M5-6: with the encrypted turn store (a fake Keychain that survives both, and can be locked after the reboot), the earlier
 * turns come back after either; an unclean exit loses only the transitions gathered for the 5 s batch.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { WorkroomConversationService } from '../src/workroomConversationService';
import { WorkroomPhoneTurnsRecorder } from '../src/workroomPhoneTurnsRecorder';
import { WorkroomTurnSink, WorkroomTurnStore } from '../src/workroomTurnStore';
import type { PromptGuideKeyProvider } from '../src/promptGuideKeyProvider';
import { WorkroomConversationJournal, workroomOsBootedAt, type WorkroomJournalOptions } from '../src/workroomConversationJournal';
import { workroomSessionContext } from '../src/workroomConversationIdentity';
import type { WorkroomSessionContext } from '../src/workroomConversationHost';
import type { AiTerminalAgent } from '../src/aiTerminalProtocol';

const BOOT_A = 'boot-aaaa-0001', BOOT_B = 'boot-bbbb-0002';
const directories: string[] = [];
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const c of closers.splice(0).reverse()) { try { await c(); } catch { /* already closed */ } } for (const d of directories.splice(0)) rmSync(d, { recursive: true, force: true }); });

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workroom-turns-restart-'))); directories.push(root);
  const cwd = join(root, 'project'); mkdirSync(cwd);
  const env = { HOME: root, CLAUDE_CONFIG_DIR: join(root, '.claude'), CODEX_HOME: join(root, '.codex') };
  let clock = Date.parse('2026-12-04T05:00:00.000Z');
  const now = () => new Date(clock).toISOString();
  const context = (agent: AiTerminalAgent = 'claude', extra: Partial<WorkroomSessionContext> = {}): WorkroomSessionContext => {
    const summary = { id: randomUUID(), targetId: 'project-target-001', agent, state: 'running' as const, createdAt: now(), exitCode: null, cols: 100, rows: 30, accountId: 'host-default' };
    return { ...workroomSessionContext(summary, cwd, env, false, agent === 'claude' ? summary.id : undefined), ...extra };
  };
  const open = (bootId: string, options: WorkroomJournalOptions = {}) => {
    const journal = new WorkroomConversationJournal(root, now, bootId, { build: '700', pid: 4_000_000, alive: () => false, osBootedAt: () => clock - 86_400_000, ...options });
    closers.push(() => journal.close());
    return journal;
  };
  return { root, cwd, env, context, open, now, advance: (ms: number) => { clock += ms; }, at: () => clock };
}

describe('M5-1 — a reboot ends the earlier boot at once', () => {
  test('a boot opened before the computer started is gone even when its recycled pid answers', () => {
    const f = fixture(), a = f.open(BOOT_A, { pid: 4_100_001 }), r = a.started(f.context());
    // Rebooted 30 s after boot A opened; the new sidecar looks 10 s after its last heartbeat (well inside 150 s).
    const rebootAt = f.at() + 30_000;
    f.advance(10_000);
    const b = f.open(BOOT_B, { pid: 4_100_002, alive: () => true, osBootedAt: () => rebootAt });
    expect(b.get(r.id).state).toBe('detached');
    expect(b.restartOffer()!.conversationIds).toEqual([r.id]);
  });
  test('another boot recorded under this very pid is not this process: it ended', () => {
    const f = fixture(), a = f.open(BOOT_A, { pid: 4_100_003 }), r = a.started(f.context());
    f.advance(5_000);
    // Same pid, another boot id, the computer started long before both (no reboot visible): still not alive.
    const b = f.open(BOOT_B, { pid: 4_100_003, alive: () => true });
    expect(b.get(r.id).state).toBe('detached');
    expect(b.restartOffer()!.conversationIds).toEqual([r.id]);
  });
  test('control: without a reboot and with another pid, a fresh boot stays alive until 150 s pass', () => {
    const f = fixture(), a = f.open(BOOT_A, { pid: 4_100_004 }), r = a.started(f.context());
    f.advance(10_000);
    const b = f.open(BOOT_B, { pid: 4_100_005, alive: pid => pid === 4_100_004 });
    expect(b.get(r.id).state).toBe('running');
    expect(b.restartOffer()).toBeNull();
    f.advance(141_000); b.detachStale();
    expect(b.get(r.id).state).toBe('detached');
  });
  test('an unknown start time (null or a throw) falls back to the heartbeat rule', () => {
    const f = fixture(), a = f.open(BOOT_A, { pid: 4_100_006 }), r = a.started(f.context());
    f.advance(10_000);
    const b = f.open(BOOT_B, { pid: 4_100_007, alive: () => true, osBootedAt: () => null });
    expect(b.get(r.id).state).toBe('running');
    const c = f.open('boot-cccc-0003', { pid: 4_100_008, alive: () => true, osBootedAt: () => { throw new Error('no uptime'); } });
    expect(c.get(r.id).state).toBe('running');
  });
  test('the default start time is the clock minus the uptime, rounded down to 10 s, and never in the future', () => {
    const now = Date.parse('2026-12-06T00:00:07.000Z'), booted = workroomOsBootedAt(now);
    expect(booted).not.toBeNull();
    expect(booted! % 10_000).toBe(0);
    expect(booted!).toBeLessThanOrEqual(now);
  });
});

// ---- M5-6: the encrypted turn store across an app restart (§10.2) and a Mac reboot (§10.3) ----

const DAY = 24 * 3600_000;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
/** The Keychain survives the restart and the reboot; it can be locked after a reboot. */
function keychain() {
  const slot = { key: randomBytes(32) as Buffer | null, locked: false, creates: 0 };
  const keys: PromptGuideKeyProvider = {
    async read() { if (slot.locked) throw new Error('locked'); return slot.key ? Buffer.from(slot.key) : null; },
    async create() { slot.creates++; slot.key = randomBytes(32); return Buffer.from(slot.key); },
  };
  return { slot, keys };
}
/** One sidecar boot over the same folder: journal, store, sink, recorder (this boot's memory) and service. */
function boot(f: ReturnType<typeof fixture>, bootId: string, keys: PromptGuideKeyProvider | null, options: WorkroomJournalOptions = {}) {
  const journal = f.open(bootId, options);
  const store = keys ? new WorkroomTurnStore({ appDataDir: f.root, keys, now: f.at, platform: 'darwin', tmutil: async () => ({ ok: true, stdout: '' }), pruneEveryMs: 0 }) : null;
  let recorder!: WorkroomPhoneTurnsRecorder;
  let service!: WorkroomConversationService;
  // A long batch: the transitions it gathers are exactly what an unclean exit loses.
  const sink = store ? new WorkroomTurnSink({ store, segment: id => service.turnSegment(id), turns: async id => recorder.history(id), batchMs: 3600_000, followUpMs: [3600_000] }) : null;
  recorder = new WorkroomPhoneTurnsRecorder(sink ? (id, urgent, ended) => sink.notify(id, urgent, ended) : undefined);
  service = new WorkroomConversationService({ appDataDir: f.root, journal, platform: 'darwin', contexts: () => [], tickMs: 0, now: f.at,
    prepare: async () => { throw new Error('unused'); }, launch: async () => { throw new Error('unused'); },
    historyTurns: { memory: async id => recorder.history(id), ...(store ? { stored: segment => store.read(segment) } : {}) } });
  const clean = async () => { sink?.close(); store?.close(); await service.shutdown(); journal.close(); };
  closers.push(() => { sink?.close(); store?.close(); });
  return { journal, store, sink, recorder, service, clean };
}
/** Three turns: two finished with answers, the third asked and working when the app goes. */
async function threeTurns(f: ReturnType<typeof fixture>, b: ReturnType<typeof boot>, sessionId: string) {
  for (let i = 1; i <= 3; i++) {
    const at = f.at(); f.advance(1000);
    b.recorder.request(sessionId, `요청 ${i}\n둘째 줄`, at);
    b.recorder.observe({ sessionId, state: 'working', since: at + 10, turn: i, exact: true } as any);
    if (i < 3) {
      f.advance(5000);
      b.recorder.observe({ sessionId, state: 'turn-finished', since: f.at(), turn: i, exact: true } as any);
      b.recorder.answer(sessionId, i, `답 ${i}`);
      f.advance(1000);
    }
    await tick();
  }
  // A transition inside the third turn, gathered for the 5 s batch: an unclean exit loses it, and only it.
  b.recorder.observe({ sessionId, state: 'working', since: f.at(), turn: 3, exact: false } as any);
}

describe('§10.2 — an app restart keeps the earlier turns', () => {
  for (const exit of ['unclean', 'clean'] as const) {
    test(`after an ${exit} exit, the conversation's 3 turns and 2 answers come back; a resumed session asks only for what came before it`, async () => {
      const f = fixture(), kc = keychain();
      const a = boot(f, BOOT_A, kc.keys, { pid: 4_200_001 });
      const s1 = f.context(); a.service.started(s1);
      const conversationId = a.journal.forSession(s1.summary.id)!.id;
      await threeTurns(f, a, s1.summary.id);
      // Unclean: the references are dropped, nothing closed or awaited (the parent-exit path's process.exit()).
      if (exit === 'clean') await a.clean();
      f.advance(10_000);
      const b = boot(f, BOOT_B, kc.keys, { pid: 4_200_002, alive: () => false });
      expect(b.journal.get(conversationId).state).toBe('detached');
      expect(b.journal.restartOffer()!.conversationIds).toEqual([conversationId]);
      const turns = await b.service.historyTurns(conversationId);
      expect(turns.segments).toHaveLength(1);
      const [segment] = turns.segments;
      expect([segment!.source, segment!.missing]).toEqual(['recorded', null]);
      expect(segment!.turns.map(t => [t.request, t.answer, t.outcome])).toEqual([['요청 1', '답 1', 'finished'], ['요청 2', '답 2', 'finished'], ['요청 3', null, null]]);
      // Resumed: a new segment of the same conversation, with a turn in this boot's memory.
      f.advance(60_000);
      const s2 = f.context(); b.service.started(s2, conversationId);
      b.recorder.request(s2.summary.id, '이어서 요청', f.at());
      b.recorder.observe({ sessionId: s2.summary.id, state: 'working', since: f.at() + 10, turn: 1, exact: true } as any);
      const before = await b.service.historyTurns(conversationId, { untilSession: s2.summary.id });
      expect(before.segments.map(s => s.turns.length)).toEqual([3]);
      const whole = await b.service.historyTurns(conversationId);
      expect(whole.segments.map(s => [s.source, s.turns.map(t => t.request)])).toEqual([['recorded', ['요청 1', '요청 2', '요청 3']], ['recorded', ['이어서 요청']]]);
      expect(kc.slot.creates).toBe(0);
    });
  }
  test('without the store (a build with M5-2 only), the same restart says «not recorded», without an error', async () => {
    const f = fixture();
    const a = boot(f, BOOT_A, null, { pid: 4_200_003 });
    const s1 = f.context(); a.service.started(s1);
    const conversationId = a.journal.forSession(s1.summary.id)!.id;
    await threeTurns(f, a, s1.summary.id);
    f.advance(10_000);
    const b = boot(f, BOOT_B, null, { pid: 4_200_004, alive: () => false });
    const turns = await b.service.historyTurns(conversationId);
    expect(turns.segments.map(s => [s.source, s.missing, s.turns.length])).toEqual([['missing', 'not-recorded', 0]]);
  });
});

describe('§10.3 — a Mac reboot', () => {
  test('a locked Keychain after the reboot says «locked» without making a key or touching the file; unlocked, the turns are back', async () => {
    const f = fixture(), kc = keychain();
    const a = boot(f, BOOT_A, kc.keys, { pid: 4_300_001 });
    const s1 = f.context(); a.service.started(s1);
    const conversationId = a.journal.forSession(s1.summary.id)!.id;
    await threeTurns(f, a, s1.summary.id);
    await tick();
    const rebootAt = f.at() + 20_000;
    f.advance(30_000);
    kc.slot.locked = true;
    const file = join(f.root, 'workroom-turns-v1', 'turns.sqlite');
    const sha = () => createHash('sha256').update(readFileSync(file)).digest('hex');
    const before = sha();
    // The recycled pid answers; the start time tells the reboot (M5-1).
    const b = boot(f, BOOT_B, kc.keys, { pid: 4_300_001, alive: () => true, osBootedAt: () => rebootAt });
    expect(b.journal.get(conversationId).state).toBe('detached');
    expect(b.journal.restartOffer()!.conversationIds).toEqual([conversationId]);
    const locked = await b.service.historyTurns(conversationId);
    expect(locked.segments.map(s => [s.source, s.missing])).toEqual([['missing', 'locked']]);
    expect(kc.slot.creates).toBe(0);
    expect(sha()).toBe(before);
    kc.slot.locked = false;
    f.advance(61_000); // the store waits a minute before asking a refused Keychain again
    const open = await b.service.historyTurns(conversationId);
    expect(open.segments.map(s => [s.source, s.turns.length])).toEqual([['recorded', 3]]);
  });
  test('rebooted 15 days later: opening prunes, and the segment says «expired»', async () => {
    const f = fixture(), kc = keychain();
    const a = boot(f, BOOT_A, kc.keys, { pid: 4_300_002 });
    const s1 = f.context(); a.service.started(s1);
    const conversationId = a.journal.forSession(s1.summary.id)!.id;
    await threeTurns(f, a, s1.summary.id);
    await tick();
    const rebootAt = f.at() + 15 * DAY - 60_000;
    f.advance(15 * DAY);
    const b = boot(f, BOOT_B, kc.keys, { pid: 4_300_003, alive: () => true, osBootedAt: () => rebootAt });
    const turns = await b.service.historyTurns(conversationId);
    expect(turns.segments.map(s => [s.source, s.missing])).toEqual([['missing', 'expired']]);
    const db = new Database(join(f.root, 'workroom-turns-v1', 'turns.sqlite'), { readonly: true });
    expect((db.query('SELECT COUNT(*) AS n FROM turn_rows').get() as { n: number }).n).toBe(0);
    db.close();
  });
});
