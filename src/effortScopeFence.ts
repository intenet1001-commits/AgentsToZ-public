import {Database} from 'bun:sqlite';
import {createHash} from 'node:crypto';
import {chmodSync, constants, copyFileSync, lstatSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';

/**
 * 「범위 울타리」 (design §13.1, owner decision 2026-12-05): before the first click and after finish, read what a
 * desktop picker could have saved as a default, and compare.
 *
 * - The global CLI setting files (`~/.claude/settings.json`, `~/.codex/config.toml`, …) are read as lstat → size cap →
 *   sha256. Any difference is a change nobody asked for.
 * - Orca's `profile-state.db` is never opened. Its three files (db, -wal, -shm) are copied into a private 0700 folder
 *   (files 0600) and only the copy is opened read-only. A copy taken while Orca was writing (an original's inode, size
 *   or mtime moved during the copy) is torn and is taken once more; torn twice is unreadable.
 * - In Orca's `settings` document only the cell that matches our pick may change (`expectedOrcaDefaultWrite`): Orca
 *   saves a chat's pick as the new-chat default (`nativeChatSessionOptions.<agent>`). Every other change is unexpected.
 *
 * Nothing here writes anything but its own temporary copy. Reports carry key paths, never other keys' values: the
 * settings document can hold things that are not ours to repeat.
 */

export const SCOPE_FENCE_FILE_LIMIT = 1024 * 1024;
export const ORCA_SETTINGS_DOMAIN = 'settings';

export type FenceFileSignature =
  | {state: 'missing'}
  | {state: 'file'; size: number; sha256: string}
  | {state: 'large'; size: number; mtimeMs: number; ino: number}
  | {state: 'symlink'; target: string; content: FenceFileSignature}
  | {state: 'other'; mode: number}
  | {state: 'unreadable'; code: string};

export interface FenceGlobalFile {label: string; path: string}

/** The global files `docs/claude/workroom.md` measured as the places a picker could save a CLI default. */
export function scopeFenceGlobalFiles(home: string): FenceGlobalFile[] {
  return [
    {label: '~/.claude/settings.json', path: join(home, '.claude', 'settings.json')},
    {label: '~/.codex/config.toml', path: join(home, '.codex', 'config.toml')},
    {label: '~/.gemini/settings.json', path: join(home, '.gemini', 'settings.json')},
    {label: '~/.gemini/antigravity-cli/settings.json', path: join(home, '.gemini', 'antigravity-cli', 'settings.json')},
    {label: '~/.hermes/config.yaml', path: join(home, '.hermes', 'config.yaml')},
  ];
}

export function defaultOrcaProfileDir(home: string): string {
  return join(home, 'Library', 'Application Support', 'orca', 'profiles', 'local-default');
}

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
const errorCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code ?? 'error';

/** Links followed to the file a CLI reads; a longer chain (or a loop) is unreadable. */
export const SCOPE_FENCE_LINK_HOPS = 8;
/**
 * Reads one file's signature without reading past the size cap. A link chain is followed to its end, each link's text kept,
 * so a write through `settings.json → dotfiles → sync folder` changes the signature (review E-2).
 */
export function fenceFileSignature(path: string, hops = 0): FenceFileSignature {
  let stat;
  try { stat = lstatSync(path); } catch (error) {
    return errorCode(error) === 'ENOENT' ? {state: 'missing'} : {state: 'unreadable', code: errorCode(error)};
  }
  try {
    if (stat.isSymbolicLink()) {
      if (hops >= SCOPE_FENCE_LINK_HOPS) return {state: 'unreadable', code: 'ELOOP'};
      const target = readlinkSync(path);
      // A dotfiles link: its content is what the CLI reads.
      return {state: 'symlink', target, content: fenceFileSignature(resolve(dirname(path), target), hops + 1)};
    }
    if (!stat.isFile()) return {state: 'other', mode: stat.mode};
    if (stat.size > SCOPE_FENCE_FILE_LIMIT) return {state: 'large', size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino};
    return {state: 'file', size: stat.size, sha256: sha(readFileSync(path))};
  } catch (error) {
    return {state: 'unreadable', code: errorCode(error)};
  }
}

const sameSignature = (a: FenceFileSignature | undefined, b: FenceFileSignature | undefined) => JSON.stringify(a) === JSON.stringify(b);
/** The signature at the end of a link chain. */
const finalSignature = (signature: FenceFileSignature | undefined): FenceFileSignature | undefined =>
  signature?.state === 'symlink' ? finalSignature(signature.content) : signature;
/** A file the fence cannot vouch for: it could not be read, or it is not a file (a folder, a socket). Missing is fine. */
const unvouched = (signature: FenceFileSignature | undefined) => {
  const end = finalSignature(signature);
  return end?.state === 'unreadable' || end?.state === 'other';
};

export interface OrcaSettingsCopy {revision: number; contentHash: string; payload: Record<string, unknown>}
export type OrcaFenceRead =
  | {state: 'ok'; settings: OrcaSettingsCopy | null}
  | {state: 'missing'}
  | {state: 'unreadable'; reason: 'torn' | 'open-failed' | 'payload-invalid'};

type Stamp = {ino: number; size: number; mtimeMs: number} | null;
const stamp = (path: string): Stamp => {
  try { const s = statSync(path); return {ino: s.ino, size: s.size, mtimeMs: s.mtimeMs}; }
  catch (error) { if (errorCode(error) === 'ENOENT') return null; throw error; }
};

export interface OrcaCopyOptions {
  /** Where the private copy folder is made. Defaults to the system temp folder. */
  tempRoot?: string;
  /** Test seam: runs after each original is copied, with the copy's path (a fixture writes an original here to tear it). */
  afterCopy?: (copy: string, attempt: number) => void;
}

/** A query's way to say the rows it read are not the shape it expects (counted like a broken payload). */
export class OrcaCopyPayloadError extends Error {}
export type SqliteCopyRead<T> =
  | {state: 'ok'; value: T}
  | {state: 'missing'}
  | {state: 'unreadable'; reason: 'torn' | 'open-failed' | 'payload-invalid'};

/**
 * One of Orca's SQLite databases read from a copy. Never opens the originals: `<name>`, `-wal` and `-shm` are only stat'ed
 * and copied into a private 0700 folder (files 0600), and the copy is opened read-only. A copy is accepted only when no
 * original's inode, size or mtime moved while it was taken; one retry, then unreadable. The copy is always removed.
 */
export function readSqliteCopy<T>(dir: string, name: string, query: (database: Database) => T, options: OrcaCopyOptions = {}): SqliteCopyRead<T> {
  const names = [name, `${name}-wal`, `${name}-shm`];
  const sources = names.map(file => join(dir, file));
  let reason: 'torn' | 'open-failed' | 'payload-invalid' = 'torn';
  for (let attempt = 0; attempt < 2; attempt++) {
    let folder: string | undefined;
    try {
      const before = sources.map(stamp);
      if (!before[0]) return {state: 'missing'};
      folder = mkdtempSync(join(options.tempRoot ?? tmpdir(), 'az-orca-fence-'));
      chmodSync(folder, 0o700);
      for (const [index, file] of names.entries()) {
        if (!before[index]) continue;
        const target = join(folder, file);
        copyFileSync(join(dir, file), target, constants.COPYFILE_EXCL);
        chmodSync(target, 0o600);
        options.afterCopy?.(target, attempt);
      }
      const after = sources.map(stamp);
      if (JSON.stringify(before) !== JSON.stringify(after)) { reason = 'torn'; continue; }
      let database: Database | undefined;
      try {
        database = new Database(join(folder, name), {readonly: true, create: false});
        return {state: 'ok', value: query(database)};
      } catch (error) {
        reason = error instanceof SyntaxError || error instanceof OrcaCopyPayloadError ? 'payload-invalid' : 'open-failed';
      } finally { database?.close(); }
    } catch {
      reason = 'open-failed';
    } finally {
      if (folder) rmSync(folder, {recursive: true, force: true});
    }
  }
  return {state: 'unreadable', reason};
}

/** The Orca settings document read from a copy (`readSqliteCopy`). */
export function readOrcaSettingsCopy(profileDir: string, options: OrcaCopyOptions = {}): OrcaFenceRead {
  const read = readSqliteCopy(profileDir, 'profile-state.db', database => {
    const row = database.query('SELECT revision, content_hash, payload FROM profile_state_documents WHERE domain = ?')
      .get(ORCA_SETTINGS_DOMAIN) as {revision: unknown; content_hash: unknown; payload: unknown} | null;
    if (!row) return null;
    const payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : undefined;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new OrcaCopyPayloadError('settings payload');
    return {revision: Number(row.revision), contentHash: String(row.content_hash), payload} as OrcaSettingsCopy;
  }, options);
  return read.state === 'ok' ? {state: 'ok', settings: read.value} : read;
}

export const CODEX_CONFIG_LABEL = '~/.codex/config.toml';
/** Codex's two CLI defaults a desktop model pick saves, and a hash of everything else in the file. */
export interface CodexDefaults {rest: string; model?: string; effort?: string}
const CODEX_EFFORT_WORDS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
/**
 * Codex Desktop saves a model picked in one conversation as the CLI default: the top-level `model` and
 * `model_reasoning_effort` lines of `~/.codex/config.toml` (measured 2026-12-13, v4347 real run; its effort row alone wrote
 * nothing). The owner's decision the same day: model auto stays on for Codex, so that write is expected. Only those two
 * top-level lines are split off; everything else is hashed, and any other change still stops the conversation.
 */
export function codexDefaults(text: string): CodexDefaults {
  let top = true, model: string | undefined, effort: string | undefined;
  const rest: string[] = [];
  for (const line of text.split('\n')) {
    if (/^\s*\[/.test(line)) top = false;
    const m = top ? /^\s*(model|model_reasoning_effort)\s*=\s*"([^"]*)"\s*$/.exec(line) : null;
    if (m) { if (m[1] === 'model') model = m[2]; else effort = m[2]; continue; }
    rest.push(line);
  }
  return {rest: sha(Buffer.from(rest.join('\n'))), ...(model !== undefined ? {model} : {}), ...(effort !== undefined ? {effort} : {})};
}

