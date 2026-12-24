import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  findReusableHerdrAgent,
  herdrCliCandidates,
  herdrClientHostApp,
  herdrLocalClients,
  herdrWorkspaceLabel,
  isHerdrLocalClientArgs,
  launchInHerdr,
  parseHerdrProcessRows,
  parseHerdrResponse,
  parseHerdrServerStatus,
  type HerdrCliResult,
  type HerdrLaunchDeps,
  type HerdrLaunchRequest,
  type HerdrProcessRow,
} from '../src/herdrLaunch';
import { herdrCliEnv, herdrClientWindowScript, resolveHerdrCli } from '../src/herdrLaunchHost';
import { describeAgentLaunchPolicy } from '../src/agentLaunchPolicy';
import { isClaudeBgAvailable, terminalAppChoices, terminalOptionDefaults, tmuxReach } from '../src/terminalDefaults';
import { teamLaunchSurfacesFor } from '../src/teamLaunchOptions';

const ok = (body: unknown): HerdrCliResult => ({ exitCode: 0, stdout: `${JSON.stringify(body)}\n`, stderr: '' });
const err = (code: string, message: string): HerdrCliResult => ({
  exitCode: 1,
  stdout: '',
  stderr: `${JSON.stringify({ error: { code, message }, id: 'cli:x' })}\n`,
});
const STATUS_RUNNING = { exitCode: 0, stdout: 'status: running\nversion: 0.9.5\nendpoint_compatible: yes\nsocket: /h/.config/herdr/herdr.sock\n', stderr: '' };
const STATUS_STOPPED = { exitCode: 0, stdout: 'status: not running\nsocket: /h/.config/herdr/herdr.sock\n', stderr: '' };

