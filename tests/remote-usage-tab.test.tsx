/**
 * The phone's 사용량 tab (PLAN §11 M1): every registered account as its own card with a five-hour and a seven-day bar,
 * Orca mobile's layout for more than one login. The reader follows the weekly card's rules.
 */
import {expect, test} from 'bun:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createUsageTabReader, USAGE_TAB_FOLLOW_UPS, usageRowsPending, RemoteUsageTab, RemoteUsageView, STATUS_NO_PROJECT, statusNoProjectNote, usageCheckedLabel, usageRowNote, usageTone, type UsageTabMemory, type UsageTabState} from '../src/RemoteUsageTab';
import {RemoteStatsTab} from '../src/RemoteStatsView';
import {RemoteAutomationTab} from '../src/RemoteAutomationView';
import {remoteStatusReachLine} from '../src/remoteConnectionState';
import type {UsageLimitRow} from '../src/usageLimits';
import {initialWorkspaceTab, isWorkspaceTab} from '../src/workspaceNavigation';

const NOW = Date.parse('2026-11-29T07:00:00.000Z'), SEC = Math.floor(NOW / 1000);
const row = (over: Partial<UsageLimitRow> = {}): UsageLimitRow => ({provider: 'claude', label: '이 Mac 원래 로그인', macDefault: true, state: 'ready',
  session: {remaining: 100, reset: null}, weekly: {remaining: 52, reset: SEC + (40 * 60 + 5) * 60}, at: NOW - 20_000, ...over});
const view = (rows: UsageLimitRow[] | null, over: Partial<Parameters<typeof RemoteUsageView>[0]> = {}) =>
  renderToStaticMarkup(<RemoteUsageView hostName="최천성's MacBook Pro" rows={rows} busy={false} error="" phoneOnline macOnline now={NOW} onRefresh={() => {}} {...over} />);

