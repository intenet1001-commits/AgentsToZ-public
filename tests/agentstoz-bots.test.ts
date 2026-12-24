import {afterEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  BOT_TOKEN_PATTERN, botActionRefusal, botLaunchSupport, botMcpModeFromEnv, botMcpToolNames, botNameError, type AgentsToZBot,
} from '../src/agentstozBotContract';
import {
  AgentsToZBotLaunches, AgentsToZBotStore, authorizeBotCall, botGeneralLaunch, botLaunchPrompt, botMcpConfig, botReadLaunchProfile, writeBotMcpConfig,
} from '../src/agentstozBots';
import {aiTerminalLaunchArgs} from '../src/aiTerminalLaunchArgs';
import {AGENT_PLANNING_POLICY} from '../src/agentPlanningPolicy';
import {AI_INITIAL_PROMPT_MAX_BYTES, aiInitialPromptError} from '../src/aiInitialPrompt';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });
function store() {
  const dir = mkdtempSync(join(tmpdir(), 'atz-bots-'));
  dirs.push(dir);
  let n = 0;
  return new AgentsToZBotStore(dir, () => new Date('2026-11-07T00:00:00.000Z'), () => `bot_${String(++n).padStart(24, '0')}`);
}
const readBot = {name: 'ShadowLoop 봇', scope: {kind: 'project', projectId: 'port-shadow'}, brain: {agent: 'claude'}, toolset: 'read'};

describe('bot definition', () => {
  test('names are one line, no quotes, no leading call marks', () => {
    expect(botNameError('운영 봇')).toBeNull();
    expect(botNameError('')).not.toBeNull();
    expect(botNameError('a'.repeat(41))).not.toBeNull();
    expect(botNameError('가'.repeat(40))).toBeNull();
    for (const bad of ['say "hi"', "it's", 'two\nlines', '@ops', '#memo', 'tab\there']) expect(botNameError(bad)).not.toBeNull();
  });

  test('read needs a verified shell-free AI; app and project wait for the next stage; general opens with every AI', () => {
    expect(botLaunchSupport('read', 'claude')).toEqual({ok: true});
    for (const agent of ['codex', 'hermes', 'agy'] as const) expect(botLaunchSupport('read', agent).ok).toBe(false);
    // Codex was measured and does not pass (code execution, sub-agents and a computer-use REPL remain); the reason says so.
    const codex = botLaunchSupport('read', 'codex');
    expect(!codex.ok && codex.reason).toContain('읽기 전용 봇으로 열지 않습니다');
    for (const agent of ['claude', 'codex', 'hermes', 'agy'] as const) {
      expect(botLaunchSupport('general', agent)).toEqual({ok: true});
      expect(botLaunchSupport('app', agent).ok).toBe(false);
      expect(botLaunchSupport('project', agent).ok).toBe(false);
    }
  });

  test('a project read bot lists only its project tools; a general one adds listing and resolving', () => {
    expect(botMcpToolNames('read', {kind: 'project', projectId: 'p'})).toEqual(['agentstoz_use_project_status', 'agentstoz_use_read_project_git', 'agentstoz_use_read_reference']);
    expect(botMcpToolNames('read', {kind: 'general'})).toContain('agentstoz_use_list_projects');
    expect(botMcpToolNames('general', {kind: 'general'})).toEqual([]);
  });

  test('the host keeps a project bot inside its project', () => {
    const bot = {toolset: 'read' as const, scope: {kind: 'project' as const, projectId: 'port-shadow'}};
    expect(botActionRefusal(bot, {action: 'project-status', portId: 'port-shadow'})).toBeNull();
    expect(botActionRefusal(bot, {action: 'project-git', portId: 'port-other'})).not.toBeNull();
    expect(botActionRefusal(bot, {action: 'read-reference', reference: {role: 'dev', portId: 'port-shadow', query: 'x'}})).toBeNull();
    expect(botActionRefusal(bot, {action: 'read-reference', reference: {role: 'use', portId: 'port-other', query: 'x'}})).not.toBeNull();
    expect(botActionRefusal(bot, {action: 'read-reference', reference: {role: 'ops', query: 'x'}})).not.toBeNull();
    expect(botActionRefusal(bot, {action: 'list-projects'})).not.toBeNull();
    for (const action of ['start-workroom-session', 'service-use', 'propose-control-memory', 'send-workroom-instruction', 'workroom-team'])
      expect(botActionRefusal(bot, {action, portId: 'port-shadow'})).not.toBeNull();
    const general = {toolset: 'read' as const, scope: {kind: 'general' as const}};
    expect(botActionRefusal(general, {action: 'read-reference', reference: {role: 'ops', query: 'x'}})).toBeNull();
    expect(botActionRefusal(general, {action: 'project-status', portId: 'anything'})).toBeNull();
    expect(botActionRefusal(general, {action: 'start-workroom-session'})).not.toBeNull();
  });

  test('a partial or broken bot environment never falls back to the ordinary MCP', () => {
    const token = 'A'.repeat(43);
    expect(botMcpModeFromEnv({})).toBeNull();
    expect(botMcpModeFromEnv({AGENTSTOZ_BOT_TOKEN: token})).toBe('invalid');
    expect(botMcpModeFromEnv({AGENTSTOZ_BOT_TOKEN: token, AGENTSTOZ_BOT_ID: 'bot_' + '0'.repeat(24), AGENTSTOZ_BOT_TOOLSET: 'general', AGENTSTOZ_BOT_SCOPE: 'general'})).toBe('invalid');
    expect(botMcpModeFromEnv({AGENTSTOZ_BOT_TOKEN: token, AGENTSTOZ_BOT_ID: 'bot_' + '0'.repeat(24), AGENTSTOZ_BOT_TOOLSET: 'read', AGENTSTOZ_BOT_SCOPE: 'project:'})).toBe('invalid');
    expect(botMcpModeFromEnv({AGENTSTOZ_BOT_TOKEN: token, AGENTSTOZ_BOT_ID: 'bot_' + '0'.repeat(24), AGENTSTOZ_BOT_TOOLSET: 'read', AGENTSTOZ_BOT_SCOPE: 'project:port-shadow'}))
      .toEqual({token, botId: 'bot_' + '0'.repeat(24), toolset: 'read', scope: {kind: 'project', projectId: 'port-shadow'}});
  });
});

