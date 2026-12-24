import {afterEach, describe, expect, test} from 'bun:test';
import {chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  GENERIC_AGENT_CLI_EFFORT_LABEL, GENERIC_AGENT_CLI_IDS, GENERIC_AGENT_CLI_LOCAL_ONLY, GENERIC_AGENT_CLI_PROMPT_DASH_REFUSED, GENERIC_AGENT_CLI_PROMPT_REFUSED, GENERIC_AGENT_CLI_TEAM_IDS, GENERIC_AGENT_CLIS,
  genericAgentCliArgs, genericAgentCliPromptError, genericAgentCliCandidates, genericAgentCliChoices, genericAgentCliScreenState, normalizeGenericAgentCliChoices,
} from '../src/genericAgentCli';
import {genericAgentCliOptionLabel} from '../src/genericAgentCliClient';
import {AI_TERMINAL_AGENTS, normalizeAiTerminalRequest, normalizeAiTerminalResponse, type AiTerminalRequest} from '../src/aiTerminalProtocol';
import {aiTerminalLaunchArgs} from '../src/aiTerminalLaunchArgs';
import {aiTerminalSupportsPrompt} from '../src/aiTerminalPromptArgs';
import {AiTerminalService} from '../src/aiTerminalService';
import {workroomScreenAwaitsAnswer} from '../src/workroomRouteDelivery';
import {workroomEffortBadgeText} from '../src/workroomEffortView';
import {WORKROOM_EFFORT_SUPPORT, workroomEffortLevel} from '../src/workroomEffortPolicy';
import {parseTeamMemberSelection, teamLaunchSupport} from '../src/teamLaunchOptions';
import {parseRemoteTeamMember, parseTeamMemberWithRemote} from '../src/remoteTeamProtocol';
import {launchChoiceLabel, launchChoiceTarget, WORKROOM_LAUNCH_CHOICES} from '../src/hermesVariants';
import {normalizeWorkroomSubmission} from '../src/workroomSubmissionProtocol';
import {parseAgentsToZUseNavigation} from '../src/agentstozUseNavigation';
import {AGENTSTOZ_USE_MCP_TOOLS} from '../agentstoz-use-mcp-server';
import {initialWorkroomActivityTracker, reduceWorkroomActivity, workroomSampleInputs, type WorkroomSampleMemory} from '../src/aiTerminalActivity';

const fixture = (name: string) => readFileSync(join(import.meta.dir, 'fixtures/generic-agent-cli', name), 'utf8').split('\n');
const request = (r: Omit<AiTerminalRequest, 'requestId'>): AiTerminalRequest => ({...r, requestId: crypto.randomUUID()} as AiTerminalRequest);

