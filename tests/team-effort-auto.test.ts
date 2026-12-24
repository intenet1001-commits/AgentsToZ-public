import {expect, test} from 'bun:test';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseWorkroomTeamRequest, WorkroomTeamService, WorkroomTeamStore, type WorkroomTeamHost, type WorkroomTeamRequest} from '../src/workroomTeam';
import {runTeamMemberOperation} from '../src/workroomTeamMemberOperation';
import {phaseEffortTier} from '../src/effortPhasePolicy';
import {teamMemberSetting, teamPhaseLevel} from '../src/teamMemberEffort';
import {teamAutoModel} from '../src/teamMemberAutoModel';
import {WorkroomEffortChoiceError, type WorkroomEffortChoiceView} from '../src/workroomEffortChoice';
import {AGENTSTOZ_USE_MCP_TOOLS, agentsToZUseMcpActionForTool} from '../agentstoz-use-mcp-server';

// Fakes only: no Git, PTY, CLI, catalog of this Mac, app or network.
function fakeHost(overrides: Partial<WorkroomTeamHost> = {}) {
  const started: any[] = [];
  const sessions = new Map<string, 'running' | 'exited'>();
  const host: WorkroomTeamHost = {
    resolveProject: async portId => ({projectId: portId, projectName: 'Demo', canonicalPath: '/repo'}),
    primary: async () => ({path: '/repo', base: '/repo', head: 'a'.repeat(40), branch: 'main', trackedChanges: [], untracked: 0}),
    addWorktree: async () => {},
    worktreeTargetId: (_projectId, path) => `rwt_${path.split('/').pop()}`,
    start: async input => { started.push(input); const sessionId = `s-${started.length}`; sessions.set(sessionId, 'running'); return {sessionId}; },
    session: sessionId => ({state: sessions.get(sessionId) ?? 'missing', lastOutputAt: null}),
    close: async sessionId => { sessions.set(sessionId, 'exited'); },
    branchGit: async () => ({commits: 0, files: 0, insertions: 0, deletions: 0, merged: false}),
    removeWorktree: async () => 'removed',
    deleteMergedBranch: async () => 'deleted',
    attachable: async () => null,
    instruct: async () => 'written',
    sessionForTarget: async () => null,
    ...overrides,
  };
  return {host, started, sessions};
}
const create = (members: unknown[], requestId = 'req-effort-0001') =>
  parseWorkroomTeamRequest({op: 'create', portId: 'port-1', requestId, title: '에포트 자동', goal: '팀원 모델과 에포트를 자동으로', members}) as Extract<WorkroomTeamRequest, {op: 'create'}>;
const leader = {sessionId: 'leader-1', agent: 'claude' as const};
const HIGH_TASK = '동시성 경합 조건과 보안 권한 분리를 설계하고 구현하세요';
const PLAIN_TASK = '설정 화면의 버튼 배치를 정리하고 테스트를 추가하세요';

type View = Pick<WorkroomEffortChoiceView, 'supported' | 'choices' | 'binding'> & Partial<WorkroomEffortChoiceView>;
function fakeEffort(view: View, apply: (input: any) => any) {
  const calls: any[] = [], reads: any[] = [];
  return {calls, reads, control: {
    effortChoice: async (sessionId: string, targetId: string) => { reads.push({sessionId, targetId}); return {sessionId, agent: 'claude', inputRevision: 0, ...view} as WorkroomEffortChoiceView; },
    chooseEffort: async (input: any) => { calls.push(input); return apply(input); },
  }};
}

test('the phase rule is shared: task words first, then the phase, never above high', () => {
  expect(phaseEffortTier(PLAIN_TASK, 'planning')).toBe('high');
  expect(phaseEffortTier(PLAIN_TASK, 'implementation')).toBe('medium');
  expect(phaseEffortTier(PLAIN_TASK, 'verification')).toBe('medium');
  expect(phaseEffortTier(PLAIN_TASK, 'handoff')).toBe('low');
  expect(phaseEffortTier(HIGH_TASK, 'handoff')).toBe('high');
  expect(teamPhaseLevel(PLAIN_TASK, 'planning', ['low', 'medium'])).toBeNull();
  expect(teamPhaseLevel(PLAIN_TASK, 'planning', ['low', 'medium', 'high', 'xhigh'])).toBe('high');
});

