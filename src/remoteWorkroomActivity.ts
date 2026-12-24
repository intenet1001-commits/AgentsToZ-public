/**
 * The phone's view of its Mac's Workroom states (terminal-activity-v1, 2026-11-30). Pure, except the acknowledgment
 * store, which lives in this phone's own storage and is NEVER sent to the Mac.
 *
 * Why a phone-side acknowledgment: on the Mac a finished turn becomes 「대기」 only when a focused local window shows it
 * (`seen`), and a remote read never counts (docs/claude/workroom.md 「보았음」). Without this a phone would show
 * 「완료」 until someone looked at the Mac. Opening the session on this phone acknowledges that finished turn on this
 * phone only: the Mac, the desktop and another phone keep their own view. A later turn (a new `since`) is new again.
 * 「응답 필요」 is never acknowledged away — it ends when the question is answered.
 */
import type {AiTerminalActivityEntry, AiTerminalSummary} from './aiTerminalProtocol';
import type {WorkroomActivityView} from './workroomActivityProtocol';
import {WORKROOM_ACTIVITY_GROUPS, workroomActivityPresentation, type WorkroomActivityPresentation} from './workroomActivityView';

/** While a session needs an answer or works, the phone looks every 5 s; otherwise at the list's old 30 s. */
export const REMOTE_ACTIVITY_HOT_MS = 5_000;
export const REMOTE_ACTIVITY_IDLE_MS = 30_000;
export const REMOTE_ACTIVITY_ACK_KEY = 'agentstoz.remoteWorkroomAck.v1';
/** Acknowledgments kept per Mac (oldest dropped): far more than the 24 sessions a Mac lists. */
export const REMOTE_ACTIVITY_ACK_LIMIT = 64;
export type RemoteActivityAcks = Readonly<Record<string, number>>;

const KNOWN = new Set(['starting', 'working', 'needs-answer', 'turn-finished', 'idle', 'exited']);

/** How one row reads on this phone. A state this phone does not know, or no state, reads 「실행 중」. */
export function remoteActivityPresentation(session: AiTerminalSummary, entry: AiTerminalActivityEntry | undefined, acks: RemoteActivityAcks): WorkroomActivityPresentation {
  if (session.state !== 'running') return workroomActivityPresentation(session.state, null);
  if (!entry || !KNOWN.has(entry.state)) return workroomActivityPresentation('running', null);
  const acknowledged = entry.state === 'turn-finished' && (acks[session.id] ?? -1) >= entry.since;
  const view = {state: acknowledged ? 'idle' : entry.state, exact: entry.exact} as unknown as WorkroomActivityView;
  return workroomActivityPresentation('running', view);
}

/** True when the phone should look sooner (a question waits, or the AI is working). */
export function remoteActivityHot(entries: readonly AiTerminalActivityEntry[]): boolean {
  return entries.some(entry => entry.state === 'needs-answer' || entry.state === 'working');
}

/** 응답 필요 → 작업 중 → 완료 → 응답 멈춤 → 대기 → 실행 중 → 종료; within a group the newest change first. Stable. */
export function orderRemoteSessions(sessions: readonly AiTerminalSummary[], activity: ReadonlyMap<string, AiTerminalActivityEntry>, acks: RemoteActivityAcks): AiTerminalSummary[] {
  const rank = new Map(WORKROOM_ACTIVITY_GROUPS.map((group, index) => [group.id, index]));
  const keyed = sessions.map((session, index) => ({session, index, group: rank.get(remoteActivityPresentation(session, activity.get(session.id), acks).group) ?? 0,
    recent: activity.get(session.id)?.since ?? (Date.parse(session.createdAt) || 0)}));
  return keyed.sort((a, b) => a.group - b.group || b.recent - a.recent || a.index - b.index).map(row => row.session);
}

/** The listed running sessions differ from the ones the snapshot knows: the list needs a fresh read. */
export function remoteActivityListStale(listedRunning: readonly string[], entries: readonly AiTerminalActivityEntry[]): boolean {
  const live = new Set(entries.filter(entry => entry.state !== 'exited').map(entry => entry.sessionId));
  return live.size !== listedRunning.length || listedRunning.some(id => !live.has(id));
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;
const browserStore = (): Store | null => { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } };
const valid = (value: unknown): value is Record<string, Record<string, number>> => !!value && typeof value === 'object' && !Array.isArray(value);

/** This phone's acknowledgments for one Mac. Unreadable storage reads as none (the rows then show the Mac's state). */
export function readRemoteActivityAcks(host: string, store: Store | null = browserStore()): RemoteActivityAcks {
  try {
    const all = JSON.parse(store?.getItem(REMOTE_ACTIVITY_ACK_KEY) ?? '{}');
    const mine = valid(all) ? all[host] : undefined;
    if (!mine || typeof mine !== 'object' || Array.isArray(mine)) return {};
    return Object.fromEntries(Object.entries(mine).filter(([id, since]) => /^[A-Za-z0-9_-]{8,160}$/.test(id) && Number.isSafeInteger(since)));
  } catch { return {}; }
}

/** Acknowledges a finished turn on this phone only. Returns the new set (also when storage refused it: this page keeps it). */
export function acknowledgeRemoteActivity(host: string, sessionId: string, since: number, store: Store | null = browserStore()): RemoteActivityAcks {
  const current = {...readRemoteActivityAcks(host, store)};
  delete current[sessionId];
  current[sessionId] = since;
  const kept = Object.fromEntries(Object.entries(current).slice(-REMOTE_ACTIVITY_ACK_LIMIT));
  try {
    const raw = JSON.parse(store?.getItem(REMOTE_ACTIVITY_ACK_KEY) ?? '{}');
    const all = valid(raw) ? raw : {};
    all[host] = kept;
    store?.setItem(REMOTE_ACTIVITY_ACK_KEY, JSON.stringify(all));
  } catch { /* private window or full storage: this page still remembers it */ }
  // Every surface of this page (the home feed, the Workroom overview) reads the same set at once — also when storage
  // refused it. Another tab of this phone learns it through the `storage` event (useRemoteActivityAcks).
  for (const listener of [...ackListeners]) { try { listener(host, kept); } catch { /* one surface's failure never blocks another */ } }
  return kept;
}

const ackListeners = new Set<(host: string, acks: RemoteActivityAcks) => void>();
/** Hears every acknowledgment this page makes (any host). Returns the unsubscribe. */
export function subscribeRemoteActivityAcks(listener: (host: string, acks: RemoteActivityAcks) => void): () => void {
  ackListeners.add(listener);
  return () => { ackListeners.delete(listener); };
}

/**
 * The rows in the order they were last shown while a finger is on the list (or just lifted): a row the person aims at
 * never moves under the tap when a 5 s look reorders the overview. Rows that left are dropped; new rows go last. Pure.
 */
export function holdRowOrder<T extends {id: string}>(shownIds: readonly string[], rows: readonly T[]): T[] {
  const byId = new Map(rows.map(row => [row.id, row]));
  const kept = shownIds.flatMap(id => { const row = byId.get(id); return row ? [row] : []; });
  const shown = new Set(shownIds);
  return [...kept, ...rows.filter(row => !shown.has(row.id))];
}

/** The accessible name of a row: its name, its state and when it started. */
export function remoteActivityRowName(label: string, state: string, started: string): string {
  return [label, state, started ? `${started} 시작` : ''].filter(Boolean).join(', ');
}
