/**
 * Review finding (owner decisions 2 and 3): a phone that Screen switches on by default gets the default scope — the SAS
 * approval screen's own default (the approval last made on this Mac, src/internetApprovalPreset.ts) — without any Mac step.
 * The Mac app mirrors that default to the sidecar; the sidecar writes it as the device's grant row the first time the device
 * authorizes a new session and has no row at all. A row the owner narrowed or turned off is never replaced. Only a scope wider
 * than that default (or than the device's current one) needs Touch ID.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ScreenWorkroomGrantStore } from '../src/screenWorkroomGrantStore';
import {
  materializeScreenWorkroomDefaultGrant,
  ScreenWorkroomDefaultScopeStore,
  SCREEN_WORKROOM_DEFAULT_SCOPE_FILE,
} from '../src/screenWorkroomDefaultScope';
import {
  parseScreenWorkroomDefaultScopeBody,
  screenWorkroomDefaultFromPreset,
  screenWorkroomDefaultTargetIds,
  screenWorkroomWideningBaseline,
  screenWorkroomScopeWidens,
} from '../src/screenWorkroomScope';
import { ALL_WORKROOM_TARGETS } from '../src/workroomApprovalScope';
import { rememberAndMirrorInternetApproval, syncScreenWorkroomDefaultScope } from '../src/qrRemoteControlClient';
import { readFileSync } from 'node:fs';

const FP = 'ab'.repeat(32);
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const tempDir = () => { const dir = mkdtempSync(join(tmpdir(), 'screen-default-')); dirs.push(dir); return dir; };

describe('the default from the SAS approval preset', () => {
  test('only a remembered workroom approval of a project or every project; features within the Screen offer', () => {
    expect(screenWorkroomDefaultFromPreset(null)).toBeNull();
    expect(screenWorkroomDefaultFromPreset({ workroom: false, scope: 'target:a', workspaceScopes: ['tester.read'], historyScopes: [], task: true })).toBeNull();
    expect(screenWorkroomDefaultFromPreset({ workroom: true, scope: 'root:r1', workspaceScopes: [], historyScopes: [], task: false })).toBeNull();
    expect(screenWorkroomDefaultFromPreset({ workroom: true, scope: '', workspaceScopes: [], historyScopes: [], task: false })).toBeNull();
    expect(screenWorkroomDefaultFromPreset({ workroom: true, scope: 'target:a', workspaceScopes: ['tester.read', 'files.read' as never], historyScopes: ['codex.read' as never], task: false }))
      .toEqual({ scope: 'target:a', workspaceScopes: ['tester.read'] });
    expect(screenWorkroomDefaultFromPreset({ workroom: true, scope: ALL_WORKROOM_TARGETS, workspaceScopes: [], historyScopes: [], task: false }))
      .toEqual({ scope: ALL_WORKROOM_TARGETS, workspaceScopes: [] });
  });

  test('the sync body is exactly {scope, workspaceScopes}; an empty scope clears the default', () => {
    expect(parseScreenWorkroomDefaultScopeBody({ scope: '', workspaceScopes: [] })).toBeNull();
    expect(parseScreenWorkroomDefaultScopeBody({ scope: 'target:a', workspaceScopes: ['tester.read'] })).toEqual({ scope: 'target:a', workspaceScopes: ['tester.read'] });
    expect(parseScreenWorkroomDefaultScopeBody({ scope: ALL_WORKROOM_TARGETS, workspaceScopes: [] })).toEqual({ scope: ALL_WORKROOM_TARGETS, workspaceScopes: [] });
    for (const bad of [
      { scope: 'target:a', workspaceScopes: [], extra: 1 },
      { scope: 'target:a' },
      { scope: 'root:r1', workspaceScopes: [] },
      { scope: 'target:', workspaceScopes: [] },
      { scope: '', workspaceScopes: ['tester.read'] },
      { scope: 'target:a', workspaceScopes: ['files.read'] },
      { scope: 'target:a', workspaceScopes: ['tester.read', 'tester.read'] },
      { scope: 7, workspaceScopes: [] },
      null, [], 'target:a',
    ]) expect(() => parseScreenWorkroomDefaultScopeBody(bad)).toThrow();
  });

  test('targets now: every registered one for 「전체」 (1–256), else the one project if still registered', () => {
    expect(screenWorkroomDefaultTargetIds({ scope: ALL_WORKROOM_TARGETS, workspaceScopes: [] }, ['a', 'b', 'a'])).toEqual(['a', 'b']);
    expect(screenWorkroomDefaultTargetIds({ scope: ALL_WORKROOM_TARGETS, workspaceScopes: [] }, [])).toEqual([]);
    expect(screenWorkroomDefaultTargetIds({ scope: ALL_WORKROOM_TARGETS, workspaceScopes: [] }, Array.from({ length: 257 }, (_, i) => `t${i}`))).toEqual([]);
    expect(screenWorkroomDefaultTargetIds({ scope: 'target:b', workspaceScopes: [] }, ['a', 'b'])).toEqual(['b']);
    expect(screenWorkroomDefaultTargetIds({ scope: 'target:gone', workspaceScopes: [] }, ['a', 'b'])).toEqual([]);
  });

  test('widening is measured from the current scope, or from the default when the device has no row at all', () => {
    const def = { targetIds: ['a', 'b'], workspaceScopes: ['tester.read' as const] };
    const args = (targetIds: string[], workspaceScopes: string[] = []) => ({ sessionId: 's', expectedRevision: null, enabled: true, targetIds, workspaceScopes: workspaceScopes as never });
    // No row: the default is the baseline — the same or less is not widening.
    expect(screenWorkroomScopeWidens(screenWorkroomWideningBaseline(null, def), args(['a'], ['tester.read']))).toBe(false);
    expect(screenWorkroomScopeWidens(screenWorkroomWideningBaseline(null, def), args(['a', 'c']))).toBe(true);
    expect(screenWorkroomScopeWidens(screenWorkroomWideningBaseline(null, null), args(['a']))).toBe(true);
    // A row the owner turned off (or narrowed) is the baseline, never the default.
    expect(screenWorkroomWideningBaseline({ revision: 2, live: null }, def)).toBeNull();
    const narrowed = { targetIds: ['a'], workspaceScopes: [] };
    expect(screenWorkroomWideningBaseline({ revision: 2, live: narrowed }, def)).toEqual(narrowed);
  });
});

describe('the sidecar side', () => {
  test('the default store round-trips, clears, and reads anything malformed as no default', () => {
    const dir = tempDir();
    const store = new ScreenWorkroomDefaultScopeStore(dir);
    expect(store.read()).toBeNull();
    store.write({ scope: 'target:a', workspaceScopes: ['tester.read'] });
    expect(store.read()).toEqual({ scope: 'target:a', workspaceScopes: ['tester.read'] });
    store.write(null);
    expect(store.read()).toBeNull();
    const file = join(dir, SCREEN_WORKROOM_DEFAULT_SCOPE_FILE);
    const put = (text: string) => { writeFileSync(file, text); chmodSync(file, 0o600); };
    put(JSON.stringify({ v: 1, default: { scope: 'target:b', workspaceScopes: [] } }));
    expect(store.read()).toEqual({ scope: 'target:b', workspaceScopes: [] });
    for (const bad of [
      JSON.stringify({ v: 1, default: { scope: 'target:a', workspaceScopes: [], extra: true } }),
      JSON.stringify({ v: 2, default: { scope: 'target:a', workspaceScopes: [] } }),
      JSON.stringify({ v: 1, default: { scope: 'root:r', workspaceScopes: [] } }),
      JSON.stringify({ v: 1, default: null, more: 1 }),
      '{',
    ]) {
      put(bad);
      expect(store.read()).toBeNull();
    }
    // Readable by others: not trusted.
    put(JSON.stringify({ v: 1, default: { scope: 'target:b', workspaceScopes: [] } }));
    chmodSync(file, 0o644);
    expect(store.read()).toBeNull();
  });

  test('a device with no row gets the default as revision 1; a device with any row, or no usable default, is left alone', async () => {
    const dir = tempDir();
    const now = Date.parse('2099-08-30T12:00:00.000Z');
    const grants = new ScreenWorkroomGrantStore(dir, { now: () => now });
    let listed = 0;
    const registered = async () => { listed += 1; return ['a', 'b']; };
    const run = (def: Parameters<typeof materializeScreenWorkroomDefaultGrant>[0]['def'], deviceFp = FP) =>
      materializeScreenWorkroomDefaultGrant({ grants, hostId: 'host', deviceFp, def, registeredTargetIds: registered, now });
    expect(await run(null)).toBe(false);
    expect(await run({ scope: 'target:gone', workspaceScopes: [] })).toBe(false);
    expect(grants.list('host')).toEqual([]);
    expect(await run({ scope: ALL_WORKROOM_TARGETS, workspaceScopes: ['tester.read'] })).toBe(true);
    const [row] = grants.list('host');
    expect(row!.grant).toMatchObject({ controllerId: `screen:${FP}`, scope: { kind: 'targets', targetIds: ['a', 'b'] }, workspaceScopes: ['tester.read'], revision: 1, revokedAt: null });
    // Already a row: never replaced, whatever the default says now.
    expect(await run({ scope: 'target:a', workspaceScopes: [] })).toBe(false);
    expect(grants.list('host')[0]!.grant.scope).toEqual({ kind: 'targets', targetIds: ['a', 'b'] });
    // Turned off by the owner (revoked row): stays off.
    await grants.update({ ...grants.list('host')[0]!.grant, revision: 2, revokedAt: new Date(now).toISOString() }, 1);
    expect(await run({ scope: ALL_WORKROOM_TARGETS, workspaceScopes: [] })).toBe(false);
    expect(grants.list('host')[0]!.grant.revokedAt).not.toBeNull();
    const before = listed;
    expect(await run(null, 'cd'.repeat(32))).toBe(false);
    expect(listed).toBe(before);
  });
});

describe('the Mac app keeps the sidecar\'s copy current', () => {
  test('it posts exactly the default (or an empty one) to the Mac-local route', async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ path: String(input), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    await syncScreenWorkroomDefaultScope({ workroom: true, scope: 'target:a', workspaceScopes: ['tester.read'], historyScopes: [], task: false });
    await syncScreenWorkroomDefaultScope({ workroom: true, scope: 'root:r1', workspaceScopes: [], historyScopes: [], task: false });
    await syncScreenWorkroomDefaultScope(null);
    expect(calls).toEqual([
      { path: '/api/remote-control/screen-workroom/default-scope', body: { scope: 'target:a', workspaceScopes: ['tester.read'] } },
      { path: '/api/remote-control/screen-workroom/default-scope', body: { scope: '', workspaceScopes: [] } },
      { path: '/api/remote-control/screen-workroom/default-scope', body: { scope: '', workspaceScopes: [] } },
    ]);
  });

  test('remembering a SAS approval mirrors the merged default; a failed mirror never breaks the approval', async () => {
    const stored = new Map<string, string>();
    const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); }, removeItem: (key: string) => { stored.delete(key); } };
    const bodies: unknown[] = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ success: false, error: '거절' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    const merged = rememberAndMirrorInternetApproval({ workroom: true, scope: ALL_WORKROOM_TARGETS, workspaceScopes: ['tester.read'], historyScopes: [] }, storage);
    expect(merged).toMatchObject({ workroom: true, scope: ALL_WORKROOM_TARGETS });
    // Only the task box changes: the workroom default stays what was approved.
    rememberAndMirrorInternetApproval({ task: true }, storage);
    await Bun.sleep(5);
    expect(bodies).toEqual([{ scope: ALL_WORKROOM_TARGETS, workspaceScopes: ['tester.read'] }, { scope: ALL_WORKROOM_TARGETS, workspaceScopes: ['tester.read'] }]);
  });

  test('every place that remembers a SAS approval mirrors it, and the app mirrors it once at start', () => {
    const dialog = readFileSync(new URL('../src/InternetQrRemoteControlDialog.tsx', import.meta.url), 'utf8');
    expect(dialog.match(/\brememberInternetApproval\(/g)).toBeNull();
    expect(dialog.match(/\brememberAndMirrorInternetApproval\(/g)).toHaveLength(3);
    const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
    expect(app).toContain("import('./qrRemoteControlClient').then(module => module.syncScreenWorkroomDefaultScope())");
  });
});