test('create_team takes model auto for a fresh Workroom member and effort auto as the default; nothing else', () => {
  const [claude, hermes, effortAuto] = create([
    {agent: 'claude', task: 'x', model: 'auto', surface: 'internal'},
    {agent: 'hermes', task: 'x', model: 'auto', provider: 'anthropic'},
    {agent: 'codex', task: 'x', effort: 'auto'},
  ]).members;
  expect(claude).toMatchObject({agent: 'claude', model: 'auto'});
  expect(hermes).toMatchObject({model: 'auto', provider: 'anthropic'});
  // effort auto is canonical absence: the same request fingerprints the same as before.
  expect(effortAuto).not.toHaveProperty('effort');
  expect(create([{agent: 'hermes', task: 'x', hermesVariant: 'default', model: 'auto'}]).members[0]).toMatchObject({model: 'auto'});
  expect(() => create([{agent: 'claude', task: 'x', model: 'auto', surface: 'orca-floating'}])).toThrow('모델 자동');
  expect(() => create([{agent: 'codex', task: 'x', model: 'auto', provider: 'openai'}])).toThrow('provider');
  expect(() => create([{agent: 'hermes', task: 'x', model: 'auto', provider: 'openrouter'}])).toThrow('provider');
  expect(() => create([{agent: 'claude', task: 'x', model: 'auto', sessionId: 'open-session-1'}])).toThrow('열린 세션');
  expect(() => create([{agent: 'agy', task: 'x', model: 'auto', effort: 'high'}])).toThrow('확인된 에포트');
  expect(() => create([{agent: 'claude', task: 'x', model: 'auto', remote: {deviceId: '11111111-2222-4333-8444-555555555555', endpointId: '11111111-2222-4333-8444-555555555556', projectId: 'p'}}])).toThrow();
});

test('MCP: model auto rides a Hermes variant in its provider, effort takes auto, team_member takes phase', () => {
  const action = agentsToZUseMcpActionForTool('agentstoz_use_create_team', {portId: 'port-1', requestId: 'req-effort-0001', title: 't', goal: 'g',
    members: [{agent: 'hermes', hermesVariant: 'codex', model: 'auto', surface: 'internal', task: 'x'}, {agent: 'claude', effort: 'auto', surface: 'internal', task: 'y'}]}, 'port-1') as any;
  expect(action.team.members[0]).toEqual({agent: 'hermes', model: 'auto', provider: 'openai-codex', surface: 'internal', task: 'x'});
  expect(() => parseWorkroomTeamRequest(action.team)).not.toThrow();
  expect(() => agentsToZUseMcpActionForTool('agentstoz_use_create_team', {portId: 'port-1', requestId: 'req-effort-0001', title: 't', goal: 'g',
    members: [{agent: 'hermes', hermesVariant: 'codex', model: 'gpt-6.1-sol', surface: 'internal', task: 'x'}]}, 'port-1')).toThrow('hermesVariant');
  const member = AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === 'agentstoz_use_team_member')!.inputSchema as any;
  expect(member.properties.operation.enum).toContain('phase');
  expect(member.properties.phase.enum).toEqual(['planning', 'implementation', 'verification', 'handoff']);
  const createSchema = AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === 'agentstoz_use_create_team')!.inputSchema as any;
  expect(createSchema.properties.members.items.properties.effort.enum).toContain('auto');
  const phase = agentsToZUseMcpActionForTool('agentstoz_use_team_member', {teamId: 'team_0123456789ab', memberId: 'm1', operation: 'phase', phase: 'verification', requestId: 'phase-req-01'}, 'port-1') as any;
  expect(parseWorkroomTeamRequest(phase.team)).toEqual({op: 'member', teamId: 'team_0123456789ab', memberId: 'm1', operation: 'phase', phase: 'verification', requestId: 'phase-req-01'});
  expect(() => parseWorkroomTeamRequest({...phase.team, phase: 'review'})).toThrow('phase');
  expect(() => parseWorkroomTeamRequest({...phase.team, level: 'high'})).toThrow('알 수 없는 필드');
});

