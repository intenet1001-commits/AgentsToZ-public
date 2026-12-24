import {afterEach, expect, test} from 'bun:test';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {WorkroomActivityCursor, WorkroomActivityEvent, WorkroomActivityPage} from '../src/aiTerminalActivity';
import {WORKROOM_PUSH_FILE, WorkroomPushHost} from '../src/workroomPushHost';
import {normalizeWorkroomPushChoices, normalizeWorkroomPushSettings, workroomPushChoiceOf, type WorkroomPushChoice, type WorkroomPushHandoff} from '../src/workroomPush';
import {normalizeWeeklyUsageRequest} from '../src/weeklyUsage';
import {WeeklyUsageHost} from '../src/weeklyUsageHost';

// Which Workroom notices a Mac sends (wr-paseo-gap, 2026-11-30; Paseo 0.18.0 lets each device choose its events).
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, {recursive: true, force: true}); });
const tempRoot = () => { const base = mkdtempSync(join(tmpdir(), 'wr-push-kinds-')); roots.push(base); return join(base, 'workroom-push'); };

class FakeBoard {
  bootId = 'boot-1'; seq = 0; queued: WorkroomActivityEvent[] = [];
  push(event: Omit<WorkroomActivityEvent, 'seq' | 'targetId' | 'agent' | 'source'>) {
    this.queued.push({source: 'screen', agent: 'claude', targetId: 'target-1', ...event, seq: ++this.seq} as WorkroomActivityEvent);
  }
  activityEvents(after?: WorkroomActivityCursor): WorkroomActivityPage {
    const reset = !after || after.bootId !== this.bootId;
    return {bootId: this.bootId, cursor: this.seq, reset, sessions: [], events: reset ? [] : this.queued.filter(e => e.seq > after!.seq)};
  }
}
const ALL: WorkroomPushChoice[] = ['needs-answer', 'turn-finished', 'exited'];

test('choices are a non-empty known set in a fixed order; a stalled turn counts as turn-finished', () => {
  expect(normalizeWorkroomPushChoices(['exited', 'needs-answer'])).toEqual(['needs-answer', 'exited']);
  for (const bad of [[], ['needs-answer', 'needs-answer'], ['turn-stalled'], ['working'], 'needs-answer', null, [...ALL, 'exited']])
    expect(normalizeWorkroomPushChoices(bad)).toBeNull();
  expect(workroomPushChoiceOf('turn-stalled')).toBe('turn-finished');
  expect(workroomPushChoiceOf('needs-answer')).toBe('needs-answer');
});

test('the local request takes kinds alone; anything else is refused', () => {
  expect(normalizeWeeklyUsageRequest({operation: 'workroom-alerts', kinds: ['needs-answer']})).toEqual({operation: 'workroom-alerts', kinds: ['needs-answer']});
  for (const bad of [{operation: 'workroom-alerts', kinds: []}, {operation: 'workroom-alerts', kinds: ['working']},
    {operation: 'workroom-alerts', kinds: ['needs-answer'], enabled: true}, {operation: 'workroom-alerts', kinds: 'needs-answer'}])
    expect(() => normalizeWeeklyUsageRequest(bad)).toThrow();
});

test('the dock reads a status with or without kinds, and refuses a bad kinds', () => {
  const screen = {state: 'on', devices: 1};
  expect(normalizeWorkroomPushSettings({enabled: true, screen})).toEqual({enabled: true, screen: {state: 'on', devices: 1}});
  expect(normalizeWorkroomPushSettings({enabled: true, screen, kinds: ['exited']})).toEqual({enabled: true, screen: {state: 'on', devices: 1}, kinds: ['exited']});
  expect(normalizeWorkroomPushSettings({enabled: true, screen, kinds: []})).toBeNull();
  expect(normalizeWorkroomPushSettings({enabled: true, screen, kinds: ['x']})).toBeNull();
  expect(normalizeWorkroomPushSettings({enabled: true, screen, other: 1})).toBeNull();
});