describe('the generic agent CLI catalog', () => {
  test('every row is honest about what was proven', () => {
    expect(new Set(GENERIC_AGENT_CLI_IDS).size).toBe(GENERIC_AGENT_CLI_IDS.length);
    for (const id of GENERIC_AGENT_CLI_IDS) {
      const cli = GENERIC_AGENT_CLIS[id];
      expect(cli.id).toBe(id);
      expect(cli.executables.length).toBeGreaterThan(0);
      // A documented row claims no screen marker; only a live-checked one does, with the version it was read from.
      if (cli.evidence === 'documented') expect(Object.keys(cli.markers)).toHaveLength(0);
      else { expect(cli.verifiedVersion).toMatch(/^\d+\.\d+\.\d+$/); expect(cli.markers.ready).toBeDefined(); }
      // Never a native agent's id: the native four keep their own launch code.
      expect((AI_TERMINAL_AGENTS as readonly string[]).includes(id)).toBe(false);
    }
    expect(GENERIC_AGENT_CLIS.gemini.evidence).toBe('live');
  });

  test('launch arguments: the proven prompt form only, the bypass flag only when asked, never effort or model', () => {
    expect(genericAgentCliArgs('gemini')).toEqual([]);
    expect(genericAgentCliArgs('gemini', {prompt: 'hi', bypassPermissions: true})).toEqual(['--approval-mode', 'yolo', '--prompt-interactive=hi']);
    expect(genericAgentCliArgs('gemini', {prompt: 'line one\nline two'})).toEqual(['--prompt-interactive=line one\nline two']);
    expect(genericAgentCliArgs('opencode', {bypassPermissions: true})).toEqual([]);
    expect(genericAgentCliArgs('goose')).toEqual(['session']);
    for (const id of ['amp', 'aider', 'goose', 'crush'] as const) {
      expect(() => genericAgentCliArgs(id, {prompt: 'hi'})).toThrow(GENERIC_AGENT_CLI_PROMPT_REFUSED);
      expect(aiTerminalSupportsPrompt(id)).toBe(false);
    }
    // The shared launcher: a level the host chose is ignored, a model or restricted profile is refused.
    expect(aiTerminalLaunchArgs('gemini', 'session-1234', 'hi', false, null, null, false, 'high')).toEqual(['--prompt-interactive=hi']);
    expect(() => aiTerminalLaunchArgs('gemini', 'session-1234', undefined, false, null, null, false, null, {model: 'gemini-pro'})).toThrow('모델');
    expect(() => aiTerminalLaunchArgs('gemini', 'session-1234', undefined, false, null, {permissionMode: 'dontAsk', tools: [], allowedTools: [], disallowedTools: []})).toThrow('제한 실행');
  });

  test('a first request can never be read as the CLI\'s own flag (no bypass without the person)', () => {
    // Joined to its option, a dash-leading prompt stays that option's value: no argument is the flag by itself.
    for (const id of ['gemini', 'qwen', 'opencode', 'copilot'] as const) for (const prompt of ['--approval-mode=yolo', '--yolo', '--allow-all-tools', '-y']) {
      const args = genericAgentCliArgs(id, {prompt});
      expect(args).toHaveLength(1);
      expect(args[0]).toMatch(/^--[a-z-]+=/);
      expect(args[0]!.endsWith(`=${prompt}`)).toBe(true);
      expect(args).not.toContain(prompt);
    }
    expect(genericAgentCliArgs('copilot', {prompt: 'hi'})).toEqual(['--interactive=hi']);
    expect(genericAgentCliArgs('opencode', {prompt: 'hi'})).toEqual(['--prompt=hi']);
    // Cursor's prompt is a bare argument: a dash-leading one is refused before anything runs.
    expect(genericAgentCliArgs('cursor', {prompt: 'fix --force handling'})).toEqual(['fix --force handling']);
    for (const prompt of ['--force', '-f', '  --force', '\n--force'])
      expect(() => genericAgentCliArgs('cursor', {prompt})).toThrow(GENERIC_AGENT_CLI_PROMPT_DASH_REFUSED);
    expect(() => aiTerminalLaunchArgs('cursor', 'session-1234', '--force')).toThrow(GENERIC_AGENT_CLI_PROMPT_DASH_REFUSED);
    expect(() => normalizeAiTerminalRequest(request({operation: 'start', targetId: 'project-1234', agent: 'cursor', cols: 80, rows: 24, prompt: '--force'}))).toThrow(GENERIC_AGENT_CLI_PROMPT_DASH_REFUSED);
    expect(normalizeAiTerminalRequest(request({operation: 'start', targetId: 'project-1234', agent: 'gemini', cols: 80, rows: 24, prompt: '--yolo'})).prompt).toBe('--yolo');
    expect(genericAgentCliPromptError('amp', 'hi')).toBe(GENERIC_AGENT_CLI_PROMPT_REFUSED);
    expect(genericAgentCliPromptError('gemini', '--yolo')).toBeNull();
    // Every row with a prompt form passes the same rule: no dash-leading prompt ends up as its own argument.
    for (const id of GENERIC_AGENT_CLI_IDS) {
      if (!GENERIC_AGENT_CLIS[id].promptArgs) continue;
      let args: string[] = [];
      try { args = genericAgentCliArgs(id, {prompt: '--force'}); } catch { continue; }
      expect(args).not.toContain('--force');
    }
  });

  test('no effort control: 「에포트 자동 없음」', () => {
    for (const id of GENERIC_AGENT_CLI_IDS) {
      expect(WORKROOM_EFFORT_SUPPORT[id]).toBe('none');
      expect(workroomEffortLevel(id, 'high')).toBeNull();
      expect(workroomEffortBadgeText({agent: id, manual: false, mode: 'auto'})).toBe(GENERIC_AGENT_CLI_EFFORT_LABEL);
    }
    expect(GENERIC_AGENT_CLI_EFFORT_LABEL).toBe('에포트 자동 없음');
  });

  test('install lookup and the picker rows', () => {
    expect(genericAgentCliCandidates('cursor', '/Users/x')).toContain('/opt/homebrew/bin/cursor-agent');
    expect(genericAgentCliCandidates('gemini', '/Users/x')).toContain('/Users/x/.local/bin/gemini');
    const choices = genericAgentCliChoices(id => id === 'gemini');
    expect(choices.filter(choice => choice.installed).map(choice => choice.id)).toEqual(['gemini']);
    // The panel trusts its own table for labels and capabilities, never the wire.
    const parsed = normalizeGenericAgentCliChoices({choices: choices.map(choice => ({...choice, label: 'spoofed', launchPrompt: true}))});
    expect(parsed.find(choice => choice.id === 'gemini')!.label).toBe('Gemini CLI');
    expect(parsed.find(choice => choice.id === 'amp')!.launchPrompt).toBe(false);
    expect(() => normalizeGenericAgentCliChoices({choices: [{id: 'bash', installed: true}]})).toThrow();
    expect(genericAgentCliOptionLabel(parsed.find(choice => choice.id === 'gemini')!)).toBe('Gemini CLI · 에포트 자동 없음');
    expect(genericAgentCliOptionLabel(parsed.find(choice => choice.id === 'amp')!)).toBe('Amp · 에포트 자동 없음 · 첫 요청은 연 뒤 보냄');
  });

  test('launch choices: a generic CLI is a choice of this Mac, never in the list a phone shares', () => {
    expect(WORKROOM_LAUNCH_CHOICES).not.toContain('gemini' as never);
    expect(launchChoiceTarget('gemini')).toEqual({agent: 'gemini'});
    expect(launchChoiceLabel('gemini')).toBe('Gemini CLI');
    expect(() => launchChoiceTarget('bash')).toThrow();
    expect(parseAgentsToZUseNavigation({success: true, navigation: {nonce: 'n1', targetId: 'p1', agent: 'gemini', sessionId: 's1'}}))
      .toEqual({kind: 'workroom', nonce: 'n1', targetId: 'p1', agent: 'gemini', sessionId: 's1'});
  });
});