export interface ScopeFenceSnapshot {
  takenAt: number;
  globals: Record<string, FenceFileSignature>;
  /** `~/.codex/config.toml` split by `codexDefaults`, when it is a plain file the fence read. */
  codex?: CodexDefaults;
  /** Present only when the target is Orca. */
  orca?: OrcaFenceRead;
}

export interface ScopeFenceSources {
  home: string;
  /** The Orca profile folder to copy from; only read when `orca` is set. */
  orcaProfileDir?: string;
  orca?: boolean;
  now?: () => number;
  copy?: OrcaCopyOptions;
}

export function takeScopeFence(sources: ScopeFenceSources): ScopeFenceSnapshot {
  const globals: Record<string, FenceFileSignature> = {};
  let codex: CodexDefaults | undefined;
  for (const file of scopeFenceGlobalFiles(sources.home)) {
    globals[file.label] = fenceFileSignature(file.path);
    if (file.label === CODEX_CONFIG_LABEL && globals[file.label]?.state === "file") {
      try { codex = codexDefaults(readFileSync(file.path, 'utf8')); } catch { codex = undefined; }
    }
  }
  return {
    takenAt: (sources.now ?? Date.now)(),
    globals,
    ...(codex ? {codex} : {}),
    ...(sources.orca ? {orca: readOrcaSettingsCopy(sources.orcaProfileDir ?? defaultOrcaProfileDir(sources.home), sources.copy)} : {}),
  };
}

