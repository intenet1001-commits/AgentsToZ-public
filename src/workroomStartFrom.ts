/**
 * 「시작 위치」 in the Workroom 「+ 새 세션」 card (mission 9, 2026-12-01): start a new session in an existing linked
 * worktree of the chosen project, on a branch (a new worktree under the primary checkout's `worktrees/`), or on a
 * GitHub pull request (`gh pr checkout` inside a new worktree) — what Paseo offers when it starts an agent.
 *
 * - Only this Mac's panel calls it (a management-gated local path). The phone's Workroom DTOs are untouched.
 * - Paths never cross HTTP: the request names opaque targetIds and the answer names the new worktree's targetId, which
 *   the ordinary launch then resolves again from a fresh Git inventory.
 * - The worktree lifecycle limits (src/worktreeHygiene.ts) apply: above RECOMMENDED the card warns, at HARD_LIMIT it
 *   refuses to create another. Reusing a worktree that already has the branch never counts as a new one.
 * - A PR is fetched only through an authenticated GitHub CLI. Signed out, missing, or a non-GitHub origin: refused with
 *   a sentence saying why — no anonymous fetch in its place.
 * This file is browser-safe (the panel imports it); the Git/gh side is src/workroomStartFromHost.ts.
 * - Every repository write runs under the primary checkout's workspace lease. Nothing forces: no `--force`, no `-D`;
 *   a failed PR checkout removes only the clean worktree this request just made, and says so when it cannot.
 */
import {WORKTREE_HARD_LIMIT, WORKTREE_RECOMMENDED_MAX, type WorktreeBudgetState} from './worktreeHygiene';

export const WORKROOM_START_FROM_PATH = '/api/agent-runtime/workroom-start-from';
const TARGET_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const BRANCH_MAX = 120;
const PR_MAX = 9_999_999;

export type WorkroomStartFromRequest =
  | {operation: 'options'; targetId: string}
  | {operation: 'branch'; targetId: string; branch: string}
  /** `forkConfirmed`: the person pressed 「외부 PR 가져오기」 for this PR after the fork warning. Only `true` counts. */
  | {operation: 'pr'; targetId: string; pr: number; forkConfirmed?: true};

/** The host's answer when a PR comes from a fork and the person has not confirmed it yet (nothing was fetched). */
export const WORKROOM_START_FROM_FORK_UNCONFIRMED = 'WORKROOM_START_FROM_PR_FORK_UNCONFIRMED';

export interface WorkroomStartFromWorktree {targetId: string; label: string; branch: string | null; locked: boolean}

export interface WorkroomStartFromBudget {
  linked: number;
  recommendedMax: number;
  hardLimit: number;
  state: WorktreeBudgetState;
  mayCreateNew: boolean;
  message: string;
}

export type WorkroomStartFromGithubState = 'ready' | 'no-cli' | 'signed-out' | 'not-github' | 'unknown';

export interface WorkroomStartFromOptions {
  projectTargetId: string;
  worktrees: WorkroomStartFromWorktree[];
  budget: WorkroomStartFromBudget;
  github: {state: WorkroomStartFromGithubState; message: string};
}

export interface WorkroomStartFromResult {
  targetId: string;
  branch: string;
  /** False when the branch already had a worktree (or is the primary checkout's): nothing new was made. */
  created: boolean;
  budget: WorkroomStartFromBudget;
  notice: string;
}

export class WorkroomStartFromError extends Error {
  constructor(message: string, readonly code: string, readonly status = 409) { super(message); }
}

const invalid = (message: string) => new WorkroomStartFromError(message, 'WORKROOM_START_FROM_INVALID', 400);

/** Strict: unknown keys, a missing target or a malformed branch/PR are refused before anything runs. */
export function parseWorkroomStartFromRequest(body: unknown): WorkroomStartFromRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('시작 위치 요청 형식이 올바르지 않습니다.');
  const value = body as Record<string, unknown>;
  const operation = value.operation;
  const allowed = operation === 'options' ? ['operation', 'targetId'] : operation === 'branch' ? ['operation', 'targetId', 'branch']
    : operation === 'pr' ? ['operation', 'targetId', 'pr', 'forkConfirmed'] : null;
  if (!allowed || Object.keys(value).some(key => !allowed.includes(key))) throw invalid('허용되지 않은 시작 위치 요청입니다.');
  if (typeof value.targetId !== 'string' || !TARGET_ID_RE.test(value.targetId)) throw invalid('프로젝트를 먼저 고르세요.');
  const targetId = value.targetId;
  if (operation === 'options') return {operation, targetId};
  if (operation === 'branch') return {operation, targetId, branch: normalizeWorkroomBranchName(value.branch)};
  const pr = typeof value.pr === 'string' && /^\d+$/.test(value.pr.trim()) ? Number(value.pr.trim()) : value.pr;
  if (typeof pr !== 'number' || !Number.isSafeInteger(pr) || pr < 1 || pr > PR_MAX) throw invalid('PR 번호는 1 이상의 숫자로 적어 주세요.');
  if (value.forkConfirmed !== undefined && value.forkConfirmed !== true) throw invalid('허용되지 않은 시작 위치 요청입니다.');
  return value.forkConfirmed === true ? {operation: 'pr', targetId, pr, forkConfirmed: true} : {operation: 'pr', targetId, pr};
}

/**
 * A branch name a person typed. Git's own `check-ref-format --branch` runs again on the Mac; this refuses early what
 * git would refuse or what would read as an option (`-x`), and never rewrites the name into another branch silently.
 */
