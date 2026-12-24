/**
 * Antigravity (agy) 1.5.15, measured 2026-11-23: its status line ends 「auto · <Model> · <level>」; `/effort` + Enter opens
 * 「Set Effort」 with a gauge (● passed, ◉ chosen, ○ ahead) over the model's own levels; ←/→ move, Enter picks, Esc goes back.
 * A pick changes the session and also saves `"model": "<Family> (<Level>)"` in ~/.gemini/antigravity-cli/settings.json,
 * which the host puts back (src/agyEffortSettings.ts). No real agy, keychain or settings file is touched here.
 */
import {afterEach, expect, test} from 'bun:test';
import {mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {agyEffortSettings, agySettingsPath, reserveAgySettings, type AgySettingsFiles} from '../src/agyEffortSettings';
import {changeWorkroomEffort, effortComposerEmpty, type EffortFrame, type EffortRuntimeControl} from '../src/workroomEffortRuntime';
import {cliInfoFromScreen} from '../src/workroomCliCommands';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });

function memoryFiles(initial: string | null) {
  let text = initial;
  const files: AgySettingsFiles & {text: () => string | null; set: (next: string | null) => void} = {
    read: () => text, write: (_path, next) => { text = next; }, remove: () => { text = null; },
    text: () => text, set: next => { text = next; },
  };
  return files;
}

/** A fake agy: composer, status line and the 「Set Effort」 picker, writing its pick into the settings like agy does. */
function fakeAgy(options: {level?: string; levels?: string[]; model?: string; settings?: string | null; family?: string; hint?: boolean; mode?: string; clipTitle?: boolean} = {}) {
  const levels = options.levels ?? ['low', 'medium', 'high', 'xhigh'];
  let level = options.level ?? 'high', draft = '', picker = false, selected = 0, active = true;
  const writes: string[] = [];
  const files = memoryFiles(options.settings === undefined ? '{\n  "colorScheme": "dark"\n}\n' : options.settings);
  const mode = options.mode ?? 'auto';
  const status = () => `? for shortcuts                                  ${mode ? mode + ' · ' : ''}${options.model ?? 'Gemini 4 Neon'} · ${level}`;
  // Its first screen shows the mode's coloured hint in the empty composer (never dimmed: SGR 38;5;109).
  const composer = () => draft === '' && options.hint ? '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)' : '> ' + draft;
  // A short screen (`clipTitle`): 「Set Effort」 and the rows above it scrolled off.
  const pickerRows = () => ['> /effort', '', 'Set Effort', '◂  ' + levels.map((_, i) => i < selected ? '●' : i === selected ? '◉' : '○').join('━━━') + '  ▸',
    levels.join('  '), '', 'Keyboard: ←/→ Effort  enter Select  esc Go Back'].slice(options.clipTitle ? 3 : 0);
  const frame = (): EffortFrame => picker
    ? {rows: pickerRows(), cursorRow: pickerRows().length - 1, cursorCol: 0, alternate: false}
    : {rows: [composer(), '─'.repeat(40), status()], cursorRow: 0, cursorCol: 2 + draft.length, alternate: false};
  const settings = agyEffortSettings('/fixture/home/.gemini/antigravity-cli/settings.json', files);
  const control: EffortRuntimeControl = {agent: 'agy', level: 'low', current: level, read: async () => frame(),
    write: data => {
      writes.push(data);
      if (picker) {
        if (data === '\x1b[C') selected = Math.min(levels.length - 1, selected + 1);
        else if (data === '\x1b[D') selected = Math.max(0, selected - 1);
        else if (data === '\r') {
          level = levels[selected]!; picker = false;
          const saved = JSON.parse(files.text() ?? '{}');
          files.set(JSON.stringify({...saved, model: `${options.family ?? 'Gemini 4 Neon'} (${level[0]!.toUpperCase()}${level.slice(1)})`}, null, 2));
        } else if (data === '\x1b') picker = false;
      } else if (data === '\r' && draft === '/effort') { draft = ''; picker = true; selected = levels.indexOf(level); }
      else draft += data;
    },
    active: () => active, idle: () => true, claudeSessionPicker: false, codexDefaultKeys: false, agySettings: settings, sleep: async () => {}};
  return {control, writes, files, frame, level: () => level, revoke: () => { active = false; }};
}

