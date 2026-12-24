/**
 * Worktree lifecycle limits for one repository, shared by the read-only git view (src/projectGitRead.ts), the agent
 * guidance (src/worktreeLifecyclePolicy.ts) and the skills that review unfinished work.
 *
 * Why these numbers (2026-11-30, after 139 linked worktrees piled up in this repository):
 * - Parallel agent work is bounded by how much a person can review and merge, not by git. Practitioner reports put
 *   that at three to five concurrent tasks, so more than RECOMMENDED linked worktrees means work is starting faster
 *   than it is finishing.
 * - At HARD_LIMIT the guidance stops new worktrees until existing ones are merged or retired.
 * - Trunk-based practice (DORA) merges branches within hours to a day or two. A worktree idle REVIEW_DAYS needs a look;
 *   idle DECIDE_DAYS it needs a decision: complete and merge, or record why and retire it.
 * The limits are guidance signals, never deletion approval: the agent re-checks git evidence before acting.
 */
export const WORKTREE_RECOMMENDED_MAX = 5;
export const WORKTREE_HARD_LIMIT = 10;
export const WORKTREE_REVIEW_DAYS = 3;
export const WORKTREE_DECIDE_DAYS = 7;

export type WorktreeRecommendation =
  | 'remove-merged'   // merged into the default branch and clean: remove the worktree and delete its merged branch
  | 'prune-missing'   // its folder is gone: `git worktree prune`
  | 'locked'          // a tool or person locked it: leave it, ask its owner
  | 'decide-stale'    // idle DECIDE_DAYS or more: complete and merge, or retire with a recorded reason
  | 'review-idle'     // idle REVIEW_DAYS or more: check whether it is still being worked on
  | 'active'
  | 'unknown';        // its state could not be read

export interface WorktreeObservation {
  name: string;
  branch: string | null;
  detached: boolean;
  locked: boolean;
  missing: boolean;
  /** Commits not in the default branch; null when the default branch or the relation is unknown. */
  uniqueCommits: number | null;
  /** Latest of its HEAD commit time and its index change, ISO 8601; null when unreadable. */
  lastActivityAt: string | null;
  /** null when the working tree status was not read. */
  dirty: boolean | null;
}

export interface WorktreeHygieneEntry extends WorktreeObservation {
  idleDays: number | null;
  merged: boolean | null;
  recommendation: WorktreeRecommendation;
}

export type WorktreeBudgetState = 'ok' | 'over-recommended' | 'at-limit';

export interface WorktreeHygieneSummary {
  linked: number;
  limits: { recommendedMax: number; hardLimit: number; reviewDays: number; decideDays: number };
  state: WorktreeBudgetState;
  /** False at or above the hard limit: finish, merge or retire existing worktrees before creating another. */
  mayCreateNew: boolean;
  counts: Record<WorktreeRecommendation, number>;
  worktrees: WorktreeHygieneEntry[];
  guidance: string;
}

function idleDays(at: string | null, now: number): number | null {
  if (!at) return null;
  const time = Date.parse(at);
  return Number.isFinite(time) ? Math.max(0, Math.floor((now - time) / 86_400_000)) : null;
}

export function worktreeRecommendation(entry: WorktreeObservation, defaultReliable: boolean, now = Date.now()): WorktreeRecommendation {
  if (entry.missing) return 'prune-missing';
  if (entry.locked) return 'locked';
  if (entry.dirty === null && entry.uniqueCommits === null) return 'unknown';
  if (defaultReliable && entry.uniqueCommits === 0 && entry.dirty === false) return 'remove-merged';
  const days = idleDays(entry.lastActivityAt, now);
  if (days === null) return 'unknown';
  if (days >= WORKTREE_DECIDE_DAYS) return 'decide-stale';
  if (days >= WORKTREE_REVIEW_DAYS) return 'review-idle';
  return 'active';
}

export function summarizeWorktreeHygiene(input: {
  observations: readonly WorktreeObservation[];
  defaultReliable: boolean;
  now?: number;
}): WorktreeHygieneSummary {
  const now = input.now ?? Date.now();
  const worktrees = input.observations.map((entry): WorktreeHygieneEntry => ({
    ...entry,
    idleDays: idleDays(entry.lastActivityAt, now),
    merged: input.defaultReliable && entry.uniqueCommits !== null ? entry.uniqueCommits === 0 : null,
    recommendation: worktreeRecommendation(entry, input.defaultReliable, now),
  }));
  const counts: Record<WorktreeRecommendation, number> = {
    'remove-merged': 0, 'prune-missing': 0, locked: 0, 'decide-stale': 0, 'review-idle': 0, active: 0, unknown: 0,
  };
  for (const entry of worktrees) counts[entry.recommendation]++;
  // A folder that no longer exists only needs pruning; it does not hold work that competes for review.
  const linked = worktrees.filter(entry => !entry.missing).length;
  const state: WorktreeBudgetState = linked >= WORKTREE_HARD_LIMIT ? 'at-limit'
    : linked > WORKTREE_RECOMMENDED_MAX ? 'over-recommended' : 'ok';
  return {
    linked,
    limits: { recommendedMax: WORKTREE_RECOMMENDED_MAX, hardLimit: WORKTREE_HARD_LIMIT, reviewDays: WORKTREE_REVIEW_DAYS, decideDays: WORKTREE_DECIDE_DAYS },
    state,
    mayCreateNew: linked < WORKTREE_HARD_LIMIT,
    counts,
    worktrees,
    guidance: worktreeGuidance(state, linked, counts),
  };
}

function worktreeGuidance(state: WorktreeBudgetState, linked: number, counts: Record<WorktreeRecommendation, number>): string {
  const cleanup = [
    counts['remove-merged'] ? `merged and clean ${counts['remove-merged']} (remove them and delete their merged branches)` : '',
    counts['prune-missing'] ? `missing folder ${counts['prune-missing']} (git worktree prune)` : '',
    counts['decide-stale'] ? `idle ${WORKTREE_DECIDE_DAYS}+ days ${counts['decide-stale']} (complete and merge, or retire with the user's OK)` : '',
    counts['review-idle'] ? `idle ${WORKTREE_REVIEW_DAYS}+ days ${counts['review-idle']} (check whether still in progress)` : '',
  ].filter(Boolean).join('; ');
  const head = state === 'at-limit'
    ? `${linked} linked worktrees reach the limit of ${WORKTREE_HARD_LIMIT}. Do not create another: finish, merge or retire existing ones first and tell the user.`
    : state === 'over-recommended'
      ? `${linked} linked worktrees exceed the recommended ${WORKTREE_RECOMMENDED_MAX}. Finish or retire one before starting new parallel work unless the user asked for it.`
      : `${linked} linked worktrees, within the recommended ${WORKTREE_RECOMMENDED_MAX}.`;
  return cleanup ? `${head} Cleanup candidates: ${cleanup}. Re-check git evidence before removing anything; never remove dirty, locked or another session's worktrees, or delete unmerged branches, without the user's OK.` : head;
}
