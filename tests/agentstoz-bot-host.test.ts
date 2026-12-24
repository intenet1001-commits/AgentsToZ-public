import {afterEach, describe, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AgentsToZBotStore} from '../src/agentstozBots';
import {AgentsToZBotHost} from '../src/agentstozBotHost';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });

function fixture(options: {probe?: boolean} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'atz-bot-host-'));
  dirs.push(dir);
  const store = new AgentsToZBotStore(dir);
  const running = new Map<string, {id: string; targetId: string; agent: string}>();
  const starts: {value: any; options: any}[] = [];
  const probes: {command: string; env: Record<string, string>; expected: readonly string[]}[] = [];
  let n = 0;
  const host = new AgentsToZBotHost({
    store,
    project: async projectId => { if (projectId !== 'port-shadow') throw new Error('등록되지 않은 프로젝트입니다.'); return {projectId, projectName: 'ShadowLoop'}; },
    ops: async () => ({projectId: 'port-ops', projectName: 'OPS'}),
    projects: async () => [{projectId: 'port-shadow', projectName: 'ShadowLoop'}],
    mcpCommand: () => '/home/.agentstoz/bin/agentstoz-use-mcp',
    terminals: {
      perform: async (value: any, _authority, launch) => {
        await new Promise(resolve => setTimeout(resolve, 5));
        starts.push({value, options: launch});
        const session = {id: `session-${++n}`, targetId: value.targetId, agent: value.agent};
        running.set(session.id, session);
        return {session};
      },
      runningSession: id => running.get(id) ?? null,
    },
    probe: async (command, env, expected) => { probes.push({command, env, expected}); return options.probe === false ? {ok: false, reason: '설치된 아젠투지 MCP가 봇 연결을 모릅니다.'} : {ok: true}; },
  });
  return {host, store, starts, probes, running};
}
const readBot = {name: 'ShadowLoop 봇', scope: {kind: 'project', projectId: 'port-shadow'}, brain: {agent: 'claude'}, toolset: 'read', instructions: '요약만 한다'};