describe('Gemini CLI screens captured live (isolated HOME, tmux, 2026-12-01)', () => {
  test('the folder trust dialog is a question the next Enter would answer', () => {
    const rows = fixture('gemini-0.36.0-trust.txt');
    expect(workroomScreenAwaitsAnswer(rows)).toBe(true);
    expect(genericAgentCliScreenState('gemini', rows)).toBeNull();
  });
  test('the sign-in chooser is a login screen and a question', () => {
    const rows = fixture('gemini-0.71.1-auth.txt');
    expect(genericAgentCliScreenState('gemini', rows)).toBe('login');
    expect(workroomScreenAwaitsAnswer(rows)).toBe(true);
  });
  test('the composer and the working spinner (strings read from the installed 0.71.1 bundle)', () => {
    const ready = [' Gemini CLI v0.71.1', '', '╭────────────────────────────╮', '│ >   Type your message or @path/to/file │', '╰────────────────────────────╯', ' ~/proj   no sandbox   gemini-2.5-pro'];
    expect(genericAgentCliScreenState('gemini', ready)).toBe('ready');
    expect(workroomScreenAwaitsAnswer(ready)).toBe(false);
    const busy = [' ⠋ Thinking about it (esc to cancel, 3s)', '', '│ >   Type your message or @path/to/file │'];
    expect(genericAgentCliScreenState('gemini', busy)).toBe('busy');
    // A documented CLI claims nothing from a screen: the quiet-time model decides.
    expect(genericAgentCliScreenState('opencode', ready)).toBeNull();
  });
});