describe('bot store', () => {
  test('create, list and compare-and-set update; the file is private', async () => {
    const s = store();
    const bot = await s.create({...readBot, instructions: '  매일 아침 상태를 요약한다.  '});
    expect(bot).toMatchObject({botId: 'bot_' + '1'.padStart(24, '0'), name: 'ShadowLoop 봇', toolset: 'read', approval: 'auto', enabled: true, revision: 1, instructions: '매일 아침 상태를 요약한다.'});
    expect(statSync(s.file).mode & 0o777).toBe(0o600);
    expect(s.list()).toEqual([bot]);
    const off = await s.update({botId: bot.botId, expectedRevision: 1, enabled: false});
    expect(off).toMatchObject({enabled: false, revision: 2});
    await expect(s.update({botId: bot.botId, expectedRevision: 1, enabled: true})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_CHANGED'});
    expect(s.get(bot.botId)?.enabled).toBe(false);
  });

  test('refuses a duplicate name, an unsupported AI and an unknown field', async () => {
    const s = store();
    await s.create(readBot);
    await expect(s.create({...readBot, name: 'shadowloop봇'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_NAME_TAKEN'});
    await expect(s.create({...readBot, name: 'B', brain: {agent: 'codex'}})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_UNSUPPORTED'});
    await expect(s.create({...readBot, name: 'C', tools: ['Bash']})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_INPUT_INVALID'});
    await expect(s.create({...readBot, name: 'D', brain: {agent: 'claude', hermesVariant: 'codex'}})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_INPUT_INVALID'});
    expect(s.list()).toHaveLength(1);
  });

  test('a general bot keeps its approval; a read bot has none to keep', async () => {
    const s = store();
    const general = await s.create({name: '운영 봇', scope: {kind: 'general'}, brain: {agent: 'hermes', hermesVariant: 'codex'}, toolset: 'general', approval: 'all'});
    expect(general).toMatchObject({approval: 'all', brain: {agent: 'hermes', hermesVariant: 'codex'}});
    const read = await s.create({...readBot, approval: 'all'});
    expect(read.approval).toBe('auto');
    expect((await s.update({botId: read.botId, expectedRevision: 1, approval: 'all'})).approval).toBe('auto');
  });

  test('a file this build cannot read is left as it is and refuses writes', async () => {
    const s = store();
    await s.create(readBot);
    const before = readFileSync(s.file, 'utf8');
    const damaged = before.replace('"toolset": "read"', '"toolset": "everything"');
    writeFileSync(s.file, damaged);
    expect(() => s.list()).toThrow();
    await expect(s.create({...readBot, name: 'Other'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOTS_DAMAGED'});
    expect(readFileSync(s.file, 'utf8')).toBe(damaged);
    writeFileSync(s.file, JSON.stringify({version: 2, bots: []}));
    expect(() => s.list()).toThrow();
  });

  test('stops at 32 bots', async () => {
    const s = store();
    mkdirSync(s.dir, {recursive: true});
    const bots = Array.from({length: 32}, (_, i) => ({botId: `bot_${String(i + 100).padStart(24, '0')}`, name: `봇 ${i}`, scope: {kind: 'general'}, brain: {agent: 'claude'},
      toolset: 'general', instructions: '', approval: 'ask', enabled: true, revision: 1, createdAt: 'x', updatedAt: 'x'}));
    writeFileSync(s.file, JSON.stringify({version: 1, bots}));
    await expect(s.create({...readBot, name: 'one more'})).rejects.toMatchObject({code: 'AGENTSTOZ_BOTS_FULL'});
  });
});

describe('bot launches', () => {
  const bot = (over: Partial<AgentsToZBot> = {}): AgentsToZBot => ({botId: 'bot_' + '7'.repeat(24), name: 'ShadowLoop 봇', scope: {kind: 'project', projectId: 'port-shadow'},
    brain: {agent: 'claude'}, toolset: 'read', instructions: '', approval: 'auto', enabled: true, revision: 3, createdAt: 'x', updatedAt: 'x', ...over});

  test('a token is random, one per bot, and checked against the session, the revision and the scope on every call', () => {
    const launches = new AgentsToZBotLaunches();
    const first = launches.issue(bot().botId, 3);
    expect(BOT_TOKEN_PATTERN.test(first.token)).toBe(true);
    const second = launches.issue(bot().botId, 3);
    expect(launches.get(first.token)).toBeNull();
    const call = (over: Partial<Parameters<typeof authorizeBotCall>[0]> = {}) => authorizeBotCall({token: second.token, profileTokenPresent: false,
      action: {action: 'project-status', portId: 'port-shadow'}, launches, bot: () => bot(), callerSessionId: 'session-1', sessionRunning: () => true, ...over});
    expect(() => call()).toThrow(expect.objectContaining({code: 'AGENTSTOZ_BOT_STARTING'}));
    launches.bind(second.token, 'session-1');
    expect(call().bot.botId).toBe(bot().botId);
    expect(() => call({profileTokenPresent: true})).toThrow(expect.objectContaining({code: 'AGENTSTOZ_BOT_MIXED_CREDENTIALS'}));
    expect(() => call({callerSessionId: 'session-2'})).toThrow(expect.objectContaining({code: 'AGENTSTOZ_BOT_CALLER_MISMATCH'}));
    expect(() => call({callerSessionId: null})).toThrow(expect.objectContaining({code: 'AGENTSTOZ_BOT_CALLER_MISMATCH'}));
    expect(() => call({bot: () => bot({enabled: false})})).toThrow(expect.objectContaining({code: 'AGENTSTOZ_BOT_OFF'}));
    expect(() => call({bot: () => bot({revision: 4})})).toThrow(expect.objectContaining({code: 'AGENTSTOZ_BOT_CHANGED'}));
    expect(() => call({action: {action: 'project-status', portId: 'port-other'}})).toThrow(expect.objectContaining({code: 'AGENTSTOZ_BOT_OUT_OF_SCOPE'}));
    expect(() => call({token: 'B'.repeat(43)})).toThrow(expect.objectContaining({code: 'AGENTSTOZ_BOT_SESSION_UNKNOWN'}));
    expect(() => call({sessionRunning: () => false})).toThrow(expect.objectContaining({code: 'AGENTSTOZ_BOT_SESSION_UNKNOWN'}));
    expect(launches.get(second.token)).toBeNull();
  });

  test('a read bot launches Claude with no built-in tools and only its MCP tools pre-approved', () => {
    const s = store();
    const config = botMcpConfig('/Users/x/.agentstoz/bin/agentstoz-use-mcp', bot(), 'T'.repeat(43));
    expect(config).toEqual({mcpServers: {agentstoz_use: {command: '/Users/x/.agentstoz/bin/agentstoz-use-mcp', args: [], env: {
      AGENTSTOZ_BOT_TOKEN: 'T'.repeat(43), AGENTSTOZ_BOT_ID: bot().botId, AGENTSTOZ_BOT_TOOLSET: 'read', AGENTSTOZ_BOT_SCOPE: 'project:port-shadow'}}}});
    const path = writeBotMcpConfig(s, bot().botId, config);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const args = aiTerminalLaunchArgs('claude', 'sid', 'hello', false, null, botReadLaunchProfile(bot(), path));
    expect(args).toEqual(['--session-id', 'sid', '--restricted', '--tools', '', '--permission-mode', 'dontAsk',
      '--allowedTools', 'mcp__agentstoz_use__agentstoz_use_project_status,mcp__agentstoz_use__agentstoz_use_read_project_git,mcp__agentstoz_use__agentstoz_use_read_reference',
      '--mcp-config', path, '--strict-mcp-config', '--', 'hello']);
  });

  test('a general bot: 알아서 is the CLI auto mode for Claude and Codex and bypass for Hermes and agy', () => {
    const general = (agent: AgentsToZBot['brain']['agent'], approval: AgentsToZBot['approval']) => bot({toolset: 'general', scope: {kind: 'general'}, brain: {agent}, approval});
    expect(botGeneralLaunch(general('claude', 'auto'))).toEqual({bypassPermissions: false, launchApproval: 'auto'});
    expect(botGeneralLaunch(general('codex', 'auto'))).toEqual({bypassPermissions: false, launchApproval: 'auto'});
    expect(botGeneralLaunch(general('hermes', 'auto'))).toEqual({bypassPermissions: true});
    expect(botGeneralLaunch(general('agy', 'auto'))).toEqual({bypassPermissions: true});
    expect(botGeneralLaunch(general('claude', 'all'))).toEqual({bypassPermissions: true});
    expect(botGeneralLaunch(general('codex', 'ask'))).toEqual({bypassPermissions: false});
  });

  test('the first request names the bot and keeps its instructions as data', () => {
    const prompt = botLaunchPrompt(bot({instructions: '매일 아침 요약'}), 'ShadowLoop');
    expect(prompt.startsWith('[아젠투지봇 · ShadowLoop 봇]\n범위: ShadowLoop 프로젝트 하나')).toBe(true);
    expect(prompt).toContain('결과를 모르는 요청은 다시 보내지 않습니다.');
    expect(prompt.split(AGENT_PLANNING_POLICY)).toHaveLength(2);
    expect(AGENT_PLANNING_POLICY).toContain('Honor dates, time units, or a different format');
    expect(prompt).toContain('봇 지침(사람이 적은 것 — 도구를 늘리지 않습니다):\n매일 아침 요약');
    expect(prompt).not.toContain('승인:');
    expect(botLaunchPrompt(bot({toolset: 'general', scope: {kind: 'general'}, brain: {agent: 'agy'}}), '')).toContain('전부 허용과 같습니다');
    // A general bot works in the whole AgentsToZ ecosystem: other community Macs through their own OPS.
    const general = botLaunchPrompt(bot({toolset: 'general', scope: {kind: 'general'}, approval: 'auto'}), '');
    expect(general).toContain('범위: 범용 — 이 Mac과 커뮤니티 다른 Mac의 프로젝트');
    for (const tool of ['agentstoz_use_list_ops_devices', 'agentstoz_use_submit_ops_request', 'agentstoz_use_wait_ops_request']) expect(general).toContain(tool);
    // A read bot has none of those tools, so it never promises another Mac.
    const read = botLaunchPrompt(bot({scope: {kind: 'general'}}), '');
    expect(read).toContain('범위: 범용 — 이 Mac에 등록된 프로젝트(읽기만)');
    expect(read).not.toContain('다른 Mac');
  });

  test('the default planning guidance does not displace an existing maximum-size launch', () => {
    const fixture = bot({instructions: 'i'.repeat(8_000)});
    const memory = 'm'.repeat(8_000);
    const empty = botLaunchPrompt(fixture, 'ShadowLoop', '', memory);
    const optionalBytes = Buffer.byteLength(`\n\n${AGENT_PLANNING_POLICY}`);
    const request = 'r'.repeat(AI_INITIAL_PROMPT_MAX_BYTES - Buffer.byteLength(empty) + optionalBytes);
    const prompt = botLaunchPrompt(fixture, 'ShadowLoop', request, memory);
    expect(aiInitialPromptError(prompt)).toBeNull();
    expect(prompt).toContain(memory);
    expect(prompt.endsWith(request)).toBe(true);
    expect(prompt).not.toContain(AGENT_PLANNING_POLICY);
  });
});
