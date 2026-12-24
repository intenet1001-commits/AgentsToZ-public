/**
 * Real-run fixes of 2026-12-13 (F3–F6): the model moves first and the raised level is then applied on the new model; an
 * instruction an AI wrote waits for the previous turn to end; default Hermes and agy prove their levels from their own
 * config/catalog. Real AiTerminalService and native effort/model controls; only the PTY is fake.
 */
import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AiTerminalService} from '../src/aiTerminalService';
import {WorkroomConversationJournal} from '../src/workroomConversationJournal';
import {createWorkroomEffortSetting} from '../src/workroomEffortSetting';
import {createWorkroomEffortRaiseSetting} from '../src/workroomEffortRaiseSetting';
import {submitWorkroomDraft} from '../src/workroomSubmissionClient';
import {changeWorkroomEffort} from '../src/workroomEffortRuntime';
import {claudeModelPickerEffort, claudeSessionPairFromScreen, configureWorkroomModel} from '../src/workroomModelSelection';
import {codexRaiseModelFromScreen} from '../src/workroomCliCommands';
import {
  agyCatalogNamesModel, hermesConfiguredModel, hermesStatusProvider, parseAgyEffortCatalog, workroomDeliveryWaitsForTurnEnd,
  workroomTurnStillRunning,
} from '../src/workroomEffortTurnEnd';

const cleanup: (() => unknown)[] = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()!(); });

// Claude Code 2.1.346, real run 2026-12-13: the screen while the previous turn's Stop hooks still ran (the request sent
// then went out unchanged before the fix — F4). Rows 21 and 26 of the captured pane.
const HOOK_TAIL = [
  '⏺ English translation: Translate this sentence into English: hello', '', '  Hello.', '',
  '✳ Gusting… (running Stop hooks… 4/8 · 4s · ↓ 222 tokens · thought for 2s)', '',
  '─'.repeat(110), '❯ ', '─'.repeat(110),
  '  ⏸ manual mode on · esc to interrupt                                                        ○ low · /effort',
];
const DONE = ['  Hello.', '', '✻ Brewed for 52s · done 오전 2:33', '', '─'.repeat(110), '❯ ', '─'.repeat(110), '  ⏸ manual mode on'];

test('F4: Claude’s own rows say a turn still runs — the hook spinner row or the 「esc to interrupt」 footer, never answer text', () => {
  expect(workroomTurnStillRunning('claude', HOOK_TAIL)).toBe(true);
  // Each row alone proves it (the footer is cut on a narrow pane; the spinner row scrolls under a long answer).
  expect(workroomTurnStillRunning('claude', HOOK_TAIL.filter(row => !row.includes('esc to interrupt')))).toBe(true);
  expect(workroomTurnStillRunning('claude', HOOK_TAIL.filter(row => !row.includes('running Stop hooks')))).toBe(true);
  expect(workroomTurnStillRunning('claude', ['running Stop hooks… 8/9'])).toBe(true);
  expect(workroomTurnStillRunning('claude', DONE)).toBe(false);
  // An answer that quotes the words is not the CLI's status.
  expect(workroomTurnStillRunning('claude', ['  The footer reads "esc to interrupt" while it runs, and (running Stop hooks… 4/8).', ...DONE])).toBe(false);
  expect(workroomTurnStillRunning('codex', HOOK_TAIL)).toBe(false);
});

test('F4: only an instruction an AI or a host service wrote waits for the turn to end — a person’s Enter does not', () => {
  for (const owner of ['agentstoz-use', 'workroom-team', 'agentstoz-bot-conversation', 'schedule:daily', 'thread:abc', 'managed-session:7'])
    expect(workroomDeliveryWaitsForTurnEnd(owner)).toBe(true);
  for (const owner of ['local', 'remote-control', 'voice', 'community:peer', ''])
    expect(workroomDeliveryWaitsForTurnEnd(owner)).toBe(false);
});

test('F5: default Hermes names its provider from its own config.yaml or status row — anything unclear names none', () => {
  const home = mkdtempSync(join(tmpdir(), 'hermes-config-'));
  cleanup.push(() => rmSync(home, {recursive: true, force: true}));
  mkdirSync(join(home, '.hermes'));
  const write = (text: string) => writeFileSync(join(home, '.hermes', 'config.yaml'), text);
  // The owner's real file (2026-12-13), trimmed: a top-level `model:` block of two-space scalars.
  write('model:\n  default: claude-opus-5-5\n  provider: anthropic\n  base_url: https://api.anthropic.com\nagent:\n  max_turns: 90\n');
  expect(hermesConfiguredModel({HOME: home})).toEqual({model: 'claude-opus-5-5', provider: 'anthropic'});
  // A proxy in front of the provider proves nothing about what it offers.
  write('model:\n  default: claude-opus-5-5\n  provider: anthropic\n  base_url: https://proxy.example.com\n');
  expect(hermesConfiguredModel({HOME: home})).toBeNull();
  write('model:\n  default: claude-opus-5-5\nmodel:\n  provider: anthropic\n');
  expect(hermesConfiguredModel({HOME: home})).toBeNull();
  write('model:\n\tdefault: claude-opus-5-5\n\tprovider: anthropic\n');
  expect(hermesConfiguredModel({HOME: home})).toBeNull();
  expect(hermesConfiguredModel({HOME: join(home, 'missing')})).toBeNull();
  expect(hermesStatusProvider(['  Model: claude-opus-5-5 (anthropic)'], 'claude-opus-5-5')).toBe('anthropic');
  expect(hermesStatusProvider(['  Model: claude-opus-5-5 (anthropic)', '  Model: claude-opus-5-5 (openrouter)'], 'claude-opus-5-5')).toBeNull();
});

test('F6: agy’s headless /model and /effort reads (real agy 1.5.30, num_turns 0) give the levels for the model its status line shows', () => {
  // Verbatim stdout of `agy -p /model --output-format json` and `agy -p /effort --output-format json` (2026-12-13).
  const usage = '"usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0}';
  const model = `{"conversation_id":"","status":"SUCCESS","response":"gemini-4-neon-high\\tGemini 4 Neon (High)\\n","duration_seconds":0,"num_turns":0,${usage},"command":{"name":"model","data":{"id":"gemini-4-neon-high","label":"Gemini 4 Neon (High)","effort":"high","is_default":false}}}`;
  const effort = `{"conversation_id":"","status":"SUCCESS","response":"high\\n","duration_seconds":0,"num_turns":0,${usage},"command":{"name":"effort","data":{"adjustable":true,"current":"high","available":["low","medium","high","xhigh"]}}}`;
  const catalog = parseAgyEffortCatalog(model, effort);
  expect(catalog?.available).toEqual(['low', 'medium', 'high', 'xhigh']);
  expect(agyCatalogNamesModel(catalog!, 'Gemini 4 Neon')).toBe(true);
  expect(agyCatalogNamesModel(catalog!, 'Gemini 4 Flash')).toBe(false);
  // A read that ran a model turn, failed, or is not adjustable is no proof.
  expect(parseAgyEffortCatalog(model.replace('"num_turns":0', '"num_turns":1'), effort)).toBeNull();
  expect(parseAgyEffortCatalog(model.replace('"SUCCESS"', '"ERROR"'), effort)).toBeNull();
  expect(parseAgyEffortCatalog(model, effort.replace('"adjustable":true', '"adjustable":false'))).toBeNull();
});

