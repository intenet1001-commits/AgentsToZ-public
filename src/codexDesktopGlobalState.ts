/**
 * Codex Desktop's global UI state, read-only.
 *
 * Codex Desktop inside ChatGPT.app (Codex Framework 159, live 2026-12-13) stopped
 * writing `~/.codex/.codex-global-state.json` and keeps the same state in
 * `~/.codex/.codex-global-state.sqlite`, table
 * `settings(scope TEXT, key TEXT, value TEXT, PRIMARY KEY(scope, key)) WITHOUT ROWID`.
 * Every value is JSON text. Scope `global` holds the old top-level keys, scope
 * `atom` holds what used to sit inside `electron-persisted-atom-state`, and scope
 * `electron-owner-atoms:<owner>` holds the old top-level `electron-owner-atoms:<owner>`
 * object (the global rows of those two keys are only `{}` placeholders).
 *
 * This module rebuilds the old JSON shape so the existing parsers keep working, and
 * adds the current renderer owner's view of the two values those parsers read under
 * their legacy unscoped names (`selected-project`, `thread-workspace-state-v1:*`).
 * It never writes either store. A store that exists but cannot be read is `null`,
 * never the older JSON and never a cached snapshot of a different stamp: a stale
 * snapshot must not prove a registration or a selection.
 */
import { Database } from 'bun:sqlite';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const CODEX_GLOBAL_STATE_JSON_FILE = '.codex-global-state.json';
export const CODEX_GLOBAL_STATE_SQLITE_FILE = '.codex-global-state.sqlite';
/** Atoms the parsers read. Prompt history and drafts in the same scopes stay unread. */
export const CODEX_GLOBAL_STATE_ATOM_KEY_PREFIXES = ['thread-workspace-state-v1:'] as const;

const PERSISTED_ATOMS_KEY = 'electron-persisted-atom-state';
const OWNER_ATOMS_PREFIX = 'electron-owner-atoms:';
const OWNER_SELECTED_PROJECT_PREFIX = 'electron-owner-value:selected-project:';
const RENDERER_OWNER_KEY = 'electron-renderer-content-owner';

export const CODEX_GLOBAL_STATE_LIMITS = {
  jsonBytes: 4 * 1024 * 1024,
  sqliteBytes: 64 * 1024 * 1024,
  walBytes: 64 * 1024 * 1024,
  valueBytes: 4 * 1024 * 1024,
  totalValueBytes: 16 * 1024 * 1024,
  rows: 20_000,
} as const;

type Limits = { -readonly [K in keyof typeof CODEX_GLOBAL_STATE_LIMITS]: number };
export type CodexGlobalStatePaths = { json: string; sqlite: string };
export type CodexGlobalStateRow = { scope: unknown; key: unknown; value: unknown };
export type CodexGlobalStateSnapshot = { source: 'sqlite' | 'json'; stamp: string; state: Record<string, unknown> };

const record = (value: unknown): Record<string, unknown> | null => value !== null
  && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** Own data property even for `__proto__`: a key from disk never reaches a prototype. */
const setOwn = (target: Record<string, unknown>, key: string, value: unknown) => {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
};
const copy = (source: Record<string, unknown> | null): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source ?? {})) setOwn(out, key, value);
  return out;
};

export function codexGlobalStatePaths(codexHome: string): CodexGlobalStatePaths {
  return { json: join(codexHome, CODEX_GLOBAL_STATE_JSON_FILE), sqlite: join(codexHome, CODEX_GLOBAL_STATE_SQLITE_FILE) };
}

/**
 * Rows → the old `.codex-global-state.json` object. A value that is not JSON text is
 * skipped (its key is simply absent, which every parser treats as unknown); rows of
 * unknown scopes are ignored.
 */
