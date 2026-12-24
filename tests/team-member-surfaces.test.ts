import {expect, test} from 'bun:test';
import {
  isTeamAppSurface, parseTeamMemberSelection, teamLaunchDefaults, teamLaunchManagement, teamLaunchSupport, teamLaunchSurfacesFor, teamLaunchText,
  teamNeedsManualSend, teamSelectionBlock, teamTaskDelivery, TEAM_LAUNCH_SURFACES, TEAM_UNOFFERED_SURFACES,
} from '../src/teamLaunchOptions';
import {blankTeamRow, teamRowAgentPatch, teamRowMember} from '../src/WorkroomTeamBuilder';
import {createTeamRuntimeBridge} from '../src/teamRuntimeBridge';
import {openInHerdrApp, type HerdrAppCliResult} from '../src/herdrAppLaunch';
import {paseoDesktopInstalled} from '../src/livePaseoDesktop';
import {teamEffortDefaultLabel, teamExternalAutoEffort, teamExternalAutoEffortApplies} from '../src/teamEffortCatalog';
import {readFileSync} from 'node:fs';
import {AGENTSTOZ_USE_MCP_TOOLS, agentsToZUseMcpActionForTool} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {prepareMcpAgentLaunch} from '../src/agentstozMcpAgentChoice';
import {createTeamExternalHostRuntime, type TeamExternalAppLaunchPlan, type TeamExternalHostOptions, type TeamExternalManualLaunchResult} from '../src/teamExternalHost';
import type {TeamExternalJournalRecord, TeamExternalLaunchInput} from '../src/teamExternalRuntime';

// 팀원 실행 위치 — the project page's 「다른 앱·새 대화 열기」 and terminal choices per member (2026-12-01).
const NEW = ['herdr', 'herdr-app', 'paseo-app'] as const;
const parse = (raw: unknown) => parseTeamMemberSelection(raw, 0);

test('the member-surface model: Herdr, the Herdr app and Paseo join; Buzz is named and refused; the Workroom stays the default', () => {
  for (const surface of NEW) expect(TEAM_LAUNCH_SURFACES).toContain(surface);
  expect(teamLaunchSurfacesFor(false)).toEqual(expect.arrayContaining([...NEW]));
  // The Herdr launchers and Paseo are macOS-only on the project page too.
  for (const surface of NEW) expect(teamLaunchSurfacesFor(true)).not.toContain(surface);
  expect(isTeamAppSurface('app') && isTeamAppSurface('herdr-app') && isTeamAppSurface('paseo-app')).toBe(true);
  expect(isTeamAppSurface('herdr')).toBe(false);
  // A new row is a Workroom with bypass off.
  expect(blankTeamRow(0, 'codex')).toMatchObject({surface: 'internal', bypass: false});
  // Old callers: no surface is the Workroom; the legacy desktop app still parses unchanged.
  expect(parse({agent: 'codex', task: 'x'})).toEqual({agent: 'codex', task: 'x'});
  expect(parse({agent: 'codex', surface: 'app'})).toEqual({agent: 'codex', surface: 'app'});
  expect(() => parse({agent: 'claude', surface: 'buzz'})).toThrow(TEAM_UNOFFERED_SURFACES.buzz);
  expect(() => parse({agent: 'claude', surface: 'buzz-channel'})).toThrow('실행 위치는');
});

test('each new surface takes only what its launcher takes: bypass opt-in (never Hermes or Paseo), no model, effort, account or options', () => {
  for (const surface of NEW) for (const agent of ['claude', 'codex', 'hermes', 'agy'] as const) {
    const support = teamLaunchSupport(surface, agent);
    expect(support).toMatchObject({model: false, provider: false, effort: false, account: false, bg: false, tmux: false, reuse: false, appModes: []});
    expect(support.bypass).toBe(surface !== 'paseo-app' && agent !== 'hermes');
    expect(teamLaunchDefaults(surface, agent)).toEqual({});
    expect(parse({agent, surface})).toEqual({agent, surface});
    for (const extra of [{model: 'x'}, {effort: 'high'}, {accountId: 'host-default'}, {launchOptions: {reuse: 'new'}}, {launchOptions: {tmuxMode: true}}, {launchOptions: {appMode: 'new'}}, {computerUseApprovals: true}])
      expect(() => parse({agent, surface, ...extra})).toThrow();
  }
  expect(parse({agent: 'claude', surface: 'herdr', bypassPermissions: true})).toEqual({agent: 'claude', surface: 'herdr', bypassPermissions: true});
  expect(parse({agent: 'codex', surface: 'herdr-app', bypassPermissions: false})).toEqual({agent: 'codex', surface: 'herdr-app'});
  expect(() => parse({agent: 'hermes', surface: 'herdr', bypassPermissions: true})).toThrow('권한 우회를 받지 않습니다');
  expect(() => parse({agent: 'claude', surface: 'paseo-app', bypassPermissions: true})).toThrow('권한 우회를 받지 않습니다');
  // 「에포트 자동」 never rides these starts (the CLI starts bare, or Paseo chooses).
  for (const surface of NEW) {
    expect(teamExternalAutoEffortApplies('claude', surface)).toBe(false);
    expect(teamExternalAutoEffort({agent: 'claude', surface, level: 'high'})).toBeNull();
  }
});