/** Claude Code 2.1.346 as seen in the real run: banner, `/model` picker with its effort row, `/effort` slider, receipts. */
function claude(options: {model: 'Sonnet 5.5' | 'Opus 5.5'; level: string; modelAuto: boolean;
  /**
   * `transient` (measured on 2.1.346, 2026-12-13, isolated tmux): the footer's 「● high · /effort」 shows for about ten seconds
   * after launch or an effort change, then the footer is only 「⏸ manual mode on」; a `/model` that keeps the level draws none.
   */
  footer?: 'always' | 'transient'}) {
  const root = mkdtempSync(join(tmpdir(), 'effort-turn-end-'));
  const store = new WorkroomConversationJournal(root), setting = createWorkroomEffortSetting(root);
  // D4: Claude's restore of an interrupted prompt can land after the hold released and before the delivery reads the screen.
  // `restoreAtNextDelivery` makes that ordering exact: the restore lands when the next submission is prepared.
  let restoreAtPrepare: string | null = null;
  const prepareSubmission = store.prepareSubmission.bind(store);
  store.prepareSubmission = value => {
    if (restoreAtPrepare !== null) { draft = restoreAtPrepare; restoreAtPrepare = null; render(); }
    return prepareSubmission(value);
  };
  const raise = createWorkroomEffortRaiseSetting(join(root, 'app-data'));
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'], rule = '─'.repeat(100);
  let model: string = options.model, level = options.level, draft = '', view: 'rest' | 'picker' | 'slider' | 'permission' | 'dialog' = 'rest', index = 1, tail = false;
  // The level the picker opened at (its receipt names a level only when `s` changed it) and whether the footer marker shows now.
  let pickerOpenedAt = level, marker = true;
  const transcript: string[] = [], writes: string[] = [], sent: {text: string; model: string; level: string}[] = [];
  let emit: (text: string) => void = () => {};
  let exitCli = () => {};
  const render = () => {
    let rows: string[], cursor: [number, number];
    if (view === 'picker') {
      rows = ['❯ /model', '', rule, '  Select model', '    1. Default (recommended)  Opus 5.5 · Common default',
        `  ${index === 1 ? '❯' : ' '} 2. Opus ${model === 'Opus 5.5' ? '✔ ' : ''} Opus 5.5 · Large tasks`,
        `  ${index === 2 ? '❯' : ' '} 3. Sonnet ${model === 'Sonnet 5.5' ? '✔ ' : ''} Sonnet 5.5 · Routine tasks`,
        `  ◐ ${level} effort (default) ←/→ to adjust`, '  s to use this session only · Enter to save · Esc to cancel'];
      cursor = [rows.length, 3];
    } else if (view === 'slider') {
      const at = levels.indexOf(level) * 9, track = '─'.repeat(at) + '▲' + '─'.repeat(41 - at);
      rows = ['❯ /effort', '', rule, '  Effort', '', '                   Faster                             Smarter',
        `                   ${track}      Ultracode  off`, '                   low     medium     high     xhigh      max      Tab to toggle', '', '',
        '  ←/→ to adjust · s to use this session only · Enter to save · Esc to cancel'];
      cursor = [rows.length, 3];
    } else {
      // The launch banner scrolls away once the conversation fills the pane (as in the real run).
      rows = [...transcript.length ? [] : [' ▐▛███▛█   Claude Code v2.1.346', `▝▜██████▀  ${options.model} with ${options.level} effort · Claude Ultra`, ''],
        ...transcript.slice(-10), ...tail ? ['✳ Gusting… (running Stop hooks… 4/8 · 4s · ↓ 222 tokens · thought for 2s)', ''] : [],
        rule, '❯ ' + draft, rule, `  ⏸ manual mode on${tail ? ' · esc to interrupt' : ''}${options.footer === 'transient' && !marker ? '' : `${' '.repeat(40)}◐ ${level} · /effort`}`];
      cursor = [rows.length - 2, 3 + draft.length];
    }
    if (view === 'permission') {
      // A tool permission prompt during the turn (2.1.346, captured): its Esc interrupts the turn.
      rows = [...transcript.slice(-6), '⏺ Bash(touch c.txt)', '  ⎿  Waiting…', '', rule, ' Bash command', ' Create empty file c.txt', '', ' touch c.txt', '',
        ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and always allow access to this folder from this project', '   3. No', '',
        ' tab to amend · ctrl+x r to report unwanted prompt · esc to cancel'];
      cursor = [rows.length, 1];
    }
    if (view === 'dialog') {
      // D5's fail-closed side: a panel this host does not recognise as a question (no numbered choice, no yes/no, no «?»).
      rows = [...transcript.slice(-6), rule, ' Background tasks', ' No tasks currently running', '', ' ← to go back'];
      cursor = [rows.length, 1];
    }
    emit('\x1b[2J\x1b[H' + rows.join('\r\n') + `\x1b[${cursor[0]};${cursor[1]}H`);
  };
  const input = (data: string) => {
    writes.push(data);
    if (view === 'picker') {
      if (data === '\x1b[B') index = Math.min(2, index + 1);
      else if (data === '\x1b[A') index = Math.max(1, index - 1);
      else if (data === '\x1b[D') level = levels[Math.max(0, levels.indexOf(level) - 1)]!;
      else if (data === '\x1b[C') level = levels[Math.min(4, levels.indexOf(level) + 1)]!;
      else if (data === 's') {
        model = index === 2 ? 'Sonnet 5.5' : 'Opus 5.5'; view = 'rest';
        // 2.1.346 names the level only when the slider moved it; the footer marker comes back only then.
        const moved = level !== pickerOpenedAt;
        transcript.push('❯ /model', `  ⎿  Set model to ${model} for this session only${moved || options.footer !== 'transient' ? ` with ${level} effort` : ''}`, '');
        marker = moved;
      }
      else if (data === '\x1b') view = 'rest';
    } else if (view === 'slider') {
      if (data === '\x1b[D') level = levels[Math.max(0, levels.indexOf(level) - 1)]!;
      else if (data === '\x1b[C') level = levels[Math.min(4, levels.indexOf(level) + 1)]!;
      else if (data === 's') { view = 'rest'; marker = true; transcript.push('❯ /effort', `  ⎿  Set effort level to ${level} (this session only)`, ''); }
      else if (data === '\x1b') view = 'rest';
    } else if (view === 'permission') {
      if (data === '\x1b') { view = 'rest'; tail = false; transcript.push('⏺ Bash(touch c.txt)', '  ⎿  Interrupted · What should Claude do instead?', ''); }
      // 「1. Yes」: the tool runs and the same turn goes on (its 「esc to interrupt」 footer is back).
      else if (data === '1' || data === '\r') { view = 'rest'; tail = true; transcript.push('⏺ Bash(touch c.txt)', '  ⎿  (No content)', ''); }
    } else if (view === 'dialog') {
      if (data === '\x1b') view = 'rest';
    } else if (data === '\x15') draft = '';
    else if (data.endsWith('\r')) {
      const full = draft + data.slice(0, -1);
      draft = '';
      if (full === '/model') { view = 'picker'; index = model === 'Opus 5.5' ? 1 : 2; pickerOpenedAt = level; }
      else if (full === '/effort') view = 'slider';
      else { sent.push({text: full, model, level}); transcript.push('❯ ' + full, '', '⏺ ok', '', '✻ Worked for 2s', ''); }
    } else draft += data;
    render();
  };
  const clock = {now: 5_000_000};
  const service = new AiTerminalService({
    submissions: () => store, effortAuto: setting, effortRaise: raise, modelAuto: {get: () => options.modelAuto},
    resolveTarget: async () => ({cwd: root}), executable: () => '/fixture/claude', activitySampler: false, activityClock: () => clock.now, turnHoldPollMs: 15,
    env: {HOME: root, PATH: '/usr/bin'}, effortRuntimeSupport: () => ({claudeSessionPicker: true, codexDefaultKeys: false}),
    // Idle unless the previous turn visibly runs (the activity tracker's word in the app).
    effortRuntime: control => changeWorkroomEffort({...control, idle: () => !tail}),
    spawn: (_args, o: any) => {
      let exit!: (n: number) => void;
      const exited = new Promise<number>(r => { exit = r; });
      exitCli = () => exit(0);
      emit = text => o.terminal.data(null, new TextEncoder().encode(text));
      queueMicrotask(render);
      return {pid: 731_001, exited, kill: () => exit(143), terminal: {write: (text: string) => { input(text); return Buffer.byteLength(text); }, resize() {}, close() { exit(0); }}} as any;
    },
  });
  cleanup.push(async () => { await service.shutdown(); store.close(); rmSync(root, {recursive: true, force: true}); });
  const start = async () => {
    const r = await service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: 'project-turn-end-01', agent: 'claude', cols: 110, rows: 34});
    await Bun.sleep(30);
    return r.session!;
  };
  const settle = async () => { clock.now += 6000; await service.sampleActivity(); };
  const send = async (sessionId: string, text: string) => {
    await settle();
    return submitWorkroomDraft({id: crypto.randomUUID(), sessionId, text: text + '\r', prepared: () => {}, request: r => service.perform({...r, requestId: crypto.randomUUID()})});
  };
  /** An instruction an MCP client wrote (`agentstoz-use`), as the host receives it. */
  const host = (sessionId: string, text: string) => service.submitHostInstruction({id: 'mcp_' + crypto.randomUUID().replaceAll('-', ''), sessionId,
    data: text + '\r', receiptOwner: 'agentstoz-use', skipCorrections: true} as any);
  /** The previous turn's Stop hooks still run (on) or have finished (off). */
  const hooks = (on: boolean) => { tail = on; render(); };
  /** An MCP send (`agentstoz_use_send_workroom_instruction`): answers at once while held. */
  const mcp = (sessionId: string, text: string, id = 'mcp_' + crypto.randomUUID().replaceAll('-', '')) => service.submitHostInstruction({id, sessionId,
    data: text + '\r', receiptOwner: 'agentstoz-use', skipCorrections: true, returnWhenHeld: true});
  /** A person typing in the composer (not sent). */
  const type = (text: string) => { draft = text; render(); };
  /** The previous turn ends: its rows go and the activity tracker (sampled each second in the app) calls it over. */
  const end = async () => { hooks(false); await settle(); };
  /** The footer's effort marker fades (about ten seconds after a change on 2.1.346). */
  const fade = () => { marker = false; render(); };
  /** A tool permission prompt opens during the running turn; the activity tracker sees the question. */
  const permission = async () => { view = 'permission'; render(); clock.now += 2_000; await service.sampleActivity(); clock.now += 2_000; await service.sampleActivity(); };
  /** The person answers it 「1. Yes」 in the CLI itself: the tool runs and the turn goes on. */
  const approve = async () => { input('1'); writes.pop(); await Bun.sleep(30); };
  /** A panel this host does not recognise opens (D5 fail-closed side). */
  const dialog = () => { view = 'dialog'; render(); };
  /** The person presses Esc on it: Claude interrupts the turn («Interrupted · What should Claude do instead?»). */
  const interrupt = async () => { input('\x1b'); writes.pop(); await settle(); };
  /**
   * D4: the person presses Esc while the running turn is still thinking. Claude interrupts it («⎿ Interrupted · What should
   * Claude do instead?»), its composer is empty for a moment, then it puts the interrupted prompt back (`restored`).
   */
  const escWhileThinking = (prompt: string, restored: 'now' | 'at-next-delivery') => {
    tail = false;
    transcript.push('❯ ' + prompt, '  ⎿  Interrupted · What should Claude do instead?', '');
    draft = '';
    if (restored === 'now') draft = prompt; else restoreAtPrepare = prompt;
    render();
  };
  /** The person clears the composer with Ctrl-U through the Workroom (raw input: the host's input revision moves). */
  const clearComposer = async (sessionId: string) => { await service.perform({operation: 'input', requestId: crypto.randomUUID(), sessionId, data: '\x15'}); };
  return {start, send, host, hooks, end, settle, writes, sent, clock, mcp, type, fade, permission, approve, dialog, interrupt, escWhileThinking, clearComposer,
    composer: () => draft, exitCli: () => exitCli(), service, state: () => ({model, level})};
}

