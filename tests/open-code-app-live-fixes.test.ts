import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitForHermesDesktopLaunch } from '../src/hermesDesktopReadyReceipt';
import { codexDesktopUsesAppServerProjects, ensureCodexDesktopRegistration } from '../src/codexDesktopProjectBinding';
import { reconcileCodexBackendProject, CodexBackendProjectInventoryError } from '../src/codexProjectRegistry';
import { acquireForegroundScreenLease } from '../src/foregroundScreenLease';

// Findings of the 2026-12-01 live open_code_app test (installed build 3414).

function clock() {
  let now = 0;
  return { now: () => now, sleep: async (ms: number) => { now += ms; } };
}

test('Hermes: a receipt from the live backend is verified', async () => {
  const c = clock();
  expect(await waitForHermesDesktopLaunch({ ...c, receiptPort: () => (c.now() >= 1_000 ? 4242 : null), receiverPid: () => 7,
    childAlive: () => true, pidAlive: () => true, backendAnswers: async port => port === 4242 })).toBe('verified');
});

test('Hermes: a project Desktop that attached to the running gateway (no receipt) is running, not failed', async () => {
  const c = clock();
  const verdict = await waitForHermesDesktopLaunch({ ...c, receiptPort: () => null, receiverPid: () => 7,
    childAlive: () => true, pidAlive: () => true, backendAnswers: async () => true });
  expect(verdict).toBe('running-unconfirmed');
  // It waits for the receiver to stay up for the settle window, well inside the old 30 s timeout.
  expect(c.now()).toBeGreaterThanOrEqual(20_000);
  expect(c.now()).toBeLessThan(30_000);
});

test('Hermes: no launcher and no project receiver fails; a receiver that keeps restarting never settles early', async () => {
  const c = clock();
  expect(await waitForHermesDesktopLaunch({ ...c, receiptPort: () => null, receiverPid: () => null,
    childAlive: () => false, pidAlive: () => false, backendAnswers: async () => true })).toBe('failed');
  const d = clock();
  let pid = 100;
  expect(await waitForHermesDesktopLaunch({ ...d, receiptPort: () => null, receiverPid: () => (pid += 1),
    childAlive: () => true, pidAlive: () => true, backendAnswers: async () => true, timeoutMs: 5_000 })).toBe('running-unconfirmed');
  expect(d.now()).toBeGreaterThanOrEqual(5_000);
  const e = clock();
  expect(await waitForHermesDesktopLaunch({ ...e, receiptPort: () => null, receiverPid: () => null,
    childAlive: () => true, pidAlive: () => true, backendAnswers: async () => true, timeoutMs: 2_000 })).toBe('failed');
});

const folderPath = '/Users/test/product/AgentsToZ-Workroom-QA';
const migrated = { 'local-projects': {}, 'electron-owner-value:app-server-projects-migration-by-host:abc': { 'local:/Users/test/.codex': { version: 1, projectsMigrated: true } } };

test('Codex: the migrated desktop is detected from its own migration record only', () => {
  expect(codexDesktopUsesAppServerProjects(migrated)).toBe(true);
  expect(codexDesktopUsesAppServerProjects({ 'local-projects': {} })).toBe(false);
  expect(codexDesktopUsesAppServerProjects({ 'electron-owner-value:app-server-projects-migration-by-host:abc': { 'local:/x': { projectsMigrated: false } } })).toBe(false);
  expect(codexDesktopUsesAppServerProjects({ 'electron-owner-value:app-server-projects-migration-by-host:abc': { 'ssh:box': { projectsMigrated: true } } })).toBe(false);
});

test('Codex migrated: never creates a project; opens the folder and accepts the desktop\'s single new project', async () => {
  const c = clock();
  const calls: Array<boolean | undefined> = [];
  let opened = false;
  const project = await ensureCodexDesktopRegistration({ ...c, folderPath, read: () => migrated,
    registerBackend: async options => {
      calls.push(options?.create);
      if (!opened) throw new CodexBackendProjectInventoryError('absent');
      return { backendRegistered: true, backendProjectId: 'desktop-made' };
    },
    openFolder: async () => { opened = true; } });
  expect(project).toEqual({ projectId: 'desktop-made', hostId: 'local', folderPath, backendProjectId: 'desktop-made' });
  expect(calls.every(create => create === false)).toBe(true);
});