/** Our pick in an Orca chat. `model` is a model pick (Orca catalog id), `effort` an effort pick for the resulting model. */
export interface OrcaPick {
  agent: string;
  /** The model the chat showed before the pick: an Orca catalog id or the visible label (matched by `orcaModelMatches`). */
  currentModel: string;
  /** A model pick, as id or label. */
  model?: string;
  effort?: string;
}

const MODEL_VENDOR_TOKENS = new Set(['claude', 'anthropic', 'openai']);
const modelTokens = (value: string) => value.toLowerCase().replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d)([a-z])/g, '$1 $2')
  .split(/[^a-z0-9]+/).filter(token => token && !MODEL_VENDOR_TOKENS.has(token));
/**
 * Whether an Orca catalog id names the model a picker label shows. Orca keeps Claude models by family alias (`opus`) or by
 * the host's exact name (`claude-opus-5-5`, `opus[1m]`), and the picker shows a label (`Opus 5.5`). They match when they
 * share the family word and one's words are all in the other's (vendor words aside). Exact equality always matches.
 */
export function orcaModelMatches(id: string, label: string): boolean {
  if (id === label) return true;
  const a = modelTokens(id), b = modelTokens(label);
  if (!a.length || !b.length) return false;
  const family = a.find(token => !/^\d/.test(token));
  if (!family || !b.includes(family)) return false;
  return a.every(token => b.includes(token)) || b.every(token => a.includes(token));
}