const LOW = '이 문장 영어로 번역해줘: 안녕하세요';
const MAX = 'ultrathink: 분산 락의 race condition 근본 원인을 분석해줘. 파일은 읽지 말고 답은 두 문장으로';

test('F3 (real run 2026-12-13): 「모델 자동」 on, Sonnet 5.5 · low, a max request — Opus 5.5 first, then max on Opus, then the request once', async () => {
  const c = claude({model: 'Sonnet 5.5', level: 'low', modelAuto: true}), s = await c.start();
  expect((await c.send(s.id, MAX)).state).toBe('written');
  expect(c.sent).toEqual([{text: MAX, model: 'Opus 5.5', level: 'max'}]);
  // Session-only controls only: the picker's `s` and the slider's `s`, never `/effort <level>` or `/model <name>`.
  expect(c.writes.some(w => /^\/(effort|model)\s+\S/.test(w))).toBe(false);
  expect(c.writes.filter(w => w === 's')).toHaveLength(2);
});

test('「더 올리기」 with 「모델 자동」 off: the hard request still moves Sonnet up to Opus (never down), then max', async () => {
  const c = claude({model: 'Sonnet 5.5', level: 'low', modelAuto: false}), s = await c.start();
  await c.send(s.id, MAX);
  expect(c.sent).toEqual([{text: MAX, model: 'Opus 5.5', level: 'max'}]);
  // A routine request afterwards does not move the model back down with 「모델 자동」 off: only the effort.
  await c.send(s.id, LOW);
  expect(c.sent[1]).toEqual({text: LOW, model: 'Opus 5.5', level: 'low'});
});

test('「모델 자동」 on: after auto raised the session to max, the next routine request goes back to Sonnet · low (real run: it stayed on Opus)', async () => {
  const c = claude({model: 'Sonnet 5.5', level: 'low', modelAuto: true}), s = await c.start();
  await c.send(s.id, MAX);
  await c.send(s.id, LOW);
  expect(c.sent).toEqual([{text: MAX, model: 'Opus 5.5', level: 'max'}, {text: LOW, model: 'Sonnet 5.5', level: 'low'}]);
});

