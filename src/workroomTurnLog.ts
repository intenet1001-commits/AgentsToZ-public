/**
 * This Mac's record of each Workroom session's turns, for the turn timeline (src/workroomTurnModel.ts).
 *
 * It keeps what the window already receives and would otherwise drop: the activity transitions of the existing activity
 * long-poll (src/useWorkroomActivity.ts — no request of its own) and the first line of each request the composer hands
 * over (the same line src/workroomRequestPreview.ts keeps). Browser storage of this device only, bounded, never sent
 * anywhere, never part of a session summary or a phone DTO. A transition that happened while no window was polling is
 * simply absent: the timeline shows less, it does not fill the gap.
 *
 * What is kept is plain text, so it is kept narrowly: a line sent while the session was asking a question (an answer —
 * it may be a code or a token) is never recorded, and everything older than WORKROOM_TURN_LOG_MAX_AGE_MS is dropped the
 * next time the log is read or written.
 *
 * Files changed per turn (src/workroomTurnChangesProtocol.ts): only the counts the host answered are kept here — how many
 * files, lines added / deleted — never a path. The list of paths stays in the host's memory and is asked for on a click.
 */
import {WORKROOM_ACTIVITY_STATE_NAMES, WORKROOM_EXIT_CAUSE_NAMES, type WorkroomActivityStateName, type WorkroomExitCauseName} from './workroomActivityProtocol';
import {workroomPreviewLine} from './workroomRequestPreview';
import {WORKROOM_TURN_CHANGE_SKIPS, type WorkroomTurnChangeSummary} from './workroomTurnChangesProtocol';
import type {WorkroomTurnChange, WorkroomTurnEvent, WorkroomTurnRequest} from './workroomTurnModel';

export const WORKROOM_TURN_LOG_KEY = 'agentstoz-workroom-turn-log';
export const WORKROOM_TURN_LOG_SESSIONS = 48;
export const WORKROOM_TURN_LOG_EVENTS = 160;
export const WORKROOM_TURN_LOG_REQUESTS = 60;
/** Nothing older than this stays in browser storage. */
export const WORKROOM_TURN_LOG_MAX_AGE_MS = 14 * 24 * 60 * 60_000;
const MAX_GAPS = 16;

/** [state index, since, turn, exact 0|1, exit code or null, cause index or -1] — compact, since 48 sessions share one key. */
type StoredEvent = [number, number, number, 0 | 1, number | null, number];
/** `gaps`: times from which this window's record has a hole (a reset page). `cut`: older turns were dropped for the caps. */
/**
 * [turn start, files, lines added, lines deleted, flags (1 lines are a lower bound · 2 committed), skip index or -1, when the
 * host took the count] — numbers only. The last slot ties a count to the end it was taken for (M5 review 4): a count taken
 * before the turn's end is an earlier end's, and buildWorkroomTurnTimeline leaves it off. A log written before it has six
 * slots, and those counts attach as before.
 */
type StoredChange = [number, number, number, number, number, number, number?];
interface StoredSession {updatedAt: number; events: StoredEvent[]; requests: [number, string][]; gaps?: number[]; cut?: 1; changes?: StoredChange[]}
type Store = Record<string, StoredSession>;

export interface WorkroomTurnLogEntry {sessionId: string; state: WorkroomActivityStateName; since: number; turn: number; exact: boolean; exitCode?: number | null; cause?: WorkroomExitCauseName}

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}
const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value);

/**
 * Events and requests are capped separately but dropped together: when either cap cuts, nothing older than the oldest
 * kept entry of the cut list stays in the other, so an old row never keeps its request without its outcome (or the
 * reverse) and the count matches the rows shown. Returns whether anything was cut.
 */
function capped(session: StoredSession): boolean {
  let from = -Infinity;
  if (session.events.length > WORKROOM_TURN_LOG_EVENTS) from = Math.max(from, session.events[session.events.length - WORKROOM_TURN_LOG_EVENTS]![1]);
  if (session.requests.length > WORKROOM_TURN_LOG_REQUESTS) from = Math.max(from, session.requests[session.requests.length - WORKROOM_TURN_LOG_REQUESTS]![0]);
  if (from === -Infinity) return false;
  if (session.changes) session.changes = session.changes.filter(c => c[0] >= from);
  session.events = session.events.filter(e => e[1] >= from).slice(-WORKROOM_TURN_LOG_EVENTS);
  session.requests = session.requests.filter(r => r[0] >= from).slice(-WORKROOM_TURN_LOG_REQUESTS);
  session.cut = 1;
  return true;
}

