/**
 * Hermes's TUI status bar (OH-MY-HERMES 2.0.4 over Hermes 0.22.2), from real panes captured in an isolated tmux on
 * 2026-12-01 (`tests/fixtures/hermes-omh-tui/`, 120×36, local paths replaced): 「─ ready │ opus 5.5 high │ …」.
 * `after-reasoning-low.txt` is the same session after 「/reasoning low」: the receipt says low, the bar still says high.
 * No real Hermes runs here.
 */
import {expect, test} from 'bun:test';
import {stringWidth} from 'bun';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ExternalCliEffort} from '../src/externalCliEffort';
import {hermesModelIdFromStatusLabel, hermesModelStatusLabel} from '../src/hermesEffortModel';
import {cliInfoFromScreen, hermesStatusBar} from '../src/workroomCliCommands';
import type {EffortFrame} from '../src/workroomEffortRuntime';

const fixture = (name: string) => require('node:fs').readFileSync(join(import.meta.dir, 'fixtures/hermes-omh-tui', name), 'utf8')
  .replace(/\n$/, '').split('\n') as string[];
const START = fixture('start.txt');
const AFTER_LOW = fixture('after-reasoning-low.txt');

test('the bar gives the display label and the level; the receipt still wins for the general reader', () => {
  expect(hermesStatusBar(START)).toEqual({label: 'opus 5.5', effort: 'high'});
  expect(hermesStatusBar(AFTER_LOW)).toEqual({label: 'opus 5.5', effort: 'high'});
  // The stale bar is not a level for the Workroom or the footer: only the receipt is.
  expect(cliInfoFromScreen('hermes', START).effort).toBeUndefined();
  expect(cliInfoFromScreen('hermes', AFTER_LOW).effort).toBe('low');
});

test('medium and an unset level are left out of the bar; busy, truncated and look-alike rows are not read', () => {
  const bar = (row: string) => hermesStatusBar([row, ' ' + '─'.repeat(60), ' ❯', ' ' + '─'.repeat(60)]);
  expect(bar(' ─ ready │ opus 5.5 │ 12s │ voice off │ 1 session')).toEqual({label: 'opus 5.5'});
  expect(bar(' ─ ready │ gpt 6 luna xhigh fast │ 3s')).toEqual({label: 'gpt 6 luna', effort: 'xhigh'});
  expect(bar(' ─ ready │ opus 5.5 ultra→max │ 3s')).toEqual({label: 'opus 5.5', effort: 'ultra'});
  expect(bar(' ─ 🔋 85% │ ready │ sonnet 5.5 low │ 3s')).toEqual({label: 'sonnet 5.5', effort: 'low'});
  expect(bar(' ─ ready │ opus 5.5 high                      ─ …/work')).toEqual({label: 'opus 5.5', effort: 'high'});
  expect(bar(' ─ (˘▽˘) pondering… 4s │ opus 5.5 high │ 3s')).toBeNull();
  expect(bar(' ─ ready │ claude-opus-5-5-very-lo… │ 3s')).toBeNull();
  // Without the composer's rule right below, a transcript row that looks like it is not the bar.
  expect(hermesStatusBar([' ─ ready │ opus 5.5 high │ 3s', 'some answer text'])).toBeNull();
});

test('the label is Hermes\'s own shortening; an ID comes back only when exactly one candidate has it', () => {
  expect(hermesModelStatusLabel('claude-opus-5-5')).toBe('opus 5.5');
  expect(hermesModelStatusLabel('claude-opus-5.5')).toBe('opus 5.5');
  expect(hermesModelStatusLabel('anthropic/claude-sonnet-4-5-20250929')).toBe('sonnet 4.5 20250929');
  expect(hermesModelStatusLabel('gpt-6-luna')).toBe('gpt 6 luna');
  const home = mkdtempSync(join(tmpdir(), 'atz-hermes-label-'));
  try {
    const env = {HERMES_HOME: home};
    // The start banner on the real screen names the ID (「claude-opus-5-5 · Nous Research」).
    expect(hermesModelIdFromStatusLabel('opus 5.5', START, env)).toBe('claude-opus-5-5');
    const noBanner = START.filter(row => !row.includes('claude-opus-5-5'));
    expect(hermesModelIdFromStatusLabel('opus 5.5', noBanner, env)).toBeNull();
    // Hermes's own catalog: the same label from two providers is not one ID (this Mac's cache has exactly that).
    writeFileSync(join(home, 'provider_models_cache.json'), JSON.stringify({
      anthropic: {at: 1, fp: '0123456789abcdef', models: ['claude-opus-5-5', 'claude-sonnet-5']},
      copilot: {at: 1, fp: '0123456789abcdef', models: ['claude-opus-5.5']}}));
    expect(hermesModelIdFromStatusLabel('opus 5.5', noBanner, env)).toBeNull();
    expect(hermesModelIdFromStatusLabel('sonnet 5', noBanner, env)).toBe('claude-sonnet-5');
  } finally { rmSync(home, {recursive: true, force: true}); }
});