export function rebuildCodexGlobalState(rows: Iterable<CodexGlobalStateRow>): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  const scoped = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    if (typeof row.scope !== 'string' || typeof row.key !== 'string' || !row.key || typeof row.value !== 'string') continue;
    const bucket = row.scope === 'global' ? null
      : row.scope === 'atom' ? PERSISTED_ATOMS_KEY
        : row.scope.startsWith(OWNER_ATOMS_PREFIX) && row.scope.length > OWNER_ATOMS_PREFIX.length ? row.scope
          : undefined;
    if (bucket === undefined) continue;
    let value: unknown;
    try { value = JSON.parse(row.value); } catch { continue; }
    if (bucket === null) { setOwn(state, row.key, value); continue; }
    let target = scoped.get(bucket);
    if (!target) { target = {}; scoped.set(bucket, target); }
    setOwn(target, row.key, value);
  }
  for (const [bucket, entries] of scoped) {
    const merged = copy(record(state[bucket]));
    for (const [key, value] of Object.entries(entries)) setOwn(merged, key, value);
    setOwn(state, bucket, merged);
  }
  return state;
}

/** The renderer's own owner; without it, only an owner that is the sole one on disk. */
export function codexDesktopCurrentOwner(state: unknown): string | null {
  const root = record(state);
  if (!root) return null;
  const renderer = root[RENDERER_OWNER_KEY];
  if (typeof renderer === 'string' && renderer.length > 0 && renderer.length <= 512) return renderer;
  const owners = new Set<string>();
  for (const key of Object.keys(root)) {
    for (const prefix of [OWNER_ATOMS_PREFIX, OWNER_SELECTED_PROJECT_PREFIX]) {
      if (key.startsWith(prefix) && key.length > prefix.length) owners.add(key.slice(prefix.length));
    }
  }
  return owners.size === 1 ? [...owners][0]! : null;
}

/**
 * Current Codex keeps the selected project and each thread's workspace state per
 * renderer owner. Expose the current owner's values under the legacy names the
 * parsers read. A legacy `selected-project` already present is kept; for a thread
 * workspace atom the owner-scoped value is the live one and replaces a legacy copy.
 */
export function withCodexDesktopOwnerView(state: Record<string, unknown>): Record<string, unknown> {
  const owner = codexDesktopCurrentOwner(state);
  if (!owner) return state;
  const out = copy(state);
  const selected = state[`${OWNER_SELECTED_PROJECT_PREFIX}${owner}`];
  if (state['selected-project'] === undefined && record(selected)) setOwn(out, 'selected-project', selected);
  const ownerAtoms = record(state[`${OWNER_ATOMS_PREFIX}${owner}`]);
  if (ownerAtoms) {
    const atoms = copy(record(state[PERSISTED_ATOMS_KEY]));
    let changed = false;
    for (const [key, value] of Object.entries(ownerAtoms)) {
      if (!CODEX_GLOBAL_STATE_ATOM_KEY_PREFIXES.some(prefix => key.startsWith(prefix))) continue;
      setOwn(atoms, key, value);
      changed = true;
    }
    if (changed) setOwn(out, PERSISTED_ATOMS_KEY, atoms);
  }
  return out;
}

type FileStamp = { mtimeMs: number; size: number };
/** `absent` only for ENOENT/ENOTDIR; anything else is an unreadable present file. */
function fileStamp(path: string): FileStamp | 'absent' | 'unreadable' {
  try {
    const stat = statSync(path);
    return stat.isFile() ? { mtimeMs: stat.mtimeMs, size: stat.size } : 'unreadable';
  } catch (error) {
    const code = (error as { code?: unknown })?.code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'absent' : 'unreadable';
  }
}

type CurrentStamp = { source: 'sqlite' | 'json'; key: string } | null;
/**
 * The SQLite store wins whenever it exists. Its stamp includes the `-wal` file, so a
 * commit that only appended to the WAL (main file untouched) still invalidates a cache.
 */