function read(store: Storage | null, now = Date.now()): Store {
  if (!store) return {};
  const oldest = now - WORKROOM_TURN_LOG_MAX_AGE_MS;
  try {
    const value = JSON.parse(store.getItem(WORKROOM_TURN_LOG_KEY) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: Store = {};
    for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
      const row = raw as Partial<StoredSession> | null;
      if (!row || !integer(row.updatedAt) || !Array.isArray(row.events) || !Array.isArray(row.requests) || (row.updatedAt as number) < oldest) continue;
      const events = row.events.filter((e): e is StoredEvent => Array.isArray(e) && e.length === 6 && integer(e[0]) && e[0] >= 0 && e[0] < WORKROOM_ACTIVITY_STATE_NAMES.length
        && integer(e[1]) && integer(e[2]) && (e[3] === 0 || e[3] === 1) && (e[4] === null || integer(e[4])) && integer(e[5]) && e[5] >= -1 && e[5] < WORKROOM_EXIT_CAUSE_NAMES.length);
      const requests = row.requests.filter((r): r is [number, string] => Array.isArray(r) && r.length === 2 && integer(r[0]) && typeof r[1] === 'string' && r[1].length <= 200);
      const gaps = Array.isArray(row.gaps) ? row.gaps.filter(g => integer(g) && g >= oldest).slice(-MAX_GAPS) : [];
      const changes = Array.isArray(row.changes) ? row.changes.filter((c): c is StoredChange => Array.isArray(c) && (c.length === 6 || c.length === 7) && c.every(integer)
        && (c[6] === undefined || c[6] >= c[0]) && c[0] >= oldest && c[1] >= 0 && c[2] >= 0 && c[3] >= 0 && c[4] >= 0 && c[4] <= 3 && c[5] >= -1 && c[5] < WORKROOM_TURN_CHANGE_SKIPS.length).slice(-WORKROOM_TURN_LOG_EVENTS) : [];
      const session: StoredSession = {updatedAt: row.updatedAt as number, events: events.filter(e => e[1] >= oldest), requests: requests.filter(r => r[0] >= oldest),
        ...(gaps.length ? {gaps} : {}), ...(row.cut === 1 ? {cut: 1 as const} : {}), ...(changes.length ? {changes} : {})};
      capped(session);
      out[id] = session;
    }
    return out;
  } catch { return {}; }
}

const listeners = new Set<() => void>();
/** Hears this window's writes (another window's arrive as a `storage` event on WORKROOM_TURN_LOG_KEY). */
export function subscribeWorkroomTurnLog(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }

function write(store: Storage, all: Store): void {
  const kept = Object.entries(all).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, WORKROOM_TURN_LOG_SESSIONS);
  try { store.setItem(WORKROOM_TURN_LOG_KEY, JSON.stringify(Object.fromEntries(kept))); } catch { /* the timeline is a convenience */ }
  for (const listener of [...listeners]) { try { listener(); } catch { /* a reader's failure stays its own */ } }
}

/**
 * Records activity transitions (an activity page's sessions and events). Writes only when something is new.
 * `reset`: the entries are the snapshot of a reset page — this window's cursor fell out of the host's log, so transitions
 * before the snapshot were never seen. A snapshot whose input revision (`turn`) moved past the last one recorded here is
 * then marked as following a gap: its state may end a turn this Mac never saw start, and the timeline must not attach it
 * to the turn it last saw open.
 */
export function recordWorkroomTurnActivity(entries: readonly WorkroomTurnLogEntry[], now = Date.now(), store: Storage | null = storage(), reset = false): void {
  if (!store || !entries.length) return;
  const all = read(store, now);
  let changed = false;
  for (const entry of entries) {
    const state = WORKROOM_ACTIVITY_STATE_NAMES.indexOf(entry.state);
    if (!entry.sessionId || state < 0 || !integer(entry.since) || !integer(entry.turn)) continue;
    const session = all[entry.sessionId] ?? {updatedAt: now, events: [], requests: []};
    if (session.events.some(e => e[0] === state && e[1] === entry.since && e[2] === entry.turn)) continue;
    const last = session.events[session.events.length - 1];
    if (reset && last && last[2] !== entry.turn && entry.since > last[1]) session.gaps = [...(session.gaps ?? []), entry.since].slice(-MAX_GAPS);
    const cause = entry.cause ? WORKROOM_EXIT_CAUSE_NAMES.indexOf(entry.cause) : -1;
    session.events = [...session.events, [state, entry.since, entry.turn, entry.exact ? 1 : 0, integer(entry.exitCode) ? entry.exitCode as number : null, cause] as StoredEvent]
      .sort((a, b) => a[1] - b[1]);
    capped(session);
    session.updatedAt = now; all[entry.sessionId] = session; changed = true;
  }
  if (changed) write(store, all);
}

