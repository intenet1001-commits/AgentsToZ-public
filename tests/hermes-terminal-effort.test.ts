/**
 * Hermes typed in a terminal (the `ai-exec` shim): its classic REPL, measured in a PTY and in tmux on 2026-11-23 (Hermes
 * with OMH 2.0.4). Its status bar is redrawn by cell difference and leaves a few of its own cells — 「f」 of 「voice off」,
 * 「t」 of the folder name — on the composer row two rows below, far right of the text. It shows its reasoning level only in
 * a `/reasoning` receipt (「·  reasoning: low」), never at start. No real Hermes runs here.
 */
import {expect, test} from 'bun:test';
import {stringWidth} from 'bun';
import {ExternalCliEffort, externalCliPrompt} from '../src/externalCliEffort';
import {changeWorkroomEffort, effortComposerEmpty, hermesDraftAtCursor, type EffortFrame} from '../src/workroomEffortRuntime';
import type {WorkroomEffortMode} from '../src/workroomEffortMode';

const COLS = 150;
/** The composer row as the screen shows it: the text from column 3, and stray status cells at 34 and 149 where blank. */
function composerRow(text: string, strays = true): string {
  const cells = [...' ❯ ' + text];
  const row: string[] = [];
  for (const ch of cells) { row.push(ch); for (let i = 1; i < stringWidth(ch); i++) row.push(''); }
  while (row.length < COLS) row.push(' ');
  if (strays) { if (row[34] === ' ') row[34] = 'f'; row[149] = 't'; }
  return row.join('').slice(0, COLS + 10);
}
function frame(text: string, options: {cursorOnComposer?: boolean; strays?: boolean; receipts?: string[]; ready?: boolean; hint?: string} = {}): EffortFrame {
  const rows = Array.from({length: 42}, () => '');
  (options.receipts ?? []).forEach((receipt, i) => { rows[30 + i] = receipt; });
  rows[37] = ` ─ ${options.ready === false ? '⚕ thinking' : 'ready'} │ opus 5.5 │ 12s │ voice off │ 1 session                                                   ─ ~/forcs/work/Test`;
  rows[38] = ' ' + '─'.repeat(148);
  rows[39] = composerRow(text, options.strays ?? true);
  rows[40] = ' ' + '─'.repeat(148);
  rows[41] = ' ⚚ [OMH] v2.0.4 │ [global] ready';
  // An empty composer shows a hint with the cursor hidden and parked below (tmux cursor_flag 0, 2026-11-23).
  if (text === '' && options.hint) { rows[39] = composerRow(options.hint, options.strays ?? true); return {rows, cursorRow: 41, cursorCol: 0, alternate: true, cursorHidden: true}; }
  const onComposer = options.cursorOnComposer ?? (text !== '' && !text.startsWith('Try "'));
  return {rows, cursorRow: onComposer ? 39 : 41, cursorCol: onComposer ? 3 + stringWidth(text) : 0, alternate: true};
}

test('the composer text is what lies between the prompt and the cursor, past the stray status cells', () => {
  expect(hermesDraftAtCursor(frame('1+1은?'))).toBe('1+1은?');
  expect(externalCliPrompt(frame('1+1은?'), 'hermes')).toBe('1+1은?');
  expect(hermesDraftAtCursor(frame('/reasoning low'))).toBe('/reasoning low');
  // The cursor inside the text, or text right after it, is not a whole draft: it goes on unchanged.
  expect(hermesDraftAtCursor({...frame('fix the login bug'), cursorCol: 6})).toBeNull();
  // A draft whose end falls right before a stray cell (a thirty-column Korean request) is still read whole.
  expect(hermesDraftAtCursor(frame('오타 확인만, 수정 금지: 1+1은?'))).toBe('오타 확인만, 수정 금지: 1+1은?');
  expect(hermesDraftAtCursor(frame('x'.repeat(30)))).toBe('x'.repeat(30));
  // A word, or letters close together, right of the cursor are text, not strays.
  expect(hermesDraftAtCursor({...frame('fix the login bug'), cursorCol: 3 + 'fix the'.length})).toBeNull();
  expect(hermesDraftAtCursor({...frame('fix a b c'), cursorCol: 3 + 'fix a'.length})).toBeNull();
  // Without the classic REPL's geometry nothing is read (another screen, a dialog).
  expect(hermesDraftAtCursor({...frame('1+1은?'), alternate: false})).toBeNull();
  // Without strays it reads exactly as before.
  expect(hermesDraftAtCursor(frame('1+1은?', {strays: false}))).toBe('1+1은?');
});

test('an empty composer: blank or one of its hints, either with the stray cells; a draft never', () => {
  expect(effortComposerEmpty(frame('Try "refactor the auth module"'), 'hermes')).toBe(true);
  expect(effortComposerEmpty(frame('Try "write a test for…"'), 'hermes')).toBe(true);
  expect(effortComposerEmpty(frame('', {cursorOnComposer: false}), 'hermes')).toBe(true);
  expect(effortComposerEmpty(frame('', {cursorOnComposer: true}), 'hermes')).toBe(true);
  expect(effortComposerEmpty(frame('1+1은?'), 'hermes')).toBe(false);
  // A draft that happens to start with a hint's words, cursor elsewhere, is not empty.
  expect(effortComposerEmpty(frame('Try "refactor the auth module" and then the tests', {cursorOnComposer: false}), 'hermes')).toBe(false);
});

