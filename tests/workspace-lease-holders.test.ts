import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireWorkspaceLease, WorkspaceLeaseError } from '../src/workspaceLease';
import { createWorkspaceLeaseHolderRegistry } from '../src/workspaceLeaseHolders';
import { workspaceLeaseMessage } from '../src/workspaceLeaseMessage';

const roots: string[] = [];
const children: Bun.Subprocess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    try { child.kill(); } catch {}
    await child.exited.catch(() => undefined);
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function mustGit(cwd: string, ...args: string[]): void {
  const result = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agentstoz-lease-holders-')));
  roots.push(root);
  const main = join(root, 'main');
  const linked = join(root, 'feature-a');
  mkdirSync(main);
  mustGit(main, 'init', '-q', '-b', 'main');
  writeFileSync(join(main, 'README.md'), 'holder fixture\n');
  mustGit(main, 'add', 'README.md');
  mustGit(main, '-c', 'user.name=Lease Holder Tests', '-c', 'user.email=lease-holder@example.invalid', 'commit', '-qm', 'initial');
  mustGit(main, 'worktree', 'add', '-q', '-b', 'task/feature-a', linked);
  const appData = join(root, 'app-data');
  mkdirSync(appData);
  return { main, linked, appData };
}

async function busyError(workspacePath: string, appDataDir: string): Promise<WorkspaceLeaseError> {
  try {
    const lease = await acquireWorkspaceLease({ workspacePath, appDataDir, attempts: 1, retryMs: 0 });
    lease.release();
  } catch (error) {
    if (error instanceof WorkspaceLeaseError) return error;
    throw error;
  }
  throw new Error('expected the lease to be busy');
}

describe('workspace lease holder registry (display only)', () => {
  test('names an in-app holder on a sibling worktree, its job and how long it has held the lease', async () => {
    const { main, linked, appData } = fixture();
    let clock = 1_000_000;
    const registry = createWorkspaceLeaseHolderRegistry({ appDataDir: appData, now: () => clock });
    const lease = await acquireWorkspaceLease({ workspacePath: linked, appDataDir: appData });
    registry.record(lease, 'manual session-end');
    try {
      clock += 7_500;
      const error = await busyError(main, appData);
      expect(error.code).toBe('WORKSPACE_LEASE_BUSY');
      registry.explainBusy(error, main);
      const holder = registry.holderOf(error);
      expect(holder).toEqual({
        origin: 'this-app', purpose: 'manual session-end', heldForMs: 7_500, worktreeName: 'feature-a',
      });
      expect(workspaceLeaseMessage(error.code, holder)).toContain('「장기기억 저장」 중입니다(7초째 · 워크트리 feature-a)');
      // The same folder needs no worktree name.
      expect(registry.describe(linked)).toMatchObject({ origin: 'this-app', worktreeName: null });
      // Display data never carries the owner token or an absolute path.
      expect(JSON.stringify(holder)).not.toMatch(/[0-9a-f]{32}/u);
      expect(JSON.stringify(holder)).not.toContain(appData);
    } finally {
      registry.forget(lease);
      expect(lease.release()).toBe(true);
    }
    // After release there is no holder to name, so a refusal falls back to the plain sentence.
    expect(registry.describe(main)).toBeNull();
  });

  test('a lease released without forget() is not named as a running job', async () => {
    const { main, appData } = fixture();
    const registry = createWorkspaceLeaseHolderRegistry({ appDataDir: appData });
    const lease = await acquireWorkspaceLease({ workspacePath: main, appDataDir: appData });
    registry.record(lease, 'remote refresh (git fetch)');
    expect(lease.release()).toBe(true);
    expect(registry.describe(main)).toBeNull();
  });

  test('a holder in another process is described by PID and liveness only', async () => {
    const { main, appData } = fixture();
    const moduleUrl = new URL('../src/workspaceLease.ts', import.meta.url).href;
    const child = Bun.spawn([process.execPath, '-e', `
      import { acquireWorkspaceLease } from ${JSON.stringify(moduleUrl)};
      await acquireWorkspaceLease({ workspacePath: process.env.WORKSPACE_PATH, appDataDir: process.env.APP_DATA_DIR, deadOwnerRecoveryClass: 'manual' });
      process.stdout.write('held\\n');
      await new Promise(() => {});
    `], { env: { ...process.env, WORKSPACE_PATH: main, APP_DATA_DIR: appData }, stdout: 'pipe', stderr: 'pipe' });
    children.push(child);
    const reader = child.stdout.getReader();
    const { value } = await reader.read();
    expect(new TextDecoder().decode(value)).toContain('held');

    const registry = createWorkspaceLeaseHolderRegistry({ appDataDir: appData });
    const error = await busyError(main, appData);
    registry.explainBusy(error, main);
    expect(registry.holderOf(error)).toEqual({ origin: 'other-process', pid: child.pid, alive: true, recoveryClass: 'manual' });
    expect(workspaceLeaseMessage(error.code, registry.holderOf(error))).toContain(`PID ${child.pid}`);
  });

  test('only a busy refusal gets a holder; other codes keep their own text', () => {
    const { main, appData } = fixture();
    const registry = createWorkspaceLeaseHolderRegistry({ appDataDir: appData });
    const recovery = new WorkspaceLeaseError('WORKSPACE_LEASE_RECOVERY_REQUIRED', 'x');
    registry.explainBusy(recovery, main);
    expect(registry.holderOf(recovery)).toBeUndefined();
    const shutdown = new WorkspaceLeaseError('WORKSPACE_LEASE_BUSY', 'closing');
    registry.explain(shutdown, { origin: 'shutdown' });
    registry.explainBusy(shutdown, main);
    expect(registry.holderOf(shutdown)).toEqual({ origin: 'shutdown' });
  });
});
