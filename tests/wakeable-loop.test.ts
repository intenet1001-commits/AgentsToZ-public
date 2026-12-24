import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WakeableLoop, type WakeableLoopTimers } from '../src/wakeableLoop';

// Tailscale design C5: a request that lands in the ledger pulls the poll forward instead of waiting out its period.
class FakeTimers implements WakeableLoopTimers {
  t = 0;
  private seq = 0;
  private pending = new Map<number, { at: number; run: () => void }>();
  set(run: () => void, ms: number) { const id = ++this.seq; this.pending.set(id, { at: this.t + ms, run }); return id; }
  clear(handle: unknown) { this.pending.delete(handle as number); }
  now() { return this.t; }
  armed() { return [...this.pending.values()].map(p => p.at).sort((a, b) => a - b); }
  /** Moves the clock forward, firing every timer that falls due on the way, in order. */
  async advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      await settle();
      const next = [...this.pending.entries()].filter(([, p]) => p.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      this.pending.delete(next[0]);
      this.t = next[1].at;
      next[1].run();
    }
    this.t = end;
    await settle();
  }
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function rig(period = 3_000) {
  const timers = new FakeTimers();
  const runs: number[] = [];
  let release: (() => void) | null = null;
  let hold = false;
  let active = 0, maxActive = 0;
  const loop = new WakeableLoop(async () => {
    runs.push(timers.t);
    active += 1; maxActive = Math.max(maxActive, active);
    try { if (hold) await new Promise<void>(resolve => { release = resolve; }); } finally { active -= 1; }
  }, () => period, timers, 50);
  return {
    timers, runs, loop, maxActive: () => maxActive,
    holdNext: () => { hold = true; },
    finish: async () => { hold = false; const r = release; release = null; r?.(); await settle(); },
  };
}

describe('a poll an arrival can pull forward', () => {
  test('without a wake it runs on its period', async () => {
    const r = rig();
    r.loop.start(5_000);
    await r.timers.advance(4_999);
    expect(r.runs).toEqual([]);
    await r.timers.advance(1);
    expect(r.runs).toEqual([5_000]);
    await r.timers.advance(3_000);
    expect(r.runs).toEqual([5_000, 8_000]);
  });

  test('a wake while it waits runs it now instead of at the end of the period', async () => {
    const r = rig();
    r.loop.start(5_000);
    await r.timers.advance(5_000);
    await r.timers.advance(400);
    r.loop.wake();
    await r.timers.advance(0);
    expect(r.runs).toEqual([5_000, 5_400]);
    // The period starts over from the woken run.
    await r.timers.advance(2_999);
    expect(r.runs).toHaveLength(2);
    await r.timers.advance(1);
    expect(r.runs).toEqual([5_000, 5_400, 8_400]);
  });

  test('right after a run, a wake waits out the short gap, never the period', async () => {
    const r = rig();
    r.loop.start(0);
    await r.timers.advance(10);
    r.loop.wake();
    await r.timers.advance(39);
    expect(r.runs).toEqual([0]);
    await r.timers.advance(1);
    expect(r.runs).toEqual([0, 50]);
  });

  test('a wake during a run makes exactly one more run right after it; never two at once', async () => {
    const r = rig();
    r.loop.start(1_000);
    r.holdNext();
    await r.timers.advance(1_000);
    expect(r.runs).toEqual([1_000]);
    // Three rows land while the poll is still reading: one more poll, not three, and not alongside this one.
    r.loop.wake(); r.loop.wake(); r.loop.wake();
    await r.timers.advance(5_000);
    expect(r.runs).toEqual([1_000]);
    await r.finish();
    await r.timers.advance(50);
    expect(r.runs).toEqual([1_000, 6_050]);
    await r.timers.advance(2_999);
    expect(r.runs).toHaveLength(2);
    expect(r.maxActive()).toBe(1);
  });

  test('a burst of wakes while it waits is one run', async () => {
    const r = rig();
    r.loop.start(5_000);
    for (let i = 0; i < 20; i++) r.loop.wake();
    await r.timers.advance(0);
    expect(r.runs).toEqual([0]);
    expect(r.timers.armed()).toEqual([3_000]);
  });

  test('before start and after stop a wake does nothing', async () => {
    const r = rig();
    r.loop.wake();
    expect(r.timers.armed()).toEqual([]);
    r.loop.start(5_000);
    r.loop.stop();
    r.loop.wake();
    await r.timers.advance(10_000);
    expect(r.runs).toEqual([]);
    expect(r.timers.armed()).toEqual([]);
  });

  test('stopped during a run, it does not run again', async () => {
    const r = rig();
    r.loop.start(0);
    r.holdNext();
    await r.timers.advance(0);
    r.loop.wake();
    r.loop.stop();
    await r.finish();
    await r.timers.advance(10_000);
    expect(r.runs).toEqual([0]);
  });

  test('a run that throws keeps the loop going', async () => {
    const timers = new FakeTimers();
    const runs: number[] = [];
    const loop = new WakeableLoop(async () => { runs.push(timers.t); throw new Error('offline'); }, () => 1_000, timers, 50);
    loop.start(0);
    await timers.advance(2_000);
    expect(runs).toEqual([0, 1_000, 2_000]);
  });
});

describe('api-server wires both loops to their arrivals', () => {
  const server = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
  test('a row stored by the community transport wakes the control poll; it starts once, after the hook', () => {
    const hook = server.indexOf('communityControlTransport?.onInbound(note=>{');
    expect(hook).toBeGreaterThan(-1);
    const body = server.slice(hook, server.indexOf('});', hook));
    expect(body).toContain('communityControlLoop.wake();');
    // Only agent rows go through this poll's executor, so only they are timed (Teams rows have their own dispatcher).
    expect(body).toContain("if(note.purpose==='agent')communityControlArrivals.note(note,performance.now());");
    expect(server.match(/communityControlLoop\.start\(/g)).toHaveLength(1);
    expect(server.indexOf('communityControlLoop.start(5_000);')).toBeGreaterThan(hook);
    expect(server).not.toContain('scheduleCommunityControlPoll');
  });
  test('a newly queued OPS submission wakes the OPS tick', () => {
    expect(server).toContain('queued:()=>opsRequestLoop.wake(),');
    expect(server).not.toContain('scheduleOpsRequests');
  });
});
