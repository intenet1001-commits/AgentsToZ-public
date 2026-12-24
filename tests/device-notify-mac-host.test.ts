import {afterEach, expect, test} from 'bun:test';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {WorkroomActivityCursor, WorkroomActivityEvent, WorkroomActivityPage} from '../src/aiTerminalActivity';
import {defaultDeviceNotifySettings, type DeviceNotifySettings} from '../src/deviceNotify';
import {
  DEVICE_NOTIFY_MAC_FILE, DEVICE_NOTIFY_MAC_GRACE_MS, DEVICE_NOTIFY_MAC_MAX_AGE_MS, DEVICE_NOTIFY_MAC_QUEUE, DEVICE_NOTIFY_MAC_WAIT_MS, DeviceNotifyMacHost,
} from '../src/deviceNotifyMacHost';
import {WORKROOM_PUSH_PRESENCE_GRACE_MS} from '../src/workroomPushHost';
import {WORKROOM_NOTIFY_RATE_MS} from '../src/workroomNotifyPolicy';

// Desk review 3921 ⑦ (2026-12-07): a session sat in 「응답 필요」 for six minutes and the Mac said nothing. The Mac app now tells about
// a question by default, from the host, so it reaches the person while the window is hidden or covered (src/deviceNotifyMacHost.ts).
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, {recursive: true, force: true}); });
const tempRoot = () => { const base = mkdtempSync(join(tmpdir(), 'device-notify-mac-')); roots.push(base); return join(base, 'device-notify'); };
const at = (hours: number, minutes = 0) => new Date(2026, 11, 7, hours, minutes).getTime();
const mac = defaultDeviceNotifySettings('mac');

class FakeBoard {
  bootId = '00000000-0000-4000-8000-000000000001'; seq = 0; queued: WorkroomActivityEvent[] = []; sessions: {sessionId: string; targetId: string}[] = [];
  push(event: Omit<WorkroomActivityEvent, 'seq' | 'targetId' | 'agent' | 'source'> & {targetId?: string}) {
    this.queued.push({source: 'screen', agent: 'claude', targetId: 'target-blog', ...event, seq: ++this.seq} as WorkroomActivityEvent);
  }
  activityEvents(after?: WorkroomActivityCursor): WorkroomActivityPage {
    const reset = !after || after.bootId !== this.bootId;
    return {bootId: this.bootId, cursor: this.seq, reset, sessions: this.sessions as never, events: reset ? [] : this.queued.filter(e => e.seq > after!.seq)};
  }
}

// The policy tests below release a question at once (graceMs 0); the grace itself is tested on its own at the end.
function setup(start = at(12), graceMs: number | 'default' = 0) {
  const root = tempRoot(), clock = {now: start}, board = new FakeBoard(), labels: string[] = [];
  const host = new DeviceNotifyMacHost({root, now: () => clock.now, boot: 'b0000000-0000-4000-8000-000000000001', ...(graceMs === 'default' ? {} : {graceMs}),
    label: targetId => { labels.push(targetId); return targetId === 'target-blog' ? '블로그' : null; }});
  return {root, clock, board, host, labels};
}
const ask = (sessionId: string, turn: number, since: number) => ({sessionId, state: 'needs-answer' as const, since, turn, exact: true});

