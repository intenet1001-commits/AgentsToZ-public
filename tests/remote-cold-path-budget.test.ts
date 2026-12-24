/**
 * The phone's cold path on a virtual clock (scripts/perf/remote-cold-path.ts): the real phone controller and the real Mac
 * agent over an in-memory relay. Nothing here is a wall-clock speed — the clock is virtual, so a run is deterministic and
 * its order, exchange count and virtual times can be asserted as regressions (docs/claude/performance.md 「원격 냉시작 경로」).
 */
import {describe, expect, test} from 'bun:test';
import {
  coldPathMeasurements, simulateColdOpen, summarizeColdRuns, VirtualClock, type ColdOpenRun,
} from '../scripts/perf/remote-cold-path';
import {PERF_BASELINE_SCHEMA_VERSION, validateBaseline} from '../scripts/perf/stats';

/**
 * One relay exchange with a Mac that is awake, as measured on this harness: the phone's 1 s result poll, the Mac's 1 s
 * cadence and up to five RPCs (send, list, receive, send result, receive result). The design's §2.3 estimate
 * (1.25 s + 4L, averages) sits under it; this is a ceiling.
 */
const exchangeCeiling = (rpcMs: number) => 2_000 + 5 * rpcMs;
const BOOT = 2_200;
/** The Mac's longest wait before it sees a phone, per cadence (dormant split poll 12 s, idle 5 s, active 1 s); the Mac's own cycle adds up to 4 RPCs. */
const WAKE_MAX = {active: 1_000, idle: 5_000, dormant: 12_000} as const;
/**
 * What today's critical path may hold (the e2e timeline on the real bundle saw the same order): the request lane is FIFO,
 * so the roots read, a second owed probe from the 1 s poll, the first-list retry, Home's 주간 잔여 card and a sweep page
 * can each queue ahead of 「에이전트」.
 */
const TODAY_CHAIN = new Set(['workspace-roots.list', 'probe.extended', 'projects.list#0', 'projects.list#1', 'usage.weekly', 'agents.list']);

function seeded(seed: number) {
  let state = seed >>> 0;
  return () => { state = (state * 1_664_525 + 1_013_904_223) >>> 0; return state / 2 ** 32; };
}

const shape = (run: ColdOpenRun) => ({live: run.liveAt, projects: run.projectsAt, wake: run.wakeMs, critical: run.critical,
  requests: run.requests.map(request => [request.label, request.calledAt, request.settledAt, request.ok]), phone: run.phoneRpc, mac: run.macRpc});

describe('the virtual clock', () => {
  test('runs timers in time order, ties in the order they were set, and never passes the limit', async () => {
    const clock = new VirtualClock();
    const seen: string[] = [];
    clock.setTimer(() => seen.push('b@20'), 20);
    clock.setTimer(() => seen.push('a@10'), 10);
    clock.setTimer(() => seen.push('c@20'), 20);
    clock.setTimer(() => seen.push('late'), 1_000);
    await clock.run(500);
    expect(seen).toEqual(['a@10', 'b@20', 'c@20']);
    expect(clock.now).toBe(500);
  });

  test('waits for WebCrypto work in flight before it moves', async () => {
    const clock = new VirtualClock();
    clock.install();
    try {
      let hashedAt = -1;
      void (async () => { await crypto.subtle.digest('SHA-256', new Uint8Array(1 << 20)); hashedAt = clock.now; await clock.sleep(5); })();
      clock.setTimer(() => {}, 1);
      await clock.run(100);
      expect(hashedAt).toBe(0);
    } finally { clock.uninstall(); }
  });
});

/**
 * These runs drive the portal's old order with today's controller. Since S7 (2026-12-05) its 1 s poll is a receive alone
 * within 5 s of a status read, so the lane is free sooner and the old order's own races move: a sweep page can slip in
 * ahead of 「에이전트」 and the poll's duplicate probes can stack. The numbers measured with the controller before S7 stay
 * in docs/perf/remote-cold-path.before-s2.json.
 */