describe('Herdr CLI output parsing (measured on 0.9.5)', () => {
  test('server status reads running, stopped, incompatible and anything else', () => {
    expect(parseHerdrServerStatus(STATUS_RUNNING)).toEqual({ state: 'running', compatible: true });
    expect(parseHerdrServerStatus(STATUS_STOPPED)).toEqual({ state: 'stopped' });
    expect(parseHerdrServerStatus({ ...STATUS_RUNNING, stdout: 'status: running\nendpoint_compatible: no\n' }))
      .toEqual({ state: 'running', compatible: false });
    const odd = parseHerdrServerStatus({ exitCode: 1, stdout: '', stderr: 'Error: socket name too long' });
    expect(odd).toEqual({ state: 'unknown', detail: 'Error: socket name too long' });
  });

  test('a JSON error is read from either stream and a missing body is not a success', () => {
    expect(parseHerdrResponse(ok({ id: 'a', result: { type: 'x' } }))).toEqual({ ok: true, result: { type: 'x' } });
    expect(parseHerdrResponse(err('server_not_running', 'no herdr server'))).toEqual({
      ok: false, code: 'server_not_running', message: 'no herdr server',
    });
    expect(parseHerdrResponse({ exitCode: 1, stdout: '{"error":{"code":"pane_not_found","message":"pane w9:p9 not found"}}', stderr: '' }))
      .toEqual({ ok: false, code: 'pane_not_found', message: 'pane w9:p9 not found' });
    // `pane run` answers nothing on success (measured on 0.9.5 by the integration test).
    expect(parseHerdrResponse({ exitCode: 0, stdout: '', stderr: '' })).toEqual({ ok: true, result: {} });
    expect(parseHerdrResponse({ exitCode: 1, stdout: 'Error: boom', stderr: '' })).toEqual({ ok: false, code: 'unparsable', message: 'Error: boom' });
    expect(parseHerdrResponse({ exitCode: null, stdout: '', stderr: '' })).toEqual({ ok: false, code: 'timeout', message: 'exit null' });
  });

  test('only a bare `herdr` (or `--session`) process counts as a local client window', () => {
    expect(isHerdrLocalClientArgs('/Users/A B/.local/bin/herdr')).toBe(true);
    expect(isHerdrLocalClientArgs('herdr --session work')).toBe(true);
    expect(isHerdrLocalClientArgs('/opt/homebrew/bin/herdr --session=work')).toBe(true);
    expect(isHerdrLocalClientArgs('/opt/homebrew/bin/herdr server')).toBe(false);
    expect(isHerdrLocalClientArgs('herdr --remote workbox')).toBe(false);
    expect(isHerdrLocalClientArgs('herdr workspace list')).toBe(false);
    expect(isHerdrLocalClientArgs('/usr/bin/herdrx')).toBe(false);
  });

  test('the window hosting a client is the first .app among its parents', () => {
    const rows = parseHerdrProcessRows([
      '  1     0 /sbin/launchd',
      ' 500    1 /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
      ' 600  500 login -pf cs',
      ' 700  600 -zsh',
      ' 800  700 /Users/cs/.local/bin/herdr',
      ' 801  800 /Users/cs/.local/bin/herdr server',
    ].join('\n'));
    expect(herdrLocalClients(rows).map((row) => row.pid)).toEqual([800]);
    expect(herdrClientHostApp(rows, 800)).toBe('/System/Applications/Utilities/Terminal.app');
    expect(herdrClientHostApp(rows, 999)).toBeNull();
  });

  test('reuse needs the same agent kind in the same folder', () => {
    const list = {
      agents: [
        { agent: 'codex', cwd: '/p', pane_id: 'w1:p1', workspace_id: 'w1' },
        { agent: 'claude', cwd: '/q', foreground_cwd: '/p/', pane_id: 'w2:p1', workspace_id: 'w2' },
      ],
    };
    expect(findReusableHerdrAgent(list, 'claude', '/p')).toEqual({ paneId: 'w2:p1', workspaceId: 'w2' });
    expect(findReusableHerdrAgent(list, 'codex', '/p/')).toEqual({ paneId: 'w1:p1', workspaceId: 'w1' });
    expect(findReusableHerdrAgent(list, 'agy', '/p')).toBeNull();
    expect(findReusableHerdrAgent({}, 'claude', '/p')).toBeNull();
  });

  test('candidates put PATH first, then the install script default, without duplicates', () => {
    expect(herdrCliCandidates('/Users/u', '/opt/homebrew/bin:relative:/usr/bin/')).toEqual([
      '/opt/homebrew/bin/herdr',
      '/usr/bin/herdr',
      '/Users/u/.local/bin/herdr',
      '/usr/local/bin/herdr',
      '/Users/u/.cargo/bin/herdr',
      '/Users/u/.local/share/mise/shims/herdr',
    ]);
    expect(herdrWorkspaceLabel('  ', 'Claude')).toBe('AgentsToZ · Claude');
    expect(herdrWorkspaceLabel('x'.repeat(80), 'Codex')).toHaveLength(60);
    expect(herdrWorkspaceLabel('proj', '')).toBe('proj');
  });
});