test('a model-auto member starts on the catalog pick with effort auto from its task; read_team says the source and timing', async () => {
  const asked: any[] = [];
  const {host, started} = fakeHost({autoModel: input => (asked.push(input), input.agent === 'claude' ? {model: input.tier === 'high' ? 'claude-opus-5-5' : 'claude-sonnet-5-5', why: `claude-family-${input.tier}`} : {why: 'agy-keeps-own-model'})});
  const svc = new WorkroomTeamService(host, new WorkroomTeamStore(null));
  const {team} = await svc.create(create([
    {agent: 'claude', task: HIGH_TASK, model: 'auto'},
    {agent: 'agy', task: PLAIN_TASK, model: 'auto'},
    {agent: 'codex', task: PLAIN_TASK},
    {agent: 'claude', task: PLAIN_TASK, model: 'claude-sonnet-5-5', effort: 'low'},
  ]), leader);
  expect(asked.map(input => [input.agent, input.tier])).toEqual([['claude', 'high'], ['agy', 'medium']]);
  expect(asked[0].cwd).toContain('/repo/worktrees/team-');
  expect(started[0]).toMatchObject({agent: 'claude', model: {model: 'claude-opus-5-5'}, effort: {requestText: HIGH_TASK}});
  // agy keeps its own model: no model flag, and never the word 'auto'.
  expect(started[1].model).toBeUndefined();
  expect(started[2].model).toBeUndefined();
  expect(started[3]).toMatchObject({model: {model: 'claude-sonnet-5-5'}, effort: {pinned: 'low'}});
  const [m1, m2, m3, m4] = team.members;
  expect(m1!.model).toBe('claude-opus-5-5');
  expect(m1!.setting).toEqual({model: 'claude-opus-5-5', modelFrom: 'team-record', modelSource: 'auto', effortSource: 'auto', appliesFrom: 'start',
    autoModel: {tier: 'high', outcome: 'chosen', why: 'claude-family-high'}});
  expect(m2!.setting).toMatchObject({modelSource: 'auto', autoModel: {outcome: 'cli-default', why: 'agy-keeps-own-model'}, effortSource: 'auto'});
  expect(m3!.setting).toEqual({modelSource: 'cli-default', effortSource: 'auto', appliesFrom: 'start'});
  expect(m4!.setting).toMatchObject({model: 'claude-sonnet-5-5', modelSource: 'user', effort: 'low', effortFrom: 'team-record', effortSource: 'user'});
  expect(m1).not.toHaveProperty('effortSetting');
  // A host without the catalog pick: the member starts on its CLI's own model and says so.
  const bare = fakeHost();
  const again = await new WorkroomTeamService(bare.host, new WorkroomTeamStore(null)).create(create([{agent: 'codex', task: PLAIN_TASK, model: 'auto'}], 'req-effort-0002'), leader);
  expect(bare.started[0].model).toBeUndefined();
  expect(again.team.members[0]!.setting).toMatchObject({modelSource: 'auto', autoModel: {outcome: 'cli-default', why: 'host-unsupported'}});
});