describe('before S2: the portal\'s old order (the baseline later commits are judged against)', () => {
  test('a run is deterministic', async () => {
    const first = await simulateColdOpen({order: 'current', rpcMs: 300, mac: 'dormant', phaseMs: 4_000});
    const second = await simulateColdOpen({order: 'current', rpcMs: 300, mac: 'dormant', phaseMs: 4_000});
    expect(shape(second)).toEqual(shape(first));
  });

  test('a restored phone with known features: roots, owed extended probe, first page and 주간 잔여 before 「에이전트」', async () => {
    const run = await simulateColdOpen({order: 'current', rpcMs: 300, mac: 'active'});
    expect(run.liveAt).not.toBeNull();
    // S7's cheaper poll leaves the lane free sooner, so the sweep's next page now also goes ahead of 「에이전트」.
    expect(run.critical).toEqual(['workspace-roots.list', 'probe.extended', 'projects.list#0', 'usage.weekly', 'projects.list#1', 'agents.list']);
    // The anchor comes from page 0, so the list is asked only after it arrived.
    const agents = run.requests.find(request => request.label === 'agents.list')!;
    expect(agents.calledAt).toBeGreaterThanOrEqual(run.projectsAt!);
    expect(run.requests.filter(request => request.label === 'agents.list' && request.ok === false)).toEqual([]);
  });

  test('after a Mac restart the base probe comes before 「에이전트」, which is never refused as features-unknown', async () => {
    const run = await simulateColdOpen({order: 'current', rpcMs: 300, mac: 'active', macRestarted: true});
    expect(run.liveAt).not.toBeNull();
    const probe = run.requests.findIndex(request => request.label === 'probe');
    const agents = run.requests.findIndex(request => request.label === 'agents.list');
    expect(probe).toBeGreaterThanOrEqual(0);
    expect(run.requests[probe]!.settledAt!).toBeLessThanOrEqual(run.requests[agents]!.settledAt!);
    expect(run.requests.some(request => request.error?.includes('기능을 확인하고 있습니다'))).toBe(false);
  });

  test('30 seeded phases: the old chain is 5–9 exchanges, fits boot + wake + chain, and a slow relay can stall page 0 (30/30)', async () => {
    const random = seeded(20_261_205);
    const failures: string[] = [];
    const stalled: string[] = [];
    const overCeiling: string[] = [];
    for (let index = 0; index < 30; index += 1) {
      const mac = (['active', 'idle', 'dormant'] as const)[index % 3]!;
      const rpcMs = 100 * (1 + Math.floor(random() * 6));
      const phaseMs = Math.floor(random() * 20) * 1_000;
      const run = await simulateColdOpen({order: 'current', rpcMs, mac, phaseMs});
      const name = `${mac} L${rpcMs} phase ${phaseMs}`;
      if (run.wakeMs === null) { failures.push(`${name}: the Mac never saw the phone`); continue; }
      if (run.wakeMs > WAKE_MAX[mac] + 4 * rpcMs) failures.push(`${name}: W ${run.wakeMs}`);
      if (run.liveAt === null) {
        // The connect path skipped page 0 (the poll's own probe held the lane) and the first-list retry gave up while
        // the 1 s poll held `busy`: nothing asks for page 0 again, so 「에이전트」 has no anchor (S2 fixes this).
        stalled.push(name);
        if (run.requests.some(request => request.label === 'projects.list#0')) failures.push(`${name}: stalled although page 0 was asked`);
        continue;
      }
      const chain = run.critical;
      const shapeOk = chain[0] === 'workspace-roots.list' && chain.at(-1) === 'agents.list' && chain.every(label => TODAY_CHAIN.has(label))
        && chain.indexOf('probe.extended') < chain.indexOf('projects.list#0') && chain.indexOf('projects.list#0') < chain.indexOf('usage.weekly')
        && chain.length >= 5 && chain.length <= 9;
      if (!shapeOk) failures.push(`${name}: chain ${chain.join(',')}`);
      const ceiling = BOOT + run.wakeMs + chain.length * exchangeCeiling(rpcMs);
      if (run.liveAt > ceiling) overCeiling.push(name);
    }
    expect(failures).toEqual([]);
    // The old order's measured stall: one of these 30. Before S7 it was 'idle L500 phase 3000'; with S7's poll the
    // races move. Pinned so a change in either direction is seen.
    expect(stalled).toEqual(['dormant L600 phase 15000']);
    // One open runs past the per-exchange ceiling: three duplicate extended probes (the poll's, which S2 removes) overlap
    // the Mac's slower cycles at L 600. Pinned, not allowed to grow.
    expect(overCeiling).toEqual(['active L600 phase 5000']);
  });

  test('one open of two minutes stays within its phone RPC and per-minute message budget', async () => {
    const run = await simulateColdOpen({rpcMs: 300, mac: 'dormant', phaseMs: 9_000});
    const phone = run.phoneRpc.status + run.phoneRpc.receive + run.phoneRpc.send + run.phoneRpc.ack;
    // The 1 s poll is a status and a receive each second (§3.C S7); the requests add their own result polls.
    expect(phone).toBeLessThanOrEqual(260);
    // The relay refuses a session's 61st message in a minute; the design keeps phone → Mac at 45 or fewer.
    expect(run.maxPhoneSendsPerMinute).toBeLessThanOrEqual(45);
  });
});

describe('the coldpath baseline file', () => {
  test('summaries become valid measurements: times are shown only, counts are compared', async () => {
    const runs = [await simulateColdOpen({rpcMs: 200, mac: 'idle', phaseMs: 0}), await simulateColdOpen({rpcMs: 200, mac: 'idle', phaseMs: 3_000})];
    const summary = summarizeColdRuns(runs);
    expect(summary.key).toBe('idle.rpc200');
    expect(summary.runs).toBe(2);
    const measurements = coldPathMeasurements([summary]);
    expect(Object.keys(measurements).sort()).toEqual([
      'remote.coldpath.idle.rpc200.critical-exchanges', 'remote.coldpath.idle.rpc200.phone-rpc-per-open', 'remote.coldpath.idle.rpc200.stalled-opens',
      'remote.coldpath.idle.rpc200.t-live',
    ]);
    expect(measurements['remote.coldpath.idle.rpc200.t-live']!.reproducible).toBe(false);
    expect(measurements['remote.coldpath.idle.rpc200.critical-exchanges']!.reproducible).toBe(true);
    expect(validateBaseline({
      schemaVersion: PERF_BASELINE_SCHEMA_VERSION, measuredAt: new Date(0).toISOString(),
      environment: {machineModel: 'm', cpuModel: 'c', cpuCount: 1, totalMemoryGiB: 1, os: 'o', bunVersion: 'b', gitHead: 'g', gitDirty: false, loadavgStart: [0], loadavgEnd: [0]},
      measurements,
    })).toEqual([]);
  });
});