test('who carries the brief: only the team, the start itself, or a person — prefill and app opening read 「직접 보내기 필요」', () => {
  const cases: Array<[Parameters<typeof teamTaskDelivery>, ReturnType<typeof teamTaskDelivery>]> = [
    [['internal', 'codex'], 'host'], [['orca-worktree', 'claude'], 'host'], [['cmux', 'claude'], 'host'],
    [['iterm', 'codex'], 'launch'], [['terminal', 'claude', {bgMode: true}], 'launch'], [['herdr-app', 'claude'], 'launch'],
    [['app', 'codex'], 'prefill'], [['app', 'codex', {appMode: 'new'}], 'prefill'],
    [['app', 'codex', {appMode: 'reopen'}], 'paste'], [['app', 'claude'], 'paste'], [['app', 'agy'], 'paste'], [['app', 'hermes', {appMode: 'open'}], 'paste'],
    [['herdr', 'claude'], 'paste'], [['paseo-app', 'codex'], 'paste'],
  ];
  for (const [args, expected] of cases) {
    expect([args, teamTaskDelivery(...args)]).toEqual([args, expected]);
    expect(teamNeedsManualSend(...args)).toBe(expected === 'prefill' || expected === 'paste');
  }
  expect(teamLaunchManagement('herdr', 'claude')).toEqual({management: 'manual', reason: 'herdr-paste'});
  expect(teamLaunchManagement('herdr-app', 'codex')).toEqual({management: 'manual', reason: 'herdr-app-task'});
  expect(teamLaunchManagement('paseo-app', 'agy')).toEqual({management: 'manual', reason: 'paseo-open'});
  expect(teamLaunchText({agent: 'claude', surface: 'herdr'})).toContain('직접 보내기 필요');
  expect(teamLaunchText({agent: 'codex', surface: 'app'})).toContain('직접 보내기 필요');
  expect(teamLaunchText({agent: 'codex', surface: 'herdr-app'})).not.toContain('직접 보내기 필요');
  expect(teamLaunchText({agent: 'codex', surface: 'iterm'})).not.toContain('직접 보내기 필요');
  expect(teamLaunchText({agent: 'claude', surface: 'herdr', bypassPermissions: true})).toContain('권한 우회');
  // The builder's row → the selection block keeps the exact place, and bypass only when ticked.
  const member = teamRowMember({...blankTeamRow(0, 'claude'), surface: 'herdr-app'}, {variants: []}).member!;
  expect(member).toEqual({agent: 'claude', surface: 'herdr-app'});
  expect(teamSelectionBlock([member])).toContain('"surface":"herdr-app"');
});

test('MCP create_team: the surface enum is the same list, Buzz and unknown places are refused, old callers keep working', () => {
  const schema = AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === 'agentstoz_use_create_team')!.inputSchema as any;
  expect(schema.properties.members.items.properties.surface.enum).toEqual([...TEAM_LAUNCH_SURFACES]);
  const base = {portId: 'port-demo', requestId: 'team-request-surfaces', title: '팀', goal: '목표'};
  // The MCP side builds the action; the host parses it with the same strict parser (parseAgentsToZUseActionRequest).
  const create = (member: Record<string, unknown>) => (parseAgentsToZUseActionRequest(
    agentsToZUseMcpActionForTool('agentstoz_use_create_team', {...base, members: [{task: '작업', ...member}]}, 'controller-id')) as any).team.members[0];
  expect(create({agent: 'claude', surface: 'herdr-app', bypassPermissions: true})).toMatchObject({agent: 'claude', surface: 'herdr-app', bypassPermissions: true});
  expect(create({agent: 'codex', surface: 'paseo-app'})).toMatchObject({surface: 'paseo-app'});
  expect(create({agent: 'codex', surface: 'internal'}).surface ?? 'internal').toBe('internal');
  expect(create({agent: 'codex', surface: 'app'})).toMatchObject({surface: 'app'});
  expect(() => create({agent: 'claude', surface: 'buzz'})).toThrow('Buzz');
  expect(() => create({agent: 'claude', surface: 'herdr', model: 'claude-opus-5-5'})).toThrow();
  expect(() => create({agent: 'hermes', surface: 'herdr', hermesVariant: 'default', bypassPermissions: true})).toThrow('권한 우회');
});

