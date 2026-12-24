/**
 * Two Hermes 1.0.7 Workroom defects from real checks (installed build 4881, 2026-12-21):
 *
 * A — the first request's ready wait was 12 s counted from the spawn. Under load (35–80) the real `hermes … --cli` drew its
 *     first screen 7–27 s after the spawn, so 3 of 9 real starts said 「첫 요청을 보내지 않았습니다」 although Hermes then took
 *     input. Measured on the real binary (this Mac, load 36): the composer is ready 0.10–0.16 s after the first drawn row
 *     (first byte 1.1–1.6 s, first row 1.8–2.4 s, ready 1.9–2.5 s). So the wait is counted from the first drawn screen; a
 *     process that never draws is bounded by its own cap. Never typed twice, never into a question, text kept if not sent.
 *
 * B — Hermes 1.0.7 never draws its effort at launch (no status line field, no banner field). The app itself launched it
 *     with `--reasoning <level>`, so that level is the known current one until the screen says otherwise
 *     (currentFrom 'launch-argument'); a switch is still proven only by Hermes's own 「✓ Reasoning effort set to …」.
 */
import {afterEach, expect, test} from 'bun:test';
import {chmodSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AiTerminalService} from '../src/aiTerminalService';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {createWorkroomEffortSetting} from '../src/workroomEffortSetting';
import {submissionDigest} from '../src/workroomSubmissionProtocol';
import {workroomEffortChoiceView, type WorkroomEffortChoiceInput} from '../src/workroomEffortChoice';
import {HERMES_FIRST_REQUEST_READY_WAIT_MS, HERMES_FIRST_REQUEST_START_CAP_MS, hermesFirstRequestDeadline} from '../src/hermesFirstRequestWait';
import type {AiTerminalRequest} from '../src/aiTerminalProtocol';
import {terminalRequestTimeoutMs} from '../src/aiTerminalRequestPolicy';
import {agentsToZUseMcpTimeoutMs} from '../agentstoz-use-mcp-server';
import {HERMES107_IDLE_FRESH, hermes107Fake, paintHermes107} from './fixtures/hermes-107-screens';

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

const RULE = '─'.repeat(78);
const BANNER = '\x1b[?2004h\x1b[2J\x1b[H'
  + 'Welcome to OH-MY-HERMES! Type your message or /help for commands.\r\n'
  + '✦ Tip: /busy queue|steer|interrupt controls what pressing Enter does while Hermes is working.\r\n';
const COMPOSER = '\r\n' + RULE + '\r\n' + '❯ Set a reminder or schedule a recurring task\r\n' + RULE + '\r\n'
  + ' ☤ claude-opus-5-5 · ctx -- · [░░░░░░░░░░] -- · 1s · ⏲ 0s · ⚠ YOLO' + '\x1b[2A\r\x1b[2C';

