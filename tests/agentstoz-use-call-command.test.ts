import {describe, expect, test} from 'bun:test';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  agentsToZUseCallSubcommand,
  agentsToZUseShellSkill,
  runAgentsToZUseCallCommand,
  type AgentsToZUseCallDependencies,
} from '../src/agentstozUseCallCommand';
import {AGENTSTOZ_USE_MCP_TOOLS} from '../agentstoz-use-mcp-server';
import {readAgentsToZCallReceipt} from '../src/agentstozCallReceipts';

const LAUNCHER = '/Users/someone/.agentstoz/bin/agentstoz-use-mcp';

function harness(reply: (request: {method: string; params?: Record<string, unknown>}) => Record<string, unknown> | null, stdin = '') {
  const requests: Array<{method: string; params?: Record<string, unknown>}> = [];
  const out: string[] = [], err: string[] = [];
  const deps: AgentsToZUseCallDependencies = {
    async handle(request) {
      requests.push(request);
      if (request.method === 'initialize') return {jsonrpc: '2.0', id: 1, result: {protocolVersion: '2024-11-05', instructions: 'Follow the AgentsToZ rules.'}};
      if (request.method === 'notifications/initialized') return null;
      return reply(request);
    },
    launcherPath: LAUNCHER,
    readStdin: async () => stdin,
    write: async text => { out.push(text); },
    writeError: async text => { err.push(text); },
  };
  return {deps, requests, stdout: () => out.join(''), stderr: () => err.join('')};
}

const textResult = (text: string, isError = false) => ({jsonrpc: '2.0', id: 2, result: {content: [{type: 'text', text}], isError}});