test('read_team shows what the member CLI shows now, bounded; the polled panel view does not read it', async () => {
  const reads: string[] = [];
  const {host} = fakeHost({memberEffort: async sessionId => (reads.push(sessionId), {model: 'Opus 5.5', modelFrom: 'screen', effort: 'high', effortFrom: 'screen'})});
  const svc = new WorkroomTeamService(host, new WorkroomTeamStore(null));
  const {team} = await svc.create(create([{agent: 'claude', task: PLAIN_TASK}]), leader);
  expect(team.members[0]!.setting).toEqual({model: 'Opus 5.5', modelFrom: 'screen', modelSource: 'cli-default', effort: 'high', effortFrom: 'screen', effortSource: 'auto', appliesFrom: 'start'});
  const count = reads.length;
  const panel = await svc.view(svc.store.get(team.id)!, {git: false});
  expect(reads.length).toBe(count);
  expect(panel.members[0]!.setting).toEqual({modelSource: 'cli-default', effortSource: 'auto', appliesFrom: 'start'});
  // A failing or slow read is the team record, never an error.
  const slow = fakeHost({memberEffort: () => new Promise(() => {})});
  const slowSvc = new WorkroomTeamService(slow.host, new WorkroomTeamStore(null));
  const t0 = Date.now();
  const slowTeam = (await slowSvc.create(create([{agent: 'codex', task: PLAIN_TASK}], 'req-effort-0003'), leader)).team;
  expect(Date.now() - t0).toBeLessThan(5_000);
  expect(slowTeam.members[0]!.setting).toEqual({modelSource: 'cli-default', effortSource: 'auto', appliesFrom: 'start'});
});

async function phaseTeam(members: unknown[], extra: Partial<WorkroomTeamHost> = {}) {
  const fake = fakeHost(extra);
  const svc = new WorkroomTeamService(fake.host, new WorkroomTeamStore(null));
  const {team} = await svc.create(create(members), leader);
  return {...fake, svc, team};
}
const phaseOp = (teamId: string, phase: string, requestId: string, memberId = 'm1') =>
  parseWorkroomTeamRequest({op: 'member', teamId, memberId, operation: 'phase', phase, requestId}) as Extract<WorkroomTeamRequest, {op: 'member'}>;

test('a leader phase boundary moves a member effort through the verified Workroom control, with a receipt and its source', async () => {
  const {svc, team} = await phaseTeam([{agent: 'claude', task: PLAIN_TASK}]);
  const effort = fakeEffort({supported: true, choices: ['low', 'medium', 'high', 'xhigh', 'max'], current: 'medium', currentFrom: 'screen', model: 'Sonnet 5.5', binding: 'bind-1'},
    input => ({outcome: 'applied', requested: input.level, readback: input.level, readbackFrom: 'screen',
      transition: {id: input.requestId, model: 'Sonnet 5.5', previousEffort: 'medium', effort: input.level, appliesFrom: 'next-request', verification: 'cli-screen'}, view: {}}));
  const op = {service: svc, external: {} as any, readWorkroom: async () => ({text: '', nextCursor: 0}), effort: effort.control, now: () => Date.parse('2026-12-20T00:00:00Z')};
  const answer = await runTeamMemberOperation(op, phaseOp(team.id, 'planning', 'phase-req-01'), leader) as any;
  expect(effort.calls).toEqual([{sessionId: 's-1', targetId: team.members[0]!.targetId, level: 'high', binding: 'bind-1', requestId: `team-phase:${team.id}:m1:phase-req-01`,
    // Waits, bounded, for the member's turn to end on its screen (live 2.1.353: a boundary right after a report met its Stop hooks).
    readyWaitMs: 25_000}]);
  // Never a model, provider or account change: no selection rides the choice.
  expect(effort.calls[0]).not.toHaveProperty('selection');
  expect(answer).toMatchObject({outcome: 'applied', performed: true, success: true, effect: 'set-member-effort',
    receipt: {requestId: 'phase-req-01', phase: 'planning', outcome: 'applied', requested: 'high', effort: 'high', previousEffort: 'medium', model: 'Sonnet 5.5', appliesFrom: 'next-request', verification: 'cli-screen'},
    setting: {effort: 'high', effortSource: 'leader', appliesFrom: 'next-request', phase: 'planning'}});
  // The same requestId answers its first receipt again; nothing is typed twice.
  const replay = await runTeamMemberOperation(op, phaseOp(team.id, 'planning', 'phase-req-01'), leader) as any;
  expect(replay).toMatchObject({replayed: true, outcome: 'applied'});
  expect(effort.calls).toHaveLength(1);
  await expect(runTeamMemberOperation(op, phaseOp(team.id, 'handoff', 'phase-req-01'), leader)).rejects.toThrow('requestId');
  // read_team keeps the leader as the source and the next request as the timing.
  const read = await svc.read({op: 'read', teamId: team.id}, leader);
  expect(read.team!.members[0]!.setting).toMatchObject({effort: 'high', effortSource: 'leader', appliesFrom: 'next-request', phase: 'planning', lastSwitch: {outcome: 'applied'}});
  // handoff: the plain task asks low.
  const handoff = await runTeamMemberOperation(op, phaseOp(team.id, 'handoff', 'phase-req-02'), leader) as any;
  expect(effort.calls[1].level).toBe('low');
  expect(handoff.setting).toMatchObject({effort: 'low', effortSource: 'leader', phase: 'handoff'});
});

