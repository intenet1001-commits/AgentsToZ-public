/**
 * The phone's 현황 → 자동화 (PLAN §11 M3): what the Mac runs by itself, read only, from a closed DTO.
 */
import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {renderToStaticMarkup} from 'react-dom/server';
import {
  AUTOMATION_LIST_ACTION, AUTOMATION_PAUSE_ACTION, automationPausable, pauseAutomation, AUTOMATION_REPLY_BUDGET, automationCadence, buildAutomationList, fitAutomationList, HALL_AUTOMATION_ID,
  nextHallReportAt, normalizeAutomationList, readAutomationList, type AutomationList, type AutomationRow,
} from '../src/automationList';
import {automationLine, automationNext, RemoteAutomationTab, RemoteAutomationView} from '../src/RemoteAutomationView';
import {createMobileWorkspaceGateway} from '../src/mobileWorkspaceGateway';
import {normalizeMobileWorkspaceRequest, normalizeMobileWorkspaceResult, type MobileWorkspaceRequest} from '../src/mobileWorkspaceProtocol';
import {isBackgroundTerminalRequest, readOnlyTerminalProbe} from '../src/remoteControlRelayController';
import type {WorkroomSchedule} from '../src/workroomScheduleProtocol';
import type {AgentsToZBotRoutine} from '../src/agentstozBotRoutines';

const NOW = new Date(2026, 10, 29, 16, 50).getTime();
const schedule = (over: Partial<WorkroomSchedule> = {}): WorkroomSchedule => ({
  id: 'sched_aaaaaaaa', title: '아침 빌드 확인', prompt: '비밀 프롬프트 — 휴대폰에 가면 안 됨', mode: 'continue',
  binding: {sessionId: 'session_secret_1', targetId: 'target_secret', agent: 'claude', model: 'opus', accountId: 'acct_secret', identity: 'id', bypass: false},
  intentHash: 'h', state: 'active', revision: 3, consentRevision: 1, createdAt: NOW - 86400_000, expiresAt: NOW + 86400_000 * 20,
  nextAt: NOW + 3600_000, intervalMs: 6 * 3600_000, maxRuns: 10, runCount: 2, retryAt: 0, reason: '', ...over});
const routine = (over: Partial<AgentsToZBotRoutine> = {}): AgentsToZBotRoutine => ({
  id: 'rout_bbbbbbbb', botId: 'bot_1', botRevision: 1, title: '주간 회고 정리', prompt: '비밀 루틴 프롬프트', intentHash: 'h',
  nextAt: NOW + 2 * 86400_000, intervalMs: 7 * 86400_000, expiresAt: NOW + 86400_000 * 20, maxRuns: 4, runCount: 1, attempts: 0, retryAt: 0,
  state: 'paused', revision: 7, reason: '사람이 잠시 멈춤', createdAt: NOW - 1000, updatedAt: NOW, conversationId: null, lastRun: null, ...over});

test('the Mac lists live automations only, with no prompt, session, account or target leaving it', () => {
  const list = buildAutomationList({now: NOW, hall: {enabled: true, lead: 'self'},
    schedules: [schedule(), schedule({id: 'sched_cccccccc', state: 'stopped'}), schedule({id: 'sched_dddddddd', state: 'needs-human', reason: '로그인이 필요합니다'})],
    routines: [routine(), routine({id: 'rout_eeeeeeee', state: 'finished'})]});
  expect(list.ended).toBe(2);
  expect(list.partial).toBe(false);
  expect(list.rows.map(row => [row.kind, row.id, row.state])).toEqual([
    ['workroom', 'sched_dddddddd', 'needs-human'],
    ['workroom', 'sched_aaaaaaaa', 'active'],
    ['hall', HALL_AUTOMATION_ID, 'active'],
    ['bot', 'rout_bbbbbbbb', 'paused'],
  ]);
  const wire = JSON.stringify(list);
  for (const secret of ['비밀', 'session_secret_1', 'acct_secret', 'target_secret', 'opus']) expect(wire).not.toContain(secret);
  expect(list.rows.every(row => Object.keys(row).length === 11)).toBe(true);
  // A paused row has no next run; the hall report's next slot is 18:00.
  expect(list.rows.find(row => row.kind === 'bot')!.nextAt).toBeNull();
  expect(new Date(list.rows.find(row => row.kind === 'hall')!.nextAt!).getHours()).toBe(18);
  expect(normalizeAutomationList(JSON.parse(wire))).toEqual(list);
});

