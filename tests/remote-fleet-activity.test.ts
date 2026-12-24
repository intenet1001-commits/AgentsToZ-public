import {describe, expect, test} from 'bun:test';
import {AI_TERMINAL_ACTIVITY_FEATURE, AI_TERMINAL_UNKNOWN_REQUEST_ERROR, type AiTerminalRequest, type AiTerminalResponse, type AiTerminalSummary} from '../src/aiTerminalProtocol';
import {FLEET_STATES_FAILED, fleetMacStateBadge, fleetMacStatesText, fleetMacStateTone, type FleetMacStates} from '../src/remoteFleetActivity';
import {phoneDateTime} from '../src/phoneTime';
import {FLEET_ACTIVITY_HOT_MS, FLEET_ACTIVITY_IDLE_MS, FLEET_ACTIVITY_RETRY_MS, FLEET_WAITING_ROWS, createFleetActivityReader, fleetMacBadge, fleetWaitingSummary,
  type FleetActivityState} from '../src/remoteFleetActivity';

const session = (id: string, targetId: string, agent: AiTerminalSummary['agent'] = 'claude', state: 'running' | 'exited' = 'running'): AiTerminalSummary =>
  ({id, targetId, agent, state, createdAt: '2026-11-30T00:00:00.000Z', exitCode: null, cols: 80, rows: 24});

interface FakeMac {features: string[] | 'refuse'; sessions: AiTerminalSummary[]; activity: {sessionId: string; state: string; since: number; exact: boolean}[] | 'refuse' | 'fail'; calls: string[]}
function harness(macs: Record<string, FakeMac>) {
  let clock = 1_000_000;
  let state: FleetActivityState = {};
  const pending: Promise<unknown>[] = [];
  const reader = createFleetActivityReader({
    now: () => clock,
    requestId: () => 'r',
    send: async (hostId: string, request: AiTerminalRequest): Promise<AiTerminalResponse> => {
      const mac = macs[hostId]!;
      const r = request as AiTerminalRequest & {capabilities?: boolean};
      mac.calls.push(r.operation === 'list' && r.capabilities ? 'list+capabilities' : r.operation);
      if (r.operation === 'list') {
        if (r.capabilities && mac.features === 'refuse') throw new Error(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
        return {sessions: mac.sessions, ...(r.capabilities ? {features: mac.features as string[]} : {})};
      }
      if (r.operation === 'activity') {
        if (mac.activity === 'refuse') throw new Error(AI_TERMINAL_UNKNOWN_REQUEST_ERROR);
        if (mac.activity === 'fail') throw new Error('network');
        return {activity: mac.activity};
      }
      throw new Error('unexpected ' + r.operation);
    },
  }, next => { state = next; });
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise(r => setTimeout(r, 0)); };
  return {reader, pending, advance: (ms: number) => { clock += ms; }, state: () => state, settle};
}