test('a switch that cannot happen keeps the old setting and says so; mid-input and unknown outcomes are never retried', async () => {
  const {svc, team} = await phaseTeam([{agent: 'codex', task: PLAIN_TASK}, {agent: 'claude', task: PLAIN_TASK, effort: 'high'}]);
  let error: Error = new WorkroomEffortChoiceError('NOT_READY', 'CLI가 응답 중이거나 입력칸·선택 화면이 사용 중입니다. 아무 키도 입력하지 않았습니다.');
  const effort = fakeEffort({supported: true, choices: ['low', 'medium', 'high'], current: 'medium', binding: 'bind-2'}, () => { throw error; });
  const op = {service: svc, external: {} as any, readWorkroom: async () => ({text: '', nextCursor: 0}), effort: effort.control};
  const busy = await runTeamMemberOperation(op, phaseOp(team.id, 'planning', 'phase-req-11'), leader) as any;
  expect(busy).toMatchObject({outcome: 'refused', performed: false, success: false, receipt: {code: 'NOT_READY', previousEffort: 'medium', requested: 'high'}});
  expect(busy.receipt.note).toContain('그대로');
  expect(busy.setting).toMatchObject({effortSource: 'auto', appliesFrom: 'start'});
  expect(busy.setting).not.toHaveProperty('phase');
  error = new WorkroomEffortChoiceError('OUTCOME_UNKNOWN', '에포트 변경 키를 입력했지만 결과를 확인하지 못했습니다.', true, 'x');
  const unknown = await runTeamMemberOperation(op, phaseOp(team.id, 'planning', 'phase-req-12'), leader) as any;
  expect(unknown).toMatchObject({outcome: 'unknown', performed: null, success: false, receipt: {code: 'OUTCOME_UNKNOWN'}});
  expect(unknown.receipt.note).toContain('다시 보내지 않습니다');
  expect(effort.calls).toHaveLength(2);
  // A level the person pinned is theirs: refused before any read or key.
  const reads = effort.reads.length;
  const pinned = await runTeamMemberOperation(op, phaseOp(team.id, 'handoff', 'phase-req-13', 'm2'), leader) as any;
  expect(pinned).toMatchObject({outcome: 'refused', receipt: {code: 'USER_PINNED'}, setting: {effort: 'high', effortSource: 'user'}});
  expect(effort.reads.length).toBe(reads);
  expect(effort.calls).toHaveLength(2);
  // Not offered by this CLI/model, or not supported by this session: unchanged, with the control's own reason.
  const narrow = fakeEffort({supported: true, choices: ['low', 'medium'], current: 'medium', binding: 'b'}, () => { throw Error('must not be called'); });
  expect(await runTeamMemberOperation({...op, effort: narrow.control}, phaseOp(team.id, 'planning', 'phase-req-14'), leader)).toMatchObject({outcome: 'refused', receipt: {code: 'LEVEL_UNOFFERED'}});
  const unsupported = fakeEffort({supported: false, unsupportedReason: 'env-override', unsupportedText: 'CLAUDE_CODE_EFFORT_LEVEL 환경 변수가 세션 변경보다 우선합니다.', choices: [], binding: 'b'}, () => { throw Error('must not be called'); });
  expect(await runTeamMemberOperation({...op, effort: unsupported.control}, phaseOp(team.id, 'planning', 'phase-req-15'), leader)).toMatchObject({outcome: 'refused', receipt: {code: 'UNSUPPORTED:env-override'}});
  expect(narrow.calls.length + unsupported.calls.length).toBe(0);
  // No control on this host: refused, nothing changes.
  expect(await runTeamMemberOperation({...op, effort: undefined}, phaseOp(team.id, 'planning', 'phase-req-16'), leader)).toMatchObject({outcome: 'refused', receipt: {code: 'HOST_UNSUPPORTED'}});
  // Another member of the team cannot move a member's effort; only its leader (or an outside MCP client) can.
  await expect(runTeamMemberOperation(op, phaseOp(team.id, 'planning', 'phase-req-17'), {sessionId: team.members[1]!.sessionId!, agent: 'claude'})).rejects.toThrow('리더');
});

