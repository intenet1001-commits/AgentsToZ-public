/**
 * The phone's 현황 → 통계 (PLAN §11 M4): seven days of this Mac's workroom runs, counts only, from the history journal.
 */
import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {renderToStaticMarkup} from 'react-dom/server';
import {buildWorkroomStats, normalizeWorkroomStats, readWorkroomStats, statsDuration, statsSince, WORKROOM_STATS_ACTION, type WorkroomStats} from '../src/workroomStats';
import {RemoteStatsView, statsTimeLine, statsWeekday} from '../src/RemoteStatsView';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {normalizeMobileWorkspaceRequest, normalizeMobileWorkspaceResult, type MobileWorkspaceRequest} from '../src/mobileWorkspaceProtocol';
import {isBackgroundTerminalRequest, readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {workroomSessionContext} from '../src/workroomConversationIdentity';

const NOW = new Date(2026, 10, 29, 18, 30).getTime();
const at = (daysAgo: number, hour: number, minute = 0) => { const d = new Date(NOW); d.setDate(d.getDate() - daysAgo); d.setHours(hour, minute, 0, 0); return d.toISOString(); };

test('runs are counted per local day and per AI; time only from runs whose end was recorded', () => {
  const stats = buildWorkroomStats([
    {createdAt: at(0, 9), endedAt: at(0, 10, 30), state: 'ended', agent: 'claude'},
    {createdAt: at(0, 11), endedAt: null, state: 'running', agent: 'codex'},
    {createdAt: at(2, 8), endedAt: null, state: 'detached', agent: 'codex'},
    {createdAt: at(6, 0, 1), endedAt: at(6, 0, 46), state: 'ended', agent: 'hermes'},
    {createdAt: at(7, 23), endedAt: at(6, 1), state: 'ended', agent: 'codex'},   // before the seven days
    {createdAt: 'not a time', endedAt: null, state: 'ended', agent: 'codex'},
  ], NOW);
  expect(stats.days.map(d => d.runs)).toEqual([1, 0, 0, 0, 1, 0, 2]);
  expect(stats.days[6]!.day).toBe('2026-11-29');
  expect(stats.days[0]!.day).toBe('2026-11-23');
  expect(stats.agents).toEqual({claude: 1, codex: 2, hermes: 1, agy: 0});
  expect([stats.runs, stats.ended, stats.endedMinutes, stats.running, stats.partial]).toEqual([4, 2, 135, 1, false]);
  expect(statsTimeLine(stats)).toBe('끝난 시각이 기록된 2번 기준 2시간 15분 · 앱 종료 등으로 끝난 시각이 없는 1번은 시간에서 뺐습니다');
  expect(statsTimeLine(buildWorkroomStats([{createdAt: at(1, 9), endedAt: null, state: 'detached', agent: 'codex'}], NOW))).toBe('끝난 시각이 기록된 실행이 없어 시간은 세지 않았습니다.');
  expect([statsDuration(0), statsDuration(45), statsDuration(60), statsDuration(125)]).toEqual(['0분', '45분', '1시간', '2시간 5분']);
  expect(statsWeekday('2026-11-29')).toBe('일');
  expect(new Date(statsSince(NOW)).getHours()).toBe(0);
});

test('the answer is a closed shape whose counts add up; anything else is not shown', () => {
  const stats = buildWorkroomStats([{createdAt: at(0, 9), endedAt: at(0, 9, 20), state: 'ended', agent: 'claude'}], NOW);
  expect(normalizeWorkroomStats(JSON.parse(JSON.stringify(stats)))).toEqual(stats);
  const bad = (change: (v: Record<string, unknown>) => void) => { const v = JSON.parse(JSON.stringify(stats)); change(v); return () => normalizeWorkroomStats(v); };
  expect(bad(v => { v.title = '비밀'; })).toThrow();
  expect(bad(v => { v.runs = 5; })).toThrow();
  expect(bad(v => { (v.days as unknown[]).pop(); })).toThrow();
  expect(bad(v => { (v.agents as Record<string, unknown>).project = 1; })).toThrow();
  expect(bad(v => { v.ended = 2; })).toThrow();
  expect(bad(v => { (v.days as {day: string}[])[0]!.day = '../x'; })).toThrow();
  expect(() => normalizeMobileWorkspaceResult({kind: 'workspace', action: WORKROOM_STATS_ACTION, stats, extra: 1} as never)).toThrow();
  expect(() => normalizeMobileWorkspaceResult({kind: 'workspace', action: 'usage.limits', stats} as never)).toThrow();
  expect(new TextEncoder().encode(JSON.stringify({kind: 'workspace', action: WORKROOM_STATS_ACTION, stats})).length).toBeLessThan(1000);
});

const request: MobileWorkspaceRequest = {operation: 'workspace', targetId: 'control_1234', requestId: 'request_stats_1', workspace: {action: WORKROOM_STATS_ACTION}};
function gateway(workroomStats?: () => Promise<WorkroomStats>) {
  return createMobileWorkspaceGateway({
    terminal: async () => ({sessions: []}), active: () => true,
    resolve: async () => [{controlId: 'control_1234', runtimeTargetId: 'runtime_1234'}],
    consent: async () => ({targetIds: new Set(['runtime_1234']), workspaceScopes: [], isActive: () => true, requestOwner: 'device_1234'}),
    perform: async () => { throw new Error('perform must not run'); }, opsRuntimeTargetId: () => 'runtime_1234',
    forward: async () => { throw new Error('forward must not run'); },
    ...(workroomStats ? {workroomStats} : {}),
  });
}

test('a background read the Mac answers from its own journal; an older Mac refuses it and the view says so', async () => {
  expect(normalizeMobileWorkspaceRequest(request)).toEqual(request);
  expect(() => normalizeMobileWorkspaceRequest({...request, workspace: {action: WORKROOM_STATS_ACTION, query: 'x'}} as never)).toThrow();
  expect([isBackgroundTerminalRequest(request), readOnlyTerminalProbe(request)]).toEqual([true, true]);
  const stats = buildWorkroomStats([], NOW);
  expect(await gateway(async () => stats)(request, [], 'owner')).toEqual({kind: 'workspace', action: WORKROOM_STATS_ACTION, stats});
  await expect(gateway()(request, [], 'owner')).rejects.toThrow('지원하지 않는 모바일 작업');
  const old = new Set<string>();
  expect(await readWorkroomStats(async () => { throw new Error('지원하지 않는 모바일 작업입니다.'); }, 'control_1234', 'host_old', old)).toBeNull();
  expect(old.has('host_old')).toBe(true);
  const api = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
  expect(api).toContain('workroomStats:async()=>workroomConversationService.weekStats()');
});

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, {recursive: true, force: true}); });
test('the journal gives segment start, end, state and agent — never the record body', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workroom-stats-'))); roots.push(root);
  const cwd = join(root, 'project'); mkdirSync(cwd); mkdirSync(join(root, '.claude'));
  const summary = {id: randomUUID(), targetId: 'project-target-001', agent: 'claude' as const, state: 'running' as const, createdAt: new Date().toISOString(), exitCode: null, cols: 100, rows: 30, accountId: 'host-default'};
  const context = workroomSessionContext(summary, cwd, {HOME: root, CLAUDE_CONFIG_DIR: join(root, '.claude')}, false, summary.id);
  const journal = new WorkroomConversationJournal(root);
  try {
    journal.started(context);
    journal.observe({...context, summary: {...summary, state: 'exited'}, exitedAt: new Date(Date.parse(summary.createdAt) + 90_000).toISOString()}, null);
    const rows = journal.segmentsSince(new Date(Date.now() - 86400_000).toISOString(), 10);
    expect(rows.length).toBe(1);
    expect(Object.keys(rows[0]!).sort()).toEqual(['agent', 'createdAt', 'endedAt', 'state']);
    expect(rows[0]!.agent).toBe('claude');
    const stats = buildWorkroomStats(rows, Date.now());
    expect([stats.runs, stats.ended, stats.endedMinutes, stats.agents.claude]).toEqual([1, 1, 2, 1]);
    expect(journal.segmentsSince(new Date(Date.now() + 86400_000).toISOString(), 10)).toEqual([]);
  } finally { journal.close(); }
});

test('the view shows seven day bars, runs per AI and the honest time line; no project names', () => {
  const stats = buildWorkroomStats([
    {createdAt: at(0, 9), endedAt: at(0, 10), state: 'ended', agent: 'claude'},
    {createdAt: at(1, 9), endedAt: null, state: 'detached', agent: 'codex'},
  ], NOW);
  const html = renderToStaticMarkup(<RemoteStatsView stats={stats} busy={false} error="" phoneOnline macOnline now={NOW} checkedAt={NOW} onRefresh={() => {}} />);
  expect(html.match(/data-testid="remote-stats-day-/g)).toHaveLength(7);
  for (const want of ['지난 7일 워크룸 2번', 'Claude', 'Codex', '끝난 시각이 기록된 1번 기준 1시간', '워크룸 기록에서 센 숫자']) expect(html).toContain(want);
  expect(html).not.toContain('remote-stats-agent-hermes');
  const empty = renderToStaticMarkup(<RemoteStatsView stats={buildWorkroomStats([], NOW)} busy={false} error="" phoneOnline macOnline now={NOW} checkedAt={NOW} onRefresh={() => {}} />);
  expect(empty).toContain('지난 7일 동안 이 Mac에서 연 워크룸이 없습니다.');
});