// The host: one launch per member, the brief rides only where the launcher takes it, and nothing is resent.
const input = (extra: Partial<TeamExternalLaunchInput> = {}): TeamExternalLaunchInput => ({executionId: 'execution-one', hostInstanceId: 'host-one',
  teamId: 'team-one', memberId: 'm1', targetId: 'rwt-one', cwd: '/repo/member', generation: 1, agent: 'claude', surface: 'herdr-app',
  operationId: 'launch-one', requested: {}, title: 'Member', prompt: 'Implement this member task.', ...extra});
function host(answer: (plan: TeamExternalAppLaunchPlan) => TeamExternalManualLaunchResult | Promise<TeamExternalManualLaunchResult>, extra: Partial<TeamExternalHostOptions> = {}) {
  const records = new Map<string, TeamExternalJournalRecord>(), apps: TeamExternalAppLaunchPlan[] = [];
  const options: TeamExternalHostOptions = {
    journal: {read: async id => structuredClone(records.get(id) ?? null), compareAndSet: async (id, revision, next) => {
      if ((records.get(id)?.revision ?? null) !== revision) return false; records.set(id, structuredClone(next)); return true;}},
    currentHostInstanceId: () => 'host-one', isCurrent: () => true, platform: 'darwin',
    resolveAgentExecutable: agent => `/verified/${agent}`, resolveOrcaCli: () => null, runOrca: async () => {throw new Error('no Orca here');},
    appSurfaceAvailable: () => true,
    openCodeApp: async plan => {apps.push(structuredClone(plan)); return answer(plan);},
    openTerminal: async () => {throw new Error('no terminal for an app surface');}, ...extra,
  };
  const runtime = createTeamExternalHostRuntime(options);
  // The bridge the team service talks to, over the same journal: what the team status and close_team are told.
  const bridge = (surface: TeamExternalLaunchInput['surface'] = 'herdr-app') => createTeamRuntimeBridge({journal: options.journal, runtime, hostInstanceId: 'host-one',
    binding: () => ({targetId: 'rwt-one', cwd: '/repo/member', agent: 'claude', surface, generation: 1, active: true})});
  return {runtime, apps, bridge, records};
}
const start = (surface: 'herdr' | 'herdr-app' | 'paseo-app' = 'herdr-app') => ({teamId: 'team-one', memberId: 'm1', memberName: 'Member', agent: 'claude' as const, plan: {surface},
  cwd: '/repo/member', targetId: 'rwt-one', prompt: 'Implement this member task.', requestId: 'launch-one', effort: {requestText: 'task'}});

test('Herdr app carries the brief with its tab: delivered-unknown, awaiting a person, never 「written」 and never resent', async () => {
  const fake = host(plan => ({opened: true, surface: plan.scope.surface, taskApplied: 'sent'}));
  const first = await fake.runtime.launch(input({requested: {bypassPermissions: true}}));
  expect(fake.apps).toHaveLength(1);
  expect(fake.apps[0]).toMatchObject({agent: 'claude', task: 'Implement this member task.', scope: {surface: 'herdr-app', cwd: '/repo/member'}, requested: {bypassPermissions: true}});
  expect(first.state).toBe('awaiting-manual-join');
  expect(first.instruction.status).toBe('unknown');
  expect(first.applied.bypassPermissions).toEqual({mode: 'automatic', evidence: 'launch-argument'});
  // The same create request replays the record: the app is not opened (or the brief typed) a second time.
  const again = await fake.runtime.launch(input({requested: {bypassPermissions: true}}));
  expect(fake.apps).toHaveLength(1);
  expect(again.instruction.status).toBe('unknown');
});

