/**
 * journey ④ on the page, composed (src/workroomPushTapController.ts, wrapped by src/useWorkroomPushTaps.ts): the identity
 * probes, the `ready`/`ack` receiver and `handle(tap)` together, on a fake clock with fake Macs and a fake bridge. Covers what
 * the browser e2e cannot wait for: the 45 s no-host timeout, LIST_FAILED, a re-pairing between the list and the open, the
 * one 60 s identity retry, a tap re-asking a Mac whose identity read failed (bounded, inside the 45 s), an older Mac's coded
 * refusal, and host or controller ids that hold ':' or '|'.
 */
import {expect, test} from 'bun:test';
import {AI_TERMINAL_REQUEST_INVALID_CODE} from '../src/aiTerminalProtocol';
import {RemoteControlRelayRequestError} from '../src/remoteControlRelayController';
import {SCREEN_WORKROOM_BRIDGE_ERROR_CODES} from '../src/screenWorkroomDirectContracts';
import {screenDirectPollTargets} from '../src/remoteControlScreenDirectTransport';
import {workroomPushSession} from '../src/workroomPushHost';
import {WORKROOM_PUSH_TAP_NOTICES as N} from '../src/workroomPushTap';
import {
  WORKROOM_PUSH_HOST_WAIT_MS, WORKROOM_PUSH_IDENTITY_RETRY_MS, WORKROOM_PUSH_TAP_REPROBE_MS, createWorkroomPushTapController,
  workroomPushHostsKey, workroomPushIdentityKey, workroomPushProbeKey, type WorkroomPushDirectResume, type WorkroomPushHostView, type WorkroomPushTapClock,
} from '../src/workroomPushTapController';

const MAC_A = 'a'.repeat(64), MAC_B = 'b'.repeat(64);
type Session = {id: string; state: string};
const SESSION: Session = {id: 'term_session_one', state: 'running'};
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

function fakeClock() {
  let now = 1_800_000_000_000, seq = 0;
  const timers = new Map<number, {at: number; run: () => void}>();
  const clock: WorkroomPushTapClock = {
    now: () => now,
    setTimeout: (run, ms) => { const id = ++seq; timers.set(id, {at: now + Math.max(0, ms), run}); return id; },
    clearTimeout: id => { timers.delete(id as number); },
  };
  return {
    clock, now: () => now, pending: () => timers.size,
    /** Runs every timer due within `ms`, in order, letting promises settle between them. */
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        await flush();
        let next: [number, {at: number; run: () => void}] | null = null;
        for (const entry of timers) if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry;
        if (!next) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].run();
      }
      now = end;
      await flush();
    },
  };
}

type Answer = string | null | Error | 'hang';
interface Mac {answers: Answer[]; asks: {controlId: string; at: number}[]; list: (() => Promise<Session[]>) | Session[] | Error; lists: number}