/** A scripted Herdr: a server that a client window starts, and agents that appear after `pane run`. */
function fakeHerdr(options: {
  serverRunning?: boolean;
  clients?: number;
  /** Polls of `status server` after the window opens before the server answers. */
  serverStartsAfter?: number;
  agents?: Array<Record<string, unknown>>;
  detectAgent?: boolean;
  psUnavailable?: boolean;
  openThrows?: boolean;
  failPaneRun?: boolean;
} = {}) {
  let serverRunning = options.serverRunning ?? false;
  let clients = options.clients ?? 0;
  let windowOpened = false;
  let pollsAfterOpen = 0;
  const calls: string[][] = [];
  const activated: string[] = [];
  let windows = 0;
  let nextWorkspace = 5;
  const agents = [...(options.agents ?? [])];
  const ranIn = new Map<string, string>();
  const rows = (): HerdrProcessRow[] => [
    { pid: 1, ppid: 0, args: '/sbin/launchd' },
    { pid: 500, ppid: 1, args: '/Applications/iTerm.app/Contents/MacOS/iTerm2' },
    ...Array.from({ length: clients }, (_, index) => ({ pid: 800 + index, ppid: 500, args: '/Users/u/.local/bin/herdr' })),
  ];
  const deps: HerdrLaunchDeps = {
    async run(args) {
      calls.push([...args]);
      const [a, b, c] = args;
      if (a === 'status' && b === 'server') {
        if (windowOpened && !serverRunning) {
          pollsAfterOpen += 1;
          if (options.serverStartsAfter !== undefined && pollsAfterOpen > options.serverStartsAfter) serverRunning = true;
        }
        return serverRunning ? STATUS_RUNNING : STATUS_STOPPED;
      }
      if (!serverRunning) return err('server_not_running', 'no herdr server is running');
      if (a === 'agent' && b === 'list') return ok({ result: { type: 'agent_list', agents } });
      if (a === 'agent' && b === 'focus') return ok({ result: { type: 'agent_info' } });
      if (a === 'workspace' && b === 'create') {
        const id = `w${nextWorkspace++}`;
        return ok({ result: { type: 'workspace_created', workspace: { workspace_id: id }, root_pane: { pane_id: `${id}:p1` } } });
      }
      if (a === 'pane' && b === 'run') {
        if (options.failPaneRun) return err('pane_not_found', `pane ${c} not found`);
        ranIn.set(String(c), String(args[3]));
        return { exitCode: 0, stdout: '', stderr: '' };
      }
      if (a === 'pane' && b === 'get') {
        const agent = options.detectAgent === false || !ranIn.has(String(c)) ? undefined : 'claude';
        return ok({ result: { type: 'pane_info', pane: { pane_id: c, agent, agent_status: 'unknown' } } });
      }
      return err('unknown', args.join(' '));
    },
    async listProcesses() {
      return options.psUnavailable ? null : rows();
    },
    async openClientWindow() {
      if (options.openThrows) throw new Error('Not authorized to send Apple events to Terminal. (-1743)');
      windows += 1;
      windowOpened = true;
      clients += 1;
      if (options.serverStartsAfter === undefined) serverRunning = true;
      return { verified: true };
    },
    async activateApp(appPath) {
      activated.push(appPath);
      return true;
    },
    async sleep() {},
  };
  return { deps, calls, activated, windowCount: () => windows };
}

const request = (overrides: Partial<HerdrLaunchRequest> = {}): HerdrLaunchRequest => ({
  target: 'claude',
  cwd: '/Users/u/proj',
  agentLabel: 'Claude',
  workspaceLabel: 'proj · Claude',
  command: "'/Users/u/.local/bin/claude' --dangerously-skip-permissions",
  timing: { pollMs: 100, serverWaitMs: 1_000, agentWaitMs: 500 },
  ...overrides,
});

