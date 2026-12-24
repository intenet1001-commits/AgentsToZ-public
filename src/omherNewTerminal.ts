import { realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { OmherAgent, OmherAutoCreateReason } from './externalProviderApps';

/**
 * 「omher 앱 ▾ → Claude Code/Codex」 in one click. omher (1.3.6/1.3.7) can only open an existing terminal from outside
 * (`omher://terminal/<id>`), so when the folder has no terminal of that agent yet AgentsToZ makes one the way a person
 * would: the bundled helper's `omher-new-terminal` command presses omher's own New terminal → folder → agent rows
 * through Accessibility (press only — never a key: a pasted path once landed in omher's focused terminal input). The
 * helper's word is never the result: only a new row in `omher ls --json` (that agent, that exact folder, an id that
 * was not there before) counts, and only that terminal is opened.
 *
 * Never twice: one run per folder+agent at a time (a second click joins it), every run waits for the one before it
 * (they share omher's one launcher), nothing is retried automatically, and after a run whose effect is unknown a new
 * click within UNCERTAIN_HOLD_MS only re-reads `omher ls` instead of pressing again.
 */

interface OmherTerminalRow {
  id?: unknown;
  cli?: unknown;
  folder?: unknown;
  state?: unknown;
  stale?: unknown;
  written_at?: unknown;
}

export function latestOmherTerminal(data: unknown, cwd: string, home: string, canonical: (path: string) => string = realpathSync,
  filter: { cli?: OmherAgent; exclude?: ReadonlySet<string> } = {}): string | null {
  if (!Array.isArray(data)) return null;
  // An OMH terminal wins; otherwise the folder's latest live Claude, Codex or other agent terminal
  // the person opened in omher is still "the existing terminal" — never a folder picker again.
  // A named agent (「Claude Code」/「Codex」 beside the omher button) counts only that agent's terminals.
  let latest: { id: string; written: number; omh: boolean } | null = null;
  for (const value of data as OmherTerminalRow[]) {
    if (!value || typeof value.cli !== 'string' || !/^[a-z0-9._-]{1,40}$/.test(value.cli)
      || (filter.cli !== undefined && value.cli !== filter.cli)
      || value.stale !== false || typeof value.id !== 'string' || !/^[a-z2-7]{10}$/.test(value.id)
      || filter.exclude?.has(value.id)
      || typeof value.folder !== 'string' || value.folder.length >= 400 || /[\x00-\x1f\x7f]/.test(value.folder)
      || !['working', 'news', 'waiting', 'done'].includes(String(value.state))
      || typeof value.written_at !== 'number' || !Number.isSafeInteger(value.written_at) || value.written_at <= 0) continue;
    const folder = value.folder === '~' ? home : value.folder.startsWith('~/') ? join(home, value.folder.slice(2)) : value.folder;
    try {
      if (!isAbsolute(folder) || canonical(folder) !== cwd) continue;
    } catch { continue; }
    const omh = value.cli === 'omh';
    if (!latest || (omh && !latest.omh) || (omh === latest.omh && value.written_at > latest.written)) {
      latest = { id: value.id, written: value.written_at, omh };
    }
  }
  return latest?.id ?? null;
}

/** Every terminal id omher listed, whatever its agent or folder: a "new" terminal is one not in this set. */
export function omherTerminalIds(data: unknown): Set<string> {
  const ids = new Set<string>();
  if (Array.isArray(data)) for (const row of data as OmherTerminalRow[]) if (row && typeof row.id === 'string') ids.add(row.id);
  return ids;
}

/** What the helper printed (its single JSON line) and how it ended. */
export type OmherHelperOutcome =
  | { kind: 'pressed' }
  | { kind: 'refused'; reason: string; panelLeftOpen?: boolean }
  | { kind: 'uncertain'; reason: string }
  | { kind: 'unavailable' };

export interface OmherHelperExit { stdout: string; code: number | null; signal?: string | null; timedOut?: boolean }

/** Exit 0/2/6 with its line; 64 is an older helper without this command (nothing done); anything else (a crash, a
 * timeout, an unreadable line) may have happened after the agent row was pressed, so it is uncertain. */
export function classifyOmherHelperExit(exit: OmherHelperExit): OmherHelperOutcome {
  let line: Record<string, unknown> | null = null;
  const last = exit.stdout.trim().split('\n').pop() ?? '';
  try { const parsed: unknown = JSON.parse(last); line = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null; } catch { line = null; }
  const reason = (key: string) => typeof line?.[key] === 'string' && /^[a-z-]{1,40}$/.test(line[key] as string) ? line[key] as string : null;
  if (!exit.timedOut && exit.signal == null) {
    if (exit.code === 64) return { kind: 'unavailable' };
    if (exit.code === 0 && line?.result === 'pressed') return { kind: 'pressed' };
    if (exit.code === 2 && reason('refused')) {
      return { kind: 'refused', reason: reason('refused')!, ...(line?.panelLeftOpen === true ? { panelLeftOpen: true } : {}) };
    }
  }
  return { kind: 'uncertain', reason: reason('uncertain') ?? (exit.timedOut ? 'timeout' : 'unreadable') };
}

export function omherReasonFromHelper(reason: string): OmherAutoCreateReason {
  switch (reason) {
    case 'accessibility': return 'accessibility';
    case 'person-active': return 'person-active';
    case 'folder-not-recent': return 'folder-not-recent';
    case 'agent-missing': case 'agent-ambiguous': return 'agent-missing';
    case 'modal-open': case 'panel-already-open': return 'omher-busy';
    case 'omher-not-front': case 'omher-not-running': case 'omher-ambiguous': case 'omher-unverified': case 'screen-locked':
      return 'omher-not-ready';
    case 'too-slow': return 'mac-busy';
    case 'usage': return 'unavailable';
    default: return 'ui-changed';
  }
}

export interface OmherAgentTerminalDeps {
  /** `omher ls --json`, parsed. Rejects when omher cannot answer. */
  listTerminals(): Promise<unknown>;
  /** `open -a <omher.app> [link]`. */
  openOmher(link?: string): Promise<void>;
  /** The helper's `omher-new-terminal`; null when this install has no helper. */
  runHelper: ((cwd: string, agent: OmherAgent) => Promise<OmherHelperExit>) | null;
  sleep(ms: number): Promise<void>;
  now(): number;
  canonical?(path: string): string;
}

export type OmherAgentTerminalResult =
  | { launch: 'terminal-requested' | 'terminal-created'; terminal: string }
  | { launch: 'folder-required'; reason?: OmherAutoCreateReason }
  | { launch: 'unconfirmed' };

export const OMHER_NEW_TERMINAL_POLL_MS = 8_000;
const POLL_STEP_MS = 400;
export const UNCERTAIN_HOLD_MS = 30_000;

const inFlight = new Map<string, Promise<OmherAgentTerminalResult>>();
const uncertainUntil = new Map<string, number>();
let launcherQueue: Promise<unknown> = Promise.resolve();

/** Test seam: forget earlier runs. */
export function resetOmherAgentTerminalState(): void {
  inFlight.clear();
  uncertainUntil.clear();
  launcherQueue = Promise.resolve();
}

/**
 * The folder's live terminal of `agent`, or a new one made in omher. `cwd` is canonical (realpath) already.
 */
export function openOmherAgentTerminal(cwd: string, home: string, agent: OmherAgent,
  deps: OmherAgentTerminalDeps): Promise<OmherAgentTerminalResult> {
  const key = `${cwd}\0${agent}`;
  const running = inFlight.get(key);
  if (running) return running;
  const run = launcherQueue.then(() => openOrCreate(key, cwd, home, agent, deps));
  launcherQueue = run.catch(() => undefined);
  const tracked = run.finally(() => { if (inFlight.get(key) === tracked) inFlight.delete(key); });
  inFlight.set(key, tracked);
  return tracked;
}

async function openOrCreate(key: string, cwd: string, home: string, agent: OmherAgent,
  deps: OmherAgentTerminalDeps): Promise<OmherAgentTerminalResult> {
  const canonical = deps.canonical ?? realpathSync;
  let rows: unknown;
  try { rows = await deps.listTerminals(); } catch { return { launch: 'folder-required' }; }
  const existing = latestOmherTerminal(rows, cwd, home, canonical, { cli: agent });
  if (existing) {
    uncertainUntil.delete(key);
    try { await deps.openOmher(`omher://terminal/${existing}`); } catch { return { launch: 'unconfirmed' }; }
    return { launch: 'terminal-requested', terminal: existing };
  }
  // The last run's effect is unknown and omher still lists nothing: do not press again so soon.
  if ((uncertainUntil.get(key) ?? 0) > deps.now()) return { launch: 'folder-required', reason: 'unconfirmed' };
  if (!deps.runHelper) return { launch: 'folder-required', reason: 'unavailable' };
  const before = omherTerminalIds(rows);
  try { await deps.openOmher(); } catch { return { launch: 'folder-required', reason: 'omher-not-ready' }; }
  let outcome: OmherHelperOutcome;
  try { outcome = classifyOmherHelperExit(await deps.runHelper(cwd, agent)); }
  catch { outcome = { kind: 'uncertain', reason: 'helper-error' }; }
  if (outcome.kind === 'unavailable') return { launch: 'folder-required', reason: 'unavailable' };
  if (outcome.kind === 'refused') {
    const reason = omherReasonFromHelper(outcome.reason);
    return { launch: 'folder-required', reason: reason === 'folder-not-recent' && outcome.panelLeftOpen ? 'folder-not-recent-open' : reason };
  }
  // Pressed, or maybe pressed: only omher's own list says whether a terminal exists.
  const deadline = deps.now() + OMHER_NEW_TERMINAL_POLL_MS;
  for (;;) {
    const listed = await deps.listTerminals().catch(() => null);
    const created = latestOmherTerminal(listed, cwd, home, canonical, { cli: agent, exclude: before });
    if (created) {
      uncertainUntil.delete(key);
      // omher already shows a terminal it just started; the link only makes sure. It is made either way.
      await deps.openOmher(`omher://terminal/${created}`).catch(() => undefined);
      return { launch: 'terminal-created', terminal: created };
    }
    if (deps.now() >= deadline) break;
    await deps.sleep(POLL_STEP_MS);
  }
  uncertainUntil.set(key, deps.now() + UNCERTAIN_HOLD_MS);
  return { launch: 'folder-required', reason: 'unconfirmed' };
}