function fixture(options: {waitMs?: number; capMs?: number; journal?: boolean} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-ready-')); chmodSync(dir, 0o700);
  cleanups.push(() => rmSync(dir, {recursive: true, force: true}));
  const store = options.journal ? new WorkroomConversationJournal(dir) : undefined;
  const writes: string[] = [], spawned: string[][] = [];
  let output: (text: string) => void = () => {};
  const service = new AiTerminalService({
    ...(store ? {submissions: () => store} : {}),
    resolveTarget: async () => ({cwd: dir}), executable: agent => `/fixture/${agent}`,
    // Only what a test names: otherwise the app's own values are under test.
    ...(options.waitMs !== undefined ? {hermesFirstRequestWaitMs: options.waitMs} : {}),
    ...(options.capMs !== undefined ? {hermesFirstRequestStartCapMs: options.capMs} : {}),
    spawn: (args, spawnOptions) => {
      spawned.push(args);
      const t = spawnOptions.terminal as {exit(): void; data(pty: unknown, data: Uint8Array): void};
      let finish!: (code: number) => void; const exited = new Promise<number>(resolve => { finish = resolve; });
      output = text => t.data(null, new TextEncoder().encode(text));
      return {pid: 930_000_000 + spawned.length, exited, kill: () => {},
        terminal: {write: (text: string) => { writes.push(text); return Buffer.byteLength(text); }, resize: () => {}, close: () => { t.exit(); finish(0); }}};
    }});
  if (store) cleanups.push(() => store.close());
  cleanups.push(() => service.shutdown());
  const perform = (r: Omit<AiTerminalRequest, 'requestId'>) => service.perform({...r, requestId: crypto.randomUUID()});
  const spawnedOnce = async () => { for (let i = 0; i < 100 && !spawned.length; i++) await Bun.sleep(10); expect(spawned).toHaveLength(1); };
  return {service, writes, spawned, perform, spawnedOnce, output: (text: string) => output(text)};
}
const start = {operation: 'start' as const, targetId: 'fixture-project', agent: 'hermes' as const, cols: 80, rows: 24};
const typed = (writes: readonly string[]) => writes.join('').replace(/\x1b\[20[01]~/g, '');

// ------------------------------------------------------------------------------------------------- A: the ready wait

test('the wait is counted from the first drawn screen, and a process that never draws has its own cap', () => {
  // The app's values: 12 s for the composer after the first drawn row, 30 s for a process that never draws at all.
  expect(HERMES_FIRST_REQUEST_READY_WAIT_MS).toBe(12_000);
  expect(HERMES_FIRST_REQUEST_START_CAP_MS).toBe(30_000);
  expect(hermesFirstRequestDeadline({startedAt: 1_000, drawnAt: null})).toBe(31_000);
  // First screen 15 s after the spawn (realcheck under load): ready may come until 27 s.
  expect(hermesFirstRequestDeadline({startedAt: 1_000, drawnAt: 16_000})).toBe(28_000);
  // A screen drawn at the very end of the cap still gets its whole ready wait — never more: the start always ends.
  expect(hermesFirstRequestDeadline({startedAt: 1_000, drawnAt: 31_000})).toBe(43_000);
  expect(hermesFirstRequestDeadline({startedAt: 0, drawnAt: 500, readyWaitMs: 600, startCapMs: 1_500})).toBe(1_100);
});

test('first output at 15 s and a composer at 18 s (the app\'s own values): the first request is typed exactly once', async () => {
  const f = fixture();
  const t0 = Date.now();
  const pending = f.perform({...start, prompt: 'reply with OK'});
  await f.spawnedOnce();
  await Bun.sleep(15_000);
  expect(typed(f.writes)).toBe('');
  f.output(BANNER);
  await Bun.sleep(3_000);
  expect(typed(f.writes)).toBe('');
  f.output(COMPOSER);
  const response = await pending;
  expect(Date.now() - t0).toBeGreaterThanOrEqual(18_000);
  expect(response.session?.state).toBe('running');
  expect(typed(f.writes)).toBe('reply with OK\r');
  await Bun.sleep(300);
  expect(typed(f.writes)).toBe('reply with OK\r');
}, 30_000);

test('a launch receipt for a slow Hermes is written once its composer is drawn, counted from its first screen', async () => {
  const f = fixture({journal: true, waitMs: 800, capMs: 3_000});
  const text = '느린 시작에서도 한 번\r', bytes = new TextEncoder().encode(text);
  const submission = {phase: 'single' as const, id: 'hermes-slow-launch', bytes: bytes.length, digest: submissionDigest(bytes), data: Buffer.from(bytes).toString('base64'),
    launch: {targetId: 'fixture-project', agent: 'hermes' as const, cols: 80, rows: 24}};
  const pending = f.perform({operation: 'submission', submission});
  await f.spawnedOnce();
  // Silent for longer than the ready wait itself: under the old rule (counted from the spawn) this was already 「not sent」.
  await Bun.sleep(1_500);
  f.output(BANNER); await Bun.sleep(500);
  f.output(COMPOSER);
  expect((await pending).submission?.state).toBe('written');
  expect(typed(f.writes)).toBe(text);
  expect((await f.perform({operation: 'submission', submission})).submission?.state).toBe('written');
  expect(f.spawned).toHaveLength(1); expect(typed(f.writes)).toBe(text);
}, 10_000);

test('a Hermes that never prints anything: nothing is typed, the text is kept, and the start ends at its own cap', async () => {
  const f = fixture({waitMs: 600, capMs: 1_500});
  const t0 = Date.now();
  const pending = f.perform({...start, prompt: 'never typed'});
  await f.spawnedOnce();
  await expect(pending).rejects.toThrow('첫 요청을 보내지 않았습니다. 세션은 열려 있으니 직접 입력하세요. 작성 내용은 유지했습니다.');
  const waited = Date.now() - t0;
  // Bounded by the cap for a process that never draws — not by the ready wait, and not open-ended.
  expect(waited).toBeGreaterThanOrEqual(1_400);
  expect(waited).toBeLessThan(3_000);
  expect(typed(f.writes)).toBe('');
  // It is never typed later either, even if a composer appears after the start gave up.
  f.output(BANNER + COMPOSER); await Bun.sleep(400);
  expect(typed(f.writes)).toBe('');
  const sessions = (await f.perform({operation: 'list'})).sessions!;
  expect(sessions).toHaveLength(1); expect(sessions[0]!.state).toBe('running');
}, 10_000);

test('a slow Hermes that opens on a sign-in question never gets the first request typed into it', async () => {
  const f = fixture({waitMs: 800, capMs: 3_000});
  const t0 = Date.now();
  const pending = f.perform({...start, prompt: 'y'});
  await f.spawnedOnce();
  await Bun.sleep(1_200);
  f.output('\x1b[2J\x1b[HSign in to Anthropic now? (y/n) ');
  await expect(pending).rejects.toThrow('첫 요청을 보내지 않았습니다');
  // The ready wait ran from the question's screen (1.2 s), not from the spawn.
  expect(Date.now() - t0).toBeGreaterThanOrEqual(1_900);
  expect(typed(f.writes)).toBe('');
}, 10_000);

test('callers wait for a Hermes start with a first request longer than its longest possible wait, and only for that', () => {
  const longest = HERMES_FIRST_REQUEST_START_CAP_MS + HERMES_FIRST_REQUEST_READY_WAIT_MS;
  const path = '/api/agent-runtime/terminals';
  const launch = {operation: 'submission', submission: {phase: 'single', id: 'x', launch: {targetId: 'p', agent: 'hermes', cols: 80, rows: 24}}};
  for (const body of [{operation: 'start', agent: 'hermes', targetId: 'p', prompt: 'reply with OK'}, launch]) expect(terminalRequestTimeoutMs(path, body)).toBeGreaterThan(longest);
  for (const body of [{operation: 'start', agent: 'hermes', targetId: 'p'}, {operation: 'start', agent: 'codex', targetId: 'p', prompt: 'x'},
    {operation: 'submission', submission: {phase: 'single', launch: {agent: 'claude'}}}, {operation: 'submission', sessionId: 's', submission: {phase: 'single'}}])
    expect(terminalRequestTimeoutMs(path, body)).toBe(15_000);
  const mcp = {action: 'start-workroom-session', agent: 'hermes', requestId: 'r', instruction: 'reply with OK'};
  expect(agentsToZUseMcpTimeoutMs(mcp)).toBeGreaterThan(longest);
  expect(agentsToZUseMcpTimeoutMs({...mcp, instruction: undefined})).toBe(20_000);
  expect(agentsToZUseMcpTimeoutMs({...mcp, agent: 'claude'})).toBe(20_000);
});

// --------------------------------------------------------------------------------------------- B: effort after launch

const hermesView = (over: Partial<WorkroomEffortChoiceInput> = {}) => workroomEffortChoiceView({
  sessionId: 'session-hermes-0001', agent: 'hermes', pid: 4343, inputRevision: 0, running: true, rows: HERMES107_IDLE_FRESH.rows, hasScreen: true,
  launchModel: {model: 'claude-opus-5-5', provider: 'anthropic'}, state: {manual: false, level: 'low', origin: 'launch'},
  restricted: false, envOverride: false, thinkingOff: false, support: {claudeSessionPicker: false, codexDefaultKeys: false}, ...over,
});

test('a brand-new Hermes 1.0.7 launched with --reasoning: its launch argument is the current effort until the screen shows one', () => {
  // Nothing on the 1.0.7 screen names the level: without the argument it is unknown (tests/hermes-effort-unknown.test.ts).
  expect(hermesView()).toMatchObject({supported: true, currentFrom: 'unknown'});
  expect(hermesView()).not.toHaveProperty('current');
  const launched = hermesView({launchEffort: 'low'});
  expect(launched).toMatchObject({supported: true, current: 'low', currentFrom: 'launch-argument'});
  expect(launched.choices).toContain('high');
  // What the screen shows wins: Hermes's own receipt, or what was last seen there.
  const receipt = [...HERMES107_IDLE_FRESH.rows.slice(0, 7), '⚙️  /reasoning high', "  ✓ Reasoning effort set to 'high' (this session — use --global to persist)", ...HERMES107_IDLE_FRESH.rows.slice(7)];
  expect(hermesView({launchEffort: 'low', rows: receipt})).toMatchObject({current: 'high', currentFrom: 'screen'});
  expect(hermesView({launchEffort: 'low', state: {manual: true, level: 'low', origin: 'launch', seen: 'medium'}})).toMatchObject({current: 'medium', currentFrom: 'last-observed'});
  // Never a level that was not passed: no argument, no level (unknown).
  expect(hermesView({launchEffort: undefined})).toMatchObject({supported: true, currentFrom: 'unknown'});
  expect(hermesView({launchEffort: undefined})).not.toHaveProperty('current');
  // A screen showing another model than the one launched: the argument no longer describes this conversation.
  const switched = HERMES107_IDLE_FRESH.rows.map(row => row.replace('☤ claude-opus-5-5', '☤ claude-sonnet-5-5'));
  expect(hermesView({launchEffort: 'low', rows: switched})).toMatchObject({supported: true, currentFrom: 'unknown'});
  expect(hermesView({launchEffort: 'low', rows: switched})).not.toHaveProperty('current');
  // The binding changes with the level it starts from.
  expect(launched.binding).not.toBe(hermesView().binding);
});

function hermesWorkroom() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hermes-launch-effort-'))), store = new WorkroomConversationJournal(root);
  const hermes = hermes107Fake('low', HERMES107_IDLE_FRESH);
  const writes: string[] = [], launches: string[][] = [];
  const service = new AiTerminalService({submissions: () => store, effortAuto: createWorkroomEffortSetting(root), modelAuto: {get: () => false},
    resolveTarget: async () => ({cwd: root}), executable: () => '/fixture/hermes', env: {HOME: root, PATH: '/usr/bin'},
    activitySampler: false, effortRuntimeSupport: () => ({claudeSessionPicker: false, codexDefaultKeys: false}),
    spawn: (args, o: any) => {
      launches.push([...args]);
      let exit!: (n: number) => void; const exited = new Promise<number>(resolve => { exit = resolve; });
      const draw = (bytes: string) => o.terminal.data(null, new TextEncoder().encode(bytes));
      queueMicrotask(() => draw(paintHermes107(hermes.frame())));
      return {pid: 700_317, exited, kill: () => exit(143),
        terminal: {write: (text: string) => { writes.push(text); const bytes = hermes.write(text); queueMicrotask(() => draw(bytes)); return Buffer.byteLength(text); },
          resize() {}, close: () => exit(0)}} as any;
    }});
  cleanups.push(async () => { await service.shutdown(); store.close(); rmSync(root, {recursive: true, force: true}); });
  return {service, hermes, writes, launches};
}