/** A fake classic Hermes REPL: unknown level until its `/reasoning` receipt. */
function fakeHermes(text: string) {
  let draft = text, level: string | undefined, mode: WorkroomEffortMode = 'auto';
  const writes: string[] = [], notices: string[] = [], sent: {text: string; level?: string}[] = [], receipts: string[] = [];
  const read = async () => frame(draft, {cursorOnComposer: true, receipts});
  const host = new ExternalCliEffort({agent: 'hermes', claudeSessionPicker: false, codexDefaultKeys: false,
    mode: () => mode, active: () => true, idle: () => true, allowed: () => true, read, sleep: async () => {}, notice: m => notices.push(m),
    write: data => {
      writes.push(data);
      if (data === '\x15') draft = '';
      else if (data === '\r') {
        const command = /^\/reasoning (\w+)$/.exec(draft);
        if (command) { level = command[1]; receipts.push(` ·  /reasoning ${level}`, ` ·  reasoning: ${level}`); }
        else sent.push({text: draft, ...(level ? {level} : {})});
        draft = '';
      } else draft += data;
    },
    paste: async value => { writes.push('paste:' + value); draft = value; },
  });
  return {host, writes, notices, sent, set mode(value: WorkroomEffortMode) { mode = value; }};
}

test('an unknown Hermes level is set once with /reasoning, proven by its receipt, before the request goes', async () => {
  const f = fakeHermes('오타 확인만, 수정 금지: 1+1은?');
  await f.host.enter();
  expect(f.writes).toEqual(['\x15', '/reasoning low', '\r', 'paste:오타 확인만, 수정 금지: 1+1은?', '\r']);
  expect(f.sent).toEqual([{text: '오타 확인만, 수정 금지: 1+1은?', level: 'low'}]);
  // Known now: the same tier goes straight on, another one moves it.
  await f.host.enter();
  const g = fakeHermes('README 오타 수정');
  await g.host.enter(); g.writes.length = 0;
  expect(g.sent).toHaveLength(1);
});

test('recommend mode only says the level when Hermes has not shown one', async () => {
  const f = fakeHermes('README 오타 수정');
  f.mode = 'recommend';
  await f.host.enter();
  expect(f.writes).toEqual(['\r']);
  expect(f.notices).toEqual(['권장 에포트: low']);
});

test('the Workroom change reads its own command past the stray cells and waits for the receipt', async () => {
  let draft = '', level: string | undefined;
  const writes: string[] = [], receipts: string[] = [];
  const outcome = await changeWorkroomEffort({agent: 'hermes', level: 'high', read: async () => frame(draft, {cursorOnComposer: draft !== '', receipts}),
    write: data => { writes.push(data); if (data === '\r') { level = draft.split(' ')[1]; receipts.push(` ·  reasoning: ${level}`); draft = ''; } else draft += data; },
    active: () => true, idle: () => true, claudeSessionPicker: false, codexDefaultKeys: false, sleep: async () => {}});
  expect(outcome).toBe('applied');
  expect(writes).toEqual(['/reasoning high', '\r']);
  expect(level).toBe('high');
});

test('a hint on no list is read by the hidden cursor; the same words as a draft keep the cursor and are not empty', async () => {
  expect(effortComposerEmpty(frame('', {hint: 'Turn these notes into a to-do list'}), 'hermes')).toBe(true);
  expect(effortComposerEmpty(frame('', {hint: 'Summarize this PR for me', strays: false}), 'hermes')).toBe(true);
  // A person's draft: cursor shown on the composer row, after the text.
  expect(effortComposerEmpty(frame('Turn these notes into a to-do list'), 'hermes')).toBe(false);
  // Unknown text with the cursor elsewhere but not hidden is not proven empty.
  expect(effortComposerEmpty({...frame('', {hint: 'Turn these notes into a to-do list'}), cursorHidden: undefined}, 'hermes')).toBe(false);
  // Two phrases are not one hint.
  expect(effortComposerEmpty(frame('', {hint: 'fix it  then deploy', strays: false}), 'hermes')).toBe(false);
});

test('the Workroom change goes ahead over a rotating hint', async () => {
  let draft = '', level: string | undefined;
  const writes: string[] = [], receipts: string[] = [];
  const read = async () => draft === '' ? frame('', {hint: 'Turn these notes into a to-do list', receipts}) : frame(draft, {cursorOnComposer: true, receipts});
  const outcome = await changeWorkroomEffort({agent: 'hermes', level: 'high', read,
    write: data => { writes.push(data); if (data === '\r') { level = draft.split(' ')[1]; receipts.push(` ·  reasoning: ${level}`); draft = ''; } else draft += data; },
    active: () => true, idle: () => true, claudeSessionPicker: false, codexDefaultKeys: false, sleep: async () => {}});
  expect(outcome).toBe('applied');
  expect(writes).toEqual(['/reasoning high', '\r']);
});
