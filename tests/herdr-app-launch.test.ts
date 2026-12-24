import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  findHerdrAppSpace,
  herdrAppCandidates,
  openInHerdrApp,
  parseHerdrAppCommand,
  parseHerdrAppSpaces,
  type HerdrAppCliResult,
  type HerdrAppDeps,
} from '../src/herdrAppLaunch';
import {
  HERDR_MANIFEST_URL,
  HerdrInstallError,
  herdrInstallTarget,
  installHerdr,
  parseHerdrManifest,
  type HerdrInstallDeps,
} from '../src/herdrInstall';
import { placeExecutableNoClobber } from '../src/herdrLaunchHost';

const ok = (value: unknown): HerdrAppCliResult => ({ exitCode: 0, stdout: JSON.stringify(value), stderr: '' });
const noWindow: HerdrAppCliResult = { exitCode: 2, stdout: '', stderr: 'herdr-app: no Herdr window at /tmp/x.sock' };

/** A fake `herdr-app` CLI with the window state measured on Herdr 0.1.13 (2026-11-06). */
function fakeHerdrApp(opts: { windowAfterPolls?: number; spaces?: any[]; failNew?: string; hideNewTerminal?: boolean; agentNeverSeen?: boolean; appRunning?: boolean | null } = {}) {
  const calls: string[][] = [];
  let polls = opts.windowAfterPolls ?? 0;
  const spaces: any[] = structuredClone(opts.spaces ?? []);
  let launched = 0;
  let activated = 0;
  let n = 0;
  const deps: HerdrAppDeps = {
    cli: async args => {
      calls.push([...args]);
      if (polls > 0 && launched === 0) return noWindow;
      if (polls > 0) { polls -= 1; return noWindow; }
      if (args[0] === 'ls') return ok({ spaces });
      if (args[0] !== 'do') return { exitCode: 1, stdout: '', stderr: 'unknown' };
      const body = JSON.parse(args[2] ?? '{}');
      if (args[1] === 'space.new') {
        // Herdr answers a failure with JSON and exit 0; nothing is left behind.
        if (opts.failNew) return { exitCode: 0, stdout: JSON.stringify({ error: opts.failNew }), stderr: '' };
        n += 1;
        const terminal = `t${n}`;
        // Herdr names a recognised agent in `app` (measured: `claude-code`); a plain shell has none.
        const app = body.argv && !opts.agentNeverSeen ? 'claude-code' : null;
        spaces.push({ id: `s${n}`, name: body.name, folder: body.folder, machine: null,
          tabs: [{ tab: `tab${n}`, terminals: opts.hideNewTerminal ? [] : [{ terminal, app }] }] });
        return ok({ space: `s${n}`, tab: `tab${n}`, terminal });
      }
      if (args[1] === 'tab.new') {
        const space = spaces.find(s => s.id === body.space);
        if (!space) return ok({ error: 'no such space' });
        n += 1;
        space.tabs.push({ tab: `tab${n}`, terminals: [{ terminal: `t${n}`, app: opts.agentNeverSeen ? null : 'claude-code' }] });
        return ok({ space: space.id, tab: `tab${n}`, terminal: `t${n}` });
      }
      if (args[1] === 'space.select' || args[1] === 'tab.select') return ok({});
      return { exitCode: 1, stdout: '', stderr: 'unknown command' };
    },
    launchApp: async () => { launched += 1; return true; },
    activateApp: async () => { activated += 1; return true; },
    ...(opts.appRunning === undefined ? {} : { appRunning: async () => opts.appRunning! }),
    realpath: path => path === '/Users/me/link' ? '/Users/me/proj' : null,
    sleep: async () => {},
  };
  return { deps, calls, spaces, get launched() { return launched; }, get activated() { return activated; } };
}

const request = (overrides: Partial<Parameters<typeof openInHerdrApp>[1]> = {}) => ({
  cwd: '/Users/me/proj', spaceName: 'proj', tabName: 'Claude', argv: ['/bin/sh', '-c', 'claude'],
  timing: { readyTimeoutMs: 50, pollMs: 1, agentWaitMs: 5 }, ...overrides,
});