describe('launchInHerdr', () => {
  test('with no server it opens one Herdr window, waits, then creates the workspace and starts the agent', async () => {
    const herdr = fakeHerdr({ serverStartsAfter: 2 });
    const outcome = await launchInHerdr(herdr.deps, request());
    expect(outcome).toMatchObject({ ok: true, reused: false, paneId: 'w5:p1', workspaceId: 'w5', launchVerified: true, clientWindow: 'opened' });
    expect(herdr.windowCount()).toBe(1);
    expect(herdr.calls).toContainEqual(['workspace', 'create', '--cwd', '/Users/u/proj', '--label', 'proj · Claude', '--focus']);
    expect(herdr.calls).toContainEqual(['pane', 'run', 'w5:p1', "'/Users/u/.local/bin/claude' --dangerously-skip-permissions"]);
    // The sidecar never starts the server itself: panes would inherit its environment.
    expect(herdr.calls.some((args) => args[0] === 'server')).toBe(false);
    if (outcome.ok) expect(outcome.message).toBe('Herdr 작업공간 「proj · Claude」에서 Claude을(를) 실행했습니다.');
  });

  test('the same agent already working in the folder is focused, never prompted again', async () => {
    const herdr = fakeHerdr({
      serverRunning: true,
      clients: 1,
      agents: [{ agent: 'claude', cwd: '/Users/u/proj', pane_id: 'w2:p1', workspace_id: 'w2' }],
    });
    const outcome = await launchInHerdr(herdr.deps, request());
    expect(outcome).toMatchObject({ ok: true, reused: true, paneId: 'w2:p1', clientWindow: 'existing', launchVerified: true });
    expect(herdr.calls).toContainEqual(['agent', 'focus', 'w2:p1']);
    expect(herdr.calls.some((args) => args[0] === 'workspace' || (args[0] === 'pane' && args[1] === 'run'))).toBe(false);
    expect(herdr.windowCount()).toBe(0);
    expect(herdr.activated).toEqual(['/Applications/iTerm.app']);
  });

  test('「새 창」 skips reuse and always creates a workspace', async () => {
    const herdr = fakeHerdr({
      serverRunning: true,
      clients: 1,
      agents: [{ agent: 'claude', cwd: '/Users/u/proj', pane_id: 'w2:p1' }],
    });
    const outcome = await launchInHerdr(herdr.deps, request({ forceNew: true }));
    expect(outcome).toMatchObject({ ok: true, reused: false, paneId: 'w5:p1' });
    expect(herdr.calls.some((args) => args[0] === 'agent' && args[1] === 'list')).toBe(false);
  });

  test('a running server without any window gets one, without waiting for a server start', async () => {
    const herdr = fakeHerdr({ serverRunning: true, clients: 0 });
    const outcome = await launchInHerdr(herdr.deps, request({ target: 'terminal', agentLabel: '터미널', workspaceLabel: 'proj', command: null }));
    expect(outcome).toMatchObject({ ok: true, clientWindow: 'opened', launchVerified: null, paneId: 'w5:p1' });
    expect(herdr.windowCount()).toBe(1);
    expect(herdr.calls.some((args) => args[0] === 'pane' && args[1] === 'run')).toBe(false);
  });

  test('a server that never answers is reported, and nothing is created', async () => {
    const herdr = fakeHerdr({ serverStartsAfter: 1_000 });
    const outcome = await launchInHerdr(herdr.deps, request());
    expect(outcome).toMatchObject({ ok: false, code: 'HERDR_SERVER_NOT_STARTED', status: 504 });
    expect(herdr.calls.some((args) => args[0] === 'workspace')).toBe(false);
  });

  test('a refused Terminal automation is a failure that names the cause', async () => {
    const herdr = fakeHerdr({ openThrows: true });
    const outcome = await launchInHerdr(herdr.deps, request());
    expect(outcome).toMatchObject({ ok: false, code: 'HERDR_CLIENT_OPEN_FAILED', status: 502 });
    if (!outcome.ok) expect(outcome.error).toContain('-1743');
  });

  test('a CLI that does not match the running server stops before touching it', async () => {
    const herdr = fakeHerdr({ serverRunning: true, clients: 1 });
    const run = herdr.deps.run;
    herdr.deps.run = async (args, timeout) => (args[0] === 'status'
      ? { exitCode: 0, stdout: 'status: running\nendpoint_compatible: no\n', stderr: '' }
      : run(args, timeout));
    const outcome = await launchInHerdr(herdr.deps, request());
    expect(outcome).toMatchObject({ ok: false, code: 'HERDR_SERVER_INCOMPATIBLE', status: 409 });
    expect(herdr.calls.length).toBe(0);
  });

  test('an agent Herdr does not detect in time is sent but unverified, and says so', async () => {
    const herdr = fakeHerdr({ serverRunning: true, clients: 1, detectAgent: false });
    const outcome = await launchInHerdr(herdr.deps, request());
    expect(outcome).toMatchObject({ ok: true, reused: false, launchVerified: false });
    if (outcome.ok) expect(outcome.message).toContain('시작을 확인하지 못했습니다');
  });

  test('an unreadable process list neither opens a window nor claims one is visible', async () => {
    const herdr = fakeHerdr({ serverRunning: true, psUnavailable: true });
    const outcome = await launchInHerdr(herdr.deps, request());
    expect(outcome).toMatchObject({ ok: true, clientWindow: 'unknown' });
    expect(herdr.windowCount()).toBe(0);
    if (outcome.ok) expect(outcome.warnings[0]).toContain('herdr');
  });

  test('a failed pane command is a failure with Herdr’s own code', async () => {
    const herdr = fakeHerdr({ serverRunning: true, clients: 1, failPaneRun: true });
    const outcome = await launchInHerdr(herdr.deps, request());
    expect(outcome).toMatchObject({ ok: false, code: 'HERDR_COMMAND_FAILED' });
    if (!outcome.ok) expect(outcome.error).toContain('pane_not_found');
  });

  test('「client」 only brings the window up', async () => {
    const herdr = fakeHerdr({ serverRunning: true, clients: 1 });
    const outcome = await launchInHerdr(herdr.deps, request({ target: 'client', command: null }));
    expect(outcome).toMatchObject({ ok: true, reused: true, paneId: null, message: 'Herdr 창을 앞으로 가져왔습니다.' });
    expect(herdr.calls).toEqual([['status', 'server']]);
  });
});