/** A TUI Hermes built from the real pane: a typed draft on its composer, receipts above, the bar as measured (stale). */
function fakeTui(base: string[], options: {bar?: string; ids?: Record<string, string>; hermesModelId?: (label: string) => string | null} = {}) {
  let draft = '', receipts: string[] = [];
  const writes: string[] = [], notices: string[] = [], statuses: string[] = [], sent: string[] = [];
  const barRow = base.findIndex(row => /^ ─ ready │/.test(row));
  const read = async (): Promise<EffortFrame> => {
    const rows = [...base];
    if (options.bar) rows[barRow] = options.bar;
    // New transcript rows push the older ones up, just above the blank rows over the bar.
    rows.splice(barRow - 2, 0, ...receipts); rows.splice(0, receipts.length);
    const composer = rows.findIndex((row, i) => i > barRow - 1 && /^ ❯/.test(row));
    rows[composer] = ' ❯ ' + draft;
    return {rows, cursorRow: composer, cursorCol: 3 + stringWidth(draft), alternate: true};
  };
  const host = new ExternalCliEffort({agent: 'hermes', claudeSessionPicker: false, codexDefaultKeys: false,
    mode: () => 'auto', active: () => true, idle: () => true, allowed: () => true, sleep: async () => {}, read,
    hermesModelId: label => options.hermesModelId ? options.hermesModelId(label) : options.ids ? options.ids[label] ?? null : label === 'opus 5.5' ? 'claude-opus-5-5' : null,
    notice: m => notices.push(m), status: m => statuses.push(m),
    write: data => {
      writes.push(data);
      if (data === '\x15') draft = '';
      else if (data === '\r') {
        const level = /^\/reasoning (\w+)$/.exec(draft)?.[1];
        // Hermes prints the receipt and leaves the bar as it was (live).
        if (level) receipts.push(` ·  /reasoning ${level}`, '', ` ·  reasoning: ${level}`, '');
        else sent.push(draft);
        draft = '';
      } else draft += data;
    },
    paste: async value => { writes.push('paste:' + value); draft = value; },
  });
  return {host, writes, notices, statuses, sent, read, type(text: string) { draft = text; },
    setBar(bar: string) { options.bar = bar; },
    scrollReceiptsAway() { receipts = []; }};
}

test('a request at the bar\'s level goes on with no /reasoning at all', async () => {
  const f = fakeTui(START);
  f.type('Resolve the deadlock in the concurrent queue');
  await f.host.enter();
  expect(f.writes).toEqual(['\r']);
  expect(f.sent).toEqual(['Resolve the deadlock in the concurrent queue']);
  expect(f.statuses).toEqual(['에포트 자동 · high 유지']);
});

test('a change starts from the bar\'s level, and the stale bar never puts that level back', async () => {
  const f = fakeTui(START);
  f.type('README 오타 수정');
  await f.host.enter();
  expect(f.writes).toEqual(['\x15', '/reasoning low', '\r', 'paste:README 오타 수정', '\r']);
  expect(f.notices).toEqual(['에포트 자동 조절 · claude-opus-5-5 · high → low · 이 세션에 적용됨']);
  // The receipt scrolls away; the bar still says high (as measured). A high request must still move the level.
  f.scrollReceiptsAway();
  f.host.observe(await f.read());
  f.writes.length = 0;
  f.type('Resolve the deadlock in the concurrent queue');
  await f.host.enter();
  expect(f.writes).toEqual(['\x15', '/reasoning high', '\r', 'paste:Resolve the deadlock in the concurrent queue', '\r']);
  expect(f.notices[1]).toBe('에포트 자동 조절 · claude-opus-5-5 · low → high · 이 세션에 적용됨');
});

