/**
 * Real Herdr, isolated: HERDR_TEST_BIN=/path/to/herdr bun test tests/herdr-launch.integration.test.ts
 *
 * The server and its socket live under a temporary HOME, the client window is a private tmux
 * server, and the "agent" is a script named `claude` — no real agent, account or ~/.config/herdr
 * is touched. Skipped when HERDR_TEST_BIN or tmux is missing (Herdr is not installed by default).
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchInHerdr, type HerdrLaunchDeps } from '../src/herdrLaunch';
import { createHerdrCliRunner, listProcessesWithPs } from '../src/herdrLaunchHost';

const bin = process.env.HERDR_TEST_BIN ?? '';
const tmux = Bun.which('tmux');
const enabled = Boolean(bin && tmux);

describe.skipIf(!enabled)('launchInHerdr against a real Herdr', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hdr-')));
  const project = join(home, 'project');
  const fakeBin = join(home, 'bin');
  const tmuxSocket = `atz-herdr-${process.pid}`;
  mkdirSync(project);
  mkdirSync(fakeBin);
  writeFileSync(join(fakeBin, 'claude'), '#!/bin/bash\nprintf "fake claude ready\\n> "\nsleep 120\n');
  chmodSync(join(fakeBin, 'claude'), 0o755);
  const env = { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', USER: process.env.USER ?? 'user', LANG: 'en_US.UTF-8', TERM: 'xterm-256color' };
  const run = createHerdrCliRunner(bin, env);
  let windows = 0;
  const deps: HerdrLaunchDeps = {
    run,
    listProcesses: listProcessesWithPs,
    async openClientWindow() {
      windows += 1;
      const child = Bun.spawn([tmux!, '-L', tmuxSocket, 'new-session', '-d', '-s', 'client', '-x', '160', '-y', '45',
        'env', '-i', `HOME=${home}`, 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', 'TERM=xterm-256color', 'SHELL=/bin/zsh', `USER=${env.USER}`, bin]);
      await child.exited;
      if (child.exitCode !== 0) throw new Error(`tmux exit ${child.exitCode}`);
      return { verified: true };
    },
    activateApp: async () => false,
    sleep: (ms) => Bun.sleep(ms),
  };

  afterAll(async () => {
    await run(['server', 'stop'], 8_000).catch(() => undefined);
    Bun.spawnSync([tmux!, '-L', tmuxSocket, 'kill-server']);
    rmSync(home, { recursive: true, force: true });
  });

  test('starts the server through a client window, runs the agent once and reuses it on the second click', async () => {
    const request = {
      target: 'claude' as const,
      cwd: project,
      agentLabel: 'Claude',
      workspaceLabel: 'project · Claude',
      command: join(fakeBin, 'claude'),
      timing: { serverWaitMs: 20_000, agentWaitMs: 15_000 },
    };
    const first = await launchInHerdr(deps, request);
    expect(first).toMatchObject({ ok: true, reused: false, launchVerified: true, clientWindow: 'opened' });
    expect(windows).toBe(1);

    const second = await launchInHerdr(deps, request);
    expect(second).toMatchObject({ ok: true, reused: true, clientWindow: 'existing' });
    if (first.ok && second.ok) expect(second.paneId).toBe(first.paneId);
    expect(windows).toBe(1);

    const listed = await run(['workspace', 'list'], 8_000);
    const workspaces = JSON.parse(listed.stdout).result.workspaces as Array<{ label: string }>;
    expect(workspaces.filter((workspace) => workspace.label === 'project · Claude')).toHaveLength(1);
  }, 60_000);
});