test('Herdr TUI and Paseo open the member folder without a brief: 「직접 보내기 필요」 (manual-transfer-ready), never prefilled', async () => {
  for (const surface of ['herdr', 'paseo-app'] as const) {
    const fake = host(plan => ({opened: surface === 'herdr', surface: plan.scope.surface, taskApplied: false}));
    const receipt = await fake.runtime.launch(input({surface}));
    expect(fake.apps).toHaveLength(1);
    expect(fake.apps[0]!.task).toBeUndefined();
    expect(receipt.state).toBe('awaiting-manual-join');
    expect(receipt.instruction.status).toBe('manual-transfer-ready');
  }
});

test('a missing launcher or an unsupported request parks the member before anything opens; a failed open is unknown, not retried', async () => {
  const missing = host(plan => ({opened: true, surface: plan.scope.surface}), {appSurfaceAvailable: () => false});
  const parked = await missing.runtime.launch(input({surface: 'herdr'}));
  expect(missing.apps).toHaveLength(0);
  // No launcher: a failed start with its reason, not 「직접 보내기 필요」 for a window that was never opened.
  expect(parked.state).toBe('failed');
  expect(parked.reason).toBe('EXTERNAL_LAUNCHER_CAPABILITY_REQUIRED');
  expect(parked.instruction.status).toBe('not-sent');
  const effort = host(plan => ({opened: true, surface: plan.scope.surface}));
  const refused = await effort.runtime.launch(input({surface: 'herdr', requested: {effort: 'high'}}));
  expect(effort.apps).toHaveLength(0);
  expect(refused.reason).toBe('EXTERNAL_MANUAL_SETTINGS_REQUIRED');
  const windows = host(plan => ({opened: true, surface: plan.scope.surface}), {platform: 'win32'});
  await windows.runtime.launch(input({surface: 'paseo-app'}));
  expect(windows.apps).toHaveLength(0);
  const failing = host(() => {throw new Error('Herdr 앱에서 팀원을 열지 못했습니다.');});
  const unknown = await failing.runtime.launch(input());
  expect(unknown.state).toBe('unknown');
  // The Herdr app takes the brief with the start: a launch that threw may have handed it over, so it is never 「아직 전달 안 됨」.
  expect(unknown.instruction.status).toBe('unknown');
  expect(unknown.retainWorktree).toBe(true);
  await failing.runtime.launch(input());
  expect(failing.apps).toHaveLength(1);
});

test('a launcher that answers for another surface is refused as a substitution', async () => {
  const fake = host(() => ({opened: true, surface: 'app'}));
  const receipt = await fake.runtime.launch(input({surface: 'herdr-app'}));
  expect(receipt.state).toBe('unknown');
});

// Review fixes (2026-12-01): what a launch that did not go through is recorded as, and what the team is told.
test('a launcher that is sure nothing opened fails the member with its reason and leaves nothing to wait for at close', async () => {
  const fake = host(plan => ({opened: false, surface: plan.scope.surface, taskApplied: false, failed: 'not-opened', note: 'Herdr 앱이 설치되어 있지 않아 아무것도 열지 않았습니다.'}));
  const started = await fake.bridge().start(start());
  expect(started).toMatchObject({state: 'failed', delivery: 'not-sent', note: 'Herdr 앱이 설치되어 있지 않아 아무것도 열지 않았습니다.'});
  expect(started.ref.owned).toBe(false);
  expect(fake.records.get('team-one:m1')!.receipt.reason).toBe('EXTERNAL_LAUNCH_FAILED');
  expect(await fake.bridge().neverOpened!(started.ref)).toBe(true);
  // A missing launcher is the same answer, with a reason the bridge words itself, and the launcher is never called.
  const missing = host(plan => ({opened: true, surface: plan.scope.surface}), {appSurfaceAvailable: () => false});
  const parked = await missing.bridge('herdr').start(start('herdr'));
  expect(missing.apps).toHaveLength(0);
  expect(parked.state).toBe('failed');
  expect(parked.note).toContain('Herdr');
  expect(parked.note).toContain('아무것도 열지 않았습니다');
  expect(await missing.bridge('herdr').neverOpened!(parked.ref)).toBe(true);
  // A member whose window did open is never 「nothing to wait for」.
  const opened = host(plan => ({opened: true, surface: plan.scope.surface, taskApplied: false}));
  const joined = await opened.bridge('herdr').start(start('herdr'));
  expect(joined).toMatchObject({state: 'awaiting-manual-join', delivery: 'not-sent'});
  expect(joined.note).toBeUndefined();
  expect(await opened.bridge('herdr').neverOpened!(joined.ref)).toBe(false);
});

