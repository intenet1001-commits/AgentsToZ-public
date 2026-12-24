/**
 * Every Hermes screen reader against the real Hermes 1.0.7 classic CLI (`--cli`), whose status line sits BELOW the composer
 * (tests/fixtures/hermes-107-screens.ts, real PTY frames). Before 2026-12-21 these readers knew only 0.20.5's bar two rows
 * ABOVE the composer: on 1.0.7 the composer never read as empty, idle, busy or parked, so 「에포트 자동」 (Workrooms and
 * Teams), a model switch and the automatic /compress all waited out their budgets and gave up. The 0.20.5 behaviour is
 * kept by the older tests (tests/external-cli-multiline-effort.test.ts, tests/external-hermes-compaction.test.ts, …).
 */
import {expect, test} from 'bun:test';
import {changeWorkroomEffort, effortComposerEmpty, hermesClassicBusy, workroomSettingsIdle, hermesClassicComposerVisible, hermesClassicStash, hermesFirstRequestReady,
  type EffortFrame} from '../src/workroomEffortRuntime';
import {cliInfoFromScreen, hermesStatusFromScreen} from '../src/workroomCliCommands';
import {workroomTurnStillRunning} from '../src/workroomEffortTurnEnd';
import {submitBoundHermesCompaction} from '../src/externalHermesCompaction';
import {externalCliPrompt, externalHermesBusyDraft, externalHermesClassicDraft} from '../src/externalCliEffort';
import * as S from './fixtures/hermes-107-screens';

const idle: [string, EffortFrame][] = [['fresh hint', S.HERMES107_IDLE_FRESH], ['cleared', S.HERMES107_CLEARED],
  ['after /reasoning', S.HERMES107_REASONING_DONE], ['after /status', S.HERMES107_STATUS], ['titled rule after a turn', S.HERMES107_IDLE_AFTER_TURN],
  ['after /model', S.HERMES107_MODEL_DONE], ['after /model --reasoning', S.HERMES107_MODEL_ATOMIC_DONE], ['after /compress', S.HERMES107_COMPRESS_DONE],
  ['suggested next prompt', S.HERMES107_SUGGESTION]];
const typed: [string, EffortFrame][] = [['a draft', S.HERMES107_TYPED], ['/reasoning low', S.HERMES107_REASONING_TYPED],
  ['/model …', S.HERMES107_MODEL_TYPED], ['/compress with its completion row', S.HERMES107_COMPRESS_TYPED],
  ['/status ', S.HERMES107_STATUS_CMD_TYPED], ['/compress ', S.HERMES107_COMPRESS_CMD_TYPED]];
const busy: [string, EffortFrame][] = [['busy placeholder', S.HERMES107_BUSY], ['busy, a draft parked', S.HERMES107_BUSY_STASH]];
const busyTyped: [string, EffortFrame][] = [['typed during a turn', S.HERMES107_BUSY_TYPED], ['given back during a turn', S.HERMES107_BUSY_RESTORED]];
const modal = [...(['⚠', '?', '🔐', '🔑', '⚙'] as const).map(glyph => [glyph, S.hermes107Modal(glyph)] as [string, EffortFrame]),
  ['/compress running', S.hermes107Compressing()] as [string, EffortFrame]];

test('an idle Hermes 1.0 composer is empty and ready — with a rotating hint, a receipt above it, or the session title on its rule', () => {
  for (const [name, frame] of idle) {
    expect([name, effortComposerEmpty(frame, 'hermes')]).toEqual([name, true]);
    expect([name, hermesFirstRequestReady(frame)]).toEqual([name, true]);
    expect([name, hermesClassicComposerVisible(frame)]).toEqual([name, true]);
    expect([name, hermesClassicBusy(frame)]).toEqual([name, false]);
    expect([name, workroomTurnStillRunning('hermes', frame.rows)]).toEqual([name, false]);
  }
});

test('a Hermes 1.0 draft is never empty, and is read whole', () => {
  for (const [name, frame] of typed) {
    expect([name, effortComposerEmpty(frame, 'hermes')]).toEqual([name, false]);
    expect([name, hermesFirstRequestReady(frame)]).toEqual([name, false]);
  }
  expect(externalCliPrompt(S.HERMES107_TYPED, 'hermes')).toBe('hello there');
  expect(externalHermesClassicDraft(twoRows(S.HERMES107_TYPED))).toMatchObject({text: 'hello there\nand a second row', parked: false});
});