// Claude Code 2.1.346, real run 2026-12-13, after auto had raised the session to max: `/effort` and `/model` as captured.
const SLIDER_AT_MAX = ['❯ /effort', '─'.repeat(110), '  Effort', '                        Faster                             Smarter',
  '                        ────────────────────────────────────────▲─      Ultracode  off',
  '                        low     medium     high     xhigh      max      tab to toggle',
  '   May use excessive tokens resulting in long response times or overthinking. Use sparingly for the hardest ',
  '   tasks. (~5.2x)', '  ←/→ to adjust · enter to use this session only · esc to cancel'];
const sliderAt = (level: string) => {
  if (level === 'max') return SLIDER_AT_MAX;
  const at = ['low', 'medium', 'high', 'xhigh'].indexOf(level) * 9;
  return [...SLIDER_AT_MAX.slice(0, 4), '                        ' + '─'.repeat(at) + '▲' + '─'.repeat(41 - at) + '      Ultracode  off', SLIDER_AT_MAX[5]!,
    '                               ~0.7x the estimated cost of medium (the default)', '', '', '  ←/→ to adjust · s to use this session only · enter to save · esc to cancel'];
};
const PICKER_AT_MAX = ['❯ /model', '─'.repeat(110), '  Select model', '  Your pick is the default for new sessions. For other models, use --model.',
  '    1.  Default (recommended)  Opus 5.5 · For complex work and everyday tasks', '  ❯ 2.  Opus 5.5 ✔             For complex work and everyday tasks',
  '    3.  Fable 5.2              For your toughest challenges', '    4.  Sonnet 5.5             Most efficient for simpler tasks',
  '    5.  Haiku 5.5              Fastest for quick answers', '    ▸   More models', '  ◈ Max effort ←/→ to adjust',
  '  May use excessive tokens resulting in long response times or overthinking. Use sparingly for the hardest ', '  tasks.',
  '  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel'];

test('real run 2026-12-13: lowering an automatic max — the slider that opens at max offers Enter, not `s`; `s` only after it moved', async () => {
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
  let level = 'max', open = false;
  const writes: string[] = [], receipts: string[] = [];
  const composer = () => [...receipts, '─'.repeat(110), '❯ ', '─'.repeat(110), '  ⏸ manual mode on'];
  const read = async () => {
    const rows = open ? sliderAt(level) : composer();
    return {rows, cursorRow: open ? rows.length - 1 : rows.length - 3, cursorCol: open ? 0 : 2, alternate: false};
  };
  const result = await changeWorkroomEffort({agent: 'claude', level: 'low', current: 'max', claudeSessionPicker: true, codexDefaultKeys: false,
    active: () => true, idle: () => true, sleep: async () => {}, timeoutMs: 5_000, read,
    write: async data => {
      writes.push(data);
      if (data === '/effort\r') open = true;
      else if (data === '\x1b[D') level = levels[Math.max(0, levels.indexOf(level) - 1)]!;
      else if (data === 's') { open = false; receipts.push('❯ /effort', `  ⎿  Set effort level to ${level} (this session only): Quick, straightforward implementation`); }
      else if (data === '\x1b') { open = false; receipts.push('  ⎿  Cancelled'); }
      else if (data === '\r') throw Error('Enter would save a default');
    }});
  expect(result).toBe('applied');
  expect(writes).toEqual(['/effort\r', '\x1b[D', '\x1b[D', '\x1b[D', '\x1b[D', 's']);
});

test('real run 2026-12-13: the /model picker draws max as 「◈ Max effort」 — read like every other level', () => {
  const frame = {rows: PICKER_AT_MAX, cursorRow: PICKER_AT_MAX.length - 1, cursorCol: 2, alternate: false};
  expect(claudeModelPickerEffort(frame)).toBe('max');
});

test('real run 2026-12-13: Codex 0.170 draws its key hints under the status line — the status line still names the model', () => {
  const rows = ['› Ask Codex to do anything', ' ', '  GPT-6.2-Astra high · Context 95% left',
    '  ← for agents · ? for shortcuts                                                    ⚠ 2 warnings · f2 to view'];
  expect(codexRaiseModelFromScreen(rows)).toBe('GPT-6.2-Astra');
  // A model row above the composer (an answer quoting a status line) is still not the status line.
  expect(codexRaiseModelFromScreen(['  GPT-6.2-Astra high · Context 95% left', '› hi', '  ← for agents · ? for shortcuts'])).toBeUndefined();
});

test('real run 2026-12-13: a Codex step is read from its status line — a frame mid-redraw never reads the 「Model changed to … high」 receipt as the level', async () => {
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
  let level = 'high', redraw = 0;
  const writes: string[] = [];
  const status = () => `  GPT-6.2-Astra ${level} · Context 95% left`;
  const read = async () => {
    // The first frame after each step is drawn without the status line (only the receipt row names a level then).
    const rows = ['• Model changed to gpt-6.2-astra high for this session only', '› Ask Codex to do anything', ' ',
      ...(redraw > 0 ? [] : [status()]), '  ← for agents · ? for shortcuts                                       ⚠ 2 warnings · f2 to view'];
    if (redraw > 0) redraw--;
    return {rows, cursorRow: 1, cursorCol: 2, alternate: false};
  };
  const result = await changeWorkroomEffort({agent: 'codex', level: 'max', current: 'high', claudeSessionPicker: false, codexDefaultKeys: true,
    active: () => true, idle: () => true, sleep: async () => {}, timeoutMs: 5_000, read,
    write: async data => { writes.push(data); if (data === '\x1b.') { level = levels[levels.indexOf(level) + 1]!; redraw = 1; } }});
  expect(result).toBe('applied');
  expect(writes).toEqual(['\x1b.', '\x1b.']);
});

test('F4 (real run 2026-12-13): an MCP instruction sent during the Stop-hook tail waits for it, then changes model and level, then goes once', async () => {
  const c = claude({model: 'Sonnet 5.5', level: 'low', modelAuto: true}), s = await c.start();
  await c.settle();
  c.hooks(true);
  const started = Date.now();
  const pending = c.host(s.id, '심층 분석해서 아키텍처 전체의 데드락 가능성을 검토해줘. 파일은 읽지 말고 답은 두 문장으로');
  await Bun.sleep(1_200);
  // Nothing was typed while the hooks ran.
  expect(c.writes).toEqual([]);
  c.hooks(false);
  await pending;
  expect(Date.now() - started).toBeGreaterThanOrEqual(1_200);
  expect(c.sent).toEqual([{text: '심층 분석해서 아키텍처 전체의 데드락 가능성을 검토해줘. 파일은 읽지 말고 답은 두 문장으로', model: 'Opus 5.5', level: 'xhigh'}]);
});

// ── The turn hold (real run 2026-12-13 05:53, after F4): an MCP instruction sent while a 7.5-minute ultrathink turn ran at
// Opus 5.5 · max was typed into Claude's own queue after 25 s («Queued · ctrl+x ctrl+s to send now») and ran at Opus · max;
// the MCP caller got «The operation timed out». The host now holds it, answers at once, and types it after the turn ends.

