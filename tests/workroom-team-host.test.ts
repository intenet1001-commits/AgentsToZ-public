import {expect, test} from 'bun:test';
import {execFileSync} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deriveAgentRuntimeWorktreeTargetId} from '../src/agentRuntimeTargetInventory';
import {agentsToZUseMcpActionForTool, agentsToZUseMcpTimeoutMs} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {parseWorkroomTeamRequest, WorkroomTeamService, WorkroomTeamStore, type WorkroomTeamRequest} from '../src/workroomTeam';
import {createWorkroomTeamHost, type WorkroomTeamHostDependencies} from '../src/workroomTeamHost';
import {generatedActivityHookCommand, generatedProjectAdapterFiles} from '../project-memory-server';
import {TeamConversations} from '../src/teamConversations';
import type {AgentContacts} from '../src/agentContact';
import {withSharedOutputStyle} from '../src/agentOutputStyle';
import {withRecoveryHook} from '../src/projectMemoryRecoveryHook';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {cwd, encoding: 'utf8', env: {...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com'}}).trim();
function repository() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'team-repo-')));
  git(root, 'init', '-q', '-b', 'main'); writeFileSync(join(root, 'app.txt'), 'v1\n'); git(root, 'add', '.'); git(root, 'commit', '-qm', 'init');
  return root;
}
function terminal() {
  const calls: Array<{request: any; options: any}> = [], running = new Set<string>(), targets = new Map<string, string>();
  return {calls, running, service: {
    perform: async (request: any, _authority?: unknown, options: any = {}) => {
      calls.push({request, options});
      if (request.operation === 'start') { const id = `session-${calls.length}`; running.add(id); targets.set(id, request.targetId); return {session: {id, targetId: request.targetId}}; }
      if (request.operation === 'close') { running.delete(request.sessionId); return {}; }
      if (request.operation === 'list') return {sessions: [...running].map(id => ({id, targetId: targets.get(id), state: 'running'}))};
      return {};
    },
    runningSession: (id: string) => running.has(id) ? {id} : null,
    retiredSession: () => null,
    sessionActivity: (id: string) => ({id, lastOutputAt: 1}),
  }};
}
const create = (members: unknown[]) => parseWorkroomTeamRequest({op: 'create', portId: 'port-demo', requestId: 'team-request-1', title: '팀', goal: '목표', members}) as Extract<WorkroomTeamRequest, {op: 'create'}>;

function checkoutHost(root: string, overrides: Partial<WorkroomTeamHostDependencies> = {}) {
  return createWorkroomTeamHost({gitPath: 'git', terminal: terminal().service as any,
    resolveProject: async portId => ({projectId: portId, projectName: 'Demo', canonicalPath: root}), targetCwd: async () => null,
    ensureExclude: async () => {}, seedConfig: () => {}, withLease: async (_path, _label, work) => work(), ...overrides});
}

test('real Git: four-argument checkout creation stays internal; Orca without its manager never falls back to Git', async () => {
  const root = repository(), base = git(root, 'rev-parse', 'HEAD'), seeds: string[] = [];
  const host = checkoutHost(root, {seedConfig: (_primary, path) => { seeds.push(path); }});
  const path = join(root, 'worktrees', 'legacy');
  expect(await host.addWorktree(root, path, 'team/legacy', base)).toBeUndefined();
  expect(git(path, 'rev-parse', 'HEAD')).toBe(base); expect(seeds).toEqual([path]);
  const missing = join(root, 'worktrees', 'orca-missing');
  await expect(host.addWorktree(root, missing, 'team/orca-missing', base, 'orca-worktree')).rejects.toThrow('Orca 관리 워크트리 생성 연결이 없습니다');
  expect(existsSync(missing)).toBe(false); expect(git(root, 'branch', '--list', 'team/orca-missing')).toBe('');
  expect(seeds).toEqual([path]);
});

test('real Git: Orca actual checkout is verified after creation and seeded only under the verification lease', async () => {
  const root = repository(), base = git(root, 'rev-parse', 'HEAD'), actual = join(root, 'worktrees', 'managed'), planned = join(root, 'worktrees', 'planned');
  const events: string[] = [], hooks: unknown[] = [];
  let leased = false;
  const host = checkoutHost(root, {
    createExternalWorktree: async input => {
      expect(leased).toBe(false); hooks.push(input); events.push('create');
      git(root, 'worktree', 'add', '-q', '-b', 'orca/managed', actual, input.base);
      return {path: actual, branch: 'orca/managed'};
    },
    withLease: async (_path, _label, work) => { leased = true; try { return await work(); } finally { leased = false; } },
    seedConfig: (primary, path) => { expect(primary).toBe(root); expect([actual, planned]).toContain(path); if (path === actual) expect(leased).toBe(true); events.push('seed'); },
  });
  expect(await host.addWorktree(root, planned, 'team/planned', base, 'orca-worktree')).toEqual({path: actual, branch: 'orca/managed'});
  expect(hooks).toEqual([{primaryPath: root, path: planned, branch: 'team/planned', base, surface: 'orca-worktree'}]);
  expect(events).toEqual(['create', 'seed']); expect(existsSync(planned)).toBe(false);
  // Supplying a manager does not change the old four-argument path or call that manager a second time.
  await host.addWorktree(root, planned, 'team/planned', base);
  expect(hooks).toHaveLength(1);
});

test('real Git: foreign, primary, non-root, detached, wrong-branch and wrong-base Orca paths are preserved without seeding', async () => {
  const root = repository(), base = git(root, 'rev-parse', 'HEAD'), actual = join(root, 'worktrees', 'managed');
  git(root, 'worktree', 'add', '-q', '-b', 'orca/managed', actual, base);
  mkdirSync(join(actual, 'subdir'));
  const foreign = repository(), detached = join(root, 'worktrees', 'detached'), advanced = join(root, 'worktrees', 'advanced');
  git(root, 'worktree', 'add', '-q', '--detach', detached, base);
  git(root, 'worktree', 'add', '-q', '-b', 'orca/advanced', advanced, base);
  writeFileSync(join(advanced, 'app.txt'), 'v2\n'); git(advanced, 'commit', '-qam', 'advance');
  const cases = [
    {path: foreign, branch: 'main'}, {path: root, branch: 'main'}, {path: join(actual, 'subdir'), branch: 'orca/managed'},
    {path: detached, branch: 'orca/detached'}, {path: actual, branch: 'orca/other'}, {path: advanced, branch: 'orca/advanced'},
    {path: actual, branch: '@{-1}'},
  ];
  for (const checkout of cases) {
    let seeded = false;
    const host = checkoutHost(root, {createExternalWorktree: async () => checkout, seedConfig: () => { seeded = true; }});
    const error = await host.addWorktree(root, join(root, 'worktrees', 'planned'), 'team/planned', base, 'orca-worktree').catch(cause => cause);
    expect(error.message).toContain('저장소·브랜치·기준 커밋을 확인하지 못했습니다');
    // The team records the folder Orca made, never its own planned one.
    expect(error.checkout).toEqual({created: 'unknown', path: checkout.path, branch: checkout.branch});
    expect(seeded).toBe(false); expect(existsSync(checkout.path)).toBe(true);
  }
});