describe('Gemini markers drive the Workroom activity sampler', () => {
  const classify = (rows: readonly string[]) => genericAgentCliScreenState('gemini', rows);
  const busy = [' ⠋ Thinking about it (esc to cancel, 3s)', '', '│ >   Type your message or @path/to/file │'];
  const ready = [' Gemini CLI v0.71.1', '', '│ >   Type your message or @path/to/file │'];
  function run(rows: readonly string[], withMarkers: boolean) {
    const memory: WorkroomSampleMemory = {startedAt: 0};
    let tracker = initialWorkroomActivityTracker(0);
    const step = (sample: Parameters<typeof workroomSampleInputs>[1]) => {
      for (const input of workroomSampleInputs(memory, sample, withMarkers ? classify : undefined)) tracker = reduceWorkroomActivity(tracker, input).tracker;
    };
    // A request is sent, the CLI writes for a while, then its output stops with the last rows still on screen.
    tracker = reduceWorkroomActivity(tracker, {type: 'submit', at: 50, turn: 1}).tracker;
    for (let at = 100; at <= 4_100; at += 500) step({at, turn: 1, lastOutputAt: at, rows: [...rows, `frame ${at}`]});
    const working = tracker.activity.state;
    for (let at = 5_000; at <= 30_000; at += 1_000) step({at, turn: 1, lastOutputAt: 4_100});
    return {working, after: tracker.activity.state};
  }

  test('its spinner on screen with no new output stays working; without the markers quiet time would end it', () => {
    const held = run(busy, true);
    expect(held.working).toBe('working');
    expect(held.after).toBe('working');
    // The same screen without the marker classifier: quiet time decides (the conservative shared model).
    expect(run(busy, false).after).not.toBe('working');
    // An empty composer proves nothing extra: quiet time ends the turn as before.
    expect(run(ready, true).after).not.toBe('working');
  });

  test('a sign-in screen is a question for the person', () => {
    const memory: WorkroomSampleMemory = {startedAt: 0};
    const waiting = ['Waiting for authentication... (Press ESC or CTRL+C to cancel)'];
    expect(genericAgentCliScreenState('gemini', waiting)).toBe('login');
    const [screen] = workroomSampleInputs(memory, {at: 100, turn: 0, lastOutputAt: 100, rows: waiting}, classify);
    expect(screen).toMatchObject({type: 'screen', awaitsAnswer: true});
  });

  test('the terminal service passes the markers to its sampler', () => {
    const source = readFileSync(join(import.meta.dir, '..', 'src/aiTerminalService.ts'), 'utf8');
    expect(source).toContain('genericAgentCliScreenState(agent,screen)');
    // S09: the generic CLI's rows are compared with idle animation blanked (src/workroomProgramStatus.ts).
    expect(source).toMatch(/workroomSampleInputs\(memory, \{[^}]*\}, classify, \{workFilter: generic\}\)/);
    expect(source).toContain('const generic=isGenericAgentCliId(agent);');
  });
});

describe('the wire stays the native four', () => {
  test('this build accepts a generic start and summary locally', () => {
    expect(AI_TERMINAL_AGENTS).toEqual(['codex', 'claude', 'hermes', 'agy']);
    expect(normalizeAiTerminalRequest(request({operation: 'start', targetId: 'project-1234', agent: 'gemini', cols: 80, rows: 24, prompt: 'hi'})).agent).toBe('gemini');
    expect(() => normalizeAiTerminalRequest(request({operation: 'start', targetId: 'project-1234', agent: 'bash' as never, cols: 80, rows: 24}))).toThrow();
    const summary = {id: 'session-1234', targetId: 'project-1234', agent: 'gemini', state: 'running', createdAt: new Date().toISOString(), exitCode: null, cols: 80, rows: 24};
    expect(normalizeAiTerminalResponse({sessions: [summary]}).sessions![0]!.agent).toBe('gemini');
    // The panel's launch submission (terminal-start-submission-v1) names its agent the same way.
    const launch = (agent: string) => () => normalizeWorkroomSubmission({phase: 'begin', id: 'submission-1234', bytes: 8, digest: 'a'.repeat(64), chunks: 1,
      launch: {targetId: 'project-1234', agent, cols: 80, rows: 24}});
    expect(launch('gemini')).not.toThrow();
    expect(launch('bash')).toThrow();
  });

  test('MCP create_team advertises only the agents a member can start as', () => {
    const schema = AGENTSTOZ_USE_MCP_TOOLS.find(tool => tool.name === 'agentstoz_use_create_team')!.inputSchema as any;
    const agent = schema.properties.members.items.properties.agent;
    expect(GENERIC_AGENT_CLI_TEAM_IDS).toEqual(['gemini', 'qwen', 'opencode', 'cursor', 'copilot']);
    expect(agent.enum).toEqual(['codex', 'claude', 'hermes', 'agy', ...GENERIC_AGENT_CLI_TEAM_IDS]);
    for (const id of agent.enum) expect(() => parseTeamMemberSelection({agent: id, task: 'x'})).not.toThrow();
    for (const id of GENERIC_AGENT_CLI_IDS.filter(id => !GENERIC_AGENT_CLI_TEAM_IDS.includes(id))) expect(agent.enum).not.toContain(id);
    expect(agent.description).toContain(GENERIC_AGENT_CLI_TEAM_IDS.join(', '));
  });

  test('team members: Workroom only, a brief-taking CLI only, never on another Mac', () => {
    expect(parseTeamMemberSelection({agent: 'gemini', task: 'x'}).agent).toBe('gemini');
    expect(() => parseTeamMemberSelection({agent: 'gemini', surface: 'app'})).toThrow('워크룸 팀원으로만');
    expect(() => parseTeamMemberSelection({agent: 'amp'})).toThrow('첫 요청');
    expect(() => parseTeamMemberSelection({agent: 'gemini', model: 'gemini-pro'})).toThrow();
    expect(() => parseTeamMemberSelection({agent: 'gemini', effort: 'high'})).toThrow();
    expect(teamLaunchSupport('internal', 'gemini')).toEqual({model: false, provider: false, effort: false, account: false, bypass: true, bg: false, tmux: false, reuse: false, appModes: []});
    expect(teamLaunchSupport('internal', 'opencode').bypass).toBe(false);
    expect(() => parseRemoteTeamMember({agent: 'gemini', task: 'x'})).toThrow(GENERIC_AGENT_CLI_LOCAL_ONLY);
    expect(() => parseTeamMemberWithRemote({agent: 'gemini', surface: 'internal', remote: {deviceId: 'device-1234', endpointId: 'endpoint-1234', projectId: 'project-1234'}})).toThrow();
  });
});

