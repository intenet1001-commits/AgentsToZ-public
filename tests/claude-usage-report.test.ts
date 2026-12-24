import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ClaudeUsageReportCache, parseClaudeResetText, parseClaudeUsageReport, type ClaudeUsageReading} from '../src/claudeUsageReport';
import {WeeklyUsageHost} from '../src/weeklyUsageHost';
import {withClaudeUsageReport} from '../src/claudeAccountWeeklyUsage';
import {usageLimitRow} from '../src/weeklyAccountUsageHost';
import {toRemoteWeeklyUsage} from '../src/weeklyUsageRemote';
import {weeklyUsageCardLines} from '../src/RemoteWeeklyUsageCard';
import type {WorkroomWeeklyUsageResult} from '../src/workroomWeeklyUsageReader';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, {recursive: true, force: true}); });

/** What `claude -p /usage` printed on 1호 on 2026-12-17 06:25 KST (2.1.350) — no five-hour line on this plan. */
const LIVE_REPORT = `You are currently using your subscription to power your Claude Code usage

Current week (all models): 21% used · day 2 of 7 · resets Dec 22 at 9am (Asia/Seoul)
Current week (Fable): 22% used · resets Dec 22 at 9am (Asia/Seoul)

What's contributing to your usage?
Approximate · sessions on this machine only · shares overlap
`;
const NOW = Date.parse('2026-12-16T21:25:00Z');
const DEC_22_9AM_KST = Date.parse('2026-12-22T00:00:00Z') / 1000;

test('the live /usage report gives the all-models week and its reset, never the per-model week', () => {
  expect(parseClaudeUsageReport(LIVE_REPORT, NOW)).toEqual({weekly: {label: '주간', remainingPercent: 79, resetsAt: DEC_22_9AM_KST}, session: null});
  // A per-model week alone is not the weekly figure.
  expect(parseClaudeUsageReport('Current week (Fable): 22% used · resets Dec 22 at 9am (Asia/Seoul)', NOW)).toBeNull();
});

test('an API-key or signed-out CLI (a cost summary) is no figure, never 0 or 100', () => {
  expect(parseClaudeUsageReport('Estimated cost:        $0.0000\nUsage:                 0 input, 0 output, 0 cache read, 0 cache write', NOW)).toBeNull();
  expect(parseClaudeUsageReport('', NOW)).toBeNull();
  expect(parseClaudeUsageReport('Current week (all models): 140% used', NOW)).toBeNull();
});

test('the interactive layout and a five-hour session line are read too', () => {
  const report = `Current session\n███▌ 7% used\nResets 3pm (Asia/Seoul)\n\nCurrent week (all models)\n█████ 40.5% used\nResets Dec 22, 2026 at 9:30am (Asia/Seoul)`;
  const parsed = parseClaudeUsageReport(report, NOW)!;
  expect(parsed.weekly).toEqual({label: '주간', remainingPercent: 59.5, resetsAt: DEC_22_9AM_KST + 1800});
  // 06:25 KST now → today's 3pm KST.
  expect(parsed.session).toEqual({remaining: 93, reset: Date.parse('2026-12-17T06:00:00Z') / 1000});
});

test('reset text: unknown zones, impossible times and far dates are unknown, a passed time is tomorrow', () => {
  expect(parseClaudeResetText('resets Dec 22 at 9am (Mars/Olympus)', NOW)).toBeNull();
  expect(parseClaudeResetText('resets Dec 22 at 13pm (Asia/Seoul)', NOW)).toBeNull();
  expect(parseClaudeResetText('resets Jun 1 at 9am (Asia/Seoul)', NOW)).toBeNull();
  expect(parseClaudeResetText('resets 5am (Asia/Seoul)', NOW)).toBe(Date.parse('2026-12-17T20:00:00Z') / 1000);
  // Across the new year: Jan 2 seen on Dec 30 is next year's.
  expect(parseClaudeResetText('resets Jan 2 at 9am (UTC)', Date.parse('2026-12-30T00:00:00Z'))).toBe(Date.parse('2027-01-02T09:00:00Z') / 1000);
});

