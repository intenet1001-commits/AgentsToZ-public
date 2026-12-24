import {WORKTREE_DECIDE_DAYS,WORKTREE_HARD_LIMIT,WORKTREE_RECOMMENDED_MAX,WORKTREE_REVIEW_DAYS} from './worktreeHygiene';

/**
 * Worktree lifecycle, shared through every agent's global instructions (Claude, Codex, Antigravity, Hermes).
 * 2026-11-30: agents in one repository had left 139 linked worktrees, many idle for weeks with ~77 GB of build
 * output, and much of that work was never merged. Each agent created worktrees freely and nothing asked it to finish.
 * The limits live in src/worktreeHygiene.ts; agentstoz_use_read_project_git view=worktrees applies them.
 */
export const WORKTREE_LIFECYCLE_POLICY = `## Worktree lifecycle

A git worktree is a temporary place for one task, not storage. Finish what you start.
- Before creating a worktree in a registered project, count its linked worktrees with
  \`agentstoz_use_read_project_git\` view=worktrees (or \`git worktree list\`). Above ${WORKTREE_RECOMMENDED_MAX}, finish or retire
  one first unless the user asked for parallel work. At ${WORKTREE_HARD_LIMIT} or more, do not create another: finish, merge
  or retire existing ones first and tell the user. Do small changes in the current checkout, and reuse your
  own worktree rather than making a new one per attempt.
- A task in a worktree is finished only when its change passed the project's checks and is merged into the
  default branch, or the user agreed to abandon it; then remove the worktree and delete its merged branch.
  Pushing, merging into a shared branch and deploying still follow the project's rules and the user's approval.
- Commit work in progress before pausing. Before ending a session, report every worktree you created that is
  still open: branch, unmerged commits, uncommitted changes and the next step.
- Idle ${WORKTREE_REVIEW_DAYS} days: check whether it is still in progress. Idle ${WORKTREE_DECIDE_DAYS} days: decide with the user — complete and
  merge, or record why and retire it, keeping a branch or checkpoint ref when it holds unique work.
- Do not copy heavy build output into every worktree: link or share dependency and build folders where the
  project supports it, and delete rebuildable output when retiring a worktree.
- Never remove a dirty, locked or another session's worktree, never delete a branch with unmerged commits,
  and never force-remove anything without the user's explicit OK.`;
