import {afterEach, expect, test} from 'bun:test';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {WorkroomActivityCursor, WorkroomActivityEvent, WorkroomActivityPage} from '../src/aiTerminalActivity';
import {
  WORKROOM_PUSH_FILE, WORKROOM_PUSH_MAX_AGE_MS, WORKROOM_PUSH_OUTBOX_LIMIT, WorkroomPushHost, workroomPushKind, workroomPushSession,
} from '../src/workroomPushHost';
import {workroomPushLabel, workroomPushNote, type WorkroomPushHandoff} from '../src/workroomPush';
import {weeklyUsagePushNote} from '../src/weeklyUsagePush';

test('the Workroom switch has its own status line, never the weekly alerts wording', () => {
  const states = [
    {enabled: true, screen: {state: 'on' as const, devices: 2}},
    {enabled: true, screen: {state: 'waiting' as const, devices: 0}},
    {enabled: true, screen: {state: 'off' as const, devices: 3}},
    {enabled: true, screen: {state: 'missing' as const}},
  ];
  for (const status of states) {
    const note = workroomPushNote(status as never);
    expect(note).toContain('워크룸 알림');
    expect(note).not.toBe(weeklyUsagePushNote(status as never));
  }
  expect(workroomPushNote(states[0] as never)).toBe('워크룸 알림을 iPhone 앱으로 보냅니다 · 등록 기기 2대');
});
import golden from './fixtures/workroom-notify-golden.json';

// Workroom push, the Mac side (docs/claude/workroom.md 「워크룸 푸시」): the one notify policy decides, the host stores the
// (session, turn, kind) key durably, then writes one outbox file AgentsToZ Screen signs and sends. Off by default.
const vectors = JSON.parse(readFileSync(new URL('../native/screen-control/Tests/PushContract/vectors.json', import.meta.url), 'utf8'));
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, {recursive: true, force: true}); });
function tempRoot() {
  const base = mkdtempSync(join(tmpdir(), 'wr-push-'));
  roots.push(base);
  return join(base, 'workroom-push');
}

/** A fake activity log: a reset for a missing or foreign cursor, else the queued events. */
class FakeBoard {
  bootId = 'boot-1';
  seq = 0;
  queued: WorkroomActivityEvent[] = [];
  push(event: Omit<WorkroomActivityEvent, 'seq' | 'targetId' | 'agent' | 'source'> & {targetId?: string}) {
    this.queued.push({source: 'screen', agent: 'claude', targetId: 'target-1', ...event, seq: ++this.seq} as WorkroomActivityEvent);
  }
  restart() { this.bootId = `boot-${Math.random()}`; this.queued = []; }
  activityEvents(after?: WorkroomActivityCursor): WorkroomActivityPage {
    const reset = !after || after.bootId !== this.bootId;
    const events = reset ? [] : this.queued.filter(e => e.seq > after!.seq);
    return {bootId: this.bootId, cursor: this.seq, reset, sessions: [], events};
  }
}

function host(root: string, clock: {now: number}, extra: Partial<ConstructorParameters<typeof WorkroomPushHost>[0]> = {}) {
  return new WorkroomPushHost({root, now: () => clock.now, label: () => '포트관리기', ...extra});
}
const outboxFiles = (h: WorkroomPushHost) => existsSync(h.outbox) ? readdirSync(h.outbox).filter(n => !n.startsWith('.')).sort() : [];
const outboxHandoffs = (h: WorkroomPushHost) => outboxFiles(h).map(n => JSON.parse(readFileSync(join(h.outbox, n), 'utf8')) as WorkroomPushHandoff);

test('off by default: nothing is stepped or written, and a damaged file stays off', async () => {
  const root = tempRoot(), clock = {now: 1_800_000_000_000}, board = new FakeBoard(), h = host(root, clock);
  expect((await h.status()).enabled).toBe(false);
  await h.poll(board);
  board.push({sessionId: 's1', state: 'needs-answer', since: clock.now, turn: 1, exact: false});
  expect(await h.poll(board)).toEqual([]);
  expect(existsSync(h.outbox)).toBe(false);
  expect(existsSync(join(root, WORKROOM_PUSH_FILE))).toBe(false);
  mkdirSync(root, {mode: 0o700});
  writeFileSync(join(root, WORKROOM_PUSH_FILE), '{"version":1,"enabled":"yes","sent":[]}');
  expect((await host(root, clock).status()).enabled).toBe(false);
});

