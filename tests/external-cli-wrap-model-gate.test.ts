/**
 * Two real-device failures of 「에포트 자동」 for terminal CLIs (owner's matrix on the installed build, 2026-12-13), each
 * reproduced on the real CLI in an isolated tmux before the fix and passed after it:
 * - F1, Hermes OMH 0.22.2 TUI (and agy 1.5.27): a one-line request the composer word-wrapped over two rows was taken for
 *   a request over several lines and sent unchanged (「여러 줄 요청은 바꿀 수 없어」). Fixtures: the host's own screen at
 *   that Enter (`tests/fixtures/cli-effort-wrap-20261213/`).
 * - F2, Claude 2.1.346 with 「모델 자동」 on: a low request changed the effort high → low but left Opus 5.5, with no word.
 *   The model step waited for a second of PTY silence with 1.2 s to find it; a repaint by Claude in that window (live:
 *   a terminal resize 0.4 s after Enter) skipped the model silently. The fake Claude below is the 2.1.333 capture of
 *   tests/workroom-model-auto.test.ts with 2.1.346's banner and footer (150 columns, as measured).
 * No real CLI runs here.
 */
import {expect, test} from 'bun:test';
import {stringWidth} from 'bun';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {AiTerminalScreen} from '../src/aiTerminalScreen';
import {ExternalCliEffort, ExternalCliTypedText, claudeModelReady, externalCliPrompt, externalMultilineDraft, externalSoftWrappedDraft} from '../src/externalCliEffort';
import type {EffortFrame} from '../src/workroomEffortRuntime';

const fixture = (name: string): EffortFrame => {
  const {rows, cursorRow, cursorCol, alternate} = JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/cli-effort-wrap-20261213', name), 'utf8'));
  return {rows, cursorRow, cursorCol, alternate};
};
const HERMES = fixture('hermes-tui-wrapped.json');
const HERMES_TEXT = 'Think carefully: why can two threads that lock mutex A then B, and B then A, deadlock in practice, and what is the standard fix? Answer in exactly two sentences.';
const AGY = fixture('agy-wrapped.json');
const AGY_TEXT = 'Write a short friendly two-sentence note to a coworker saying the team lunch on Friday moved from noon to one o clock, and please ask them to tell the others on the team too.';

test('F1 real screens: a wrapped one-line request is read whole only with what the person typed', () => {
  // Before: neither the one-line reader nor anything else gave the text back — the several-rows reader joined the rows
  // with a line break, which is not what was typed, so it was only judged and the request went out unchanged.
  for (const [frame, agent, text] of [[HERMES, 'hermes', HERMES_TEXT], [AGY, 'agy', AGY_TEXT]] as const) {
    expect(externalCliPrompt(frame, agent)).toBeNull();
    expect(externalMultilineDraft(frame, agent)).not.toBe(text);
    expect(externalSoftWrappedDraft(frame, agent, text)).toBe(text);
    // Nothing known about the input: the safe side.
    expect(externalSoftWrappedDraft(frame, agent, null)).toBeNull();
    // What was typed is not what the rows are (a word more, a blank more, one character off): the safe side.
    expect(externalSoftWrappedDraft(frame, agent, text + ' Thanks')).toBeNull();
    expect(externalSoftWrappedDraft(frame, agent, text.replace(' two', '  two'))).toBeNull();
    expect(externalSoftWrappedDraft(frame, agent, text.replace('a', 'A'))).toBeNull();
    // Another CLI's composer, or the cursor not after the end.
    expect(externalSoftWrappedDraft(frame, agent === 'agy' ? 'hermes' : 'agy', text)).toBeNull();
    expect(externalSoftWrappedDraft({...frame, cursorCol: frame.cursorCol - 1}, agent, text)).toBeNull();
  }
});

test('F1: a row break where the next word would have fitted is a line break, never read as a wrap', () => {
  // The same Hermes composer holding 「Answer in」 / 「exactly two sentences.」 after a line break typed with Alt+Enter
  // looks the same only when 「exactly」 would not fit; here the first row is short, so the break cannot be a wrap.
  const rows = [...HERMES.rows];
  rows[2] = ' ❯ Think carefully: why?';
  const frame = {...HERMES, rows};
  expect(externalSoftWrappedDraft(frame, 'hermes', 'Think carefully: why? exactly two sentences.')).toBeNull();
  // A word broken inside only where the row was full: 144 cells of text at 150 columns (measured with unbroken letters).
  const full = 'a'.repeat(144), rest = 'a'.repeat(16);
  const hard = [...HERMES.rows];
  hard[2] = ' ❯ ' + full; hard[3] = '   ' + rest;
  expect(externalSoftWrappedDraft({...HERMES, rows: hard, cursorCol: 3 + 16}, 'hermes', full + rest)).toBe(full + rest);
  hard[2] = ' ❯ ' + full.slice(1);
  expect(externalSoftWrappedDraft({...HERMES, rows: hard, cursorCol: 3 + 16}, 'hermes', full.slice(1) + rest)).toBeNull();
});