test('right after launch (no request yet) the effort control reads the launch level and a switch is proven by Hermes\'s receipt', async () => {
  const f = hermesWorkroom();
  // A launch whose level came from a classified task (as a team member's): `--cli --reasoning low`, and no first request.
  const s = (await f.service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: 'fixture-project-launch', agent: 'hermes', cols: 120, rows: 30},
    undefined, {launchModel: {model: 'claude-opus-5-5', provider: 'anthropic'}, launchEffort: {requestText: 'README 오타 수정'}})).session!;
  expect(f.launches[0]).toEqual(expect.arrayContaining(['--cli', '--reasoning', 'low']));
  await Bun.sleep(30);
  const read = await f.service.effortChoice(s.id, s.targetId);
  expect(read).toMatchObject({supported: true, current: 'low', currentFrom: 'launch-argument', model: 'claude-opus-5-5'});
  expect(f.writes).toEqual([]);
  const result = await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'high', binding: read.binding, requestId: 'launch-effort-switch-0001'});
  expect(result).toMatchObject({outcome: 'applied', readback: 'high', readbackFrom: 'screen',
    transition: {previousEffort: 'low', previousEffortFrom: 'launch-argument', effort: 'high', verification: 'cli-screen'}});
  // The session-only command, typed once and entered once; Hermes's own receipt is what proved it.
  expect(f.hermes.commands).toEqual(['/reasoning high']);
  expect(f.writes).toEqual(['/reasoning high', '\r']);
  expect(f.hermes.sent).toEqual([]);
  expect(await f.service.effortChoice(s.id, s.targetId)).toMatchObject({current: 'high', currentFrom: 'screen', chosen: 'high'});
});