const ptyDescribe = process.platform === 'win32' ? describe.skip : describe;
const disposals: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const dispose of disposals.splice(0).reverse()) await dispose(); });

ptyDescribe('the terminal service runs a generic CLI from this Mac only', () => {
  function service() {
    const dir = mkdtempSync(join(tmpdir(), 'generic-cli-')), cli = join(dir, 'fake-gemini'), argv = join(dir, 'argv');
    writeFileSync(cli, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argv}'\nprintf 'READY\\n'\nwhile IFS= read -r line; do printf 'GOT:%s\\n' "$line"; done\n`); chmodSync(cli, 0o755);
    const executables: string[] = [];
    const s = new AiTerminalService({resolveTarget: async () => ({cwd: dir}), executable: agent => { executables.push(agent); return cli; }});
    disposals.push(async () => { await s.shutdown(); rmSync(dir, {recursive: true, force: true}); });
    return {s, argv, executables};
  }
  const authority = {owner: 'phone-owner-1234', targets: new Set(['project-1234']), isActive: () => true, deviceConsentActive: () => true};

  test('a local start passes only the table form, and a remote list never shows it', async () => {
    const {s, argv, executables} = service();
    const started = await s.perform(request({operation: 'start', targetId: 'project-1234', agent: 'gemini', cols: 80, rows: 24, prompt: 'say hi'}));
    expect(started.session!.agent).toBe('gemini');
    expect(executables).toEqual(['gemini']);
    for (let i = 0; i < 50 && !(() => { try { return readFileSync(argv, 'utf8'); } catch { return ''; } })(); i++) await Bun.sleep(20);
    expect(readFileSync(argv, 'utf8').trim().split('\n')).toEqual(['--prompt-interactive=say hi']);
    expect((await s.perform(request({operation: 'list'}))).sessions!.map(session => session.agent)).toEqual(['gemini']);
    s.setRemoteAccess(authority.owner, true);
    expect((await s.perform(request({operation: 'list'}), authority)).sessions).toEqual([]);
    expect((await s.perform(request({operation: 'list'}), undefined, {receiptOwner: 'community:device-1234'})).sessions).toEqual([]);
    await s.perform(request({operation: 'close', sessionId: started.session!.id}));
  }, 15000);

  test('a phone, a community device and an unproven first request are refused before anything runs', async () => {
    const {s, executables} = service();
    s.setRemoteAccess(authority.owner, true);
    await expect(s.perform(request({operation: 'start', targetId: 'project-1234', agent: 'gemini', cols: 80, rows: 24}), authority)).rejects.toThrow(GENERIC_AGENT_CLI_LOCAL_ONLY);
    await expect(s.perform(request({operation: 'start', targetId: 'project-1234', agent: 'gemini', cols: 80, rows: 24}), undefined, {receiptOwner: 'community:device-1234'})).rejects.toThrow(GENERIC_AGENT_CLI_LOCAL_ONLY);
    await expect(s.perform(request({operation: 'start', targetId: 'project-1234', agent: 'amp', cols: 80, rows: 24, prompt: 'hi'}))).rejects.toThrow(GENERIC_AGENT_CLI_PROMPT_REFUSED);
    await expect(s.perform(request({operation: 'start', targetId: 'project-1234', agent: 'gemini', cols: 80, rows: 24}), undefined, {launchModel: {model: 'gemini-pro'}})).rejects.toThrow(GENERIC_AGENT_CLI_LOCAL_ONLY);
    expect(executables).toEqual([]);
    expect((await s.perform(request({operation: 'list'}))).sessions).toEqual([]);
  });
});