test('on: one 0600 file per notice, written by rename, after its key is stored; the vector hand-off shape', async () => {
  const root = tempRoot(), clock = {now: 1_800_000_000_000}, board = new FakeBoard(), h = host(root, clock);
  await h.setEnabled(true);
  await h.poll(board); // the first read is a reset: nothing announced from it
  board.push({sessionId: 'wr-vector-session', state: 'needs-answer', since: clock.now, turn: 7, exact: false});
  const released = await h.poll(board);
  expect(released.map(n => n.kind)).toEqual(['needs-answer']);
  const [name] = outboxFiles(h);
  expect(name).toMatch(/^1800000000000-needs-answer-[0-9a-f]{8}\.json$/);
  expect(statSync(join(h.outbox, name!)).mode & 0o777).toBe(0o600);
  expect(statSync(h.outbox).mode & 0o777).toBe(0o700);
  expect(readdirSync(h.outbox).filter(n => n.endsWith('.tmp'))).toEqual([]);
  const text = readFileSync(join(h.outbox, name!), 'utf8');
  // Byte for byte what Swift's WorkroomActivityHandoff.decode is checked against, apart from the time.
  expect(text).toBe(vectors.workroomActivity.handoff.replace(String(vectors.eventAt), String(clock.now)));
  expect(workroomPushSession('wr-vector-session')).toBe(vectors.workroomActivity.session);
  const stored = JSON.parse(readFileSync(join(root, WORKROOM_PUSH_FILE), 'utf8'));
  expect(stored).toEqual({version: 1, enabled: true, sent: [`${vectors.workroomActivity.session}|7|needs-answer`]});
  // No session ID, path, prompt or screen text in the file.
  expect(text).not.toContain('wr-vector-session');
  expect(Object.keys(JSON.parse(text))).toEqual(['version', 'kind', 'session', 'turn', 'label', 'observedAt']);
});

test('state before outbox: a failed store writes no file; a failed hand-off is not retried', async () => {
  const root = tempRoot(), clock = {now: 1_800_000_000_000}, board = new FakeBoard();
  const delivered: WorkroomPushHandoff[] = [];
  const h = host(root, clock, {deliver: d => delivered.push(d)});
  await h.setEnabled(true);
  await h.poll(board);
  chmodSync(root, 0o500); // the state file cannot be replaced
  board.push({sessionId: 's1', state: 'needs-answer', since: clock.now, turn: 1, exact: false});
  try { await h.poll(board); } finally { chmodSync(root, 0o700); }
  expect(delivered).toEqual([]);
  // A hand-off that throws is logged and lost, never tried again.
  const logs: string[] = [];
  let calls = 0;
  const failing = host(root, clock, {deliver: () => { calls++; throw Error('boom'); }, log: m => logs.push(m)});
  await failing.poll(board);
  board.push({sessionId: 's2', state: 'needs-answer', since: clock.now, turn: 3, exact: false});
  await failing.poll(board);
  clock.now += 60_000;
  await failing.poll(board);
  expect([calls, logs.length]).toEqual([1, 1]);
});

test('exactly one push per (session, turn, kind), also across a restart with a fake clock', async () => {
  const root = tempRoot(), clock = {now: 1_800_000_000_000}, board = new FakeBoard();
  let h = host(root, clock);
  await h.setEnabled(true);
  await h.poll(board);
  board.push({sessionId: 's1', state: 'needs-answer', since: clock.now, turn: 4, exact: false});
  await h.poll(board);
  clock.now += 1_000;
  board.push({sessionId: 's1', state: 'working', since: clock.now, turn: 4, exact: false});
  board.push({sessionId: 's1', state: 'needs-answer', since: clock.now, turn: 4, exact: false});
  clock.now += 30_000;
  await h.poll(board);
  expect(outboxHandoffs(h).map(x => `${x.turn}|${x.kind}`)).toEqual(['4|needs-answer']);
  // The sidecar restarts: new board boot, new host, the same session and turn come back live.
  board.restart();
  h = host(root, clock);
  await h.poll(board);
  board.push({sessionId: 's1', state: 'needs-answer', since: clock.now, turn: 4, exact: false});
  clock.now += 1_000;
  await h.poll(board);
  expect(outboxHandoffs(h).length).toBe(1);
  // A new turn is news again.
  board.push({sessionId: 's1', state: 'turn-finished', since: clock.now, turn: 5, exact: true});
  await h.poll(board);
  clock.now += 10_000; // the policy's 10-second spacing per session holds it, never drops it
  await h.poll(board);
  expect(outboxHandoffs(h).map(x => `${x.turn}|${x.kind}`)).toEqual(['4|needs-answer', '5|turn-finished']);
});

