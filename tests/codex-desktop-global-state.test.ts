import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  codexGlobalStatePaths, createCodexGlobalStateReader, rebuildCodexGlobalState, withCodexDesktopOwnerView,
} from '../src/codexDesktopGlobalState';
import { isCodexDesktopProjectSelected, resolveCodexDesktopRegistration, verifyCodexDesktopThreadBinding } from '../src/codexDesktopProjectBinding';
import { waitForCodexProjectReadiness } from '../src/codexProjectReadiness';
import { parseChatGptThreadMetadata } from '../src/contextSessionMetadata';

// Synthetic paths and IDs only — the shape follows the live store (Codex Framework 159, 2026-12-13).
const folderPath = '/tmp/atz-fixture/projects/sample-app';
const owner = 'owner-fixture-0001';
const otherOwner = 'owner-fixture-0002';
const oldThread = 'thread-old-0001';
const newThread = 'thread-new-0002';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'atz-codex-state-')); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

type Row = [scope: string, key: string, value: string];
const json = (value: unknown) => JSON.stringify(value);
function baseRows(): Row[] {
  return [
    ['global', 'local-projects', json({ sample: { id: 'sample', name: 'sample-app', rootPaths: [folderPath] }, other: { id: 'other', name: 'other', rootPaths: ['/tmp/atz-fixture/projects/other'] } })],
    ['global', 'thread-project-assignments', json({ [oldThread]: { projectKind: 'local', projectId: 'other' } })],
    ['global', 'electron-renderer-content-owner', json(owner)],
    ['global', `electron-owner-value:selected-project:${owner}`, json({ type: 'local', projectId: 'sample' })],
    ['global', `electron-owner-value:selected-project:${otherOwner}`, json({ type: 'local', projectId: 'other' })],
    ['global', 'electron-persisted-atom-state', '{}'],
    ['global', `electron-owner-atoms:${owner}`, '{}'],
    ['global', 'client-session-enabled', 'true'],
    ['atom', 'prompt-history', json({ entries: ['never read'] })],
    [`electron-owner-atoms:${owner}`, 'sidebar-width', '300'],
  ];
}
function createStore(rows: Row[], options: { wal?: boolean } = {}): Database {
  const db = new Database(join(home, '.codex-global-state.sqlite'), { create: true });
  if (options.wal) db.exec('PRAGMA journal_mode = WAL');
  db.exec('CREATE TABLE settings (scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (scope, key)) WITHOUT ROWID');
  const insert = db.prepare('INSERT OR REPLACE INTO settings (scope, key, value) VALUES (?, ?, ?)');
  for (const row of rows) insert.run(...row);
  return db;
}
const reader = () => createCodexGlobalStateReader({ paths: codexGlobalStatePaths(home) });

test('rebuilds the old JSON shape and finds the registration from the SQLite store', () => {
  createStore(baseRows()).close();
  const snapshot = reader().read();
  expect(snapshot?.source).toBe('sqlite');
  expect(resolveCodexDesktopRegistration(snapshot!.state, folderPath)).toEqual({ state: 'found', project: { projectId: 'sample', hostId: 'local', folderPath } });
  expect(snapshot!.state['client-session-enabled']).toBe(true);
  // Prompt history and other atoms are never loaded.
  expect(snapshot!.state['electron-persisted-atom-state']).toEqual({});
  expect(snapshot!.state[`electron-owner-atoms:${owner}`]).toEqual({});
});

test('the current renderer owner’s selected project is the selection, never another owner’s', () => {
  createStore(baseRows()).close();
  const state = reader().read()!.state;
  expect(state['selected-project']).toEqual({ type: 'local', projectId: 'sample' });
  expect(isCodexDesktopProjectSelected(state, { projectId: 'sample', hostId: 'local', folderPath })).toBe(true);

  const other = rebuildCodexGlobalState(baseRows().map(([scope, key, value]) => ({ scope, key,
    value: key === 'electron-renderer-content-owner' ? json(otherOwner) : value })));
  expect(isCodexDesktopProjectSelected(withCodexDesktopOwnerView(other), { projectId: 'sample', hostId: 'local', folderPath })).toBe(false);

  // Two owners on disk and no renderer owner: nothing is projected.
  const ownerless = rebuildCodexGlobalState(baseRows().filter(([, key]) => key !== 'electron-renderer-content-owner')
    .map(([scope, key, value]) => ({ scope, key, value })));
  expect(withCodexDesktopOwnerView(ownerless)['selected-project']).toBeUndefined();
});

