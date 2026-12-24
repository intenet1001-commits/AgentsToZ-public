/**
 * A new Hermes Workroom started with Auto effort and no first request (installed 4883, 2026-12-21): Auto has no request
 * to decide from, so the app passes no `--reasoning` (receipt 「에포트 자동 · 첫 요청이 없어 CLI 기본값」) — and without a level
 * no `--cli` either, so Hermes 1.0.7 opens its full-screen TUI. Hermes never draws its level there either, so the effort
 * view said supported:false / effort-not-shown and a pick was refused UNSUPPORTED: the person could not set the effort
 * before the first request.
 *
 * Now (coordinator decision): the level is reported as unknown — no `current`, `currentFrom: 'unknown'` — never a level
 * the app made up and never one read from ~/.hermes. A pick types `/reasoning <level>` once, only on an idle empty
 * composer, and counts as applied only on Hermes's own receipt; after it the level is known from the screen. Without a
 * receipt the outcome is unknown (never applied). A question screen is never typed into.
 */
import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AiTerminalService} from '../src/aiTerminalService';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {createWorkroomEffortSetting} from '../src/workroomEffortSetting';
import {workroomEffortChoiceView, workroomEffortCurrentLabel, type WorkroomEffortChoiceInput} from '../src/workroomEffortChoice';
import type {EffortFrame} from '../src/workroomEffortRuntime';
import {HERMES107_IDLE_FRESH, hermes107Fake, hermes107Modal, paintHermes107} from './fixtures/hermes-107-screens';
import {HERMES107_TUI_READY, HERMES107_TUI_REASONING_DONE, HERMES107_TUI_REASONING_TYPED} from './fixtures/hermes-107-tui-screens';

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

const view = (over: Partial<WorkroomEffortChoiceInput> = {}) => workroomEffortChoiceView({
  sessionId: 'session-hermes-0001', agent: 'hermes', pid: 4343, inputRevision: 0, running: true, rows: HERMES107_TUI_READY.rows, hasScreen: true,
  launchModel: {model: 'claude-opus-5-5', provider: 'anthropic'}, state: {manual: false, skipped: 'no-request'},
  restricted: false, envOverride: false, thinkingOff: false, support: {claudeSessionPicker: false, codexDefaultKeys: false}, ...over,
});

test('a Hermes whose level nobody passed and nothing shows: supported, current unknown — never a made-up level', () => {
  for (const rows of [HERMES107_TUI_READY.rows, HERMES107_IDLE_FRESH.rows]) {
    const read = view({rows});
    expect(read).toMatchObject({supported: true, currentFrom: 'unknown', model: 'claude-opus-5-5'});
    expect(read).not.toHaveProperty('current');
    expect(read).not.toHaveProperty('unsupportedReason');
    // The TUI's status row 「opus 5.5 high」 is its config default, not a receipt: it is not read as the level.
    expect(read.choices).toEqual(expect.arrayContaining(['low', 'medium', 'high']));
    expect(read.choices).not.toContain('auto');
  }
  expect(workroomEffortCurrentLabel(view())).toBe('현재 수준 모름 · Hermes 기본값');
  expect(workroomEffortCurrentLabel({current: 'high', currentFrom: 'screen'})).toBe('high');
  // What is known still wins, and the other refusals stay.
  expect(view({launchEffort: 'low'})).toMatchObject({current: 'low', currentFrom: 'launch-argument'});
  expect(view({rows: HERMES107_TUI_REASONING_DONE.rows})).toMatchObject({current: 'high', currentFrom: 'screen'});
  expect(view({running: false})).toMatchObject({supported: false, unsupportedReason: 'not-running'});
  expect(view({hasScreen: false, rows: null})).toMatchObject({supported: false, unsupportedReason: 'screen-unavailable'});
  expect(view({launchModel: {model: 'claude-haiku-5-5', provider: 'anthropic'}})).toMatchObject({supported: false, unsupportedReason: 'model-no-effort'});
  // Only Hermes: a Codex that shows no level still cannot count a change.
  expect(view({agent: 'codex', rows: ['› Ask Codex to do anything'], support: {claudeSessionPicker: false, codexDefaultKeys: true}}))
    .toMatchObject({supported: false, unsupportedReason: 'effort-not-shown'});
});