test('cap of 16 waiting files and 2-hour expiry; turning off clears the outbox', async () => {
  const root = tempRoot(), clock = {now: 1_800_000_000_000}, board = new FakeBoard(), logs: string[] = [];
  const h = host(root, clock, {log: m => logs.push(m)});
  await h.setEnabled(true);
  await h.poll(board);
  for (let i = 0; i < WORKROOM_PUSH_OUTBOX_LIMIT + 2; i++) {
    board.push({sessionId: `s${i}`, state: 'needs-answer', since: clock.now, turn: 1, exact: false});
  }
  await h.poll(board);
  expect(outboxFiles(h).length).toBe(WORKROOM_PUSH_OUTBOX_LIMIT);
  expect(logs.filter(l => l.includes('not handed over')).length).toBe(2);
  // Two hours later the leftovers are dropped before the next file is written.
  clock.now += WORKROOM_PUSH_MAX_AGE_MS + 1;
  board.push({sessionId: 'late', state: 'needs-answer', since: clock.now, turn: 1, exact: false});
  await h.poll(board);
  expect(outboxFiles(h).length).toBe(1);
  await h.setEnabled(false);
  expect(outboxFiles(h)).toEqual([]);
  board.push({sessionId: 'after-off', state: 'needs-answer', since: clock.now, turn: 1, exact: false});
  await h.poll(board);
  expect(outboxFiles(h)).toEqual([]);
});

test('closes, restarts and shutdowns are never pushed; a heuristic turn end never says done', async () => {
  const root = tempRoot(), clock = {now: 1_800_000_000_000}, board = new FakeBoard(), h = host(root, clock);
  await h.setEnabled(true);
  await h.poll(board);
  for (const cause of ['close', 'restart', 'shutdown'] as const) board.push({sessionId: `x-${cause}`, state: 'exited', since: clock.now, turn: 1, exact: true, cause});
  board.push({sessionId: 'mine', state: 'exited', since: clock.now, turn: 2, exact: true, cause: 'exit', exitCode: 1});
  board.push({sessionId: 'guess', state: 'turn-finished', since: clock.now, turn: 3, exact: false});
  await h.poll(board);
  clock.now += 9_000;
  await h.poll(board);
  expect(outboxHandoffs(h).map(x => x.kind).sort()).toEqual(['exited', 'turn-stalled']);
  expect(workroomPushKind({kind: 'turn-finished', exact: false})).toBe('turn-stalled');
  expect(workroomPushKind({kind: 'turn-finished', exact: true})).toBe('turn-finished');
});

test('the policy golden table drives which files appear', async () => {
  for (const goldenCase of golden.cases) {
    const root = tempRoot(), clock = {now: 0}, board = new FakeBoard(), h = host(root, clock);
    await h.setEnabled(true);
    await h.poll(board);
    const expected: string[] = [];
    for (const {step, expect: out} of goldenCase.steps as Array<{step: any; expect: any[]}>) {
      clock.now = step.now;
      if (step.type === 'reset') {
        board.restart();
        await h.poll(board); // a reset announces nothing and resets the policy
      } else {
        if (step.type === 'event') board.push({...step.event});
        await h.poll(board);
      }
      for (const n of out) expected.push(`${workroomPushSession(n.sessionId)}|${n.turn}|${workroomPushKind(n)}|${n.at}`);
    }
    const got = outboxHandoffs(h).map(x => `${x.session}|${x.turn}|${x.kind}|${x.observedAt}`);
    expect({name: goldenCase.name, files: got.sort()}).toEqual({name: goldenCase.name, files: expected.sort()});
  }
});