test('the status line names the model and level; an Orchestrator names its planner', () => {
  expect(cliInfoFromScreen('agy', ['? for shortcuts                       auto · Gemini 4 Neon · high'])).toEqual({model: 'Gemini 4 Neon', effort: 'high'});
  expect(cliInfoFromScreen('agy', ['esc to cancel      plan · Claude Opus 5.5 · low'])).toEqual({model: 'Claude Opus 5.5', effort: 'low'});
  expect(cliInfoFromScreen('agy', ['           auto · Orchestrator · Gemini 4 Neon · high'])).toEqual({model: 'Orchestrator · Gemini 4 Neon', effort: 'high'});
  // Its default mode has no mode word (tmux, 2026-11-23).
  expect(cliInfoFromScreen('agy', ['? for shortcuts                                                                 Gemini 4 Neon · high'])).toEqual({model: 'Gemini 4 Neon', effort: 'high'});
  // Text in the conversation is not a status line, indented or not.
  expect(cliInfoFromScreen('agy', ['  the levels are low · medium · high', '  두 단계: Low · high'])).toEqual({});
  expect(cliInfoFromScreen('agy', ['const x = "a · b · high"', 'the levels are low · medium · high'])).toEqual({});
});

test('a session level moves through the picker in either direction and the default model is put back byte for byte', async () => {
  const before = '{\n  "colorScheme": "dark"\n}\n';
  const down = fakeAgy({level: 'high', settings: before});
  expect(await changeWorkroomEffort(down.control)).toBe('applied');
  expect(down.writes).toEqual(['/effort', '\r', '\x1b[D', '\x1b[D', '\r']);
  expect(down.level()).toBe('low');
  expect(down.files.text()).toBe(before);
  const up = fakeAgy({level: 'low', settings: before});
  expect(await changeWorkroomEffort({...up.control, level: 'high', current: 'low'})).toBe('applied');
  expect(up.writes).toEqual(['/effort', '\r', '\x1b[C', '\x1b[C', '\r']);
  expect(up.files.text()).toBe(before);
  // Already there: nothing typed.
  const same = fakeAgy({level: 'low'});
  expect(await changeWorkroomEffort(same.control)).toBe('applied');
  expect(same.writes).toEqual([]);
});

test('a person\'s own default model stays, a file agy created is removed, and keys changed meanwhile are kept', async () => {
  const mine = fakeAgy({level: 'high', settings: '{"model":"Gemini 4 Argon (High)","colorScheme":"dark"}'});
  expect(await changeWorkroomEffort(mine.control)).toBe('applied');
  expect(JSON.parse(mine.files.text()!)).toEqual({model: 'Gemini 4 Argon (High)', colorScheme: 'dark'});
  const none = fakeAgy({level: 'high', settings: null});
  expect(await changeWorkroomEffort(none.control)).toBe('applied');
  expect(none.files.text()).toBeNull();
  // A key the person or agy changed while the picker was open survives; only `model` is put back.
  const files = memoryFiles('{"colorScheme":"dark"}');
  const settings = agyEffortSettings('/x/settings.json', files);
  const snapshot = settings.snapshot()!;
  files.set('{"colorScheme":"light","model":"Gemini 4 Neon (Low)"}');
  expect(settings.restore(snapshot)).toBe('restored');
  expect(JSON.parse(files.text()!)).toEqual({colorScheme: 'light'});
  expect(settings.restore(settings.snapshot()!)).toBe('unchanged');
});

test('the first request after start, over the mode\'s coloured hint and in the default mode, still moves the level', async () => {
  const before = '{"colorScheme":"dark"}';
  const first = fakeAgy({level: 'low', hint: true, settings: before});
  expect(await changeWorkroomEffort({...first.control, level: 'high', current: 'low'})).toBe('applied');
  expect(first.writes).toEqual(['/effort', '\r', '\x1b[C', '\x1b[C', '\r']);
  expect(first.files.text()).toBe(before);
  const plain = fakeAgy({level: 'high', mode: ''});
  expect(await changeWorkroomEffort(plain.control)).toBe('applied');
  expect(plain.level()).toBe('low');
});

test('a level the model does not offer is cancelled with Esc and nothing is saved', async () => {
  const before = '{"colorScheme":"dark"}';
  const only = fakeAgy({level: 'medium', levels: ['medium'], settings: before});
  expect(await changeWorkroomEffort(only.control)).toBe('unchanged');
  expect(only.writes).toEqual(['/effort', '\r', '\x1b']);
  expect(only.level()).toBe('medium');
  expect(only.files.text()).toBe(before);
});

