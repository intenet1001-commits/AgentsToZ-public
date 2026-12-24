/**
 * 「다른 Mac에서 기다리는 작업」 (wr-paseo-gap, 2026-11-30): one phone paired with several Macs sees who needs it on the Macs
 * it is NOT looking at. Paseo's sidebar lists every host's agents in one place; Workroom showed only the selected Mac
 * (docs/claude/workroom.md 「여러 Mac을 합친 「누가 나를 기다리나」는 없다」). Pure (no React) so the read policy is tested
 * with a fake clock.
 *
 * Reads, per other Mac that the portal already calls 'ready' (online, heard within 60 s, phone online):
 *   - once per page life, the terminal `list` with `capabilities` (the probe the home feed makes for the selected Mac). A Mac
 *     that does not advertise terminal-activity-v1, or refuses `capabilities` (older build), is never asked again.
 *   - then the read-only `activity` snapshot (waitMs 0) every 30 s, or every 15 s while a question waits or an AI works
 *     there — slower than the selected Mac's 5 s (docs/claude/remote-control.md 「나머지는 느리게 돈다」).
 *   - reconcile a newly waiting or finished session on the first mismatched snapshot; otherwise wait for the list's
 *     usual 30 s window. Reconciliation attempts for a Mac are always at least 30 s apart.
 * One request per Mac at a time, nothing while the page is hidden, nothing to a Mac that is selected, quiet or offline,
 * nothing to a community device (those are not paired hosts). No new operation, DTO key or feature string: the same wire
 * as terminal-activity-v1. Never `seen`: the Mac's own view is untouched; acknowledgments stay on this phone.
 */
import {AI_TERMINAL_ACTIVITY_FEATURE, AI_TERMINAL_UNKNOWN_REQUEST_ERROR, type AiTerminalActivityEntry, type AiTerminalRequest, type AiTerminalResponse, type AiTerminalSummary} from './aiTerminalProtocol';
import {remoteActivityHot, remoteActivityListStale, remoteActivityPresentation, type RemoteActivityAcks} from './remoteWorkroomActivity';
import type {WorkroomActivityPresentation} from './workroomActivityView';
import {workroomSessionLabels} from './workroomSessionLabel';
import {phoneDateTime} from './phoneTime';

export const FLEET_ACTIVITY_IDLE_MS = 30_000;
export const FLEET_ACTIVITY_HOT_MS = 15_000;
/** A failed probe (not a refusal) is asked again after this long. */
export const FLEET_ACTIVITY_RETRY_MS = 30_000;
/** The plain list is read again at most this often, and only when the snapshot disagrees with it. */
export const FLEET_ACTIVITY_LIST_MS = 30_000;
/** Waiting rows shown at most (the rest is counted). */
export const FLEET_WAITING_ROWS = 6;

export interface FleetActivityMacState {
  /** null: not asked yet; false: no terminal-activity-v1 here (never asked again). */
  support: boolean | null;
  sessions: AiTerminalSummary[] | null;
  entries: AiTerminalActivityEntry[] | null;
  /** When the states shown were read. */
  readAt: number | null;
  failed: boolean;
}
export type FleetActivityState = Readonly<Record<string, FleetActivityMacState>>;

interface Inner extends FleetActivityMacState {busy: boolean; nextAt: number; listedAt: number; lastRepairAt: number | null; repairFailed: boolean}

export interface FleetActivityDeps {
  send(hostId: string, request: AiTerminalRequest): Promise<AiTerminalResponse>;
  now?: () => number;
  requestId?: () => string;
  /** A page-life answer another surface already got (the selected Mac's probe): one probe per Mac per page. */
  support?: {get(hostId: string): boolean | undefined; set(hostId: string, supported: boolean): void};
}

const refusal = (error: unknown) => error instanceof Error && error.message === AI_TERMINAL_UNKNOWN_REQUEST_ERROR;

/**
 * The reads behind the strip. `tick(ready, visible)` is called on a short timer; it decides per Mac whether a read is due.
 * `ready` lists only the other Macs that may be asked now. A Mac leaving `ready` keeps its state but is not shown
 * (`fleetWaitingSummary` takes the same list).
 */
