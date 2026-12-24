import {describe, expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {usageChipView, weeklyRemainingLevel} from '../src/weeklyUsageChipModel';
import {WEEKLY_USAGE_CHIP_INTERVAL_MS, WEEKLY_USAGE_CHIP_REVISIT_MS, createWeeklyUsageStatusClient, type WeeklyUsageStatusDeps} from '../src/weeklyUsageStatusClient';
import type {WeeklyUsage} from '../src/weeklyUsage';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const week = (remaining: number, {resetIn = 3 * 86400, checkedAgo = 60_000} = {}) => ({
  buckets: [{label: '주간', remainingPercent: remaining, resetsAt: Math.floor((NOW / 1000) + resetIn)}],
  checkedAt: new Date(NOW - checkedAgo).toISOString(),
});
const row = (provider: 'claude' | 'codex', extra: Partial<WeeklyUsage>): WeeklyUsage =>
  ({provider, buckets: [], checkedAt: null, source: provider === 'claude' ? 'statusline' : 'live', connected: true, canConnect: provider === 'claude', ...extra});

describe('what the chip says', () => {
  test('both figures: one 남음 at the end; narrow shows the lowest; colour from the lower one', () => {
    const view = usageChipView([row('claude', week(67)), row('codex', week(41))], false, NOW);
    expect(view.state).toBe('ready');
    if (view.state !== 'ready') return;
    expect(view.text).toBe('Claude 67% · Codex 41% 남음');
    expect(view.narrowText).toBe('주간 41% 남음');
    expect(view.level).toBe('ok');
    expect(view.title).toContain('Claude 주간: 67% 남음');
    expect(view.title).toContain('Codex 주간: 41% 남음');
    expect(view.title).toContain('누르면 AI 사용량을 엽니다');
  });

  test('the Workroom footer thresholds: ≤ 30% left warns, ≤ 10% is danger', () => {
    expect([100, 31, 30.1, 30, 11, 10.1, 10, 0].map(weeklyRemainingLevel)).toEqual(['ok', 'ok', 'ok', 'warn', 'warn', 'warn', 'danger', 'danger']);
    const warn = usageChipView([row('claude', week(80)), row('codex', week(25))], false, NOW);
    expect(warn.level).toBe('warn');
    const danger = usageChipView([row('claude', week(8)), row('codex', week(25))], false, NOW);
    expect(danger.level).toBe('danger');
    expect(danger.state === 'ready' && danger.narrowText).toBe('주간 8% 남음');
  });

  test('stale: the figure keeps its age beside it', () => {
    const view = usageChipView([row('claude', week(67, {checkedAgo: 20 * 60_000})), row('codex', week(41))], false, NOW);
    expect(view.text).toBe('Claude 67% 남음 · 20분 전 · Codex 41% 남음');
    expect(view.state === 'ready' && view.parts[0]!.age).toBe('20분 전');
  });

  test('not connected says 사용량 연결 for that provider only; waiting says 활동 대기', () => {
    const notConnected = usageChipView([row('claude', {connected: false, canConnect: true}), row('codex', week(41))], false, NOW);
    expect(notConnected.text).toBe('Claude 사용량 연결 · Codex 41% 남음');
    expect(notConnected.state === 'ready' && notConnected.parts[0]!.needsConnect).toBe(true);
    expect(notConnected.title).toContain('Claude: 사용량이 연결되지 않았습니다');
    const waiting = usageChipView([row('claude', {}), row('codex', week(41))], false, NOW);
    expect(waiting.text).toBe('Claude 활동 대기 · Codex 41% 남음');
    const onlyConnect = usageChipView([row('claude', {connected: false, canConnect: true}), row('codex', {connected: false})], false, NOW);
    expect(onlyConnect.state === 'ready' && onlyConnect.narrowText).toBe('Claude 사용량 연결');
  });

  test('a window past its reset is not a figure', () => {
    const view = usageChipView([row('claude', week(5, {resetIn: -60})), row('codex', week(41))], false, NOW);
    expect(view.text).toBe('Claude 초기화됨 · Codex 41% 남음');
    expect(view.level).toBe('ok');
  });

  test('first load, a failed first read and no data at all', () => {
    expect(usageChipView(null, false, NOW)).toMatchObject({state: 'loading', text: '사용량 확인 중'});
    expect(usageChipView(null, true, NOW)).toMatchObject({state: 'error', text: '사용량 —'});
    expect(usageChipView(null, true, NOW).title).toContain('사용량을 읽지 못했습니다');
    expect(usageChipView([], false, NOW)).toMatchObject({state: 'error', text: '사용량 —'});
  });

  test('a failed later read keeps the earlier answer and says so in the tooltip', () => {
    const view = usageChipView([row('claude', week(67)), row('codex', week(41))], true, NOW);
    expect(view.text).toBe('Claude 67% · Codex 41% 남음');
    expect(view.title).toContain('방금 다시 읽지 못했습니다');
  });
});

function harness() {
  let hidden = false, now = 0, ticks = 0;
  const calls: number[] = [];
  let tick: (() => void) | null = null, visibility: (() => void) | null = null;
  const pending: Array<{resolve: (v: unknown) => void; reject: (e: unknown) => void}> = [];
  const deps: WeeklyUsageStatusDeps = {
    request: () => { calls.push(now); return new Promise((resolve, reject) => pending.push({resolve, reject})); },
    now: () => now,
    hidden: () => hidden,
    onVisibility: listener => { visibility = listener; return () => { visibility = null; }; },
    every: (_ms, fn) => { tick = fn; ticks++; return () => { tick = null; }; },
  };
  return {
    client: createWeeklyUsageStatusClient(deps), calls, pending,
    setHidden: (value: boolean) => { hidden = value; }, advance: (ms: number) => { now += ms; },
    tick: () => tick?.(), visible: () => visibility?.(), timers: () => ticks, running: () => tick !== null,
  };
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const answer = {items: [{provider: 'claude', buckets: [{label: '주간', remainingPercent: 50, resetsAt: null}], checkedAt: new Date().toISOString(), source: 'statusline', connected: true, canConnect: true}]};

describe('the status reader', () => {
  test('nothing is read until the chip subscribes, and nothing after it leaves', () => {
    const h = harness();
    expect(h.calls).toHaveLength(0);
    const off = h.client.subscribe(() => {});
    expect(h.calls).toHaveLength(1);
    expect(h.running()).toBe(true);
    off();
    expect(h.running()).toBe(false);
  });

  test('every 5 minutes while visible; a hidden window is not read, and becoming visible reads once', async () => {
    // A status read can start `codex app-server --stdio` (the host's Codex cache lasts 30 s), so the chip reads no more
    // often than the Workroom footer and the phone-alert sampler already do.
    expect(WEEKLY_USAGE_CHIP_INTERVAL_MS).toBe(5 * 60_000);
    const h = harness();
    h.client.subscribe(() => {});
    h.pending.shift()!.resolve(answer); await flush();
    h.advance(WEEKLY_USAGE_CHIP_INTERVAL_MS); h.tick();
    expect(h.calls).toHaveLength(2);
    h.pending.shift()!.resolve(answer); await flush();
    h.setHidden(true);
    h.advance(WEEKLY_USAGE_CHIP_INTERVAL_MS); h.tick();
    h.visible();
    expect(h.calls).toHaveLength(2);
    h.setHidden(false);
    h.advance(1_000); h.visible();
    expect(h.calls).toHaveLength(3);
    // A second visibility flip right after a read does not read again.
    h.pending.shift()!.resolve(answer); await flush();
    h.advance(WEEKLY_USAGE_CHIP_REVISIT_MS - 1); h.visible();
    expect(h.calls).toHaveLength(3);
  });

  test('a read in flight is shared, and two subscribers start one timer', async () => {
    const h = harness();
    h.client.subscribe(() => {});
    h.client.subscribe(() => {});
    void h.client.refresh();
    h.tick();
    expect(h.calls).toHaveLength(1);
    expect(h.timers()).toBe(1);
  });

  test('an answer is normalized; a failure keeps the last answer and marks it failed', async () => {
    const h = harness();
    const seen: number[] = [];
    h.client.subscribe(() => seen.push(1));
    h.pending.shift()!.resolve(answer); await flush();
    expect(h.client.snapshot().items?.[0]).toMatchObject({provider: 'claude', buckets: [{remainingPercent: 50}]});
    expect(h.client.snapshot().failed).toBe(false);
    void h.client.refresh();
    h.pending.shift()!.reject(new Error('down')); await flush();
    expect(h.client.snapshot().items?.[0]?.provider).toBe('claude');
    expect(h.client.snapshot().failed).toBe(true);
    void h.client.refresh();
    h.pending.shift()!.resolve({error: 'no items'}); await flush();
    expect(h.client.snapshot().failed).toBe(true);
    expect(seen.length).toBe(3);
  });
});

describe('cost and loading guards (source)', () => {
  const src = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
  // Comments may name the route they avoid; code may not.
  const code = (path: string) => src(path).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  test('the chip reads WEEKLY_USAGE_PATH status, never the CLI-starting /api/ai-usage route', () => {
    for (const file of ['weeklyUsageStatusClient.ts', 'MainUsageChip.tsx', 'weeklyUsageChipModel.ts']) {
      expect(code(file)).not.toMatch(/['"`]\/api\/ai-usage/);
      expect(code(file)).not.toMatch(/import[^;]*AiUsagePanel/);
    }
    expect(src('weeklyUsageStatusClient.ts')).toContain("terminalLocalRequest(WEEKLY_USAGE_PATH, {operation: 'status'})");
  });

  test('the App mounts the chip in the top bar, off the deployed web, and opens the lazy panel from it', () => {
    const app = src('App.tsx');
    const bar = app.slice(app.indexOf('{!isLoading && !isDeployedWeb() && <div hidden={activeTab===\'browser\'}'));
    expect(bar.slice(0, bar.indexOf('\n'))).toContain('<MainUsageChip narrow={isMobile} onOpen={() => setShowAiUsage(true)} />');
    expect(app.match(/<MainUsageChip /g)).toHaveLength(1);
  });
});
