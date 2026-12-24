/**
 * S2 and S5 — the cold-start order (src/remoteColdStart.ts): the pure decisions, and the same decisions driving the real
 * phone controller and Mac agent on the cold-path harness's virtual clock (scripts/perf/remote-cold-path.ts). Order 's2' is
 * S2 alone (the reference S5 is judged against); 'planned' (the default) adds S5's saved-anchor read.
 */
import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {
  REMOTE_COLD_HINT_RESULT_ATTEMPTS, REMOTE_COLD_HINT_STANDS_MS, REMOTE_COLD_REST_AFTER_PROJECTS_MS, REMOTE_COLD_REST_LIMIT_MS, remoteColdAgentsHint, remoteColdGateNote, remoteColdGateStart, remoteColdGateStep, remoteColdHintStandsIn, remoteColdOtherReadsMayRun,
  remoteColdPollProbeMayRun, remoteColdProbeFirst, remoteColdRestOpen, remoteColdRestOpensInMs, remoteColdStartOrder, remoteColdSweepMayRun,
} from '../src/remoteColdStart';
import {simulateColdOpen} from '../scripts/perf/remote-cold-path';

function seeded(seed: number) {
  let state = seed >>> 0;
  return () => { state = (state * 1_664_525 + 1_013_904_223) >>> 0; return state / 2 ** 32; };
}

describe('the order', () => {
  test('known features: page 0 and the screen first, the owed extended probe after them, then the rest', () => {
    expect(remoteColdStartOrder({featuresKnown: true, entry: false, anchoredAgents: false, extendedOwed: true}))
      .toEqual(['page0', 'screen', 'probe.extended', 'rest']);
  });

  test('unknown features (a restarted Mac): the probe is first, before any workspace read', () => {
    expect(remoteColdStartOrder({featuresKnown: false, entry: true, anchoredAgents: true, extendedOwed: true}))
      .toEqual(['probe', 'entry', 'page0', 'screen', 'rest']);
    expect(remoteColdProbeFirst({featuresKnown: false})).toBe(true);
    expect(remoteColdProbeFirst({featuresKnown: true})).toBe(false);
  });

  test('a chosen session (entry) goes before page 0', () => {
    expect(remoteColdStartOrder({featuresKnown: true, entry: true, anchoredAgents: false, extendedOwed: false}))
      .toEqual(['entry', 'page0', 'screen', 'rest']);
  });

  test('S5: with the saved anchor, 「에이전트」 is read before page 0 and stands as the screen\'s first read', () => {
    expect(remoteColdStartOrder({featuresKnown: true, entry: false, anchoredAgents: true, extendedOwed: true}))
      .toEqual(['agents', 'page0', 'probe.extended', 'rest']);
  });

  test('S5: the saved anchor is used only on the token it was minted under, with known workspace features, before page 0', () => {
    const base = {featuresKnown: true, workspaceSupported: true, sameToken: true, projectsReceived: false, savedAnchor: 'ctl_saved'};
    expect(remoteColdAgentsHint(base)).toBe('ctl_saved');
    expect(remoteColdAgentsHint({...base, sameToken: false})).toBeNull();
    expect(remoteColdAgentsHint({...base, featuresKnown: false})).toBeNull();
    expect(remoteColdAgentsHint({...base, workspaceSupported: false})).toBeNull();
    expect(remoteColdAgentsHint({...base, projectsReceived: true})).toBeNull();
    expect(remoteColdAgentsHint({...base, savedAnchor: undefined})).toBeNull();
    expect(remoteColdAgentsHint({...base, savedAnchor: ''})).toBeNull();
  });
});

describe('S5: the hint stands in for the list\'s first read only for its own session (review 2026-12-05)', () => {
  test('while its id is a live project\'s, for one 20 s turn; a renewed session\'s new ids read at once', () => {
    const hint = {at: 1_000, anchor: 'ctl_saved'};
    const live = [{controlId: 'ctl_other'}, {controlId: 'ctl_saved'}];
    // The Mac answers for every project whichever is named: page 0's order does not matter.
    expect(remoteColdHintStandsIn(hint, live, 1_000 + REMOTE_COLD_HINT_STANDS_MS - 1)).toBe(true);
    expect(remoteColdHintStandsIn(hint, live, 1_000 + REMOTE_COLD_HINT_STANDS_MS)).toBe(false);
    // A Mac that restarted (`session.ready`) mints new control ids: the hint's rows came from a process that no longer runs.
    expect(remoteColdHintStandsIn(hint, [{controlId: 'ctl_new'}], 2_000)).toBe(false);
    expect(remoteColdHintStandsIn(hint, [], 2_000)).toBe(false);
    expect(remoteColdHintStandsIn(undefined, live, 2_000)).toBe(false);
    expect(remoteColdHintStandsIn({at: 1_000, anchor: ''}, [{controlId: ''}], 2_000)).toBe(false);
  });

  test('the list skips its first read through that decision, with the id the portal\'s hint named', () => {
    const list = readFileSync(new URL('../src/RemoteAgentsList.tsx', import.meta.url), 'utf8');
    const portal = readFileSync(new URL('../src/remote-control-portal-main.tsx', import.meta.url), 'utf8');
    expect(list).toContain('!remoteColdHintStandsIn(hintedAt.get(host),projectsRef.current,Date.now())');
    expect(list).not.toContain('hintedRecently');
    expect(portal).toContain('offerRemoteAgentsHint(hostId, result.agents.rows, hint)');
  });
});