/** The real one-row draft with a second row typed after it (Alt+Enter: unindented, at column 0, as 0.20.5 and 1.0 draw it). */
function twoRows(frame: EffortFrame): EffortFrame {
  const rows = [...frame.rows];
  rows.splice(frame.cursorRow + 1, 0, 'and a second row');
  return {...frame, rows, cursorRow: frame.cursorRow + 1, cursorCol: 'and a second row'.length};
}

test('a running Hermes 1.0 turn (`☤ ❯` and its busy placeholder) is busy, never empty, idle or ready', () => {
  for (const [name, frame] of busy) {
    expect([name, hermesClassicBusy(frame)]).toEqual([name, true]);
    expect([name, effortComposerEmpty(frame, 'hermes')]).toEqual([name, false]);
    expect([name, hermesFirstRequestReady(frame)]).toEqual([name, false]);
    expect([name, hermesClassicComposerVisible(frame)]).toEqual([name, false]);
    expect([name, hermesClassicStash(frame)]).toEqual([name, null]);
    expect([name, workroomTurnStillRunning('hermes', frame.rows)]).toEqual([name, true]);
  }
  // What a person typed meanwhile is read for the judgement only; the busy placeholder is no draft.
  expect(externalHermesBusyDraft(S.HERMES107_BUSY_TYPED)).toBe('later draft');
  expect(externalHermesBusyDraft(S.HERMES107_BUSY)).toBeNull();
  expect(externalHermesBusyDraft(S.HERMES107_TYPED)).toBeNull();
  expect(externalHermesClassicDraft(twoRows(S.HERMES107_BUSY_TYPED))).toBeNull();
  for (const [name, frame] of busyTyped) {
    // A person's words in the composer during a turn: not Hermes's empty busy composer, but still a running turn.
    expect([name, hermesClassicBusy(frame)]).toEqual([name, false]);
    expect([name, effortComposerEmpty(frame, 'hermes')]).toEqual([name, false]);
    expect([name, workroomTurnStillRunning('hermes', frame.rows)]).toEqual([name, true]);
  }
});

test('Hermes 1.0 parked drafts: one gives back, several open a list — also as the screen draws them after Ctrl+S', () => {
  expect(hermesClassicStash(S.HERMES107_STASH_ONE)).toBe('one');
  expect(hermesClassicStash(S.HERMES107_STASH_MANY)).toBe('many');
  expect(hermesClassicStash(S.HERMES107_STASH_BROWSE_CLOSED)).toBe('many');
  for (const frame of [S.HERMES107_STASH_ONE, S.HERMES107_STASH_MANY, S.HERMES107_STASH_BROWSE_CLOSED])
    expect(effortComposerEmpty(frame, 'hermes')).toBe(true);
  for (const [, frame] of [...idle, ...typed, ...busy]) expect(hermesClassicStash(frame)).toBeNull();
  // The footer's 「📌 n」 says a draft is parked under a person's new one.
  const parked = twoRows(S.HERMES107_TYPED);
  parked.rows[parked.rows.length - 1] = parked.rows.at(-1)!.replace('⚠ YOLO', '⚠ YOLO · 📌 1');
  const draft = externalHermesClassicDraft(parked)!;
  expect(draft).toMatchObject({text: 'hello there\nand a second row', parked: true});
  expect(draft.stable(parked)).toBe(true);
  // The level and model are read from the rows around the draft — the footer included — never from the draft's own words.
  expect(draft.above(parked).at(-1)).toContain('☤ claude-opus-5-5 · ctx --');
  expect(draft.above(parked).join('\n')).not.toContain('hello there');
});

test('an approval, a question, a password, a secret, a connection prompt or a running command is never an idle or empty Hermes composer', () => {
  for (const [name, frame] of modal) {
    expect([name, effortComposerEmpty(frame, 'hermes')]).toEqual([name, false]);
    expect([name, hermesFirstRequestReady(frame)]).toEqual([name, false]);
    expect([name, hermesClassicComposerVisible(frame)]).toEqual([name, false]);
    expect([name, hermesClassicBusy(frame)]).toEqual([name, false]);
    expect(hermesClassicStash(frame)).toBeNull();
  }
});