describe('fleet activity reader', () => {
  test('probes once, then reads activity; a Mac without the feature is never asked again', async () => {
    const a: FakeMac = {features: ['terminal-submission-v1', AI_TERMINAL_ACTIVITY_FEATURE], sessions: [session('s-a1', 'pA')], activity: [{sessionId: 's-a1', state: 'needs-answer', since: 5, exact: false}], calls: []};
    const b: FakeMac = {features: ['terminal-submission-v1'], sessions: [session('s-b1', 'pB')], activity: [], calls: []};
    const h = harness({A: a, B: b});
    h.reader.tick(['A', 'B'], true); await h.settle();
    expect(a.calls).toEqual(['list+capabilities', 'activity']);
    expect(b.calls).toEqual(['list+capabilities']);
    expect(h.state().A!.support).toBe(true);
    expect(h.state().B!.support).toBe(false);
    // A question waits on A: the next look is 15 s later, not sooner; B is never asked again.
    h.advance(FLEET_ACTIVITY_HOT_MS - 1); h.reader.tick(['A', 'B'], true); await h.settle();
    expect(a.calls.length).toBe(2);
    h.advance(1); h.reader.tick(['A', 'B'], true); await h.settle();
    expect(a.calls).toEqual(['list+capabilities', 'activity', 'activity']);
    h.advance(10 * FLEET_ACTIVITY_IDLE_MS); h.reader.tick(['A', 'B'], true); await h.settle();
    expect(b.calls).toEqual(['list+capabilities']);
  });

  test('idle Macs are read every 30 s; nothing while hidden; nothing to a Mac outside ready', async () => {
    const a: FakeMac = {features: [AI_TERMINAL_ACTIVITY_FEATURE], sessions: [session('s1', 'p')], activity: [{sessionId: 's1', state: 'idle', since: 1, exact: true}], calls: []};
    const h = harness({A: a});
    h.reader.tick(['A'], true); await h.settle();
    expect(a.calls.length).toBe(2);
    h.advance(FLEET_ACTIVITY_HOT_MS); h.reader.tick(['A'], true); await h.settle();
    expect(a.calls.length).toBe(2);
    h.advance(FLEET_ACTIVITY_IDLE_MS); h.reader.tick(['A'], false); await h.settle();
    expect(a.calls.length).toBe(2);
    h.reader.tick([], true); await h.settle();
    expect(a.calls.length).toBe(2);
    h.reader.tick(['A'], true); await h.settle();
    expect(a.calls.length).toBe(3);
  });

  test('one request per Mac at a time', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    let calls = 0;
    const reader = createFleetActivityReader({now: () => 0, send: async () => { calls++; await gate; return {sessions: [], features: []}; }}, () => {});
    reader.tick(['A'], true); reader.tick(['A'], true); reader.tick(['A'], true);
    await Promise.resolve();
    expect(calls).toBe(1);
    release();
  });

  test('an older Mac that refuses capabilities, or later refuses activity, stops being asked', async () => {
    const old: FakeMac = {features: 'refuse', sessions: [], activity: [], calls: []};
    const back: FakeMac = {features: [AI_TERMINAL_ACTIVITY_FEATURE], sessions: [session('s1', 'p')], activity: [{sessionId: 's1', state: 'working', since: 1, exact: true}], calls: []};
    const h = harness({O: old, R: back});
    h.reader.tick(['O', 'R'], true); await h.settle();
    back.activity = 'refuse';
    h.advance(FLEET_ACTIVITY_HOT_MS); h.reader.tick(['O', 'R'], true); await h.settle();
    expect(h.state().R!.support).toBe(false);
    expect(h.state().R!.entries).toBeNull();
    h.advance(10 * FLEET_ACTIVITY_IDLE_MS); h.reader.tick(['O', 'R'], true); await h.settle();
    expect(old.calls).toEqual(['list+capabilities']);
    expect(back.calls).toEqual(['list+capabilities', 'activity', 'activity']);
  });

  test('a failed look keeps the last states and says so; a failed probe is retried after 30 s', async () => {
    const a: FakeMac = {features: [AI_TERMINAL_ACTIVITY_FEATURE], sessions: [session('s1', 'p')], activity: [{sessionId: 's1', state: 'turn-finished', since: 9, exact: true}], calls: []};
    const h = harness({A: a});
    h.reader.tick(['A'], true); await h.settle();
    const readAt = h.state().A!.readAt;
    a.activity = 'fail';
    h.advance(FLEET_ACTIVITY_IDLE_MS); h.reader.tick(['A'], true); await h.settle();
    expect(h.state().A!.failed).toBe(true);
    expect(h.state().A!.entries?.[0]?.state).toBe('turn-finished');
    expect(h.state().A!.readAt).toBe(readAt);

    let probes = 0;
    let clock = 0;
    const flaky = createFleetActivityReader({now: () => clock, send: async () => { probes++; throw new Error('offline'); }}, () => {});
    flaky.tick(['X'], true); await new Promise(r => setTimeout(r, 0));
    flaky.tick(['X'], true); await new Promise(r => setTimeout(r, 0));
    expect(probes).toBe(1);
    clock += FLEET_ACTIVITY_RETRY_MS; flaky.tick(['X'], true); await new Promise(r => setTimeout(r, 0));
    expect(probes).toBe(2);
  });

  test('the list is read again only when the snapshot disagrees, at most every 30 s', async () => {
    const a: FakeMac = {features: [AI_TERMINAL_ACTIVITY_FEATURE], sessions: [session('s1', 'p')], activity: [{sessionId: 's1', state: 'idle', since: 1, exact: true}, {sessionId: 's2', state: 'working', since: 2, exact: false}], calls: []};
    const h = harness({A: a});
    h.reader.tick(['A'], true); await h.settle();
    // Probed (listed) just now: the disagreeing snapshot does not list again yet.
    expect(a.calls).toEqual(['list+capabilities', 'activity']);
    a.sessions = [session('s1', 'p'), session('s2', 'p', 'codex')];
    h.advance(FLEET_ACTIVITY_HOT_MS); h.reader.tick(['A'], true); await h.settle();
    expect(a.calls).toEqual(['list+capabilities', 'activity', 'activity']);
    h.advance(FLEET_ACTIVITY_HOT_MS); h.reader.tick(['A'], true); await h.settle();
    expect(a.calls).toEqual(['list+capabilities', 'activity', 'activity', 'activity', 'list']);
    expect(h.state().A!.sessions!.map(s => s.id)).toEqual(['s1', 's2']);
  });

  test('new questions and results become openable on the first snapshot, with subsequent list repairs rate limited', async () => {
    let clock = 100;
    let state: FleetActivityState = {};
    let readyResult = false;
    let followupMissing = false;
    const calls: string[] = [];
    const reader = createFleetActivityReader({now: () => clock, send: async (host, request) => {
      expect(host).toBe('B');
      calls.push(request.operation);
      if (request.operation === 'list') return {features: [AI_TERMINAL_ACTIVITY_FEATURE], sessions: readyResult ? [session('question', 'p'), session('result', 'p')] : []};
      expect(request.operation).toBe('activity');
      readyResult = true;
      return {activity: [{sessionId: 'question', state: 'needs-answer', since: 8, exact: false},
        {sessionId: 'result', state: 'turn-finished', since: 9, exact: true},
        ...(followupMissing ? [{sessionId: 'new-question', state: 'needs-answer' as const, since: 10, exact: true}] : [])]};
    }}, next => { state = next; });
    const ready = [{hostId: 'B', name: '다른 Mac', projects: [{controlId: 'p', name: '블로그'}]}];
    const tick = async () => { reader.tick(['B'], true); await new Promise(resolve => setTimeout(resolve, 0)); };
    await tick();
    expect(calls).toEqual(['list', 'activity', 'list']);
    expect(fleetWaitingSummary(ready, state, () => ({})).rows.map(row => [row.hostId, row.session.id])).toEqual([['B', 'question'], ['B', 'result']]);
    followupMissing = true;
    clock += FLEET_ACTIVITY_HOT_MS;
    await tick();
    expect(calls).toEqual(['list', 'activity', 'list', 'activity']);
    clock += FLEET_ACTIVITY_HOT_MS;
    await tick();
    expect(calls).toEqual(['list', 'activity', 'list', 'activity', 'activity', 'list']);
  });

  test('a failed list identifies its host while a second Mac still supplies its result', async () => {
    let clock = 0;
    let online = false;
    let state: FleetActivityState = {};
    const reader = createFleetActivityReader({now: () => clock, support: {get: host => host === 'B' ? true : undefined, set: () => {}}, send: async (host, request) => {
      if (host === 'legacy') return {features: [], sessions: []};
      if ((host === 'B' || host === 'unknown') && !online) throw Error('connection timed out');
      if (request.operation === 'list') return {features: [AI_TERMINAL_ACTIVITY_FEATURE], sessions: host === 'C' ? [session('result', 'p')] : []};
      return {activity: host === 'C' ? [{sessionId: 'result', state: 'turn-finished', since: 10, exact: true}] : []};
    }}, next => { state = next; });
    const ready = ['B', 'C', 'legacy', 'unknown'].map(hostId => ({hostId, name: hostId, projects: [{controlId: 'p', name: '블로그'}]}));
    const read = async () => { reader.tick(ready.map(host => host.hostId), true); await new Promise(resolve => setTimeout(resolve, 0)); };
    await read();
    const first = fleetWaitingSummary(ready, state, () => ({}));
    expect(first.macs.filter(host => host.failed).map(host => [host.hostId, host.readAt, host.finished])).toEqual([['B', null, 0], ['unknown', null, 0]]);
    expect(first.rows.map(row => row.hostId)).toEqual(['C']);
    online = true;
    clock += FLEET_ACTIVITY_RETRY_MS;
    await read();
    const recovered = fleetWaitingSummary(ready, state, () => ({}));
    expect(recovered.macs.map(host => [host.hostId, host.failed])).toEqual([['B', false], ['C', false], ['unknown', false]]);
  });

  test('a hidden page or a host leaving ready cannot start follow-up reads', async () => {
    let releaseB!: () => void, releaseC!: () => void;
    const listGate = new Promise<void>(resolve => { releaseB = resolve; });
    const activityGate = new Promise<void>(resolve => { releaseC = resolve; });
    const calls: string[] = [];
    const reader = createFleetActivityReader({send: async (host, request) => {
      calls.push(`${host}:${request.operation}`);
      if (host === 'B') await listGate;
      if (request.operation === 'activity') {
        await activityGate;
        return {activity: [{sessionId: 'new', state: 'needs-answer', since: 1, exact: false}]};
      }
      return {features: [AI_TERMINAL_ACTIVITY_FEATURE], sessions: []};
    }}, () => {});
    reader.tick(['B'], true);
    reader.tick(['C'], true);
    releaseB();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls).toEqual(['B:list', 'C:list', 'C:activity']);
    reader.tick(['C'], false);
    releaseC();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(calls).toEqual(['B:list', 'C:list', 'C:activity']);
  });

  test('a failed result-list repair keeps the unknown state until identities can be read', async () => {
    let clock = 0;
    let listCount = 0;
    let state: FleetActivityState = {};
    const reader = createFleetActivityReader({now: () => clock, send: async (_host, request) => {
      if (request.operation !== 'list') return {activity: [{sessionId: 'question', state: 'needs-answer', since: 1, exact: false}]};
      listCount++;
      if (listCount === 2) throw Error('network');
      return {features: [AI_TERMINAL_ACTIVITY_FEATURE], sessions: listCount === 1 ? [] : [session('question', 'p')]};
    }}, next => { state = next; });
    const ready = [{hostId: 'B', name: 'Mac B', projects: [{controlId: 'p', name: '블로그'}]}];
    const read = async () => {
      reader.tick(['B'], true);
      await new Promise(resolve => setTimeout(resolve, 0));
      return fleetWaitingSummary(ready, state, () => ({}));
    };
    const first = await read();
    expect(first.macs[0]).toMatchObject({failed: true, readAt: null, needsAnswer: 0});
    expect(first.rows).toEqual([]);
    clock += FLEET_ACTIVITY_HOT_MS;
    const throttled = await read();
    expect(listCount).toBe(2);
    expect(throttled.macs[0]).toMatchObject({failed: true, readAt: null, needsAnswer: 0});
    clock += FLEET_ACTIVITY_HOT_MS;
    const fixed = await read();
    expect(fixed.macs[0]).toMatchObject({failed: false, readAt: clock, needsAnswer: 1});
    expect(fixed.rows[0]?.session.id).toBe('question');
  });

  test('a second host can publish its result while the first is still reconciling', async () => {
    let startRepair!: () => void, releaseRepair!: () => void;
    const started = new Promise<void>(resolve => { startRepair = resolve; });
    const repair = new Promise<void>(resolve => { releaseRepair = resolve; });
    let state: FleetActivityState = {};
    let listsB = 0;
    const reader = createFleetActivityReader({now: () => 10, send: async (host, request) => {
      const id = host === 'B' ? 'question' : 'result';
      if (request.operation === 'activity') return {activity: [{sessionId: id, state: host === 'B' ? 'needs-answer' : 'turn-finished', since: 1, exact: true}]};
      if (host === 'B') {
        if (++listsB === 1) return {features: [AI_TERMINAL_ACTIVITY_FEATURE], sessions: []};
        startRepair();
        await repair;
      }
      return {features: [AI_TERMINAL_ACTIVITY_FEATURE], sessions: [session(id, 'p')]};
    }}, next => { state = next; });
    const ready = ['B', 'C'].map(hostId => ({hostId, name: hostId, projects: [{controlId: 'p', name: '블로그'}]}));
    reader.tick(['B', 'C'], true);
    await started;
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(state.B).toMatchObject({sessions: [], entries: null, readAt: null});
    expect(fleetWaitingSummary(ready, state, () => ({})).rows.map(row => row.hostId)).toEqual(['C']);
    releaseRepair();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(fleetWaitingSummary(ready, state, () => ({})).rows.map(row => row.hostId)).toEqual(['B', 'C']);
  });

  test('a page-life answer from another surface spares the probe; its own answer is shared back', async () => {
    const known = new Map<string, boolean>([['K', true], ['N', false]]);
    const support = {get: (h: string) => known.get(h), set: (h: string, v: boolean) => { known.set(h, v); }};
    const ops: string[] = [];
    const reader = createFleetActivityReader({now: () => 0, support, send: async (h, r) => {
      const capabilities = (r as {capabilities?: boolean}).capabilities;
      ops.push(`${h}:${r.operation}${capabilities ? '+capabilities' : ''}`);
      return r.operation === 'list' ? {sessions: [], ...(capabilities ? {features: [AI_TERMINAL_ACTIVITY_FEATURE]} : {})} : {activity: []};
    }}, () => {});
    reader.tick(['K', 'N', 'U'], true);
    await new Promise(r => setTimeout(r, 0));
    expect(ops.sort()).toEqual(['K:activity', 'K:list', 'U:activity', 'U:list+capabilities']);
    expect(known.get('U')).toBe(true);
  });

  test('never sends seen or a long-poll', async () => {
    const sent: AiTerminalRequest[] = [];
    const reader = createFleetActivityReader({now: () => 0, send: async (_h, r) => { sent.push(r); return r.operation === 'list' ? {sessions: [], features: [AI_TERMINAL_ACTIVITY_FEATURE]} : {activity: []}; }}, () => {});
    reader.tick(['A'], true); await new Promise(r => setTimeout(r, 0));
    expect(sent.map(r => r.operation)).toEqual(['list', 'activity']);
    expect((sent[1] as {waitMs?: number}).waitMs).toBe(0);
    expect(sent.some(r => (r.operation as string) === 'seen' || 'after' in r)).toBe(false);
  });
});

