/**
 * 「에이전트」 (홈, `agents.list`) with the Workroom states of terminal-activity-v1 laid over it (2026-11-30). Pure.
 *
 * The `agents.list` DTO stays as it is — the phone's normalizer refuses unknown keys, so nothing is added to a row. The
 * states come from the separate, feature-gated terminal snapshot (`{operation:'activity', waitMs:0}`) the home Workroom feed
 * and the Workroom overview already read, keyed by the Workroom row's ref (its session id). Without that snapshot (a Mac
 * without the feature, a saved list, a look not taken yet) the list reads exactly as before: this module returns `null`.
 *
 * With it, a Workroom row reads the same labels as the feed (응답 필요 · 작업 중 · 완료 · 응답 멈춤 · 대기 · 실행 중), the same
 * phone-only acknowledgment turns 「완료」 into 「대기」, and 활동 중 is ordered 응답 필요 → 작업 중 → 완료 → 응답 멈춤 → 실행 중
 * (stable: within a state the Mac's own order). Another app's agent keeps the Mac's own state; it only takes its place in
 * that order (답 필요 with 응답 필요, 최근 활동 with 작업 중).
 */
import type {AiTerminalActivityEntry, AiTerminalSummary} from './aiTerminalProtocol';
import type {MobileAgentRow} from './mobileAgents';
import {remoteActivityPresentation, type RemoteActivityAcks} from './remoteWorkroomActivity';
import {WORKROOM_ACTIVITY_GROUPS, type WorkroomActivityGroup, type WorkroomActivityPresentation} from './workroomActivityView';

export interface RemoteAgentsOverlay {
  /** 활동 중, in state order. */
  active: MobileAgentRow[];
  /** 대기 중 (the Mac's idle rows, and finished turns this phone acknowledged). */
  idle: MobileAgentRow[];
  /** A Workroom row's state from the snapshot; absent for another app's agent (it keeps the Mac's label). */
  presentation: ReadonlyMap<string, WorkroomActivityPresentation>;
  /**
   * Workroom rows the snapshot says have ended since the list was read. They are left out of both groups (an ended
   * session is not 활동 중, and opening it would open nothing), and the caller re-reads `agents.list` — the Mac drops it.
   */
  ended: string[];
}

const rank = new Map<WorkroomActivityGroup, number>(WORKROOM_ACTIVITY_GROUPS.map((group, index) => [group.id, index]));

/** The Mac's own row state in the feed's groups (for a row the snapshot does not name). */
export function fromMacState(row: Pick<MobileAgentRow, 'state'>): WorkroomActivityPresentation {
  if (row.state === 'needs-answer') return {group: 'needs-answer', label: '응답 필요', tone: 'needs-answer'};
  if (row.state === 'working') return {group: 'working', label: '작업 중', tone: 'working'};
  return {group: 'waiting', label: '대기', tone: 'waiting'};
}

/** One Workroom row's state on this phone. The snapshot wins; a row it does not name keeps the Mac's list state. */
export function remoteAgentPresentation(row: Pick<MobileAgentRow, 'ref' | 'state'>, entry: AiTerminalActivityEntry | undefined, acks: RemoteActivityAcks): WorkroomActivityPresentation {
  if (!entry) return fromMacState(row);
  return remoteActivityPresentation({id: row.ref, state: 'running'} as AiTerminalSummary, entry, acks);
}

/**
 * The list's two groups with the snapshot laid over. `null` when there is no snapshot: the caller keeps the Mac's own
 * grouping and labels (an older Mac reads exactly as before).
 */
export function overlayRemoteAgents(rows: readonly MobileAgentRow[], activity: ReadonlyMap<string, AiTerminalActivityEntry> | null, acks: RemoteActivityAcks): RemoteAgentsOverlay | null {
  if (!activity) return null;
  const presentation = new Map<string, WorkroomActivityPresentation>();
  const ended: string[] = [];
  const keyed = rows.flatMap((row, index) => {
    if (row.kind === 'workroom' && activity.get(row.ref)?.state === 'exited') { ended.push(row.ref); return []; }
    const shown = row.kind === 'workroom' ? remoteAgentPresentation(row, activity.get(row.ref), acks) : fromMacState(row);
    if (row.kind === 'workroom') presentation.set(row.ref, shown);
    return [{row, index, group: shown.group}];
  });
  const active = keyed.filter(item => item.group !== 'waiting')
    .sort((a, b) => (rank.get(a.group) ?? 0) - (rank.get(b.group) ?? 0) || a.index - b.index).map(item => item.row);
  const idle = keyed.filter(item => item.group === 'waiting').map(item => item.row);
  return {active, idle, presentation, ended};
}

