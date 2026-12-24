/**
 * The main window's per-project activity (M4 ⑦, 2026-12-05): which of this Mac's Workroom sessions belong to a project
 * (its main checkout and its worktrees), in the order a person should look at them, and which session ⌘J opens next.
 * Pure — the input is the activity long-poll the main window already runs (useWorkroomActivity), never a new poll.
 *
 * - A session belongs to the project root workroomProjectRoot gives (src/workroomProjects.ts): a registered worktree or a
 *   `rwt_` worktree target goes under its main project. A target the window does not know joins no project — the tab badge
 *   still counts it.
 * - Order: 응답 필요 (longest wait first) › 완료/응답 멈춤 › 작업 중 › the rest (newest first). Ended sessions are left out.
 * - ⌘J and 「응답 필요 N」 mean the same as the pop-out rail's ⌘J: sessions waiting on a question only. A finished turn
 *   is shown on the project's line, not jumped to.
 */
import type {WorkroomActivityView} from './workroomActivityProtocol';
import {workroomActivityPresentation, workroomAttentionCount, type WorkroomActivityPresentation} from './workroomActivityView';
import {workroomProjectRoot, type WorkroomProjectReference} from './workroomProjects';

export interface ProjectActivityChip {
  sessionId: string;
  targetId: string;
  agent: string;
  state: WorkroomActivityView['state'];
  since: number;
  presentation: WorkroomActivityPresentation;
  /** The worktree's label when the session runs in one of the project's worktrees; null in the main checkout. */
  worktree: string | null;
}

/** At most this many chips per project are drawn; the rest are 「외 N」. */
export const PROJECT_ACTIVITY_CHIPS = 4;

const rank = (state: WorkroomActivityView['state']) => state === 'needs-answer' ? 0 : state === 'turn-finished' ? 1 : state === 'working' ? 2 : 3;

/** A worktree target's own part: an unregistered (`rwt_`) worktree's inventory label is already 「<project> · <branch>」. */
function worktreePart(rootLabel: string | undefined, label: string): string {
  const prefix = rootLabel ? `${rootLabel} · ` : '';
  return prefix && label.startsWith(prefix) && label.length > prefix.length ? label.slice(prefix.length) : label;
}

/** The Workroom window title for a session in `target` under `root`: 「<project> · <worktree>」, the project named once. */
export function projectActivityWindowTitle(root: {targetId: string; label: string} | undefined, target: {targetId: string; label: string} | undefined): string {
  if (!target) return '';
  if (!root || root.targetId === target.targetId) return target.label;
  return `${root.label} · ${worktreePart(root.label, target.label)}`;
}

/** Chips by project root ID. Sessions whose target the window does not know are not placed. */
export function projectActivityByRoot(views: Iterable<WorkroomActivityView>, projects: ReadonlyMap<string, WorkroomProjectReference>): Map<string, ProjectActivityChip[]> {
  const byRoot = new Map<string, ProjectActivityChip[]>();
  for (const view of views) {
    if (view.state === 'exited') continue;
    const root = workroomProjectRoot(projects, view.targetId);
    if (!root) continue;
    const target = projects.get(view.targetId);
    const chip: ProjectActivityChip = {sessionId: view.sessionId, targetId: view.targetId, agent: view.agent, state: view.state, since: view.since,
      presentation: workroomActivityPresentation('running', view), worktree: root !== view.targetId && target ? worktreePart(projects.get(root)?.label, target.label) : null};
    const list = byRoot.get(root);
    if (list) list.push(chip); else byRoot.set(root, [chip]);
  }
  for (const list of byRoot.values()) list.sort((a, b) => {
    const ra = rank(a.state), rb = rank(b.state);
    return ra - rb || (ra === 0 ? a.since - b.since : b.since - a.since) || a.sessionId.localeCompare(b.sessionId);
  });
  return byRoot;
}

/** Targets the activity names that the window cannot place yet. */
export function unknownActivityTargets(views: Iterable<WorkroomActivityView>, projects: ReadonlyMap<string, WorkroomProjectReference>): string[] {
  const unknown = new Set<string>();
  for (const view of views) if (view.state !== 'exited' && !projects.has(view.targetId)) unknown.add(view.targetId);
  return [...unknown].sort();
}

/**
 * Whether to read the target inventory again for these unknown targets: only when one of them was not asked about in
 * the last `minMs`. Marks the ones it says yes for. No timer — called when the activity changes.
 */
export function targetInventoryDue(unknown: readonly string[], asked: Map<string, number>, now: number, minMs = 60_000): boolean {
  const due = unknown.filter(id => now - (asked.get(id) ?? -Infinity) >= minMs);
  if (!due.length) return false;
  if (asked.size > 500) asked.clear();
  for (const id of unknown) asked.set(id, now);
  return true;
}

/** Sessions waiting on a question, longest wait first. */
export function attentionSessions(views: Iterable<WorkroomActivityView>): WorkroomActivityView[] {
  return [...views].filter(view => view.state === 'needs-answer').sort((a, b) => a.since - b.since || a.sessionId.localeCompare(b.sessionId));
}

/** The session ⌘J opens: the one after `after` in that order (round), or the first; null when none waits. */
export function nextAttentionSession(views: Iterable<WorkroomActivityView>, after?: string | null): WorkroomActivityView | null {
  const list = attentionSessions(views);
  if (!list.length) return null;
  const index = after ? list.findIndex(view => view.sessionId === after) : -1;
  return list[(index + 1) % list.length]!;
}

/**
 * The two numbers the 「대화 세션」 tab shows side by side, from one pass: `waiting` (a question — the 「응답 필요」 button
 * and ⌘J) and `total` (the existing badge: a question or an unseen turn end).
 */
export function workroomAttentionCounts(views: Iterable<WorkroomActivityView>): {waiting: number; total: number} {
  const list = [...views];
  return {waiting: list.filter(view => view.state === 'needs-answer').length, total: workroomAttentionCount(list)};
}