describe('fleet waiting summary', () => {
  const projects = [{controlId: 'pA', name: '블로그'}, {controlId: 'pB', name: '쇼핑몰'}];
  const state: FleetActivityState = {
    M2: {support: true, failed: false, readAt: 10, sessions: [session('a', 'pA'), session('b', 'pA', 'codex'), session('c', 'pB'), session('d', 'pB', 'codex'), session('e', 'hidden'), session('f', 'pA', 'agy', 'exited')],
      entries: [
        {sessionId: 'a', state: 'turn-finished', since: 50, exact: true},
        {sessionId: 'b', state: 'needs-answer', since: 20, exact: false},
        {sessionId: 'c', state: 'working', since: 30, exact: true},
        {sessionId: 'd', state: 'turn-finished', since: 40, exact: false},
        {sessionId: 'e', state: 'needs-answer', since: 60, exact: false},
        {sessionId: 'f', state: 'exited', since: 70, exact: true},
      ]},
    M3: {support: false, failed: false, readAt: null, sessions: [session('z', 'pA')], entries: null},
  };
  const ready = [{hostId: 'M2', name: '아젠투지 2호', projects}, {hostId: 'M3', name: '아젠투지 3호', projects}];

  test('응답 필요 → 완료 → 응답 멈춤; working is counted; unknown projects and ended sessions are left out', () => {
    const summary = fleetWaitingSummary(ready, state, () => ({}));
    expect(summary.rows.map(r => [r.session.id, r.presentation.label])).toEqual([['b', '응답 필요'], ['a', '완료'], ['d', '응답 멈춤']]);
    expect(summary.rows[0]!.hostName).toBe('아젠투지 2호');
    expect(summary.rows[0]!.label).toContain('블로그');
    expect(summary.macs).toEqual([{hostId: 'M2', hostName: '아젠투지 2호', needsAnswer: 1, finished: 1, stopped: 1, working: 1, readAt: 10, failed: false}]);
    expect(fleetMacBadge(summary.macs[0])).toBe('응답 필요 1');
  });

  test('a finished turn acknowledged on this phone drops out; a question never does', () => {
    const summary = fleetWaitingSummary(ready, state, (host): Record<string, number> => host === 'M2' ? {a: 50, b: 20} : {});
    expect(summary.rows.map(r => r.session.id)).toEqual(['b', 'd']);
    // A later turn is new again.
    const later = fleetWaitingSummary(ready, state, () => ({a: 49}));
    expect(later.rows.map(r => r.session.id)).toContain('a');
  });

  test('a Mac outside ready (selected, quiet, offline) shows nothing', () => {
    expect(fleetWaitingSummary([], state, () => ({}))).toEqual({rows: [], more: 0, macs: []});
  });

  test('the first failed activity read names only the supported Mac and shows no guessed work', async () => {
    const h = harness({
      M2: {features: [AI_TERMINAL_ACTIVITY_FEATURE], sessions: [session('s-b1', 'pA')], activity: 'fail', calls: []},
      M3: {features: [], sessions: [], activity: [], calls: []},
    });
    h.reader.tick(['M2', 'M3'], true);
    await h.settle();
    expect(h.state().M2).toMatchObject({support: true, entries: null, readAt: null, failed: true});
    expect(fleetWaitingSummary(ready, h.state(), () => ({}))).toEqual({
      rows: [], more: 0, macs: [{hostId: 'M2', hostName: '아젠투지 2호', needsAnswer: 0, finished: 0, stopped: 0, working: 0, readAt: null, failed: true}],
    });
  });

  test('at most six rows, the rest counted; badges', () => {
    const many: FleetActivityState = {M: {support: true, failed: false, readAt: 1,
      sessions: Array.from({length: 9}, (_, i) => session(`s${i}`, 'pA')),
      entries: Array.from({length: 9}, (_, i) => ({sessionId: `s${i}`, state: 'needs-answer', since: i, exact: false}))}};
    const summary = fleetWaitingSummary([{hostId: 'M', name: 'M', projects}], many, () => ({}));
    expect(summary.rows.length).toBe(FLEET_WAITING_ROWS);
    expect(summary.more).toBe(3);
    expect(summary.rows[0]!.session.id).toBe('s8');
    expect(fleetMacBadge({needsAnswer: 0, finished: 2, stopped: 1})).toBe('완료 2');
    expect(fleetMacBadge({needsAnswer: 0, finished: 0, stopped: 1})).toBe('응답 멈춤 1');
    expect(fleetMacBadge({needsAnswer: 0, finished: 0, stopped: 0})).toBe('');
    expect(fleetMacBadge(undefined)).toBe('');
  });
});