const ROUTINE = '이 단어만 영어로 번역해줘: 사과. 파일은 건드리지 마.';
/** Polls until `check` holds (the hold reads the screen on its own pace), bounded. */
const until = async (check: () => boolean, ms = 5_000) => { const by = Date.now() + ms; while (!check() && Date.now() < by) await Bun.sleep(10); return check(); };

test('turn hold: an MCP routine request during a 7.5-minute max turn answers at once, waits, then runs at Sonnet · low — not in Claude’s queue at Opus · max', async () => {
  const c = claude({model: 'Sonnet 5.5', level: 'low', modelAuto: true}), s = await c.start();
  await c.send(s.id, MAX);
  expect(c.state()).toEqual({model: 'Opus 5.5', level: 'max'});
  const typedBefore = c.writes.length;
  c.hooks(true);
  const started = Date.now();
  const answer = await c.mcp(s.id, ROUTINE, 'mcp_routine_during_max_turn_01');
  // Accepted, not typed, and well inside any MCP client's timeout.
  expect(Date.now() - started).toBeLessThan(2_000);
  expect(answer.state).toBe('waiting-for-turn');
  expect(answer.held).toMatchObject({position: 1});
  // 7.5 minutes of the max turn still running: nothing typed meanwhile, the same id answers the same place.
  c.clock.now += 7.5 * 60_000;
  await Bun.sleep(200);
  expect(c.writes.length).toBe(typedBefore);
  expect((await c.mcp(s.id, ROUTINE, 'mcp_routine_during_max_turn_01')).state).toBe('waiting-for-turn');
  // The turn ends: the model and level are decided for this request first, then it is typed once.
  await c.end();
  expect(await until(() => c.sent.length === 2)).toBe(true);
  expect(c.sent[1]).toEqual({text: ROUTINE, model: 'Sonnet 5.5', level: 'low'});
  // The same id asked again reads its receipt: written, never typed twice.
  expect((await c.mcp(s.id, ROUTINE, 'mcp_routine_during_max_turn_01')).state).toBe('written');
  await Bun.sleep(100);
  expect(c.sent.filter(r => r.text === ROUTINE)).toHaveLength(1);
  // The same id with other text is refused.
  await expect(c.mcp(s.id, ROUTINE + ' 다른 내용', 'mcp_routine_during_max_turn_01')).rejects.toThrow('같은 요청 ID');
});

test('turn hold: two held instructions go in arrival order, each sized on its own when its turn comes', async () => {
  const c = claude({model: 'Sonnet 5.5', level: 'low', modelAuto: true}), s = await c.start();
  await c.settle();
  c.hooks(true);
  expect((await c.mcp(s.id, MAX)).held).toMatchObject({position: 1});
  expect((await c.mcp(s.id, LOW)).held).toMatchObject({position: 2});
  await Bun.sleep(100);
  expect(c.writes).toEqual([]);
  await c.end();
  expect(await until(() => c.sent.length === 1)).toBe(true);
  // The first one's own turn runs and ends; only then the second.
  c.hooks(true);
  await Bun.sleep(100);
  await c.end();
  expect(await until(() => c.sent.length === 2)).toBe(true);
  expect(c.sent).toEqual([{text: MAX, model: 'Opus 5.5', level: 'max'}, {text: LOW, model: 'Sonnet 5.5', level: 'low'}]);
});

test('turn hold: the second held instruction waits for the turn the first one started', async () => {
  const c = claude({model: 'Sonnet 5.5', level: 'low', modelAuto: true}), s = await c.start();
  await c.settle();
  c.hooks(true);
  await c.mcp(s.id, MAX);
  await c.mcp(s.id, LOW);
  await c.end();
  expect(await until(() => c.sent.length === 1)).toBe(true);
  // The first request's turn runs now (for a long time): the second is not typed into Claude's queue meanwhile.
  c.hooks(true);
  c.clock.now += 5 * 60_000;
  await Bun.sleep(400);
  expect(c.sent).toHaveLength(1);
  await c.end();
  expect(await until(() => c.sent.length === 2)).toBe(true);
  expect(c.sent[1]).toEqual({text: LOW, model: 'Sonnet 5.5', level: 'low'});
});

test('turn hold: 30 minutes without a turn end — not sent, with a reason; never typed late', async () => {
  const c = claude({model: 'Sonnet 5.5', level: 'low', modelAuto: true}), s = await c.start();
  await c.settle();
  c.hooks(true);
  expect((await c.mcp(s.id, ROUTINE, 'mcp_routine_held_too_long_01')).state).toBe('waiting-for-turn');
  c.clock.now += 30 * 60_000 + 1;
  await Bun.sleep(150);
  await expect(c.mcp(s.id, ROUTINE, 'mcp_routine_held_too_long_01')).rejects.toThrow('30분');
  c.hooks(false);
  await Bun.sleep(300);
  expect(c.writes).toEqual([]);
  expect(c.sent).toEqual([]);
});

test('turn hold: the session closing while held — not sent; nothing typed', async () => {
  const c = claude({model: 'Sonnet 5.5', level: 'low', modelAuto: true}), s = await c.start();
  await c.settle();
  c.hooks(true);
  expect((await c.mcp(s.id, ROUTINE, 'mcp_routine_session_closed_01')).state).toBe('waiting-for-turn');
  c.exitCli();
  // The service drains the final screen (up to 1 s) before it calls the session exited.
  await until(() => c.service.runningSession(s.id) === null, 3_000);
  await Bun.sleep(100);
  await expect(c.mcp(s.id, ROUTINE, 'mcp_routine_session_closed_01')).rejects.toThrow('세션이 종료');
  expect(c.sent).toEqual([]);
});

test('turn hold: a person typing in the composer when the turn ends keeps it held — their text is never cleared or sent', async () => {
  const c = claude({model: 'Sonnet 5.5', level: 'low', modelAuto: true}), s = await c.start();
  await c.settle();
  c.hooks(true);
  await c.mcp(s.id, ROUTINE);
  c.type('내가 쓰는 중');
  await c.end();
  await Bun.sleep(300);
  expect(c.writes).toEqual([]);
  expect(c.sent).toEqual([]);
  // The person empties the composer themselves: then it goes.
  c.type('');
  expect(await until(() => c.sent.length === 1)).toBe(true);
  expect(c.sent[0]).toEqual({text: ROUTINE, model: 'Sonnet 5.5', level: 'low'});
});

test('turn hold: a person’s own Enter during a running turn is unchanged — not held, goes at the current level', async () => {
  const c = claude({model: 'Opus 5.5', level: 'max', modelAuto: true}), s = await c.start();
  await c.settle();
  c.hooks(true);
  const started = Date.now();
  const receipt = await submitWorkroomDraft({id: crypto.randomUUID(), sessionId: s.id, text: ROUTINE + '\r', prepared: () => {},
    request: r => c.service.perform({...r, requestId: crypto.randomUUID()})});
  expect(receipt.state).toBe('written');
  expect(Date.now() - started).toBeLessThan(10_000);
  expect(c.sent).toEqual([{text: ROUTINE, model: 'Opus 5.5', level: 'max'}]);
});

