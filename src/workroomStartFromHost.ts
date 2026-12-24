/** The Mac side of 「시작 위치」 (src/workroomStartFrom.ts): Git and the GitHub CLI through child processes with deadlines. */
import {spawn} from 'node:child_process';
import {AsyncLocalStorage} from 'node:async_hooks';
import {existsSync, realpathSync} from 'node:fs';
import {join} from 'node:path';
import {
  WORKROOM_START_FROM_FORK_UNCONFIRMED, WorkroomStartFromError, firstLine, linkedWorktreeCount, parseWorkroomStartFromRequest, parseWorktreePorcelain, workroomStartFromBudget,
  workroomWorktreeDirName, type PorcelainWorktree, type WorkroomStartFromBudget, type WorkroomStartFromOptions, type WorkroomStartFromRequest,
  type WorkroomStartFromResult, type WorkroomStartFromWorktree,
} from './workroomStartFrom';

export interface ExecResult {ok: boolean; stdout: string; stderr: string; code: number | null}
export type ExecRunner = (file: string, args: string[], cwd: string, timeoutMs: number, env?: Record<string, string>) => Promise<ExecResult>;

/**
 * What a child of this request never inherits: the app's private control capabilities and service keys (the names a
 * Workroom drops, src/aiTerminalService.ts) and the AI providers' API keys. Neither git nor gh needs any of them, and a PR
 * checkout may run code the PR controls.
 */
const SCRUBBED_ENV = /^(PORTMGR_|AGENTSTOZ_).*CAPABILITY|^(AGENTSTOZ_VOICE_API_KEY|SUPABASE_SERVICE_ROLE_KEY|VITE_SUPABASE_SERVICE_ROLE_KEY)$|^(ANTHROPIC|OPENAI|GEMINI|GOOGLE)_API_KEY$/;
export function workroomStartFromChildEnv(base: Record<string, string | undefined>, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries({...base, ...extra})) if (value !== undefined && !SCRUBBED_ENV.test(name)) env[name] = value;
  // Never a prompt: a credential or editor prompt would hang the request with nobody to answer it.
  return {...env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', LC_ALL: 'C'};
}

/**
 * Git hooks off for one command, appended after the GIT_CONFIG_* entries the environment already carries (the CLI account
 * routing puts its credential helper there). A PR checkout must not run a hook the PR ships: husky-style repositories point
 * core.hooksPath at a tracked folder, which `gh pr checkout` fills with the PR's own files.
 */
export function gitHooksDisabledEnv(env: Record<string, string | undefined>): Record<string, string> {
  const raw = env.GIT_CONFIG_COUNT;
  const count = raw === undefined || raw === '' ? 0 : Number(raw);
  const at = Number.isSafeInteger(count) && count >= 0 ? count : 0;
  return {GIT_CONFIG_COUNT: String(at + 1), [`GIT_CONFIG_KEY_${at}`]: 'core.hooksPath', [`GIT_CONFIG_VALUE_${at}`]: '/dev/null'};
}

/**
 * One child in its own process group. At its deadline the whole group is killed, so a `git fetch` that gh started does not
 * outlive gh and race the cleanup that follows.
 */
export const execRunner: ExecRunner = (file, args, cwd, timeoutMs, extra = {}) => new Promise(resolve => {
  let stdout = ''; let stderr = ''; let settled = false; let timedOut = false;
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(file, args, {cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: workroomStartFromChildEnv(process.env, extra)});
  } catch (error) {
    resolve({ok: false, stdout: '', stderr: error instanceof Error ? error.message : String(error), code: null});
    return;
  }
  const timer = setTimeout(() => {
    timedOut = true;
    try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
  }, Math.max(1, timeoutMs));
  const done = (result: ExecResult) => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } };
  const cap = 4 * 1024 * 1024;
  child.stdout?.on('data', chunk => { if (stdout.length < cap) stdout += String(chunk); });
  child.stderr?.on('data', chunk => { if (stderr.length < cap) stderr += String(chunk); });
  child.on('error', error => done({ok: false, stdout, stderr: (stderr || error.message).trim(), code: null}));
  child.on('close', code => done(timedOut ? {ok: false, stdout, stderr: stderr.trim(), code: null} : {ok: code === 0, stdout, stderr: stderr.trim(), code}));
});