test('F1: the host keeps only plain typing; any key that can break a line, recall or move makes it unknown', () => {
  const typed = new ExternalCliTypedText();
  typed.input('abc');
  expect(typed.text).toBeNull(); // not seen empty yet
  typed.empty();
  typed.input('Think'); typed.input(' carefully'); typed.input('x\x7f'); typed.input('\x1b[200~ — 안녕\x1b[201~');
  expect(typed.text).toBe('Think carefully — 안녕');
  for (const key of ['\x1b\r', '\n', '\x1b[13;2u', '\x1b[A', '\t', '\x15', '\x1b', '\x1b[200~one\ntwo\x1b[201~']) {
    typed.empty(); typed.input('ok'); typed.input(key);
    expect(typed.text).toBeNull();
    typed.input('more');
    expect(typed.text).toBeNull(); // stays unknown until the composer is seen empty again
  }
  typed.empty(); typed.input('ok'); typed.unknown();
  expect(typed.text).toBeNull();
});

/** Hermes's TUI drawn from the real fixture: the draft word-wrapped at 144 cells, `/reasoning` and its receipt. */
function hermesTui(typed: () => string | null) {
  let draft = HERMES_TEXT, level = 'medium';
  const writes: string[] = [], notices: string[] = [], statuses: string[] = [], sent: string[] = [];
  const wrap = (text: string) => {
    const out: string[] = [];
    let row = '';
    for (const word of text.split(' ')) {
      if (row && stringWidth(row) + 1 + stringWidth(word) > 144) {out.push(row); row = word;}
      else row = row ? row + ' ' + word : word;
    }
    return [...out, row];
  };
  const read = async (): Promise<EffortFrame> => {
    const lines = wrap(draft);
    const receipt = level === 'medium' ? [] : [` ·  /reasoning ${level}`, '', ` ·  reasoning: ${level}`, ''];
    const rows = [...receipt, HERMES.rows[0]!, HERMES.rows[1]!, ...lines.map((line, i) => (i ? '   ' : ' ❯ ') + line), HERMES.rows[1]!, HERMES.rows.at(-1)!];
    return {rows, cursorRow: receipt.length + 2 + lines.length - 1, cursorCol: 3 + stringWidth(lines.at(-1)!), alternate: true};
  };
  const host = new ExternalCliEffort({agent: 'hermes', claudeSessionPicker: false, codexDefaultKeys: false,
    mode: () => 'auto', active: () => true, idle: () => true, allowed: () => true, sleep: async () => {}, read, typed,
    hermesModelId: label => label === 'opus 5.5' ? 'claude-opus-5-5' : null,
    notice: m => notices.push(m), status: m => statuses.push(m),
    write: data => {
      writes.push(data);
      if (data === '\x15') draft = '';
      else if (data === '\r') {
        const asked = /^\/reasoning (\w+)$/.exec(draft)?.[1];
        if (asked) level = asked; else sent.push(draft);
        draft = '';
      } else draft += data;
    },
    paste: async value => {writes.push('paste:' + value); draft = value;},
  });
  // The session is at medium (its receipt after an earlier request, as in the live run).
  host.observe({rows: [' ·  reasoning: medium']});
  return {host, writes, notices, statuses, sent};
}

test('F1 Hermes TUI: the wrapped request is changed like a short one and goes out byte for byte', async () => {
  const f = hermesTui(() => HERMES_TEXT);
  await f.host.enter();
  expect(f.writes).toEqual(['\x15', '/reasoning high', '\r', 'paste:' + HERMES_TEXT, '\r']);
  expect(f.sent).toEqual([HERMES_TEXT]);
  expect(f.notices).toEqual(['에포트 자동 조절 · claude-opus-5-5 · medium → high · 이 세션에 적용됨']);
});

test('F1 Hermes TUI: without proof of the typing it stays on the safe side, as before', async () => {
  const f = hermesTui(() => null);
  await f.host.enter();
  expect(f.writes).toEqual(['\r']);
  expect(f.sent).toEqual([HERMES_TEXT]);
  expect(f.statuses).toEqual(['에포트 자동 · 여러 줄 요청은 바꿀 수 없어 medium 그대로 보냈습니다 (요청 판정 high)']);
});

