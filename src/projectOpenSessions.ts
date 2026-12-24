import {isAbsolute, join, relative} from 'node:path';
import {buildWorktreeContextCandidates, type WorktreeContextProject} from './worktreeContextCandidates';
import {resolveContextSessionProjectBinding, type ContextSessionProjectBinding} from './contextSessionProject';
import {contextSessionProjectPath, type ContextSession} from './contextSessionMemoryPath';
import {normalizeContextSurfacePresence, visibleContextSessions} from './contextSessionVisibility';

/**
 * The AI conversations open on this Mac for one registered project, for `agentstoz_use_project_status`.
 *
 * Before this, an AI that asked AgentsToZ "is DEV open in Orca?" (Grok Bot, 2026-11-07) could only list Workroom
 * sessions and answered that it could not tell, although the app's own 「열린 AI 세션」 already knew. The rows are the same
 * `/api/context-usage` rows the dock shows, with the dock's visibility rule (stale, closed and unverifiable windows are
 * left out) and its cwd → project rule. Only where and how fresh — never a title, a path or any conversation content,
 * because the caller may be a cloud AI.
 */
export const PROJECT_OPEN_SESSION_LIMIT = 20;

export type ProjectOpenSession = {
  agent: 'claude' | 'codex';
  /** The dock's label for where it runs, e.g. 「Orca 워크트리」, 「ChatGPT 데스크탑」, 「cmux」. */
  where: string;
  surfaceKind: string;
  /** live: the host confirmed the window or pane exists right now. recent: activity was recorded lately, but this
   *  host cannot check that window (a desktop app or a plain terminal), so it may already be closed. */
  presence: 'live' | 'recent';
  state: 'active' | 'idle';
  minutesSinceActivity: number;
  /** The linked worktree's name when the conversation runs in one, otherwise null (the project folder itself). */
  worktree: string | null;
  /** It runs inside an AgentsToZ Workroom (also listed by agentstoz_use_list_workroom_sessions). */
  inWorkroom: boolean;
};

export type ProjectOpenSessions = {
  sessions: ProjectOpenSession[];
  /** Matching conversations before the limit. */
  total: number;
  /** False when this Mac has never captured AI usage (the status-line hook is missing); then an empty list proves nothing. */
  captureInstalled: boolean;
};

export function projectOpenSessions(input: {
  projectId: string;
  sessions: readonly ContextSession[];
  projects: readonly WorktreeContextProject[];
  /** `git worktree list` of this project: the authority for which linked worktrees (Orca's included) belong to it. */
  worktreePaths: readonly string[];
  captureInstalled: boolean;
  limit?: number;
}): ProjectOpenSessions {
  const candidates = buildWorktreeContextCandidates(input.projects, {[input.projectId]: input.worktreePaths.map(path => ({path}))});
  // Ownership follows the dock (the folder the conversation was opened for); the worktree it is in right now follows its cwd,
  // so a Claude started in the project and moved into a linked worktree is reported in that worktree.
  const worktreeOf = (owner: ContextSessionProjectBinding, current: ContextSessionProjectBinding | null) =>
    current?.projectId === owner.projectId && current.relation === 'worktree' ? current.worktreeName
      : owner.relation === 'worktree' ? owner.worktreeName : null;
  const matched = visibleContextSessions(input.sessions)
    .flatMap(session => {
      const binding = resolveContextSessionProjectBinding(candidates, contextSessionProjectPath(session));
      if (binding.projectId !== input.projectId || (session.state !== 'active' && session.state !== 'idle')) return [];
      const row: ProjectOpenSession = {
        agent: session.sourceAgent,
        where: session.surfaceLabel,
        surfaceKind: session.surfaceKind,
        presence: normalizeContextSurfacePresence(session.surfacePresence) === 'live' ? 'live' : 'recent',
        state: session.state,
        minutesSinceActivity: Math.max(0, Math.floor(session.ageMs / 60_000)),
        worktree: worktreeOf(binding, session.cwd ? resolveContextSessionProjectBinding(candidates, session.cwd) : null),
        inWorkroom: !!session.workroomSessionId,
      };
      return [{row, ageMs: session.ageMs}];
    })
    .sort((left, right) => left.ageMs - right.ageMs);
  const limit = Math.max(1, Math.min(input.limit ?? PROJECT_OPEN_SESSION_LIMIT, PROJECT_OPEN_SESSION_LIMIT));
  return {sessions: matched.slice(0, limit).map(entry => entry.row), total: matched.length, captureInstalled: input.captureInstalled};
}

/**
 * This project's folder inside each linked worktree (Orca's `~/orca/workspaces/...` ones included). The main worktree is
 * left out — the project's own row already covers it. A project registered as a subfolder of a larger repository gets
 * the same subfolder in every linked worktree; a project outside the main worktree gets none.
 */
export function projectWorktreeFolders(projectRoot: string, worktrees: readonly string[]): string[] {
  const [main, ...linked] = worktrees;
  if (!main) return [];
  const inside = relative(main, projectRoot);
  if (inside === '..' || inside.startsWith('../') || isAbsolute(inside)) return [];
  return linked.map(path => inside ? join(path, inside) : path);
}