test('the level the app launched with is held without typing anything when the person picks that same level', async () => {
  const f = hermesWorkroom();
  const s = (await f.service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: 'fixture-project-launch', agent: 'hermes', cols: 120, rows: 30},
    undefined, {launchModel: {model: 'claude-opus-5-5', provider: 'anthropic'}, launchEffort: {requestText: 'README 오타 수정'}})).session!;
  await Bun.sleep(30);
  const read = await f.service.effortChoice(s.id, s.targetId);
  const held = await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'low', binding: read.binding, requestId: 'launch-effort-hold-0001'});
  expect(held).toMatchObject({outcome: 'held', readback: 'low', readbackFrom: 'launch-argument'});
  expect(f.writes).toEqual([]);
});

test('a Hermes started without a level (no --reasoning) reports its level as unknown, never a made-up one', async () => {
  const f = hermesWorkroom();
  const s = (await f.service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: 'fixture-project-launch', agent: 'hermes', cols: 120, rows: 30},
    undefined, {launchModel: {model: 'claude-opus-5-5', provider: 'anthropic'}})).session!;
  expect(f.launches[0]).not.toContain('--reasoning');
  await Bun.sleep(30);
  const read = await f.service.effortChoice(s.id, s.targetId);
  expect(read).toMatchObject({supported: true, currentFrom: 'unknown'});
  expect(read).not.toHaveProperty('current');
  expect(f.writes).toEqual([]);
});