/**
 * Two visible model labels name the same model: equal, or the same words in the same order once vendor words, case and
 * separators are set aside (`Claude Opus 4.5` = `Opus 4.5` = `claude-opus-4-5`). Unlike `orcaModelMatches`, a bare family
 * word is not the same as a versioned label, so a real model change is never hidden (review E-10).
 */
export function sameModelLabel(a: string, b: string): boolean {
  if (a === b) return true;
  const x = modelTokens(a), y = modelTokens(b);
  return x.length > 0 && x.length === y.length && x.every((token, index) => token === y[index]);
}

export interface OrcaDefaultValues {model?: string; effort?: string}
export type OrcaDefaultWrite =
  | {changed: false; before: OrcaDefaultValues; after: OrcaDefaultValues}
  | {changed: true; expected: true; before: OrcaDefaultValues; after: OrcaDefaultValues}
  | {changed: true; expected: false; keys: string[]};

type Json = unknown;
const isRecord = (value: Json): value is Record<string, Json> => !!value && typeof value === 'object' && !Array.isArray(value);
const clone = <T>(value: T): T => (value === undefined ? value : JSON.parse(JSON.stringify(value)));

/** Differing key paths between two JSON values, at most `limit`. Values are never returned. */
export function differingPaths(a: Json, b: Json, path: string[] = [], out: string[] = [], limit = 8): string[] {
  if (out.length >= limit) return out;
  if (isRecord(a) && isRecord(b)) {
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (!(key in a) || !(key in b)) { if (out.length < limit) out.push([...path, key].join('.')); continue; }
      differingPaths(a[key], b[key], [...path, key], out, limit);
    }
    return out;
  }
  if (JSON.stringify(a) !== JSON.stringify(b)) out.push(path.join('.') || '(document)');
  return out;
}

const agentValues = (payload: Json, agent: string, model: string): OrcaDefaultValues => {
  const entry = isRecord(payload) && isRecord(payload.nativeChatSessionOptions) ? payload.nativeChatSessionOptions[agent] : undefined;
  if (!isRecord(entry)) return {};
  const values = isRecord(entry.valuesByModel) ? entry.valuesByModel[model] : undefined;
  return {
    ...(typeof entry.model === 'string' ? {model: entry.model} : {}),
    ...(isRecord(values) && typeof values.effort === 'string' ? {effort: values.effort} : {}),
  };
};

/**
 * Classifies a change of Orca's settings payload against our pick (design §13.1). Allowed — each cell either unchanged
 * or set to exactly our value: `nativeChatSessionOptions.<agent>.model` → the picked model (an effort-only pick may set
 * it to the chat's current model: Orca adopts the chat's model as the launch default unless the picker says otherwise,
 * `updateNativeChatSessionOptionDefaults` in v1.4.287), and `valuesByModel[<resulting model>].effort` → the picked
 * effort. Any other difference anywhere in the payload is unexpected.
 */