test('the hall report row says who asks, and is absent on a Mac without OPS requests', () => {
  const hall = (lead: 'self' | 'other' | 'asleep' | 'off') => buildAutomationList({now: NOW, schedules: [], routines: [], hall: {enabled: true, lead}}).rows[0]!;
  expect(hall('self').note).toContain('이 Mac이 선임');
  expect(hall('other').note).toContain('선임 Mac의 「아젠투지 대화 › 전체방」');
  expect([hall('asleep').state, hall('off').state, hall('off').nextAt]).toEqual(['paused', 'paused', null]);
  expect(buildAutomationList({now: NOW, schedules: [], routines: [], hall: {enabled: false, lead: 'self'}}).rows).toEqual([]);
  expect(new Date(nextHallReportAt(new Date(2026, 10, 29, 23, 10).getTime())).getDate()).toBe(30);
});

test('the report row shows actual collected replies without changing the phone protocol', () => {
  const run={id:'slot',at:NOW-60_000,updatedAt:NOW,replied:1,total:2,settled:true};
  const list=buildAutomationList({now:NOW,schedules:[],routines:[],hall:{enabled:true,lead:'self',run}});
  const hall=normalizeAutomationList(list).rows[0]!;
  expect(hall.note).toContain('다른 Mac 1/2 응답 · 수집 종료');
  expect(hall.note).toContain('아젠투지 대화 › 전체방');
  expect(hall.runs).toBe(1);
});

test('the normalizer is strict: extra keys, prompt-shaped fields and bad values are refused', () => {
  const good = buildAutomationList({now: NOW, schedules: [schedule()], routines: [], hall: null});
  const row = good.rows[0]!;
  const bad = (change: Partial<Record<keyof AutomationRow | 'prompt', unknown>>) => () => normalizeAutomationList({...good, rows: [{...row, ...change}]});
  expect(bad({prompt: 'x'})).toThrow();
  expect(bad({state: 'stopped'})).toThrow();
  expect(bad({everyMinutes: 0})).toThrow();
  expect(bad({title: 'a\nb'})).toThrow();
  expect(bad({id: '../x'})).toThrow();
  expect(() => normalizeAutomationList({...good, extra: 1})).toThrow();
});

test('97 long-titled rows still fit the envelope: titles shorten first, then rows go and the list says so', () => {
  const long = '아주 긴 예약 이름 '.repeat(12).slice(0, 100);
  const schedules = Array.from({length: 32}, (_, i) => schedule({id: `sched_${String(i).padStart(8, '0')}`, title: long, reason: long}));
  const routines = Array.from({length: 64}, (_, i) => routine({id: `rout_${String(i).padStart(8, '0')}`, title: long, reason: long}));
  const list = buildAutomationList({now: NOW, schedules, routines, hall: {enabled: true, lead: 'other'}});
  expect(new TextEncoder().encode(JSON.stringify(list)).length).toBeLessThanOrEqual(AUTOMATION_REPLY_BUDGET);
  expect(list.partial).toBe(true);
  const result = normalizeMobileWorkspaceResult({kind: 'workspace', action: AUTOMATION_LIST_ACTION, automations: list});
  expect(result.automations!.rows.length).toBe(list.rows.length);
  const small: AutomationList = {rows: [], ended: 0, partial: false};
  expect(fitAutomationList(small)).toBe(small);
});