test('Codex migrated: an already listed project is reused without opening; two projects for one folder are refused by name', async () => {
  const c = clock();
  let opens = 0;
  const reuse = await ensureCodexDesktopRegistration({ ...c, folderPath, read: () => migrated,
    registerBackend: async () => ({ backendRegistered: true, backendProjectId: 'only' }), openFolder: async () => { opens++; } });
  expect(reuse.projectId).toBe('only'); expect(opens).toBe(0);
  await expect(ensureCodexDesktopRegistration({ ...c, folderPath, read: () => migrated,
    registerBackend: async () => { throw new CodexBackendProjectInventoryError('ambiguous'); }, openFolder: async () => { opens++; } }))
    .rejects.toMatchObject({ code: 'CODEX_PROJECT_AMBIGUOUS' });
  expect(opens).toBe(0);
  // Legacy desktop: the same duplicate is still named, not reported as an unavailable API.
  await expect(ensureCodexDesktopRegistration({ ...c, folderPath, read: () => ({ 'local-projects': {} }),
    registerBackend: async () => { throw new CodexBackendProjectInventoryError('ambiguous'); }, openFolder: async () => { opens++; } }))
    .rejects.toMatchObject({ code: 'CODEX_PROJECT_AMBIGUOUS' });
});

test('Codex migrated: a desktop that never adds the folder ends pending, with nothing created by us', async () => {
  const c = clock();
  let creates = 0;
  await expect(ensureCodexDesktopRegistration({ ...c, folderPath, read: () => migrated, timeoutMs: 3_000,
    registerBackend: async options => { if (options?.create !== false) creates++; throw new CodexBackendProjectInventoryError('absent'); },
    openFolder: async () => {} })).rejects.toMatchObject({ code: 'CODEX_DESKTOP_PROJECT_CATALOG_PENDING' });
  expect(creates).toBe(0);
});

test('Codex registry: list-only mode never calls project/create and names duplicates', async () => {
  const methods: string[] = [];
  const request = (rows: unknown[]) => async (method: string) => {
    methods.push(method);
    return method === 'project/list' ? { data: rows, nextCursor: null } : {};
  };
  await expect(reconcileCodexBackendProject({ folderPath, codexHome: '/h', request: request([]), create: false }))
    .rejects.toMatchObject({ kind: 'absent' });
  expect(methods).not.toContain('project/create');
  const twin = (id: string) => ({ id, roots: [{ path: folderPath }] });
  await expect(reconcileCodexBackendProject({ folderPath, codexHome: '/h', request: request([twin('a'), twin('b')]) }))
    .rejects.toMatchObject({ kind: 'ambiguous' });
});

const leaseDirs: string[] = [];
afterEach(() => { for (const dir of leaseDirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('foreground screen lease: one holder at a time; a dead holder is stale', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atz-screen-lease-')); leaseDirs.push(dir);
  const path = join(dir, 'lease.json');
  const first = acquireForegroundScreenLease('live screen test', { path, pid: 11, alive: () => true });
  expect(first.ok).toBe(true);
  expect(acquireForegroundScreenLease('native QA', { path, pid: 22, alive: () => true })).toEqual({ ok: false, holder: 'live screen test', pid: 11 });
  const stale = acquireForegroundScreenLease('native QA', { path, pid: 22, alive: pid => pid !== 11 });
  expect(stale.ok).toBe(true);
  if (first.ok) first.release(); // not the holder any more: leaves the new lease alone
  expect(acquireForegroundScreenLease('third', { path, pid: 33, alive: () => true })).toMatchObject({ ok: false, pid: 22 });
  if (stale.ok) stale.release();
  expect(acquireForegroundScreenLease('third', { path, pid: 33, alive: () => true }).ok).toBe(true);
});