export function normalizeWorkroomBranchName(raw: unknown): string {
  if (typeof raw !== 'string') throw invalid('브랜치 이름을 적어 주세요.');
  const branch = raw.trim().replace(/^refs\/heads\//, '');
  if (!branch) throw invalid('브랜치 이름을 적어 주세요.');
  if (branch.length > BRANCH_MAX) throw invalid(`브랜치 이름은 ${BRANCH_MAX}자 이하로 적어 주세요.`);
  if (branch.startsWith('-') || branch.startsWith('/') || branch.endsWith('/') || branch.endsWith('.') || branch.endsWith('.lock')
    || branch === 'HEAD' || branch === '@' || branch.includes('..') || branch.includes('@{') || branch.includes('//')
    || /[\u0000- \u007f~^:?*[\\]/.test(branch) || branch.split('/').some(part => part.startsWith('.')))
    throw invalid(`「${branch}」은 브랜치 이름으로 쓸 수 없습니다. 공백·~^:?*[\\ 와 ..은 뺀 이름으로 적어 주세요.`);
  return branch;
}

/** The folder under `worktrees/` — ASCII only (some CLIs refuse other paths), as the existing worktree endpoint names it. */
export function workroomWorktreeDirName(branch: string): string {
  return branch.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/-+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 80) || 'worktree';
}

export function workroomStartFromBudget(linked: number): WorkroomStartFromBudget {
  const state: WorktreeBudgetState = linked >= WORKTREE_HARD_LIMIT ? 'at-limit' : linked > WORKTREE_RECOMMENDED_MAX ? 'over-recommended' : 'ok';
  const message = state === 'at-limit'
    ? `연결된 워크트리가 ${linked}개로 한도 ${WORKTREE_HARD_LIMIT}개에 닿았습니다. 새 워크트리는 만들지 않습니다 — 끝난 것을 합치거나 정리한 뒤 다시 하세요. 기존 워크트리에서는 시작할 수 있습니다.`
    : state === 'over-recommended'
      ? `연결된 워크트리가 ${linked}개로 권장 ${WORKTREE_RECOMMENDED_MAX}개를 넘었습니다. 병렬 작업이 꼭 필요할 때만 새로 만드세요.`
      : `연결된 워크트리 ${linked}개 · 권장 ${WORKTREE_RECOMMENDED_MAX}개 이내`;
  return {linked, recommendedMax: WORKTREE_RECOMMENDED_MAX, hardLimit: WORKTREE_HARD_LIMIT, state, mayCreateNew: linked < WORKTREE_HARD_LIMIT, message};
}

export interface PorcelainWorktree {path: string; branch: string | null; isMain: boolean; locked: boolean; prunable: boolean}

export function parseWorktreePorcelain(stdout: string): PorcelainWorktree[] {
  return stdout.split(/\n\s*\n/).map(block => block.trim()).filter(Boolean).flatMap((block, index): PorcelainWorktree[] => {
    const lines = block.split('\n');
    const path = lines.find(line => line.startsWith('worktree '))?.slice(9);
    if (!path) return [];
    const branch = lines.find(line => line.startsWith('branch '))?.slice(7).replace(/^refs\/heads\//, '') ?? null;
    return [{path, branch, isMain: index === 0, locked: lines.some(line => line === 'locked' || line.startsWith('locked ')),
      prunable: lines.some(line => line === 'prunable' || line.startsWith('prunable '))}];
  });
}

/** Linked worktrees that hold a folder: a missing one only needs `git worktree prune` and holds no competing work. */
export function linkedWorktreeCount(worktrees: readonly PorcelainWorktree[], exists: (path: string) => boolean): number {
  return worktrees.filter(entry => !entry.isMain && !entry.prunable && exists(entry.path)).length;
}

export function firstLine(text: string): string {
  return text.split('\n').map(line => line.trim()).find(Boolean)?.slice(0, 200) ?? '';
}

/** The panel's view of an answer: refuses anything but the shapes above, so a changed host cannot slip a path in. */
export function normalizeWorkroomStartFromOptions(value: unknown): WorkroomStartFromOptions {
  const v = value as WorkroomStartFromOptions;
  if (!v || typeof v !== 'object' || typeof v.projectTargetId !== 'string' || !Array.isArray(v.worktrees) || !v.budget || !v.github)
    throw new Error('시작 위치 정보를 읽지 못했습니다.');
  return {
    projectTargetId: v.projectTargetId,
    worktrees: v.worktrees.filter(w => w && typeof w.targetId === 'string' && typeof w.label === 'string')
      .map(w => ({targetId: w.targetId, label: w.label, branch: typeof w.branch === 'string' ? w.branch : null, locked: w.locked === true})),
    budget: normalizeBudget(v.budget),
    github: {state: (['ready', 'no-cli', 'signed-out', 'not-github', 'unknown'] as const).includes(v.github.state) ? v.github.state : 'unknown',
      message: typeof v.github.message === 'string' ? v.github.message : ''},
  };
}

export function normalizeWorkroomStartFromResult(value: unknown): WorkroomStartFromResult {
  const v = value as WorkroomStartFromResult;
  if (!v || typeof v !== 'object' || typeof v.targetId !== 'string' || typeof v.branch !== 'string' || typeof v.created !== 'boolean')
    throw new Error('워크트리 결과를 읽지 못했습니다. 다시 만들지 말고 「기존 워크트리」 목록을 확인하세요.');
  return {targetId: v.targetId, branch: v.branch, created: v.created, budget: normalizeBudget(v.budget), notice: typeof v.notice === 'string' ? v.notice : ''};
}

function normalizeBudget(value: unknown): WorkroomStartFromBudget {
  const linked = (value as {linked?: unknown})?.linked;
  return workroomStartFromBudget(typeof linked === 'number' && Number.isInteger(linked) && linked >= 0 ? linked : 0);
}