/** The live Workroom rows the snapshot can speak for: the list asks the Mac about the feature only when there is one. */
export function remoteAgentsHaveWorkrooms(rows: readonly Pick<MobileAgentRow, 'kind'>[]): boolean {
  return rows.some(row => row.kind === 'workroom');
}

/** How a row reads now: a Workroom row from the overlay when there is one, every other row (and a Workroom without an
 *  overlay) from the Mac's own state. */
function shownOf(row: Pick<MobileAgentRow, 'ref' | 'kind' | 'state'>, presentation: ReadonlyMap<string, WorkroomActivityPresentation> | null | undefined): WorkroomActivityPresentation {
  return (row.kind === 'workroom' ? presentation?.get(row.ref) : undefined) ?? fromMacState(row);
}

export interface RemoteAgentsGroupCount {group: WorkroomActivityGroup; title: string; count: number}
/**
 * The one count line under 「활동 중 N」 (2026-12-07): 응답 필요 · 작업 중 · 완료 · 응답 멈춤 · 실행 중, in the feed's order, zeros
 * left out. A line, not sub-headings: the rows keep a held order while touched (`useHeldRowOrder`), so a heading would not
 * stay true of every row under it. 대기 and 종료 are not 활동 중.
 */
export function remoteAgentsGroupCounts(rows: readonly Pick<MobileAgentRow, 'ref' | 'kind' | 'state'>[], presentation: ReadonlyMap<string, WorkroomActivityPresentation> | null | undefined): RemoteAgentsGroupCount[] {
  const counts = new Map<WorkroomActivityGroup, number>();
  for (const row of rows) { const group = shownOf(row, presentation).group; counts.set(group, (counts.get(group) ?? 0) + 1); }
  return WORKROOM_ACTIVITY_GROUPS.filter(({id}) => id !== 'waiting' && id !== 'ended' && (counts.get(id) ?? 0) > 0)
    .map(({id, title}) => ({group: id, title, count: counts.get(id)!}));
}
export const remoteAgentsCountsText = (counts: readonly RemoteAgentsGroupCount[]): string => counts.map(item => `${item.title} ${item.count}`).join(' · ');

/**
 * 「안 읽음만」 (2026-12-07): a row this phone has not opened yet that waits for the person — 응답 필요, 완료, 응답 멈춤. A 완료 still in
 * 활동 중 is unacknowledged by construction (an acknowledged turn reads 대기, src/remoteWorkroomActivity.ts). Another app's row
 * counts when the Mac says it needs an answer. Only hides rows; never acknowledges or clears anything.
 */
export function remoteAgentUnread(row: Pick<MobileAgentRow, 'ref' | 'kind' | 'state'>, presentation: ReadonlyMap<string, WorkroomActivityPresentation> | null | undefined): boolean {
  const group = shownOf(row, presentation).group;
  return group === 'needs-answer' || group === 'finished' || group === 'stopped';
}

/** The selected Mac's Workroom counts for 「연결한 Mac」 (2026-12-07): Workroom rows of the overlay only. */
export interface RemoteAgentsWorkroomCounts {needsAnswer: number; finished: number; stopped: number; working: number}
export function remoteAgentsWorkroomCounts(overlay: Pick<RemoteAgentsOverlay, 'active' | 'presentation'> | null): RemoteAgentsWorkroomCounts | null {
  if (!overlay) return null;
  const counts = {needsAnswer: 0, finished: 0, stopped: 0, working: 0};
  for (const row of overlay.active) {
    if (row.kind !== 'workroom') continue;
    const group = overlay.presentation.get(row.ref)?.group;
    if (group === 'needs-answer') counts.needsAnswer++;
    else if (group === 'finished') counts.finished++;
    else if (group === 'stopped') counts.stopped++;
    else if (group === 'working') counts.working++;
  }
  return counts;
}