/** The real 1.0.7 TUI (no --cli): typing shows in its composer, Enter on `/reasoning <level>` prints its receipt row. */
function tuiFake(options: {receipt?: boolean} = {}) {
  let draft = '', frame: EffortFrame = HERMES107_TUI_READY;
  const commands: string[] = [], sent: string[] = [];
  const typed = (text: string): EffortFrame => {
    const rows = [...HERMES107_TUI_REASONING_TYPED.rows];
    rows[HERMES107_TUI_REASONING_TYPED.cursorRow] = ` ❯ ${text}`;
    return {...HERMES107_TUI_REASONING_TYPED, rows, cursorCol: 3 + text.length};
  };
  const write = (text: string) => {
    if (text !== '\r') { draft += text; frame = typed(draft); return; }
    const asked = /^\/reasoning (\w+)$/.exec(draft)?.[1];
    if (asked) {
      commands.push(draft);
      const rows = HERMES107_TUI_REASONING_DONE.rows.map(row => row.replace('/reasoning high', draft).replace('reasoning: high', `reasoning: ${asked}`));
      // Without its receipt: the command row only — nothing on the screen proves a level.
      frame = {...HERMES107_TUI_REASONING_DONE, rows: options.receipt === false ? rows.map(row => /reasoning:/.test(row) ? '' : row) : rows};
    } else { if (draft) sent.push(draft); frame = HERMES107_TUI_READY; }
    draft = '';
  };
  return {frame: () => frame, write, commands, sent};
}
const paintTui = (frame: EffortFrame) => '\x1b[?1049h' + paintHermes107(frame) + (frame.cursorHidden ? '\x1b[?25l' : '\x1b[?25h');

function workroom(fake: {frame(): EffortFrame; write(text: string): unknown}, paint: (frame: EffortFrame) => string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hermes-effort-unknown-'))), store = new WorkroomConversationJournal(root);
  const writes: string[] = [], launches: string[][] = [];
  const service = new AiTerminalService({submissions: () => store, effortAuto: createWorkroomEffortSetting(root), modelAuto: {get: () => false},
    resolveTarget: async () => ({cwd: root}), executable: () => '/fixture/hermes', env: {HOME: root, PATH: '/usr/bin'},
    activitySampler: false, effortRuntimeSupport: () => ({claudeSessionPicker: false, codexDefaultKeys: false}),
    spawn: (args, o: any) => {
      launches.push([...args]);
      let exit!: (n: number) => void; const exited = new Promise<number>(resolve => { exit = resolve; });
      const draw = () => o.terminal.data(null, new TextEncoder().encode(paint(fake.frame())));
      queueMicrotask(draw);
      return {pid: 700_419, exited, kill: () => exit(143),
        terminal: {write: (text: string) => { writes.push(text); fake.write(text); queueMicrotask(draw); return Buffer.byteLength(text); },
          resize() {}, close: () => exit(0)}} as any;
    }});
  cleanups.push(async () => { await service.shutdown(); store.close(); rmSync(root, {recursive: true, force: true}); });
  // Auto effort with no first request: no launch level at all, exactly as the app starts it.
  const start = async () => {
    const s = (await service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: 'fixture-project-unknown', agent: 'hermes', cols: 120, rows: 36},
      undefined, {launchModel: {model: 'claude-opus-5-5', provider: 'anthropic'}})).session!;
    expect(launches[0]).not.toContain('--reasoning');
    await Bun.sleep(40);
    return s;
  };
  return {service, writes, launches, start};
}

