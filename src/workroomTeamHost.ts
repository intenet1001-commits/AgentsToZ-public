/**
 * The real machine side of 팀 작전 (src/workroomTeam.ts): Git through execFile with a deadline, member Workrooms
 * through the same terminal service the app uses, and every repository write under the workspace lease that the
 * ordinary worktree endpoints take. Nothing here forces: no `--force` remove, no `-D`, no push.
 */
import {GENERIC_AGENT_CLI_LOCAL_ONLY, isGenericAgentCliId} from './genericAgentCli';
import {execFile} from 'node:child_process';
import {projectGitReadInvocation} from './projectGitRead';
import {existsSync, lstatSync, readdirSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {isAbsolute, join, relative, sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {AiTerminalService} from './aiTerminalService';
import {deriveAgentRuntimeWorktreeTargetId} from './agentRuntimeTargetInventory';
import {workroomScreenInputBlock} from './workroomRouteDelivery';
import type {TeamExternalRuntime} from './teamLaunchPlan';
import {isTeamConversation, sayState, teamContact, type TeamConversations} from './teamConversations';
import {APP_GENERATED_TEXT_MAX_BYTES, APP_RUNNER_MAX_BYTES, appGeneratedKind, appGeneratedRemedy, classifyAppGeneratedChange, parsePorcelainZ, type AppGeneratedOutput, type AppGeneratedVerdict} from './appGeneratedChanges';
import {WorkroomTeamError, type TeamBaseSource, type TeamGitScope, type TeamMemberGit, type WorkroomTeamHost, type TeamRemoteRuntime} from './workroomTeam';

export interface WorkroomTeamHostDependencies {
  gitPath: string;
  terminal: Pick<AiTerminalService, 'perform' | 'runningSession' | 'retiredSession' | 'sessionActivity' | 'wholeSubmissionSupported' | 'submitHostInstruction'> & {
    /** The session a 「다시 시작」 (`resumeFrom`) of this one started, one step. A terminal without it continues nothing. */
    continuationOf?(sessionId: string): string | null;
    waitForCodexTeamLaunch?(sessionId: string, active: () => boolean): Promise<void>;
    screenText?: AiTerminalService['screenText'];
    /** Whether a running session was launched without approvals (null when not running). Absent = unknown. */
    runsWithoutApproval?: AiTerminalService['runsWithoutApproval'];
    /** The Workroom effort control's read side (read_team's member setting). Absent: the team record only. */
    effortChoice?: AiTerminalService['effortChoice'];
  };
  resolveProject: WorkroomTeamHost['resolveProject'];
  /** A registered Workroom target's checkout directory, or null when it no longer resolves. */
  targetCwd(targetId: string): Promise<string | null>;
  /** Adds `/worktrees/` to info/exclude, as the worktree endpoint does. */
  ensureExclude(primaryPath: string): Promise<void>;
  /** Copies gitignored local agent config (.claude, .env*) into a new worktree without overwriting. */
  seedConfig(primaryPath: string, worktreePath: string): void;
  withLease<T>(path: string, label: string, work: () => Promise<T>): Promise<T>;
  /** Orca owns creation/registration and its repository lease. A plain Git checkout cannot join its sidebar. */
  createExternalWorktree?(input: {primaryPath: string; path: string; branch: string; base: string; surface: 'orca-worktree'}): Promise<{path: string; branch: string}>;
  /**
   * The external launch surfaces (Orca, cmux, a terminal, a desktop app), injected as one module —
   * src/teamExternalRuntime.ts, wired where this host is assembled. Absent is honest: a member that asked for such a
   * surface fails saying its runtime is not connected, and no Workroom is started in its place.
   */
  externalRuntime?: TeamExternalRuntime;
  /** Whether an AI's CLI has the agentstoz_use connection (WorkroomTeamHost.teamTool), read from the app's connection settings. */
  teamTool?: WorkroomTeamHost['teamTool'];
  /** Desktop app members' effort through the desktop effort helper (WorkroomTeamHost.desktopEffort). */
  desktopEffort?: WorkroomTeamHost['desktopEffort'];
  /** `model: 'auto'` members: the installed-catalog pick (src/teamMemberAutoModel.ts, WorkroomTeamHost.autoModel). */
  autoModel?: WorkroomTeamHost['autoModel'];
  remoteRuntime?:TeamRemoteRuntime;
  /** AIs open in Orca terminals, and messages to any AI of a team. Absent: only Workrooms join, and nobody is woken. */
  conversations?: TeamConversations;
  /**
   * What this app build writes for the project at its registered folder (src/appGeneratedChanges.ts): its whole files
   * (the bundled tester runner only in a bundled sidecar) and its hook commands. Asked only when a path the app writes
   * is dirty. Absent, nothing counts as the app's and every tracked change refuses the team, as before.
   */
  appGenerated?(projectFolder: string): AppGeneratedOutput | Promise<AppGeneratedOutput>;
}

/** Paths the app keeps inside the primary checkout; they are not changes a member would miss. */
const APP_OWNED = (path: string) => path.startsWith('worktrees/') || path.startsWith('.claude/worktrees/');
/** What `seedConfig` copies into a member worktree (.claude/ and root .env*): untracked there unless the project ignores it. */
const SEEDED = (path: string) => path === '.claude/' || path.startsWith('.claude/') || /^\.env(\.[^/]+)?$/.test(path);
/**
 * Whether a worktree entry is still the seeded copy: every file in it exists in the primary checkout byte for byte.
 * Anything else (a new or edited file, a symlink) is the member's and keeps the worktree.
 */
function sameAsPrimary(entry: string, primary: string): boolean {
  try {
    const stat = lstatSync(entry);
    if (stat.isFile()) return lstatSync(primary).isFile() && readFileSync(entry).equals(readFileSync(primary));
    if (!stat.isDirectory()) return false;
    return readdirSync(entry).every(name => sameAsPrimary(join(entry, name), join(primary, name)));
  } catch { return false; }
}

/** The receipt namespace of briefs typed into an open session that joins a team (never on the wire). */
export const WORKROOM_TEAM_SUBMISSION_OWNER = 'workroom-team';

export function createWorkroomTeamHost(deps: WorkroomTeamHostDependencies): WorkroomTeamHost {
  const invocation = (args: string[], protectedRead: boolean) => protectedRead ? projectGitReadInvocation(args)
    : {argv: args, env: {...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C'}};
  const git = (cwd: string, args: string[], timeout = 20_000, protectedRead = false) => new Promise<{ok: boolean; code: number | string | null; stdout: string; stderr: string}>(resolve => {
    const {argv,env}=invocation(args,protectedRead);
    execFile(deps.gitPath, argv, {cwd, timeout, maxBuffer: 4 * 1024 * 1024, env},
      (error, stdout, stderr) => resolve({ok: !error, code: error ? error.code ?? null : 0, stdout: String(stdout), stderr: String(stderr).trim()}));
  });
  const must = async (cwd: string, args: string[], protectedRead = false) => {
    const result = await git(cwd, args, protectedRead ? 5_000 : 20_000, protectedRead);
    if (!result.ok) throw new Error(result.stderr || `git ${args[0]} 실패`);
    return result.stdout;
  };
  // Trust neither a returned path nor a checkout-shaped directory with a .git file: the repository's own worktree
  // inventory, common Git directory, checkout root, branch and exact base commit must all agree before seeding secrets.
  const verifiedExternalCheckout = async (primaryPath: string, checkout: {path: string; branch: string}, base: string) => {
    const refused = () => new Error('Orca가 반환한 워크트리의 저장소·브랜치·기준 커밋을 확인하지 못했습니다. 작업 폴더는 삭제하지 않습니다.');
    try {
      if (!checkout || typeof checkout.path !== 'string' || !isAbsolute(checkout.path) || /[\u0000-\u001f\u007f]/.test(checkout.path)
        || typeof checkout.branch !== 'string' || !checkout.branch) throw refused();
      const primary = realpathSync(primaryPath), path = realpathSync(checkout.path), branch = checkout.branch;
      if (path === primary) throw refused();
      const [validBranch, list, top, common, primaryCommon, head, expected, currentBranch] = await Promise.all([
        git(primary, ['check-ref-format', '--branch', branch]), git(primary, ['worktree', 'list', '--porcelain', '-z']),
        git(path, ['rev-parse', '--show-toplevel']), git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
        git(primary, ['rev-parse', '--path-format=absolute', '--git-common-dir']), git(path, ['rev-parse', '--verify', 'HEAD']),
        git(primary, ['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`]), git(path, ['symbolic-ref', '--quiet', 'HEAD']),
      ]);
      if (![validBranch, list, top, common, primaryCommon, head, expected, currentBranch].every(result => result.ok)
        || validBranch.stdout.trim() !== branch || realpathSync(top.stdout.trim()) !== path
        || realpathSync(common.stdout.trim()) !== realpathSync(primaryCommon.stdout.trim())
        || head.stdout.trim() !== expected.stdout.trim() || currentBranch.stdout.trim() !== `refs/heads/${branch}`) throw refused();
      const linked = list.stdout.split('\0\0').some(record => {
        const fields = record.split('\0'), listedPath = fields.find(field => field.startsWith('worktree '))?.slice(9);
        try { return !!listedPath && realpathSync(listedPath) === path && fields.includes(`branch refs/heads/${branch}`) && fields.includes(`HEAD ${expected.stdout.trim()}`); }
        catch { return false; } // An unrelated stale/prunable entry does not invalidate this verified checkout.
      });
      if (!linked) throw refused();
      return {path, branch};
    } catch { throw refused(); }
  };
  /**
   * Where a team's merge questions are asked: the leader's own checkout, which is where it merges. The primary is the
   * fallback for a base checkout that is gone (its worktree was removed) or that was never recorded.
   */
  const asked = (scope: TeamGitScope) => {
    try { return scope.baseCheckout && existsSync(join(scope.baseCheckout, '.git')) ? scope.baseCheckout : scope.primaryPath; } catch { return scope.primaryPath; }
  };
  /** A HEAD blob, byte for byte, or null when it is missing or larger than `limit`. */
  const headBlob = (cwd: string, path: string, limit: number, protectedRead: boolean) => new Promise<Buffer | null>(resolve => {
    const {argv,env}=invocation(['cat-file', 'blob', `HEAD:${path}`],protectedRead);
    execFile(deps.gitPath, argv, {cwd, timeout: protectedRead ? 5_000 : 20_000, maxBuffer: limit + 1, encoding: 'buffer', env},
      (error, stdout) => resolve(error ? null : stdout));
  });
  /** A regular file (not a symlink) within `limit`, or null. */
  const workingFile = (path: string, limit: number) => {
    try { const stat = lstatSync(path); return stat.isFile() && stat.size <= limit ? readFileSync(path) : null; } catch { return null; }
  };
  /**
   * Which tracked changes AgentsToZ wrote itself (src/appGeneratedChanges.ts), and why each other app path still
   * counts. Paths are the repository's; the project may sit in a subfolder of it. Any doubt keeps a change counted.
   */
  const appGeneratedChanges = async (canonicalPath: string, primaryPath: string, base: string, tracked: Array<{xy: string; path: string}>, protectedRead: boolean) => {
    const owned: string[] = [], refused: Array<{path: string; reason: string; remedy: string}> = [];
    if (!deps.appGenerated || !tracked.length) return {owned, refused};
    let subpath: string | null = null;
    try { const rel = relative(realpathSync(primaryPath), realpathSync(canonicalPath)); subpath = rel.startsWith('..') || isAbsolute(rel) ? null : rel.split(sep).join('/'); } catch { /* exempt nothing */ }
    if (subpath === null) return {owned, refused};
    const projectPathOf = (path: string) => subpath === '' ? path : path.startsWith(`${subpath}/`) ? path.slice(subpath.length + 1) : null;
    const top = (await git(base, ['rev-parse', '--show-toplevel'], 5_000, protectedRead)).stdout.trim() || base;
    let expected: Promise<AppGeneratedOutput | null> | null = null;
    const limit = Math.max(APP_GENERATED_TEXT_MAX_BYTES, APP_RUNNER_MAX_BYTES);
    for (const record of tracked) {
      const projectPath = projectPathOf(record.path), kind = projectPath === null ? null : appGeneratedKind(projectPath);
      if (projectPath === null || !kind) continue;
      let verdict: AppGeneratedVerdict | null;
      try {
        expected ??= Promise.resolve().then(() => deps.appGenerated!(canonicalPath)).catch(() => null);
        const plain = record.xy === ' M';
        verdict = classifyAppGeneratedChange({projectPath, xy: record.xy, expected: await expected,
          head: plain ? await headBlob(top, record.path, limit, protectedRead) : null, working: plain ? workingFile(join(top, record.path), limit) : null});
      } catch { verdict = {owned: false, kind, reason: 'unreadable-or-too-large'}; }
      if (verdict?.owned) owned.push(record.path);
      else if (verdict) refused.push({path: record.path, reason: verdict.reason, remedy: appGeneratedRemedy(verdict)});
    }
    return {owned, refused};
  };
  return {
    resolveProject: deps.resolveProject,
    async primary(canonicalPath, leaderTargetId, requested = {}) {
      const protectedRead=requested.remoteReadOnly===true;
      const primaryOf = async (cwd: string) => /^worktree (.+)$/m.exec((await must(cwd, ['worktree', 'list', '--porcelain'], protectedRead)).split('\n\n')[0] ?? '')?.[1] ?? null;
      const path = await primaryOf(canonicalPath);
      if (!path) throw new Error('Git 주 워크트리를 찾지 못했습니다.');
      // A leader in a linked worktree of this repository: members start from its HEAD, not from the primary's.
      const leaderCwd = leaderTargetId ? await deps.targetCwd(leaderTargetId).catch(() => null) : null;
      const same = (a: string, b: string) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
      const workroom = leaderCwd && await primaryOf(leaderCwd).then(found => !!found && same(found, path), () => false) ? leaderCwd : null;
      // A named folder counts by its checkout's top level, and only when that checkout's first worktree entry is this
      // repository's primary: a clone, another project, '/' or a missing folder is not this team's checkout.
      const topOf = async (cwd: string) => { const top = await git(cwd, ['rev-parse', '--show-toplevel']); return top.ok ? top.stdout.trim() || null : null; };
      const checkoutOfThisRepository = async (folder: string) => {
        const top = await topOf(folder);
        return top && await primaryOf(top).then(found => !!found && same(found, path), () => false) ? top : null;
      };
      let base = path, baseSource: TeamBaseSource = 'primary';
      if (requested.explicit !== undefined) {
        // Never dropped silently: a leader that named where it merges is told when that is not where members would start.
        const refuse = (message: string, reason: string) => new WorkroomTeamError(message, 'WORKROOM_TEAM_BASE_CHECKOUT_INVALID', 409, {reason});
        const top = await checkoutOfThisRepository(requested.explicit);
        if (!top) throw refuse('baseCheckout이 이 프로젝트 저장소의 체크아웃이 아닙니다. 병합할 체크아웃의 최상위 경로를 넘기세요.', 'not-this-repository');
        if (workroom) {
          const own = await topOf(workroom);
          if (!own || !same(own, top)) throw refuse('baseCheckout이 리더 워크룸의 체크아웃과 다릅니다. 워크룸이 이끄는 팀은 그 워크룸의 체크아웃에서 시작합니다.', 'differs-from-workroom');
        } else { base = top; baseSource = 'explicit'; }
      } else if (!workroom && requested.connection) {
        // The folder the MCP process was started in: cd or EnterWorktree during the conversation does not move it.
        const top = await checkoutOfThisRepository(requested.connection);
        if (top) { base = top; baseSource = 'connection'; }
      }
      if (workroom) { base = workroom; baseSource = 'workroom'; }
      const branch = (await git(base, ['symbolic-ref', '--quiet', '--short', 'HEAD'], 5_000, protectedRead)).stdout.trim() || null;
      const head = (await must(base, ['rev-parse', 'HEAD'], protectedRead)).trim();
      // -z: exact paths (spaces, Korean, no quoting), always relative to the base checkout's top level.
      if(protectedRead){
        // Git status can execute content filters and inspect nested repositories. Read the effective filter names
        // (never their commands) and reject active filters / gitlinks before the isolated status. An old Git, an
        // unreadable config, an unusual name or a large response also leaves the comparison unconfirmed.
        const filters=await git(base,['--no-optional-locks','config','--name-only','--get-regexp','^filter\\..*\\.(clean|process)$'],5_000);
        if(!filters.ok&&filters.code!==1)throw Error('Git filter configuration unavailable');
        const names=[...new Set(filters.stdout.trim().split('\n').filter(Boolean).map(key=>key.slice(7,key.lastIndexOf('.'))))];
        if(names.length>64||names.some(name=>!/^[A-Za-z0-9_-]{1,80}$/.test(name)))throw Error('Git filter configuration unsupported');
        if(names.length){
          const filtered=await must(base,['--no-optional-locks','-c','core.fsmonitor=false','ls-files','--',...names.map(name=>`:(attr:filter=${name})`)]);
          if(filtered)throw Error('Git content filters require local inspection');
        }
        const modes=await must(base,['ls-files','--format=%(objectmode)'],true);
        if(/^160000$/m.test(modes))throw Error('Git submodules require local inspection');
        const localFilters=await git(base,['config','--name-only','--get-regexp','^filter\\.'],5_000,true);
        if(localFilters.code!==1)throw Error('Git filter configuration requires local inspection');
      }
      const status=['status','--porcelain=v1','-z',protectedRead?'--untracked-files=no':'--untracked-files=normal',...(protectedRead?['--ignore-submodules=all']:[])];
      const changed = parsePorcelainZ(await must(base, status, protectedRead)).filter(record => !APP_OWNED(record.path));
      const tracked = changed.filter(record => record.xy !== '??');
      const generated = await appGeneratedChanges(canonicalPath, path, base, tracked, protectedRead);
      return {path, base, head, branch, trackedChanges: tracked.filter(record => !generated.owned.includes(record.path)).map(record => record.path),
        untracked: changed.length - tracked.length, baseSource, appGenerated: generated.owned, appGeneratedRefused: generated.refused};
    },
    async addWorktree(primaryPath, path, branch, base, surface) {
      if (surface === 'orca-worktree') {
        if (!deps.createExternalWorktree) throw new Error('Orca 관리 워크트리 생성 연결이 없습니다. Orca 연결을 확인하세요.');
        // The API callback owns creation's lease; acquiring the same lease here would deadlock that callback.
        const created = await deps.createExternalWorktree({primaryPath, path, branch, base, surface});
        return deps.withLease(primaryPath, 'Team member worktree verification', async () => {
          // Orca made something there even if it is not what was asked: the team keeps that path, never its own planned one.
          const actual = await verifiedExternalCheckout(primaryPath, created, base).catch((error: unknown) => {
            throw Object.assign(error instanceof Error ? error : new Error(String(error)), {checkout: {created: 'unknown' as const,
              ...(typeof created?.path === 'string' && isAbsolute(created.path) ? {path: created.path} : {}), ...(typeof created?.branch === 'string' && created.branch ? {branch: created.branch} : {})}});
          });
          deps.seedConfig(primaryPath, actual.path);
          return actual;
        });
      }
      await deps.withLease(primaryPath, 'Team member worktree', async () => {
        await deps.ensureExclude(primaryPath);
        await must(primaryPath, ['worktree', 'add', '-b', branch, path, base]);
      });
      deps.seedConfig(primaryPath, path);
    },
    worktreeTargetId: (projectId, path) => deriveAgentRuntimeWorktreeTargetId(projectId, realpathSync(path)),
    // Passed straight through: this host neither reimplements an external surface nor decides what it may claim.
    ...(deps.externalRuntime ? {external: deps.externalRuntime} : {}),
    ...(deps.teamTool ? {teamTool: deps.teamTool} : {}),
    ...(deps.desktopEffort ? {desktopEffort: deps.desktopEffort} : {}),
    ...(deps.autoModel ? {autoModel: deps.autoModel} : {}),
    // What a member's CLI shows now, read the same way agentstoz_use_set_workroom_effort reads it (no key is typed).
    ...(deps.terminal.effortChoice ? {memberEffort: async (sessionId: string, targetId: string) => {
      const view = await deps.terminal.effortChoice!(sessionId, targetId);
      // A Hermes launch argument is not something its CLI shows: read_team then keeps the team's own record of that level.
      const shown = view.current && view.currentFrom !== 'launch-argument';
      return {...(view.model ? {model: view.model, ...(view.modelFrom ? {modelFrom: view.modelFrom} : {})} : {}),
        ...(shown ? {effort: view.current, ...(view.currentFrom === 'screen' || view.currentFrom === 'last-observed' ? {effortFrom: view.currentFrom} : {})} : {})};
    }} : {}),
    ...(deps.remoteRuntime?{remote:deps.remoteRuntime}:{}),
    async start(input) {
      // A generic agent CLI (src/genericAgentCli.ts) is a member of this Mac's own team only, never one another Mac started.
      if (input.guard && isGenericAgentCliId(input.agent)) throw new Error(GENERIC_AGENT_CLI_LOCAL_ONLY);
      // The account and the approval mode ride on the request itself, exactly as the app's own start sends them:
      // `accountId` goes through the same registered-profile launch and validation, and `bypassPermissions` is only
      // ever present when the caller asked for it. No authority is passed, so this stays a host-local start.
      // A Claude or Codex member without the bypass, whose agentstoz_use connection the team read as configured, pre-approves
      // only its completion report (opsWorkerToolApproval.ts TEAM_MEMBER_PREAPPROVED_TOOLS) in its own launch arguments.
      const reportPreapproved = input.reportPreapproved === true && (input.agent === 'claude' || input.agent === 'codex') && !input.bypassPermissions;
      const started = await deps.terminal.perform({operation: 'start', requestId: input.requestId, targetId: input.targetId, agent: input.agent, cols: 100, rows: 28, prompt: input.prompt,
        ...(input.accountId ? {accountId: input.accountId} : {}), ...(input.bypassPermissions ? {bypassPermissions: true} : {})},
        undefined, {...(input.model ? {launchModel: input.model} : {}), launchEffort: input.effort,
        ...(reportPreapproved ? {opsWorker: 'team-member' as const} : {}),...(input.guard?{
          effortPolicy:input.guard.effortPolicy,
          startGuard:async()=>{await input.guard!.beforeEffect();return()=>{if(!input.guard!.active())throw Error('원격 Teams 실행 동의가 변경되었습니다.');};},
          startEffectGate:<T>(effect:()=>T):T=>{if(!input.guard!.active())throw Error('원격 Teams 실행 동의가 변경되었습니다.');return effect();},
        }:{})});
      if (!started.session) throw new Error('팀원 워크룸이 시작되지 않았습니다.');
      return {sessionId: started.session.id};
    },
    ...(deps.conversations ? {
      address: sessionId => deps.conversations!.address(sessionId),
      refresh: open => deps.conversations!.refresh(open),
      notify: ({sessionId, agent, from, subject, text, requestId, needed, later}) => deps.conversations!.say({to: teamContact(sessionId, agent), from: from && teamContact(from.sessionId, from.agent), subject, text, requestId, needed, later: delivery => later?.(sayState(delivery))}),
    } satisfies Partial<WorkroomTeamHost> : {}),
    session(sessionId, targetId) {
      if (isTeamConversation(sessionId)) return {state: deps.conversations?.state(sessionId) ?? 'missing', lastOutputAt: null};
      if (deps.terminal.runningSession(sessionId)) {
        try { return {state: 'running', lastOutputAt: deps.terminal.sessionActivity(sessionId, targetId).lastOutputAt}; } catch { return {state: 'running', lastOutputAt: null}; }
      }
      return {state: deps.terminal.retiredSession(sessionId) ? 'exited' : 'missing', lastOutputAt: null};
    },
    continuation(sessionId, targetId) {
      if (isTeamConversation(sessionId)) return null;
      // Follows the exact resumeFrom chain to its latest link (a member may restart more than once); bounded, never cyclic.
      let latest: string | null = null;
      for (let current = sessionId, steps = 0; steps < 32; steps++) {
        const next = deps.terminal.continuationOf?.(current) ?? null;
        if (!next || next === sessionId || next === latest) break;
        latest = current = next;
      }
      const summary = latest ? deps.terminal.runningSession(latest) ?? deps.terminal.retiredSession(latest) : null;
      return latest && summary?.targetId === targetId ? {sessionId: latest} : null;
    },
    async sessionForTarget(targetId, checkout) {
      // The same list the app's own Workroom list uses; a host call has no remote authority, so it sees every session.
      const listed = await deps.terminal.perform({operation: 'list', requestId: `team-list-${randomUUID()}`});
      const running = (listed.sessions ?? []).filter(session => session.state === 'running');
      const found = running.find(session => session.targetId === targetId);
      if (found || !checkout) return found ? {sessionId: found.id} : null;
      // A folder has one target at a time, but not always the one this team derived: once the checkout is registered as a
      // project of its own (or one sits in a subfolder of it), a Workroom opened there runs under that project's target.
      // The checkout itself or a folder inside it counts; the primary that contains `worktrees/` does not.
      let root: string;
      try { root = realpathSync(checkout); } catch { return null; }
      for (const session of running) {
        const cwd = await deps.targetCwd(session.targetId).catch(() => null);
        let inside = false;
        try { const path = cwd ? relative(root, realpathSync(cwd)) : null; inside = path !== null && !path.startsWith('..') && !isAbsolute(path); } catch { /* a folder that is gone */ }
        if (inside) return {sessionId: session.id};
      }
      return null;
    },
    async attachable(sessionId, team) {
      const conversation = isTeamConversation(sessionId) ? await deps.conversations?.read(sessionId) ?? null : null;
      const workroom = conversation ? null : deps.terminal.runningSession(sessionId);
      // The target names a registered folder for a Workroom; a conversation elsewhere has none, and nothing here opens one for it.
      const session = conversation ? {agent: conversation.agent, targetId: `conversation:${sessionId}`} : workroom?.state === 'running' ? workroom : null;
      if (!session) return null;
      // A conversation whose tool connection named no folder is checked in the worktree Orca opened its terminal in, and every
      // answer from it says so (cwdFrom): that is Orca's checkout, not a folder the conversation reported.
      const fromOrca = !!conversation && !conversation.cwd && !!conversation.orcaWorktree;
      const registered = conversation ? conversation.cwd ?? conversation.orcaWorktree : await deps.targetCwd(session.targetId).catch(() => null);
      const same = (a: string, b: string) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
      const labelled = fromOrca ? {cwdFrom: 'orca-worktree' as const} : {};
      // The conversation's own folder as its tool connection named it — not its checkout root, never Orca's worktree.
      const own = conversation ? {folder: conversation.cwd ?? null} : {};
      const outside = (cwd: string) => ({agent: session.agent, targetId: session.targetId, cwd, ...(cwd ? labelled : {}), ...own, baseCheckout: false, sameRepository: false, linked: false, branch: null, containsBase: false});
      if (!registered) return outside('');
      // The **checkout root**, not the folder the Workroom was registered in: a registered project may sit in a
      // subdirectory of its repository (a fixed relative subpath), and comparing that folder made a session inside the
      // primary look like its own linked worktree — a worker would then commit on the branch the leader merges into.
      const root = (await git(registered, ['rev-parse', '--show-toplevel'])).stdout.trim() || null;
      if (!root) return outside(registered);
      const list = await git(root, ['worktree', 'list', '--porcelain']);
      const primary = list.ok ? /^worktree (.+)$/m.exec(list.stdout.split('\n\n')[0] ?? '')?.[1] ?? null : null;
      if (!primary || !same(primary, team.primaryPath)) return outside(root);
      const branch = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim() || null;
      const containsBase = (await git(root, ['merge-base', '--is-ancestor', team.baseCommit, 'HEAD'])).ok;
      return {agent: session.agent, targetId: session.targetId, cwd: root, ...labelled, ...own, baseCheckout: same(root, team.baseCheckout),
        sameRepository: true, linked: !same(root, primary), branch, containsBase, bypass: conversation ? null : deps.terminal.runsWithoutApproval?.(sessionId) ?? null};
    },
    async instruct(input) {
      // A brief that Orca took as mail is `written` here: the member's own delivery already reads it as verified.
      if (isTeamConversation(input.sessionId)) return deps.conversations ? deps.conversations.say({to: teamContact(input.sessionId, input.agent ?? null), from: input.from ? teamContact(input.from.sessionId, input.from.agent) : null,
        subject: 'AgentsToZ 팀 작전', text: input.prompt, requestId: input.requestId, later: delivery => input.later?.(delivery.state)}).then(state => state === 'delivered' ? 'written' : state) : 'not-sent';
      // One whole submission under the team's own receipt namespace; a host without it cannot prove what it typed.
      if (!deps.terminal.wholeSubmissionSupported()) throw new Error('이 앱은 열린 세션에 지시문을 확인 가능하게 보낼 수 없습니다. 앱을 업데이트하세요.');
      const guard = input.guard;
      const needsUserInput = new Error('팀원 워크룸에 승인 또는 선택 화면이 열려 있어 후속 지시를 보내지 않았습니다.');
      try {
        const typed = await deps.terminal.submitHostInstruction({id: input.requestId, sessionId: input.sessionId, data: `${input.prompt}\r`, receiptOwner: WORKROOM_TEAM_SUBMISSION_OWNER, skipCorrections: true,...(guard?{
          active:guard.active,beforeInput:async()=>{
            const session = deps.terminal.runningSession(input.sessionId);
            const checkScreen = async () => {
              if (session && workroomScreenInputBlock((await deps.terminal.screenText?.(session.id, session.targetId))?.rows))
                throw needsUserInput;
            };
            if (session?.agent === 'codex' && process.platform === 'win32') {
              await checkScreen();
              await deps.terminal.waitForCodexTeamLaunch?.(input.sessionId,guard.active);
            }
            await guard.beforeEffect();
            await checkScreen();
          },
          writeEffectGate:<T>(effect:()=>T):T=>{if(!guard.active())throw Error('원격 Teams 입력 동의가 변경되었습니다.');return effect();},
        }:{})});
        return typed.state === 'written' ? 'written' : typed.state === 'rejected' ? 'not-sent' : 'unknown';
      } catch (error) {
        // The exact screen refusal happened before the whole-request write fence. Other failures keep their own receipt.
        if (error === needsUserInput) return 'not-sent';
        throw error;
      }
    },
    async close(sessionId) {
      await deps.terminal.perform({operation: 'close', requestId: `team-close-${randomUUID()}`, sessionId, memoryPolicy: 'skip'});
    },
    async branchGit(scope, base, branch): Promise<TeamMemberGit | null> {
      const cwd = asked(scope);
      const exists = await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
      if (!exists.ok) return null;
      // `merged` is asked in the leader's checkout: that HEAD is what the leader merges into.
      const [count, stat, merged] = await Promise.all([git(cwd, ['rev-list', '--count', `${base}..${branch}`]), git(cwd, ['diff', '--shortstat', `${base}...${branch}`]),
        git(cwd, ['merge-base', '--is-ancestor', branch, 'HEAD'])]);
      const number = (pattern: RegExp) => Number(pattern.exec(stat.stdout)?.[1] ?? 0);
      return {commits: Number(count.stdout.trim()) || 0, files: number(/(\d+) files? changed/), insertions: number(/(\d+) insertions?/), deletions: number(/(\d+) deletions?/),
        merged: merged.ok && Number(count.stdout.trim()) > 0};
    },
    async removeWorktree(primaryPath, path) {
      if (!existsSync(path)) { await git(primaryPath, ['worktree', 'prune']); return 'missing'; }
      const status = await git(path, ['status', '--porcelain=v1', '--untracked-files=normal']);
      if (!status.ok) return 'dirty';
      // Only the config the host seeded may stand between a member and a clean worktree; it goes first, then a plain remove.
      const seeded: string[] = [];
      for (const line of status.stdout.split('\n').filter(Boolean)) {
        const entry = line.slice(3);
        if (!line.startsWith('?? ') || !SEEDED(entry) || !sameAsPrimary(join(path, entry), join(primaryPath, entry))) return 'dirty';
        seeded.push(entry);
      }
      await deps.withLease(primaryPath, 'Team member worktree removal', async () => {
        for (const entry of seeded) rmSync(join(path, entry), {recursive: true, force: true});
        await must(primaryPath, ['worktree', 'remove', path]);
      });
      return 'removed';
    },
    async deleteMergedBranch(scope, branch) {
      // `git branch -d` in the leader's checkout: merged there, and never while any worktree still has it checked out.
      const cwd = asked(scope);
      if (!(await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).ok) return 'missing';
      return (await git(cwd, ['branch', '-d', branch])).ok ? 'deleted' : 'unmerged';
    },
  };
}
