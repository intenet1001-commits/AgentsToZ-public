import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {handleAgentsToZUseMcpRequest} from '../agentstoz-use-mcp-server';
import {probeBotMcp} from '../src/agentstozBots';
import {botMcpToolNames} from '../src/agentstozBotContract';

// The bot-only mode of the agentstoz_use MCP server against a fake host: what it lists, what it refuses without
// calling anyone, and what it sends (the bot token, never the profile token).
const seen: {headers: Record<string, string>; body: any}[] = [];
let server: ReturnType<typeof Bun.serve>;
let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'atz-bot-mcp-'));
  server = Bun.serve({port: 0, hostname: '127.0.0.1', async fetch(req) {
    seen.push({headers: Object.fromEntries(req.headers.entries()), body: await req.json()});
    return Response.json({success: true, performed: true, action: 'project-status', effect: 'read-only', project: {projectId: 'port-shadow'}});
  }});
});
afterAll(() => { server.stop(true); rmSync(home, {recursive: true, force: true}); });

const botEnv = (over: Record<string, string> = {}) => ({HOME: home, APP_DATA_DIR: join(home, 'data'), AGENTSTOZ_USE_ENDPOINT: `http://127.0.0.1:${server.port}/api/agentstoz-use/action`,
  AGENTSTOZ_BOT_TOKEN: 'k'.repeat(43), AGENTSTOZ_BOT_ID: 'bot_' + 'a'.repeat(24), AGENTSTOZ_BOT_TOOLSET: 'read', AGENTSTOZ_BOT_SCOPE: 'project:port-shadow',
  AGENTSTOZ_WORKROOM_SESSION_ID: '11111111-1111-4111-8111-111111111111', ...over});
const call = (name: string, args: unknown, env: Record<string, string | undefined>) =>
  handleAgentsToZUseMcpRequest({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}} as any, env) as Promise<any>;

describe('agentstoz_use bot mode', () => {
  test('lists only the bot tools and says so in its instructions', async () => {
    const listed = await handleAgentsToZUseMcpRequest({jsonrpc: '2.0', id: 1, method: 'tools/list'} as any, botEnv()) as any;
    expect(listed.result.tools.map((tool: {name: string}) => tool.name).sort()).toEqual(['agentstoz_use_project_status', 'agentstoz_use_read_project_git', 'agentstoz_use_read_reference']);
    const init = await handleAgentsToZUseMcpRequest({jsonrpc: '2.0', id: 1, method: 'initialize', params: {}} as any, botEnv()) as any;
    expect(init.result.instructions).toContain('port-shadow');
    expect(init.result.instructions).not.toContain('agentstoz_use_get_control_profile');
  });

  test('refuses a tool it does not list and an out-of-scope project without calling the host', async () => {
    seen.length = 0;
    for (const [name, args] of [
      ['agentstoz_use_start_workroom_session', {portId: 'port-shadow', agent: 'claude', surface: 'internal'}],
      ['agentstoz_use_prepare_agent_launch', {}],
      ['agentstoz_use_computer', {action: 'screenshot'}],
      ['agentstoz_use_list_projects', {}],
      ['agentstoz_use_project_status', {portId: 'port-other'}],
      ['agentstoz_use_read_reference', {role: 'ops', query: 'x'}],
    ] as const) {
      const answer = await call(name, args, botEnv());
      expect(answer.result.isError).toBe(true);
    }
    expect(seen).toHaveLength(0);
  });

  test('a call in scope carries the bot token and the caller session, never the profile token', async () => {
    seen.length = 0;
    const answer = await call('agentstoz_use_project_status', {portId: 'port-shadow'}, botEnv());
    expect(answer.result.isError).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers['x-agentstoz-bot']).toBe('k'.repeat(43));
    expect(seen[0]!.headers['x-agentstoz-control-profile']).toBeUndefined();
    expect(seen[0]!.headers['x-agentstoz-caller-session']).toBe('11111111-1111-4111-8111-111111111111');
    expect(seen[0]!.body).toMatchObject({action: 'project-status', portId: 'port-shadow', controllerPortId: 'agentstoz-profile'});
  });

  test('a broken bot setting lists nothing and refuses everything instead of acting as the full MCP', async () => {
    seen.length = 0;
    const env = botEnv({AGENTSTOZ_BOT_TOOLSET: 'general'});
    const listed = await handleAgentsToZUseMcpRequest({jsonrpc: '2.0', id: 1, method: 'tools/list'} as any, env) as any;
    expect(listed.result.tools).toEqual([]);
    expect((await call('agentstoz_use_get_control_profile', {}, env)).result.isError).toBe(true);
    expect((await call('agentstoz_use_prepare_agent_launch', {}, env)).result.isError).toBe(true);
    expect(seen).toHaveLength(0);
  });
});

describe('bot MCP probe', () => {
  const script = (name: string, body: string) => { const path = join(home, name); writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); return path; };
  const server = join(import.meta.dir, '..', 'agentstoz-use-mcp-server.ts');
  const probeEnv = () => ({AGENTSTOZ_BOT_TOKEN: 'k'.repeat(43), AGENTSTOZ_BOT_ID: 'bot_' + 'a'.repeat(24), AGENTSTOZ_BOT_TOOLSET: 'read', AGENTSTOZ_BOT_SCOPE: 'project:port-shadow', APP_DATA_DIR: join(home, 'data')});
  const expected = botMcpToolNames('read', {kind: 'project', projectId: 'port-shadow'});

  test('accepts this MCP server in bot mode', async () => {
    expect(await probeBotMcp(script('current', `exec '${process.execPath}' '${server}'`), probeEnv(), expected)).toEqual({ok: true});
  }, 30_000);

  test('refuses a server that ignores the bot settings (an older binary)', async () => {
    const old = script('old', `unset AGENTSTOZ_BOT_TOKEN AGENTSTOZ_BOT_ID AGENTSTOZ_BOT_TOOLSET AGENTSTOZ_BOT_SCOPE\nexec '${process.execPath}' '${server}'`);
    expect((await probeBotMcp(old, probeEnv(), expected)).ok).toBe(false);
    expect((await probeBotMcp(script('dead', 'exit 3'), probeEnv(), expected)).ok).toBe(false);
    expect((await probeBotMcp(join(home, 'missing'), probeEnv(), expected)).ok).toBe(false);
  }, 30_000);
});