test('a Herdr app failure after the brief went out is an unknown delivery with the launcher\'s reason, never 「아직 전달 안 됨」', async () => {
  const fake = host(plan => ({opened: false, surface: plan.scope.surface, taskApplied: 'sent', failed: 'unknown', note: 'Herdr 앱에서 새 공간을 만들지 못했습니다'}));
  const started = await fake.bridge().start(start());
  expect(started).toMatchObject({state: 'unknown', delivery: 'unknown', note: 'Herdr 앱에서 새 공간을 만들지 못했습니다'});
  expect(await fake.bridge().neverOpened!(started.ref)).toBe(false);
  // A throw (no reason at all) is the same unknown delivery, with a line saying so; it is not opened a second time.
  const throwing = host(() => {throw new Error('boom');});
  const thrown = await throwing.bridge().start(start());
  expect(thrown).toMatchObject({state: 'unknown', delivery: 'unknown'});
  expect(thrown.note).toContain('확인하지 못했습니다');
  await throwing.bridge().start(start());
  expect(throwing.apps).toHaveLength(1);
  // A surface that carries no brief keeps 「not sent」 when its launcher is unsure.
  const tui = host(plan => ({opened: false, surface: plan.scope.surface, taskApplied: false, failed: 'unknown', note: 'Herdr에서 팀원을 열지 못했습니다.'}));
  expect(await tui.bridge('herdr').start(start('herdr'))).toMatchObject({state: 'unknown', delivery: 'not-sent'});
});

test('openInHerdrApp says whether the command that carries the brief had gone out when it failed', async () => {
  const ok = (value: unknown): HerdrAppCliResult => ({exitCode: 0, stdout: JSON.stringify(value), stderr: ''});
  const run = (made: HerdrAppCliResult) => openInHerdrApp({cli: async args => args[0] === 'ls' ? ok({spaces: []}) : made,
    launchApp: async () => true, activateApp: async () => true, realpath: () => null, sleep: async () => {}},
    {cwd: '/repo/member', spaceName: 'Member', tabName: 'Claude', argv: ['/bin/sh', '-c', 'claude'], forceNew: true, task: 'brief', timing: {readyTimeoutMs: 5, pollMs: 1, agentWaitMs: 1}});
  // Killed at its timeout (no exit code, no answer): Herdr may have made the space and taken the brief.
  expect(await run({exitCode: null, stdout: '', stderr: ''})).toMatchObject({ok: false, code: 'HERDR_APP_FAILED', issued: true});
  expect(await run(ok({tab: 't1'}))).toMatchObject({ok: false, code: 'HERDR_APP_UNREADABLE', issued: true});
  // Herdr's own error answer: it did nothing.
  const refused = await run(ok({error: 'folder not allowed'}));
  expect(refused).toMatchObject({ok: false, code: 'HERDR_APP_FAILED'});
  expect('issued' in refused).toBe(false);
  // No window and the app would not start: nothing was issued.
  const closed = await openInHerdrApp({cli: async () => ({exitCode: 2, stdout: '', stderr: 'herdr-app: no Herdr window at /tmp/x.sock'}),
    launchApp: async () => false, activateApp: async () => true, realpath: () => null, sleep: async () => {}}, {cwd: "/repo/member", spaceName: "Member", tabName: "Claude", argv: ["/bin/sh", "-c", "claude"], task: "brief"});
  expect(closed).toMatchObject({ok: false, code: 'HERDR_APP_LAUNCH_FAILED'});
  expect('issued' in closed).toBe(false);
});

test('Paseo is available when its app bundle is on this Mac, not when only ~/.paseo is left behind', async () => {
  const none = async () => [] as string[];
  expect(await paseoDesktopInstalled('/Users/me', path => path === '/Applications/Paseo.app', none)).toBe(true);
  expect(await paseoDesktopInstalled('/Users/me', path => path === '/Users/me/Applications/Paseo.app', none)).toBe(true);
  expect(await paseoDesktopInstalled('/Users/me', path => path === '/Users/me/.paseo', none)).toBe(false);
  expect(await paseoDesktopInstalled('/Users/me', path => path === '/Volumes/Apps/Paseo.app', async () => ['/Volumes/Apps/Paseo.app'])).toBe(true);
  expect(await paseoDesktopInstalled('/Users/me', () => false, async () => ['/gone/Paseo.app'])).toBe(false);
  expect(await paseoDesktopInstalled('/Users/me', () => false, async () => {throw new Error('no Spotlight');})).toBe(false);
});