test('cadence and next run read like Orca\'s second line', () => {
  expect([10080, 1440, 4320, 360, 30].map(automationCadence)).toEqual(['매주', '매일', '3일마다', '6시간마다', '30분마다']);
  const [workroom, hall] = buildAutomationList({now: NOW, schedules: [schedule()], routines: [], hall: {enabled: true, lead: 'self'}}).rows;
  expect(automationLine(workroom!)).toBe('6시간마다 · Claude');
  expect(automationLine(hall!)).toBe('매일 06·12·18·24시 · 전체방');
  expect(automationLine({...hall!,revision:1})).toBe('지정 시각 · 전체방');
  expect(automationNext(workroom!, NOW)).toMatch(/^다음 .+ · 2\/10회$/);
});

test('the view lists each automation with its state, and says what the phone cannot do', () => {
  const list = buildAutomationList({now: NOW, hall: {enabled: true, lead: 'self'},
    schedules: [schedule(), schedule({id: 'sched_dddddddd', state: 'needs-human', reason: '로그인이 필요합니다'})], routines: [routine()]});
  const html = renderToStaticMarkup(<RemoteAutomationView list={{...list, ended: 2}} busy={false} error="" phoneOnline macOnline now={NOW} checkedAt={NOW - 30_000} onRefresh={() => {}} />);
  for (const want of ['예약됨 4', '아침 빌드 확인', '전체방 정기 업무보고', '주간 회고 정리', '확인 필요', '일시 중지됨', '켜짐', '로그인이 필요합니다', '끝난 예약 2개', '여기서는 일시 중지만'])
    expect(html).toContain(want);
  expect(html).not.toContain('role="switch"');
  expect(renderToStaticMarkup(<RemoteAutomationView list={{rows: [], ended: 0, partial: false}} busy={false} error="" phoneOnline macOnline now={NOW} checkedAt={null} onRefresh={() => {}} />))
    .toContain('켜 둔 예약이 없습니다');
});

test('a one-off workroom schedule reads as one run with the existing host payload', () => {
  for (const runCount of [0, 2]) {
    const list = buildAutomationList({now: NOW, schedules: [schedule({intervalMs: 0, maxRuns: runCount + 1, runCount})], routines: [], hall: null});
    const [row] = normalizeAutomationList(list).rows;
    expect(automationLine(row!)).toBe('한 번 실행 · Claude');
  }
});

test('a connected phone with no project is shown how to gain access and has no idle refresh button', () => {
  const html = renderToStaticMarkup(<RemoteAutomationTab available macOnline phoneOnline host="test-mac" controlId=""
    transport={async () => { throw new Error('No authorized project'); }} />);
  expect(html).toContain('이 휴대폰에 허용한 프로젝트를 확인');
  expect(html).not.toContain('remote-automation-refresh');
});

const ask: MobileWorkspaceRequest = {operation: 'workspace', targetId: 'control_1234', requestId: 'request_auto_1', workspace: {action: AUTOMATION_LIST_ACTION}};
function gateway(automations?: () => Promise<AutomationList>, live: () => boolean = () => true) {
  const calls = {forward: 0};
  return {calls, gateway: createMobileWorkspaceGateway({
    terminal: async () => ({sessions: []}), active: () => true,
    resolve: async () => [{controlId: 'control_1234', runtimeTargetId: 'runtime_1234'}],
    consent: async () => ({targetIds: new Set(['runtime_1234']), workspaceScopes: [], isActive: live, requestOwner: 'device_1234'}),
    perform: async () => { throw new Error('perform must not run'); },
    opsRuntimeTargetId: () => 'runtime_1234',
    forward: async () => { calls.forward++; throw new Error('forward must not run'); },
    ...(automations ? {automations} : {}),
  })};
}

test('the gateway answers a phone holding a project, rechecks consent, refuses through another Mac, and an older host refuses it', async () => {
  expect(normalizeMobileWorkspaceRequest(ask)).toEqual(ask);
  const list = buildAutomationList({now: NOW, schedules: [schedule()], routines: [], hall: null});
  expect(await gateway(async () => list).gateway(ask, [], 'owner')).toEqual({kind: 'workspace', action: AUTOMATION_LIST_ACTION, automations: list});
  let on = true;
  await expect(gateway(async () => { on = false; return list; }, () => on).gateway(ask, [], 'owner')).rejects.toThrow('권한이 변경');
  await expect(gateway().gateway(ask, [], 'owner')).rejects.toThrow('지원하지 않는 모바일 작업');
  const {gateway: community, calls} = gateway(async () => list);
  await expect(community({...ask, device: 'device_other'} as never, [], 'owner')).rejects.toThrow();
  expect(calls.forward).toBe(0);
  expect([isBackgroundTerminalRequest(ask), readOnlyTerminalProbe(ask)]).toEqual([true, true]);
});