test('nothing is told before the Mac page said its choice; the Mac default then tells each question once per (session, turn), at most every 10 s', async () => {
  const {root, clock, board, host, labels} = setup();
  // The sidecar started but the page has not said what this Mac chose: unknown is not on (a stored OFF in the page must win).
  expect(host.settings()).toBeNull();
  await host.poll(board);
  board.push(ask('session-a1', 1, clock.now));
  expect(await host.poll(board)).toEqual([]);
  // The page says: nothing stored, so the Mac default.
  expect(host.sync(mac)).toEqual({deviceNotify: {events: ['needs-answer']}});
  const file = join(root, DEVICE_NOTIFY_MAC_FILE);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(mac);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(root).mode & 0o777).toBe(0o700);
  // Turning on starts from the next live event: the question already waiting is not told late.
  expect(await host.poll(board)).toEqual([]);
  expect(await host.poll(board)).toEqual([]);
  clock.now += 1_000;
  board.push(ask('session-a1', 2, clock.now));
  const first = await host.poll(board);
  expect(first).toEqual([{seq: 1, sessionId: 'session-a1', turn: 2, title: '답이 필요합니다', body: '블로그 · AI가 답을 기다립니다.'}]);
  expect(labels).toEqual(['target-blog']);
  // The same question again (a redraw) is not news.
  board.push(ask('session-a1', 2, clock.now + 500));
  expect(await host.poll(board)).toEqual([]);
  // Answered, then a new question 3 s later: the policy's 10 s per session holds it, then it goes once.
  clock.now += 3_000;
  board.push({sessionId: 'session-a1', state: 'working', since: clock.now, turn: 3, exact: true});
  board.push(ask('session-a1', 3, clock.now));
  expect(await host.poll(board)).toEqual([]);
  clock.now += WORKROOM_NOTIFY_RATE_MS - 3_000;
  expect(await host.poll(board)).toEqual([{seq: 2, sessionId: 'session-a1', turn: 3, title: '답이 필요합니다', body: '블로그 · AI가 답을 기다립니다.'}]);
  expect(await host.poll(board)).toEqual([]);
  // Finished turns and exits stay the page's (opt-in there): the host never tells them.
  clock.now += 20_000;
  board.push({sessionId: 'session-b1', targetId: 'target-other', state: 'turn-finished', since: clock.now, turn: 1, exact: true});
  board.push({sessionId: 'session-c1', state: 'exited', since: clock.now, turn: 1, exact: true, cause: 'exit', exitCode: 0});
  expect(await host.poll(board)).toEqual([]);
  // A target with no name reads as 「워크룸」, the page's own wording.
  board.push({...ask('session-d1', 1, clock.now), targetId: 'target-other'});
  expect((await host.poll(board))[0]?.body).toBe('워크룸 · AI가 답을 기다립니다.');
});

test('a stored OFF, a switched-off question and quiet hours tell nothing — and a quiet question is not told when the hours end', async () => {
  const {root, clock, board, host} = setup(at(23, 30));
  host.sync({...mac, enabled: false});
  await host.poll(board);
  board.push(ask('session-a1', 1, clock.now));
  expect(await host.poll(board)).toEqual([]);
  // The choice survives a sidecar restart: a stored OFF stays OFF before the page says anything.
  const restarted = new DeviceNotifyMacHost({root, now: () => clock.now});
  expect(restarted.settings()).toEqual({...mac, enabled: false});
  host.sync({...mac, events: {...mac.events, 'needs-answer': false}});
  await host.poll(board);
  board.push(ask('session-a1', 2, clock.now));
  expect(await host.poll(board)).toEqual([]);
  // Quiet hours on this Mac's clock.
  const night: DeviceNotifySettings = {...mac, quiet: {enabled: true, start: 22 * 60, end: 7 * 60}};
  host.sync(night);
  await host.poll(board);
  board.push(ask('session-a1', 3, clock.now));
  expect(await host.poll(board)).toEqual([]);
  clock.now = at(8) + 86_400_000;
  expect(await host.poll(board)).toEqual([]);
  expect((await host.take({waitMs: 0})).notices).toEqual([]);
  // A new question in the morning is told.
  board.push(ask('session-a1', 4, clock.now));
  expect((await host.poll(board)).map(notice => notice.turn)).toEqual([4]);
  // Switching off drops what the app has not taken yet: an OFF choice wins at once.
  host.sync({...night, enabled: false});
  expect((await host.take({waitMs: 0})).notices).toEqual([]);
});

