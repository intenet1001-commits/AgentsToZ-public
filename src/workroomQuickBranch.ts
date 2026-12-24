/**
 * The 「+ 워크트리」 quick start (M4 ⑤, 2026-12-05): a project's new worktree and Workroom session from the sidebar in two
 * operations — open the popover, press an AI. Pure; the popover is src/ProjectQuickWorktreeStart.tsx.
 *
 * - The branch name is made for the person (`az/<MMDD>-<HHmm>-<4 base36>`), ASCII only so it passes both
 *   normalizeWorkroomBranchName and workroomWorktreeDirName (src/workroomStartFrom.ts). They can still edit it.
 * - An uncertain answer never leads to a second worktree: the name asked with is kept (window memory, per project) and
 *   offered again, and the 「시작 위치」 host reuses a branch that already has a worktree (`created:false`). A new name is
 *   drawn only when the person presses 「새 이름」 or the request succeeded.
 */
import {normalizeWorkroomBranchName, type WorkroomStartFromWorktree} from './workroomStartFrom';

const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz';
const two = (n: number) => String(n).padStart(2, '0');

export function quickBranchName(now: Date = new Date(), random: () => number = Math.random): string {
  let suffix = '';
  for (let i = 0; i < 4; i++) suffix += BASE36[Math.min(35, Math.max(0, Math.floor(random() * 36)))];
  return normalizeWorkroomBranchName(`az/${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}-${suffix}`);
}

/**
 * What this window knows about a name it asked with, by project ID: `flying` while the request is out (a popover reopened
 * meanwhile says so instead of 'unknown'), `unknown` when the answer never arrived, `made` when the host said it made (or
 * already had) the worktree but could not list it yet. Cleared on success, a definite refusal or 「새 이름」.
 */
export type QuickBranchState = 'flying' | 'unknown' | 'made';
const pending = new Map<string, {branch: string; state: QuickBranchState}>();
const listeners = new Set<() => void>();
let version = 0;
const changed = () => { version++; for (const listener of [...listeners]) listener(); };
export const quickBranchPending = {
  get: (projectId: string): string | null => pending.get(projectId)?.branch ?? null,
  state: (projectId: string): QuickBranchState | null => pending.get(projectId)?.state ?? null,
  remember(projectId: string, branch: string, state: QuickBranchState = 'flying') { if (pending.size > 200) pending.clear(); pending.set(projectId, {branch, state}); changed(); },
  settle(projectId: string, state: QuickBranchState) { const entry = pending.get(projectId); if (entry) { pending.set(projectId, {...entry, state}); changed(); } },
  forget(projectId: string) { if (pending.delete(projectId)) changed(); },
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  version: () => version,
  clearForTests() { pending.clear(); changed(); },
};

/**
 * How a failed create ends, from the thrown error (src/aiTerminalClient.ts marks a host answer `serverRejected` with its
 * code). Only codes the host sends before it touches the repository count as a refusal; a lost answer, a timeout, a
 * failed git step or an uncoded error stays `unknown` (the name is kept and nothing is resent by itself). `made`: the host
 * made or already had the worktree but could not list it — the name is kept so pressing again reuses it.
 */
export type QuickCreateFailure = 'unknown' | 'made' | 'refused';
const REFUSED_BEFORE_ANY_CHANGE = new Set(['WORKROOM_START_FROM_INVALID', 'WORKROOM_START_FROM_WORKTREE_LIMIT', 'WORKROOM_START_FROM_PATH_TAKEN', 'WORKROOM_START_FROM_GIT_UNREADABLE']);
const MADE_UNLISTED = new Set(['WORKROOM_START_FROM_CREATED_UNLISTED', 'WORKROOM_START_FROM_EXISTING_UNLISTED']);
export function quickCreateFailure(reason: unknown): QuickCreateFailure {
  const error = reason as {serverRejected?: unknown; code?: unknown} | null | undefined;
  if (!error || error.serverRejected !== true || typeof error.code !== 'string') return 'unknown';
  if (MADE_UNLISTED.has(error.code)) return 'made';
  return REFUSED_BEFORE_ANY_CHANGE.has(error.code) || error.code.startsWith('WORKSPACE_LEASE_') ? 'refused' : 'unknown';
}