test('each account is a card with its own 5시간 and 7일 bar, used percent and a countdown, grouped under its CLI', () => {
  const html = view([
    row(),
    row({label: '업무용', macDefault: false, session: {remaining: 30, reset: SEC + 2 * 3600 + 600}, weekly: {remaining: 10, reset: SEC + 7 * 3600}}),
    row({provider: 'codex', label: '이 Mac 원래 로그인', session: null, weekly: {remaining: 8, reset: SEC + (6 * 60 + 53) * 60 + 30}}),
  ]);
  expect(html).toContain('Claude Code');
  expect(html).toContain('Codex');
  expect(html).not.toContain('Antigravity');
  expect(html.match(/workspace-usage-account"/g)).toHaveLength(3);
  expect(html.match(/Mac 기본/g)).toHaveLength(2);
  // Used share on the bar and its label (Orca's reading): 52% left reads 48%.
  expect(html).toContain('aria-valuenow="48"');
  expect(html).toContain('>48%<');
  expect(html).toContain('1일 16시간 뒤 초기화');
  expect(html).toContain('6시간 53분 뒤 초기화');
  // A window the source did not give is a dash, not 0%.
  expect(html).toContain('Codex 이 Mac 원래 로그인 5시간 사용 자료 없음');
  // The bar colour follows what is left.
  expect(html).toContain('data-tone="danger"');
  expect(html).toContain('방금 확인');
});

test('an account without bars says why and what would give them, in the same card', () => {
  const html = view([
    row({label: '보조', macDefault: false, state: 'waiting', session: null, weekly: null, at: null}),
    row({provider: 'codex', label: '업무용', state: 'checking', session: null, weekly: null, at: null}),
    row({provider: 'agy', label: '이 Mac 원래 로그인', state: 'unavailable', session: null, weekly: null, at: null}),
  ]);
  expect(html).toContain('이 계정으로 Claude를 쓰면 표시됩니다');
  expect(html).toContain('Mac이 확인하는 중입니다');
  expect(html).toContain('「사용량 연결」');
  expect(html).not.toContain('role="meter"');
});

test('offline, an empty Mac and the first read each say so plainly', () => {
  expect(view([row()], {phoneOnline: false})).toContain('휴대폰이 오프라인입니다');
  expect(view([row()], {macOnline: false})).toContain('Mac이 응답하지 않습니다');
  expect(view([row()], {macOnline: false})).toContain('disabled=""');
  expect(view([])).toContain('등록한 CLI 계정이 없습니다');
  expect(view(null, {busy: true})).toContain('사용량을 확인하는 중입니다');
});

test('status distinguishes requested biometry, an unreachable relay, and cached results', () => {
  expect(view([row()], {macOnline: false, attention: 'reauth'})).toContain('잠겨 있음 · 이어 열기 · 마지막으로 받은 값입니다');
  expect(view([row()], {macOnline: false, attention: 'reauth'})).not.toContain('Mac이 응답하지 않습니다');
  expect(view(null, {macOnline: false})).not.toContain('마지막으로 받은 값입니다');
  expect(remoteStatusReachLine(false, false, false, 'reauth')).toBe('휴대폰이 오프라인입니다');
  expect(remoteStatusReachLine(true, false, false, 'relay-unreachable')).not.toContain('Mac이 응답하지 않습니다');
});

test('an old figure is labelled as one, and the checked label reads in minutes then the date', () => {
  expect(usageRowNote(row({at: NOW - 20 * 60_000}), NOW)).toBe('이전 값 · 20분 전 확인');
  expect(usageRowNote(row(), NOW)).toBe('');
  expect(usageCheckedLabel(NOW - 3 * 60_000, NOW)).toBe('3분 전 확인');
  expect(usageCheckedLabel(NOW - 3 * 3600_000, NOW)).toMatch(/확인$/);
  expect([usageTone({remaining: 60, reset: null}), usageTone({remaining: 20, reset: null}), usageTone({remaining: 5, reset: null})]).toEqual(['ok', 'warn', 'danger']);
});

test('the reader reads once at a time, skips an automatic read within 10 s, and remembers an older Mac for good', async () => {
  const memory: UsageTabMemory = {answers: new Map(), oldHosts: new Set()};
  let clock = NOW, asks = 0, answer: UsageLimitRow[] | null = [row()], fail: Error | null = null;
  const states: UsageTabState[] = [];
  const reader = createUsageTabReader(async (_id, host, oldHosts) => {
    asks++;
    if (fail) { const error = fail; throw error; }
    if (answer === null) oldHosts.add(host);
    return answer;
  }, state => states.push(state), {memory, now: () => clock});
  reader.point({host: 'host_a', controlId: 'control_1'});
  await reader.read();
  expect(reader.state().rows).toEqual([row()]);
  clock += 5_000; await reader.read();
  expect(asks).toBe(1);
  await reader.read(true);
  expect(asks).toBe(2);
  // A failure keeps what is shown and says what went wrong.
  fail = new Error('Mac이 응답하지 않습니다'); await reader.read(true);
  expect([reader.state().rows, reader.state().error]).toEqual([[row()], 'Mac이 응답하지 않습니다']);
  // An older Mac (readUsageLimits returns null and records it): the tab shows the weekly card from then on, asking no more.
  fail = null; answer = null;
  reader.point({host: 'host_b', controlId: 'control_2'});
  await reader.read();
  expect(reader.state().oldMac).toBe(true);
  await reader.read(true);
  expect(asks).toBe(4);
});

// iPhone 13 (2026-12-12): the Mac answers a Codex account 「checking」 when its read takes over a second, and the card stayed
// 「Mac이 확인하는 중입니다」 until 새로고침. Such an answer is asked again by itself — a bounded number of times, one at a time,
// never for another Mac, and a manual read starts the count again.
test('a pending answer is asked again a few times, and only for the Mac it came from', async () => {
  const memory: UsageTabMemory = {answers: new Map(), oldHosts: new Set()};
  let asks = 0;
  const timers: (() => void)[] = [];
  const checking = {...row(), provider: 'codex' as const, state: 'checking' as const, session: null, weekly: null, at: null};
  const reader = createUsageTabReader(async () => { asks++; return [checking]; }, () => {},
    {memory, now: () => NOW, pending: usageRowsPending, schedule: run => { timers.push(run); return () => { const i = timers.indexOf(run); if (i >= 0) timers.splice(i, 1); }; }});
  reader.point({host: 'host_a', controlId: 'control_1'});
  await reader.read();
  for (let i = 0; i < USAGE_TAB_FOLLOW_UPS + 2; i++) { const run = timers.shift(); if (!run) break; run(); await new Promise(r => setTimeout(r, 0)); }
  expect(asks).toBe(1 + USAGE_TAB_FOLLOW_UPS);
  expect(timers.length).toBe(0);
  // A manual read starts the count again; moving to another Mac cancels the waiting follow-up.
  await reader.read(true);
  expect([asks, timers.length]).toEqual([2 + USAGE_TAB_FOLLOW_UPS, 1]);
  reader.point({host: 'host_b', controlId: 'control_2'});
  expect(timers.length).toBe(0);
  // A finished answer is not asked again.
  expect(usageRowsPending([row()])).toBe(false);
});

// Audit 2026-12-08 (D16): both sides online, no project for this phone. The reader has no target, so 「새로고침」 was an enabled
// button that did nothing, under 「Mac에 연결되면 사용량을 확인합니다」 while the Mac was connected.
test('online without a project: 사용량 and 통계 say so instead of offering a refresh that cannot read', async () => {
  const unused = async (): Promise<never> => { throw new Error('nothing is asked without a project'); };
  const usage = (over: {controlId?: string; projectsReceived?: boolean; macOnline?: boolean; phoneOnline?: boolean} = {}) => renderToStaticMarkup(
    <RemoteUsageTab available macOnline phoneOnline host="host_a" hostName="Mac" controlId="" transport={unused} {...over} />);
  const stats = (over: {controlId?: string; projectsReceived?: boolean; macOnline?: boolean} = {}) => renderToStaticMarkup(
    <RemoteStatsTab available macOnline phoneOnline host="host_a" controlId="" transport={unused} {...over} />);
  const automation = (projectsReceived: boolean) => renderToStaticMarkup(
    <RemoteAutomationTab available macOnline phoneOnline host="host_a" controlId="" transport={unused} projectsReceived={projectsReceived} />);
  for (const html of [usage(), stats(), automation(true)]) {
    expect(html).toContain(STATUS_NO_PROJECT);
    // No refresh to press, and nothing that says the Mac is not connected.
    expect(html).not.toContain('새로고침');
    expect(html).not.toContain('Mac에 연결되면');
  }
  expect(usage()).toContain('data-testid="remote-usage-no-project"');
  expect(stats()).toContain('data-testid="remote-stats-no-project"');
  // Before the Mac's list has come in the phone cannot know it is empty: it says what it waits for, not 「없습니다」.
  expect(usage({projectsReceived: false})).toContain('프로젝트 목록을 받으면 사용량을 확인합니다');
  expect(usage({projectsReceived: false})).not.toContain(STATUS_NO_PROJECT);
  expect(stats({projectsReceived: false})).toContain('프로젝트 목록을 받으면 통계를 확인합니다');
  expect(automation(false)).toContain('프로젝트 목록을 받으면 자동화를 확인합니다');
  expect(automation(false)).not.toContain(STATUS_NO_PROJECT);
  // With a project the usual view and its refresh are there; unreachable, the reach line speaks and the refresh is disabled.
  expect(usage({controlId: 'control_1'})).toContain('aria-label="사용량 새로고침"');
  expect(stats({controlId: 'control_1'})).toContain('aria-label="통계 새로고침"');
  const silent = usage({macOnline: false});
  expect(silent).toContain('Mac이 응답하지 않습니다');
  expect(silent).toContain('disabled=""');
  expect(statusNoProjectNote('사용량', {controlId: '', phoneOnline: false, macOnline: true, projectsReceived: true})).toBe('');
  expect(statusNoProjectNote('통계', {controlId: 'control_1', phoneOnline: true, macOnline: true, projectsReceived: true})).toBe('');

  // Why the button could not stay: without a target a pressed read asks nothing and publishes nothing.
  let asks = 0;
  const states: UsageTabState[] = [];
  const reader = createUsageTabReader(async () => { asks++; return [row()]; }, state => states.push(state),
    {memory: {answers: new Map(), oldHosts: new Set()}, now: () => NOW});
  reader.point(null);
  await reader.read(true);
  expect(asks).toBe(0);
  expect(states).toEqual([]);

  const main = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal-main.tsx'), 'utf8');
  expect(main).toMatch(/<RemoteUsageTab [^>]*projectsReceived=\{status\.projectListReceived\}/);
  expect(main).toMatch(/<RemoteStatsTab [^>]*projectsReceived=\{status\.projectListReceived\}/);
});

test('the tab is reachable from the bar, the URL and Home, and is wired like the weekly card', () => {
  expect(initialWorkspaceTab('?tab=usage')).toBe('usage');
  expect(isWorkspaceTab('usage')).toBe(true);
  const main = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal-main.tsx'), 'utf8');
  expect(main).toContain("['usage', lang==='ko'?'현황':'Status', Gauge]");
  expect(main).toContain('data-testid="remote-home-usage"');
  // The Home shortcut lands on the usage section, not on 현황's remembered scroll (iPhone 13, TestFlight 4741).
  expect(main).toContain("setStatusView('usage');workspaceScroll.current.delete('usage');navigateWorkspace('usage');");
  // Keyed on strings, never the projects array (a new array every status poll — the `list` storm).
  expect(main).toMatch(/<RemoteUsageTab [^>]*controlId=\{status\.projects\[0\]\?\.controlId\?\?''\}/);
  const css = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal.css'), 'utf8');
  expect(css).toContain('grid-template-columns: repeat(6,minmax(0,1fr))');
  // Colours are tokens only.
  const usageCss = css.slice(css.indexOf('.workspace-usage {'), css.indexOf('/* 「주간 잔여」'));
  expect(usageCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
});

test('monthly-only accounts show source, remaining percent and reset; an expired window never shows its old bar',()=>{
  const html=view([{
    ...row({provider:'codex',label:'Go',session:null,weekly:null}),monthly:{remaining:78,reset:SEC+86400},source:'live',
  } as UsageLimitRow]);
  expect(html).toContain('30일');
  expect(html).toContain('78% 남음');
  expect(html).toContain('CLI 직접 조회');
  expect(html).toContain('aria-valuenow="22"');
  const expired=view([{...row({session:null,weekly:{remaining:52,reset:SEC-1}}),source:'statusline'} as UsageLimitRow]);
  expect(expired).toContain('초기화됨');
  expect(expired).toContain('상태줄 관측');
  expect(expired).not.toContain('aria-valuenow="48"');
});
