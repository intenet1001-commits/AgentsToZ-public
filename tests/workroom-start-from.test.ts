import {afterAll, beforeEach, describe, expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  WORKROOM_START_FROM_FORK_UNCONFIRMED, WORKROOM_START_FROM_PATH, WorkroomStartFromError, linkedWorktreeCount, normalizeWorkroomBranchName,
  normalizeWorkroomStartFromOptions, normalizeWorkroomStartFromResult, parseWorkroomStartFromRequest, parseWorktreePorcelain,
  workroomStartFromBudget, workroomWorktreeDirName,
} from '../src/workroomStartFrom';
import {
  WORKROOM_START_FROM_REQUEST_BUDGET_MS, createWorkroomStartFromHost, execRunner, gitHooksDisabledEnv, workroomStartFromChildEnv, type ExecRunner,
} from '../src/workroomStartFromHost';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'wr-start-from-')));
afterAll(() => rmSync(root, {recursive: true, force: true}));
const GIT = 'git';
const git = (cwd: string, ...args: string[]) => execFileSync(GIT, args, {cwd, encoding: 'utf8', env: {...process.env, GIT_TERMINAL_PROMPT: '0'}}).trim();
const PROJECT = 'proj_main_0001';
const idFor = (path: string) => `rwt_${createHash('sha256').update(realpathSync(path)).digest('hex').slice(0, 48)}`;

let repo = '';
let counter = 0;
function makeRepo(origin = 'https://github.com/example/repo.git') {
  repo = join(root, `repo-${++counter}`);
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 'T');
  writeFileSync(join(repo, 'README.md'), 'hi\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', origin);
  return repo;
}
function fakeGh(name: string, authOk: boolean) {
  const path = join(root, name);
  writeFileSync(path, `#!/bin/sh
case "$1 $2" in
  "auth status") ${authOk ? 'exit 0' : 'echo "You are not logged into any GitHub hosts" >&2; exit 1'};;
  "pr view") if [ "$3" = 404 ]; then echo "no pull requests found for 404" >&2; exit 1; fi
    fork=false; if [ "$3" = 9 ]; then fork=true; fi
    echo "{\\"number\\":$3,\\"title\\":\\"Fix login\\",\\"state\\":\\"OPEN\\",\\"headRefName\\":\\"fix-login\\",\\"isCrossRepository\\":$fork}"; exit 0;;
  "pr checkout") if [ "$3" = 8 ]; then echo "could not fetch" >&2; exit 1; fi
    git checkout -q -b "$5" && echo pr >> PR.md && exit 0;;
esac
exit 2
`);
  chmodSync(path, 0o755);
  return path;
}
const ghOk = fakeGh('gh-ok', true);
const ghOut = fakeGh('gh-out', false);

const leases: string[] = [];
const seeded: string[] = [];
function host(gh: string | null = ghOk, extra: Partial<Parameters<typeof createWorkroomStartFromHost>[0]> = {}) {
  return createWorkroomStartFromHost({
    gitPath: GIT,
    ghPath: () => gh,
    project: async targetId => {
      if (targetId !== PROJECT && !targetId.startsWith('rwt_')) throw new WorkroomStartFromError('unknown', 'X', 404);
      return {projectTargetId: PROJECT, cwd: repo};
    },
    worktreeTargets: async () => parseWorktreePorcelain(git(repo, 'worktree', 'list', '--porcelain')).filter(w => !w.isMain)
      .map(w => ({targetId: idFor(w.path), label: `repo · ${w.branch}`, branch: w.branch, locked: w.locked})),
    targetIdForPath: async (_project, path) => parseWorktreePorcelain(git(repo, 'worktree', 'list', '--porcelain'))
      .some(w => realpathSync(w.path) === realpathSync(path)) ? idFor(path) : null,
    withLease: async (path, label, work) => { leases.push(`${realpathSync(path)}|${label}`); return work(); },
    ensureExclude: async () => {},
    seedConfig: (_primary, path) => { seeded.push(path); },
    ...extra,
  });
}
const linked = () => parseWorktreePorcelain(git(repo, 'worktree', 'list', '--porcelain')).filter(w => !w.isMain);
const refusal = async (promise: Promise<unknown>) => {
  try { await promise; } catch (error) { if (error instanceof WorkroomStartFromError) return error; throw error; }
  throw new Error('expected a refusal');
};

