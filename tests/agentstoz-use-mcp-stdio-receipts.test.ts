import {afterEach, expect, test} from 'bun:test';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {AGENTSTOZ_CALL_RECEIPTS_FILE, readAgentsToZCallFailure, readAgentsToZCallReceipt} from '../src/agentstozCallReceipts';
import {hermesBotClientLabel, hermesProfileFromHome, hermesStdioReceiptClient} from '../src/hermesBotClient';
import {stdioCallReceipt} from '../src/agentstozStdioCallReceipt';

/** The stdio server's call receipts for a Hermes bot (docs/plans/hermes-bot-connect-2026-12-21/PLAN.md §3). Fake HOME only. */
const homes: string[] = [], servers: Array<{stop(force?: boolean): void}> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
  for (const home of homes.splice(0)) rmSync(home, {recursive: true, force: true});
});

test('a Hermes profile maps to one receipt label that the receipt rule accepts', () => {
  expect(hermesBotClientLabel('default')).toBe('hermes-bot-default');
  expect(hermesBotClientLabel('work-2')).toBe('hermes-bot-work-2');
  const hashed = hermesBotClientLabel('my_bot');
  expect(hashed).toMatch(/^hermes-bot--[0-9a-f]{16}$/);
  expect(hermesBotClientLabel('a'.repeat(30))).toMatch(/^hermes-bot--[0-9a-f]{16}$/);
  expect(hermesBotClientLabel('a'.repeat(29))).toBe(`hermes-bot-${'a'.repeat(29)}`);
  for (const label of [hashed, hermesBotClientLabel('a'.repeat(29))]) expect(label).toMatch(/^[a-z][a-z0-9-]{0,39}$/);
  expect(() => hermesBotClientLabel('Bad')).toThrow();
  expect(() => hermesBotClientLabel('../x')).toThrow();
});

test('only this Mac’s Hermes homes name a bot, and only the runtime client counts', () => {
  const home = '/Users/someone';
  expect(hermesProfileFromHome(`${home}/.hermes`, home)).toBe('default');
  expect(hermesProfileFromHome(`${home}/.hermes/`, home)).toBe('default');
  expect(hermesProfileFromHome(`${home}/.hermes/profiles/work`, home)).toBe('work');
  expect(hermesProfileFromHome(`${home}/.hermes/profiles/default`, home)).toBeNull();
  expect(hermesProfileFromHome(`${home}/.hermes/profiles/work/sub`, home)).toBeNull();
  expect(hermesProfileFromHome('/tmp/elsewhere', home)).toBeNull();
  expect(hermesProfileFromHome(undefined, home)).toBeNull();
  expect(hermesStdioReceiptClient('hermes-agent', {HERMES_HOME: `${home}/.hermes/profiles/work`}, home)).toBe('hermes-bot-work');
  // The add/test probe lists tools only; any other client is not a Hermes bot.
  expect(hermesStdioReceiptClient('hermes-probe', {HERMES_HOME: `${home}/.hermes`}, home)).toBeNull();
  expect(hermesStdioReceiptClient('claude-code', {HERMES_HOME: `${home}/.hermes`}, home)).toBeNull();
});

test('a tool answer is a success only when it carries no error', () => {
  const call = {method: 'tools/call', params: {name: 'agentstoz_use_list_projects', arguments: {}}};
  expect(stdioCallReceipt(call, {result: {content: [], isError: false}})).toEqual({tool: 'agentstoz_use_list_projects', ok: true});
  expect(stdioCallReceipt(call, {result: {content: [], isError: true}})).toEqual({tool: 'agentstoz_use_list_projects', ok: false});
  expect(stdioCallReceipt(call, {error: {code: -32603}})).toEqual({tool: 'agentstoz_use_list_projects', ok: false});
  expect(stdioCallReceipt({method: 'tools/list'}, {result: {tools: []}})).toBeNull();
  expect(stdioCallReceipt({method: 'tools/call', params: {name: 'Bad Name'}}, {result: {}})).toBeNull();
});