describe('「연결한 Mac」 states (2026-12-07): the folded badge and 「자세히」\'s 워크룸 상태', () => {
  const state = (over: Partial<FleetMacStates> = {}): FleetMacStates => ({needsAnswer: 0, finished: 0, stopped: 0, working: 0, readAt: null, failed: false, ...over});
  test('the badge: the tab badge first, else 작업 중 N; a failed read says so; no entry says nothing', () => {
    expect(fleetMacStateBadge(undefined)).toBe('');
    expect(fleetMacStateBadge(state())).toBe('');
    expect(fleetMacStateBadge(state({needsAnswer: 1, finished: 2, working: 3}))).toBe('응답 필요 1');
    expect(fleetMacStateBadge(state({finished: 2, working: 3}))).toBe('완료 2');
    expect(fleetMacStateBadge(state({stopped: 1, working: 3}))).toBe('응답 멈춤 1');
    expect(fleetMacStateBadge(state({working: 3}))).toBe('작업 중 3');
    expect(fleetMacStateBadge(state({failed: true, needsAnswer: 1}))).toBe(FLEET_STATES_FAILED);
    expect(FLEET_STATES_FAILED).toBe('상태 확인 못 함');
    expect(fleetMacStateTone(state({needsAnswer: 1}))).toBe('waiting');
    expect(fleetMacStateTone(state({working: 1}))).toBe('working');
    expect(fleetMacStateTone(state({failed: true}))).toBe('failed');
    expect(fleetMacStateTone(state())).toBe('');
    expect(fleetMacStateTone(undefined)).toBe('');
  });
  test('the detail: every count with zeros left out, or 「기다리는 작업 없음」, then when it was read', () => {
    const now = Date.parse('2026-12-07T03:00:00.000Z');
    const at = now - 60_000;
    expect(fleetMacStatesText(state({needsAnswer: 1, finished: 1, stopped: 1, working: 2, readAt: at}), now))
      .toBe(`응답 필요 1 · 작업 중 2 · 완료 1 · 응답 멈춤 1 · ${phoneDateTime(at, now)} 확인`);
    expect(fleetMacStatesText(state({readAt: at}), now)).toBe(`기다리는 작업 없음 · ${phoneDateTime(at, now)} 확인`);
    expect(fleetMacStatesText(state(), now)).toBe('기다리는 작업 없음');
    expect(fleetMacStatesText(state({failed: true, readAt: at}), now)).toBe(`상태 확인 못 함 · ${phoneDateTime(at, now)} 확인`);
    expect(fleetMacStatesText(state({failed: true, needsAnswer: 1}), now)).toBe('상태 확인 못 함 · 응답 필요 1');
  });
  test('the other Macs\' summary already carries every field the card shows', () => {
    const keys: (keyof FleetMacStates)[] = ['needsAnswer', 'finished', 'stopped', 'working', 'readAt', 'failed'];
    const summary = fleetWaitingSummary([{hostId: 'host-b', name: 'B', projects: []}], {'host-b': {support: true, sessions: [], entries: [], readAt: 5, failed: false}}, () => ({}));
    for (const key of keys) expect(summary.macs[0]).toHaveProperty(key);
  });
});