/**
 * Why the popover's AI buttons cannot start right now, or null when they can (M4 review 2026-12-06).
 * - A chosen existing worktree makes nothing, so nothing here holds it back — not even another create still out.
 * - `reuseKept`: the name field still holds a kept name whose answer did not arrive ('unknown') or whose worktree the
 *   host made but could not list ('made'). Pressing again asks to reuse it, and the host answers that before its limit
 *   check (src/workroomStartFromHost.ts: `existingFor` before `refuseAtLimit`), so the hard limit does not hold it back:
 *   a worktree that was made opens, one that was not is refused with the host's own sentence.
 * - `mayCreateNew: null`: the options have not been read yet; the host checks the limit again when asked.
 */
export type QuickCreateBlock = 'not-git' | 'flying' | 'limit' | null;
export function quickCreateBlock(state: {existing: boolean; notGit: boolean; flying: boolean; mayCreateNew: boolean | null; reuseKept: boolean}): QuickCreateBlock {
  if (state.existing) return null;
  if (state.notGit) return 'not-git';
  if (state.flying) return 'flying';
  return state.mayCreateNew === false && !state.reuseKept ? 'limit' : null;
}

/** The note under a kept name whose answer did not arrive. At the hard limit pressing again can only reuse what was made. */
export function quickUnknownText(atLimit: boolean): string {
  return atLimit
    ? '직전 요청의 결과를 확인하지 못했습니다. 같은 이름으로 다시 누르면 이미 만들어진 워크트리를 다시 씁니다 — 만들어지지 않았다면 워크트리 한도 때문에 새로 만들지 않습니다.'
    : '직전 요청의 결과를 확인하지 못했습니다. 같은 이름으로 다시 누르면, 이미 만들어졌으면 그 워크트리를 다시 쓰고 아니면 새로 만듭니다.';
}

/** A reopened popover while its project's create is still out: what happens to it, and what can still be done here. */
export function quickFlyingText(branch: string, existingListed: boolean): string {
  return `「${branch}」 워크트리를 만드는 요청이 아직 진행 중입니다. 만들어지면 그 작업 세션이 열리고, 안 되면 알림으로 알려 드립니다.`
    + (existingListed ? ' 그동안 새 워크트리는 만들지 않습니다 — 「기존 워크트리」에서는 바로 시작할 수 있습니다.' : ' 그동안 새 워크트리는 만들지 않습니다.');
}

/** An unknown create result that arrived after the popover closed (said by the window, not the popover): the same reuse path. */
export function quickUnknownLateText(branch: string): string {
  return `「${branch}」 워크트리 요청의 결과를 확인하지 못했습니다. 「+ 워크트리」에서 같은 이름으로 다시 누르면, 이미 만들어졌으면 그 워크트리를 다시 쓰고 아니면 새로 만듭니다.`;
}

/** Whether the 「시작 위치」 options were refused because the folder is not a Git repository: no worktree can be made there. */
export function quickOptionsNotGit(reason: unknown): boolean {
  const error = reason as {serverRejected?: unknown; code?: unknown} | null | undefined;
  return error?.serverRejected === true && error.code === 'WORKROOM_START_FROM_GIT_UNREADABLE';
}

/** The project's existing linked worktrees to offer: ones this quick start made (`az/`) first, newest name first. */
export function quickStartWorktrees(worktrees: readonly WorkroomStartFromWorktree[], limit = 6): WorkroomStartFromWorktree[] {
  const quick = (item: WorkroomStartFromWorktree) => item.branch?.startsWith('az/') ? 0 : 1;
  return [...worktrees].sort((a, b) => quick(a) - quick(b) || (b.branch ?? '').localeCompare(a.branch ?? '')).slice(0, limit);
}
