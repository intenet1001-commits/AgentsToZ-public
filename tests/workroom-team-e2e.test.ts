import {afterEach, expect, test} from 'bun:test';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generatedProjectAdapterFiles, initializeProjectMemory} from '../project-memory-server';
import {startTestApiServer} from './startTestApiServer';
import {hermesComposerShell, hermesSignedInAuthListShell, writeHermesReadyScreen} from './fixtures/hermes-ready-screen';
import {AI_TERMINAL_PREFIX} from '../src/aiTerminalProtocol';
import {HERMES_VARIANTS_PATH} from '../src/hermesVariants';
import {randomUUID} from 'node:crypto';
import {agentsToZUseMcpActionForTool, handleAgentsToZUseMcpRequest} from '../agentstoz-use-mcp-server';
import {CONTROL_PROFILE_CONTROLLER, CONTROL_PROFILE_HEADER} from '../src/controlProfileContract';
import {readControlProfileAccess} from '../src/controlProfileStore';
import {managedMcpHeaders} from '../src/managedMcpSession';
import {WORKROOM_SESSION_ENV} from '../src/workroomCaller';

// 팀 작전 end to end: the real API and MCP server, real Git, and fake CLIs in real Workroom PTYs. A team is created
// over MCP, each member runs in its own worktree with its chosen model flag, commits, reports from inside its own
// Workroom (one member cannot report as another), the leader waits, merges and closes.
const dirs: string[] = [], children: Bun.Subprocess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) { child.kill(); await child.exited; }
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});
const gitEnv = {GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com'};
const git = (cwd: string, ...args: string[]) => {
  const result = Bun.spawnSync(['git', ...args], {cwd, env: {...process.env, ...gitEnv}});
  if (!result.success) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
};

function fakeCli(agent: string, data: string, readyScreen: string): string {
  const client = join(import.meta.dir, 'fixtures', 'team-member-report-client.ts');
  return `#!/bin/sh
${hermesSignedInAuthListShell(agent)}
stty -echo
model=''; provider=''; brief=''; previous=''
for argument in "$@"; do case "$previous" in -m|--model) model="$argument";; --provider) provider="$argument";; --|-q|-i) brief="$argument";; esac; previous="$argument"; done
printf 'READY:${agent}\\n'
printf 'CWD:%s\\n' "$(pwd -P)"
printf 'MODEL:%s:%s\\n' "$model" "$provider"
case "$brief" in *'AgentsToZ 팀 작전 · 팀원'*) printf 'BRIEF:member\\n';; esac
${hermesComposerShell(agent, readyScreen)}
draw_composer
while IFS= read -r line; do
  erase_composer
  case "$line" in
    *'AgentsToZ 팀 작전 · 팀원'*) printf 'BRIEF:member\\n';;
    COMMIT) printf 'work\\n' > team-work.txt && git add team-work.txt && git -c user.name=t -c user.email=t@example.com commit -qm 'team work' && printf 'COMMITTED\\n';;
    'REPORT '*) set -- $line; APP_DATA_DIR='${data}' '${process.execPath}' '${client}' "$2" "$3" "$4" </dev/null;;
    *) printf 'GOT:%s\\n' "$line";;
  esac
  draw_composer
done
`;
}

test('a leader creates a team over MCP; members work in their own worktrees, report from their Workrooms, and close cleanly', async () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'team-e2e-'))); dirs.push(home);
  const data = join(home, 'app-data'), project = join(home, 'projects', 'shop'), ops = join(home, 'AgentsToZ-Control');
  mkdirSync(data); mkdirSync(project, {recursive: true}); mkdirSync(ops);
  // This test covers teams, not 「에포트 자동」: runtime effort changes need a CLI that echoes its `/reasoning` draft,
  // which these line-reading fakes cannot (tests/workroom-effort-runtime.test.ts covers it). Off keeps what this test
  // always exercised — its fakes used to show no composer, so runtime effort never ran.
  writeFileSync(join(data, 'workroom-effort-auto.json'), JSON.stringify({version: 2, mode: 'off'}));
  // A connected OPS profile authorizes the MCP calls, as on a real Mac (the member's own MCP server reads it from app data).
  git(ops, 'init', '-q'); initializeProjectMemory({folderPath: ops, projectName: 'ops-project', autoBackup: false}); writeFileSync(join(ops, 'CONTROL.md'), '# OPS fixture\n');
  git(project, 'init', '-q', '-b', 'main'); writeFileSync(join(project, 'app.txt'), 'v1\n'); git(project, 'add', '.'); git(project, 'commit', '-qm', 'init');
  writeFileSync(join(data, 'ports.json'), JSON.stringify([{id: 'ops-project', name: 'ops-project', folderPath: ops}, {id: 'shop-project', name: 'shop', folderPath: project}]));
  const bin = join(home, '.local', 'bin'); mkdirSync(bin, {recursive: true});
  const readyScreen = writeHermesReadyScreen(bin);
  for (const agent of ['codex', 'claude', 'hermes', 'agy']) { writeFileSync(join(bin, agent), fakeCli(agent, data, readyScreen)); chmodSync(join(bin, agent), 0o755); }
  const env = {...process.env, HOME: home, APP_DATA_DIR: data, NODE_ENV: 'test', AGENTSTOZ_SKIP_CONTROL_BOOTSTRAP: '1', AGENTSTOZ_SKIP_OUTPUT_STYLE_SYNC: '1', AGENTSTOZ_SKIP_HERMES_SYNC: '1'};
  const {baseUrl, child} = await startTestApiServer({cwd: join(import.meta.dir, '..'), env, entrypoint: 'tests/fixtures/agentstoz-use-api.ts'});
  children.push(child);
  const prepared = await fetch(`${baseUrl}/api/control-profile/prepare`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'}).then(r => r.json()) as any;
  expect(prepared.profile).toMatchObject({state: 'ready'});
  // `caller` runs the MCP call as an AI inside that Workroom would (src/workroomCaller.ts: the session ID it was launched with).
  const call = async (name: string, args: Record<string, unknown> = {}, caller: Record<string, string> = {}) => {
    const r = await handleAgentsToZUseMcpRequest({id: 1, method: 'tools/call', params: {name: `agentstoz_use_${name}`, arguments: args}}, {...env, ...caller, AGENTSTOZ_USE_ENDPOINT: `${baseUrl}/api/agentstoz-use/action`}) as any;
    if (r.result.structuredContent) return r.result.structuredContent as any;
    const error = JSON.parse(r.result.content[0].text);
    return error.data ?? error;
  };
  const tail = async (sessionId: string, pattern: RegExp) => {
    let last = '', lastResult: unknown = null;
    for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
      const waited = await call('wait_workroom_session', {portId: 'shop-project', sessionId, idleMs: 1_000, timeoutMs: 4_000});
      last = String(waited.text ?? ''); lastResult = waited;
      const line = last.split('\n').find(value => pattern.test(value));
      if (line) return line;
    }
    throw new Error(`missing ${pattern}: ${last.slice(-600)} ${JSON.stringify(lastResult).slice(0, 900)}`);
  };

  const created = await call('create_team', {portId: 'shop-project', requestId: 'team-e2e-0001', title: '결제 개선', goal: '결제 오류를 고친다',
    members: [{agent: 'codex', surface: 'internal', task: '서버 수정'}, {agent: 'hermes', surface: 'internal', hermesVariant: 'claude', task: '테스트 추가'}]});
  expect(created).toMatchObject({success: true, op: 'create', team: {state: 'active', projectId: 'shop-project'}});
  // No Workroom caller, and this MCP process runs in another repository (the test runner's): the primary is the base.
  expect(created).toMatchObject({baseSource: 'primary', base: {checkout: project, branch: 'main', commit: git(project, 'rev-parse', 'HEAD').slice(0, 12)}});
  expect('baseSource' in created.team).toBe(false);
  const team = created.team, [m1, m2] = team.members;
  expect([m1.state, m2.state]).toEqual(['working', 'working']);
  for (const member of [m1, m2]) {
    expect(existsSync(join(member.worktreePath, 'app.txt'))).toBe(true);
    expect(await tail(member.sessionId, /^CWD:/)).toBe(`CWD:${realpathSync(member.worktreePath)}`);
    expect(await tail(member.sessionId, /^BRIEF:/)).toBe('BRIEF:member');
  }
  expect(await tail(m1.sessionId, /^MODEL:/)).toBe('MODEL::');
  expect(await tail(m2.sessionId, /^MODEL:/)).toBe('MODEL:claude-opus-5-5:anthropic');

  // A Workroom a team member's AI opens over MCP is the team's, not the person's (M4 review, 2026-12-06): started from
  // inside m1's Workroom, its plain Hermes is never named plain, so a project's 「Hermes」 button never reopens it.
  const fromMember = await call('start_workroom_session', {portId: 'shop-project', agent: 'hermes', surface: 'internal', hermesVariant: 'default',
    requestId: 'mcp-hermes-from-member', foreground: false}, {[WORKROOM_SESSION_ENV]: m1.sessionId});
  expect(fromMember).toMatchObject({success: true, hermesVariant: 'default', reused: false});
  // The launcher's sessions-only question is answered from the session lists alone, without the provider CLI's items.
  const memberView = await fetch(`${baseUrl}${HERMES_VARIANTS_PATH}`, {method: 'POST', headers: {'Content-Type': 'application/json', Origin: 'http://tauri.localhost'},
    body: JSON.stringify({sessionsOnly: true})}).then(r => r.json()) as any;
  expect(memberView).toEqual({sessions: [{sessionId: m2.sessionId, variant: 'claude'}], plainSessions: []});
  expect(await call('close_workroom_session', {portId: 'shop-project', sessionId: fromMember.session.id, requestId: 'mcp-close-from-member', saveMemory: false}))
    .toMatchObject({success: true});
  // The same requestId replays the team instead of starting members again.
  const replay = await call('create_team', {portId: 'shop-project', requestId: 'team-e2e-0001', title: '결제 개선', goal: '결제 오류를 고친다',
    members: [{agent: 'codex', surface: 'internal', task: '서버 수정'}, {agent: 'hermes', surface: 'internal', hermesVariant: 'claude', task: '테스트 추가'}]});
  expect(replay).toMatchObject({replayed: true, team: {id: team.id}});

  expect((await call('send_workroom_instruction', {portId: 'shop-project', sessionId: m1.sessionId, requestId: 'team-e2e-commit', instruction: 'COMMIT'})).success).toBe(true);
  expect(await tail(m1.sessionId, /^COMMITTED$/)).toBe('COMMITTED');
  // Member 2's Workroom cannot report as member 1; member 1 reports for itself.
  await call('send_workroom_instruction', {portId: 'shop-project', sessionId: m2.sessionId, requestId: 'team-e2e-impersonate', instruction: `REPORT ${team.id} m2 m1`});
  expect(await tail(m2.sessionId, /^(REFUSED|REPORTED):/)).toContain('다른 팀원의 보고는 그 팀원 워크룸에서만');
  await call('send_workroom_instruction', {portId: 'shop-project', sessionId: m1.sessionId, requestId: 'team-e2e-report', instruction: `REPORT ${team.id} m1`});
  expect(await tail(m1.sessionId, /^(REFUSED|REPORTED):/)).toBe('REPORTED:m1');
  // The report landed before this wait: the cursor from create (settled 0) still sees it.
  const waited = await call('wait_team', {teamId: team.id, timeoutMs: 5_000, afterSettled: created.team.settled});
  expect(waited.timedOut).toBe(false);
  expect(waited.team.members[0]).toMatchObject({state: 'reported', report: {status: 'done'}, git: {commits: 1, files: 1, merged: false}});

  git(project, 'merge', '--no-ff', '-qm', 'merge team member 1', m1.branch);
  const closed = await call('close_team', {teamId: team.id});
  expect(closed.outcomes).toEqual([
    {memberId: 'm1', session: 'closed', worktree: 'removed', branch: 'deleted'},
    {memberId: 'm2', session: 'closed', worktree: 'removed', branch: 'deleted'},
  ]);
  expect(existsSync(join(project, 'team-work.txt'))).toBe(true);
  expect(git(project, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  expect(git(project, 'branch', '--list', 'team/*')).toBe('');
  const listed = await call('read_team', {portId: 'shop-project'});
  expect(listed.teams.map((item: any) => [item.id, item.state])).toEqual([[team.id, 'closed']]);

  // 「Hermes · Claude」/「Hermes · Codex」 (src/hermesVariants.ts) on the same running sidecar: this Mac's panels add one
  // enum to a local start, and the host turns it into the model and provider that CLI actually receives.
  // This Mac's own window: the local sidecar answers the app's exact origin (no relay, no capability header).
  const localHeaders = {'Content-Type': 'application/json', Origin: 'http://tauri.localhost'};
  const terminal = async (body: Record<string, unknown>) => {
    const response = await fetch(`${baseUrl}${AI_TERMINAL_PREFIX}`, {method: 'POST', headers: localHeaders, body: JSON.stringify(body)});
    return {status: response.status, body: await response.json() as any};
  };
  const variantStart = await terminal({operation: 'start', requestId: 'hermes-variant-e2e-1', targetId: 'shop-project', agent: 'hermes', cols: 100, rows: 28, hermesVariant: 'codex'});
  expect(variantStart.status).toBe(200);
  const variantSession = variantStart.body.session.id as string;
  expect(await tail(variantSession, /^MODEL:/)).toBe('MODEL:gpt-6.1-sol:openai-codex');
  // The session is read back as that variant through the local path — and nothing was added to the session summary.
  const view = await fetch(`${baseUrl}${HERMES_VARIANTS_PATH}`, {method: 'POST', headers: localHeaders, body: '{}'}).then(r => r.json()) as any;
  // Ended sessions retained by the host keep their exact tab labels too; the team's canonical Hermes preset is recognised.
  expect(view.sessions).toEqual([{sessionId: m2.sessionId, variant: 'claude'}, {sessionId: variantSession, variant: 'codex'}]);
  // No running session was started as plain 「Hermes」 yet: the team's Hermes ran its 「Hermes · Claude」.
  expect(view.plainSessions).toEqual([]);
  expect(view.items.map((item: any) => [item.variant, item.provider, item.model])).toEqual([['claude', 'anthropic', 'claude-opus-5-5'], ['codex', 'openai-codex', 'gpt-6.1-sol']]);
  expect(Object.keys(variantStart.body.session)).not.toContain('hermesVariant');
  // Natural MCP chooses the Hermes configuration explicitly. Matching reuse never borrows another provider's CLI.
  const unchosen=await call('start_workroom_session',{portId:'shop-project',agent:'hermes',surface:'internal',requestId:'mcp-hermes-no-choice',foreground:false});
  expect(unchosen).toMatchObject({performed:false,selectionRequired:true,stage:'variant'});
  const mcpCodexArgs={portId:'shop-project',agent:'hermes',surface:'internal',hermesVariant:'codex',requestId:'mcp-hermes-codex',foreground:false};
  const mcpCodex=await call('start_workroom_session',mcpCodexArgs);
  expect(mcpCodex).toMatchObject({success:true,hermesVariant:'codex',reused:false});
  expect(await tail(mcpCodex.session.id,/^MODEL:/)).toBe('MODEL:gpt-6.1-sol:openai-codex');
  const mcpReplay=await call('start_workroom_session',mcpCodexArgs);
  expect(mcpReplay.session.id).toBe(mcpCodex.session.id);
  const changed=await call('start_workroom_session',{...mcpCodexArgs,hermesVariant:'claude'});
  expect(changed.success).toBe(false);
  const mcpClaude=await call('start_workroom_session',{...mcpCodexArgs,requestId:'mcp-hermes-claude',hermesVariant:'claude',reuse:true});
  expect(mcpClaude).toMatchObject({success:true,hermesVariant:'claude',reused:false});
  expect(mcpClaude.session.id).not.toBe(mcpCodex.session.id);
  expect(await tail(mcpClaude.session.id,/^MODEL:/)).toBe('MODEL:claude-opus-5-5:anthropic');
  const reusedClaude=await call('start_workroom_session',{...mcpCodexArgs,requestId:'mcp-hermes-claude-reuse',hermesVariant:'claude',reuse:true});
  expect(reusedClaude).toMatchObject({success:true,hermesVariant:'claude',reused:true,session:{id:mcpClaude.session.id}});
  const mcpDefault=await call('start_workroom_session',{...mcpCodexArgs,requestId:'mcp-hermes-default',hermesVariant:'default',reuse:true});
  expect(mcpDefault).toMatchObject({success:true,hermesVariant:'default',reused:false});
  expect(await tail(mcpDefault.session.id,/^MODEL:/)).toBe('MODEL::');
  // This Mac's own view names MCP's plain Hermes plain — what a project's 「Hermes」 button reuses — and its variants not.
  const named = await fetch(`${baseUrl}${HERMES_VARIANTS_PATH}`, {method: 'POST', headers: localHeaders, body: '{}'}).then(r => r.json()) as any;
  expect(named.plainSessions).toEqual([mcpDefault.session.id]);
  for(const id of [mcpCodex.session.id,mcpClaude.session.id,mcpDefault.session.id]){
    expect(await call('close_workroom_session',{portId:'shop-project',sessionId:id,requestId:'mcp-close-'+id,saveMemory:false})).toMatchObject({success:true});
  }
  // The enum is this Mac's start option only: another AI, a restart and an unknown value are all refused.
  for (const body of [
    {operation: 'start', requestId: 'hermes-variant-e2e-2', targetId: 'shop-project', agent: 'codex', cols: 100, rows: 28, hermesVariant: 'codex'},
    {operation: 'start', requestId: 'hermes-variant-e2e-3', targetId: 'shop-project', agent: 'hermes', cols: 100, rows: 28, hermesVariant: 'gpt'},
    {operation: 'start', requestId: 'hermes-variant-e2e-4', targetId: 'shop-project', agent: 'hermes', cols: 100, rows: 28, resumeFrom: variantSession, hermesVariant: 'claude'},
  ]) {
    const refused = await terminal(body);
    expect(refused.status).toBe(400);
    expect(String(refused.body.error)).toMatch(/Hermes 실행 종류|다시 선택|다시 시작/);
  }
  await terminal({operation: 'close', requestId: 'hermes-variant-e2e-close', sessionId: variantSession});

  // A leader outside a Workroom whose MCP connection was started in a linked worktree of this repository: that worktree,
  // not the primary, is the base. Only the launch folder counts (X-AgentsToZ-Session-Cwd), never a Workroom hint.
  const leaderTree = join(project, 'worktrees', 'leader');
  git(project, 'worktree', 'add', '-q', '-b', 'leader', leaderTree);
  writeFileSync(join(leaderTree, 'plan.md'), 'plan\n'); git(leaderTree, 'add', '.'); git(leaderTree, 'commit', '-qm', 'plan');
  const createArgs = {portId: 'shop-project', requestId: 'team-e2e-connection', title: '연결 폴더', goal: '리더 워크트리에서 시작', members: [{agent: 'codex', surface: 'internal', task: '확인'}]};
  const direct = await fetch(`${baseUrl}/api/agentstoz-use/action`, {method: 'POST',
    headers: {'Content-Type': 'application/json', [CONTROL_PROFILE_HEADER]: readControlProfileAccess(data)!.token, ...managedMcpHeaders(randomUUID(), leaderTree, 'Fixture MCP')},
    body: JSON.stringify(agentsToZUseMcpActionForTool('agentstoz_use_create_team', createArgs, CONTROL_PROFILE_CONTROLLER))}).then(r => r.json()) as any;
  expect(direct).toMatchObject({success: true, baseSource: 'connection', base: {checkout: leaderTree, branch: 'leader'}, team: {baseCheckout: leaderTree, baseBranch: 'leader', baseCommit: git(leaderTree, 'rev-parse', 'HEAD')}});
  expect(existsSync(join(direct.team.members[0].worktreePath, 'plan.md'))).toBe(true);
  expect(await call('close_team', {teamId: direct.team.id})).toMatchObject({success: true});

  // A file the app writes whole, committed earlier and since rewritten by the app, does not refuse the team; the
  // answer says not to commit it. Beside a person's change it is named in the refusal, top-level in the MCP JSON.
  const skill = '.claude/skills/project-memory/SKILL.md';
  mkdirSync(join(project, '.claude', 'skills', 'project-memory'), {recursive: true});
  writeFileSync(join(project, skill), 'older generated skill\n'); git(project, 'add', skill); git(project, 'commit', '-qm', 'generated skill');
  writeFileSync(join(project, skill), generatedProjectAdapterFiles(project).get(skill)!);
  writeFileSync(join(project, 'app.txt'), 'a person\'s edit\n');
  const dirty = await call('create_team', {...createArgs, requestId: 'team-e2e-app-dirty'});
  expect(dirty).toMatchObject({success: false, code: 'WORKROOM_TEAM_SOURCE_DIRTY', changedPaths: ['app.txt'], appGeneratedNotCounted: [skill]});
  git(project, 'checkout', '--', 'app.txt');
  const exempt = await call('create_team', {...createArgs, requestId: 'team-e2e-app-only'});
  expect(exempt).toMatchObject({success: true, baseSource: 'primary', appGeneratedChanges: {paths: [skill]}});
  expect(exempt.appGeneratedChanges.note).toContain('커밋하지 말고');
  expect(await call('close_team', {teamId: exempt.team.id})).toMatchObject({success: true});
}, 180_000);