test('a new thread in the owner atoms is detected and bound to the project', async () => {
  createStore([...baseRows(),
    ['global', 'thread-project-assignments', json({ [oldThread]: { projectKind: 'local', projectId: 'other' }, [newThread]: { projectKind: 'local', projectId: 'sample' } })],
    [`electron-owner-atoms:${owner}`, `thread-workspace-state-v1:${newThread}`, json({ revision: 'r1', project: { projectKind: 'local', projectId: 'sample', path: folderPath }, applied: { cwd: folderPath }, pending: null })],
  ]).close();
  const read = reader();
  const state = read.read()!.state;
  expect(verifyCodexDesktopThreadBinding({ state, folderPath, threadId: newThread })).toBe(true);
  expect(parseChatGptThreadMetadata(state).get(newThread)?.projectHint).toMatchObject({ path: folderPath, moveState: 'applied', appliedPath: folderPath });

  let clock = 0;
  const ready = await waitForCodexProjectReadiness({
    existingThreadIds: new Set([oldThread]),
    readMetadata: () => { const snapshot = read.read(); return snapshot
      ? { metadata: parseChatGptThreadMetadata(snapshot.state), availability: 'fresh' as const }
      : { metadata: new Map(), availability: 'unavailable' as const }; },
    isSelectedProject: () => false,
    isThreadBound: threadId => verifyCodexDesktopThreadBinding({ state: read.read()?.state ?? null, folderPath, threadId }),
    matchesPath: path => path === folderPath,
    now: () => clock, sleep: async ms => { clock += ms; },
  });
  expect(ready).toEqual({ projectTaskId: newThread, readiness: 'new-task' });
});

test('an owner-scoped pending move is not accepted as a bound thread', () => {
  createStore([...baseRows(),
    ['global', 'thread-project-assignments', json({ [newThread]: { projectKind: 'local', projectId: 'sample' } })],
    [`electron-owner-atoms:${owner}`, `thread-workspace-state-v1:${newThread}`, json({ applied: { cwd: '/tmp/atz-fixture/scratch' }, pending: { cwd: folderPath } })],
  ]).close();
  const state = reader().read()!.state;
  expect(verifyCodexDesktopThreadBinding({ state, folderPath, threadId: newThread })).toBe(false);
  expect(parseChatGptThreadMetadata(state).get(newThread)?.projectHint?.moveState).toBe('pending');
});

test('a garbled row is skipped; a garbled registration list fails closed', () => {
  createStore([...baseRows(), ['global', 'client-session-enabled', '{not json']]).close();
  const state = reader().read()!.state;
  expect('client-session-enabled' in state).toBe(false);
  expect(resolveCodexDesktopRegistration(state, folderPath).state).toBe('found');

  rmSync(join(home, '.codex-global-state.sqlite'));
  createStore(baseRows().map(([scope, key, value]) => [scope, key, key === 'local-projects' ? '{"sample":' : value] as Row)).close();
  expect(resolveCodexDesktopRegistration(reader().read()!.state, folderPath)).toEqual({ state: 'unavailable' });

  // Keys from disk never reach a prototype.
  const polluted = rebuildCodexGlobalState([{ scope: 'global', key: '__proto__', value: '{"polluted":true}' }]);
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  expect(Object.getPrototypeOf(polluted)).toBe(Object.prototype);
});

test('without the SQLite store the JSON is read; a present but unreadable store is null, not the JSON', () => {
  writeFileSync(join(home, '.codex-global-state.json'), json({
    'local-projects': { sample: { name: 'sample-app', rootPaths: [folderPath] } },
    'selected-project': { type: 'local', projectId: 'sample' },
  }));
  const snapshot = reader().read();
  expect(snapshot?.source).toBe('json');
  expect(isCodexDesktopProjectSelected(snapshot!.state, { projectId: 'sample', hostId: 'local', folderPath })).toBe(true);

  writeFileSync(join(home, '.codex-global-state.sqlite'), 'not a database');
  expect(reader().read()).toBeNull();
  rmSync(join(home, '.codex-global-state.sqlite'));
  expect(reader().read()?.source).toBe('json');
  // An empty SQLite store (no table yet) is still the authority: null, not the older JSON.
  new Database(join(home, '.codex-global-state.sqlite'), { create: true }).close();
  expect(reader().read()).toBeNull();
});

test('a stale cached snapshot is never returned once the store changes and cannot be read', () => {
  createStore(baseRows()).close();
  const read = reader();
  expect(read.read()).not.toBeNull();
  writeFileSync(join(home, '.codex-global-state.sqlite'), 'truncated during a write');
  expect(read.read()).toBeNull();
});

test('a WAL-only commit invalidates the cache', () => {
  const writer = createStore(baseRows(), { wal: true });
  try {
    const read = reader();
    const sqlitePath = join(home, '.codex-global-state.sqlite');
    const first = read.read();
    expect(first?.state['selected-project']).toEqual({ type: 'local', projectId: 'sample' });
    const mainBefore = statSync(sqlitePath);
    writer.prepare('INSERT OR REPLACE INTO settings (scope, key, value) VALUES (?, ?, ?)')
      .run('global', `electron-owner-value:selected-project:${owner}`, json({ type: 'local', projectId: 'other' }));
    const mainAfter = statSync(sqlitePath);
    expect([mainAfter.mtimeMs, mainAfter.size]).toEqual([mainBefore.mtimeMs, mainBefore.size]);
    const second = read.read();
    expect(second?.stamp).not.toBe(first?.stamp);
    expect(second?.state['selected-project']).toEqual({ type: 'local', projectId: 'other' });
  } finally { writer.close(); }
});