test('without its settings file, with an Orchestrator, or with an unreadable file, nothing is typed', async () => {
  const noFile = fakeAgy();
  expect(await changeWorkroomEffort({...noFile.control, agySettings: null})).toBe('unsupported');
  expect(noFile.writes).toEqual([]);
  const orchestrator = fakeAgy({model: 'Orchestrator · Gemini 4 Neon'});
  expect(await changeWorkroomEffort(orchestrator.control)).toBe('unsupported');
  expect(orchestrator.writes).toEqual([]);
  const broken = fakeAgy({settings: '{not json'});
  expect(await changeWorkroomEffort(broken.control)).toBe('unsupported');
  expect(broken.writes).toEqual([]);
});

test('a failed restore is reported with the file to check, never as applied', async () => {
  const agy = fakeAgy({level: 'high'});
  const failing = {...agy.control.agySettings!, restore: () => { throw new Error('disk'); }};
  await expect(changeWorkroomEffort({...agy.control, agySettings: failing})).rejects.toThrow('settings.json');
});

test('revoking after the picker opened still puts the default model back', async () => {
  const before = '{"colorScheme":"dark"}';
  const agy = fakeAgy({level: 'high', settings: before});
  const write = agy.control.write;
  agy.control.write = data => { write(data); if (data === '\x1b[D') agy.revoke(); };
  await expect(changeWorkroomEffort(agy.control)).rejects.toThrow();
  expect(agy.files.text()).toBe(before);
});

test('the empty composer: blank or agy\'s dimmed hint, never a draft', () => {
  expect(effortComposerEmpty({rows: ['> ', '─'.repeat(10)], cursorRow: 0, cursorCol: 2, alternate: false}, 'agy')).toBe(true);
  expect(effortComposerEmpty({rows: ['> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)'], cursorRow: 0, cursorCol: 2, alternate: false, dimmedCursorTail: true}, 'agy')).toBe(true);
  // Its hints are coloured, not dimmed: each mode's hint counts, with the cursor right after 「> 」.
  for (const hint of ['Auto mode: edits & safe commands auto-approved (shift+tab to cycle)', 'Plan mode: research & plan only (shift+tab to cycle)',
    'Accept-edits mode: file edits auto-approved (shift+tab to cycle)'])
    expect(effortComposerEmpty({rows: ['> ' + hint], cursorRow: 0, cursorCol: 2, alternate: false}, 'agy')).toBe(true);
  // The same words typed by a person have the cursor after them.
  expect(effortComposerEmpty({rows: ['> Plan mode: research & plan only (shift+tab to cycle)'], cursorRow: 0, cursorCol: 54, alternate: false}, 'agy')).toBe(false);
  expect(effortComposerEmpty({rows: ['> Plan: research it (shift+tab to cycle)'], cursorRow: 0, cursorCol: 2, alternate: false}, 'agy')).toBe(false);
  expect(effortComposerEmpty({rows: ['> fix the bug'], cursorRow: 0, cursorCol: 13, alternate: false}, 'agy')).toBe(false);
  expect(effortComposerEmpty({rows: ['> fix the bug'], cursorRow: 0, cursorCol: 2, alternate: false}, 'agy')).toBe(false);
});

test('the settings path follows the environment agy runs with and refuses an override it cannot follow', () => {
  expect(agySettingsPath({HOME: '/Users/me'})).toBe('/Users/me/.gemini/antigravity-cli/settings.json');
  expect(agySettingsPath({HOME: '/acct/home', ANTIGRAVITY_APP_DATA_DIR: '/elsewhere'})).toBeNull();
  expect(agySettingsPath({HOME: '/acct/home', ANTIGRAVITY_CONFIG_REL_DIR: '.other'})).toBeNull();
});