test('a member that exited or runs outside the Workroom is refused unchanged', async () => {
  const {svc, team, sessions} = await phaseTeam([{agent: 'claude', task: PLAIN_TASK}]);
  const effort = fakeEffort({supported: true, choices: ['low', 'medium', 'high'], current: 'medium', binding: 'b'}, () => { throw Error('must not be called'); });
  const op = {service: svc, external: {} as any, readWorkroom: async () => ({text: '', nextCursor: 0}), effort: effort.control};
  sessions.set('s-1', 'exited');
  expect(await runTeamMemberOperation(op, phaseOp(team.id, 'planning', 'phase-req-21'), leader)).toMatchObject({outcome: 'refused', receipt: {code: 'NOT_RUNNING'}});
  const member = svc.store.get(team.id)!.members[0]!;
  member.surface = 'cmux'; member.execution = {kind: 'external', surface: 'cmux', handle: 'h', owned: true} as any;
  expect(await runTeamMemberOperation(op, phaseOp(team.id, 'planning', 'phase-req-22'), leader)).toMatchObject({outcome: 'refused', receipt: {code: 'SURFACE_UNSUPPORTED'}});
  expect(effort.calls).toHaveLength(0);
});

test('the installed-catalog pick stays in the CLI family, provider and account', () => {
  const home = mkdtempSync(join(tmpdir(), 'atz-team-auto-'));
  try {
    // Claude: Sonnet/Opus of the newest generation the installed-CLI list names.
    expect(teamAutoModel({agent: 'claude', task: '', tier: 'high', cwd: '/w'}, {env: {}})).toEqual({model: 'claude-opus-5-5', why: 'claude-family-high'});
    expect(teamAutoModel({agent: 'claude', task: '', tier: 'medium', cwd: '/w'}, {env: {}}).model).toBe('claude-sonnet-5-5');
    expect(teamAutoModel({agent: 'claude', task: '', tier: 'low', cwd: '/w'}, {env: {}}).model).toBe('claude-sonnet-5-5');
    // Codex: the configured model's Sol/Astra pair from its own catalog, proven again for the launch.
    const level = (effort: string) => ({effort});
    const catalog = JSON.stringify({models: [
      {slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh'].map(level)},
      {slug: 'gpt-6.2-astra', display_name: 'GPT-6.2-Astra', visibility: 'list', supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh'].map(level)},
    ]});
    const proofs: any[] = [];
    const codexProof = (input: any) => (proofs.push(input), {ok: true as const, model: input.launchModel ?? 'gpt-6.2-sol', allowed: ['low', 'medium', 'high', 'xhigh'] as any});
    const codex = (tier: 'low' | 'medium' | 'high', extra: object = {}) => teamAutoModel({agent: 'codex', task: '', tier, cwd: '/w', ...extra}, {env: {HOME: home}, codexProof, codexCatalog: () => catalog});
    expect(codex('high')).toEqual({model: 'gpt-6.2-astra', why: 'codex-catalog-pair'});
    expect(proofs.map(proof => proof.launchModel ?? null)).toEqual([null, 'gpt-6.2-astra']);
    expect(proofs[0].requireSingleModel).toBe(true);
    expect(codex('medium')).toEqual({why: 'configured-model-fits'});
    expect(codex('low')).toEqual({why: 'configured-model-fits'});
    expect(codex('high', {accountId: 'acct_3f2a9c1e-6b47-4d58-9a0e-7c15d2b8e410'})).toEqual({why: 'account-catalog-unread'});
    expect(teamAutoModel({agent: 'codex', task: '', tier: 'high', cwd: '/w'}, {env: {}, codexProof: () => ({ok: false, why: 'model'}), codexCatalog: () => catalog})).toEqual({why: 'configured-model-unproven'});
    expect(teamAutoModel({agent: 'codex', task: '', tier: 'high', cwd: '/w'}, {env: {}, codexProof, codexCatalog: () => null})).toEqual({why: 'codex-catalog-no-entry'});
    // Hermes: a sibling within the configured (or asked) provider, from Hermes' own fresh catalog.
    const now = Date.parse('2026-12-20T00:00:00Z');
    writeFileSync(join(home, 'provider_models_cache.json'), JSON.stringify({anthropic: {at: now / 1000 - 60, fp: '0123456789abcdef', models: ['claude-sonnet-5-5', 'claude-opus-5-5']}}));
    const env = {HERMES_HOME: home};
    const configured = () => ({model: 'claude-sonnet-5-5', provider: 'anthropic'});
    expect(teamAutoModel({agent: 'hermes', task: '', tier: 'high', cwd: '/w'}, {env, hermesConfigured: configured, now: () => now})).toEqual({model: 'claude-opus-5-5', provider: 'anthropic', why: 'hermes-catalog-sibling'});
    expect(teamAutoModel({agent: 'hermes', task: '', tier: 'medium', cwd: '/w'}, {env, hermesConfigured: configured, now: () => now})).toEqual({why: 'hermes-configured-fits'});
    // An asked provider other than the configured one: that variant's preset, carried with its provider.
    expect(teamAutoModel({agent: 'hermes', task: '', tier: 'medium', cwd: '/w', provider: 'openai-codex'}, {env, hermesConfigured: configured, now: () => now})).toEqual({model: 'gpt-6.1-sol', provider: 'openai-codex', why: 'hermes-variant-preset'});
    expect(teamAutoModel({agent: 'hermes', task: '', tier: 'high', cwd: '/w'}, {env, hermesConfigured: () => null, now: () => now})).toEqual({why: 'hermes-config-unread'});
    // Antigravity keeps its own model (its effort rides --effort).
    expect(teamAutoModel({agent: 'agy', task: '', tier: 'high', cwd: '/w'}, {env: {}})).toEqual({why: 'agy-keeps-own-model'});
  } finally { rmSync(home, {recursive: true, force: true}); }
});

test('a ledger row from before effort settings reads with derived sources', () => {
  expect(teamMemberSetting({model: 'gpt-6.1-sol'})).toEqual({model: 'gpt-6.1-sol', modelFrom: 'team-record', modelSource: 'user', effortSource: 'auto', appliesFrom: 'start'});
  expect(teamMemberSetting({attached: true})).toEqual({modelSource: 'own-session', effortSource: 'own-session', appliesFrom: 'start'});
});
