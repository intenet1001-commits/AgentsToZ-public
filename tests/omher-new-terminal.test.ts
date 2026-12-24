import { beforeEach, expect, test } from 'bun:test';
import { OMHER_AUTO_CREATE_REASONS, omherAutoCreateReasonText, omherCreatedToast, parseOmherAutoCreateReason } from '../src/externalProviderApps';
import {
  classifyOmherHelperExit, omherReasonFromHelper, openOmherAgentTerminal, resetOmherAgentTerminalState,
  type OmherAgentTerminalDeps, type OmherHelperExit,
} from '../src/omherNewTerminal';

const HOME = '/Users/example';
const CWD = `${HOME}/project`;
const live = { folder: '~/project', state: 'waiting', stale: false, written_at: 100 };
const OLD = { ...live, id: 'oooooooooo', cli: 'claude' };
const NEW_CODEX = { ...live, id: 'nnnnnnnnnn', cli: 'codex', written_at: 200 };

beforeEach(() => resetOmherAgentTerminalState());

/** omher's list over time: each `listTerminals` call takes the next snapshot (the last one repeats). */
function fakeOmher(snapshots: unknown[][], helperExit: OmherHelperExit | (() => Promise<OmherHelperExit>) | null) {
  let clock = 0, lists = 0;
  const calls = { helper: 0, opened: [] as (string | undefined)[], lists: () => lists };
  const deps: OmherAgentTerminalDeps = {
    listTerminals: async () => snapshots[Math.min(lists++, snapshots.length - 1)],
    openOmher: async link => { calls.opened.push(link); },
    runHelper: helperExit === null ? null : async (cwd, agent) => {
      calls.helper += 1;
      expect([cwd, agent]).toEqual([CWD, 'codex']);
      return typeof helperExit === 'function' ? helperExit() : helperExit;
    },
    sleep: async ms => { clock += ms; },
    now: () => clock,
    canonical: path => path,
  };
  return { deps, calls, advance: (ms: number) => { clock += ms; } };
}
const pressed: OmherHelperExit = { stdout: '{"result":"pressed"}\n', code: 0 };

test('an existing terminal of that agent and folder is opened without running the helper', async () => {
  const omher = fakeOmher([[OLD, { ...NEW_CODEX, id: 'eeeeeeeeee' }]], pressed);
  expect(await openOmherAgentTerminal(CWD, HOME, 'codex', omher.deps)).toEqual({ launch: 'terminal-requested', terminal: 'eeeeeeeeee' });
  expect(omher.calls.helper).toBe(0);
  expect(omher.calls.opened).toEqual(['omher://terminal/eeeeeeeeee']);
});

test('the helper pressed: the new row omher lists is opened as terminal-created', async () => {
  // A Codex row of another folder and the earlier Claude row never count; the new one shows up on the third read.
  const other = { ...NEW_CODEX, id: 'xxxxxxxxxx', folder: '~/elsewhere' };
  const omher = fakeOmher([[OLD, other], [OLD, other], [OLD, other, NEW_CODEX]], pressed);
  expect(await openOmherAgentTerminal(CWD, HOME, 'codex', omher.deps)).toEqual({ launch: 'terminal-created', terminal: 'nnnnnnnnnn' });
  expect(omher.calls.helper).toBe(1);
  // omher first comes to the front for the presses, then the made terminal is opened.
  expect(omher.calls.opened).toEqual([undefined, 'omher://terminal/nnnnnnnnnn']);
});

test('a refusal falls back to the folder steps with its reason, and omher is not read again', async () => {
  const omher = fakeOmher([[OLD]], { stdout: '{"refused":"folder-not-recent","panelLeftOpen":false}\n', code: 2 });
  expect(await openOmherAgentTerminal(CWD, HOME, 'codex', omher.deps)).toEqual({ launch: 'folder-required', reason: 'folder-not-recent' });
  expect(omher.calls.lists()).toBe(1);
  const permission = fakeOmher([[OLD]], { stdout: '{"refused":"accessibility"}\n', code: 2 });
  expect(await openOmherAgentTerminal(CWD, HOME, 'codex', permission.deps)).toEqual({ launch: 'folder-required', reason: 'accessibility' });
});