describe('the gate in front of steps 4 and 5', () => {
  test('opens on the screen\'s first read, 4 s after page 0, or 20 s after the open — whichever comes first', () => {
    const gate = remoteColdGateStart(1_000);
    expect(remoteColdRestOpen(gate, 1_000)).toBe(false);
    expect(remoteColdRestOpensInMs(gate, 1_000)).toBe(REMOTE_COLD_REST_LIMIT_MS);
    const listed = remoteColdGateNote(gate, 'projects', 3_000);
    expect(remoteColdRestOpensInMs(listed, 3_000)).toBe(REMOTE_COLD_REST_AFTER_PROJECTS_MS);
    expect(remoteColdRestOpen(listed, 3_000 + REMOTE_COLD_REST_AFTER_PROJECTS_MS)).toBe(true);
    expect(remoteColdRestOpen(remoteColdGateNote(listed, 'screen', 3_500), 3_500)).toBe(true);
    expect(remoteColdRestOpen(gate, 1_000 + REMOTE_COLD_REST_LIMIT_MS)).toBe(true);
    // The first time wins: a later page 0 does not push the gate back.
    expect(remoteColdGateNote(listed, 'projects', 9_000)).toBe(listed);
    expect(remoteColdRestOpen(null, 0)).toBe(true);
  });

  test('an older Mac on a restored open: the owed extended probe the screen waits on goes right after the connect path (review 2026-12-05)', () => {
    // Known features without workspace-v1: 「에이전트」 is 「checking」 until the extended answer, nothing on screen can open
    // the gate, and the sweep's older-Mac exception needs that answer. The gate must not hold it.
    expect(remoteColdPollProbeMayRun({restOpen: false, featuresKnown: true, connecting: false, screenWaitsOnProbe: true})).toBe(true);
    // Still never while the connect path runs (it would queue ahead of page 0).
    expect(remoteColdPollProbeMayRun({restOpen: false, featuresKnown: true, connecting: true, screenWaitsOnProbe: true})).toBe(false);
    const portal = readFileSync(new URL('../src/remote-control-portal-main.tsx', import.meta.url), 'utf8');
    expect(portal).toContain("screenWaitsOnProbe: remoteFeatureAvailability(next, MOBILE_WORKSPACE_FEATURE) === 'checking'");
  });

  test('a timer tick that finds the gate still closed renders again, so the next timer is armed (review 2026-12-05)', () => {
    const listed = remoteColdGateNote(remoteColdGateNote(remoteColdGateStart(0), 'connected', 500), 'projects', 1_000);
    // The timer fired at 5 000 on its own clock, but the wall clock it reads stepped back: still closed.
    const lagging = remoteColdGateStep(listed, 'tick', 4_990);
    expect(lagging).toEqual({gate: listed, render: true});
    expect(remoteColdRestOpensInMs(lagging.gate, 4_990)).toBe(10);
    expect(remoteColdGateStep(listed, 'tick', 5_000)).toEqual({gate: null, render: true});
    // Other events render only when they change something.
    expect(remoteColdGateStep(listed, 'projects', 2_000)).toEqual({gate: listed, render: false});
    expect(remoteColdGateStep(listed, 'screen', 2_000)).toEqual({gate: null, render: true});
    expect(remoteColdGateStep(listed, 'open', 2_000)).toEqual({gate: null, render: true});
    const portal = readFileSync(new URL('../src/remote-control-portal-main.tsx', import.meta.url), 'utf8');
    expect(portal).toContain('const step = remoteColdGateStep(gate, event, Date.now());');
    expect(portal).toContain('if (step.render) setColdGateRevision(revision => revision + 1);');
  });

  test('the sweep waits, except with the Workroom panel on screen or an older Mac\'s whole-catalog feeds', () => {
    expect(remoteColdSweepMayRun({restOpen: false, workroomPanelVisible: false, olderMac: false})).toBe(false);
    expect(remoteColdSweepMayRun({restOpen: false, workroomPanelVisible: true, olderMac: false})).toBe(true);
    expect(remoteColdSweepMayRun({restOpen: false, workroomPanelVisible: false, olderMac: true})).toBe(true);
    expect(remoteColdSweepMayRun({restOpen: true, workroomPanelVisible: false, olderMac: false})).toBe(true);
    expect(remoteColdOtherReadsMayRun({restOpen: false})).toBe(false);
  });

  test('the poll never doubles the connect path\'s probe; unknown features after it go at once; an owed extended probe waits', () => {
    const may = (input: {restOpen: boolean; featuresKnown: boolean; connecting: boolean; screenWaitsOnProbe?: boolean}) =>
      remoteColdPollProbeMayRun({screenWaitsOnProbe: false, ...input});
    expect(may({restOpen: false, featuresKnown: false, connecting: true})).toBe(false);
    expect(may({restOpen: false, featuresKnown: false, connecting: false})).toBe(true);
    expect(may({restOpen: false, featuresKnown: true, connecting: false})).toBe(false);
    expect(may({restOpen: true, featuresKnown: true, connecting: false})).toBe(true);
    const connected = remoteColdGateNote(remoteColdGateStart(0), 'connected', 5);
    expect(connected.connecting).toBe(false);
  });
});