test('the builder: choosing another AI in the AI list drops 「승인 없이 실행」 like choosing another AI\'s app; a Hermes variant keeps it', () => {
  const row = {...blankTeamRow(0, 'claude'), surface: 'herdr' as const, bypass: true, computerUse: true};
  expect(teamRowAgentPatch(row, 'codex')).toMatchObject({agent: 'codex', bypass: false, computerUse: false, surface: 'herdr'});
  expect(teamRowMember({...row, ...teamRowAgentPatch(row, 'codex')}, {variants: []}).member).toEqual({agent: 'codex', surface: 'herdr'});
  const same = teamRowAgentPatch(row, 'claude');
  expect('bypass' in same || 'computerUse' in same).toBe(false);
  const hermes = {...blankTeamRow(0, 'hermes'), bypass: true};
  expect('bypass' in teamRowAgentPatch(hermes, 'hermes:claude')).toBe(false);
});

test('MCP publishes Orca chat for a single launch and preserves the team surface list', () => {
  const schema = AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === 'agentstoz_use_prepare_agent_launch')!.inputSchema as any;
  expect(schema.properties.surface.enum).toEqual([...TEAM_LAUNCH_SURFACES, 'orca-chat']);

  const direct = prepareMcpAgentLaunch({agent: 'codex'});
  expect('choices' in direct && direct.choices).toContainEqual(expect.objectContaining({
    surface: 'orca-chat', executionRoutes: ['agentstoz_use_open_code_app'],
  }));
  const team = prepareMcpAgentLaunch({agent: 'codex'}, false, true);
  expect('choices' in team && team.choices).not.toContainEqual(expect.objectContaining({surface: 'orca-chat'}));
  expect(() => parse({agent: 'codex', surface: 'orca-chat'})).toThrow('실행 위치는');
});

// 2026-12-01 audit: the builder's unpinned effort cell said 「워크룸에서만 · 그 터미널의 설정」 for Claude on cmux, iTerm,
// Terminal, PowerShell and WSL, although that member starts with 「에포트 자동」's level as --effort.
test('the builder names the effort a member really starts with on every surface', () => {
  for (const surface of TEAM_LAUNCH_SURFACES) for (const agent of ['claude', 'codex', 'hermes', 'agy'] as const) {
    const pinnable = teamLaunchSupport(surface, agent).effort, got = teamEffortDefaultLabel(agent, surface, undefined, pinnable);
    // The label never claims a start level the launch does not carry, and never hides one it does.
    expect(got === 'effortAutoFirst').toBe(surface !== 'internal' && teamExternalAutoEffortApplies(agent, surface));
    if (surface === 'internal') expect(got).toBe(pinnable ? (agent === 'agy' ? 'effortInModel' : 'effortAuto') : 'workroomOnly');
  }
  for (const surface of ['cmux', 'iterm', 'terminal', 'powershell', 'wsl', 'orca-floating', 'orca-worktree'] as const)
    expect(teamEffortDefaultLabel('claude', surface, undefined, teamLaunchSupport(surface, 'claude').effort)).toBe('effortAutoFirst');
  for (const surface of ['app', 'herdr', 'herdr-app', 'paseo-app', 'cmux', 'iterm'] as const) {
    // Codex on a terminal (2026-12-01): the level rides the start only when this Mac's configured model is proven at launch.
    expect(teamEffortDefaultLabel('codex', surface, undefined, false)).toBe(surface === 'cmux' || surface === 'iterm' ? 'effortAutoFirstCodex' : 'workroomOnly');
    expect(teamEffortDefaultLabel('hermes', surface, undefined, false)).toBe('workroomOnly');
  }
  for (const surface of ['app', 'herdr', 'herdr-app', 'paseo-app'] as const) expect(teamEffortDefaultLabel('claude', surface, undefined, false)).toBe('workroomOnly');
  const source = readFileSync(new URL('../src/WorkroomTeamBuilder.tsx', import.meta.url), 'utf8');
  expect(source).toContain("teamEffortDefaultLabel(row.agent,row.surface,undefined,false)==='effortAutoFirst'");
  expect(source).toContain('copy[teamEffortDefaultLabel(row.agent,row.surface,row.model,true)]');
});