test('a receipt on the real screen wins over the bar from the first look', async () => {
  const f = fakeTui(AFTER_LOW);
  f.host.observe(await f.read());
  f.type('README 오타 수정');
  await f.host.enter();
  expect(f.writes).toEqual(['\r']);
  expect(f.statuses).toEqual(['에포트 자동 · low 유지']);
});

test('a bar without a level (medium or unset) leaves it unknown: set once and proven by its receipt, as before', async () => {
  const f = fakeTui(START, {bar: ' ─ ready │ opus 5.5 │ 8s │ voice off │ 18 sessions'});
  f.type('README 오타 수정');
  await f.host.enter();
  expect(f.writes).toEqual(['\x15', '/reasoning low', '\r', 'paste:README 오타 수정', '\r']);
  expect(f.notices).toEqual(['에포트 자동 조절 · claude-opus-5-5 · 이전 강도 미확인 → low · 이 세션에 적용됨']);
});

test('a bar that loses its level (a manual /model, no receipt) does not keep the old bar level', async () => {
  const f = fakeTui(START);
  f.host.observe(await f.read());
  // The person switched models by hand; Hermes prints no /reasoning receipt and redraws the bar with no level.
  f.setBar(' ─ ready │ sonnet 5 │ 8s │ voice off │ 18 sessions');
  f.host.observe(await f.read());
  f.type('Resolve the deadlock in the concurrent queue');
  await f.host.enter();
  expect(f.statuses).not.toContain('에포트 자동 · high 유지');
  expect(f.writes).toEqual(['\x15', '/reasoning high', '\r', 'paste:Resolve the deadlock in the concurrent queue', '\r']);
  expect(f.notices).toEqual(['에포트 자동 조절 · sonnet 5 · 이전 강도 미확인 → high · 이 세션에 적용됨']);
});

test('a model whose own label ends in a level word is read as a label with no level', async () => {
  // OpenRouter 「openai/o3-mini-high」 is 「o3 mini high」 in Hermes's bar; its reasoning is medium or unset.
  expect(hermesModelStatusLabel('openai/o3-mini-high')).toBe('o3 mini high');
  const f = fakeTui(START, {bar: ' ─ ready │ o3 mini high │ 3s', ids: {'o3 mini high': 'openai/o3-mini-high'}});
  f.type('Resolve the deadlock in the concurrent queue');
  await f.host.enter();
  expect(f.statuses).not.toContain('에포트 자동 · high 유지');
  expect(f.writes).toEqual(['\x15', '/reasoning high', '\r', 'paste:Resolve the deadlock in the concurrent queue', '\r']);
  expect(f.notices).toEqual(['에포트 자동 조절 · openai/o3-mini-high · 이전 강도 미확인 → high · 이 세션에 적용됨']);
});

test('an ID quoted in the transcript or a draft is not the model; a label with none is looked up again later', async () => {
  const home = mkdtempSync(join(tmpdir(), 'atz-hermes-label-'));
  try {
    const env = {HERMES_HOME: home};
    const noBanner = START.filter(row => !row.includes('claude-opus-5-5'));
    const quoted = [...noBanner.slice(0, 4), ' I compared gpt-6-luna and claude-opus-5-5 yesterday.', ...noBanner.slice(4)];
    quoted[quoted.findIndex(row => /^ ❯/.test(row))] = ' ❯ use claude-opus-5-5 please';
    expect(hermesModelIdFromStatusLabel('opus 5.5', quoted, env)).toBeNull();
    expect(hermesModelIdFromStatusLabel('gpt 6 luna', quoted, env)).toBeNull();
    // The rows that do name the session's model.
    expect(hermesModelIdFromStatusLabel('opus 5.5', [...noBanner, '  Model: claude-opus-5.5 (copilot)'], env)).toBe('claude-opus-5.5');
  } finally { rmSync(home, {recursive: true, force: true}); }
  // Not resolved at the first look; the banner appears later and the next request names the ID.
  let shown = false;
  const lookups: string[] = [];
  const f = fakeTui(START, {hermesModelId: label => { lookups.push(label); return shown && label === 'opus 5.5' ? 'claude-opus-5-5' : null; }});
  const host = f.host;
  host.observe(await f.read());
  host.observe(await f.read());
  expect(lookups).toEqual(['opus 5.5 high', 'opus 5.5']);
  shown = true;
  f.type('README 오타 수정');
  await host.enter();
  expect(f.notices[0]).toContain('· claude-opus-5-5 · high → low');
});