function startMcp(env: Record<string, string>) {
  const child = Bun.spawn([process.execPath, resolve(import.meta.dir, '..', 'agentstoz-use-mcp-server.ts')], {
    cwd: resolve(import.meta.dir, '..'), env: {...process.env, CODEX_THREAD_ID: '', ...env}, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  });
  const waiters = new Map<number, (value: any) => void>(), received = new Map<number, any>();
  const reading = (async () => {
    const decoder = new TextDecoder(); let buffer = '';
    for await (const chunk of child.stdout) {
      buffer += decoder.decode(chunk, {stream: true});
      for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
        const value = JSON.parse(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1);
        received.set(value.id, value); waiters.get(value.id)?.(value); waiters.delete(value.id);
      }
    }
  })();
  const write = (request: Record<string, unknown>) => child.stdin.write(`${JSON.stringify({jsonrpc: '2.0', ...request})}\n`);
  const read = (id: number) => received.has(id) ? Promise.resolve(received.get(id)) : new Promise<any>(done => waiters.set(id, done));
  return {child, write, read, reading};
}

test('the stdio server keeps a Hermes bot’s last call — success and failure — and nothing for other clients', async () => {
  const home = mkdtempSync(join(tmpdir(), 'hermes-bot-stdio-')); homes.push(home);
  const appData = join(home, 'app-data'); mkdirSync(appData, {recursive: true});
  let fail = false;
  const server = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(request) {
    const body: any = await request.json();
    if (body.action !== 'list-projects') return Response.json({success: true, performed: true});
    return fail ? Response.json({success: false, error: '목록을 읽지 못했습니다.'}, {status: 500})
      : Response.json({success: true, performed: true, action: 'list-projects', projectCount: 0, projects: []});
  }});
  servers.push(server);
  const env = {HOME: home, APP_DATA_DIR: appData, AGENTSTOZ_CONTROLLER_PORT_ID: 'fixture-controller',
    AGENTSTOZ_USE_ENDPOINT: `http://127.0.0.1:${server.port}/api/agentstoz-use/action`};
  const label = 'hermes-bot-work';

  // The add probe: tools/list only, never a receipt.
  const probe = startMcp({...env, HERMES_HOME: join(home, '.hermes', 'profiles', 'work')});
  probe.write({id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'hermes-probe', version: '0.1'}}});
  await probe.read(1);
  probe.write({id: 2, method: 'tools/call', params: {name: 'agentstoz_use_list_projects', arguments: {}}});
  await probe.read(2);
  probe.child.stdin.end(); await probe.child.exited; await probe.reading;
  expect(existsSync(join(appData, AGENTSTOZ_CALL_RECEIPTS_FILE))).toBe(false);

  const mcp = startMcp({...env, HERMES_HOME: join(home, '.hermes', 'profiles', 'work')});
  mcp.write({id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'hermes-agent', version: '1.0.7'}}});
  await mcp.read(1);
  mcp.write({id: 2, method: 'tools/call', params: {name: 'agentstoz_use_list_projects', arguments: {}}});
  expect((await mcp.read(2)).result.isError).toBe(false);
  expect(readAgentsToZCallReceipt(appData, label)).toMatchObject({tool: 'agentstoz_use_list_projects', ok: true});
  fail = true;
  mcp.write({id: 3, method: 'tools/call', params: {name: 'agentstoz_use_list_projects', arguments: {}}});
  expect((await mcp.read(3)).result.isError).toBe(true);
  // A failure never undoes the success; it is kept beside it.
  expect(readAgentsToZCallReceipt(appData, label)?.ok).toBe(true);
  expect(readAgentsToZCallFailure(appData, label)).toMatchObject({tool: 'agentstoz_use_list_projects', ok: false});
  mcp.child.stdin.end(); expect(await mcp.child.exited).toBe(0); await mcp.reading;
  const file = JSON.parse(readFileSync(join(appData, AGENTSTOZ_CALL_RECEIPTS_FILE), 'utf8'));
  expect(Object.keys(file.clients)).toEqual([label]);
  // Arguments and results never reach the receipt.
  expect(JSON.stringify(file)).not.toContain('목록을 읽지 못했습니다');
}, 60_000);