test('a folder outside omher\'s recent list says the launcher was left open for Choose folder…', async () => {
  // Real omher 1.3.6 (4935, 2026-12-22): while the launcher is open its sidebar + is hidden from Accessibility, so the
  // helper cannot close what it opened and reports panelLeftOpen. The dialog must not tell the person to press + again.
  const omher = fakeOmher([[OLD]], { stdout: '{"refused":"folder-not-recent","panelLeftOpen":true}\n', code: 2 });
  expect(await openOmherAgentTerminal(CWD, HOME, 'codex', omher.deps)).toEqual({ launch: 'folder-required', reason: 'folder-not-recent-open' });
  expect(omherAutoCreateReasonText('folder-not-recent-open', 'codex')).toContain('Choose folder…');
});

test('no helper in this install, or an older one without the command: the steps, never an unknown outcome', async () => {
  const none = fakeOmher([[OLD]], null);
  expect(await openOmherAgentTerminal(CWD, HOME, 'codex', none.deps)).toEqual({ launch: 'folder-required', reason: 'unavailable' });
  expect(none.calls.opened).toEqual([]);
  const older = fakeOmher([[OLD]], { stdout: '', code: 64 });
  expect(await openOmherAgentTerminal(CWD, HOME, 'codex', older.deps)).toEqual({ launch: 'folder-required', reason: 'unavailable' });
  expect(older.calls.lists()).toBe(1);
});

test('omher never lists the row: unconfirmed, and a click soon after only re-reads omher', async () => {
  const omher = fakeOmher([[OLD]], pressed);
  expect(await openOmherAgentTerminal(CWD, HOME, 'codex', omher.deps)).toEqual({ launch: 'folder-required', reason: 'unconfirmed' });
  expect(omher.calls.helper).toBe(1);
  expect(omher.calls.lists()).toBeGreaterThan(10);  // read for the whole 8 s window
  // Clicked again 10 s later: omher still lists nothing, and nothing is pressed a second time.
  omher.advance(10_000);
  expect(await openOmherAgentTerminal(CWD, HOME, 'codex', omher.deps)).toEqual({ launch: 'folder-required', reason: 'unconfirmed' });
  expect(omher.calls.helper).toBe(1);
});

test('a terminal that appears late after an uncertain run is opened, not made again', async () => {
  const omher = fakeOmher([[OLD]], { stdout: '', code: null, signal: 'SIGTERM', timedOut: true });
  expect(await openOmherAgentTerminal(CWD, HOME, 'codex', omher.deps)).toEqual({ launch: 'folder-required', reason: 'unconfirmed' });
  const late = fakeOmher([[OLD, NEW_CODEX]], pressed);
  late.advance(1_000);
  expect(await openOmherAgentTerminal(CWD, HOME, 'codex', { ...late.deps, now: omher.deps.now })).toEqual({ launch: 'terminal-requested', terminal: 'nnnnnnnnnn' });
  expect(late.calls.helper).toBe(0);
});

test('concurrent clicks make one terminal', async () => {
  let release!: (exit: OmherHelperExit) => void;
  const held = new Promise<OmherHelperExit>(resolve => { release = resolve; });
  let created = false;
  const omher = fakeOmher([[OLD]], () => held);
  const list = omher.deps.listTerminals;
  omher.deps.listTerminals = async () => created ? [OLD, NEW_CODEX] : list();
  const first = openOmherAgentTerminal(CWD, HOME, 'codex', omher.deps);
  const second = openOmherAgentTerminal(CWD, HOME, 'codex', omher.deps);
  await Bun.sleep(5);
  created = true;
  release(pressed);
  expect(await first).toEqual({ launch: 'terminal-created', terminal: 'nnnnnnnnnn' });
  expect(await second).toEqual({ launch: 'terminal-created', terminal: 'nnnnnnnnnn' });
  expect(omher.calls.helper).toBe(1);
  // Afterwards the same click just opens it.
  expect(await openOmherAgentTerminal(CWD, HOME, 'codex', omher.deps)).toEqual({ launch: 'terminal-requested', terminal: 'nnnnnnnnnn' });
  expect(omher.calls.helper).toBe(1);
});