describe('on the virtual clock (real controller, real Mac agent)', () => {
  test('known features: 「에이전트」 right after page 0 — no probe, roots, weekly card or sweep page ahead of it', async () => {
    const run = await simulateColdOpen({rpcMs: 300, mac: 'active', order: 's2'});
    expect(run.critical).toEqual(['projects.list#0', 'agents.list']);
    const agents = run.requests.findIndex(request => request.label === 'agents.list');
    const probe = run.requests.findIndex(request => request.label === 'probe.extended');
    expect(probe).toBeGreaterThan(agents);
    // The rest still runs: nothing is dropped.
    for (const label of ['workspace-roots.list', 'usage.weekly', 'usage.weekly.accounts', 'projects.list#1', 'projects.list#2', 'probe.extended']) {
      expect(run.requests.some(request => request.label === label)).toBe(true);
    }
  });

  test('after a Mac restart the probe comes before 「에이전트」, which is never refused as features-unknown', async () => {
    for (const mac of ['active', 'idle', 'dormant'] as const) {
      const run = await simulateColdOpen({rpcMs: 300, mac, macRestarted: true, order: 's2'});
      expect(run.liveAt).not.toBeNull();
      const probe = run.requests.findIndex(request => request.label === 'probe');
      const agents = run.requests.findIndex(request => request.label === 'agents.list');
      expect(probe).toBeGreaterThanOrEqual(0);
      expect(run.requests[probe]!.calledAt).toBeLessThan(run.requests[agents]!.calledAt);
      expect(run.requests.some(request => request.error?.includes('기능을 확인하고 있습니다'))).toBe(false);
      // One base probe: the poll does not start a second one beside the connect path's.
      expect(run.requests.filter(request => request.label === 'probe').length).toBe(1);
    }
  });

  test('30 seeded phases: never slower than the old order, never stalled, only the probe and page 0 ahead of 「에이전트」 (30/30)', async () => {
    const random = seeded(20_261_205);
    const failures: string[] = [];
    for (let index = 0; index < 30; index += 1) {
      const mac = (['active', 'idle', 'dormant'] as const)[index % 3]!;
      const rpcMs = 100 * (1 + Math.floor(random() * 6));
      const phaseMs = Math.floor(random() * 20) * 1_000;
      const macRestarted = index % 5 === 4;
      const before = await simulateColdOpen({rpcMs, mac, phaseMs, macRestarted, order: 'current'});
      const after = await simulateColdOpen({rpcMs, mac, phaseMs, macRestarted, order: 's2'});
      const name = `${mac}${macRestarted ? ' restarted' : ''} L${rpcMs} phase ${phaseMs}`;
      if (after.liveAt === null) { failures.push(`${name}: stalled`); continue; }
      if (before.liveAt !== null && after.liveAt > before.liveAt) failures.push(`${name}: ${after.liveAt} > ${before.liveAt}`);
      // Known features: page 0 (and a first-list retry of it) then 「에이전트」. A restarted Mac adds its probe (base +
      // extended, one call) and the page 0 that the restart answered as unknown.
      const allowed = new Set(macRestarted ? ['projects.list#0', 'probe', 'probe.extended', 'agents.list'] : ['projects.list#0', 'agents.list']);
      if (!after.critical.every(label => allowed.has(label)) || after.critical.length > (macRestarted ? 4 : 3)) failures.push(`${name}: ${after.critical.join(',')}`);
    }
    expect(failures).toEqual([]);
  });
});