export function createFleetActivityReader(deps: FleetActivityDeps, publish: (state: FleetActivityState) => void) {
  const now = deps.now ?? Date.now;
  const id = deps.requestId ?? (() => crypto.randomUUID());
  const macs = new Map<string, Inner>();
  let readyHosts = new Set<string>();
  let disposed = false;
  const emit = () => {
    if (disposed) return;
    publish(Object.fromEntries([...macs].map(([hostId, m]) => [hostId, {support: m.support, sessions: m.sessions, entries: m.entries, readAt: m.readAt, failed: m.failed}])));
  };
  const mac = (hostId: string): Inner => {
    let m = macs.get(hostId);
    if (!m) { m = {support: null, sessions: null, entries: null, readAt: null, failed: false, busy: false, nextAt: 0, listedAt: 0, lastRepairAt: null, repairFailed: false}; macs.set(hostId, m); }
    return m;
  };
  const list = async (hostId: string, capabilities: boolean) => {
    const result = await deps.send(hostId, {operation: 'list', requestId: id(), ...(capabilities ? {capabilities: true} : {})} as AiTerminalRequest);
    return {sessions: Array.isArray(result.sessions) ? result.sessions : [],
      support: Array.isArray(result.features) && result.features.includes(AI_TERMINAL_ACTIVITY_FEATURE)};
  };
  const canRead = (hostId: string) => !disposed && readyHosts.has(hostId);
  const read = async (hostId: string, m: Inner) => {
    m.busy = true;
    try {
      if (m.support === null) m.support = deps.support?.get(hostId) ?? null;
      if (m.sessions === null) {
        const probe = m.support === null;
        try {
          const initial = await list(hostId, probe);
          if (probe) { m.support = initial.support; deps.support?.set(hostId, initial.support); }
          m.sessions = initial.sessions;
          m.listedAt = now();
        }
        catch (error) {
          if (probe && refusal(error)) { m.support = false; m.failed = false; deps.support?.set(hostId, false); }
          else { m.failed = true; m.nextAt = now() + FLEET_ACTIVITY_RETRY_MS; }
          return;
        }
      }
      if (m.support !== true || !canRead(hostId)) return;
      let result: AiTerminalResponse;
      try { result = await deps.send(hostId, {operation: 'activity', waitMs: 0, requestId: id()} as AiTerminalRequest); }
      catch (error) {
        // The Mac stopped knowing it (an older build reinstalled): no states from it for this page.
        if (refusal(error)) { m.support = false; deps.support?.set(hostId, false); m.entries = null; m.readAt = null; m.failed = false; }
        else { m.failed = true; m.nextAt = now() + FLEET_ACTIVITY_IDLE_MS; }
        return;
      }
      if (!Array.isArray(result.activity)) { m.failed = true; m.nextAt = now() + FLEET_ACTIVITY_IDLE_MS; return; }
      const readAt = now();
      m.nextAt = readAt + (remoteActivityHot(result.activity) ? FLEET_ACTIVITY_HOT_MS : FLEET_ACTIVITY_IDLE_MS);
      const running = (m.sessions ?? []).filter(s => s.state === 'running').map(s => s.id);
      const listStale = remoteActivityListStale(running, result.activity);
      if (!listStale) m.repairFailed = false;
      if (listStale && canRead(hostId)) {
        const firstActionableRepair = m.lastRepairAt === null && result.activity.some(entry =>
          (entry.state === 'needs-answer' || entry.state === 'turn-finished') && !running.includes(entry.sessionId));
        if (firstActionableRepair || readAt - (m.lastRepairAt ?? m.listedAt) >= FLEET_ACTIVITY_LIST_MS) {
          m.lastRepairAt = readAt;
          try {
            m.sessions = (await list(hostId, false)).sessions;
            m.repairFailed = false;
          } catch { m.repairFailed = true; }
        }
      }
      // A snapshot with no matching list cannot clear an unresolved warning or replace the last confirmed snapshot.
      m.failed = m.repairFailed;
      if (!m.failed) { m.entries = result.activity; m.readAt = readAt; }
    } finally { m.busy = false; emit(); }
  };
  return {
    tick(ready: readonly string[], visible: boolean): void {
      readyHosts = new Set(visible ? ready : []);
      if (disposed || !visible) return;
      for (const hostId of readyHosts) {
        const m = mac(hostId);
        if (m.support === null && deps.support?.get(hostId) === false) {
          m.support = false;
          if (m.failed) { m.failed = false; emit(); }
        }
        if (m.busy || m.support === false || now() < m.nextAt) continue;
        void read(hostId, m);
      }
    },
    /** 「지금 확인」: the next tick reads every ready Mac that has the feature. */
    soon(): void { for (const m of macs.values()) if (m.support !== false) m.nextAt = 0; },
    dispose(): void { disposed = true; },
  };
}

export interface FleetWaitingRow {
  hostId: string;
  hostName: string;
  session: AiTerminalSummary;
  /** The project · agent label the Mac's own lists use. */
  label: string;
  presentation: WorkroomActivityPresentation;
  since: number;
}
export interface FleetWaitingMac {hostId: string; hostName: string; needsAnswer: number; finished: number; stopped: number; working: number; readAt: number | null; failed: boolean}
export interface FleetWaitingSummary {rows: FleetWaitingRow[]; more: number; macs: FleetWaitingMac[]}

/** The groups that wait for the person: a question, a finished turn, a stalled answer. Working is counted, not listed. */
const WAITING = new Map([['needs-answer', 0], ['finished', 1], ['stopped', 2]]);

/**
 * What the strip shows, for the Macs in `ready` only (the selected Mac's own surfaces show it). Sessions whose project this
 * phone was not shown are left out (the same rule as the home feed: a list row it cannot name is not this person's).
 * Order: 응답 필요 → 완료 → 응답 멈춤, newest change first, stable.
 */