describe('Herdr app launch', () => {
  test('candidates are /Applications then ~/Applications', () => {
    expect(herdrAppCandidates('/Users/me/')).toEqual(['/Applications/Herdr.app', '/Users/me/Applications/Herdr.app']);
  });

  test('no window: starts the app, waits for it, then makes a space with the agent', async () => {
    const herdr = fakeHerdrApp({ windowAfterPolls: 2 });
    const outcome = await openInHerdrApp(herdr.deps, request());
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(herdr.launched).toBe(1);
    expect(outcome.launchedApp).toBe(true);
    expect(outcome.reusedSpace).toBe(false);
    expect(outcome.verified).toBe(true);
    const made = herdr.calls.find(c => c[1] === 'space.new')!;
    expect(JSON.parse(made[2]!)).toEqual({ name: 'proj', folder: '/Users/me/proj', machine: '', argv: ['/bin/sh', '-c', 'claude'], tab: 'Claude' });
    expect(herdr.activated).toBe(1);
  });

  test('the first instruction travels with the space Herdr makes, and only where an agent reads it', async () => {
    const herdr = fakeHerdrApp();
    const outcome = await openInHerdrApp(herdr.deps, request({ task: '이 워크트리의 빌드 실패 원인을 찾아 줘' }));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    // Herdr's own documented field, in the same command that creates the folder's space and its terminal.
    expect(JSON.parse(herdr.calls.find(c => c[1] === 'space.new')![2]!)).toEqual({
      name: 'proj', folder: '/Users/me/proj', machine: '', argv: ['/bin/sh', '-c', 'claude'], tab: 'Claude',
      task: '이 워크트리의 빌드 실패 원인을 찾아 줘',
    });
    expect(outcome.taskApplied).toBe('sent');
    // Herdr taking it is not the agent reading it: the receipt says where that is confirmed.
    expect(outcome.taskNote).toContain('Herdr 창에서 확인');

    // The folder's existing space with a new tab carries it the same way.
    const reuse = fakeHerdrApp({ spaces: [{ id: 's9', name: 'proj', folder: '/Users/me/proj', machine: null, tabs: [{ tab: 'tab9', terminals: [] }] }] });
    const second = await openInHerdrApp(reuse.deps, request({ task: '이어서 검토해 줘' }));
    expect(second.ok && second.taskApplied).toBe('sent');
    expect(JSON.parse(reuse.calls.find(c => c[1] === 'tab.new')![2]!).task).toBe('이어서 검토해 줘');

    // Opening only the folder's space starts no agent, so it says the instruction was not delivered.
    const shellOnly = fakeHerdrApp();
    const plain = await openInHerdrApp(shellOnly.deps, request({ argv: null, tabName: null, task: '읽을 사람이 없다' }));
    expect(plain.ok).toBe(true);
    if (!plain.ok) return;
    expect(plain.taskApplied).toBe(false);
    expect(plain.taskNote).toContain('전달하지 않았습니다');
    expect(shellOnly.calls.filter(c => c[1] === 'space.new').every(c => JSON.parse(c[2]!).task === undefined)).toBe(true);
  });

  test('macOS still holding the first run is a wait for the person, not a failed launch', async () => {
    // `open` succeeded, the window never answered and the app's process never started: macOS has the confirmation.
    const waiting = fakeHerdrApp({ windowAfterPolls: Number.POSITIVE_INFINITY, appRunning: false });
    const outcome = await openInHerdrApp(waiting.deps, request({ task: '확인 뒤 이어서' }));
    expect(outcome).toMatchObject({ ok: false, code: 'HERDR_APP_CONFIRM_PENDING', status: 409 });
    if (outcome.ok) return;
    expect(outcome.error).toContain('처음 실행 확인 창');
    // Nothing was created and nothing was sent, so the same press may continue the same request.
    expect(waiting.calls.some(c => c[1] === 'space.new' || c[1] === 'tab.new')).toBe(false);
    expect(outcome.error).toContain('지시도 보내지 않았습니다');

    // An app that did start but shows no window is the existing readiness wait, and an unreadable process list
    // never upgrades a guess into a claim about macOS.
    for (const appRunning of [true, null] as const)
      expect(await openInHerdrApp(fakeHerdrApp({ windowAfterPolls: Number.POSITIVE_INFINITY, appRunning }).deps, request()))
        .toMatchObject({ ok: false, code: 'HERDR_APP_NOT_READY', status: 504 });
  });

  test('a window that never appears is "not ready", not a launch success', async () => {
    const herdr = fakeHerdrApp({ windowAfterPolls: Number.POSITIVE_INFINITY });
    const outcome = await openInHerdrApp(herdr.deps, request());
    expect(outcome).toMatchObject({ ok: false, code: 'HERDR_APP_NOT_READY', status: 504 });
  });

  test('the folder already has a space: a new tab there, never a second space', async () => {
    const herdr = fakeHerdrApp({ spaces: [{ id: 'mine', name: 'proj', folder: '/Users/me/link', machine: null, tabs: [] }] });
    const outcome = await openInHerdrApp(herdr.deps, request());
    expect(outcome.ok && outcome.reusedSpace).toBe(true);
    expect(herdr.calls.some(c => c[1] === 'space.new')).toBe(false);
    expect(JSON.parse(herdr.calls.find(c => c[1] === 'tab.new')![2]!)).toMatchObject({ space: 'mine', folder: '/Users/me/proj', name: 'Claude' });
    expect(outcome.ok && outcome.message).toContain('새 탭으로');
  });

  test('a space on another machine is not this folder', () => {
    const spaces = parseHerdrAppSpaces(ok({ spaces: [{ id: 'remote', folder: '/Users/me/proj', machine: 'box', tabs: [] }] }))!;
    expect(findHerdrAppSpace(spaces, '/Users/me/proj', () => null)).toBeNull();
  });

  test('nothing to run and the space exists: only shows it', async () => {
    const herdr = fakeHerdrApp({ spaces: [{ id: 'mine', name: 'proj', folder: '/Users/me/proj/', machine: null, tabs: [] }] });
    const outcome = await openInHerdrApp(herdr.deps, request({ argv: null, tabName: null }));
    expect(outcome.ok && outcome.space).toBe('mine');
    expect(herdr.calls.filter(c => c[0] === 'do').map(c => c[1])).toEqual(['space.select']);
  });

  test('「새 공간」 makes a new space even when one exists', async () => {
    const herdr = fakeHerdrApp({ spaces: [{ id: 'mine', name: 'proj', folder: '/Users/me/proj', machine: null, tabs: [] }] });
    const outcome = await openInHerdrApp(herdr.deps, request({ forceNew: true }));
    expect(outcome.ok && outcome.reusedSpace).toBe(false);
    expect(herdr.calls.some(c => c[1] === 'space.new')).toBe(true);
  });

  test('a JSON error with exit 0 is a failure', async () => {
    const herdr = fakeHerdrApp({ failNew: 'folder does not exist' });
    const outcome = await openInHerdrApp(herdr.deps, request());
    expect(outcome).toMatchObject({ ok: false, code: 'HERDR_APP_FAILED' });
    expect(!outcome.ok && outcome.error).toContain('folder does not exist');
    expect(parseHerdrAppCommand({ exitCode: 0, stdout: '{"error":"x"}', stderr: '' })).toEqual({ ok: false, error: 'x', refused: true });
  });

  test('a terminal the window does not show is reported unverified', async () => {
    const herdr = fakeHerdrApp({ hideNewTerminal: true });
    const outcome = await openInHerdrApp(herdr.deps, request());
    expect(outcome.ok && outcome.verified).toBe(false);
    expect(outcome.ok && outcome.message).toContain('확인하지 못했습니다');
  });

  test('a started agent Herdr never recognises is unverified, with its own message', async () => {
    const herdr = fakeHerdrApp({ agentNeverSeen: true });
    const outcome = await openInHerdrApp(herdr.deps, request());
    expect(outcome.ok && outcome.verified).toBe(false);
    expect(outcome.ok && outcome.warnings.join(' ')).toContain('Claude 명령을 보냈지만');
  });

  test('a plain shell needs no agent to be verified', async () => {
    const herdr = fakeHerdrApp();
    const outcome = await openInHerdrApp(herdr.deps, request({ argv: null, tabName: null }));
    expect(outcome.ok && outcome.verified).toBe(true);
  });

  test('the space list carries which terminals run a recognised agent', () => {
    const spaces = parseHerdrAppSpaces(ok({ spaces: [{ id: 's', folder: '/p', machine: null, tabs: [{ terminals: [
      { terminal: 't1', app: null }, { terminal: 't2', app: 'claude-code' }] }] }] }))!;
    expect(spaces[0]).toMatchObject({ terminals: ['t1', 't2'], detected: ['t2'] });
  });

  test('an unreadable space list stops before changing anything', async () => {
    const herdr = fakeHerdrApp();
    herdr.deps.cli = async () => ({ exitCode: 0, stdout: 'not json', stderr: '' });
    expect(await openInHerdrApp(herdr.deps, request())).toMatchObject({ ok: false, code: 'HERDR_APP_UNREADABLE' });
  });
});