export function expectedOrcaDefaultWrite(before: Record<string, unknown>, after: Record<string, unknown>, pick: OrcaPick): OrcaDefaultWrite {
  const label = pick.model ?? pick.currentModel;
  const entryOf = (payload: Record<string, unknown>) => isRecord(payload.nativeChatSessionOptions) ? payload.nativeChatSessionOptions[pick.agent] : undefined;
  const beforeEntry = entryOf(before), afterEntry = entryOf(after);
  // The id Orca wrote for our model: the one model cell that changed, or else the new launch-default model. It must name the
  // model we picked (or, effort only, the chat's model). More than one changed cell is never ours.
  const cells = (entry: Json) => (isRecord(entry) && isRecord(entry.valuesByModel) ? entry.valuesByModel : {});
  const changedCells = [...new Set([...Object.keys(cells(beforeEntry)), ...Object.keys(cells(afterEntry))])]
    .filter(id => JSON.stringify(cells(beforeEntry)[id]) !== JSON.stringify(cells(afterEntry)[id]));
  const newModel = isRecord(afterEntry) && typeof afterEntry.model === 'string' && afterEntry.model !== (isRecord(beforeEntry) ? beforeEntry.model : undefined) ? afterEntry.model : undefined;
  const written = changedCells.length === 1 ? changedCells[0] : changedCells.length === 0 ? newModel : undefined;
  const target = written !== undefined && orcaModelMatches(written, label) ? written : changedCells.length ? undefined : label;
  const values = {before: agentValues(before, pick.agent, target ?? label), after: agentValues(after, pick.agent, target ?? label)};
  if (JSON.stringify(before) === JSON.stringify(after)) return {changed: false, ...values};
  if (target === undefined) return {changed: true, expected: false, keys: differingPaths(before, after)};
  // Undo our allowed cells in a copy of `after`; what still differs from `before` was not ours.
  const normalized = clone(after) as Record<string, Json>;
  const options = normalized.nativeChatSessionOptions;
  const entry = isRecord(options) ? options[pick.agent] : undefined;
  if (isRecord(options) && isRecord(entry)) {
    const was = isRecord(beforeEntry) ? beforeEntry : undefined;
    if (entry.model === target && was?.model !== target) {
      if (was && 'model' in was) entry.model = clone(was.model); else delete entry.model;
    }
    const byModel = entry.valuesByModel, wasByModel = isRecord(was?.valuesByModel) ? was.valuesByModel : undefined;
    const cell = isRecord(byModel) ? byModel[target] : undefined, wasCell = isRecord(wasByModel?.[target]) ? wasByModel[target] as Record<string, Json> : undefined;
    if (pick.effort !== undefined && isRecord(byModel) && isRecord(cell) && cell.effort === pick.effort && wasCell?.effort !== pick.effort) {
      if (wasCell && 'effort' in wasCell) cell.effort = clone(wasCell.effort); else delete cell.effort;
      if (!wasCell && Object.keys(cell).length === 0) delete byModel[target];
      if (!wasByModel && Object.keys(byModel).length === 0 && !(was && 'valuesByModel' in was)) delete entry.valuesByModel;
    }
    if (!was && Object.keys(entry).length === 0) delete options[pick.agent];
    if (!isRecord(before.nativeChatSessionOptions) && Object.keys(options).length === 0) delete normalized.nativeChatSessionOptions;
  }
  const keys = differingPaths(before, normalized);
  return keys.length ? {changed: true, expected: false, keys} : {changed: true, expected: true, ...values};
}

/**
 * Orca's settings document without its own usage counters. Sending a message in a chat makes Orca bump
 * `telemetry.chatMessageSentDays…` and `telemetry.protectedMilestones…` in the same document (2026-12-14 20:25, v4422 real
 * run: the recheck after a pick stopped the conversation on exactly those two). They choose no model or effort for any chat,
 * so they are no scope change; every other key is still compared.
 */
function withoutOrcaTelemetry(payload: Record<string, unknown>): Record<string, unknown> {
  if (!('telemetry' in payload)) return payload;
  const {telemetry: _telemetry, ...rest} = payload;
  return rest;
}

export type ScopeFenceVerdict =
  | {state: 'unchanged'; orca?: Extract<OrcaDefaultWrite, {changed: false}> & {agent: string};
      /** Codex saved our model pick as its CLI default (`codexDefaults`): the only change, and an expected one. */
      codex?: {before: {model?: string; effort?: string}; after: {model?: string; effort?: string}}}
  | {state: 'expected'; orca: Extract<OrcaDefaultWrite, {expected: true}> & {agent: string}}
  /** `unread`: also read nothing it can vouch for after the click (review F4), next to the real changes. */
  | {state: 'unexpected'; changes: string[]; unread?: string[]}
  /** `reason`: every read that failed after the click, comma-separated (`global-unreadable <label>`, `orca-<why>`). */
  | {state: 'unreadable'; reason: string};

/** An Orca target needs its copy and its settings document; a profile without one cannot show what a pick saved. */
function orcaReadable(orca: OrcaFenceRead | undefined): {readable: true} | {readable: false; reason: string} {
  if (orca && orca.state !== 'ok') return {readable: false, reason: orca.state === 'missing' ? 'orca-profile-missing' : `orca-${orca.reason}`};
  if (orca?.state === 'ok' && !orca.settings) return {readable: false, reason: 'orca-settings-missing'};
  return {readable: true};
}