test('the model and level Hermes 1.0 shows: its footer, its /reasoning and /model receipts, its /status block', () => {
  expect(cliInfoFromScreen('hermes', S.HERMES107_IDLE_FRESH.rows).model).toBe('claude-opus-5-5');
  expect(cliInfoFromScreen('hermes', S.HERMES107_IDLE_AFTER_TURN.rows).model).toBe('claude-opus-5-5');
  expect(cliInfoFromScreen('hermes', S.HERMES107_BUSY.rows).model).toBe('claude-opus-5-5');
  expect(cliInfoFromScreen('hermes', S.HERMES107_REASONING_DONE.rows)).toMatchObject({model: 'claude-opus-5-5', effort: 'low'});
  // The footer names the model the session runs now, above any older /status block.
  expect(cliInfoFromScreen('hermes', S.HERMES107_MODEL_DONE.rows).model).toBe('claude-sonnet-5-5');
  expect(cliInfoFromScreen('hermes', S.HERMES107_MODEL_ATOMIC_DONE.rows)).toMatchObject({model: 'claude-opus-5-5', effort: 'high'});
  expect(hermesStatusFromScreen(S.HERMES107_STATUS_AFTER_MODEL.rows)).toMatchObject({model: 'claude-sonnet-5-5', provider: 'anthropic', effort: 'low'});
  // The busy prompt 「☤ ❯」 is not a model.
  expect(cliInfoFromScreen('hermes', ['☤ ❯ type to redirect this turn · Tab queues it for after']).model).toBeUndefined();
});

test('Hermes 1.0\'s own idle composer proves it idle — its next-prompt suggestion repaint must not hold an effort change', async () => {
  // Real run 2026-12-21 (realcheck8): ~2 s after a turn ends Hermes 1.0 swaps its hint for a suggested next prompt
  // (「❯ Give a short code example …  Tab」), so raw PTY quiet — the activity tracker's idle — came 5–6 s after the turn,
  // past a person's 4 s ready wait: 「에포트 자동」 never lowered the level after a turn. The screen says idle itself: a bare
  // `❯ `, no running turn on its rule, an empty composer, the footer below.
  const control = (frame: EffortFrame) => ({agent: 'hermes' as const, level: 'low' as const, read: async () => frame, write: async () => {}, active: () => true, idle: () => false,
    claudeSessionPicker: false, codexDefaultKeys: false});
  for (const [name, frame] of idle) expect([name, workroomSettingsIdle(control(frame), frame)]).toEqual([name, true]);
  for (const [name, frame] of [...busy, ...busyTyped, ...modal]) expect([name, workroomSettingsIdle(control(frame), frame)]).toEqual([name, false]);
  const fake = S.hermes107Fake('high');
  const t0 = Date.now();
  const outcome = await changeWorkroomEffort({agent: 'hermes', level: 'low', current: 'high', claudeSessionPicker: false, codexDefaultKeys: false, read: async () => fake.frame(),
    write: async data => { fake.write(data); }, active: () => true, idle: () => false, timeoutMs: 1500, sleep: ms => Bun.sleep(Math.min(ms, 20))});
  expect(outcome).toBe('applied');
  expect(fake.commands).toEqual(['/reasoning low']);
  expect(Date.now() - t0).toBeLessThan(1500);
});

test('the bound Compress reads Hermes 1.0\'s /status block and enters /status and /compress in its classic composer', async () => {
  // Real frames: the typed commands (with Hermes 1.0's completion rows under the composer) and the /status block after a turn,
  // its context raised to 90 % so Compress is due.
  const status = {...S.HERMES107_STATUS_AFTER_MODEL, rows: S.HERMES107_STATUS_AFTER_MODEL.rows.map(row =>
    row.startsWith('Context:') ? 'Context: 10% left · 900,000 / 1,000,000 tokens used' : row)};
  expect(S.HERMES107_STATUS_CMD_TYPED.cursorCol).toBe(10);
  let screen: EffortFrame = S.HERMES107_IDLE_AFTER_TURN;
  const writes: string[] = [];
  const result = await submitBoundHermesCompaction({sessionId: 'local-fixture-session', read: async () => screen, active: () => true,
    pause: () => Bun.sleep(1), write: data => {
      writes.push(data);
      if (data === '/status ') screen = S.HERMES107_STATUS_CMD_TYPED;
      else if (data === '/compress ') screen = S.HERMES107_COMPRESS_CMD_TYPED;
      else if (data === '\r') screen = writes.at(-2) === '/status ' ? status : S.HERMES107_COMPRESS_DONE;
      return data.length;
    }});
  expect(result).toBe('written');
  expect(writes).toEqual(['/status ', '\r', '/compress ', '\r']);
});