test('the cache never waits: first look starts one read, the next look has the figure, the TTL starts the next read', async () => {
  let now = NOW, runs = 0, release!: (text: string) => void;
  const cache = new ClaudeUsageReportCache({now: () => now, ttlMs: 600_000, retryMs: 120_000,
    run: () => { runs++; return new Promise<string>(resolve => { release = resolve; }); }});
  expect(cache.peek('a')).toBeNull();
  expect(cache.peek('a')).toBeNull();
  expect(cache.peek('b')).toBeNull(); // one read at a time on this Mac
  await Promise.resolve();
  expect(runs).toBe(1);
  expect(cache.checking('a')).toBe(true);
  release(LIVE_REPORT);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(cache.peek('a')?.weekly.remainingPercent).toBe(79);
  expect(runs).toBe(1);
  now += 600_000;
  expect(cache.peek('a')?.weekly.remainingPercent).toBe(79); // the old figure while the next read runs
  await Promise.resolve();
  expect(runs).toBe(2);
  release('Estimated cost: $0'); // unparsable: keep the last figure, retry sooner
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(cache.peek('a')?.weekly.remainingPercent).toBe(79);
  expect(runs).toBe(2);
  now += 120_000;
  cache.peek('a');
  await Promise.resolve();
  expect(runs).toBe(3);
});

function host(report?: () => ClaudeUsageReading | null) {
  const root = mkdtempSync(join(tmpdir(), 'claude-usage-report-')); roots.push(root);
  const app = join(root, 'app'); mkdirSync(app, {mode: 0o700}); mkdirSync(join(root, '.claude'));
  // This Mac's own status line, not our hook — 1호's ~/.claude/hud/worktree-statusline.mjs.
  writeFileSync(join(root, '.claude', 'settings.json'), JSON.stringify({statusLine: {type: 'command', command: 'node ~/.claude/hud/worktree-statusline.mjs'}}));
  return new WeeklyUsageHost({home: root, appDataDir: app, python: Bun.which('python3'), available: () => true,
    codex: async () => ({rateLimits: null}), ...(report ? {claudeReport: report} : {})});
}
const READING: ClaudeUsageReading = {weekly: {label: '주간', remainingPercent: 79, resetsAt: DEC_22_9AM_KST}, session: null, checkedAt: new Date(NOW).toISOString()};

test('regression: a Mac with its own status line still sends Claude\'s weekly figure to the phone', async () => {
  // Before: the Claude row was empty and the phone card said 「연결 안 됨」.
  const before = (await host().status()).find(row => row.provider === 'claude')!;
  expect(before.buckets).toEqual([]);
  expect(weeklyUsageCardLines(toRemoteWeeklyUsage([before]), NOW)[0]!.figure).toBe('연결 안 됨');

  const claude = (await host(() => READING).status()).find(row => row.provider === 'claude')!;
  expect(claude).toMatchObject({connected: false, source: 'live', buckets: [READING.weekly], checkedAt: READING.checkedAt});
  const line = weeklyUsageCardLines(toRemoteWeeklyUsage([claude]), NOW)[0]!;
  expect(line).toMatchObject({provider: 'claude', state: 'ready', figure: '79% 남음'});
});

test('regression: the 사용량 tab\'s Claude account row has a figure when only the /usage report has one', () => {
  const notConnected: WorkroomWeeklyUsageResult = {provider: 'claude', accountId: 'host-default', state: 'waiting',
    reason: '이 계정의 Claude 설정에 사용량 연결이 없습니다.', buckets: [], checkedAt: null};
  const now = NOW;
  const merged = withClaudeUsageReport(notConnected, READING, now);
  expect(merged).toMatchObject({state: 'ready', buckets: [READING.weekly], checkedAt: READING.checkedAt});
  const at = Date.parse(merged.checkedAt!);
  const row = usageLimitRow({provider: 'claude', label: '이 Mac 원래 로그인', macDefault: true},
    {state: 'ready', remaining: 79, reset: DEC_22_9AM_KST, at, session: merged.session ?? null}, now);
  expect(row).toMatchObject({state: 'ready', weekly: {remaining: 79, reset: DEC_22_9AM_KST}});
  // A hook figure wins; no report leaves the reason as it was; an ended week is not shown.
  const hooked = {...notConnected, state: 'ready' as const, buckets: [{label: '주간' as const, remainingPercent: 50, resetsAt: null}], checkedAt: READING.checkedAt};
  expect(withClaudeUsageReport(hooked, READING, now)).toBe(hooked);
  expect(withClaudeUsageReport(notConnected, null, now)).toBe(notConnected);
  expect(withClaudeUsageReport(notConnected, {...READING, weekly: {...READING.weekly, resetsAt: now / 1000 - 1}}, now)).toBe(notConnected);
});