test('turn hold: Codex’s own 「• Working (…s • esc to interrupt)」 row (real PTY recording) says its turn runs', () => {
  const recording = JSON.parse(readFileSync(new URL('./fixtures/workroom-activity/codex-stream.json', import.meta.url), 'utf8'));
  // Each captured screen carries only the rows that changed: replay them onto the pane.
  const frames: string[][] = [], pane: string[] = Array(recording.terminal.rows).fill('');
  for (const screen of recording.screens) { for (const [row, text] of Object.entries(screen.rows)) pane[Number(row)] = text as string; frames.push([...pane]); }
  const working = frames.filter(rows => rows.some(row => /^• Working \(\d+s • esc to interrupt\)$/.test(row)));
  expect(working.length).toBeGreaterThan(0);
  for (const rows of working) expect(workroomTurnStillRunning('codex', rows)).toBe(true);
  expect(workroomTurnStillRunning('codex', ['• Working on the parser now.', '› ', '  GPT-6.2-Astra high · Context 95% left'])).toBe(false);
  expect(workroomTurnStillRunning('codex', ['  Done. The footer said “• Working (3s • esc to interrupt)”.'])).toBe(false);
  // Hermes and agy keep the F4 wait: no running marker from a real screen.
  expect(workroomTurnStillRunning('hermes', ['• Working (3s • esc to interrupt)'])).toBe(false);
  expect(workroomTurnStillRunning('agy', ['• Working (3s • esc to interrupt)'])).toBe(false);
});

// ── Real run 2026-12-13 07:10–07:26 (v4298, Claude 2.1.346, session 0c731609): an ultrathink request ran at Opus · max; a
// routine MCP instruction was held during it; the person pressed Esc on a permission prompt and the held instruction went at
// Opus · low (D1: expected Sonnet · low). The next routine instruction then failed after `/model` had switched to Sonnet,
// because nothing on screen named the level (D2). Measured in an isolated tmux the same morning: the footer's effort marker
// fades about ten seconds after a change, and `/model` with an unchanged level answers «Set model to Opus 5.5 for this
// session only» — no level, no marker.

test('D1: a routine instruction held through an interrupted max turn goes at Sonnet · low, not Opus · low', async () => {
  const c = claude({model: 'Opus 5.5', level: 'high', modelAuto: true, footer: 'transient'}), s = await c.start();
  await c.send(s.id, MAX);
  expect(c.state()).toEqual({model: 'Opus 5.5', level: 'max'});
  // The 13-minute max turn runs; the footer marker has long faded.
  c.hooks(true);
  c.fade();
  await c.settle();
  expect((await c.mcp(s.id, ROUTINE, 'mcp_routine_d1_interrupted_01')).state).toBe('waiting-for-turn');
  await c.permission();
  await Bun.sleep(100);
  expect(c.sent).toHaveLength(1);
  await c.interrupt();
  expect(await until(() => c.sent.length === 2)).toBe(true);
  expect(c.sent[1]).toEqual({text: ROUTINE, model: 'Sonnet 5.5', level: 'low'});
});

test('D2: `/model` that keeps the level — Claude names no level and draws no marker; the picker’s own level row proves the pair', async () => {
  const c = claude({model: 'Opus 5.5', level: 'low', modelAuto: true, footer: 'transient'}), s = await c.start();
  await c.settle();
  c.fade();
  expect((await c.mcp(s.id, ROUTINE, 'mcp_routine_d2_keep_level_01')).state).toBe('written');
  expect(c.sent).toEqual([{text: ROUTINE, model: 'Sonnet 5.5', level: 'low'}]);
  // Session-only `s`, once; never `/model <name>` or `/effort <level>`.
  expect(c.writes.filter(w => w === 's')).toHaveLength(1);
  expect(c.writes.some(w => /^\/(effort|model)\s+\S/.test(w))).toBe(false);
});

// Captured from an isolated Claude 2.1.346 in tmux (2026-12-13 07:3x, 120×28): two /effort changes, then /model to Sonnet with
// the slider moved (its receipt names the level), then /model back to Opus with the slider untouched (no level, no marker).
const CAPTURED_MODEL_KEEPS_LEVEL = [
  '❯ /effort', '  ⎿  Set effort level to low (this session only): Quick, straightforward implementation with minimal overhead', '',
  '❯ /effort', '  ⎿  Set effort level to medium (this session only): Balanced approach with standard implementation and testing', '',
  '❯ /model', '  ⎿  Set model to Sonnet 5.5 for this session only with low effort', '',
  '❯ /model', '  ⎿  Set model to Opus 5.5 for this session only', '',
  '─'.repeat(120), '❯ ', '─'.repeat(120), '  turnhold2-claude[master]', '  ⏸ manual mode on'];

test('D2: the pair is read from the newest /model answer down — never an older 「Set effort level to medium」 above it', () => {
  // The whole-screen reader takes the older receipt for the level now (medium, while the session runs at low).
  expect(claudeSessionPairFromScreen(CAPTURED_MODEL_KEEPS_LEVEL)).toEqual({model: 'Opus 5.5'});
  expect(claudeSessionPairFromScreen(CAPTURED_MODEL_KEEPS_LEVEL.slice(0, 9))).toEqual({model: 'Sonnet 5.5', effort: 'low'});
  // The footer marker below the receipt, or a later effort receipt, names the level now.
  const marked = [...CAPTURED_MODEL_KEEPS_LEVEL.slice(0, -2), '  turnhold2-claude[master]' + ' '.repeat(60) + '○ low · /effort', '  ⏸ manual mode on'];
  expect(claudeSessionPairFromScreen(marked)).toEqual({model: 'Opus 5.5', effort: 'low'});
  const raised = [...CAPTURED_MODEL_KEEPS_LEVEL.slice(0, 12), '❯ /effort', '  ⎿  Set effort level to max (this session only): Maximum capability', ''];
  expect(claudeSessionPairFromScreen(raised)).toEqual({model: 'Opus 5.5', effort: 'max'});
  // The newest /model was cancelled or is not answered yet: no pair, whatever an older receipt says.
  expect(claudeSessionPairFromScreen([...CAPTURED_MODEL_KEEPS_LEVEL.slice(0, 12), '❯ /model', '  ⎿  Kept model as Opus 5.5', ''])).toBeNull();
  expect(claudeSessionPairFromScreen([...CAPTURED_MODEL_KEEPS_LEVEL.slice(0, 12), '❯ /model', ''])).toBeNull();
});