test('a reset (sidecar restart, sleep, an old cursor) tells nothing; a damaged settings file is OFF', async () => {
  const {root, clock, board, host} = setup();
  host.sync(mac);
  await host.poll(board);
  board.bootId = '00000000-0000-4000-8000-000000000002';
  board.push(ask('session-a1', 1, clock.now));
  // The board restarted: its snapshot is a reset, never a notice.
  expect(await host.poll(board)).toEqual([]);
  clock.now += 1_000;
  board.push(ask('session-a2', 1, clock.now));
  expect((await host.poll(board)).map(notice => notice.sessionId)).toEqual(['session-a2']);
  for (const damaged of ['{', JSON.stringify({...mac, extra: 1}), JSON.stringify({enabled: true}), 'x'.repeat(5000)]) {
    writeFileSync(join(root, DEVICE_NOTIFY_MAC_FILE), damaged, {mode: 0o600});
    expect(new DeviceNotifyMacHost({root}).settings()?.enabled).toBe(false);
  }
  // A folder someone else can read is not written into; the choice still holds for this run (an OFF must win at once).
  const open = tempRoot(), logs: string[] = [];
  mkdirSync(open, {mode: 0o700});
  chmodSync(open, 0o755);
  const loose = new DeviceNotifyMacHost({root: open, log: message => logs.push(message)});
  expect(loose.sync({...mac, enabled: false})).toEqual({deviceNotify: {events: ['needs-answer']}});
  expect(existsSync(join(open, DEVICE_NOTIFY_MAC_FILE))).toBe(false);
  expect(loose.settings()).toEqual({...mac, enabled: false});
  expect(logs).toEqual(['[device-notify] choice not stored']);
  // Only the exact stored shape is accepted from the page.
  expect(() => host.sync({...mac, extra: 1})).toThrow();
});

test('the app long-polls: it waits for the next question, reads after its cursor, and the queue keeps at most 16 for a minute', async () => {
  const {clock, board, host} = setup();
  host.sync(mac);
  await host.poll(board);
  const boot = 'b0000000-0000-4000-8000-000000000001';
  expect(await host.take({waitMs: 0})).toEqual({boot, cursor: 0, notices: []});
  // Waiting: the next question answers the held request.
  const held = host.take({boot, after: 0, waitMs: 5_000});
  clock.now += 1_000;
  board.push(ask('session-a1', 1, clock.now));
  await host.poll(board);
  expect(await held).toEqual({boot, cursor: 1, notices: [{seq: 1, sessionId: 'session-a1', turn: 1, title: '답이 필요합니다', body: '블로그 · AI가 답을 기다립니다.'}]});
  // After its cursor nothing is repeated; another boot (the app does not know this sidecar yet) reads what is still fresh.
  expect((await host.take({boot, after: 1, waitMs: 0})).notices).toEqual([]);
  expect((await host.take({boot: 'c0000000-0000-4000-8000-000000000001', after: 1, waitMs: 0})).notices.map(n => n.seq)).toEqual([1]);
  // A held request with nothing new answers empty when its wait ends (never longer than the cap).
  const started = Date.now();
  expect((await host.take({boot, after: 1, waitMs: 30})).notices).toEqual([]);
  expect(Date.now() - started).toBeLessThan(DEVICE_NOTIFY_MAC_WAIT_MS);
  // A notice nobody took within a minute is not shown late.
  clock.now += DEVICE_NOTIFY_MAC_MAX_AGE_MS;
  expect((await host.take({waitMs: 0})).notices).toEqual([]);
  // At most 16 kept (one per session here, so the 10 s rule does not hold any).
  for (let i = 0; i < DEVICE_NOTIFY_MAC_QUEUE + 4; i++) board.push(ask(`session-q${String(i).padStart(4, '0')}`, 1, clock.now));
  await host.poll(board);
  const page = await host.take({waitMs: 0});
  expect(page.notices.length).toBe(DEVICE_NOTIFY_MAC_QUEUE);
  expect(page.notices[0]!.seq).toBe(6);
  host.stop();
});