export function fleetWaitingSummary(
  ready: readonly {hostId: string; name: string; projects: readonly {controlId: string; name: string}[]}[],
  state: FleetActivityState,
  acksOf: (hostId: string) => RemoteActivityAcks,
): FleetWaitingSummary {
  const rows: FleetWaitingRow[] = [];
  const macs: FleetWaitingMac[] = [];
  for (const mac of ready) {
    const s = state[mac.hostId];
    if (!s || s.support === false || (!s.failed && (!s.sessions || !s.entries))) continue;
    const names = new Map(mac.projects.map(p => [p.controlId, p.name]));
    const entries = new Map((s.entries ?? []).map(e => [e.sessionId, e]));
    const visible = s.entries && s.sessions ? s.sessions.filter(session => session.state === 'running' && names.has(session.targetId)) : [];
    const labels = workroomSessionLabels(visible, targetId => names.get(targetId));
    const acks = acksOf(mac.hostId);
    let needsAnswer = 0, finished = 0, stopped = 0, working = 0;
    for (const session of visible) {
      const entry = entries.get(session.id);
      const presentation = remoteActivityPresentation(session, entry, acks);
      if (presentation.group === 'working') working++;
      if (!WAITING.has(presentation.group) || !entry) continue;
      if (presentation.group === 'needs-answer') needsAnswer++; else if (presentation.group === 'finished') finished++; else stopped++;
      rows.push({hostId: mac.hostId, hostName: mac.name, session, label: labels.get(session.id) ?? session.agent, presentation, since: entry.since});
    }
    macs.push({hostId: mac.hostId, hostName: mac.name, needsAnswer, finished, stopped, working, readAt: s.readAt, failed: s.failed});
  }
  const ordered = rows.map((row, index) => ({row, index}))
    .sort((a, b) => WAITING.get(a.row.presentation.group)! - WAITING.get(b.row.presentation.group)! || b.row.since - a.row.since || a.index - b.index)
    .map(item => item.row);
  return {rows: ordered.slice(0, FLEET_WAITING_ROWS), more: Math.max(0, ordered.length - FLEET_WAITING_ROWS), macs};
}

/** The short badge a Mac's tab carries: 「응답 필요 N」 first, else 「완료 N」, else 「응답 멈춤 N」, else nothing. */
export function fleetMacBadge(mac: Pick<FleetWaitingMac, 'needsAnswer' | 'finished' | 'stopped'> | undefined): string {
  if (!mac) return '';
  if (mac.needsAnswer > 0) return `응답 필요 ${mac.needsAnswer}`;
  if (mac.finished > 0) return `완료 ${mac.finished}`;
  if (mac.stopped > 0) return `응답 멈춤 ${mac.stopped}`;
  return '';
}

/**
 * 「연결한 Mac」 rows on Home (2026-12-07): each Mac's Workroom states, display only. The other Macs' come from this reader
 * (`FleetWaitingMac`); the selected Mac's from its 「에이전트」 list overlay. No entry means nothing is known: nothing is said.
 */
export type FleetMacStates = Pick<FleetWaitingMac, 'needsAnswer' | 'finished' | 'stopped' | 'working' | 'readAt' | 'failed'>;
export const FLEET_STATES_FAILED = '상태 확인 못 함';
export const FLEET_STATES_NONE = '기다리는 작업 없음';

/** The folded row's one badge: a failed read says so; else the tab badge (응답 필요 → 완료 → 응답 멈춤); else 「작업 중 N」. */
export function fleetMacStateBadge(state: FleetMacStates | undefined): string {
  if (!state) return '';
  if (state.failed) return FLEET_STATES_FAILED;
  return fleetMacBadge(state) || (state.working > 0 ? `작업 중 ${state.working}` : '');
}
/** What kind of word the badge is, for its tone. */
export function fleetMacStateTone(state: FleetMacStates | undefined): 'waiting' | 'working' | 'failed' | '' {
  if (!state) return '';
  if (state.failed) return 'failed';
  if (fleetMacBadge(state)) return 'waiting';
  return state.working > 0 ? 'working' : '';
}
/** 「자세히」's 워크룸 상태: every count (zeros left out) in the feed's order, or 「기다리는 작업 없음」, then when it was read. */
export function fleetMacStatesText(state: FleetMacStates, now: number = Date.now()): string {
  const counts = ([['응답 필요', state.needsAnswer], ['작업 중', state.working], ['완료', state.finished], ['응답 멈춤', state.stopped]] as const)
    .filter(([, count]) => count > 0).map(([title, count]) => `${title} ${count}`);
  const parts = state.failed ? [FLEET_STATES_FAILED, ...counts] : [counts.length ? counts.join(' · ') : FLEET_STATES_NONE];
  const when = state.readAt !== null ? phoneDateTime(state.readAt, now) : '';
  return parts.join(' · ') + (when ? ` · ${when} 확인` : '');
}