/**
 * Records the first line of a request the composer handed to `sessionId` (slash commands included: they are turns too).
 * `answering`: the session was asking a question, so the line is an answer to the CLI (possibly a code or a token) and
 * starts no turn — it is not recorded.
 */
export function recordWorkroomTurnRequest(sessionId: string, text: string, now = Date.now(), store: Storage | null = storage(), answering = false): void {
  const line = workroomPreviewLine(text);
  if (!store || !sessionId || !line || answering) return;
  const all = read(store, now), session = all[sessionId] ?? {updatedAt: now, events: [], requests: []};
  session.requests = [...session.requests, [now, line] as [number, string]];
  capped(session);
  session.updatedAt = now; all[sessionId] = session;
  write(store, all);
}

/**
 * Records the per-turn file counts the host answered for `sessionId`. Only for a turn this Mac recorded the start of (an
 * exact «working» at that time): a count with no turn to stand on is dropped. Writes only when something is new; a
 * session this Mac has no record of is not created by a count.
 */
export function recordWorkroomTurnChanges(sessionId: string, turns: readonly WorkroomTurnChangeSummary[], now = Date.now(), store: Storage | null = storage()): void {
  if (!store || !sessionId || !turns.length) return;
  const all = read(store, now), session = all[sessionId];
  if (!session) return;
  const working = WORKROOM_ACTIVITY_STATE_NAMES.indexOf('working');
  const starts = new Set(session.events.filter(e => e[0] === working && e[3] === 1).map(e => e[1]));
  const kept = new Map((session.changes ?? []).map(change => [change[0], change]));
  let changed = false;
  for (const turn of turns) {
    if (!integer(turn.startedAt) || !starts.has(turn.startedAt)) continue;
    const skip = turn.skipped ? WORKROOM_TURN_CHANGE_SKIPS.indexOf(turn.skipped) : -1;
    const counted: [number, number, number, number, number, number] = skip >= 0 ? [turn.startedAt, 0, 0, 0, 0, skip]
      : [turn.startedAt, turn.files ?? 0, turn.added ?? 0, turn.deleted ?? 0, (turn.exactLines === false ? 1 : 0) | (turn.committed ? 2 : 0), -1];
    // The time the host took it rides along, so the timeline can tell this end's count from an earlier end's.
    const next: StoredChange = integer(turn.at) && turn.at >= turn.startedAt ? [...counted, turn.at] : counted;
    if (!next.every(integer)) continue;
    const before = kept.get(turn.startedAt);
    if (before && before.length === next.length && before.every((value, i) => value === next[i])) continue;
    kept.set(turn.startedAt, next); changed = true;
  }
  if (!changed) return;
  session.changes = [...kept.values()].filter(change => starts.has(change[0])).sort((a, b) => a[0] - b[0]).slice(-WORKROOM_TURN_LOG_EVENTS);
  all[sessionId] = session;
  write(store, all);
}

/** What this device recorded for `sessionId`, ready for buildWorkroomTurnTimeline. Empty when nothing was. */
export function workroomTurnLog(sessionId: string, store: Storage | null = storage(), now = Date.now()): {events: WorkroomTurnEvent[]; requests: WorkroomTurnRequest[]; gaps?: number[]; trimmed?: true; changes?: WorkroomTurnChange[]} {
  const session = sessionId ? read(store, now)[sessionId] : undefined;
  if (!session) return {events: [], requests: []};
  return {
    ...(session.gaps?.length ? {gaps: session.gaps} : {}), ...(session.cut ? {trimmed: true as const} : {}),
    ...(session.changes?.length ? {changes: session.changes.map(([startedAt, files, added, deleted, flags, skip, at]): WorkroomTurnChange => {
      const taken = at === undefined ? {} : {at};
      return skip >= 0 ? {startedAt, ...taken, skipped: WORKROOM_TURN_CHANGE_SKIPS[skip]!}
        : {startedAt, ...taken, files, added, deleted, exactLines: !(flags & 1), committed: !!(flags & 2)};
    })} : {}),
    events: session.events.map(([state, since, turn, exact, exitCode, cause]) => ({
      state: WORKROOM_ACTIVITY_STATE_NAMES[state]!, since, turn, exact: exact === 1,
      ...(exitCode !== null ? {exitCode} : {}), ...(cause >= 0 ? {cause: WORKROOM_EXIT_CAUSE_NAMES[cause]!} : {}),
    })),
    requests: session.requests.map(([at, line]) => ({at, line})),
  };
}