test('real Git: an uncertain Orca creation preserves its partial checkout without seeding, fallback or automatic cleanup', async () => {
  const root = repository(), base = git(root, 'rev-parse', 'HEAD'), actual = join(root, 'worktrees', 'partial'), planned = join(root, 'worktrees', 'planned');
  let seeded = false, attempts = 0;
  const host = checkoutHost(root, {seedConfig: () => { seeded = true; }, createExternalWorktree: async input => {
    attempts++; git(root, 'worktree', 'add', '-q', '-b', 'orca/partial', actual, input.base);
    throw new Error('Orca creation outcome is unknown');
  }});
  await expect(host.addWorktree(root, planned, 'team/planned', base, 'orca-worktree')).rejects.toThrow('outcome is unknown');
  expect(attempts).toBe(1); expect(seeded).toBe(false); expect(existsSync(actual)).toBe(true); expect(existsSync(planned)).toBe(false);
  expect(git(root, 'branch', '--list', 'orca/partial')).toContain('orca/partial'); expect(git(root, 'branch', '--list', 'team/planned')).toBe('');
});

test('real Git: members get worktrees and branches from one base; close keeps dirty work and unmerged branches', async () => {
  const root = repository(), term = terminal(), leases: string[] = [];
  const host = createWorkroomTeamHost({gitPath: 'git', terminal: term.service as any,
    resolveProject: async portId => ({projectId: portId, projectName: 'Demo', canonicalPath: root}), targetCwd: async () => null,
    ensureExclude: async primary => { writeFileSync(join(primary, '.git/info/exclude'), '/worktrees/\n'); },
    seedConfig: () => {}, withLease: async (path, label, work) => { leases.push(`${label}@${path}`); return work(); }, teamTool: async () => 'connected'});
  const service = new WorkroomTeamService(host, new WorkroomTeamStore(null));
  writeFileSync(join(root, 'notes.md'), 'untracked\n');
  const {team, untracked} = await service.create(create([{agent: 'codex', task: 'API'}, {agent: 'hermes', task: '테스트', model: 'claude-opus-5', provider: 'anthropic'}]), {sessionId: 'leader', agent: 'claude'});
  expect(untracked).toBe(1);
  const [m1, m2] = team.members;
  expect(team.baseCommit).toBe(git(root, 'rev-parse', 'HEAD'));
  for (const member of [m1!, m2!]) {
    expect(existsSync(join(member.worktreePath, 'app.txt'))).toBe(true);
    expect(git(member.worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(member.branch);
    expect(member.targetId).toBe(deriveAgentRuntimeWorktreeTargetId('port-demo', realpathSync(member.worktreePath)));
  }
  expect(git(root, 'status', '--porcelain')).toBe('?? notes.md');
  const starts = term.calls.filter(call => call.request.operation === 'start');
  expect(starts.map(call => call.request.targetId)).toEqual([m1!.targetId, m2!.targetId]);
  // 「에포트 자동」 members are classified by their own task, not by the brief. A Codex member pre-approves only its
  // completion report (opsWorkerToolApproval.ts TEAM_MEMBER_PREAPPROVED_TOOLS); a Hermes member keeps its own prompts.
  expect(starts[0]!.options).toEqual({launchEffort: {requestText: 'API'}, opsWorker: 'team-member'});
  expect(starts[1]!.options).toEqual({launchModel: {model: 'claude-opus-5', provider: 'anthropic'}, launchEffort: {requestText: '테스트'}});
  expect(starts[1]!.request.prompt).toContain(m2!.branch);
  expect(leases.every(lease => lease.endsWith(`@${root}`))).toBe(true);

  writeFileSync(join(m1!.worktreePath, 'api.txt'), 'api\n'); git(m1!.worktreePath, 'add', '.'); git(m1!.worktreePath, 'commit', '-qm', 'api');
  writeFileSync(join(m2!.worktreePath, 'wip.txt'), 'not committed\n');
  const read = (await service.read({op: 'read', teamId: team.id})).team!;
  expect(read.members[0]!.git).toMatchObject({commits: 1, files: 1, insertions: 1, merged: false});
  expect(read.members[1]!.git).toMatchObject({commits: 0, merged: false});

  git(root, 'merge', '--no-ff', '-qm', 'merge m1', m1!.branch);
  expect((await service.read({op: 'read', teamId: team.id})).team!.members[0]!.git!.merged).toBe(true);
  const closed = await service.close({op: 'close', teamId: team.id, deleteMergedBranches: true}, {sessionId: 'leader', agent: 'claude'});
  expect(closed.outcomes).toEqual([
    {memberId: 'm1', session: 'closed', worktree: 'removed', branch: 'deleted'},
    {memberId: 'm2', session: 'closed', worktree: 'kept-dirty', branch: 'kept'},
  ]);
  expect(existsSync(m1!.worktreePath)).toBe(false); expect(existsSync(join(m2!.worktreePath, 'wip.txt'))).toBe(true);
  expect(git(root, 'branch', '--list', m1!.branch)).toBe(''); expect(git(root, 'branch', '--list', m2!.branch)).toContain(m2!.branch);
  expect(existsSync(join(root, 'api.txt'))).toBe(true);
});

test('real host: a member account and its approval mode ride on the start request, and nothing rides when unasked', async () => {
  const ACCOUNT = 'acct_3f2a9c1e-6b47-4d58-9a0e-7c15d2b8e410';
  const root = repository(), term = terminal();
  const host = createWorkroomTeamHost({gitPath: 'git', terminal: term.service as any,
    resolveProject: async portId => ({projectId: portId, projectName: 'Demo', canonicalPath: root}), targetCwd: async () => null,
    ensureExclude: async () => {}, seedConfig: () => {}, withLease: async (_path, _label, work) => work(), teamTool: async () => 'connected'});
  const service = new WorkroomTeamService(host, new WorkroomTeamStore(null));
  const {team} = await service.create(create([
    {agent: 'claude', task: '구현', accountId: ACCOUNT, bypassPermissions: true},
    {agent: 'codex', task: '검증'},
  ]), {sessionId: 'leader', agent: 'claude'});
  const starts = term.calls.filter(call => call.request.operation === 'start');
  expect(starts).toHaveLength(2);
  // The same request fields the app's own start sends (src/aiTerminalProtocol.ts), so account launch and validation are reused.
  expect(starts[0]!.request).toMatchObject({operation: 'start', targetId: team.members[0]!.targetId, agent: 'claude', accountId: ACCOUNT, bypassPermissions: true});
  // Launch options stay in the request; the host's own options object keeps carrying only the model and the effort —
  // a bypass member takes no pre-approval, since it asks for nothing anyway.
  expect(starts[0]!.options).toEqual({launchEffort: {requestText: '구현'}});
  // A member that asked for neither carries no account and no approval key; its own options pre-approve only the report.
  expect('accountId' in starts[1]!.request).toBe(false);
  expect('bypassPermissions' in starts[1]!.request).toBe(false);
  expect(starts[1]!.options).toEqual({launchEffort: {requestText: '검증'}, opsWorker: 'team-member'});
});


test('real Git: a tracked change in the primary checkout refuses the team before any worktree', async () => {
  const root = repository(), term = terminal();
  const host = createWorkroomTeamHost({gitPath: 'git', terminal: term.service as any, resolveProject: async portId => ({projectId: portId, projectName: 'Demo', canonicalPath: root}), targetCwd: async () => null,
    ensureExclude: async () => {}, seedConfig: () => {}, withLease: async (_path, _label, work) => work()});
  writeFileSync(join(root, 'app.txt'), 'edited\n');
  await expect(new WorkroomTeamService(host, new WorkroomTeamStore(null)).create(create([{agent: 'codex', task: 'x'}]), null)).rejects.toMatchObject({code: 'WORKROOM_TEAM_SOURCE_DIRTY', details: {changedPaths: ['app.txt']}});
  expect(existsSync(join(root, 'worktrees'))).toBe(false); expect(term.calls).toEqual([]);
});

test('real Git: a leader working in a linked worktree is the base; its own uncommitted changes refuse, another repository is ignored', async () => {
  const root = repository(), term = terminal();
  const leaderTree = join(root, 'worktrees', 'leader-branch');
  git(root, 'worktree', 'add', '-q', '-b', 'leader-branch', leaderTree);
  writeFileSync(join(leaderTree, 'plan.md'), 'plan\n'); git(leaderTree, 'add', '.'); git(leaderTree, 'commit', '-qm', 'leader plan');
  const other = repository();
  const cwdOf: Record<string, string> = {'rwt_leader': leaderTree, 'other-project': other};
  const host = createWorkroomTeamHost({gitPath: 'git', terminal: term.service as any, resolveProject: async portId => ({projectId: portId, projectName: 'Demo', canonicalPath: root}),
    targetCwd: async targetId => cwdOf[targetId] ?? null, ensureExclude: async () => {}, seedConfig: () => {}, withLease: async (_path, _label, work) => work()});
  const service = new WorkroomTeamService(host, new WorkroomTeamStore(null));
  const fromLeader = (await service.create(create([{agent: 'codex', task: 'x'}]), {sessionId: 'leader', agent: 'claude', targetId: 'rwt_leader'})).team;
  expect(fromLeader.baseCommit).toBe(git(leaderTree, 'rev-parse', 'HEAD')); expect(fromLeader.baseBranch).toBe('leader-branch');
  expect(realpathSync(fromLeader.baseCheckout)).toBe(realpathSync(leaderTree));
  expect(fromLeader.members[0]!.worktreePath.startsWith(`${root}/worktrees/team-`)).toBe(true);
  expect(existsSync(join(fromLeader.members[0]!.worktreePath, 'plan.md'))).toBe(true);
  // An OPS leader driving this project from another repository: its checkout is not this repository's, so the primary is the base.
  const fromOps = (await service.create(parseWorkroomTeamRequest({op: 'create', portId: 'port-demo', requestId: 'team-request-ops', title: '팀', goal: '목표', members: [{agent: 'agy', task: 'y'}]}) as Extract<WorkroomTeamRequest, {op: 'create'}>,
    {sessionId: 'ops', agent: 'agy', targetId: 'other-project'})).team;
  expect(fromOps.baseCommit).toBe(git(root, 'rev-parse', 'HEAD')); expect(fromOps.baseCheckout).toBe(root);
  writeFileSync(join(leaderTree, 'plan.md'), 'edited plan\n');
  await expect(service.create(parseWorkroomTeamRequest({op: 'create', portId: 'port-demo', requestId: 'team-request-dirty', title: '팀', goal: '목표', members: [{agent: 'codex', task: 'z'}]}) as Extract<WorkroomTeamRequest, {op: 'create'}>,
    {sessionId: 'leader', agent: 'claude', targetId: 'rwt_leader'})).rejects.toMatchObject({code: 'WORKROOM_TEAM_SOURCE_DIRTY', details: {changedPaths: ['plan.md']}});
});

/** A create request with an optional explicit base, as create_team sends it. */
const createAt = (requestId: string, extra: Record<string, unknown> = {}, members: unknown[] = [{agent: 'codex', task: 'A'}]) =>
  parseWorkroomTeamRequest({op: 'create', portId: 'port-demo', requestId, title: '팀', goal: '목표', members, ...extra}) as Extract<WorkroomTeamRequest, {op: 'create'}>;
/** Team worktrees the host made under the primary (the leader's own worktree there is not one). */
const teamTrees = (root: string) => existsSync(join(root, 'worktrees')) ? readdirSync(join(root, 'worktrees')).filter(name => name.startsWith('team-')) : [];

test('real Git: an explicit baseCheckout outside a Workroom is the base: its dirty files refuse, members start from it, merged and close follow it', async () => {
  const root = repository(), term = terminal();
  const leaderTree = join(root, 'worktrees', 'leader-branch');
  git(root, 'worktree', 'add', '-q', '-b', 'leader-branch', leaderTree);
  writeFileSync(join(leaderTree, 'plan.md'), 'plan\n'); git(leaderTree, 'add', '.'); git(leaderTree, 'commit', '-qm', 'leader plan');
  mkdirSync(join(leaderTree, 'src')); writeFileSync(join(leaderTree, 'src', 'a.txt'), 'a\n'); git(leaderTree, 'add', '.'); git(leaderTree, 'commit', '-qm', 'src');
  const service = new WorkroomTeamService(checkoutHost(root, {terminal: term.service as any}), new WorkroomTeamStore(null));
  // Its own uncommitted change refuses, even though the primary is clean.
  writeFileSync(join(leaderTree, 'plan.md'), 'edited plan\n');
  await expect(service.create(createAt('team-request-dirty', {baseCheckout: leaderTree}), null))
    .rejects.toMatchObject({code: 'WORKROOM_TEAM_SOURCE_DIRTY', details: {changedPaths: ['plan.md']}});
  expect(teamTrees(root)).toEqual([]); expect(term.calls).toEqual([]);
  git(leaderTree, 'checkout', '--', 'plan.md');
  // A folder inside that checkout names its top level.
  const created = await service.create(createAt('team-request-explicit', {baseCheckout: join(leaderTree, 'src')}), null);
  const head = git(leaderTree, 'rev-parse', 'HEAD');
  expect(created.baseSource).toBe('explicit');
  expect(created.base).toEqual({checkout: leaderTree, branch: 'leader-branch', commit: head.slice(0, 12)});
  expect(created.team.baseCommit).toBe(head); expect(created.team.baseBranch).toBe('leader-branch'); expect(created.team.baseCheckout).toBe(leaderTree);
  // MCP-only: the ledger view never carries where the base came from.
  expect('baseSource' in created.team).toBe(false);
  const m1 = created.team.members[0]!;
  expect(existsSync(join(m1.worktreePath, 'plan.md'))).toBe(true);
  // The brief names the leader as another app, and the base branch as the leader's own.
  const brief = String(term.calls.find(call => call.request.operation === 'start')!.request.prompt);
  expect(brief).toContain('리더: 외부 앱 — 결과는 리더가 검토·병합합니다.'); expect(brief).not.toContain('외부 워크룸');
  expect(brief).toContain(`기준 커밋 ${head.slice(0, 12)} (리더의 leader-branch).`);
  writeFileSync(join(m1.worktreePath, 'api.txt'), 'api\n'); git(m1.worktreePath, 'add', '.'); git(m1.worktreePath, 'commit', '-qm', 'api');
  expect((await service.read({op: 'read', teamId: created.team.id})).team!.members[0]!.git!.merged).toBe(false);
  git(leaderTree, 'merge', '--no-ff', '-qm', 'merge m1', m1.branch);
  expect((await service.read({op: 'read', teamId: created.team.id})).team!.members[0]!.git!.merged).toBe(true);
  const closed = await service.close({op: 'close', teamId: created.team.id, deleteMergedBranches: true}, null);
  expect(closed.outcomes).toEqual([{memberId: 'm1', session: 'closed', worktree: 'removed', branch: 'deleted'}]);
  expect(git(root, 'branch', '--list', m1.branch)).toBe('');
  // The same request again replays that team; the same id with another base is a different request.
  expect((await service.create(createAt('team-request-explicit', {baseCheckout: join(leaderTree, 'src')}), null)).replayed).toBe(true);
  await expect(service.create(createAt('team-request-explicit', {baseCheckout: root}), null)).rejects.toMatchObject({code: 'WORKROOM_TEAM_REQUEST_ID_CONFLICT'});
  await expect(service.create(createAt('team-request-explicit'), null)).rejects.toMatchObject({code: 'WORKROOM_TEAM_REQUEST_ID_CONFLICT'});
});

test('real Git: an explicit baseCheckout that is not a checkout of this repository is refused before anything starts, never dropped', async () => {
  const root = repository(), term = terminal(), other = repository();
  const service = new WorkroomTeamService(checkoutHost(root, {terminal: term.service as any}), new WorkroomTeamStore(null));
  for (const [index, baseCheckout] of [other, '/', join(root, 'missing-folder')].entries()) {
    await expect(service.create(createAt(`team-request-invalid-${index}`, {baseCheckout}), null)).rejects.toMatchObject({code: 'WORKROOM_TEAM_BASE_CHECKOUT_INVALID', status: 409});
  }
  // A clone shares no worktree list with this repository, even with the same history.
  const clone = realpathSync(mkdtempSync(join(tmpdir(), 'team-clone-')));
  git(clone, 'clone', '-q', root, '.');
  await expect(service.create(createAt('team-request-clone', {baseCheckout: clone}), null)).rejects.toMatchObject({code: 'WORKROOM_TEAM_BASE_CHECKOUT_INVALID'});
  expect(teamTrees(root)).toEqual([]); expect(term.calls).toEqual([]); expect(service.store.all()).toEqual([]);
  // The primary named explicitly is accepted.
  const primary = await service.create(createAt('team-request-primary', {baseCheckout: root}), null);
  expect(primary.baseSource).toBe('explicit'); expect(primary.team.baseCheckout).toBe(root);
  // The parser refuses what cannot be a checkout path at all.
  for (const baseCheckout of ['relative/path', `/${'a'.repeat(4096)}`, '/tmp/a\u0007b', 7]) {
    expect(() => createAt('team-request-shape', {baseCheckout})).toThrow();
  }
});

test('real Git: the connection launch folder is the base only when it is a checkout of this repository', async () => {
  const root = repository(), term = terminal(), other = repository();
  const leaderTree = join(root, 'worktrees', 'leader-branch');
  git(root, 'worktree', 'add', '-q', '-b', 'leader-branch', leaderTree);
  writeFileSync(join(leaderTree, 'plan.md'), 'plan\n'); git(leaderTree, 'add', '.'); git(leaderTree, 'commit', '-qm', 'leader plan');
  const service = new WorkroomTeamService(checkoutHost(root, {terminal: term.service as any}), new WorkroomTeamStore(null));
  const fromTree = await service.create(createAt('team-request-conn-tree'), null, undefined, undefined, join(leaderTree, '.'));
  expect(fromTree.baseSource).toBe('connection'); expect(fromTree.team.baseCheckout).toBe(leaderTree);
  expect(fromTree.team.baseCommit).toBe(git(leaderTree, 'rev-parse', 'HEAD'));
  for (const [index, folder] of [other, '/', join(root, 'missing-folder')].entries()) {
    const created = await service.create(createAt(`team-request-conn-${index}`), null, undefined, undefined, folder);
    expect(created.baseSource).toBe('primary'); expect(created.team.baseCheckout).toBe(root);
    expect(created.team.baseCommit).toBe(git(root, 'rev-parse', 'HEAD'));
  }
  const atPrimary = await service.create(createAt('team-request-conn-primary'), null, undefined, undefined, root);
  expect(atPrimary.team.baseCheckout).toBe(root); expect(atPrimary.team.baseBranch).toBe('main');
  // An outside leader on the primary is not said to merge on 「its」 main: the brief names the branch alone.
  const brief = String(term.calls.filter(call => call.request.operation === 'start').at(-1)!.request.prompt);
  expect(brief).toContain(`기준 커밋 ${git(root, 'rev-parse', 'HEAD').slice(0, 12)} (main).`);
  // An explicit base outranks the launch folder.
  const explicit = await service.create(createAt('team-request-conn-explicit', {baseCheckout: root}), null, undefined, undefined, leaderTree);
  expect(explicit.baseSource).toBe('explicit'); expect(explicit.team.baseCheckout).toBe(root);
});

test('real Git: a Workroom leader keeps its own checkout; a different explicit base is refused and a launch folder is ignored', async () => {
  const root = repository(), term = terminal(), other = repository();
  const leaderTree = join(root, 'worktrees', 'leader-branch'), elsewhere = join(root, 'worktrees', 'elsewhere');
  git(root, 'worktree', 'add', '-q', '-b', 'leader-branch', leaderTree);
  git(root, 'worktree', 'add', '-q', '-b', 'elsewhere', elsewhere);
  const cwdOf: Record<string, string> = {rwt_leader: leaderTree, 'other-project': other};
  const service = new WorkroomTeamService(checkoutHost(root, {terminal: term.service as any, targetCwd: async targetId => cwdOf[targetId] ?? null}), new WorkroomTeamStore(null));
  const leader = {sessionId: 'leader', agent: 'claude' as const, targetId: 'rwt_leader'};
  await expect(service.create(createAt('team-request-wr-differs', {baseCheckout: elsewhere}), leader)).rejects.toMatchObject({code: 'WORKROOM_TEAM_BASE_CHECKOUT_INVALID'});
  await expect(service.create(createAt('team-request-wr-primary', {baseCheckout: root}), leader)).rejects.toMatchObject({code: 'WORKROOM_TEAM_BASE_CHECKOUT_INVALID'});
  expect(teamTrees(root)).toEqual([]); expect(term.calls).toEqual([]);
  const same = await service.create(createAt('team-request-wr-same', {baseCheckout: leaderTree}), leader);
  expect(same.baseSource).toBe('workroom'); expect(realpathSync(same.team.baseCheckout)).toBe(leaderTree);
  const ignored = await service.create(createAt('team-request-wr-folder'), leader, undefined, undefined, elsewhere);
  expect(ignored.baseSource).toBe('workroom'); expect(realpathSync(ignored.team.baseCheckout)).toBe(leaderTree);
  // An OPS Workroom in another repository is not this team's checkout, so a validated explicit base still applies.
  const ops = {sessionId: 'ops', agent: 'agy' as const, targetId: 'other-project'};
  const fromOps = await service.create(createAt('team-request-ops-explicit', {baseCheckout: elsewhere}, [{agent: 'agy', task: 'y'}]), ops);
  expect(fromOps.baseSource).toBe('explicit'); expect(fromOps.team.baseCheckout).toBe(elsewhere);
});

/** What the API wires: this build's generated files for the project, without a runner (a dev sidecar's view). */
const appGenerated = (folder: string) => ({files: new Map([...generatedProjectAdapterFiles(folder)].map(([path, text]) => [path, Buffer.from(text)] as [string, Buffer])),
  activityHookCommands: {claude: generatedActivityHookCommand(folder, 'claude'), codex: generatedActivityHookCommand(folder, 'codex')}});
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
/**
 * A project whose committed generated files the app has since rewritten, as a memory save and a tester refresh do:
 * CLAUDE.md's style block, a whole skill, the Antigravity hook row and the runner-managed tester keys. `sub` registers
 * the project in a subfolder of its repository.
 */
function appRewrittenProject(sub = '') {
  const top = repository(), root = sub ? join(top, sub) : top;
  if (sub) mkdirSync(root);
  const skill = '.claude/skills/project-memory/SKILL.md', person = '# 프로젝트\n\nKeep the API stable.\n';
  // Where the installer keeps it: at the top (withSharedOutputStyle moves a block found elsewhere, which then refuses).
  const claude = `<!-- AgentsToZ shared-output-style:start -->\nolder rule\n<!-- AgentsToZ shared-output-style:end -->\n\n${person}`;
  const agy = {'agentstoz-recovery': {PreInvocation: [{type: 'command', command: 'AGENTSTOZ_PRECOMPACTION_RECOVERY=agy; old', timeout: 10}]}};
  const meta = {schemaVersion: 1, templateVersion: '1.0.0', minimumRunnerVersion: '1.0.0', managedRunnerHash: 'a', defaultProfile: 'quick'};
  for (const folder of ['.claude/skills/project-memory', '.agents', '.agentstoz']) mkdirSync(join(root, folder), {recursive: true});
  writeFileSync(join(root, 'CLAUDE.md'), claude); writeFileSync(join(root, skill), 'older skill\n');
  writeFileSync(join(root, '.agents/hooks.json'), json(agy)); writeFileSync(join(root, '.agentstoz/tester-agent.json'), json(meta));
  git(top, 'add', '.'); git(top, 'commit', '-qm', 'generated files');
  writeFileSync(join(root, 'CLAUDE.md'), withSharedOutputStyle(claude)); writeFileSync(join(root, skill), generatedProjectAdapterFiles(root).get(skill)!);
  writeFileSync(join(root, '.agents/hooks.json'), json(withRecoveryHook(agy, 'agy', sub)));
  writeFileSync(join(root, '.agentstoz/tester-agent.json'), json({...meta, templateVersion: '1.1.0', minimumRunnerVersion: '1.1.0', managedRunnerHash: 'b'}));
  const prefix = sub ? `${sub}/` : '';
  return {top, root, person, paths: ['.agentstoz/tester-agent.json', '.agents/hooks.json', '.claude/skills/project-memory/SKILL.md', 'CLAUDE.md'].map(path => prefix + path).sort()};
}
const appHost = (root: string, term: ReturnType<typeof terminal>, overrides: Partial<WorkroomTeamHostDependencies> = {}) =>
  checkoutHost(root, {terminal: term.service as any, appGenerated, ...overrides});

test('real Git: changes only AgentsToZ wrote do not refuse the team; the leader is told not to commit them, again on a replay', async () => {
  const project = appRewrittenProject(), term = terminal();
  // The team's own worktrees/ folder aside (ensureExclude is a no-op here), the checkout is left exactly as it was.
  const status = () => git(project.top, 'status', '--porcelain').split('\n').filter(line => line !== '?? worktrees/').join('\n');
  const before = status(), head = git(project.top, 'rev-parse', 'HEAD');
  const service = new WorkroomTeamService(appHost(project.root, term), new WorkroomTeamStore(null));
  const created = await service.create(createAt('team-request-app-dirt'), null);
  expect(created.appGeneratedChanges?.paths.sort()).toEqual(project.paths);
  expect(created.appGeneratedChanges?.note).toContain('커밋하지 말고, 내 파일만 이름으로 지정해 커밋하세요');
  expect('appGeneratedChanges' in created.team).toBe(false);
  // Members get the committed files; the leader's checkout is left exactly as it was.
  const m1 = created.team.members[0]!;
  expect(readFileSync(join(m1.worktreePath, 'CLAUDE.md'), 'utf8')).toBe(git(project.top, 'show', 'HEAD:CLAUDE.md') + '\n');
  expect(status()).toBe(before); expect(git(project.top, 'rev-parse', 'HEAD')).toBe(head);
  // A retry whose first answer was lost still carries the note.
  const replay = await service.create(createAt('team-request-app-dirt'), null);
  expect(replay.replayed).toBe(true); expect(replay.appGeneratedChanges?.paths.sort()).toEqual(project.paths);
});

test('real Git: an app file a person also edited, a staged one, or one beside a person\'s change still refuses, and says what to do', async () => {
  const project = appRewrittenProject(), term = terminal();
  const service = new WorkroomTeamService(appHost(project.root, term), new WorkroomTeamStore(null));
  // A person's change elsewhere: only it counts, and the message names the app's files so they are not committed with it.
  writeFileSync(join(project.root, 'app.txt'), 'edited\n');
  const mixed = await service.create(createAt('team-request-mixed'), null).catch(error => error);
  expect(mixed.code).toBe('WORKROOM_TEAM_SOURCE_DIRTY'); expect(mixed.details.changedPaths).toEqual(['app.txt']);
  expect([...mixed.details.appGeneratedNotCounted].sort()).toEqual(project.paths);
  expect(mixed.message).toContain('AgentsToZ가 쓴 다음 파일은 세지 않았습니다. 이 파일은 커밋하지 말고, 내 파일만 이름으로 지정해 커밋하세요(git add <파일>)');
  expect(mixed.message).toContain('CLAUDE.md'); expect(mixed.message).not.toContain('앱 블록 밖의 내 변경만');
  git(project.top, 'checkout', '--', 'app.txt');
  // A person's line outside the app blocks.
  writeFileSync(join(project.root, 'CLAUDE.md'), readFileSync(join(project.root, 'CLAUDE.md'), 'utf8').replace(project.person, `${project.person}One more rule.\n`));
  const outside = await service.create(createAt('team-request-outside'), null).catch(error => error);
  expect(outside).toMatchObject({code: 'WORKROOM_TEAM_SOURCE_DIRTY', details: {changedPaths: ['CLAUDE.md'], generatedPathReasons: {'CLAUDE.md': 'outside-marker-blocks'}}});
  expect(outside.message).toContain('CLAUDE.md: 앱 블록 밖에 사람이 고친 부분이 있습니다. 사람에게 확인하세요.');
  git(project.top, 'checkout', '--', 'CLAUDE.md');
  // Staged by someone: not the app's plain rewrite.
  git(project.top, 'add', '.agents/hooks.json');
  await expect(service.create(createAt('team-request-staged'), null)).rejects.toMatchObject({code: 'WORKROOM_TEAM_SOURCE_DIRTY',
    details: {changedPaths: ['.agents/hooks.json'], generatedPathReasons: {'.agents/hooks.json': 'not-a-plain-modification'}}});
  expect(teamTrees(project.top)).toEqual([]); expect(term.calls).toEqual([]);
  // Without the app's output (an older host wiring) nothing is exempt, as before.
  git(project.top, 'reset', '-q', '--', '.agents/hooks.json');
  const bare = new WorkroomTeamService(checkoutHost(project.root, {terminal: term.service as any}), new WorkroomTeamStore(null));
  const refused = await bare.create(createAt('team-request-bare'), null).catch(error => error);
  expect(refused.code).toBe('WORKROOM_TEAM_SOURCE_DIRTY'); expect([...refused.details.changedPaths].sort()).toEqual(project.paths.filter(path => path !== 'CLAUDE.md'));
  expect(refused.details.appGeneratedNotCounted).toBeUndefined();
});

test('real Git: a project in a Korean-named subfolder of its repository has its own generated paths exempted, and only those', async () => {
  const project = appRewrittenProject('패키지 앱'), term = terminal();
  // The same files at the repository root are not this project's.
  writeFileSync(join(project.top, 'CLAUDE.md'), 'root\n'); git(project.top, 'add', 'CLAUDE.md'); git(project.top, 'commit', '-qm', 'root file');
  writeFileSync(join(project.top, 'CLAUDE.md'), withSharedOutputStyle('root\n'));
  const service = new WorkroomTeamService(appHost(project.root, term), new WorkroomTeamStore(null));
  await expect(service.create(createAt('team-request-sub-root'), null)).rejects.toMatchObject({code: 'WORKROOM_TEAM_SOURCE_DIRTY', details: {changedPaths: ['CLAUDE.md']}});
  git(project.top, 'checkout', '--', 'CLAUDE.md');
  const created = await service.create(createAt('team-request-sub'), null);
  expect(created.appGeneratedChanges?.paths.sort()).toEqual(project.paths);
});

test('real Git: seeded .claude/ and .env copies do not keep a finished worktree, but an edited copy does', async () => {
  const root = repository(), term = terminal();
  // Untracked, not ignored, in the primary — as in a project that never added .claude/ to .gitignore.
  mkdirSync(join(root, '.claude', 'skills'), {recursive: true});
  writeFileSync(join(root, '.claude', 'settings.json'), '{"hooks":{}}\n'); writeFileSync(join(root, '.claude', 'skills', 'note.md'), 'skill\n'); writeFileSync(join(root, '.env'), 'TOKEN=local\n');
  const seed = (primary: string, worktree: string) => { cpSync(join(primary, '.claude'), join(worktree, '.claude'), {recursive: true}); cpSync(join(primary, '.env'), join(worktree, '.env')); };
  const host = createWorkroomTeamHost({gitPath: 'git', terminal: term.service as any, resolveProject: async portId => ({projectId: portId, projectName: 'Demo', canonicalPath: root}), targetCwd: async () => null,
    ensureExclude: async () => {}, seedConfig: seed, withLease: async (_path, _label, work) => work()});
  const service = new WorkroomTeamService(host, new WorkroomTeamStore(null));
  const {team} = await service.create(create([{agent: 'codex', task: 'a'}, {agent: 'claude', task: 'b'}]), {sessionId: 'leader', agent: 'claude'});
  const [m1, m2] = team.members;
  for (const member of [m1!, m2!]) { writeFileSync(join(member.worktreePath, `${member.id}.txt`), 'work\n'); git(member.worktreePath, 'add', `${member.id}.txt`); git(member.worktreePath, 'commit', '-qm', member.id); }
  expect(git(m1!.worktreePath, 'status', '--porcelain')).toBe('?? .claude/\n?? .env');
  writeFileSync(join(m2!.worktreePath, '.claude', 'settings.json'), '{"permissions":{"allow":["Bash"]}}\n');
  git(root, 'merge', '--no-ff', '-qm', 'merge m1', m1!.branch); git(root, 'merge', '--no-ff', '-qm', 'merge m2', m2!.branch);
  const closed = await service.close({op: 'close', teamId: team.id, deleteMergedBranches: true}, {sessionId: 'leader', agent: 'claude'});
  expect(closed.outcomes).toEqual([
    {memberId: 'm1', session: 'closed', worktree: 'removed', branch: 'deleted'},
    {memberId: 'm2', session: 'closed', worktree: 'kept-dirty', branch: 'kept'},
  ]);
  expect(existsSync(m1!.worktreePath)).toBe(false);
  expect(readFileSync(join(m2!.worktreePath, '.claude', 'settings.json'), 'utf8')).toContain('Bash');
  expect(existsSync(join(m2!.worktreePath, '.env'))).toBe(true);
  expect(readFileSync(join(root, '.env'), 'utf8')).toBe('TOKEN=local\n'); expect(existsSync(join(root, '.claude', 'skills', 'note.md'))).toBe(true);
});

test('real Git: the leader\'s own checkout decides merged, and close deletes a branch merged there', async () => {
  const root = repository(), term = terminal();
  const leaderTree = join(root, 'worktrees', 'leader-branch');
  git(root, 'worktree', 'add', '-q', '-b', 'leader-branch', leaderTree);
  const host = createWorkroomTeamHost({gitPath: 'git', terminal: term.service as any, resolveProject: async portId => ({projectId: portId, projectName: 'Demo', canonicalPath: root}),
    targetCwd: async targetId => targetId === 'rwt_leader' ? leaderTree : null, ensureExclude: async () => {}, seedConfig: () => {}, withLease: async (_path, _label, work) => work()});
  const service = new WorkroomTeamService(host, new WorkroomTeamStore(null));
  const {team} = await service.create(create([{agent: 'codex', task: 'A'}]), {sessionId: 'leader', agent: 'claude', targetId: 'rwt_leader'});
  const m1 = team.members[0]!;
  writeFileSync(join(m1.worktreePath, 'api.txt'), 'api\n'); git(m1.worktreePath, 'add', '.'); git(m1.worktreePath, 'commit', '-qm', 'api');
  expect((await service.read({op: 'read', teamId: team.id})).team!.members[0]!.git).toMatchObject({commits: 1, merged: false});
  // The leader merges where it works, as the skill tells it to. The primary checkout never sees that merge.
  git(leaderTree, 'merge', '--no-ff', '-qm', 'merge m1', m1.branch);
  expect(git(root, 'rev-parse', 'HEAD')).not.toBe(git(leaderTree, 'rev-parse', 'HEAD'));
  expect(git(root, 'branch', '--merged', 'HEAD')).not.toContain(m1.branch);
  expect((await service.read({op: 'read', teamId: team.id})).team!.members[0]!.git!.merged).toBe(true);
  const closed = await service.close({op: 'close', teamId: team.id, deleteMergedBranches: true}, {sessionId: 'leader', agent: 'claude'});
  expect(closed.outcomes).toEqual([{memberId: 'm1', session: 'closed', worktree: 'removed', branch: 'deleted'}]);
  expect(git(root, 'branch', '--list', m1.branch)).toBe('');
  expect(existsSync(join(leaderTree, 'api.txt'))).toBe(true);
});

test('real Git: close never ends a Workroom the ledger did not record, and cleans its worktree up once that Workroom ends', async () => {
  const root = repository(), term = terminal();
  const host = createWorkroomTeamHost({gitPath: 'git', terminal: term.service as any, resolveProject: async portId => ({projectId: portId, projectName: 'Demo', canonicalPath: root}), targetCwd: async () => null,
    ensureExclude: async () => {}, seedConfig: () => {}, withLease: async (_path, _label, work) => work()});
  const service = new WorkroomTeamService(host, new WorkroomTeamStore(null));
  const {team} = await service.create(create([{agent: 'codex', task: 'A'}]), {sessionId: 'leader', agent: 'claude'});
  const m1 = team.members[0]!;
  // What a crash between the worktree and the start leaves: the row names neither the target nor the session, while a
  // detached member Workroom and its worktree are both still there.
  const stored = (service.store.get(team.id))!.members[0]!;
  stored.targetId = null; stored.sessionId = null; stored.state = 'starting';
  expect(term.running.size).toBe(1);
  // The ledger cannot tell that Workroom from one a person opened there, so it keeps it — and its folder and branch.
  const kept = await service.close({op: 'close', teamId: team.id, deleteMergedBranches: true}, {sessionId: 'leader', agent: 'claude'});
  expect(kept.outcomes).toEqual([{memberId: 'm1', session: 'kept', worktree: 'kept', branch: 'kept', error: expect.stringContaining(m1.sessionId!.slice(0, 8))}]);
  expect(kept.team.state).toBe('active');
  expect(term.running.size).toBe(1);
  expect(existsSync(m1.worktreePath)).toBe(true);
  await term.service.perform({operation: 'close', sessionId: m1.sessionId});
  const closed = await service.close({op: 'close', teamId: team.id, deleteMergedBranches: true}, {sessionId: 'leader', agent: 'claude'});
  expect(closed.outcomes).toEqual([{memberId: 'm1', session: 'not-running', worktree: 'removed', branch: 'deleted'}]);
  expect(term.running.size).toBe(0);
  expect(existsSync(m1.worktreePath)).toBe(false);
  expect(git(root, 'worktree', 'list', '--porcelain')).not.toContain(m1.worktreePath);
  expect(git(root, 'branch', '--list', m1.branch)).toBe('');
});

test('MCP tools map to one host action whose parser re-checks every field', () => {
  const create = agentsToZUseMcpActionForTool('agentstoz_use_create_team', {portId: 'p1', requestId: 'req-00000001', title: 't', goal: 'g', members: [{agent: 'agy', task: 'UI'}]}, 'controller-1');
  expect(create).toEqual({action: 'workroom-team', controllerPortId: 'controller-1', team: {op: 'create', portId: 'p1', requestId: 'req-00000001', title: 't', goal: 'g', members: [{agent: 'agy', task: 'UI'}]}});
  expect(parseAgentsToZUseActionRequest(create).team).toMatchObject({op: 'create', members: [{agent: 'agy', task: 'UI'}]});
  const wait = agentsToZUseMcpActionForTool('agentstoz_use_wait_team', {teamId: 'team_0123456789ab', timeoutMs: 30_000}, 'controller-1');
  expect(agentsToZUseMcpTimeoutMs(wait)).toBeGreaterThan(30_000);
  expect(agentsToZUseMcpTimeoutMs(create)).toBe(180_000);
  expect(() => parseAgentsToZUseActionRequest(agentsToZUseMcpActionForTool('agentstoz_use_close_team', {teamId: 'team_0123456789ab', force: true}, 'controller-1'))).toThrow('알 수 없는 필드');
  expect(() => parseAgentsToZUseActionRequest(agentsToZUseMcpActionForTool('agentstoz_use_report_team_task', {teamId: 'team_0123456789ab', memberId: 'm1', status: 'merged', summary: 'x'}, 'controller-1'))).toThrow("status는");
});

test('real Git: an open session may join only from this repository, a worker only from its own linked worktree, and its brief is one host submission', async () => {
  const root = repository(), other = repository();
  git(root, 'worktree', 'add', '-q', '-b', 'feature/old', join(root, 'worktrees/old'));
  writeFileSync(join(root, 'app.txt'), 'v2\n'); git(root, 'commit', '-qam', 'base moves on');
  const sessions = new Map([['session-old', {agent: 'codex', targetId: 't-old'}], ['session-main', {agent: 'claude', targetId: 't-main'}], ['session-other', {agent: 'codex', targetId: 't-other'}]]);
  const cwd: Record<string, string> = {'t-old': join(root, 'worktrees/old'), 't-main': root, 't-other': other};
  const submitted: any[] = [];
  const host = createWorkroomTeamHost({gitPath: 'git', resolveProject: async portId => ({projectId: portId, projectName: 'Demo', canonicalPath: root}),
    terminal: {perform: async () => ({}), retiredSession: () => null, sessionActivity: () => ({lastOutputAt: 1}),
      runningSession: (id: string) => sessions.has(id) ? {id, ...sessions.get(id)!, state: 'running'} : null,
      wholeSubmissionSupported: () => true, submitHostInstruction: async (input: any) => (submitted.push(input), {state: input.id.endsWith('m2') ? 'unknown' : 'written'})} as any,
    targetCwd: async targetId => cwd[targetId] ?? null, ensureExclude: async () => {}, seedConfig: () => {}, withLease: async (_path, _label, work) => work()});
  const head = git(root, 'rev-parse', 'HEAD'), team = {primaryPath: root, baseCheckout: root, baseCommit: head};
  expect(await host.attachable('session-old', team)).toMatchObject({agent: 'codex', sameRepository: true, linked: true, baseCheckout: false, branch: 'feature/old', containsBase: false});
  expect(await host.attachable('session-main', team)).toMatchObject({sameRepository: true, linked: false, baseCheckout: true, branch: 'main', containsBase: true});
  expect(await host.attachable('session-other', team)).toMatchObject({sameRepository: false});
  expect(await host.attachable('session-none', team)).toBeNull();
  expect(await host.instruct({sessionId: 'session-old', prompt: '브리프', requestId: 'team-team_0123456789ab-m1'})).toBe('written');
  expect(await host.instruct({sessionId: 'session-main', prompt: '브리프', requestId: 'team-team_0123456789ab-m2'})).toBe('unknown');
  expect(submitted[0]).toEqual({id: 'team-team_0123456789ab-m1', sessionId: 'session-old', data: '브리프\r', receiptOwner: 'workroom-team', skipCorrections: true});
});

test('real Git: an open session is judged by its checkout root, not by the folder its Workroom was registered in', async () => {
  // A registered project (or a sibling project) may sit in a SUBDIRECTORY of the repository — the product supports a
  // fixed relative subpath. The worker rule asks 「is this its own linked worktree?」, so that must be read from the
  // checkout root; comparing the registered folder made a session inside the primary look like a linked worktree.
  const root = repository();
  mkdirSync(join(root, 'pkg'), {recursive: true}); writeFileSync(join(root, 'pkg/app.txt'), 'v1\n');
  git(root, 'add', '.'); git(root, 'commit', '-qm', 'pkg');
  git(root, 'worktree', 'add', '-q', '-b', 'feature/wt', join(root, 'worktrees/wt'));
  mkdirSync(join(root, 'worktrees/wt/pkg'), {recursive: true});
  const sessions = new Map([['session-sub', {agent: 'codex', targetId: 't-sub'}], ['session-wt-sub', {agent: 'codex', targetId: 't-wt-sub'}]]);
  const cwd: Record<string, string> = {'t-sub': join(root, 'pkg'), 't-wt-sub': join(root, 'worktrees/wt/pkg')};
  const host = createWorkroomTeamHost({gitPath: 'git', resolveProject: async portId => ({projectId: portId, projectName: 'Demo', canonicalPath: root}),
    terminal: {perform: async () => ({}), retiredSession: () => null, sessionActivity: () => ({lastOutputAt: 1}),
      runningSession: (id: string) => sessions.has(id) ? {id, ...sessions.get(id)!, state: 'running'} : null,
      wholeSubmissionSupported: () => true, submitHostInstruction: async () => ({state: 'written'})} as any,
    targetCwd: async targetId => cwd[targetId] ?? null, ensureExclude: async () => {}, seedConfig: () => {}, withLease: async (_path, _label, work) => work()});
  const head = git(root, 'rev-parse', 'HEAD'), team = {primaryPath: root, baseCheckout: root, baseCommit: head};
  // A session registered at <primary>/pkg is the primary checkout: not linked, and the base checkout itself.
  expect(await host.attachable('session-sub', team)).toMatchObject({cwd: root, sameRepository: true, linked: false, baseCheckout: true, branch: 'main'});
  // A session registered at a subdirectory of a linked worktree is that worktree.
  expect(await host.attachable('session-wt-sub', team)).toMatchObject({cwd: join(root, 'worktrees/wt'), sameRepository: true, linked: true, baseCheckout: false, branch: 'feature/wt'});
  // The same rule from the service: such a session cannot take work, and nothing is written when it is refused.
  const service = new WorkroomTeamService(host, new WorkroomTeamStore(null));
  const request = (members: unknown[], requestId: string) => parseWorkroomTeamRequest({op: 'create', portId: 'port-1', requestId, title: 'T', goal: 'G', members}) as Extract<WorkroomTeamRequest, {op: 'create'}>;
  await expect(service.create(request([{agent: 'codex', task: '하위 폴더에서 작업', sessionId: 'session-sub'}], 'req-subdir-worker'), {sessionId: 'leader-x', agent: 'claude', targetId: 't-leader'}))
    .rejects.toMatchObject({code: 'WORKROOM_TEAM_ATTACH_REFUSED', message: expect.stringContaining('검토 담당(reviewer)이나 협력(partner)으로만 합류')});
  // Joined as a worker from the linked worktree, the member works on that worktree's root, not on the registered subfolder.
  const {team: created} = await service.create(request([{agent: 'codex', task: '워크트리에서 작업', sessionId: 'session-wt-sub'}], 'req-wt-worker'), {sessionId: 'leader-x', agent: 'claude', targetId: 't-leader'});
  expect(created.members[0]).toMatchObject({attached: true, branch: 'feature/wt', worktreePath: join(root, 'worktrees/wt')});
});


test('a remote Teams follow-up leaves the native API key confirmation untouched', async () => {
  const root = repository(), writes: string[] = [];
  let rows = ['Detected a custom API key in your environment', 'Do you want to use this API key?',
    '  Yes', '❯ No (recommended)', 'Enter to confirm · Esc to cancel'];
  const session = {id: 'session-1', targetId: 'target-1', agent: 'claude', state: 'running'};
  const host = checkoutHost(root, {terminal: {
    ...terminal().service,
    runningSession: () => session,
    wholeSubmissionSupported: () => true,
    screenText: async () => ({rows}),
    submitHostInstruction: async (input: {data: string; beforeInput?: () => Promise<void>}) => {
      await input.beforeInput?.();
      writes.push(input.data);
      return {state: 'written'};
    },
  } as any});
  const guard = {active: () => true, beforeEffect: async () => {}};
  expect(await host.instruct({sessionId: session.id, requestId: 'question-followup', prompt: 'Continue the task', guard})).toBe('not-sent');
  expect(writes).toEqual([]);
  rows = ['Working…', '❯'];
  expect(await host.instruct({sessionId: session.id, requestId: 'normal-followup', prompt: 'Continue the task', guard})).toBe('written');
  expect(writes).toEqual(['Continue the task\r']);
});

// 2026-12-06 review: a Codex per-tool override for a server its config lacks stops Codex from starting ("invalid
// transport", codex-cli 0.170). So the report is pre-approved only where the team read that AI's connection as configured.
test('real host: the report is pre-approved only for an AI whose agentstoz_use connection reads as configured', async () => {
  for (const [state, expected] of [['connected', 'team-member'], ['missing', undefined], ['unknown', undefined], [null, undefined]] as const) {
    const root = repository(), term = terminal();
    const host = createWorkroomTeamHost({gitPath: 'git', terminal: term.service as any,
      resolveProject: async portId => ({projectId: portId, projectName: 'Demo', canonicalPath: root}), targetCwd: async () => null,
      ensureExclude: async () => {}, seedConfig: () => {}, withLease: async (_path, _label, work) => work(),
      ...(state ? {teamTool: async () => state} : {})});
    const service = new WorkroomTeamService(host, new WorkroomTeamStore(null));
    await service.create(create([{agent: 'codex', task: '검증'}, {agent: 'claude', task: '구현'}]), {sessionId: 'leader', agent: 'claude'});
    const starts = term.calls.filter(call => call.request.operation === 'start');
    expect(starts).toHaveLength(2);
    for (const start of starts) expect(start.options.opsWorker).toBe(expected);
  }
});

test('real Git: an Orca conversation that named no folder is checked in Orca\'s worktree, labelled so; a partner is recorded at its own folder or none', async () => {
  const root = repository(), elsewhere = repository(), base = git(root, 'rev-parse', 'HEAD');
  const TERM = 'term_15404d3b-5468-47ee-bd97-a9878419a152';
  let folder: string | null = null;
  const run = async () => ({ok: true, runtimeId: 'rt', result: {terminal: {handle: TERM, connected: true, writable: true, executionHostId: 'local', incarnationId: 'i1', agentIdentity: 'claude', title: 'claude', worktreePath: root}}});
  const conversations = new TeamConversations({orca: () => run as never, contacts: {} as AgentContacts, folder: () => folder, contactForNumber: () => null});
  const host = checkoutHost(root, {conversations});
  const team = {primaryPath: root, baseCheckout: root, baseCommit: base};
  // Orca reports only its worktree for the terminal: used, and said to be Orca's.
  expect(await host.attachable(TERM, team)).toMatchObject({cwd: root, cwdFrom: 'orca-worktree', sameRepository: true});
  // The conversation's own tool connection named its folder: that is where it works, no label.
  folder = elsewhere;
  const named = await host.attachable(TERM, team);
  expect(named).toMatchObject({cwd: elsewhere, sameRepository: false});
  expect(named && 'cwdFrom' in named).toBe(false);
  // A partner that named no folder is recorded with none: Orca's worktree is not where it works.
  folder = null;
  const svc = new WorkroomTeamService({...host, instruct: async () => 'written'}, new WorkroomTeamStore(null), Date.now, 20, {after: 60_000, every: 60_000});
  const leaderTerm = {sessionId: 'term_cf80888e-5856-4251-b25b-85edf010dcf1', agent: 'hermes' as const};
  const {team: made} = await svc.create(create([{agent: 'claude', task: '확인', role: 'partner', sessionId: TERM}]), leaderTerm);
  expect(made.members[0]!.worktreePath).toBe('');
  expect(made.members[0]!.worktreeFrom).toBeUndefined();
  // A partner whose connection named a folder inside a repository is recorded at that folder, not the repository's root.
  folder = join(elsewhere, 'pkg'); mkdirSync(folder);
  const other = new WorkroomTeamService({...host, instruct: async () => 'written'}, new WorkroomTeamStore(null), Date.now, 20, {after: 60_000, every: 60_000});
  const {team: named2} = await other.create({...create([{agent: 'claude', task: '확인', role: 'partner', sessionId: TERM}]), requestId: 'team-partner-folder-1'}, leaderTerm);
  expect(named2.members[0]!.worktreePath).toBe(folder);
  expect(named2.members[0]!.worktreeFrom).toBeUndefined();
});