const SHA = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const binary = new TextEncoder().encode('#!/bin/sh\necho "herdr 0.9.5"\n');
const manifest = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  version: '0.9.5',
  assets: { 'macos-aarch64': 'https://github.com/herdrdev/herdr/releases/download/v0.9.5/herdr-macos-aarch64' },
  sha256: { 'macos-aarch64': SHA(binary) },
  ...overrides,
});

function installDeps(opts: { manifest?: string; bytes?: Uint8Array; placed?: 'placed' | 'exists'; version?: string | null } = {}) {
  const fetched: string[] = [];
  let placedBytes: Uint8Array | null = null;
  const deps: HerdrInstallDeps = {
    fetchBytes: async url => {
      fetched.push(url);
      if (url === HERDR_MANIFEST_URL) return new TextEncoder().encode(opts.manifest ?? manifest());
      return opts.bytes ?? binary;
    },
    placeExecutable: async (_destination, bytes) => { placedBytes = bytes; return opts.placed ?? 'placed'; },
    version: async () => opts.version === undefined ? 'herdr 0.9.5' : opts.version,
  };
  return { deps, fetched, get placedBytes() { return placedBytes; } };
}
const input = { target: 'macos-aarch64', destination: '/Users/me/.local/bin/herdr', expectedVersion: '0.9.5' };