/**
 * Whether a snapshot can stand before a click (review E-1): every global file is a file, a link chain to one, or missing,
 * and an Orca target has its copy and its settings document. Anything the fence cannot read holds before the click.
 */
export function scopeFenceReadable(snapshot: ScopeFenceSnapshot): {readable: true} | {readable: false; reason: string} {
  const global = Object.keys(snapshot.globals).sort().find(label => unvouched(snapshot.globals[label]));
  if (global) return {readable: false, reason: `global-unreadable ${global}`};
  return orcaReadable(snapshot.orca);
}

/**
 * Before → after. A global file that changed (by content, link, type or readability) is unexpected and named; for an
 * Orca target the settings document is classified against `pick`. Without a pick any Orca settings change is unexpected.
 * A read after the click that the fence cannot vouch for is never 「the same」, but it is not a change anybody saw either
 * (review F4, the E-11 rule): it is reported as unread, beside any real change.
 */
export function compareScopeFence(before: ScopeFenceSnapshot, after: ScopeFenceSnapshot, pick?: OrcaPick, codexModelId?: string): ScopeFenceVerdict {
  const labels = Object.keys({...before.globals, ...after.globals}).sort();
  const unreadGlobals = labels.filter(label => unvouched(after.globals[label]));
  const unread = unreadGlobals.map(label => `global-unreadable ${label}`);
  // A file that could not be read before is never 「the same」 either: an in-place write behind it would be invisible.
  const changes = labels.filter(label => !unreadGlobals.includes(label)
    && (!sameSignature(before.globals[label], after.globals[label]) || unvouched(before.globals[label])));
  // Codex saved our model pick as its CLI default: only `model` (to the picked id) and `model_reasoning_effort` moved.
  let codex: {before: {model?: string; effort?: string}; after: {model?: string; effort?: string}} | undefined;
  const wasCodex = before.codex, nowCodex = after.codex, at = changes.indexOf(CODEX_CONFIG_LABEL);
  if (codexModelId && at >= 0 && wasCodex && nowCodex && before.globals[CODEX_CONFIG_LABEL]?.state === 'file'
    && after.globals[CODEX_CONFIG_LABEL]?.state === 'file' && wasCodex.rest === nowCodex.rest
    && (nowCodex.model === wasCodex.model || nowCodex.model === codexModelId)
    && (nowCodex.effort === wasCodex.effort || CODEX_EFFORT_WORDS.includes(nowCodex.effort ?? ''))) {
    changes.splice(at, 1);
    codex = {before: {model: wasCodex.model, effort: wasCodex.effort}, after: {model: nowCodex.model, effort: nowCodex.effort}};
  }
  const verdict = (): ScopeFenceVerdict => changes.length ? {state: 'unexpected', changes, ...(unread.length ? {unread} : {})}
    : unread.length ? {state: 'unreadable', reason: unread.join(', ')} : {state: 'unchanged', ...(codex ? {codex} : {})};
  if (before.orca || after.orca) {
    const readable = [orcaReadable(before.orca), orcaReadable(after.orca)].find(result => !result.readable);
    if (readable && !readable.readable) { unread.push(readable.reason); return verdict(); }
    const was = before.orca?.state === 'ok' ? before.orca.settings : null, now = after.orca?.state === 'ok' ? after.orca.settings : null;
    if (!was !== !now) changes.push('orca:settings');
    else if (was && now) {
      const wasPayload = withoutOrcaTelemetry(was.payload), nowPayload = withoutOrcaTelemetry(now.payload);
      const write = pick ? expectedOrcaDefaultWrite(wasPayload, nowPayload, pick)
        : JSON.stringify(wasPayload) === JSON.stringify(nowPayload) ? undefined : {changed: true as const, expected: false as const, keys: differingPaths(wasPayload, nowPayload)};
      const clear = !changes.length && !unread.length;
      if (write?.changed && !write.expected) changes.push(...write.keys.map(key => `orca:${key}`));
      else if (clear && write?.changed && write.expected && pick) return {state: 'expected', orca: {...write, agent: pick.agent}};
      else if (clear && pick && write && !write.changed) return {state: 'unchanged', orca: {...write, agent: pick.agent}};
    }
  }
  return verdict();
}