test('runs for different folders or agents wait for each other: they share omher\'s one launcher', async () => {
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const deps = (name: string, wait?: Promise<void>): OmherAgentTerminalDeps => ({
    listTerminals: async () => [OLD], openOmher: async () => undefined, sleep: async () => undefined, now: () => 0, canonical: p => p,
    runHelper: async () => { order.push(`${name}:start`); if (wait) await wait; order.push(`${name}:end`); return { stdout: '{"refused":"agent-missing"}', code: 2 }; },
  });
  const a = openOmherAgentTerminal(CWD, HOME, 'codex', deps('a', gate));
  const b = openOmherAgentTerminal(`${HOME}/other`, HOME, 'claude', deps('b'));
  await Bun.sleep(5);
  expect(order).toEqual(['a:start']);
  release();
  expect(await a).toEqual({ launch: 'folder-required', reason: 'agent-missing' });
  expect(await b).toEqual({ launch: 'folder-required', reason: 'agent-missing' });
  expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);
});

test('helper exits: only a printed refusal means nothing happened; a crash or timeout is uncertain', () => {
  expect(classifyOmherHelperExit(pressed)).toEqual({ kind: 'pressed' });
  expect(classifyOmherHelperExit({ stdout: '{"refused":"person-active","panelLeftOpen":true}', code: 2 })).toEqual({ kind: 'refused', reason: 'person-active', panelLeftOpen: true });
  expect(classifyOmherHelperExit({ stdout: '{"uncertain":"agent-press-unconfirmed"}', code: 6 })).toEqual({ kind: 'uncertain', reason: 'agent-press-unconfirmed' });
  expect(classifyOmherHelperExit({ stdout: '', code: 64 })).toEqual({ kind: 'unavailable' });
  expect(classifyOmherHelperExit({ stdout: '{"refused":"usage"}', code: 2, signal: 'SIGTERM', timedOut: true }).kind).toBe('uncertain');
  expect(classifyOmherHelperExit({ stdout: '', code: null, signal: 'SIGSEGV' })).toEqual({ kind: 'uncertain', reason: 'unreadable' });
  expect(classifyOmherHelperExit({ stdout: '{"result":"pressed"}', code: 2 }).kind).toBe('uncertain');
  expect(classifyOmherHelperExit({ stdout: '{"refused":"Bad Reason!"}', code: 2 }).kind).toBe('uncertain');
  expect(omherReasonFromHelper('panel-already-open')).toBe('omher-busy');
  expect(omherReasonFromHelper('agent-ambiguous')).toBe('agent-missing');
  expect(omherReasonFromHelper('screen-locked')).toBe('omher-not-ready');
  expect(omherReasonFromHelper('folder-unconfirmed')).toBe('ui-changed');
  expect(omherReasonFromHelper('too-slow')).toBe('mac-busy');
});

test('every reason has its one Korean line, and the toast names the project and agent', () => {
  for (const reason of OMHER_AUTO_CREATE_REASONS) {
    expect(parseOmherAutoCreateReason(reason)).toBe(reason);
    expect(omherAutoCreateReasonText(reason, 'codex')).toMatch(/[가-힣]/);
  }
  expect(parseOmherAutoCreateReason('toString')).toBeNull();
  expect(omherAutoCreateReasonText('folder-not-recent', 'codex')).toBe('omher 최근 폴더에 없어 자동으로 만들지 못했습니다.');
  expect(omherAutoCreateReasonText('accessibility', 'claude')).toContain('손쉬운 사용 권한이 필요합니다');
  expect(omherCreatedToast('alpha-app', 'codex')).toBe('omher에 alpha-app의 새 Codex 터미널을 만들어 열었습니다.');
});