test('no-request launch (the real TUI): unknown level, a pick types /reasoning once and is applied only on Hermes\'s receipt', async () => {
  const hermes = tuiFake(), f = workroom(hermes, paintTui);
  const s = await f.start();
  expect(f.launches[0]).not.toContain('--cli');
  const read = await f.service.effortChoice(s.id, s.targetId);
  expect(read).toMatchObject({supported: true, currentFrom: 'unknown'});
  expect(read).not.toHaveProperty('current');
  expect(f.writes).toEqual([]);
  const request = {sessionId: s.id, targetId: s.targetId, level: 'high' as const, binding: read.binding, requestId: 'unknown-effort-switch-0001'};
  const result = await f.service.chooseEffort(request);
  // Never `held`: an unknown level is not the level picked, so the command is typed and its receipt proves it.
  expect(result).toMatchObject({outcome: 'applied', readback: 'high', readbackFrom: 'screen',
    transition: {previousEffortFrom: 'unknown', effort: 'high', verification: 'cli-screen', appliesFrom: 'next-request'}});
  expect(result.transition).not.toHaveProperty('previousEffort');
  expect(f.writes).toEqual(['/reasoning high', '\r']);
  expect(hermes.commands).toEqual(['/reasoning high']);
  expect(hermes.sent).toEqual([]);
  expect(await f.service.effortChoice(s.id, s.targetId)).toMatchObject({current: 'high', currentFrom: 'screen', chosen: 'high'});
  // The same requestId answers its first receipt again: never typed twice.
  expect(await f.service.chooseEffort(request)).toMatchObject({outcome: 'applied', readback: 'high'});
  expect(f.writes).toEqual(['/reasoning high', '\r']);
});

test('the classic composer (a session whose level is unknown) follows the same rule: typed once, receipt, readback screen', async () => {
  const hermes = hermes107Fake('high', HERMES107_IDLE_FRESH), f = workroom(hermes, paintHermes107);
  const s = await f.start();
  const read = await f.service.effortChoice(s.id, s.targetId);
  expect(read).toMatchObject({supported: true, currentFrom: 'unknown'});
  const result = await f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'medium', binding: read.binding, requestId: 'unknown-effort-classic-0001'});
  expect(result).toMatchObject({outcome: 'applied', readback: 'medium', readbackFrom: 'screen', transition: {previousEffortFrom: 'unknown', effort: 'medium'}});
  expect(f.writes).toEqual(['/reasoning medium', '\r']);
  expect(hermes.commands).toEqual(['/reasoning medium']);
  expect(await f.service.effortChoice(s.id, s.targetId)).toMatchObject({current: 'medium', currentFrom: 'screen'});
});

test('without Hermes\'s receipt the pick is never applied: outcome unknown, typed once, no further pick on that process', async () => {
  const hermes = tuiFake({receipt: false}), f = workroom(hermes, paintTui);
  const s = await f.start();
  const read = await f.service.effortChoice(s.id, s.targetId);
  const pending = f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'high', binding: read.binding, requestId: 'unknown-effort-noreceipt-0001'});
  await expect(pending).rejects.toMatchObject({code: 'OUTCOME_UNKNOWN', typed: true});
  expect(f.writes).toEqual(['/reasoning high', '\r']);
  const after = await f.service.effortChoice(s.id, s.targetId);
  expect(after).toMatchObject({supported: false, unsupportedReason: 'previous-outcome-unknown', originalRequestId: 'unknown-effort-noreceipt-0001'});
  expect(after).not.toHaveProperty('current');
  expect(after).not.toHaveProperty('chosen');
  await expect(f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'low', binding: after.binding, requestId: 'unknown-effort-noreceipt-0002'}))
    .rejects.toMatchObject({code: 'OUTCOME_UNKNOWN'});
  expect(f.writes).toEqual(['/reasoning high', '\r']);
}, 15_000);

test('a question or sign-in screen is never typed into, even though the level is unknown and a pick is offered', async () => {
  const question = hermes107Modal('?');
  const signIn: EffortFrame = {rows: [...HERMES107_TUI_READY.rows.slice(0, -4), 'Sign in to Anthropic now? (y/n) '], cursorRow: HERMES107_TUI_READY.rows.length - 4, cursorCol: 32, alternate: false};
  for (const [frame, paint] of [[question, paintHermes107], [signIn, paintHermes107]] as const) {
    const still = {frame: () => frame, write: () => {}};
    const f = workroom(still, paint);
    const s = await f.start();
    const read = await f.service.effortChoice(s.id, s.targetId);
    // The view offers the pick (it reads no composer); the runtime refuses at the screen before any key.
    expect(read).toMatchObject({supported: true, currentFrom: 'unknown'});
    await expect(f.service.chooseEffort({sessionId: s.id, targetId: s.targetId, level: 'high', binding: read.binding, requestId: `unknown-effort-question-${frame === question ? 1 : 2}000`}))
      .rejects.toMatchObject({typed: false, code: expect.stringMatching(/^(NOT_SENT|NOT_READY|UNSUPPORTED)$/)});
    expect(f.writes).toEqual([]);
  }
}, 30_000);