const COLS = 150, RULE = '─'.repeat(COLS);
const HEAD = [' ▐▛███▛█   Claude Code v2.1.346', '▝▜██████▀  Opus 5.5 with high effort · Claude Ultra', ' ▝▝   ▝▝   ~/realtest/clifix/proj', '',
  '⚠ Agent descriptions are over the 15.0k-token limit (~19.4k tokens) · ask Claude to trim agent descriptions in .claude/agents/', ''];
const FOOTER = '  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents';

/** Claude 2.1.346 as measured at 150 columns; its picker as captured on 2.1.333 (tests/workroom-model-auto.test.ts). */
function claude(options: {quiet: boolean; sonnetRow?: boolean; mark?: boolean}) {
  // Without the level mark the banner's 「with high effort」 is not drawn either (a session whose banner scrolled away).
  const head = options.mark === false ? HEAD.map(row => row.replace(' with high effort', '')) : HEAD;
  const screen = new AiTerminalScreen(COLS, 40), levels = ['low', 'medium', 'high', 'xhigh', 'max'];
  let level = 'high', model = 'Opus 5.5', draft = '', view: 'rest' | 'slider' | 'picker' = 'rest', index = 1, seq = 0;
  const transcript: string[] = [], writes: string[] = [], sent: {draft: string; model: string; level: string}[] = [];
  const rowsCount = options.sonnetRow === false ? 1 : 2;
  const render = () => {
    if (view === 'slider') {
      const at = levels.indexOf(level) * 9, track = '─'.repeat(at) + '▲' + '─'.repeat(41 - at);
      const rows = [...head, '❯ /effort', '', RULE, '  Effort', '', '                   Faster                             Smarter',
        `                   ${track}      Ultracode  off`, '                   low     medium     high     xhigh      max      Tab to toggle', '', '',
        '  ←/→ to adjust · s to use this session only · Enter to save · Esc to cancel'];
      screen.write(`\x1b[H\x1b[2J${rows.join('\r\n')}\x1b[${rows.length};1H`, ++seq); return;
    }
    if (view === 'picker') {
      const rows = ['  Select model', '    1. Default (recommended)  Opus 5.5 · Common default',
        `  ${index === 1 ? '❯' : ' '} 2. Opus ${model === 'Opus 5.5' ? '✔ ' : ''} Opus 5.5 · Large tasks`,
        ...(rowsCount === 2 ? [`  ${index === 2 ? '❯' : ' '} 3. Sonnet ${model === 'Sonnet 5.5' ? '✔ ' : ''} Sonnet 5.5 · Routine tasks`] : []),
        `  ◐ ${level} effort (default) ←/→ to adjust`, '  s to use this session only · Enter to save · Esc to cancel'];
      screen.write(`\x1b[H\x1b[2J${rows.join('\r\n')}`, ++seq); return;
    }
    const composer = draft ? '❯ ' + draft : '❯ \x1b[2mTry "fix lint errors"\x1b[0m';
    let footer = '  proj[master]';
    if (options.mark !== false && !draft) {const text = `${level === 'low' ? '○' : '●'} ${level} · /effort`; footer = footer.padEnd(COLS - 2 - stringWidth(text)) + text;}
    const body = [...head, ...transcript.slice(-8), RULE];
    const rows = [...body, composer, RULE, footer, FOOTER];
    screen.write(`\x1b[H\x1b[2J${rows.join('\r\n')}\x1b[${body.length + 1};${(draft ? stringWidth(composer) : 2) + 1}H`, ++seq);
  };
  const input = (data: string) => {
    writes.push(data);
    if (view === 'slider') {
      if (data === '\x1b[D') level = levels[Math.max(0, levels.indexOf(level) - 1)]!;
      else if (data === '\x1b[C') level = levels[Math.min(4, levels.indexOf(level) + 1)]!;
      else if (data === 's') {view = 'rest'; transcript.push('❯ /effort', `  ⎿  Set effort level to ${level} (this session only): Quick, straightforward implementation with minimal overhead`, '');}
    } else if (view === 'picker') {
      if (data === '\x1b[B') index = Math.min(rowsCount, index + 1);
      else if (data === '\x1b[A') index = Math.max(0, index - 1);
      else if (data === '\x1b[D') level = levels[Math.max(0, levels.indexOf(level) - 1)]!;
      else if (data === '\x1b[C') level = levels[Math.min(4, levels.indexOf(level) + 1)]!;
      else if (data === '\x1b') view = 'rest';
      else if (data === 's') {model = index === 2 ? 'Sonnet 5.5' : 'Opus 5.5'; view = 'rest'; transcript.push('❯ /model', `  ⎿  Set model to ${model} for this session only with ${level} effort`, '');}
    } else if (data === '\x15') draft = '';
    else if (data === '/effort\r') {view = 'slider'; draft = '';}
    else if (data === '\r') {if (draft === '/model') {view = 'picker'; draft = ''; index = 1;} else {sent.push({draft, model, level}); transcript.push('❯ ' + draft, ''); draft = '';}}
    else draft += data;
    render();
  };
  const notices: string[] = [], statuses: string[] = [];
  const host = new ExternalCliEffort({agent: 'claude', claudeSessionPicker: true, codexDefaultKeys: false, mode: () => 'auto', modelAuto: () => true,
    allowed: () => true, active: () => true,
    // The host's rule: a second of PTY silence. `quiet: false` is Claude repainting through the whole wait.
    idle: () => options.quiet, write: input, sleep: async () => {},
    notice: m => notices.push(m), status: m => statuses.push(m), read: () => screen.plainRows(), paste: async text => {input(text);}});
  render();
  return {screen, host, writes, sent, notices, statuses, type: (text: string) => {draft = text; render();}};
}