describe('Herdr host helpers', () => {
  test('the CLI environment keeps HOME and PATH, not the sidecar tokens or another Herdr session', () => {
    const env = herdrCliEnv('/Users/u/.local/bin/herdr', {
      HOME: '/Users/u',
      USER: 'u',
      PATH: '/somewhere',
      XDG_CONFIG_HOME: '/Users/u/.cfg',
      PORTMGR_COMPUTER_USE_FD: '7',
      CLAUDECODE: '1',
      HERDR_SESSION: 'other',
      HERDR_SOCKET_PATH: '/tmp/x.sock',
    });
    expect(env).toEqual({
      HOME: '/Users/u',
      USER: 'u',
      PATH: '/Users/u/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
      XDG_CONFIG_HOME: '/Users/u/.cfg',
    });
  });

  test('the Terminal script quotes paths for both AppleScript and the shell', () => {
    expect(herdrClientWindowScript(`/Users/A "B"/it's/herdr`)).toBe(
      'tell application "Terminal"\n  activate\n  do script "exec \'/Users/A \\"B\\"/it\'\\\\\'\'s/herdr\'"\nend tell',
    );
  });

  test('only an executable file counts as the CLI', () => {
    const dir = mkdtempSync(join(tmpdir(), 'herdr-cli-'));
    try {
      const plain = join(dir, 'plain');
      const exec = join(dir, 'exec');
      mkdirSync(plain);
      mkdirSync(exec);
      writeFileSync(join(plain, 'herdr'), '#!/bin/sh\n');
      writeFileSync(join(exec, 'herdr'), '#!/bin/sh\n');
      chmodSync(join(exec, 'herdr'), 0o755);
      expect(resolveHerdrCli(join(dir, 'home'), `${plain}:${exec}`)).toBe(join(exec, 'herdr'));
      expect(resolveHerdrCli(join(dir, 'home'), plain)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Herdr in the header terminal choices', () => {
  test('it is a macOS choice with no --bg or tmux toggle, and reuses an agent already running', () => {
    expect(terminalAppChoices(false)).toContain('herdr');
    expect(terminalAppChoices(true)).not.toContain('herdr');
    expect(isClaudeBgAvailable('herdr')).toBe(false);
    expect(tmuxReach('herdr', true)).toBe('none');
    expect(terminalOptionDefaults('herdr')).toEqual({ bgMode: false, tmuxMode: false, bypassPermissions: true });
    const policy = describeAgentLaunchPolicy({ terminalApp: 'herdr', tmuxMode: true });
    expect(policy.surface).toBe('herdr');
    expect(policy.reuse).toBe('reuse-or-new');
    expect(policy.summary).toContain('Herdr');
  });

  // 2026-12-01: a team member may now run in Herdr (TUI) or the Herdr app on a Mac — the same launchers, never on Windows.
  test('a team offers Herdr and the Herdr app on a Mac only', () => {
    expect(teamLaunchSurfacesFor(false)).toContain('herdr');
    expect(teamLaunchSurfacesFor(false)).toContain('herdr-app');
    expect(teamLaunchSurfacesFor(true)).not.toContain('herdr');
  });
});
