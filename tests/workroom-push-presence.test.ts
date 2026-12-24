import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {WorkroomActivityCursor, WorkroomActivityEvent, WorkroomActivityPage} from '../src/aiTerminalActivity';
import {WorkroomPushHost, macHumanIdleSeconds} from '../src/workroomPushHost';
import type {WorkroomPushHandoff} from '../src/workroomPush';

// 「앞에 있으면 휴대폰을 울리지 않는다」 (wr-paseo-gap, 2026-11-30; Paseo 0.18.2 counts touches and typing as presence).
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, {recursive: true, force: true}); });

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

async function setup(idle: number | null | 'throw') {
  const base = mkdtempSync(join(tmpdir(), 'wr-push-presence-'));
  roots.push(base);
  const clock = {now: 1_800_000_000_000}, board = new FakeBoard(), sent: WorkroomPushHandoff[] = [];
  let idleReads = 0;
  const h = new WorkroomPushHost({root: join(base, 'workroom-push'), now: () => clock.now, deliver: handoff => sent.push(handoff),
    presence: {graceMs: 6_000, idleLimitSeconds: 60, humanIdleSeconds: async () => { idleReads++; if (idle === 'throw') throw Error('ioreg'); return idle; }}});
  await h.setEnabled(true);
  await h.poll(board);
  const step = async (ms: number) => { clock.now += ms; await h.poll(board); };
  return {h, board, clock, sent, step, idleReads: () => idleReads};
}

test('a notice waits out the grace, then goes when nothing moved', async () => {
  const t = await setup(5);
  t.board.push({sessionId: 's1', state: 'needs-answer', since: t.clock.now, turn: 1, exact: false});
  await t.step(0);
  expect(t.sent).toEqual([]);
  await t.step(5_999);
  expect(t.sent).toEqual([]);
  await t.step(1);
  expect(t.sent.map(s => s.kind)).toEqual(['needs-answer']);
  // Nothing moved: presence is not even read.
  expect(t.idleReads()).toBe(0);
});

test('a question answered within the grace is not sent', async () => {
  const t = await setup(500);
  t.board.push({sessionId: 's1', state: 'needs-answer', since: t.clock.now, turn: 1, exact: false});
  await t.step(0);
  t.board.push({sessionId: 's1', state: 'working', since: t.clock.now + 2_000, turn: 2, exact: true});
  await t.step(2_000);
  await t.step(10_000);
  expect(t.sent).toEqual([]);
});

test('a finished turn seen at the Mac by someone who is there is not sent', async () => {
  const t = await setup(3);
  t.board.push({sessionId: 's1', state: 'turn-finished', since: t.clock.now, turn: 1, exact: true});
  await t.step(0);
  t.board.push({sessionId: 's1', state: 'idle', since: t.clock.now + 1_200, turn: 1, exact: true});
  await t.step(1_200);
  await t.step(6_000);
  expect(t.sent).toEqual([]);
  expect(t.idleReads()).toBe(1);
});

test('a focused window on a Mac nobody is at, or presence that cannot be read, still pushes', async () => {
  for (const idle of [600, null, 'throw'] as const) {
    const t = await setup(idle);
    t.board.push({sessionId: 's1', state: 'turn-finished', since: t.clock.now, turn: 1, exact: true});
    await t.step(0);
    t.board.push({sessionId: 's1', state: 'idle', since: t.clock.now + 1_200, turn: 1, exact: true});
    await t.step(1_200);
    await t.step(6_000);
    expect(t.sent.map(s => s.kind)).toEqual(['turn-finished']);
  }
});

test('an exit is never held, and it drops a question still waiting', async () => {
  const t = await setup(1);
  t.board.push({sessionId: 's1', state: 'needs-answer', since: t.clock.now, turn: 1, exact: false});
  await t.step(0);
  t.board.push({sessionId: 's1', state: 'exited', since: t.clock.now + 1_000, turn: 1, exact: true, cause: 'exit', exitCode: 0} as never);
  await t.step(1_000);
  // The policy's 10 s per-session spacing holds the exit; the held question is already gone.
  await t.step(6_000);
  expect(t.sent).toEqual([]);
  await t.step(3_000);
  expect(t.sent.map(s => s.kind)).toEqual(['exited']);
  await t.step(10_000);
  expect(t.sent.map(s => s.kind)).toEqual(['exited']);
});

// Review 2026-11-30: only a real answer, `seen` or new input may suppress. A same-turn redraw or heuristic flap never does.
test('a question that flickers off and back in the same turn is still sent, once', async () => {
  for (const idle of [null, 2] as const) {
    const t = await setup(idle);
    t.board.push({sessionId: 's1', state: 'needs-answer', since: t.clock.now, turn: 1, exact: false});
    await t.step(0);
    // `resume`: a redraw hid the question without any input — same turn, screen, not exact.
    t.board.push({sessionId: 's1', state: 'working', since: t.clock.now + 1_000, turn: 1, exact: false});
    await t.step(1_000);
    t.board.push({sessionId: 's1', state: 'needs-answer', since: t.clock.now + 2_000, turn: 1, exact: false});
    await t.step(2_000);
    for (let i = 0; i < 100; i++) await t.step(1_000);
    expect(t.sent.map(s => [s.kind, s.turn])).toEqual([['needs-answer', 1]]);
    // Not a `seen` or input, so presence is never asked.
    expect(t.idleReads()).toBe(0);
  }
});