test.skipIf(process.platform!=='darwin')('independent PTY hosts cannot reserve the same settings directory at once', () => {
  const folder=realpathSync(mkdtempSync(join(tmpdir(),'atz-agy-settings-lock-')));dirs.push(folder);
  const path=join(folder,'settings.json');
  const settings=agyEffortSettings(path);
  const release=reserveAgySettings(settings);
  expect(release).toBeFunction();
  if(!release)throw Error('Expected a macOS settings directory lock');
  const child=()=>Bun.spawnSync([process.execPath,'-e',`
    import {agyEffortSettings,reserveAgySettings} from ${JSON.stringify(new URL('../src/agyEffortSettings.ts',import.meta.url).pathname)};
    const release=reserveAgySettings(agyEffortSettings(${JSON.stringify(path)}));
    console.log(release?'locked':'held');
    release?.();
  `]);
  try {
    const attempt=child();
    expect(attempt.exitCode).toBe(0);
    expect(attempt.stdout.toString().trim()).toBe('held');
  }finally{release();}
  const retry=child();
  expect(retry.exitCode).toBe(0);
  expect(retry.stdout.toString().trim()).toBe('locked');
  expect(existsSync(path)).toBe(false);
});

test('an external settings change is preserved when the native picker selects',async()=>{
  const agy=fakeAgy({level:'high'});
  const userChange='{"model":"Gemini 4 Argon (High)","colorScheme":"light"}';
  const write=agy.control.write;
  agy.control.write=data=>{
    const previous=agy.level();
    write(data);
    if(previous!==agy.level())agy.files.set(userChange);
  };
  await expect(changeWorkroomEffort(agy.control)).rejects.toThrow('settings.json');
  expect(agy.files.text()).toBe(userChange);
});

test('the real file guard keeps the person\'s formatting and removes a file agy created', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atz-agy-settings-')); dirs.push(dir);
  const path = join(dir, 'settings.json');
  const mine = '{\n    "colorScheme": "dark",\n    "trustedWorkspaces": ["/a"]\n}\n';
  writeFileSync(path, mine);
  const guard = agyEffortSettings(path);
  const snapshot = guard.snapshot()!;
  writeFileSync(path, JSON.stringify({trustedWorkspaces: ['/a'], colorScheme: 'dark', model: 'Gemini 4 Neon (Low)'}, null, 2));
  expect(guard.restore(snapshot)).toBe('restored');
  expect(readFileSync(path, 'utf8')).toBe(mine);
  rmSync(path);
  const absent = guard.snapshot()!;
  writeFileSync(path, '{"model":"Gemini 4 Neon (Low)"}');
  guard.restore(absent);
  expect(existsSync(path)).toBe(false);
});

test('a picker it cannot read is closed with Esc, reported, and the default model is still put back', async () => {
  const before = '{"colorScheme":"dark"}';
  const agy = fakeAgy({level: 'high', levels: ['low', 'medium', 'high', 'turbo'], settings: before});
  await expect(changeWorkroomEffort(agy.control)).rejects.toThrow('확인하지 못했습니다');
  expect(agy.writes).toEqual(['/effort', '\r', '\x1b']);
  expect(agy.level()).toBe('high');
  expect(agy.files.text()).toBe(before);
});

/**
 * The agy back-out sent Esc only while 「에포트 자동」 still allowed it and its 「Set Effort」 title was on screen (desk-fix
 * review, 2026-12-07): a picker whose title was above a short screen, or auto turned off at the Enter, stayed open.
 */
test('a picker whose 「Set Effort」 title is above a short screen is still closed with Esc, and nothing is saved', async () => {
  const before = '{"colorScheme":"dark"}';
  const agy = fakeAgy({level: 'high', settings: before, clipTitle: true});
  await expect(changeWorkroomEffort(agy.control)).rejects.toThrow('확인하지 못했습니다');
  expect(agy.writes).toEqual(['/effort', '\r', '\x1b']);
  expect(agy.frame().rows[0]).toStartWith('> ');
  expect(agy.level()).toBe('high');
  expect(agy.files.text()).toBe(before);
});

test('turning the change off at the /effort Enter still closes the picker, through the escape channel', async () => {
  const before = '{"colorScheme":"dark"}';
  const agy = fakeAgy({level: 'high', settings: before});
  const write = agy.control.write, escapes: string[] = [];
  agy.control.write = data => { write(data); if (data === '\r') agy.revoke(); };
  agy.control.escape = async () => { escapes.push('\x1b'); write('\x1b'); };
  await expect(changeWorkroomEffort(agy.control)).rejects.toThrow();
  expect(escapes).toEqual(['\x1b']);
  expect(agy.writes).toEqual(['/effort', '\r', '\x1b']);
  expect(agy.frame().rows[0]).toStartWith('> ');
  expect(agy.level()).toBe('high');
  expect(agy.files.text()).toBe(before);
});