test('D2 fail-closed: a slider that moved and a receipt that names no level prove nothing — the change is refused, not claimed', async () => {
  let view: 'rest' | 'picker' = 'rest', index = 2, level = 'max', draft = '';
  const transcript: string[] = [], writes: string[] = [];
  const read = async () => {
    const rows = view === 'picker'
      ? ['❯ /model', '', '  Select model', `  ${index === 1 ? '❯' : ' '} 1. Opus 5.5 ✔   Large tasks`, `  ${index === 2 ? '❯' : ' '} 2. Sonnet 5.5   Routine tasks`,
        `  ◐ ${level[0]!.toUpperCase() + level.slice(1)} effort ←/→ to adjust`, '  ↑/↓ to navigate · s to use this session only · enter to save · esc to cancel']
      : [...transcript, '─'.repeat(100), '❯ ' + draft, '─'.repeat(100), '  ⏸ manual mode on'];
    return {rows, cursorRow: view === 'picker' ? rows.length - 1 : rows.length - 3, cursorCol: 2 + (view === 'picker' ? 0 : draft.length), alternate: false};
  };
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
  const attempt = configureWorkroomModel({agent: 'claude', level: 'low', current: 'max', claudeSessionPicker: true, codexDefaultKeys: false,
    active: () => true, idle: () => true, sleep: async () => {}, timeoutMs: 1_500, read,
    write: async data => {
      writes.push(data);
      if (data === '\r' && view === 'rest') { draft = ''; view = 'picker'; index = 1; transcript.push('❯ /model'); }
      else if (view === 'rest' && data !== '\x1b') draft += data;
      else if (data === '\x1b[B') index = 2;
      else if (data === '\x1b[D') level = levels[Math.max(0, levels.indexOf(level) - 1)]!;
      // A (hypothetical) Claude that moved the level but answers without naming it.
      else if (data === 's') { view = 'rest'; transcript.push('  ⎿  Set model to Sonnet 5.5 for this session only', ''); }
      else if (data === '\x1b') view = 'rest';
    }}, {model: 'Sonnet 5.5', modelId: 'claude-sonnet-5-5'}, {expectedModel: 'Opus 5.5'});
  await expect(attempt).rejects.toThrow('확인하지 못했습니다');
  expect(writes).toContain('s');
});

// ── D3, real run 2026-12-13 07:26–07:31 (v4298, Codex 0.170.0, session ca43bfc2): a routine MCP instruction was held during an
// ultrathink turn at gpt-6.2-astra · max. Codex drops its 「• Working (…)」 row while it streams the final answer (the PTY
// recording tests/fixtures/workroom-activity/codex-stream.json: 24 s of `streaming-text` with no esc-to-interrupt row, while
// its window title spins); the hold took the clean screen for the turn's end and typed the instruction into the same turn
// (the rollout: one task_started, the 포도 message at 22:31:37, task_complete at 22:31:45 — a mid-turn steer at astra · max).

function codex() {
  const root = mkdtempSync(join(tmpdir(), 'effort-turn-end-codex-'));
  const store = new WorkroomConversationJournal(root), setting = createWorkroomEffortSetting(root);
  const status = '  GPT-6.2-Astra max · Context 80% left';
  let phase: 'idle' | 'working' | 'streaming' | 'done' = 'idle', draft = '';
  const writes: string[] = [], typed: string[] = [];
  let emit: (text: string) => void = () => {};
  const render = () => {
    const body = phase === 'working' ? ['› ultrathink: 동시성 경합 패턴 열 가지', '', '• Working (3m 00s • esc to interrupt)', '']
      : phase === 'streaming' ? ['› ultrathink: 동시성 경합 패턴 열 가지', '', '• 9. 로그 회전 중 쓰기: 기록과 회전을 한 작성', '']
      : phase === 'done' ? ['• 10. 끝.', '', '─ Worked for 4m 47s ─────────────────────────────', ''] : [];
    const rows = [...body, '› ' + draft, '', status];
    // The window title spins while Codex works (the recording's `titles`), plain once it is done.
    const title = phase === 'working' || phase === 'streaming' ? '\x1b]0;⠋ ⠋ | project\x07' : '\x1b]0;project\x07';
    emit(title + '\x1b[2J\x1b[H' + rows.join('\r\n') + `\x1b[${rows.length - 2};${3 + draft.length}H`);
  };
  const clock = {now: 9_000_000};
  const service = new AiTerminalService({
    submissions: () => store, effortAuto: setting, modelAuto: {get: () => false},
    resolveTarget: async () => ({cwd: root}), executable: () => '/fixture/codex', activitySampler: false, activityClock: () => clock.now, turnHoldPollMs: 15,
    env: {HOME: root, PATH: '/usr/bin'}, effortRuntimeSupport: () => ({claudeSessionPicker: false, codexDefaultKeys: false}),
    effortRuntime: async () => 'applied',
    spawn: (_args, o: any) => {
      let exit!: (n: number) => void;
      const exited = new Promise<number>(r => { exit = r; });
      emit = text => o.terminal.data(null, new TextEncoder().encode(text));
      queueMicrotask(render);
      return {pid: 731_002, exited, kill: () => exit(143), terminal: {write: (text: string) => {
        writes.push(text);
        if (text.endsWith('\r')) { typed.push(draft + text.slice(0, -1)); draft = ''; } else draft += text;
        render(); return Buffer.byteLength(text);
      }, resize() {}, close() { exit(0); }}} as any;
    },
  });
  cleanup.push(async () => { await service.shutdown(); store.close(); rmSync(root, {recursive: true, force: true}); });
  const start = async () => {
    const r = await service.perform({operation: 'start', requestId: crypto.randomUUID(), targetId: 'project-turn-end-02', agent: 'codex', cols: 100, rows: 30});
    await Bun.sleep(30);
    return r.session!;
  };
  /** Codex keeps writing (its title spinner, the streamed text) as the host clock moves on. */
  const tick = async (ms: number) => { for (let at = 0; at < ms; at += 200) { clock.now += 200; if (phase === 'working' || phase === 'streaming') render(); await Bun.sleep(5); } };
  const to = (next: typeof phase) => { phase = next; render(); };
  const mcp = (sessionId: string, text: string, id: string) => service.submitHostInstruction({id, sessionId,
    data: text + '\r', receiptOwner: 'agentstoz-use', skipCorrections: true, returnWhenHeld: true});
  return {start, tick, to, mcp, typed, writes, clock};
}

test('D3: Codex streaming its final answer (no Working row, output still flowing) keeps a held instruction held until the turn ends', async () => {
  const c = codex(), s = await c.start();
  await c.tick(1_000);
  c.to('working');
  const held = await c.mcp(s.id, '이 단어만 영어로 번역해줘: 포도. 파일은 건드리지 마.', 'mcp_routine_d3_codex_stream_01');
  expect(held.state).toBe('waiting-for-turn');
  await c.tick(2_000);
  // The final answer streams for well over the 8 s screen-settled wait: no Working row, but Codex is still writing.
  c.to('streaming');
  await c.tick(30_000);
  await Bun.sleep(100);
  expect(c.typed).toEqual([]);
  // The turn ends («─ Worked for 4m 47s ─», the title stops spinning); output goes quiet; then it is typed, once.
  c.to('done');
  c.clock.now += 2_000;
  expect(await until(() => c.typed.length === 1)).toBe(true);
  expect(c.typed[0]).toBe('이 단어만 영어로 번역해줘: 포도. 파일은 건드리지 마.');
  // A quiet, idle Codex is not held at all: the next instruction is written at once.
  c.to('done');
  c.clock.now += 2_000;
  expect((await c.mcp(s.id, '이 단어만 영어로 번역해줘: 사과. 파일은 건드리지 마.', 'mcp_routine_d3_codex_idle_02')).state).toBe('written');
  expect(c.typed).toHaveLength(2);
});