test('the local switch request is strict, and a Mac without the host refuses it (the dock then hides the switch)', async () => {
  const {normalizeWeeklyUsageRequest} = await import('../src/weeklyUsage');
  expect(normalizeWeeklyUsageRequest({operation: 'workroom-alerts'})).toEqual({operation: 'workroom-alerts'});
  expect(normalizeWeeklyUsageRequest({operation: 'workroom-alerts', enabled: true})).toEqual({operation: 'workroom-alerts', enabled: true});
  for (const bad of [{operation: 'workroom-alerts', enabled: 'true'}, {operation: 'workroom-alerts', enabled: true, label: 'x'},
    {operation: 'workroom-alert'}]) expect(() => normalizeWeeklyUsageRequest(bad)).toThrow();
  const {WeeklyUsageHost} = await import('../src/weeklyUsageHost');
  const base = {appDataDir: tempRoot(), home: tempRoot(), python: null, available: () => false, codex: async () => ({rateLimits: null})};
  await expect(new WeeklyUsageHost(base).perform({operation: 'workroom-alerts'})).rejects.toThrow('워크룸 알림');
  const root = tempRoot(), clock = {now: 1}, push = host(root, clock);
  const usage = new WeeklyUsageHost({...base, workroomAlerts: push});
  expect(await usage.perform({operation: 'workroom-alerts', enabled: true})).toEqual({enabled: true, screen: {state: 'missing'}, kinds: ['needs-answer', 'turn-finished', 'exited'], quiet: null});
  expect(await usage.perform({operation: 'workroom-alerts'})).toEqual({enabled: true, screen: {state: 'missing'}, kinds: ['needs-answer', 'turn-finished', 'exited'], quiet: null});
});

test('the page reads a tap strictly and finds the session by the same hash the Mac sent', async () => {
  const {normalizeWorkroomPushTap, findWorkroomPushTapSession, workroomPushSessionHash} = await import('../src/workroomPushTap');
  const mac = 'a'.repeat(64), session = vectors.workroomActivity.session;
  expect(normalizeWorkroomPushTap({mac, session, turn: '7', kind: 'needs-answer'})).toEqual({mac, session, turn: 7, kind: 'needs-answer'});
  for (const bad of [null, [], {mac, session, turn: 7, kind: 'needs-answer'}, {mac, session, turn: '7', kind: 'working'},
    {mac: 'A'.repeat(64), session, turn: '7', kind: 'exited'}, {mac, session: session.slice(2), turn: '7', kind: 'exited'},
    {mac, session, turn: '7', kind: 'exited', label: 'x'}, {mac, session, turn: '99999999999999999', kind: 'exited'}]) {
    expect(normalizeWorkroomPushTap(bad)).toBeNull();
  }
  expect(await workroomPushSessionHash('wr-vector-session')).toBe(workroomPushSession('wr-vector-session'));
  const sessions = [{id: 'other'}, {id: 'wr-vector-session'}];
  expect(await findWorkroomPushTapSession(sessions, {session})).toBe(sessions[1]!);
  expect(await findWorkroomPushTapSession([{id: 'other'}], {session})).toBeNull();
});

test('the label is short and display-safe; a failing label lookup sends none', async () => {
  expect(workroomPushLabel('AgentsToZ_byCS')).toBe('AgentsToZ_byCS');
  expect(workroomPushLabel('a‮b\nc')).toBe('a b c');
  expect(workroomPushLabel('가'.repeat(40))).toBe('가'.repeat(16)); // 48 bytes
  expect(workroomPushLabel('x'.repeat(40)).length).toBe(24);
  expect(workroomPushLabel(null)).toBe('');
  const root = tempRoot(), clock = {now: 1_800_000_000_000}, board = new FakeBoard();
  const h = host(root, clock, {label: () => { throw Error('gone'); }});
  await h.setEnabled(true);
  await h.poll(board);
  board.push({sessionId: 's', state: 'needs-answer', since: clock.now, turn: 1, exact: false});
  await h.poll(board);
  expect(outboxHandoffs(h).map(x => x.label)).toEqual(['']);
});