// Integration review (2026-12-07): the Mac told a question at once, with a sound, even when it was answered on the phone a second
// later; the phone push holds the same question for its presence grace and drops it on input. The Mac now holds it as long.
test('a question is held for the same grace as the phone push and dropped when it is answered or the session ends meanwhile', async () => {
  expect(DEVICE_NOTIFY_MAC_GRACE_MS).toBe(WORKROOM_PUSH_PRESENCE_GRACE_MS);
  const {clock, board, host} = setup(at(12), 'default');
  host.sync(mac);
  await host.poll(board);
  // Answered from the phone within the grace: input moved the turn on, so nothing is told and nothing waits for the app.
  clock.now += 1_000;
  board.push(ask('session-a1', 1, clock.now));
  expect(await host.poll(board)).toEqual([]);
  clock.now += 2_000;
  board.push({sessionId: 'session-a1', state: 'working', since: clock.now, turn: 2, exact: true});
  expect(await host.poll(board)).toEqual([]);
  clock.now += DEVICE_NOTIFY_MAC_GRACE_MS;
  expect(await host.poll(board)).toEqual([]);
  expect((await host.take({waitMs: 0})).notices).toEqual([]);
  // A redraw that hides the question without input is not an answer: it is told once the grace ends, and only then.
  clock.now += 20_000;
  board.push(ask('session-b1', 1, clock.now));
  expect(await host.poll(board)).toEqual([]);
  clock.now += 1_000;
  board.push({sessionId: 'session-b1', state: 'working', since: clock.now, turn: 1, exact: false});
  clock.now += DEVICE_NOTIFY_MAC_GRACE_MS - 1_001;
  expect(await host.poll(board)).toEqual([]);
  clock.now += 1;
  expect(await host.poll(board)).toEqual([{seq: 1, sessionId: 'session-b1', turn: 1, title: '답이 필요합니다', body: '블로그 · AI가 답을 기다립니다.'}]);
  expect(await host.poll(board)).toEqual([]);
  // The session ended within the grace: nothing is told.
  board.push(ask('session-c1', 1, clock.now));
  expect(await host.poll(board)).toEqual([]);
  board.push({sessionId: 'session-c1', state: 'exited', since: clock.now + 500, turn: 1, exact: true, cause: 'exit', exitCode: 0});
  clock.now += DEVICE_NOTIFY_MAC_GRACE_MS;
  expect(await host.poll(board)).toEqual([]);
  // Switched off within the grace, or quiet hours reached by the time it is due: a held question is dropped, never told late.
  board.push(ask('session-d1', 1, clock.now));
  expect(await host.poll(board)).toEqual([]);
  host.sync({...mac, enabled: false});
  clock.now += DEVICE_NOTIFY_MAC_GRACE_MS;
  expect(await host.poll(board)).toEqual([]);
  host.sync(mac);
  expect(await host.poll(board)).toEqual([]);
  expect((await host.take({boot: 'b0000000-0000-4000-8000-000000000001', after: 1, waitMs: 0})).notices).toEqual([]);
});

test('a question held across a sidecar log reset is dropped, not told after it', async () => {
  const {clock, board, host} = setup(at(12), 'default');
  host.sync(mac);
  await host.poll(board);
  clock.now += 1_000;
  board.push(ask('session-a1', 1, clock.now));
  expect(await host.poll(board)).toEqual([]);
  board.bootId = '00000000-0000-4000-8000-000000000002';
  clock.now += DEVICE_NOTIFY_MAC_GRACE_MS;
  expect(await host.poll(board)).toEqual([]);
  expect(await host.poll(board)).toEqual([]);
  expect((await host.take({waitMs: 0})).notices).toEqual([]);
});