describe('herdr install from the app', () => {
  test('targets: macOS only', () => {
    expect(herdrInstallTarget('darwin', 'arm64')).toBe('macos-aarch64');
    expect(herdrInstallTarget('darwin', 'x64')).toBe('macos-x86_64');
    expect(herdrInstallTarget('linux', 'x64')).toBeNull();
    expect(herdrInstallTarget('win32', 'x64')).toBeNull();
  });

  test('installs the confirmed release after its SHA-256 matches', async () => {
    const run = installDeps();
    expect(await installHerdr(run.deps, input)).toEqual({ version: '0.9.5', path: input.destination, outcome: 'installed' });
    expect(run.fetched).toEqual([HERDR_MANIFEST_URL, 'https://github.com/herdrdev/herdr/releases/download/v0.9.5/herdr-macos-aarch64']);
    expect(run.placedBytes).toEqual(binary);
  });

  test('the asset must be one of Herdr\'s own GitHub releases', () => {
    for (const url of [
      'https://example.com/herdr',
      'https://github.com/someone/herdr/releases/download/v1/herdr',
      'https://github.com/herdrdev/herdr/releases/download/v1/../../x/herdr',
      'https://github.com/herdrdev/herdr/releases/download/v1/herdr?x=1',
    ]) {
      expect(() => parseHerdrManifest(manifest({ assets: { 'macos-aarch64': url } }), 'macos-aarch64')).toThrow(HerdrInstallError);
    }
  });

  test('a bad version or checksum field is a manifest error', () => {
    expect(() => parseHerdrManifest(manifest({ version: 'latest' }), 'macos-aarch64')).toThrow(/버전/);
    expect(() => parseHerdrManifest(manifest({ sha256: { 'macos-aarch64': 'abc' } }), 'macos-aarch64')).toThrow(/SHA-256/);
    expect(() => parseHerdrManifest('{', 'macos-aarch64')).toThrow(HerdrInstallError);
    expect(() => parseHerdrManifest(manifest(), 'macos-x86_64')).toThrow(HerdrInstallError);
  });

  test('a release published after the confirmation is not installed silently', async () => {
    const run = installDeps({ manifest: manifest({ version: '0.9.6' }) });
    await expect(installHerdr(run.deps, input)).rejects.toMatchObject({ code: 'HERDR_INSTALL_VERSION_CHANGED' });
    expect(run.fetched).toEqual([HERDR_MANIFEST_URL]);
  });

  test('a checksum mismatch writes nothing', async () => {
    const run = installDeps({ bytes: new TextEncoder().encode('tampered') });
    await expect(installHerdr(run.deps, input)).rejects.toMatchObject({ code: 'HERDR_INSTALL_CHECKSUM' });
    expect(run.placedBytes).toBeNull();
  });

  test('a herdr already in place is kept and reported', async () => {
    const run = installDeps({ placed: 'exists', version: 'herdr 0.9.4' });
    expect(await installHerdr(run.deps, input)).toEqual({ version: '0.9.4', path: input.destination, outcome: 'already-there' });
  });

  test('a binary that does not answer --version is a failure', async () => {
    await expect(installHerdr(installDeps({ version: null }).deps, input)).rejects.toMatchObject({ code: 'HERDR_INSTALL_VERIFY' });
  });

  test('placeExecutableNoClobber: places an executable once, never over an existing file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'herdr-place-'));
    try {
      const destination = join(dir, 'bin', 'herdr');
      expect(await placeExecutableNoClobber(destination, binary)).toBe('placed');
      expect(statSync(destination).mode & 0o111).not.toBe(0);
      writeFileSync(destination, 'mine');
      expect(await placeExecutableNoClobber(destination, binary)).toBe('exists');
      expect(readFileSync(destination, 'utf8')).toBe('mine');
      const { readdirSync } = await import('node:fs');
      expect(readdirSync(join(dir, 'bin'))).toEqual(['herdr']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Herdr panes run the agent itself, never the effort wrapper', () => {
  test('the command line is the executable and its bypass flag', async () => {
    const { herdrAgentCommandLine } = await import('../src/herdrLaunch');
    expect(herdrAgentCommandLine('/Users/me/.local/bin/claude', null)).toBe('/Users/me/.local/bin/claude');
    expect(herdrAgentCommandLine('/Users/me/.local/bin/claude', '--dangerously-skip-permissions'))
      .toBe('/Users/me/.local/bin/claude --dangerously-skip-permissions');
    expect(herdrAgentCommandLine("/Users/my app/it's/codex", null)).toBe(`'/Users/my app/it'\\''s/codex'`);
  });

  // 2026-11-06, installed app: Claude ran inside the wrapper's own PTY, so Herdr saw only `agentstoz-api-sidecar`,
  // the launch read "not confirmed", a second press could not reuse the pane and Herdr's sidebar had no agent state.
  // That measurement was the `herdr` TUI (`pane get`, `agent list`). The Herdr app is another product: herdr-core takes the
  // status the program reports itself (OSC 7501), which the host passes through byte for byte (tests/external-cli-effort.test.ts),
  // so since 2026-12-12 the app's tabs run the agent inside the host (herdrAppAgentArgv) and only the TUI stays outside it.
  test('the Herdr TUI route builds its command with herdrAgentCommandLine alone; the Herdr app route wraps that same line', () => {
    const source = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');
    const start = source.indexOf('if (url.pathname === "/api/open-herdr-agent"');
    const app = source.indexOf('if (url.pathname === "/api/open-herdr-app"');
    const end = source.indexOf('if (url.pathname === "/api/herdr/install"');
    expect(start).toBeGreaterThan(0);
    expect(app).toBeGreaterThan(start);
    expect(end).toBeGreaterThan(app);
    const tui = source.slice(start, app), appRoute = source.slice(app, end);
    expect(tui.match(/herdrAgentCommandLine\(/g)?.length).toBe(1);
    expect(tui).not.toMatch(/\bagentCli\(/);
    expect(tui).not.toContain('externalCliEffort');
    expect(tui).not.toContain('herdrAppEffortLine');
    expect(appRoute).not.toMatch(/herdrAgentCommandLine\(/);
    expect(appRoute).toContain('herdrAppAgentArgv({executable: resolveAgentBin(agentKind)');
    expect(appRoute).toContain('herdrAppEffortLine(agentKind, command)');
  });
});