describe('아젠투지봇 host', () => {
  test('a project bot needs a registered project', async () => {
    const {host} = fixture();
    await expect(host.create({...readBot, scope: {kind: 'project', projectId: 'port-gone'}})).rejects.toThrow('등록되지 않은');
  });

  test('a read bot opens a restricted Claude with its own MCP and token, then reuses that session', async () => {
    const {host, store, starts, probes} = fixture();
    const bot = await host.create(readBot);
    const opened = await host.open({botId: bot.botId, expectedRevision: 1});
    expect(opened).toMatchObject({reused: false, session: {id: 'session-1', targetId: 'port-shadow', agent: 'claude'}});
    expect(starts).toHaveLength(1);
    expect(starts[0]!.value).toMatchObject({operation: 'start', targetId: 'port-shadow', agent: 'claude'});
    expect(starts[0]!.value.prompt).toContain('[아젠투지봇 · ShadowLoop 봇]');
    expect(starts[0]!.value.bypassPermissions).toBeUndefined();
    // Every bot start says it is this Mac's automation, so a project's 「Hermes」 button never takes it for a plain session.
    expect(starts[0]!.options.automation).toBe(true);
    const profile = starts[0]!.options.launchProfile;
    expect(profile).toMatchObject({permissionMode: 'dontAsk', tools: [], disallowedTools: []});
    expect(profile.allowedTools).toHaveLength(3);
    const config = JSON.parse(readFileSync(profile.mcpConfigPath, 'utf8'));
    const token = config.mcpServers.agentstoz_use.env.AGENTSTOZ_BOT_TOKEN;
    expect(host.launches.get(token)).toMatchObject({botId: bot.botId, revision: 1, sessionId: 'session-1'});
    // The probe proves the mode with a stand-in, never the real token.
    expect(probes).toHaveLength(1);
    expect(probes[0]!.env.AGENTSTOZ_BOT_TOKEN).not.toBe(token);
    expect(host.authorize({token, profileTokenPresent: false, action: {action: 'project-status', portId: 'port-shadow'}, callerSessionId: 'session-1'}).bot.botId).toBe(bot.botId);
    expect(await host.open({botId: bot.botId, expectedRevision: 1})).toMatchObject({reused: true, session: {id: 'session-1'}});
    expect(starts).toHaveLength(1);
    const listed = await host.list();
    expect(listed.bots[0]).toMatchObject({scopeName: 'ShadowLoop', session: {id: 'session-1'}, launch: {ok: true}});
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(JSON.stringify(listed)).not.toContain('agent-mcp-');
    expect(store.list()).toHaveLength(1);
  });

  test('a changed bot gets a new session; the old one is left open but its token stops working', async () => {
    const {host, starts, running} = fixture();
    const bot = await host.create(readBot);
    await host.open({botId: bot.botId, expectedRevision: 1});
    const firstToken = JSON.parse(readFileSync(starts[0]!.options.launchProfile.mcpConfigPath, 'utf8')).mcpServers.agentstoz_use.env.AGENTSTOZ_BOT_TOKEN;
    await host.update({botId: bot.botId, expectedRevision: 1, instructions: '새 지침'});
    expect((await host.list()).bots[0]!.session).toBeNull();
    await expect(host.open({botId: bot.botId, expectedRevision: 1})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_CHANGED'});
    const reopened = await host.open({botId: bot.botId, expectedRevision: 2});
    expect(reopened.reused).toBe(false);
    expect(reopened.warnings[0]).toContain('닫지 않고');
    expect(running.has('session-1')).toBe(true);
    expect(host.launches.get(firstToken)).toBeNull();
    expect(() => host.authorize({token: firstToken, profileTokenPresent: false, action: {action: 'project-status', portId: 'port-shadow'}, callerSessionId: 'session-1'})).toThrow();
  });

  test('an MCP that does not know bot mode stops the open before anything starts', async () => {
    const {host, starts} = fixture({probe: false});
    const bot = await host.create(readBot);
    await expect(host.open({botId: bot.botId, expectedRevision: 1})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_MCP_OUTDATED'});
    expect(starts).toHaveLength(0);
    expect(host.launches.forBot(bot.botId)).toBeNull();
  });

  test('two presses open one session', async () => {
    const {host, starts} = fixture();
    const bot = await host.create(readBot);
    const [a, b] = await Promise.all([host.open({botId: bot.botId, expectedRevision: 1}), host.open({botId: bot.botId, expectedRevision: 1})]);
    expect(a.session.id).toBe(b.session.id);
    expect(starts).toHaveLength(1);
  });

  test('a general bot runs in OPS with its approval mode; an off bot does not open', async () => {
    const {host, starts, probes} = fixture();
    const claude = await host.create({name: '운영 봇', scope: {kind: 'general'}, brain: {agent: 'claude'}, toolset: 'general'});
    await host.open({botId: claude.botId, expectedRevision: 1});
    expect(starts[0]).toMatchObject({value: {targetId: 'port-ops', agent: 'claude'}, options: {launchApproval: 'auto'}});
    expect(starts[0]!.value.bypassPermissions).toBeUndefined();
    const hermes = await host.create({name: '헤르메스 봇', scope: {kind: 'general'}, brain: {agent: 'hermes', hermesVariant: 'codex'}, toolset: 'general'});
    await host.open({botId: hermes.botId, expectedRevision: 1});
    expect(starts[1]!.value.bypassPermissions).toBe(true);
    expect(starts[1]!.options.launchApproval).toBeUndefined();
    expect(starts[1]!.options.launchModel).toMatchObject({provider: 'openai-codex'});
    const ask = await host.create({name: '묻는 봇', scope: {kind: 'general'}, brain: {agent: 'codex'}, toolset: 'general', approval: 'ask'});
    await host.open({botId: ask.botId, expectedRevision: 1});
    expect(starts[2]!.value.bypassPermissions).toBeUndefined();
    expect(starts[2]!.options).toEqual({automation: true});
    expect(starts.map(start => start.options.automation)).toEqual([true, true, true]);
    expect(probes).toHaveLength(0);
    const off = await host.update({botId: ask.botId, expectedRevision: 1, enabled: false});
    await expect(host.open({botId: off.botId, expectedRevision: 2})).rejects.toMatchObject({code: 'AGENTSTOZ_BOT_OFF'});
  });
});