// ── D4, real run 2026-12-13 09:40 KST (v4304, Claude 2.1.346): a routine MCP instruction was held (position 1) during an Opus ·
// max turn (footer only «⏸ manual mode on · esc to interrupt»). The person pressed Esc while it was still thinking: Claude
// interrupted and put the interrupted prompt back into the composer («❯ ultrathink: 분산 시스템에서…»), but for a moment between
// the interrupt and the restore the composer was empty. The hold released in that gap; the delivery found the restored text
// and was refused («CLI 입력칸에 작성 중이거나 확인할 수 없는 내용이 있어 …»), and the instruction ended NOT_SENT — so after the
// person cleared the composer with Ctrl-C nothing was delivered.

test('D4: Esc during a max turn’s thinking — Claude restores the prompt after the hold released; the instruction waits again and goes once the person clears it', async () => {
  const c = claude({model: 'Opus 5.5', level: 'high', modelAuto: true, footer: 'transient'}), s = await c.start();
  await c.send(s.id, MAX);
  expect(c.state()).toEqual({model: 'Opus 5.5', level: 'max'});
  c.hooks(true);
  c.fade();
  await c.settle();
  const id = 'mcp_routine_d4_restored_prompt_01';
  expect((await c.mcp(s.id, ROUTINE, id)).held).toMatchObject({position: 1});
  const typedBefore = c.writes.length;
  // Esc while thinking: empty for a moment, then the interrupted prompt is back — here exactly as the delivery starts.
  c.escWhileThinking(MAX, 'at-next-delivery');
  expect(await until(() => c.composer() === MAX)).toBe(true);
  // The delivery found the person's text: nothing typed, their text untouched, and the instruction is still held in its place.
  await Bun.sleep(5_000);
  expect(c.writes.length).toBe(typedBefore);
  expect(c.composer()).toBe(MAX);
  expect(c.sent).toHaveLength(1);
  const again = await c.mcp(s.id, ROUTINE, id);
  expect(again.state).toBe('waiting-for-turn');
  expect(again.held).toMatchObject({position: 1});
  // The person clears the composer: the held instruction goes, once, sized on its own.
  await c.clearComposer(s.id);
  expect(await until(() => c.sent.length === 2, 10_000)).toBe(true);
  expect(c.sent[1]).toEqual({text: ROUTINE, model: 'Sonnet 5.5', level: 'low'});
  // The same id now reads the receipt of the attempt that went: written, never typed twice.
  expect((await c.mcp(s.id, ROUTINE, id)).state).toBe('written');
  await Bun.sleep(200);
  expect(c.sent.filter(r => r.text === ROUTINE)).toHaveLength(1);
}, 30_000);

test('D4: the prompt restored with the interrupt — held, the person’s text never typed over; it goes once they clear it', async () => {
  const c = claude({model: 'Opus 5.5', level: 'high', modelAuto: true, footer: 'transient'}), s = await c.start();
  await c.send(s.id, MAX);
  c.hooks(true);
  c.fade();
  await c.settle();
  expect((await c.mcp(s.id, ROUTINE, 'mcp_routine_d4_restored_now_02')).state).toBe('waiting-for-turn');
  const typedBefore = c.writes.length;
  c.escWhileThinking(MAX, 'now');
  await Bun.sleep(500);
  expect(c.writes.length).toBe(typedBefore);
  expect(c.composer()).toBe(MAX);
  await c.clearComposer(s.id);
  expect(await until(() => c.sent.length === 2, 10_000)).toBe(true);
  expect(c.sent[1]).toEqual({text: ROUTINE, model: 'Sonnet 5.5', level: 'low'});
}, 30_000);

// ── D5, real run 2026-12-13 10:42 KST (v4306, Claude 2.1.346): Claude was mid-turn but showing a tool permission prompt
// («Do you want to proceed? ❯ 1. Yes … esc to cancel» — no «esc to interrupt» footer). An MCP instruction sent then was not
// held: it ended NOT_SENT with «CLI의 승인·선택 화면에서는 에포트를 자동 변경하지 않습니다 …» (nothing typed), and the caller had to
// retry. An instruction already held stayed held through the same prompt — only the arrival-time decision was wrong.

test('D5: an MCP instruction arriving during a tool permission prompt is held — not refused — and goes once the prompt is answered and the turn ends', async () => {
  const c = claude({model: 'Opus 5.5', level: 'high', modelAuto: true, footer: 'transient'}), s = await c.start();
  await c.send(s.id, MAX);
  expect(c.state()).toEqual({model: 'Opus 5.5', level: 'max'});
  c.hooks(true);
  c.fade();
  await c.settle();
  await c.permission();
  const typedBefore = c.writes.length;
  const id = 'mcp_routine_d5_permission_01';
  const answer = await c.mcp(s.id, ROUTINE, id);
  expect(answer.state).toBe('waiting-for-turn');
  expect(answer.held).toMatchObject({position: 1});
  // Nothing typed into the prompt; the same id answers the same place.
  await Bun.sleep(300);
  expect(c.writes.length).toBe(typedBefore);
  expect((await c.mcp(s.id, ROUTINE, id)).state).toBe('waiting-for-turn');
  // The person answers 「1. Yes」: the same turn runs on — still held.
  await c.approve();
  await Bun.sleep(300);
  expect(c.writes.length).toBe(typedBefore);
  expect(c.sent).toHaveLength(1);
  // The turn ends: sized on its own (Sonnet · low), typed once.
  await c.end();
  expect(await until(() => c.sent.length === 2, 10_000)).toBe(true);
  expect(c.sent[1]).toEqual({text: ROUTINE, model: 'Sonnet 5.5', level: 'low'});
  // The same id reads its receipt: written, never typed twice.
  expect((await c.mcp(s.id, ROUTINE, id)).state).toBe('written');
  await Bun.sleep(200);
  expect(c.sent.filter(r => r.text === ROUTINE)).toHaveLength(1);
}, 30_000);

test('D5: a second instruction behind one held at the prompt keeps arrival order', async () => {
  const c = claude({model: 'Opus 5.5', level: 'high', modelAuto: true, footer: 'transient'}), s = await c.start();
  await c.settle();
  c.hooks(true);
  await c.permission();
  expect((await c.mcp(s.id, MAX)).held).toMatchObject({position: 1});
  expect((await c.mcp(s.id, LOW)).held).toMatchObject({position: 2});
  await c.approve();
  await c.end();
  expect(await until(() => c.sent.length === 1, 10_000)).toBe(true);
  c.hooks(true);
  await Bun.sleep(100);
  await c.end();
  expect(await until(() => c.sent.length === 2, 10_000)).toBe(true);
  expect(c.sent.map(r => r.text)).toEqual([MAX, LOW]);
}, 30_000);

test('D5 fail-closed: a panel this host does not recognise is not held — the instruction is refused as before, nothing typed', async () => {
  const c = claude({model: 'Opus 5.5', level: 'high', modelAuto: true, footer: 'transient'}), s = await c.start();
  await c.settle();
  c.dialog();
  await Bun.sleep(50);
  const typedBefore = c.writes.length;
  const result = await c.mcp(s.id, ROUTINE, 'mcp_routine_d5_unknown_panel_01').then(value => ({value}), error => ({error: error as Error}));
  expect('error' in result).toBe(true);
  expect(c.writes.length).toBe(typedBefore);
  expect(c.sent).toEqual([]);
}, 30_000);