test('a question that went away without input still goes (fail open)', async () => {
  const t = await setup(2);
  t.board.push({sessionId: 's1', state: 'needs-answer', since: t.clock.now, turn: 1, exact: false});
  await t.step(0);
  t.board.push({sessionId: 's1', state: 'working', since: t.clock.now + 1_000, turn: 1, exact: false});
  await t.step(1_000);
  await t.step(6_000);
  expect(t.sent.map(s => s.kind)).toEqual(['needs-answer']);
});

test('a finished turn whose screen flaps back to working in the same turn is sent, even with someone at the Mac', async () => {
  const t = await setup(5);
  t.board.push({sessionId: 's1', state: 'turn-finished', since: t.clock.now, turn: 1, exact: true});
  await t.step(0);
  // WORKROOM_WORKING_SUSTAIN_MS: screen change alone, no input — same turn, not exact.
  t.board.push({sessionId: 's1', state: 'working', since: t.clock.now + 1_000, turn: 1, exact: false});
  await t.step(1_000);
  t.board.push({sessionId: 's1', state: 'turn-finished', since: t.clock.now + 2_000, turn: 1, exact: true});
  await t.step(2_000);
  for (let i = 0; i < 30; i++) await t.step(1_000);
  expect(t.sent.map(s => [s.kind, s.turn])).toEqual([['turn-finished', 1]]);
  expect(t.idleReads()).toBe(0);
});

test('a finished turn that got a new request is suppressed only when someone is at the Mac', async () => {
  for (const [idle, expected] of [[5, []], [600, ['turn-finished']]] as const) {
    const t = await setup(idle);
    t.board.push({sessionId: 's1', state: 'turn-finished', since: t.clock.now, turn: 1, exact: true});
    await t.step(0);
    t.board.push({sessionId: 's1', state: 'working', since: t.clock.now + 1_000, turn: 2, exact: true});
    await t.step(1_000);
    await t.step(6_000);
    expect(t.sent.map(s => s.kind)).toEqual([...expected]);
  }
});

test('a finished turn that exits within the grace still goes when exits are not chosen', async () => {
  const t = await setup(null);
  await t.h.setKinds(['needs-answer', 'turn-finished']);
  t.board.push({sessionId: 's1', state: 'turn-finished', since: t.clock.now, turn: 1, exact: true});
  await t.step(0);
  t.board.push({sessionId: 's1', state: 'exited', since: t.clock.now + 1_000, turn: 1, exact: true, cause: 'exit', exitCode: 0} as never);
  await t.step(1_000);
  for (let i = 0; i < 20; i++) await t.step(1_000);
  expect(t.sent.map(s => s.kind)).toEqual(['turn-finished']);
});

test('a finished turn that exits within the grace gives way to the exit notice when exits are chosen', async () => {
  const t = await setup(null);
  t.board.push({sessionId: 's1', state: 'turn-finished', since: t.clock.now, turn: 1, exact: true});
  await t.step(0);
  t.board.push({sessionId: 's1', state: 'exited', since: t.clock.now + 1_000, turn: 1, exact: true, cause: 'exit', exitCode: 0} as never);
  await t.step(1_000);
  for (let i = 0; i < 20; i++) await t.step(1_000);
  expect(t.sent.map(s => s.kind)).toEqual(['exited']);
});

test('a later notice of the same session does not replace a held one', async () => {
  const t = await setup(null);
  t.board.push({sessionId: 's1', state: 'turn-finished', since: t.clock.now, turn: 1, exact: true});
  await t.step(0);
  t.board.push({sessionId: 's1', state: 'working', since: t.clock.now + 500, turn: 2, exact: true});
  await t.step(500);
  // The policy's 10 s spacing holds the next question until 10 s after the first release.
  t.board.push({sessionId: 's1', state: 'needs-answer', since: t.clock.now + 1_000, turn: 2, exact: false});
  await t.step(1_000);
  for (let i = 0; i < 30; i++) await t.step(1_000);
  expect(t.sent.map(s => [s.kind, s.turn])).toEqual([['turn-finished', 1], ['needs-answer', 2]]);
});

test('turning the switch off drops held notices; a reset drops them too', async () => {
  const t = await setup(1);
  t.board.push({sessionId: 's1', state: 'needs-answer', since: t.clock.now, turn: 1, exact: false});
  await t.step(0);
  await t.h.setEnabled(false);
  await t.h.setEnabled(true);
  await t.step(0);
  await t.step(10_000);
  expect(t.sent).toEqual([]);
  t.board.push({sessionId: 's2', state: 'needs-answer', since: t.clock.now, turn: 1, exact: false});
  await t.step(0);
  t.board.bootId = 'boot-2';
  await t.step(1_000);
  await t.step(10_000);
  expect(t.sent).toEqual([]);
});

test('without a presence reader every notice goes at once (the T7 behaviour)', async () => {
  const base = mkdtempSync(join(tmpdir(), 'wr-push-presence-'));
  roots.push(base);
  const clock = {now: 1_800_000_000_000}, board = new FakeBoard(), sent: WorkroomPushHandoff[] = [];
  const h = new WorkroomPushHost({root: join(base, 'workroom-push'), now: () => clock.now, deliver: handoff => sent.push(handoff)});
  await h.setEnabled(true);
  await h.poll(board);
  board.push({sessionId: 's1', state: 'needs-answer', since: clock.now, turn: 1, exact: false});
  await h.poll(board);
  expect(sent.map(s => s.kind)).toEqual(['needs-answer']);
});

test.skipIf(process.platform !== 'darwin')('this Mac answers its idle time', async () => {
  const idle = await macHumanIdleSeconds();
  expect(idle === null || (Number.isFinite(idle) && idle >= 0)).toBe(true);
});