describe('S5 on the virtual clock: the saved anchor first', () => {
  test('known features: 「에이전트」 is the first and only exchange before the list is live; page 0 follows, the list\'s own read waits its 20 s', async () => {
    for (const mac of ['active', 'idle', 'dormant'] as const) {
      const run = await simulateColdOpen({rpcMs: 300, mac});
      expect(run.critical).toEqual(['agents.hint']);
      const hint = run.requests.find(request => request.label === 'agents.hint')!;
      const page0 = run.requests.find(request => request.label === 'projects.list#0')!;
      expect(hint.ok).toBe(true);
      expect(page0.calledAt).toBeGreaterThanOrEqual(hint.settledAt!);
      // The cost the design names: page 0 one exchange later than the live list.
      expect(run.projectsAt!).toBeGreaterThan(run.liveAt!);
      // No second 「에이전트」 right after page 0: the next one is the 20 s reread.
      const next = run.requests.find(request => request.label === 'agents.list');
      if (next) expect(next.calledAt - hint.settledAt!).toBeGreaterThanOrEqual(20_000);
    }
  });

  test('a Mac restarted while the phone was closed: the stale anchor goes unanswered, the lane moves on within the cap, the list still comes, the hint is sent once', async () => {
    for (const rpcMs of [100, 300, 600]) {
      const run = await simulateColdOpen({rpcMs, mac: 'dormant', macRestarted: true, phaseMs: 4_000});
      const hints = run.requests.filter(request => request.label === 'agents.hint');
      expect(hints).toHaveLength(1);
      const hint = hints[0]!;
      expect(hint.ok).toBe(false);
      // REMOTE_COLD_HINT_RESULT_ATTEMPTS result polls (one a second, each a receive) plus the send — not the default sixty.
      expect(hint.settledAt! - hint.calledAt).toBeLessThanOrEqual(REMOTE_COLD_HINT_RESULT_ATTEMPTS * (1_000 + 1.25 * rpcMs) + 4 * rpcMs);
      // The lane goes on at once: page 0, or — when the Mac's new `session.ready` ended the hint and cleared the features —
      // the probe, step 0 again (that `session.ready` carries page 0 itself).
      const next = run.requests.filter(request => request.calledAt >= hint.settledAt!).sort((a, b) => a.calledAt - b.calledAt)[0]!;
      expect(['projects.list#0', 'probe']).toContain(next.label);
      expect(next.calledAt).toBeLessThanOrEqual(hint.settledAt! + 2 * rpcMs);
      expect(run.liveAt).not.toBeNull();
      expect(run.requests.some(request => request.label === 'agents.list' && request.ok)).toBe(true);
    }
  });

  test('a Mac restarted while the phone was closed with its new token already in: no hint at all (S2\'s order)', async () => {
    for (const mac of ['active', 'idle'] as const) {
      const run = await simulateColdOpen({rpcMs: 300, mac, macRestarted: true});
      expect(run.requests.some(request => request.label === 'agents.hint')).toBe(false);
      const s2 = await simulateColdOpen({rpcMs: 300, mac, macRestarted: true, order: 's2'});
      expect(run.liveAt).toBe(s2.liveAt);
    }
  });

  test('30 seeded phases: the live list never later than S2 alone with known features, never stalled; a restarted dormant Mac pays at most ~2 s', async () => {
    const random = seeded(20_261_205);
    const failures: string[] = [];
    for (let index = 0; index < 30; index += 1) {
      const mac = (['active', 'idle', 'dormant'] as const)[index % 3]!;
      const rpcMs = 100 * (1 + Math.floor(random() * 6));
      const phaseMs = Math.floor(random() * 20) * 1_000;
      const macRestarted = index % 5 === 4;
      const s2 = await simulateColdOpen({rpcMs, mac, phaseMs, macRestarted, order: 's2'});
      const run = await simulateColdOpen({rpcMs, mac, phaseMs, macRestarted});
      const name = `${mac}${macRestarted ? ' restarted' : ''} L${rpcMs} phase ${phaseMs}`;
      if (run.liveAt === null || s2.liveAt === null) { failures.push(`${name}: stalled`); continue; }
      // Measured over the grid: a restarted dormant Mac's unanswered stale anchor costs at most ~2.5 s (L 600).
      const allowance = macRestarted ? 2_000 + 2 * rpcMs : 0;
      if (run.liveAt > s2.liveAt + allowance) failures.push(`${name}: ${run.liveAt} > ${s2.liveAt} + ${allowance}`);
      if (!macRestarted && run.critical.join(',') !== 'agents.hint') failures.push(`${name}: ${run.critical.join(',')}`);
    }
    expect(failures).toEqual([]);
  });
});