test('F2: Claude repainting while the model step waits — the session-only Sonnet pick still happens, then the request once', async () => {
  // Before: `/model` waited for a second of PTY silence that never came; only the effort moved and nothing said so.
  const c = claude({quiet: false});
  try {
    c.host.observe(await c.screen.plainRows());
    c.type('이 문장 영어로 번역해줘: 안녕하세요'); await c.host.enter();
    expect(c.writes.slice(0, 3)).toEqual(['\x15', '/model', '\r']);
    expect(c.writes.some(w => /^\/(effort|model)\s+\S/.test(w))).toBe(false);
    expect(c.sent).toEqual([{draft: '이 문장 영어로 번역해줘: 안녕하세요', model: 'Sonnet 5.5', level: 'low'}]);
    expect(c.notices).toEqual(['모델·에포트 자동 조절 · Opus 5.5 / high → Sonnet 5.5 / low · 이 세션의 다음 요청부터']);
  } finally {c.screen.dispose();}
});

test('F2: the picker offers no Sonnet row — the effort changes and the one notice says the model was left, and why', async () => {
  const c = claude({quiet: true, sonnetRow: false});
  try {
    c.host.observe(await c.screen.plainRows());
    c.type('이 문장 영어로 번역해줘: 안녕하세요'); await c.host.enter();
    expect(c.writes.includes('s')).toBe(true); // the effort slider's session-only key, never Enter
    expect(c.sent).toEqual([{draft: '이 문장 영어로 번역해줘: 안녕하세요', model: 'Opus 5.5', level: 'low'}]);
    expect(c.notices).toEqual(['에포트 자동 조절 · Opus 5.5 · high → low · 이 세션에 적용됨 · 모델은 Opus 5.5 그대로 (Sonnet 5.5 전환 안 됨: Claude의 /model 선택창에서 이 세션 전용으로 고르지 못함)']);
  } finally {c.screen.dispose();}
});

test('F2: Claude never shows a screen ready for `/model` — no `/model` is typed, and the notice says so', async () => {
  const c = claude({quiet: true, mark: false});
  try {
    // The level is known from this session's own receipt, kept from an earlier look.
    c.host.observe({rows: ['  ⎿  Set effort level to high (this session only): Comprehensive implementation']});
    c.host.observe(await c.screen.plainRows());
    c.type('이 문장 영어로 번역해줘: 안녕하세요'); await c.host.enter();
    expect(c.writes.includes('/model')).toBe(false);
    expect(c.sent.map(s => s.model)).toEqual(['Opus 5.5']);
    expect([...c.notices, ...c.statuses].join('\n')).toContain('모델은 Opus 5.5 그대로 (Sonnet 5.5 전환 안 됨: Claude 화면이 준비되지 않음)');
  } finally {c.screen.dispose();}
});

test('F2: ready for `/model` is Claude\'s own screen — empty composer, no turn running, the level mark drawn', async () => {
  const c = claude({quiet: false});
  try {
    expect(claudeModelReady(await c.screen.plainRows())).toBe(true);
    c.type('번역해줘'); expect(claudeModelReady(await c.screen.plainRows())).toBe(false);
  } finally {c.screen.dispose();}
  const d = claude({quiet: true, mark: false});
  try {expect(claudeModelReady(await d.screen.plainRows())).toBe(false);} finally {d.screen.dispose();}
});