test('the phone remembers an older Mac and does not take any other failure as old', async () => {
  const old = new Set<string>();
  let sent = 0;
  const refuse = async () => { sent++; throw new Error('지원하지 않는 모바일 작업입니다.'); };
  expect(await readAutomationList(refuse, 'control_1234', 'host_a', old)).toBeNull();
  expect(await readAutomationList(refuse, 'control_1234', 'host_a', old)).toBeNull();
  expect(sent).toBe(1);
  await expect(readAutomationList(async () => { throw new Error('휴대폰이 오프라인입니다'); }, 'control_1234', 'host_b', old)).rejects.toThrow('오프라인');
  expect(old.has('host_b')).toBe(false);
});

test('현황 holds 사용량 and 자동화 as two segments, and the Mac reads the three stores read-only', () => {
  const main = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal-main.tsx'), 'utf8');
  expect(main).toContain("['usage', lang==='ko'?'현황':'Status', Gauge]");
  expect(main).toContain('data-testid={`remote-status-${view}`}');
  expect(main).toMatch(/<RemoteAutomationTab [^>]*controlId=\{status\.projects\[0\]\?\.controlId\?\?''\}/);
  const api = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
  const fn = api.slice(api.indexOf('async function phoneAutomations()'), api.indexOf('async function phonePauseAutomation('));
  expect(fn).toContain('workroomScheduleStore.list()');
  expect(fn).toContain('agentsToZBotRoutines().all()');
  expect(fn).not.toMatch(/\.(change|create|claim|settle|pause|resume|stop)\(/);
  const css = readFileSync(join(import.meta.dir, '..', 'src', 'remote-control-portal.css'), 'utf8');
  const block = css.slice(css.indexOf('.workspace-status-segments {'), css.indexOf('/* 「주간 잔여」'));
  expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
});

const pause: MobileWorkspaceRequest = {operation: 'workspace', targetId: 'control_1234', requestId: 'request_pause_1',
  workspace: {action: AUTOMATION_PAUSE_ACTION, automation: {kind: 'workroom', id: 'sched_aaaaaaaa', revision: 3}}};

test('pause names exactly what the phone saw; anything else is refused before it reaches the Mac', () => {
  expect(normalizeMobileWorkspaceRequest(pause)).toEqual(pause);
  const bad = (automation: unknown) => () => normalizeMobileWorkspaceRequest({...pause, workspace: {action: AUTOMATION_PAUSE_ACTION, automation}} as never);
  expect(bad({kind: 'hall', id: 'hall', revision: 0})).toThrow();
  expect(bad({kind: 'workroom', id: 'sched_aaaaaaaa'})).toThrow();
  expect(bad({kind: 'workroom', id: 'sched_aaaaaaaa', revision: 3, resume: true})).toThrow();
  expect(bad({kind: 'bot', id: '../x', revision: 1})).toThrow();
  expect(() => normalizeMobileWorkspaceRequest({...pause, workspace: {action: AUTOMATION_PAUSE_ACTION}} as never)).toThrow();
  // A press: neither a background read nor a probe an older Mac may refuse quietly.
  expect([isBackgroundTerminalRequest(pause), readOnlyTerminalProbe(pause)]).toEqual([false, false]);
});

test('the Mac pauses through its own stores and answers the fresh list; it never resumes from the phone', async () => {
  const seen: unknown[] = [];
  const list = buildAutomationList({now: NOW, schedules: [schedule({state: 'paused'})], routines: [], hall: null});
  const {gateway: ok} = (() => {
    return {gateway: createMobileWorkspaceGateway({
      terminal: async () => ({sessions: []}), active: () => true,
      resolve: async () => [{controlId: 'control_1234', runtimeTargetId: 'runtime_1234'}],
      consent: async () => ({targetIds: new Set(['runtime_1234']), workspaceScopes: [], isActive: () => true, requestOwner: 'device_1234'}),
      perform: async () => { throw new Error('perform must not run'); }, opsRuntimeTargetId: () => 'runtime_1234',
      forward: async () => { throw new Error('forward must not run'); },
      automations: async () => list, pauseAutomation: async target => { seen.push(target); return list; },
    })};
  })();
  expect(await ok(pause, [], 'owner')).toEqual({kind: 'workspace', action: AUTOMATION_PAUSE_ACTION, automations: list});
  expect(seen).toEqual([{kind: 'workroom', id: 'sched_aaaaaaaa', revision: 3}]);
  await expect(gateway(async () => list).gateway(pause, [], 'owner')).rejects.toThrow('지원하지 않는 모바일 작업');
  const api = readFileSync(join(import.meta.dir, '..', 'api-server.ts'), 'utf8');
  const fn = api.slice(api.indexOf('async function phonePauseAutomation('), api.indexOf('async function hallReportTick()'));
  expect(fn).toContain("operation:'pause'");
  expect(fn).toContain("change:'pause'");
  expect(fn).not.toMatch(/resume|consent|run-now|'stop'/);
  // The client sends one request and reads the answer; it never retries by itself.
  let sent = 0;
  expect(await pauseAutomation(async () => { sent++; return {kind: 'workspace', action: AUTOMATION_PAUSE_ACTION, automations: list}; }, 'control_1234',
    {kind: 'workroom', id: 'sched_aaaaaaaa', revision: 3})).toEqual(list);
  await expect(pauseAutomation(async () => { sent++; throw new Error('응답 시간이 지났습니다'); }, 'control_1234', {kind: 'bot', id: 'rout_bbbbbbbb', revision: 7})).rejects.toThrow();
  expect(sent).toBe(2);
});

test('only a running workroom schedule or bot routine offers 「일시 중지」', () => {
  const list = buildAutomationList({now: NOW, hall: {enabled: true, lead: 'self'}, schedules: [schedule(), schedule({id: 'sched_dddddddd', state: 'needs-human'})], routines: [routine()]});
  expect(list.rows.filter(automationPausable).map(row => row.id)).toEqual(['sched_aaaaaaaa']);
  const html = renderToStaticMarkup(<RemoteAutomationView list={list} busy={false} error="" phoneOnline macOnline now={NOW} checkedAt={NOW} onRefresh={() => {}} onPause={() => {}} />);
  expect(html.match(/data-testid="remote-automation-pause-/g)).toHaveLength(1);
  expect(html).toContain('data-testid="remote-automation-pause-sched_aaaaaaaa"');
  expect(html).toContain('다시 켜기는 Mac의');
  expect(renderToStaticMarkup(<RemoteAutomationView list={list} busy={false} error="" phoneOnline={false} macOnline now={NOW} checkedAt={NOW} onRefresh={() => {}} onPause={() => {}} />))
    .toMatch(/data-testid="remote-automation-pause-sched_aaaaaaaa" disabled=""/);
});

// iPhone 13 (2026-12-12): the hall report's note read 「최근 12. 12. 오전 06:00」 under 「다음 12월 12일 12:00」 — two formats in
// one card. It uses the phone's one format.
test('the hall report note uses the phone date format', async () => {
  const {hallAutomationNote} = await import('../src/automationList');
  const at = new Date(2026, 11, 12, 6, 0).getTime();
  const note = hallAutomationNote({enabled: true, lead: 'self', run: {id: 'r', at, updatedAt: at + 60_000, replied: 0, total: 2, settled: true}});
  expect(note).toContain('최근 12월 12일 06:00');
  expect(note).toContain('마지막 집계 12월 12일 06:01');
  expect(note).not.toMatch(/오전|오후/);
});