beforeEach(() => { leases.length = 0; seeded.length = 0; makeRepo(); });

describe('request parsing', () => {
  test('is strict about operations, keys, targets, branches and PR numbers', () => {
    expect(WORKROOM_START_FROM_PATH).toBe('/api/agent-runtime/workroom-start-from');
    expect(parseWorkroomStartFromRequest({operation: 'options', targetId: PROJECT})).toEqual({operation: 'options', targetId: PROJECT});
    expect(parseWorkroomStartFromRequest({operation: 'branch', targetId: PROJECT, branch: ' refs/heads/fix/login '})).toEqual({operation: 'branch', targetId: PROJECT, branch: 'fix/login'});
    expect(parseWorkroomStartFromRequest({operation: 'pr', targetId: PROJECT, pr: '179'})).toEqual({operation: 'pr', targetId: PROJECT, pr: 179});
    for (const bad of [null, [], {operation: 'remove', targetId: PROJECT}, {operation: 'options', targetId: PROJECT, path: '/tmp'},
      {operation: 'options', targetId: '../x'}, {operation: 'branch', targetId: PROJECT}, {operation: 'pr', targetId: PROJECT, pr: 0},
      {operation: 'pr', targetId: PROJECT, pr: 1.5}, {operation: 'pr', targetId: PROJECT, pr: '12; rm'}, {operation: 'branch', targetId: PROJECT, branch: 'x', pr: 1}])
      expect(() => parseWorkroomStartFromRequest(bad)).toThrow(WorkroomStartFromError);
  });
  test('refuses branch names git would refuse or read as an option, without rewriting them', () => {
    for (const bad of ['-x', '--upload-pack=evil', 'a..b', 'a b', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[b', 'a\\b', 'x.lock', '.hidden', 'a/.b', 'HEAD', '@', 'a@{1}', 'a/', '/a', 'a//b', '', ' ', 'x'.repeat(121)])
      expect(() => normalizeWorkroomBranchName(bad)).toThrow(WorkroomStartFromError);
    expect(normalizeWorkroomBranchName('feat/로그인')).toBe('feat/로그인');
    expect(workroomWorktreeDirName('feat/로그인')).toBe('feat');
    expect(workroomWorktreeDirName('로그인')).toBe('worktree');
    expect(workroomWorktreeDirName('fix/login.v2')).toBe('fix-login.v2');
  });
});

describe('worktree budget', () => {
  test('warns above the recommended five and refuses at ten', () => {
    expect(workroomStartFromBudget(5)).toMatchObject({state: 'ok', mayCreateNew: true, recommendedMax: 5, hardLimit: 10});
    expect(workroomStartFromBudget(6)).toMatchObject({state: 'over-recommended', mayCreateNew: true});
    expect(workroomStartFromBudget(6).message).toContain('권장 5개');
    expect(workroomStartFromBudget(9).mayCreateNew).toBe(true);
    expect(workroomStartFromBudget(10)).toMatchObject({state: 'at-limit', mayCreateNew: false});
    expect(workroomStartFromBudget(10).message).toContain('만들지 않습니다');
  });
  test('counts linked worktrees that hold a folder', () => {
    const list = parseWorktreePorcelain('worktree /r\nHEAD 1\nbranch refs/heads/main\n\nworktree /r/worktrees/a\nHEAD 2\nbranch refs/heads/a\nlocked\n\nworktree /gone\nHEAD 3\ndetached\nprunable gitdir file points to non-existent location\n\nworktree /r/worktrees/b\nHEAD 4\nbranch refs/heads/b\n');
    expect(list.map(w => [w.branch, w.isMain, w.locked, w.prunable])).toEqual([['main', true, false, false], ['a', false, true, false], [null, false, false, true], ['b', false, false, false]]);
    expect(linkedWorktreeCount(list, () => true)).toBe(2);
    expect(linkedWorktreeCount(list, path => path !== '/r/worktrees/b')).toBe(1);
  });
});

describe('branch', () => {
  test('makes a new branch worktree under worktrees/ from the primary HEAD, under the lease, once', async () => {
    const result = await host().branch({operation: 'branch', targetId: PROJECT, branch: 'fix/login'});
    const path = join(repo, 'worktrees', 'fix-login');
    expect(result).toMatchObject({branch: 'fix/login', created: true, targetId: idFor(path)});
    expect(result.budget.linked).toBe(1);
    expect(existsSync(join(path, 'README.md'))).toBe(true);
    expect(git(path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('fix/login');
    expect(git(path, 'rev-parse', 'HEAD')).toBe(git(repo, 'rev-parse', 'HEAD'));
    expect(leases).toEqual([`${realpathSync(repo)}|Workroom start-from branch worktree`]);
    expect(seeded).toEqual([path]);
    // The same branch again reuses it: nothing new, no lease taken.
    const again = await host().branch({operation: 'branch', targetId: PROJECT, branch: 'fix/login'});
    expect(again).toMatchObject({created: false, targetId: result.targetId});
    expect(again.notice).toContain('새로 만들지 않았습니다');
    expect(linked()).toHaveLength(1);
    expect(leases).toHaveLength(1);
  });
  test('checks out an existing local branch without moving it, and the primary branch starts in the project folder', async () => {
    writeFileSync(join(repo, 'b.txt'), 'b\n'); git(repo, 'checkout', '-q', '-b', 'existing'); git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'b');
    const tip = git(repo, 'rev-parse', 'HEAD'); git(repo, 'checkout', '-q', 'main');
    const result = await host().branch({operation: 'branch', targetId: PROJECT, branch: 'existing'});
    expect(result.created).toBe(true);
    expect(git(join(repo, 'worktrees', 'existing'), 'rev-parse', 'HEAD')).toBe(tip);
    expect(result.notice).toContain('기존 브랜치');
    const main = await host().branch({operation: 'branch', targetId: PROJECT, branch: 'main'});
    expect(main).toMatchObject({created: false, targetId: PROJECT});
  });
  test('a taken folder name gets a suffix instead of reusing someone else’s folder', async () => {
    mkdirSync(join(repo, 'worktrees', 'fix-login'), {recursive: true});
    writeFileSync(join(repo, 'worktrees', 'fix-login', 'keep.txt'), 'mine');
    await host().branch({operation: 'branch', targetId: PROJECT, branch: 'fix/login'});
    expect(readFileSync(join(repo, 'worktrees', 'fix-login', 'keep.txt'), 'utf8')).toBe('mine');
    expect(existsSync(join(repo, 'worktrees', 'fix-login-2', 'README.md'))).toBe(true);
  });
  test('warns above five and refuses the eleventh without touching git, but reuse still works at the limit', async () => {
    for (let n = 0; n < 5; n++) git(repo, 'worktree', 'add', '-q', '-b', `w${n}`, join(repo, 'worktrees', `w${n}`), 'HEAD');
    const sixth = await host().branch({operation: 'branch', targetId: PROJECT, branch: 'sixth'});
    expect(sixth.budget.state).toBe('over-recommended');
    expect(sixth.notice).toContain('권장 5개');
    for (let n = 5; n < 9; n++) git(repo, 'worktree', 'add', '-q', '-b', `w${n}`, join(repo, 'worktrees', `w${n}`), 'HEAD');
    expect(linked()).toHaveLength(10);
    const options = await host().options({operation: 'options', targetId: PROJECT});
    expect(options.budget).toMatchObject({linked: 10, state: 'at-limit', mayCreateNew: false});
    const refused = await refusal(host().branch({operation: 'branch', targetId: PROJECT, branch: 'eleventh'}));
    expect(refused.code).toBe('WORKROOM_START_FROM_WORKTREE_LIMIT');
    expect(linked()).toHaveLength(10);
    expect(() => git(repo, 'rev-parse', '--verify', '--quiet', 'refs/heads/eleventh')).toThrow();
    expect((await host().branch({operation: 'branch', targetId: PROJECT, branch: 'w3'})).created).toBe(false);
    const pr = await refusal(host().pr({operation: 'pr', targetId: PROJECT, pr: 7}));
    expect(pr.code).toBe('WORKROOM_START_FROM_WORKTREE_LIMIT');
  });
  test('git refuses what the parser let through (a refused name runs no worktree add)', async () => {
    const refused = await refusal(host().branch({operation: 'branch', targetId: PROJECT, branch: 'bad.lock/x'}));
    expect(refused.code).toBe('WORKROOM_START_FROM_INVALID');
    expect(linked()).toHaveLength(0);
  });
});

describe('PR', () => {
  test('refuses without gh, outside GitHub and while signed out — and fetches nothing', async () => {
    expect((await host(null).options({operation: 'options', targetId: PROJECT})).github.state).toBe('no-cli');
    expect((await refusal(host(null).pr({operation: 'pr', targetId: PROJECT, pr: 7}))).code).toBe('WORKROOM_START_FROM_GH_UNAVAILABLE');
    const signedOut = await refusal(host(ghOut).pr({operation: 'pr', targetId: PROJECT, pr: 7}));
    expect(signedOut.code).toBe('WORKROOM_START_FROM_GH_SIGNED_OUT');
    expect(signedOut.message).toContain('gh auth login');
    expect((await host(ghOut).options({operation: 'options', targetId: PROJECT})).github.state).toBe('signed-out');
    makeRepo('https://gitlab.com/example/repo.git');
    expect((await host().options({operation: 'options', targetId: PROJECT})).github.state).toBe('not-github');
    expect((await refusal(host().pr({operation: 'pr', targetId: PROJECT, pr: 7}))).code).toBe('WORKROOM_START_FROM_GH_UNAVAILABLE');
    expect(linked()).toHaveLength(0);
  });
  test('checks the PR out into its own worktree once; an unknown PR makes nothing', async () => {
    expect((await host().options({operation: 'options', targetId: PROJECT})).github.state).toBe('ready');
    const result = await host().pr({operation: 'pr', targetId: PROJECT, pr: 7});
    const path = join(repo, 'worktrees', 'pr-7');
    expect(result).toMatchObject({branch: 'pr-7', created: true, targetId: idFor(path)});
    expect(result.notice).toContain('Fix login');
    expect(git(path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('pr-7');
    expect(existsSync(join(path, 'PR.md'))).toBe(true);
    expect(leases).toEqual([`${realpathSync(repo)}|Workroom start-from PR worktree`]);
    expect((await host().pr({operation: 'pr', targetId: PROJECT, pr: 7})).created).toBe(false);
    expect((await refusal(host().pr({operation: 'pr', targetId: PROJECT, pr: 404}))).code).toBe('WORKROOM_START_FROM_PR_NOT_FOUND');
    expect(linked()).toHaveLength(1);
  });
  test('a failed checkout removes only the clean worktree it just made, with a plain remove', async () => {
    const refused = await refusal(host().pr({operation: 'pr', targetId: PROJECT, pr: 8}));
    expect(refused.code).toBe('WORKROOM_START_FROM_PR_CHECKOUT_FAILED');
    expect(refused.message).toContain('빈 워크트리는 지웠습니다');
    expect(existsSync(join(repo, 'worktrees', 'pr-8'))).toBe(false);
    expect(linked()).toHaveLength(0);
  });
});

describe('CLI account routing', () => {
  test('gh runs through the Workroom’s project shim and environment when there is one', async () => {
    const calls: {file: string; args: string[]; env?: Record<string, string>}[] = [];
    const exec: ExecRunner = (file, args, cwd, timeout, env) => { calls.push({file, args, env}); return execRunner(file, args, cwd, timeout, env); };
    const routed = host(ghOut, {exec, ghEnvironment: async () => ({env: {AZ_FIXTURE_SHIM: '1'}, gh: ghOk})});
    expect((await routed.options({operation: 'options', targetId: PROJECT})).github.state).toBe('ready');
    const result = await routed.pr({operation: 'pr', targetId: PROJECT, pr: 7});
    expect(result.created).toBe(true);
    const ghCalls = calls.filter(call => call.file !== GIT);
    expect(ghCalls.map(call => call.args.slice(0, 2).join(' '))).toEqual(['auth status', 'auth status', 'pr view', 'pr checkout']);
    expect(ghCalls.every(call => call.file === ghOk && call.env?.AZ_FIXTURE_SHIM === '1')).toBe(true);
    // Legitimately empty routing (no shim for this project): the real gh with this Mac's sign-in answers.
    const empty = host(ghOk, {ghEnvironment: async () => ({env: {}})});
    expect((await empty.options({operation: 'options', targetId: PROJECT})).github.state).toBe('ready');
  });
  test('a routing failure refuses — it never falls back to this Mac’s default gh account', async () => {
    const calls: string[] = [];
    const exec: ExecRunner = (file, args, cwd, timeout, env) => { calls.push(file); return execRunner(file, args, cwd, timeout, env); };
    // The default gh here is signed in (ghOk): a fallback would report ready and fetch as the wrong account.
    const broken = host(ghOk, {exec, ghEnvironment: async () => { throw new Error('no launcher'); }});
    const options = await broken.options({operation: 'options', targetId: PROJECT});
    expect(options.github.state).toBe('unknown');
    expect(options.github.message).toContain('기본 계정으로 대신 가져오지 않습니다');
    const refused = await refusal(broken.pr({operation: 'pr', targetId: PROJECT, pr: 7}));
    expect(refused.code).toBe('WORKROOM_START_FROM_GH_UNAVAILABLE');
    expect(calls.filter(file => file !== GIT)).toEqual([]);
    expect(linked()).toHaveLength(0);
  });
});

describe('fork PRs', () => {
  test('a fork PR is refused until the person confirms it, and nothing is fetched or made before that', async () => {
    const refused = await refusal(host().pr({operation: 'pr', targetId: PROJECT, pr: 9}));
    expect(refused.code).toBe(WORKROOM_START_FROM_FORK_UNCONFIRMED);
    expect(refused.message).toContain('외부 포크');
    expect(linked()).toHaveLength(0);
    expect(leases).toHaveLength(0);
    expect(parseWorkroomStartFromRequest({operation: 'pr', targetId: PROJECT, pr: 9, forkConfirmed: true})).toEqual({operation: 'pr', targetId: PROJECT, pr: 9, forkConfirmed: true});
    expect(() => parseWorkroomStartFromRequest({operation: 'pr', targetId: PROJECT, pr: 9, forkConfirmed: 'yes'})).toThrow(WorkroomStartFromError);
    expect(() => parseWorkroomStartFromRequest({operation: 'branch', targetId: PROJECT, branch: 'x', forkConfirmed: true})).toThrow(WorkroomStartFromError);
  });
  test('a confirmed fork PR gets no .env or local Claude settings, and its tracked hooks do not run', async () => {
    // A husky-style repository: core.hooksPath points at a tracked folder whose post-checkout writes a marker per branch.
    const marks = join(root, `marks-${counter}`);
    mkdirSync(marks);
    mkdirSync(join(repo, '.husky'));
    writeFileSync(join(repo, '.husky', 'post-checkout'), `#!/bin/sh\ntouch "${marks}/$(git rev-parse --abbrev-ref HEAD)"\n`);
    chmodSync(join(repo, '.husky', 'post-checkout'), 0o755);
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'husky');
    git(repo, 'config', 'core.hooksPath', '.husky');
    writeFileSync(join(repo, '.env'), 'SECRET=1\n');
    mkdirSync(join(repo, '.claude'));
    writeFileSync(join(repo, '.claude', 'settings.local.json'), '{}');
    // The real seeding rule (api-server seedWorktreeLocalConfig copies these two): the fork worktree must get neither.
    const realSeed = (primary: string, path: string) => {
      writeFileSync(join(path, '.env'), readFileSync(join(primary, '.env')));
      mkdirSync(join(path, '.claude'), {recursive: true});
      writeFileSync(join(path, '.claude', 'settings.local.json'), readFileSync(join(primary, '.claude', 'settings.local.json')));
    };
    const result = await host(ghOk, {seedConfig: realSeed}).pr({operation: 'pr', targetId: PROJECT, pr: 9, forkConfirmed: true});
    const path = join(repo, 'worktrees', 'pr-9');
    expect(result.created).toBe(true);
    expect(git(path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('pr-9');
    expect(existsSync(join(path, '.env'))).toBe(false);
    expect(existsSync(join(path, '.claude', 'settings.local.json'))).toBe(false);
    expect(result.notice).toContain('복사하지 않았고');
    // The owner's own `worktree add` ran the hook (detached HEAD); the PR checkout did not.
    expect(existsSync(join(marks, 'HEAD'))).toBe(true);
    expect(existsSync(join(marks, 'pr-9'))).toBe(false);
    // A same-repository PR still gets the owner's local setup.
    await host().pr({operation: 'pr', targetId: PROJECT, pr: 7});
    expect(seeded).toEqual([join(repo, 'worktrees', 'pr-7')]);
  });
  test('child environments drop the app’s capabilities and API keys; hooks-off appends after existing git config', () => {
    const env = workroomStartFromChildEnv({PATH: '/bin', HOME: '/h', PORTMGR_AGENT_RUNTIME_CAPABILITY: 'x', AGENTSTOZ_HERMES_OBSERVATION_CAPABILITY: 'x',
      SUPABASE_SERVICE_ROLE_KEY: 'x', AGENTSTOZ_VOICE_API_KEY: 'x', ANTHROPIC_API_KEY: 'x', OPENAI_API_KEY: 'x', GH_TOKEN: 'kept'}, {GIT_CONFIG_COUNT: '2'});
    expect(Object.keys(env).sort()).toEqual(['GH_NO_UPDATE_NOTIFIER', 'GH_PROMPT_DISABLED', 'GH_TOKEN', 'GIT_CONFIG_COUNT', 'GIT_TERMINAL_PROMPT', 'HOME', 'LC_ALL', 'PATH']);
    expect(gitHooksDisabledEnv({GIT_CONFIG_COUNT: '2'})).toEqual({GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_2: 'core.hooksPath', GIT_CONFIG_VALUE_2: '/dev/null'});
    expect(gitHooksDisabledEnv({})).toEqual({GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null'});
  });
});

describe('deadlines', () => {
  test('one request budget: every step gets what is left, and the PR checkout stays under the client’s 150 s', async () => {
    const timeouts: {args: string; timeout: number}[] = [];
    const exec: ExecRunner = (file, args, cwd, timeout, env) => { timeouts.push({args: args.slice(0, 2).join(' '), timeout}); return execRunner(file, args, cwd, timeout, env); };
    await host(ghOk, {exec}).handle({operation: 'pr', targetId: PROJECT, pr: 7});
    expect(timeouts.every(entry => entry.timeout <= WORKROOM_START_FROM_REQUEST_BUDGET_MS)).toBe(true);
    expect(timeouts.find(entry => entry.args === 'pr checkout')!.timeout).toBeLessThanOrEqual(100_000);
    expect(WORKROOM_START_FROM_REQUEST_BUDGET_MS + 15_000).toBeLessThan(150_000);
  });
  test('a timeout kills the whole process group, so a fetch the CLI started does not outlive it', async () => {
    const started = Date.now();
    const pidFile = join(root, `grandchild-${counter}`);
    const result = await execRunner('/bin/sh', ['-c', `sleep 30 & echo $! > "${pidFile}"; wait`], root, 400);
    expect(result.ok).toBe(false);
    expect(result.code).toBeNull();
    expect(Date.now() - started).toBeLessThan(5_000);
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(() => process.kill(pid, 0)).toThrow();
  });
});

describe('options and answers', () => {
  test('options list the project’s worktrees by target id, never by path', async () => {
    await host().branch({operation: 'branch', targetId: PROJECT, branch: 'a'});
    const options = await host().options({operation: 'options', targetId: idFor(join(repo, 'worktrees', 'a'))});
    expect(options.projectTargetId).toBe(PROJECT);
    expect(options.worktrees).toEqual([{targetId: idFor(join(repo, 'worktrees', 'a')), label: 'repo · a', branch: 'a', locked: false}]);
    expect(JSON.stringify(options)).not.toContain(repo);
  });
  test('the panel normalizers drop anything but the known fields', () => {
    const options = normalizeWorkroomStartFromOptions({projectTargetId: PROJECT, worktrees: [{targetId: 'rwt_1', label: 'x', branch: 'b', locked: false, cwd: '/secret'}],
      budget: {linked: 6, state: 'ok'}, github: {state: 'weird', message: 'm'}, path: '/secret'});
    expect(JSON.stringify(options)).not.toContain('/secret');
    expect(options.budget.state).toBe('over-recommended');
    expect(options.github.state).toBe('unknown');
    const result = normalizeWorkroomStartFromResult({targetId: 'rwt_1', branch: 'b', created: true, budget: {linked: 10}, notice: 'n', path: '/secret'});
    expect(result).toEqual({targetId: 'rwt_1', branch: 'b', created: true, budget: workroomStartFromBudget(10), notice: 'n'});
    expect(() => normalizeWorkroomStartFromResult({branch: 'b'})).toThrow('다시 만들지 말고');
  });
});

describe('wiring', () => {
  const read = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8');
  test('a management-gated POST route on the sidecar and the Tauri proxy, never a phone route', () => {
    const server = read('api-server.ts');
    expect(server).toContain("if(url.pathname===WORKROOM_START_FROM_PATH)return method==='POST'&&url.search==='';");
    expect(server).toContain('if (url.pathname === WORKROOM_START_FROM_PATH) {');
    const lib = read('src-tauri/src/lib.rs');
    expect(lib).toContain('if path == "/api/agent-runtime/workroom-start-from" { return method == "POST"; }');
    expect(read('src/remoteControlCore.ts')).not.toContain('workroom-start-from');
  });
  test('the desktop 「+ 새 세션」 card shows the picker; the phone sheet does not', () => {
    const panel = read('src/AiTerminalPanel.tsx');
    const desk = panel.slice(panel.indexOf('data-testid="workroom-new-task-chips"'), panel.indexOf('data-testid="workroom-new-task-advanced"'));
    expect(desk).toContain('<WorkroomStartFromPicker');
    expect(panel.split('<WorkroomStartFromPicker').length).toBe(2);
    // The panel's module stays browser-safe: Git and gh live in the host module only.
    expect(read('src/workroomStartFrom.ts')).not.toMatch(/from 'node:/);
    expect(read('src/WorkroomStartFromPicker.css')).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(\d/);
  });
});