test('only the chosen kinds are stored and handed over; all three by default', async () => {
  const root = tempRoot(), clock = {now: 1_800_000_000_000}, board = new FakeBoard(), sent: WorkroomPushHandoff[] = [];
  const h = new WorkroomPushHost({root, now: () => clock.now, label: () => '블로그', deliver: handoff => sent.push(handoff)});
  expect((await h.status()).kinds).toEqual(ALL);
  await h.setEnabled(true);
  expect(await h.perform({kinds: ['needs-answer']})).toMatchObject({enabled: true, kinds: ['needs-answer']});
  await h.poll(board);
  board.push({sessionId: 's1', state: 'turn-finished', since: clock.now, turn: 1, exact: true});
  board.push({sessionId: 's2', state: 'needs-answer', since: clock.now, turn: 1, exact: false});
  board.push({sessionId: 's3', state: 'exited', since: clock.now, turn: 1, exact: true, cause: 'exit', exitCode: 0} as never);
  await h.poll(board);
  expect(sent.map(s => s.kind)).toEqual(['needs-answer']);
  const stored = JSON.parse(readFileSync(join(root, WORKROOM_PUSH_FILE), 'utf8'));
  expect(stored.kinds).toEqual(['needs-answer']);
  expect(stored.sent.length).toBe(1);
  // Back to all three: the file is the shape an older build reads (no `kinds`), and the next turn end is sent.
  expect((await h.perform({kinds: ALL})).kinds).toEqual(ALL);
  expect(Object.keys(JSON.parse(readFileSync(join(root, WORKROOM_PUSH_FILE), 'utf8'))).sort()).toEqual(['enabled', 'sent', 'version']);
  clock.now += 20_000;
  board.push({sessionId: 's1', state: 'working', since: clock.now, turn: 2, exact: true});
  board.push({sessionId: 's1', state: 'turn-finished', since: clock.now, turn: 2, exact: true});
  await h.poll(board);
  expect(sent.map(s => s.kind)).toEqual(['needs-answer', 'turn-finished']);
});

test('a stalled turn follows the turn-finished choice; the switch keeps the choice; empty is refused', async () => {
  const root = tempRoot(), clock = {now: 1_800_000_000_000}, board = new FakeBoard(), sent: WorkroomPushHandoff[] = [];
  const h = new WorkroomPushHost({root, now: () => clock.now, deliver: handoff => sent.push(handoff)});
  await h.setEnabled(true);
  await h.setKinds(['needs-answer', 'exited']);
  await h.poll(board);
  board.push({sessionId: 's1', state: 'turn-finished', since: clock.now, turn: 1, exact: false});
  await h.poll(board);
  clock.now += 60_000;
  await h.poll(board);
  expect(sent).toEqual([]);
  await expect(h.setKinds([])).rejects.toThrow('하나 이상');
  expect((await h.setEnabled(false)).kinds).toEqual(['needs-answer', 'exited']);
  expect((await h.setEnabled(true)).kinds).toEqual(['needs-answer', 'exited']);
});

test('a damaged kinds reads as OFF (never as more notices), and an unknown fifth key too', async () => {
  for (const content of [
    {version: 1, enabled: true, sent: [], kinds: ['working']},
    {version: 1, enabled: true, sent: [], kinds: []},
    {version: 1, enabled: true, sent: [], kinds: ['exited'], extra: 1},
  ]) {
    const root = tempRoot();
    mkdirSync(root, {recursive: true, mode: 0o700});
    writeFileSync(join(root, WORKROOM_PUSH_FILE), JSON.stringify(content));
    const status = await new WorkroomPushHost({root}).status();
    expect(status.enabled).toBe(false);
  }
  const root = tempRoot();
  mkdirSync(root, {recursive: true, mode: 0o700});
  writeFileSync(join(root, WORKROOM_PUSH_FILE), JSON.stringify({version: 1, enabled: true, sent: [], kinds: ['exited']}));
  expect(await new WorkroomPushHost({root}).status()).toMatchObject({enabled: true, kinds: ['exited']});
});

test('the usage route passes kinds to the Workroom host', async () => {
  const root = tempRoot(), sent: unknown[] = [];
  const push = new WorkroomPushHost({root, deliver: h => sent.push(h)});
  const base = {appDataDir: tempRoot(), home: tempRoot(), python: null, available: () => false, codex: async () => ({rateLimits: null})};
  const usage = new WeeklyUsageHost({...base, workroomAlerts: push});
  expect(await usage.perform({operation: 'workroom-alerts', kinds: ['turn-finished']})).toMatchObject({enabled: false, kinds: ['turn-finished']});
  expect(existsSync(push.outbox) ? readdirSync(push.outbox) : []).toEqual([]);
});