/** The whole request's budget: under the panel's and the app proxy's 150 s wait, with room for a cleanup and the answer. */
export const WORKROOM_START_FROM_REQUEST_BUDGET_MS = 120_000;
/** A PR checkout does not start with less than this left: a fetch cut off at once only leaves a worktree to clean up. */
const PR_CHECKOUT_MIN_MS = 30_000;
const PR_CHECKOUT_MAX_MS = 100_000;
const CLEANUP_MS = 15_000;

export interface WorkroomStartFromProject {projectTargetId: string; cwd: string}

export interface WorkroomStartFromDependencies {
  gitPath: string;
  /** The GitHub CLI, or null when this Mac has none. */
  ghPath(): string | null;
  /**
   * The Workroom's CLI-account environment for a checkout (docs/platform-cli-accounts.md): the `gh` shim that picks the
   * project's own account, and git's credential routing for the fetch inside `gh pr checkout`. Empty: the real gh with this
   * Mac's sign-in. A bound account that is broken stops there; it is never swapped for another one, so a throw here refuses
   * the GitHub step instead of falling back to the plain gh.
   */
  ghEnvironment?(cwd: string): Promise<{env: Record<string, string>; gh?: string}>;
  exec?: ExecRunner;
  /** Any target of a registered project (its main checkout or one of its worktrees) → that project's main checkout. */
  project(targetId: string): Promise<WorkroomStartFromProject>;
  /** The project's linked worktree targets from a fresh runtime inventory (labels as the Workroom shows them). */
  worktreeTargets(projectTargetId: string): Promise<WorkroomStartFromWorktree[]>;
  /** The runtime targetId of a checkout directory of this project, read from a fresh inventory; null when not listed. */
  targetIdForPath(projectTargetId: string, path: string): Promise<string | null>;
  withLease<T>(primaryPath: string, label: string, work: () => Promise<T>): Promise<T>;
  ensureExclude(primaryPath: string): Promise<void>;
  /** Copies the primary's .claude/ and .env* into a new worktree. Never for a fork PR: code the owner did not write. */
  seedConfig(primaryPath: string, worktreePath: string): void;
  exists?(path: string): boolean;
}

const canonical = (path: string) => { try { return realpathSync(path); } catch { return path; } };