describe('agentstoz-use call', () => {
  test('initializes as its own client, sends one tools/call and prints the tool text', async () => {
    const h = harness(() => textResult('{"success":true,"projects":[]}'));
    expect(await runAgentsToZUseCallCommand(['call', 'agentstoz_use_list_projects', '{"limit":5}'], h.deps)).toBe(0);
    expect(h.requests.map(r => r.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
    expect((h.requests[0]!.params!.clientInfo as {name: string}).name).toBe('agentstoz-call');
    expect(h.requests[2]!.params).toEqual({name: 'agentstoz_use_list_projects', arguments: {limit: 5}});
    expect(h.stdout()).toBe('{"success":true,"projects":[]}\n');
    expect(h.stderr()).toBe('');
  });

  test('omitted arguments are an empty object; "-" reads them from standard input', async () => {
    const empty = harness(() => textResult('ok'));
    expect(await runAgentsToZUseCallCommand(['call', 'agentstoz_use_get_control_profile'], empty.deps)).toBe(0);
    expect(empty.requests[2]!.params!.arguments).toEqual({});

    const piped = harness(() => textResult('ok'), `{"targetAlias":"O'Neil USE"}\n`);
    expect(await runAgentsToZUseCallCommand(['call', 'agentstoz_use_resolve_target', '-'], piped.deps)).toBe(0);
    expect(piped.requests[2]!.params!.arguments).toEqual({targetAlias: "O'Neil USE"});
  });

  test('a tool error exits 1 and keeps the tool JSON on standard output', async () => {
    const h = harness(() => textResult('{"success":false,"error":"Unknown AgentsToZ USE tool."}', true));
    expect(await runAgentsToZUseCallCommand(['call', 'agentstoz_use_nothing', '{}'], h.deps)).toBe(1);
    expect(JSON.parse(h.stdout()).error).toBe('Unknown AgentsToZ USE tool.');
  });

  test('a JSON-RPC error or no answer exits 1 with the error as JSON', async () => {
    const rpc = harness(() => ({jsonrpc: '2.0', id: 2, error: {code: -32602, message: 'Invalid params'}}));
    expect(await runAgentsToZUseCallCommand(['call', 'agentstoz_use_list_projects'], rpc.deps)).toBe(1);
    expect(JSON.parse(rpc.stdout())).toEqual({error: {code: -32602, message: 'Invalid params'}});

    const silent = harness(() => null);
    expect(await runAgentsToZUseCallCommand(['call', 'agentstoz_use_list_projects'], silent.deps)).toBe(1);
    expect(JSON.parse(silent.stdout()).error.message).toContain('did not answer');
  });

  test('a wrong command line exits 2 before the server sees anything', async () => {
    for (const argv of [
      [], ['help'], ['call'], ['call', 'Bad-Name'], ['call', 'agentstoz_use_x', '{bad'], ['call', 'agentstoz_use_x', '[1]'],
      ['call', 'agentstoz_use_x', '"text"'], ['call', 'agentstoz_use_x', '{}', 'extra'], ['tools', 'a', 'b'], ['instructions', 'x'], ['skill', 'x'],
      ['call', '--client'], ['call', '--client', 'Grok Bot', 'agentstoz_use_x'], ['call', '--client', 'grok-bot'], ['call', 'agentstoz_use_x', '--client', 'grok-bot'],
      ['skill', '--client'], ['skill', '--client', 'Grok Bot'], ['skill', '--client', 'grok-bot', 'extra'], ['skill', 'grok-bot'],
    ]) {
      const h = harness(() => textResult('unexpected'));
      expect(await runAgentsToZUseCallCommand(argv, h.deps)).toBe(2);
      expect(h.requests).toEqual([]);
      expect(h.stderr()).toContain(`${LAUNCHER} call [--client <name>] <tool>`);
    }
  });

  test('--client keeps a display-only receipt of the call, and only when it is given', async () => {
    const receipts: Array<{client: string; tool: string; ok: boolean}> = [];
    const withClient = (reply: Parameters<typeof harness>[0]) => {
      const h = harness(reply);
      h.deps.recordCall = async receipt => { receipts.push(receipt); };
      return h;
    };
    const ok = withClient(() => textResult('{"success":true}'));
    expect(await runAgentsToZUseCallCommand(['call', '--client', 'grok-bot', 'agentstoz_use_get_control_profile', '{}'], ok.deps)).toBe(0);
    expect(ok.requests[2]!.params).toEqual({name: 'agentstoz_use_get_control_profile', arguments: {}});
    const failed = withClient(() => textResult('{"success":false}', true));
    expect(await runAgentsToZUseCallCommand(['call', '--client', 'grok-bot', 'agentstoz_use_list_projects'], failed.deps)).toBe(1);
    const silent = withClient(() => null);
    expect(await runAgentsToZUseCallCommand(['call', '--client', 'grok-bot', 'agentstoz_use_list_projects'], silent.deps)).toBe(1);
    const anonymous = withClient(() => textResult('{"success":true}'));
    expect(await runAgentsToZUseCallCommand(['call', 'agentstoz_use_list_projects'], anonymous.deps)).toBe(0);
    expect(receipts).toEqual([
      {client: 'grok-bot', tool: 'agentstoz_use_get_control_profile', ok: true},
      {client: 'grok-bot', tool: 'agentstoz_use_list_projects', ok: false},
      {client: 'grok-bot', tool: 'agentstoz_use_list_projects', ok: false},
    ]);

    // A receipt that cannot be written never changes what the call answers.
    const broken = harness(() => textResult('{"success":true}'));
    broken.deps.recordCall = async () => { throw new Error('disk full'); };
    expect(await runAgentsToZUseCallCommand(['call', '--client', 'grok-bot', 'agentstoz_use_list_projects'], broken.deps)).toBe(0);
    expect(broken.stdout()).toBe('{"success":true}\n');
  });

  test('arguments over 256 KiB are refused', async () => {
    const h = harness(() => textResult('unexpected'), JSON.stringify({text: 'x'.repeat(256 * 1024)}));
    expect(await runAgentsToZUseCallCommand(['call', 'agentstoz_use_x', '-'], h.deps)).toBe(2);
    expect(h.stderr()).toContain('256 KiB');
  });

  test('tools lists one line per tool and shows one schema by name', async () => {
    const tools = [
      {name: 'agentstoz_use_a', description: 'First sentence. Second sentence.', inputSchema: {type: 'object'}},
      {name: 'agentstoz_use_b', description: 'Only line', inputSchema: {type: 'object', properties: {x: {type: 'string'}}}},
    ];
    const list = harness(() => ({jsonrpc: '2.0', id: 2, result: {tools}}));
    expect(await runAgentsToZUseCallCommand(['tools'], list.deps)).toBe(0);
    expect(list.stdout()).toBe('agentstoz_use_a\tFirst sentence.\nagentstoz_use_b\tOnly line\n');

    const one = harness(() => ({jsonrpc: '2.0', id: 2, result: {tools}}));
    expect(await runAgentsToZUseCallCommand(['tools', 'agentstoz_use_b'], one.deps)).toBe(0);
    expect(JSON.parse(one.stdout())).toEqual(tools[1]);

    const missing = harness(() => ({jsonrpc: '2.0', id: 2, result: {tools}}));
    expect(await runAgentsToZUseCallCommand(['tools', 'agentstoz_use_c'], missing.deps)).toBe(1);
    expect(JSON.parse(missing.stdout()).error.code).toBe('UNKNOWN_TOOL');
  });

  test('instructions prints what initialize hands every connected AI', async () => {
    const h = harness(() => null);
    expect(await runAgentsToZUseCallCommand(['instructions'], h.deps)).toBe(0);
    expect(h.stdout()).toBe('Follow the AgentsToZ rules.\n');
  });

  test('the shell skill names this Mac\'s launcher and keeps the rules that stop an agent acting on its own', () => {
    const skill = agentsToZUseShellSkill(LAUNCHER);
    expect(skill).toContain(`cd / && '${LAUNCHER}' call <tool> '<JSON arguments>'`);
    expect(skill).toContain(`cd / && '${LAUNCHER}' instructions`);
    for (const rule of ['agentstoz_use_get_control_profile', 'agentstoz_use_resolve_target', 'agentstoz_use_prepare_agent_launch',
      'Never send again a request whose outcome is unknown', "need the person's approval", 'Slack, email, X, a webhook']) {
      expect(skill).toContain(rule);
    }
  });

  test('a skill for one client puts its label on every call line', () => {
    const skill = agentsToZUseShellSkill(LAUNCHER, {client: 'grok-bot'});
    expect(skill).toContain(`cd / && '${LAUNCHER}' call --client grok-bot <tool> '<JSON arguments>'`);
    expect(skill).toContain(`cd / && '${LAUNCHER}' call --client grok-bot <tool> - <<'JSON'`);
    expect(skill).toContain(`cd / && '${LAUNCHER}' tools lists the tools`);
    expect(skill).toContain('with only {targetAlias: the name the person used}');
    expect(skill).toContain('Use agentstoz_use_project_status with the project ID as portId');
    expect(skill).toContain('agentstoz_use_managed_sessions with the same portId for numbered sessions');
    expect(skill).toContain('A recent observation alone does not confirm an open window');
    expect(skill).toContain('For an external row with canFollowUp=true');
    expect(skill).toContain('use agentstoz_use_managed_session_followup with operation=send');
    expect(skill).toContain('Read operation=result with the same IDs');
    expect(skill).toContain('Each session row names its sendTool');
    expect(skill).toContain('Never retry it through the other tool.');
    expect(skill).toContain('For route.surface "mcp", use agentstoz_use_managed_session_message');
    expect(skill).not.toContain(`'${LAUNCHER}' call <tool>`);
    expect(() => agentsToZUseShellSkill(LAUNCHER, {client: 'Grok Bot'})).toThrow();
  });

  // Regression (2026-11-08 audit): `skill` refused every argument, so a Bot that lost its skill and printed it again got
  // call lines without `--client grok-bot` — its calls left no receipt and the row never said 「확인됨」 again.
  test('skill --client prints the same skill with the label on every call line, and says how to print it again', async () => {
    const labelled = harness(() => null);
    expect(await runAgentsToZUseCallCommand(['skill', '--client', 'grok-bot'], labelled.deps)).toBe(0);
    expect(labelled.requests).toEqual([]);
    expect(labelled.stdout()).toBe(`${agentsToZUseShellSkill(LAUNCHER, {client: 'grok-bot'})}\n`);
    expect(labelled.stdout()).toContain(`cd / && '${LAUNCHER}' call --client grok-bot <tool> '<JSON arguments>'`);
    expect(labelled.stdout()).toContain(`cd / && '${LAUNCHER}' skill --client grok-bot prints these instructions again`);
    // The first line is the marker the app's update check looks for (src/grokBotConnection.ts), with or without a label.
    expect(labelled.stdout().split('\n')[0]).toBe('# AgentsToZ on this Mac');

    const plain = harness(() => null);
    expect(await runAgentsToZUseCallCommand(['skill'], plain.deps)).toBe(0);
    expect(plain.stdout().split('\n')[0]).toBe('# AgentsToZ on this Mac');
    expect(plain.stdout()).toContain(`cd / && '${LAUNCHER}' skill prints these instructions again`);
    expect(plain.stdout()).not.toContain('--client');

    const usage = harness(() => null);
    expect(await runAgentsToZUseCallCommand(['skill', 'x'], usage.deps)).toBe(2);
    expect(usage.stderr()).toContain(`${LAUNCHER} skill [--client <name>]`);
  });

  test('a named skill guides read-only project discovery and exact OPS routing separately', () => {
    const plain = agentsToZUseShellSkill(LAUNCHER);
    expect(plain.split('\n')[0]).toBe('# AgentsToZ on this Mac');
    const named = agentsToZUseShellSkill(LAUNCHER, {deviceName: '아젠투지 3호'});
    expect(named.split('\n')[0]).toBe('# AgentsToZ on 아젠투지 3호');
    expect(named).toContain('choose "아젠투지 3호"');
    expect(named).toContain('begin with read-only discovery from the already verified AgentsToZ connection on the current computer');
    expect(named).toContain('only if the intended project or session remains ambiguous');
    for (const skill of [plain, named]) {
      for (const step of ['agentstoz_use_find_project_devices', 'allChecked=false', 'agentstoz_use_team_remote_devices', 'agentstoz_use_team_remote_projects',
        'This read starts no AI', 'A match confirms registration, not an open session',
        'asks to see projects without naming one, call agentstoz_use_list_projects',
        'asks for projects across devices', 'managed_sessions reports truncated=true', 'reason from unavailableDevices',
        'which is distinct from the Teams route', 'Never pass a project ID or session number from another device',
        'agentstoz_use_list_ops_devices', 'agentstoz_use_submit_ops_request {endpointId, requestId (a new UUID), text}',
        'agentstoz_use_wait_ops_request {endpointId, requestId}', 'agentstoz_use_get_ops_request_result with the same IDs',
        'Never send it again under a new requestId', 'agentstoz_use_ask_community_ops {fanoutId (a new UUID), question}',
        'agentstoz_use_wait_community_ops', 'Report each Mac\'s answer separately', 'Only when the person asks for another Mac']) {
        expect(skill).toContain(step);
      }
    }
    for (const bad of ['', 'a"b', 'line\nbreak', 'x'.repeat(41)]) expect(() => agentsToZUseShellSkill(LAUNCHER, {deviceName: bad})).toThrow();
  });

  // Regression (2026-11-08 review): the Mac-named skill said `skill --client grok-bot` «prints these instructions again»,
  // but that output names no Mac. A Bot that saved it over its skill lost «choose "<Mac>"»,
  // so on a Bot that runs commands on several computers the next command could go to another one.
  test('a skill says it can be printed again only when that command prints the very same skill', () => {
    for (const options of [{}, {client: 'grok-bot'}, {deviceName: '아젠투지 3호'}, {client: 'grok-bot', deviceName: '아젠투지 3호'}]) {
      const skill = agentsToZUseShellSkill(LAUNCHER, options);
      // What `skill` / `skill --client <name>` prints: the launcher knows the label it is given, never the Mac's name.
      const reprint = agentsToZUseShellSkill(LAUNCHER, 'client' in options ? {client: options.client} : {});
      if ('deviceName' in options) {
        expect(skill).not.toContain('prints these instructions again');
        expect(skill).toContain('prints these instructions without the Mac name "아젠투지 3호". Never save that over this skill');
      } else {
        expect(skill).toContain('prints these instructions again');
        expect(reprint).toBe(skill);
      }
    }
  });

  test('only the five subcommands are recognised', () => {
    expect(['call', 'tools', 'instructions', 'skill', 'dot'].map(agentsToZUseCallSubcommand)).toEqual(['call', 'tools', 'instructions', 'skill', 'dot']);
    for (const other of ['cli', 'cli-exec', 'git-credential', '', undefined, 'CALL']) expect(agentsToZUseCallSubcommand(other)).toBeNull();
  });
});

describe('agentstoz-use-mcp-server one-shot commands', () => {
  const server = join(import.meta.dir, '..', 'agentstoz-use-mcp-server.ts');
  async function run(args: string[], env: Record<string, string>) {
    const child = Bun.spawn([process.execPath, server, ...args], {cwd: '/', stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', env: {...process.env, APP_DATA_DIR: '', ...env}});
    const timer = setTimeout(() => child.kill(), 20_000);
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    clearTimeout(timer);
    return {stdout, stderr, exit};
  }

  test('call reaches the host through the same handler as a connected MCP client', async () => {
    const actions: string[] = [];
    const host = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(req) {
      const body = await req.json() as {action?: string};
      actions.push(String(body.action));
      return Response.json({success: true, performed: true, action: 'list-projects', effect: 'read-only', projectCount: 0, projects: []});
    }});
    try {
      const env = {AGENTSTOZ_USE_ENDPOINT: `http://127.0.0.1:${host.port}/api/agentstoz-use/action`, AGENTSTOZ_CONTROLLER_PORT_ID: 'fixture-controller'};
      const ok = await run(['call', 'agentstoz_use_list_projects', '{}'], env);
      expect(ok.exit).toBe(0);
      expect(JSON.parse(ok.stdout)).toMatchObject({success: true, action: 'list-projects', projects: []});
      expect(actions).toEqual(['list-projects']);

      const unknown = await run(['call', 'agentstoz_use_no_such_tool', '{}'], env);
      expect(unknown.exit).toBe(1);
      expect(JSON.parse(unknown.stdout).success).toBe(false);
      expect(actions).toEqual(['list-projects']);
    } finally { host.stop(true); }
  }, 30_000);

  test('call --client writes its receipt where the app reads it', async () => {
    const appData = mkdtempSync(join(tmpdir(), 'agentstoz-call-appdata-'));
    const host = Bun.serve({hostname: '127.0.0.1', port: 0, fetch: () => Response.json({success: true, performed: true, action: 'list-projects', effect: 'read-only', projectCount: 0, projects: []})});
    try {
      const env = {APP_DATA_DIR: appData, AGENTSTOZ_USE_ENDPOINT: `http://127.0.0.1:${host.port}/api/agentstoz-use/action`, AGENTSTOZ_CONTROLLER_PORT_ID: 'fixture-controller'};
      const ok = await run(['call', '--client', 'grok-bot', 'agentstoz_use_list_projects', '{}'], env);
      expect(ok.exit).toBe(0);
      const receipt = readAgentsToZCallReceipt(appData, 'grok-bot');
      expect(receipt).toMatchObject({tool: 'agentstoz_use_list_projects', ok: true});
      expect(Date.now() - Date.parse(receipt!.at)).toBeLessThan(60_000);
      expect(readAgentsToZCallReceipt(appData, 'other')).toBeNull();
    } finally { host.stop(true); rmSync(appData, {recursive: true, force: true}); }
  }, 30_000);

  test('tools, instructions and skill need no host', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agentstoz-call-home-'));
    try {
      const env = {HOME: home, AGENTSTOZ_USE_ENDPOINT: 'http://127.0.0.1:9/unreachable'};
      const tools = await run(['tools'], env);
      expect(tools.exit).toBe(0);
      expect(tools.stdout.trim().split('\n')).toHaveLength(AGENTSTOZ_USE_MCP_TOOLS.length);

      const instructions = await run(['instructions'], env);
      expect(instructions.exit).toBe(0);
      expect(instructions.stdout).toContain('agentstoz_use_get_control_profile');

      const skill = await run(['skill'], env);
      expect(skill.exit).toBe(0);
      expect(skill.stdout).toContain(`'${join(home, '.agentstoz', 'bin', 'agentstoz-use-mcp')}' call <tool>`);
      const labelled = await run(['skill', '--client', 'grok-bot'], env);
      expect(labelled.exit).toBe(0);
      expect(labelled.stdout).toContain(`'${join(home, '.agentstoz', 'bin', 'agentstoz-use-mcp')}' call --client grok-bot <tool>`);

      const usage = await run(['call'], env);
      expect(usage.exit).toBe(2);
      expect(usage.stderr).toContain('call [--client <name>] <tool>');
    } finally { rmSync(home, {recursive: true, force: true}); }
  }, 60_000);
});