export function codexGlobalStateStamp(paths: CodexGlobalStatePaths, limits: Limits = { ...CODEX_GLOBAL_STATE_LIMITS }): CurrentStamp {
  const sqlite = fileStamp(paths.sqlite);
  if (sqlite === 'unreadable') return null;
  if (sqlite !== 'absent') {
    if (sqlite.size > limits.sqliteBytes) return null;
    const wal = fileStamp(`${paths.sqlite}-wal`);
    if (wal === 'unreadable' || (wal !== 'absent' && wal.size > limits.walBytes)) return null;
    const walKey = wal === 'absent' ? '-' : `${wal.mtimeMs}:${wal.size}`;
    return { source: 'sqlite', key: `sqlite|${sqlite.mtimeMs}:${sqlite.size}|${walKey}` };
  }
  const json = fileStamp(paths.json);
  if (json === 'absent' || json === 'unreadable' || json.size > limits.jsonBytes) return null;
  return { source: 'json', key: `json|${json.mtimeMs}:${json.size}` };
}

const atomKeyFilter = CODEX_GLOBAL_STATE_ATOM_KEY_PREFIXES
  .map(prefix => `key GLOB '${prefix.replace(/[[\]*?']/g, '')}*'`).join(' OR ');

/** One read transaction (one statement) on a read-only, query-only connection. Throws on any failure. */
export function readCodexGlobalStateSqlite(path: string, limits: Limits = { ...CODEX_GLOBAL_STATE_LIMITS }): Record<string, unknown> {
  const db = new Database(path, { readonly: true });
  try {
    // A writer holding the lock briefly is normal; do not stall the event loop for long.
    db.exec('PRAGMA busy_timeout = 100');
    db.exec('PRAGMA query_only = ON');
    const rows = db.query(
      `SELECT scope, key, value FROM settings
        WHERE length(CAST(value AS BLOB)) <= ?1
          AND (scope = 'global' OR ((scope = 'atom' OR scope GLOB '${OWNER_ATOMS_PREFIX}*') AND (${atomKeyFilter})))
        LIMIT ?2`,
    ).all(limits.valueBytes, limits.rows + 1) as CodexGlobalStateRow[];
    if (rows.length > limits.rows) throw new Error('Codex global state has too many rows');
    let total = 0;
    for (const row of rows) {
      total += typeof row.value === 'string' ? Buffer.byteLength(row.value) : 0;
      if (total > limits.totalValueBytes) throw new Error('Codex global state is too large');
    }
    return rebuildCodexGlobalState(rows);
  } finally {
    db.close();
  }
}

function readCodexGlobalStateJson(path: string, limits: Limits): Record<string, unknown> {
  const text = readFileSync(path, 'utf8');
  if (Buffer.byteLength(text) > limits.jsonBytes) throw new Error('Codex global state is too large');
  const parsed = record(JSON.parse(text));
  if (!parsed) throw new Error('Codex global state is not an object');
  return parsed;
}

/**
 * A stamp-cached reader. `read()` is `null` whenever the current store cannot be
 * read; a cached state is returned only for the identical stamp. A read whose stamp
 * moved underneath it is returned but not cached.
 */
export function createCodexGlobalStateReader(options: {
  paths: CodexGlobalStatePaths;
  limits?: Partial<Limits>;
  readSqlite?: (path: string, limits: Limits) => Record<string, unknown>;
}): { read(): CodexGlobalStateSnapshot | null } {
  const limits: Limits = { ...CODEX_GLOBAL_STATE_LIMITS, ...options.limits };
  const readSqlite = options.readSqlite ?? readCodexGlobalStateSqlite;
  let cache: CodexGlobalStateSnapshot | null = null;
  return {
    read() {
      const before = codexGlobalStateStamp(options.paths, limits);
      if (!before) return null;
      if (cache && cache.stamp === before.key) return cache;
      let state: Record<string, unknown>;
      try {
        const raw = before.source === 'sqlite' ? readSqlite(options.paths.sqlite, limits) : readCodexGlobalStateJson(options.paths.json, limits);
        state = withCodexDesktopOwnerView(raw);
      } catch { return null; }
      const snapshot: CodexGlobalStateSnapshot = { source: before.source, stamp: before.key, state };
      if (codexGlobalStateStamp(options.paths, limits)?.key === before.key) cache = snapshot;
      return snapshot;
    },
  };
}