export function createWorkroomStartFromHost(deps: WorkroomStartFromDependencies) {
  const baseExec = deps.exec ?? execRunner;
  const deadline = new AsyncLocalStorage<number>();
  const remaining = () => { const end = deadline.getStore(); return end === undefined ? Infinity : end - Date.now(); };
  const outOfTime = () => new WorkroomStartFromError('시간 안에 끝내지 못해 멈췄습니다. 네트워크를 확인한 뒤 다시 하세요. 같은 브랜치·PR은 이미 만든 워크트리를 다시 씁니다.', 'WORKROOM_START_FROM_TIMEOUT', 504);
  /** Every step runs inside the request's one deadline: it gets what is left, and none starts after the deadline passed. */
  const exec: ExecRunner = (file, args, cwd, timeout, env) => {
    const left = remaining();
    if (left <= 0) return Promise.reject(outOfTime());
    return baseExec(file, args, cwd, Math.min(timeout, left), env);
  };
  /** The project's routed gh. A routing failure refuses; it never falls back to this Mac's default account. */
  const ghRouting = async (cwd: string): Promise<{gh: string | null; env: Record<string, string>}> => {
    if (!deps.ghEnvironment) return {gh: deps.ghPath(), env: {}};
    let routed: {env: Record<string, string>; gh?: string};
    try { routed = await deps.ghEnvironment(cwd); } catch {
      throw new WorkroomStartFromError('이 프로젝트의 GitHub 계정 연결을 확인하지 못해 PR을 가져오지 않습니다. 이 Mac의 기본 계정으로 대신 가져오지 않습니다 — CLI 계정 설정을 확인한 뒤 다시 하세요.', 'WORKROOM_START_FROM_GH_UNAVAILABLE', 409);
    }
    return {gh: routed.gh ?? deps.ghPath(), env: routed.env ?? {}};
  };
  const runGh = async (args: string[], cwd: string, timeout: number, options: {noHooks?: boolean} = {}): Promise<ExecResult> => {
    const routed = await ghRouting(cwd);
    if (!routed.gh) return {ok: false, stdout: '', stderr: 'GitHub CLI(gh)가 없습니다.', code: 1};
    const env = options.noHooks ? {...routed.env, ...gitHooksDisabledEnv({...process.env, ...routed.env})} : routed.env;
    return exec(routed.gh, args, cwd, timeout, env);
  };
  const exists = deps.exists ?? existsSync;
  const git = (cwd: string, args: string[], timeout = 20_000) => exec(deps.gitPath, args, cwd, timeout);
  const must = async (cwd: string, args: string[], code: string, message: string) => {
    const result = await git(cwd, args);
    if (!result.ok) throw new WorkroomStartFromError(`${message}${result.stderr ? ` (${firstLine(result.stderr)})` : ''}`, code, 409);
    return result.stdout;
  };

  /** The repository's own inventory, read from the project's checkout: the first entry is the primary. */
  const inventory = async (cwd: string) => {
    const listed = await git(cwd, ['worktree', 'list', '--porcelain'], 8_000);
    if (!listed.ok) throw new WorkroomStartFromError('Git 워크트리 목록을 읽지 못했습니다. 이 프로젝트가 Git 저장소인지 확인하세요.', 'WORKROOM_START_FROM_GIT_UNREADABLE', 409);
    const worktrees = parseWorktreePorcelain(listed.stdout);
    const primary = worktrees[0];
    if (!primary) throw new WorkroomStartFromError('Git 주 워크트리를 확인하지 못했습니다.', 'WORKROOM_START_FROM_GIT_UNREADABLE', 409);
    return {worktrees, primary, budget: workroomStartFromBudget(linkedWorktreeCount(worktrees, exists))};
  };

  const github = async (primaryPath: string): Promise<WorkroomStartFromOptions['github']> => {
    const gh = deps.ghPath();
    if (!gh) return {state: 'no-cli', message: '이 Mac에 GitHub CLI(gh)가 없어 PR에서 시작할 수 없습니다. gh를 설치하고 로그인한 뒤 다시 여세요.'};
    const origin = await git(primaryPath, ['remote', 'get-url', 'origin'], 5_000);
    if (!origin.ok || !/github\.com[:/]/i.test(origin.stdout)) return {state: 'not-github', message: '이 저장소의 origin이 GitHub가 아니어서 PR에서 시작할 수 없습니다.'};
    // Read-only: whether gh holds a usable sign-in for github.com. Its token never leaves gh.
    let auth: ExecResult;
    try { auth = await runGh(['auth', 'status', '--hostname', 'github.com'], primaryPath, 10_000); } catch (error) {
      if (error instanceof WorkroomStartFromError && error.code === 'WORKROOM_START_FROM_GH_UNAVAILABLE') return {state: 'unknown', message: error.message};
      throw error;
    }
    if (!auth.ok) return auth.code === null && !auth.stderr
      ? {state: 'unknown', message: 'GitHub CLI 로그인 상태를 확인하지 못했습니다. 잠시 뒤 다시 여세요.'}
      : {state: 'signed-out', message: 'GitHub CLI에 로그인되어 있지 않아 PR을 가져오지 않습니다. 터미널에서 `gh auth login` 후 다시 여세요.'};
    return {state: 'ready', message: 'GitHub CLI 로그인 확인됨'};
  };

  const existingFor = async (project: WorkroomStartFromProject, worktrees: readonly PorcelainWorktree[], branch: string, budget: WorkroomStartFromBudget): Promise<WorkroomStartFromResult | null> => {
    const holder = worktrees.find(entry => entry.branch === branch && !entry.prunable && exists(entry.path));
    if (!holder) return null;
    const targetId = holder.isMain ? project.projectTargetId : await deps.targetIdForPath(project.projectTargetId, holder.path);
    if (!targetId) throw new WorkroomStartFromError(`「${branch}」은 이미 다른 워크트리에 열려 있지만 워크룸 목록에서 그 워크트리를 찾지 못했습니다. 새로고침한 뒤 「기존 워크트리」에서 고르세요.`, 'WORKROOM_START_FROM_EXISTING_UNLISTED', 409);
    return {targetId, branch, created: false, budget,
      notice: holder.isMain ? `「${branch}」은 프로젝트 폴더에 열려 있어 그곳에서 시작합니다.` : `「${branch}」은 이미 워크트리가 있어 그 워크트리에서 시작합니다. 새로 만들지 않았습니다.`};
  };

  const refuseAtLimit = (budget: WorkroomStartFromBudget) => {
    if (!budget.mayCreateNew) throw new WorkroomStartFromError(budget.message, 'WORKROOM_START_FROM_WORKTREE_LIMIT', 409);
  };

  const freePath = (primaryPath: string, name: string) => {
    const base = join(primaryPath, 'worktrees', name);
    if (!exists(base)) return base;
    for (let n = 2; n < 100; n++) { const next = `${base}-${n}`; if (!exists(next)) return next; }
    throw new WorkroomStartFromError('워크트리 폴더 이름을 정하지 못했습니다. worktrees/ 폴더를 정리한 뒤 다시 하세요.', 'WORKROOM_START_FROM_PATH_TAKEN', 409);
  };

  const listed = async (projectTargetId: string, path: string, branch: string) => {
    const targetId = await deps.targetIdForPath(projectTargetId, canonical(path));
    if (!targetId) throw new WorkroomStartFromError(`워크트리(${branch})는 만들었지만 워크룸 목록에서 아직 확인하지 못했습니다. 새로고침한 뒤 「기존 워크트리」에서 고르세요. 다시 만들지 마세요.`, 'WORKROOM_START_FROM_CREATED_UNLISTED', 409);
    return targetId;
  };

  return {
    async options(request: Extract<WorkroomStartFromRequest, {operation: 'options'}>): Promise<WorkroomStartFromOptions> {
      const project = await deps.project(request.targetId);
      const {primary, budget} = await inventory(project.cwd);
      const [worktrees, gh] = await Promise.all([deps.worktreeTargets(project.projectTargetId), github(primary.path)]);
      return {projectTargetId: project.projectTargetId, worktrees, budget, github: gh};
    },

    async branch(request: Extract<WorkroomStartFromRequest, {operation: 'branch'}>): Promise<WorkroomStartFromResult> {
      const project = await deps.project(request.targetId);
      const first = await inventory(project.cwd);
      await must(first.primary.path, ['check-ref-format', '--branch', request.branch], 'WORKROOM_START_FROM_INVALID', `「${request.branch}」은 Git이 받지 않는 브랜치 이름입니다.`);
      const reused = await existingFor(project, first.worktrees, request.branch, first.budget);
      if (reused) return reused;
      refuseAtLimit(first.budget);
      return deps.withLease(first.primary.path, 'Workroom start-from branch worktree', async () => {
        // Read again under the lease: another start may have made it, or reached the limit, in between.
        const {worktrees, primary, budget} = await inventory(project.cwd);
        const again = await existingFor(project, worktrees, request.branch, budget);
        if (again) return again;
        refuseAtLimit(budget);
        await deps.ensureExclude(primary.path);
        const path = freePath(primary.path, workroomWorktreeDirName(request.branch));
        const local = (await git(primary.path, ['rev-parse', '--verify', '--quiet', `refs/heads/${request.branch}`], 5_000)).ok;
        const remote = !local && (await git(primary.path, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${request.branch}`], 5_000)).ok;
        const args = local ? ['worktree', 'add', path, request.branch]
          : remote ? ['worktree', 'add', '--track', '-b', request.branch, path, `origin/${request.branch}`]
            : ['worktree', 'add', '-b', request.branch, path, 'HEAD'];
        await must(primary.path, args, 'WORKROOM_START_FROM_GIT_FAILED', '워크트리를 만들지 못했습니다');
        deps.seedConfig(primary.path, path);
        const after = workroomStartFromBudget(budget.linked + 1);
        const targetId = await listed(project.projectTargetId, path, request.branch);
        return {targetId, branch: request.branch, created: true, budget: after,
          notice: `${local ? '기존 브랜치' : remote ? 'origin의 브랜치' : '주 워크트리의 현재 커밋에서 새 브랜치'} 「${request.branch}」로 워크트리를 만들었습니다.${after.state === 'ok' ? '' : ' ' + after.message}`};
      });
    },

    async pr(request: Extract<WorkroomStartFromRequest, {operation: 'pr'}>): Promise<WorkroomStartFromResult> {
      const project = await deps.project(request.targetId);
      const first = await inventory(project.cwd);
      const status = await github(first.primary.path);
      if (status.state !== 'ready') throw new WorkroomStartFromError(status.message, status.state === 'signed-out' ? 'WORKROOM_START_FROM_GH_SIGNED_OUT' : 'WORKROOM_START_FROM_GH_UNAVAILABLE', 409);
      const view = await runGh(['pr', 'view', String(request.pr), '--json', 'number,title,state,headRefName,isCrossRepository'], first.primary.path, 20_000);
      let pr: {number?: unknown; title?: unknown; state?: unknown; isCrossRepository?: unknown};
      try { pr = view.ok ? JSON.parse(view.stdout) : {}; } catch { pr = {}; }
      if (!view.ok || pr.number !== request.pr) throw new WorkroomStartFromError(`PR #${request.pr}을 찾지 못했습니다${view.stderr ? ` (${firstLine(view.stderr)})` : ''}.`, 'WORKROOM_START_FROM_PR_NOT_FOUND', 404);
      const title = typeof pr.title === 'string' ? pr.title.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120) : '';
      // Anything but an explicit `false` is treated as a fork: code from outside this repository's writers.
      const fork = pr.isCrossRepository !== false;
      const branch = `pr-${request.pr}`;
      const reused = await existingFor(project, first.worktrees, branch, first.budget);
      if (reused) return {...reused, notice: `PR #${request.pr}${title ? ` 「${title}」` : ''}: ${reused.notice}`};
      // A fork PR is fetched only after the person says so for this PR: its hooks and settings are someone else's code.
      if (fork && request.forkConfirmed !== true) throw new WorkroomStartFromError(
        `PR #${request.pr}${title ? ` 「${title}」` : ''}은 외부 포크에서 온 PR입니다. 이 코드를 가져와 AI 세션을 열면 PR에 든 .claude·.mcp.json 설정과 훅이 이 Mac에서 실행될 수 있습니다. 내용을 확인했다면 「외부 PR 가져오기」를 누르세요.`,
        WORKROOM_START_FROM_FORK_UNCONFIRMED, 409);
      refuseAtLimit(first.budget);
      return deps.withLease(first.primary.path, 'Workroom start-from PR worktree', async () => {
        const {worktrees, primary, budget} = await inventory(project.cwd);
        const again = await existingFor(project, worktrees, branch, budget);
        if (again) return {...again, notice: `PR #${request.pr}: ${again.notice}`};
        refuseAtLimit(budget);
        // Not started without time for the fetch: a cut-off checkout would only leave a worktree to clean up.
        if (remaining() < PR_CHECKOUT_MIN_MS + 20_000) throw outOfTime();
        await deps.ensureExclude(primary.path);
        const path = freePath(primary.path, branch);
        // An empty detached checkout first, then gh fetches the PR head into its own local branch inside it.
        await must(primary.path, ['worktree', 'add', '--detach', path, 'HEAD'], 'WORKROOM_START_FROM_GIT_FAILED', '워크트리를 만들지 못했습니다');
        // Hooks off: the checkout writes the PR's files, and a tracked hooks folder would run them.
        const checkout = await runGh(['pr', 'checkout', String(request.pr), '--branch', branch], path, Math.min(PR_CHECKOUT_MAX_MS, Math.max(1, remaining() - CLEANUP_MS)), {noHooks: true})
          .catch((error: unknown) => ({ok: false, stdout: '', stderr: error instanceof Error ? error.message : '', code: null}) satisfies ExecResult);
        if (!checkout.ok) {
          // Only the worktree made a moment ago, and only while clean: a plain remove, never --force. Its own fixed budget.
          const removed = (await baseExec(deps.gitPath, ['worktree', 'remove', path], primary.path, CLEANUP_MS)).ok && !exists(path);
          throw new WorkroomStartFromError(`PR #${request.pr}을 가져오지 못했습니다${checkout.stderr ? ` (${firstLine(checkout.stderr)})` : ''}. ${removed ? '방금 만든 빈 워크트리는 지웠습니다.' : '방금 만든 워크트리를 지우지 못했습니다 — 프로젝트의 worktrees/에서 직접 확인하세요.'}`, 'WORKROOM_START_FROM_PR_CHECKOUT_FAILED', 409);
        }
        // The owner's .env and local Claude settings go only into the owner's repository's own PRs.
        if (!fork) deps.seedConfig(primary.path, path);
        const after = workroomStartFromBudget(budget.linked + 1);
        const targetId = await listed(project.projectTargetId, path, branch);
        return {targetId, branch, created: true, budget: after,
          notice: `PR #${request.pr}${title ? ` 「${title}」` : ''}을 「${branch}」 워크트리로 가져왔습니다.${fork ? ' 외부 포크 PR이라 .env와 로컬 Claude 설정은 복사하지 않았고 Git 훅도 끄고 가져왔습니다.' : ''}${after.state === 'ok' ? '' : ' ' + after.message}`};
      });
    },

    async handle(body: unknown): Promise<WorkroomStartFromOptions | WorkroomStartFromResult> {
      const request = parseWorkroomStartFromRequest(body);
      return deadline.run(Date.now() + WORKROOM_START_FROM_REQUEST_BUDGET_MS, () =>
        request.operation === 'options' ? this.options(request) : request.operation === 'branch' ? this.branch(request) : this.pr(request));
    },
  };
}