function rig(initial: WorkroomPushHostView[], macs: Record<string, Mac>, selected: string | null = null) {
  const time = fakeClock();
  const posts: Record<string, string>[] = [];
  const ready: unknown[] = [];
  const events: string[] = [];
  const state = {hosts: initial, selected, direct:undefined as WorkroomPushDirectResume | undefined};
  const bridge = {post: async (body: Record<string, string>) => { posts.push(body); return body.operation === 'ready' ? (ready.shift() ?? null) : true; }};
  const controller = createWorkroomPushTapController<Session>(bridge, () => ({
    hosts: state.hosts,
    direct: state.direct,
    identity: (hostId, controlId) => {
      const mac = macs[hostId]!;
      mac.asks.push({controlId, at: time.now()});
      const answer = mac.answers.length > 1 ? mac.answers.shift()! : mac.answers[0]!;
      if (answer === 'hang') return new Promise(() => {});
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
    list: async hostId => {
      const mac = macs[hostId]!;
      mac.lists++;
      if (mac.list instanceof Error) throw mac.list;
      return typeof mac.list === 'function' ? mac.list() : mac.list;
    },
    selected: () => state.selected,
    open: (hostId, session, tap) => events.push(`open ${hostId} ${session.id} ${tap.kind}`),
    notFound: hostId => events.push(`notFound ${hostId}`),
    notice: text => events.push(`notice ${text}`),
  }), time.clock);
  controller.start();
  controller.syncProbes();
  const tap = async (mac: string, session = SESSION.id, id = 'c'.repeat(32)) => {
    ready.push({id, tap: {mac, session: workroomPushSession(session), turn: '4', kind: 'needs-answer'}});
    await controller.pull();
    await flush();
  };
  return {time, posts, events, state, controller, tap, ready};
}
const host = (hostId: string, pairing: string | null = `pair-${hostId}`, probe = true): WorkroomPushHostView => ({hostId, pairing, controlId: `control-${hostId}`, probe});
const mac = (answers: Answer[], list: Mac['list'] = [SESSION]): Mac => ({answers, asks: [], list, lists: 0});
const binds = (posts: Record<string, string>[]) => posts.filter(body => body.operation === 'bind').map(body => body.mac);

test('without portal sign-in the authenticated Screen Mac can open a tap and the ordinary relay Mac is never listed', async () => {
  const direct = mac([MAC_A]), relay = mac([MAC_B]);
  const hostIds = ['direct', 'relay'];
  const r = rig(hostIds.map(id => host(id)), {direct, relay});
  await r.time.advance(0);
  expect(binds(r.posts)).toEqual([MAC_A, MAC_B]);

  const allowed = new Set(screenDirectPollTargets(hostIds, false, new Set(['direct'])));
  r.state.hosts = hostIds.map(id => host(id, `pair-${id}`, allowed.has(id)));
  r.controller.changed();

  await r.tap(MAC_B);
  await r.time.advance(WORKROOM_PUSH_HOST_WAIT_MS);
  expect(relay.lists).toBe(0);
  expect(r.events).toEqual([`notice ${N.waiting}`, `notice ${N.noMac}`]);

  await r.tap(MAC_A, SESSION.id, 'd'.repeat(32));
  expect(direct.lists).toBe(1);
  expect(r.events.at(-1)).toBe(`open direct ${SESSION.id} needs-answer`);
});

test('a cold tap waits for the native Mac list, connects only the named Mac and opens only its requested session', async () => {
  const A = mac([MAC_A], [{id:'other_session',state:'running'},SESSION]);
  const r = rig([], {A}, 'different');
  const requested: string[] = [];
  r.state.direct = {loading:true, macs:[], open:async () => false};
  await r.tap(MAC_A);
  expect(requested).toHaveLength(0);
  r.state.direct = {loading:false, macs:[MAC_B, MAC_A], open:async (fp, current) => {
    expect(current()).toBe(true);
    requested.push(fp);
    r.state.hosts = [host('A')];
    r.controller.changed();
    return true;
  }};
  r.controller.changed();
  await r.time.advance(0);
  expect(requested).toEqual([MAC_A]);
  expect(A.lists).toBe(1);
  expect(r.events.at(-1)).toBe(`open A ${SESSION.id} needs-answer`);
  expect(r.posts.filter(post => post.operation === 'ack')).toHaveLength(1);
});

test('a Screen connection that requires Face ID during the list opens the exact session after one rebind', async () => {
  const required = Object.assign(new Error('Face ID required'), {code:SCREEN_WORKROOM_BRIDGE_ERROR_CODES.reauth});
  const A = mac([MAC_A], required);
  const r = rig([host('A')], {A});
  r.state.direct = {loading:false, macs:[], open:async () => false};
  await r.time.advance(0);
  await r.tap(MAC_A);
  expect(A.lists).toBe(1);
  expect(r.events).toEqual([`notice ${N.waiting}`]);
  const verified: string[] = [];
  r.state.direct = {loading:false, macs:[MAC_A], open:async fp => {
    verified.push(fp);
    A.list = [SESSION];
    return true;
  }};
  r.controller.changed();
  await r.time.advance(0);
  expect(A.lists).toBe(2);
  expect(verified).toEqual([MAC_A]);
  expect(r.events.at(-1)).toBe(`open A ${SESSION.id} needs-answer`);
});

test('a busy Screen list keeps the same notification while the reauth card catches up', async () => {
  const A = mac([MAC_A], new Error('앞서 보낸 요청의 결과를 Mac이 아직 보내지 않았습니다.'));
  const r = rig([{...host('A'), screenDirect:true}], {A});
  const opened: string[] = [];
  r.state.direct = {loading:false, macs:[], open:async fp => {
    opened.push(fp);
    A.list = [{id:'different_session',state:'running'}, SESSION];
    return true;
  }};
  await r.time.advance(0);
  await r.tap(MAC_A);
  expect(r.events).toEqual([`notice ${N.waiting}`]);
  expect(A.lists).toBe(1);
  r.state.direct = {...r.state.direct, macs:[MAC_A]};
  r.controller.changed();
  await r.time.advance(1_000);
  expect(opened).toEqual([MAC_A]);
  expect(A.lists).toBe(2);
  expect(r.events).toEqual([`notice ${N.waiting}`, `open A ${SESSION.id} needs-answer`]);
  expect(r.posts.filter(post => post.operation === 'ack')).toHaveLength(1);
});

test('a failed Screen list retries once and never switches to a new grant', async () => {
  const A = mac([MAC_A], new Error('list refused'));
  const r = rig([{...host('A'), screenDirect:true}], {A});
  r.state.direct = {loading:false, macs:[], open:async () => false};
  await r.time.advance(0);
  await r.tap(MAC_A);
  await r.time.advance(5_000);
  expect(A.lists).toBe(2);
  expect(r.events).toEqual([`notice ${N.waiting}`, `notice ${N.listFailed}`]);

  await r.tap(MAC_A, SESSION.id, 'd'.repeat(32));
  r.state.hosts = [{...host('A','new-grant'), screenDirect:true}];
  r.controller.changed();
  await r.time.advance(5_000);
  expect(A.lists).toBe(3);
  expect(r.events.at(-1)).toBe(`notice ${N.noMac}`);
});

test('a late approval after another notification takes over cannot open the earlier requested session', async () => {
  const A = mac([MAC_A]), B = mac([MAC_B]);
  const r = rig([], {A, B});
  let resolveApproval!: (value:boolean)=>void;
  let approvalCurrent!: () => boolean;
  r.state.direct = {loading:false, macs:[MAC_A], open:async (_fp,current)=>{
    approvalCurrent=current;
    return new Promise(resolve=>{resolveApproval=resolve;});
  }};
  await r.tap(MAC_A);
  expect(approvalCurrent()).toBe(true);
  r.state.hosts = [host('B')];
  await r.tap(MAC_B,SESSION.id,'e'.repeat(32));
  expect(approvalCurrent()).toBe(false);
  resolveApproval(true);
  await r.time.advance(0);
  expect(A.lists).toBe(0);
  expect(r.events.filter(event=>event.startsWith('open'))).toEqual([`open B ${SESSION.id} needs-answer`]);
});

test('a transient identity error on a cold start does not turn a valid tap into NO_MAC: the tap re-asks within its wait', async () => {
  const A = mac([new Error('Mac 응답을 확인하지 못했습니다.'), MAC_A]);
  const r = rig([host('A')], {A});
  await r.time.advance(0);
  expect(A.asks).toHaveLength(1);
  await r.time.advance(1_000);
  await r.tap(MAC_A);
  expect(r.events).toEqual([`notice ${N.waiting}`]);
  // The first re-ask is due 2 s after the failure — long before the 60 s background retry and the 45 s wait.
  await r.time.advance(WORKROOM_PUSH_TAP_REPROBE_MS[0]!);
  expect(A.asks).toHaveLength(2);
  expect(r.events).toEqual([`notice ${N.waiting}`, `open A ${SESSION.id} needs-answer`]);
  expect(binds(r.posts)).toEqual([MAC_A]);
  expect(r.posts.filter(body => body.operation === 'ack')).toEqual([{operation: 'ack', id: 'c'.repeat(32)}]);
  // The background retry finds it known and asks nothing more.
  await r.time.advance(WORKROOM_PUSH_IDENTITY_RETRY_MS * 2);
  expect(A.asks).toHaveLength(2);
});

test('a Mac that keeps failing is re-asked on a bounded backoff, then the tap ends as NO_MAC inside the 45 s; a later tap re-asks again', async () => {
  const A = mac([new Error('relay down')]);
  const r = rig([host('A')], {A});
  await r.time.advance(0);
  const start = r.time.now();
  await r.tap(MAC_A);
  await r.time.advance(WORKROOM_PUSH_HOST_WAIT_MS);
  const reasks = A.asks.slice(1).map(ask => ask.at - start);
  expect(reasks).toEqual([2_000, 7_000, 17_000, 37_000]);
  expect(reasks.length).toBe(WORKROOM_PUSH_TAP_REPROBE_MS.length);
  expect(reasks.every(at => at < WORKROOM_PUSH_HOST_WAIT_MS)).toBe(true);
  expect(r.events).toEqual([`notice ${N.waiting}`, `notice ${N.noMac}`]);
  expect(A.lists).toBe(0);
  expect(binds(r.posts)).toEqual([]);
  // Past the one background retry (60 s): nothing is scheduled any more.
  await r.time.advance(WORKROOM_PUSH_IDENTITY_RETRY_MS);
  const asked = A.asks.length;
  await r.time.advance(10 * WORKROOM_PUSH_IDENTITY_RETRY_MS);
  expect(A.asks.length).toBe(asked);
  // The Mac recovers: the next tap's own re-ask finds it, instead of a stuck host waiting the full 45 s.
  A.answers = [MAC_A];
  r.events.length = 0;
  await r.tap(MAC_A, SESSION.id, 'd'.repeat(32));
  await r.time.advance(WORKROOM_PUSH_TAP_REPROBE_MS[0]!);
  expect(r.events).toEqual([`notice ${N.waiting}`, `open A ${SESSION.id} needs-answer`]);
});

test('no Mac settles: NO_MAC exactly at the 45 s timeout, never before, and nothing opens', async () => {
  const A = mac(['hang']);
  // B is paired but not ready (probe false): never asked, never settled.
  const r = rig([host('A'), host('B', 'pair-B', false)], {A, B: mac([MAC_B])});
  await r.time.advance(0);
  await r.tap(MAC_A);
  await r.time.advance(WORKROOM_PUSH_HOST_WAIT_MS - 1);
  expect(r.events).toEqual([`notice ${N.waiting}`]);
  await r.time.advance(1);
  expect(r.events).toEqual([`notice ${N.waiting}`, `notice ${N.noMac}`]);
  expect(A.lists).toBe(0);
});

test('once every Mac settled without a match, NO_MAC comes at once and the selection is not touched', async () => {
  const r = rig([host('A'), host('B')], {A: mac([MAC_A]), B: mac([null])}, 'A');
  await r.time.advance(0);
  await r.tap('e'.repeat(64));
  expect(r.events).toEqual([`notice ${N.waiting}`, `notice ${N.noMac}`]);
});

test('LIST_FAILED: the tapped Mac is found but its session list fails — nothing opens', async () => {
  const A = mac([MAC_A], new Error('터미널 응답을 확인하지 못했습니다.'));
  const r = rig([host('A')], {A});
  await r.time.advance(0);
  await r.tap(MAC_A);
  expect(A.lists).toBe(1);
  expect(r.events).toEqual([`notice ${N.waiting}`, `notice ${N.listFailed}`]);
});

test('a delayed session list is bounded by the original tap deadline and cannot open the Workroom later', async () => {
  const reply = Promise.withResolvers<Session[]>();
  const A = mac([MAC_A], () => reply.promise);
  const r = rig([host('A')], {A});
  await r.tap(MAC_A);
  expect(A.lists).toBe(1);
  await r.time.advance(WORKROOM_PUSH_HOST_WAIT_MS - 1);
  expect(r.events).toEqual([`notice ${N.waiting}`]);
  await r.time.advance(1);
  expect(r.events).toEqual([`notice ${N.waiting}`, `notice ${N.listFailed}`]);

  reply.resolve([SESSION]);
  await r.time.advance(1);
  expect(r.events).toEqual([`notice ${N.waiting}`, `notice ${N.listFailed}`]);
  expect(r.posts.filter(post => post.operation === 'ack')).toHaveLength(1);
  expect(r.time.pending()).toBe(0);
});

test('a second tap cancels the earlier session lookup and opens only its own session', async () => {
  const reply = Promise.withResolvers<Session[]>();
  const A = mac([MAC_A], () => reply.promise);
  const nextSession = {id: 'term_session_two', state:'running'};
  const r = rig([host('A'),host('B')], {A, B:mac([MAC_B], [SESSION, nextSession])});
  await r.tap(MAC_A);
  expect(r.time.pending()).toBe(1);
  await r.time.advance(10_000);
  await r.tap(MAC_B, nextSession.id, 'd'.repeat(32));
  expect(r.time.pending()).toBe(0);
  reply.resolve([SESSION]);
  await r.time.advance(WORKROOM_PUSH_HOST_WAIT_MS);
  expect(r.events).toEqual([`notice ${N.waiting}`, `notice ${N.waiting}`, `open B ${nextSession.id} needs-answer`]);
});

test('a re-pairing between the list and the open is another identity: NO_MAC, nothing opens', async () => {
  let release!: (sessions: Session[]) => void;
  const A = mac([MAC_A], () => new Promise(resolve => { release = resolve; }));
  const r = rig([host('A', 'pair-1')], {A});
  await r.time.advance(0);
  await r.tap(MAC_A);
  expect(A.lists).toBe(1);
  // The phone re-pairs with A while the list is in flight; the new pairing's identity is not read yet.
  A.answers = ['hang'];
  r.state.hosts = [host('A', 'pair-2')];
  r.controller.syncProbes();
  r.controller.changed();
  release([SESSION]);
  await r.time.advance(0);
  expect(r.events).toEqual([`notice ${N.waiting}`, `notice ${N.noMac}`]);
  expect(A.asks.length).toBe(2);
});

test('the same Mac with a new pairing cannot open a session listed under the former grant', async () => {
  let release!: (sessions: Session[]) => void;
  const A = mac([MAC_A], () => new Promise(resolve => { release = resolve; }));
  const r = rig([host('A','old-grant')], {A});
  await r.time.advance(0);
  await r.tap(MAC_A);
  r.state.hosts = [host('A','replacement-grant')];
  r.controller.syncProbes();
  await r.time.advance(0);
  expect(binds(r.posts)).toEqual([MAC_A,MAC_A]);
  release([SESSION]);
  await r.time.advance(0);
  expect(r.events).toEqual([`notice ${N.waiting}`,`notice ${N.noMac}`]);
});

test('the one 60 s background retry: null then a value binds it; an error retries once and only once', async () => {
  const A = mac([null, MAC_A]), B = mac([new Error('relay down')]);
  const r = rig([host('A'), host('B')], {A, B});
  await r.time.advance(WORKROOM_PUSH_IDENTITY_RETRY_MS - 1);
  expect([A.asks.length, B.asks.length]).toEqual([1, 1]);
  await r.time.advance(1);
  expect([A.asks.length, B.asks.length]).toEqual([2, 2]);
  expect(binds(r.posts)).toEqual([MAC_A]);
  await r.time.advance(10 * WORKROOM_PUSH_IDENTITY_RETRY_MS);
  expect([A.asks.length, B.asks.length]).toEqual([2, 2]);
  // A known Mac then opens a tap without waiting.
  await r.tap(MAC_A);
  expect(r.events.at(-1)).toBe(`open A ${SESSION.id} needs-answer`);
});

test('an older Mac\'s coded refusal (the relay\'s TERMINAL_REQUEST_INVALID) settles at once: asked once, never re-asked, no bind', async () => {
  const refusal = new RemoteControlRelayRequestError(AI_TERMINAL_REQUEST_INVALID_CODE, '터미널 요청 형식이 올바르지 않습니다.');
  const C = mac([refusal]);
  const r = rig([host('C')], {C});
  await r.time.advance(0);
  await r.tap(MAC_A);
  expect(r.events).toEqual([`notice ${N.waiting}`, `notice ${N.noMac}`]);
  await r.time.advance(5 * WORKROOM_PUSH_IDENTITY_RETRY_MS);
  await r.tap(MAC_A, SESSION.id, 'd'.repeat(32));
  expect(C.asks).toHaveLength(1);
  expect(binds(r.posts)).toEqual([]);
});

test('host and controller ids holding \':\' or \'|\' are probed with their own exact ids and never collide', async () => {
  const H1 = 'mac:one|x', H2 = 'mac';
  const first = {...host(H1, 'pair:2'), controlId: 'ctl:1|a'}, second = {...host(H2, 'one|x:pair:2'), controlId: 'ctl:2'};
  const macs = {[H1]: mac([MAC_A]), [H2]: mac([MAC_B])};
  const r = rig([first, second], macs);
  await r.time.advance(0);
  expect(macs[H1]!.asks.map(ask => ask.controlId)).toEqual(['ctl:1|a']);
  expect(macs[H2]!.asks.map(ask => ask.controlId)).toEqual(['ctl:2']);
  expect(workroomPushIdentityKey(H1, 'pair:2')).not.toBe(workroomPushIdentityKey('mac:one', '|x:pair:2'));
  expect(JSON.parse(workroomPushProbeKey([first, second]))).toEqual([[H1, 'pair:2', 'ctl:1|a'], [H2, 'one|x:pair:2', 'ctl:2']]);
  expect(JSON.parse(workroomPushHostsKey([first, second, host('z', null)]))).toEqual([[H1, 'pair:2'], [H2, 'one|x:pair:2'], ['z', null]]);
  // A host that is not ready is not part of the probe key; a rebuilt array with the same values is the same key.
  expect(workroomPushProbeKey([first, {...second, probe: false}])).toBe(JSON.stringify([[H1, 'pair:2', 'ctl:1|a']]));
  expect(workroomPushProbeKey([{...first}, {...second}])).toBe(workroomPushProbeKey([first, second]));
  await r.tap(MAC_B);
  expect(r.events.at(-1)).toBe(`open ${H2} ${SESSION.id} needs-answer`);
});

test('the same envelope twice: one ack, one open; a malformed envelope is acked once and never acted on', async () => {
  const r = rig([host('A')], {A: mac([MAC_A])});
  await r.time.advance(0);
  await r.tap(MAC_A);
  await r.tap(MAC_A);
  expect(r.posts.filter(body => body.operation === 'ack')).toHaveLength(1);
  expect(r.events.filter(event => event.startsWith('open'))).toHaveLength(1);
  const bad = {id: '1'.repeat(32), tap: {mac: MAC_A, session: workroomPushSession(SESSION.id), turn: 4, kind: 'needs-answer'}};
  r.events.length = 0;
  for (let i = 0; i < 2; i++) { r.ready.push(structuredClone(bad)); await r.controller.pull(); await flush(); }
  expect(r.posts.filter(body => body.operation === 'ack').map(body => body.id)).toEqual(['c'.repeat(32), '1'.repeat(32)]);
  expect(r.events).toEqual([]);
});

test('stop() cancels a waiting tap: nothing is said or opened after it, and no timer is left', async () => {
  const r = rig([host('A')], {A: mac(['hang'])});
  await r.time.advance(0);
  await r.tap(MAC_A);
  r.controller.stop();
  await r.time.advance(WORKROOM_PUSH_HOST_WAIT_MS * 2);
  expect(r.events).toEqual([`notice ${N.waiting}`]);
  expect(r.time.pending()).toBe(0);
});
