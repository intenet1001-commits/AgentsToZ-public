#!/usr/bin/env bun
/**
 * LIVE check for 팀 작전 model/effort auto (MCP 1.160.0, docs/plans/teams-effort-auto-2026-12-20.md) on the INSTALLED app.
 * For the coordinator to run by hand, on purpose — never from tests or CI. It starts ONE cheap Workroom member, so it costs a
 * little of that AI's usage.
 *
 *   bun scripts/check-teams-effort-auto-live.ts --port <registered portId> [--agent codex|claude|hermes|agy] [--base <checkout>]
 *       [--launcher ~/.agentstoz/bin/agentstoz-use-mcp] [--timeout-s 300] --run
 *
 * Without --run it only prints the MCP sequence it would send. With --run, over the installed MCP server (stdio, the fixed
 * launcher) it:
 *   1. checks the server is contract >= 1.160.0 and team_member offers operation phase;
 *   2. create_team: one fresh internal member, model 'auto', no effort (= 「에포트 자동」), a read-only one-line task;
 *   3. read_team until the member Workroom runs and prints its starting setting (model/effort + sources + autoModel);
 *   4. wait_team until it settles (reported) so its CLI is idle at an empty composer;
 *   5. team_member operation phase 'handoff' — prints the switch receipt (applied/held with next-request timing, or the
 *      refusal code and the kept setting);
 *   6. read_team again — prints setting (effortSource leader, appliesFrom next-request when applied);
 *   7. close_team (always attempted once the team exists).
 * The project must have no tracked uncommitted changes (create_team refuses otherwise). Nothing here pushes or merges.
 */
import {homedir} from 'node:os';
import {join} from 'node:path';

const argv = process.argv.slice(2);
const flag = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const run = argv.includes('--run');
const port = flag('port');
const agent = flag('agent') ?? 'codex';
const base = flag('base');
const launcher = flag('launcher') ?? join(homedir(), '.agentstoz', 'bin', 'agentstoz-use-mcp');
const timeoutS = Number(flag('timeout-s') ?? 300);
if (!port || !['codex', 'claude', 'hermes', 'agy'].includes(agent) || !Number.isFinite(timeoutS) || timeoutS < 30) {
  console.error('usage: bun scripts/check-teams-effort-auto-live.ts --port <portId> [--agent codex|claude|hermes|agy] [--base <checkout>] [--launcher <path>] [--timeout-s 300] --run');
  process.exit(2);
}
const stamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
const task = 'Read-only check: read README.md (or the top-level file list) and report one line about what this project is. Do not edit, create or commit any file. Then report done with agentstoz_use_report_team_task.';
const createArgs = {portId: port, requestId: `live-effort-auto-${stamp}`, title: 'LIVE 모델·에포트 자동 점검', goal: 'scratch: 팀원 시작 모델·에포트와 단계 전환 영수증 확인',
  ...(base ? {baseCheckout: base} : {}),
  members: [{agent, surface: 'internal', model: 'auto', task, ...(agent === 'hermes' ? {hermesVariant: 'default'} : {})}]};
const plan = [
  ['initialize + tools/list', 'contract >= 1.160.0; team_member.operation includes phase'],
  ['agentstoz_use_create_team', createArgs],
  ['agentstoz_use_read_team (poll)', {teamId: '<team>'}],
  ['agentstoz_use_wait_team (until settled)', {teamId: '<team>', until: 'all', timeoutMs: 45000}],
  ['agentstoz_use_team_member', {teamId: '<team>', memberId: 'm1', operation: 'phase', phase: 'handoff', requestId: `live-phase-${stamp}`}],
  ['agentstoz_use_read_team', {teamId: '<team>'}],
  ['agentstoz_use_close_team', {teamId: '<team>'}],
] as const;
if (!run) {
  console.log('Dry run (add --run to execute on the installed app). MCP sequence:');
  for (const [step, args] of plan) console.log(`- ${step}: ${typeof args === 'string' ? args : JSON.stringify(args)}`);
  process.exit(0);
}

const child = Bun.spawn([launcher], {stdin: 'pipe', stdout: 'pipe', stderr: 'inherit'});
const pending = new Map<number, (message: any) => void>();
let nextId = 1;
void (async () => {
  const decoder = new TextDecoder(); let buffer = '';
  for await (const chunk of child.stdout) {
    buffer += decoder.decode(chunk, {stream: true});
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1);
      if (!line) continue;
      try { const message = JSON.parse(line); pending.get(message.id)?.(message); pending.delete(message.id); } catch { /* not ours */ }
    }
  }
})();
const rpc = (method: string, params: unknown, ms = 120_000): Promise<any> => new Promise((resolve, reject) => {
  const id = nextId++;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method}: no answer in ${ms} ms`)); }, ms);
  pending.set(id, message => { clearTimeout(timer); message.error ? reject(new Error(`${method}: ${JSON.stringify(message.error)}`)) : resolve(message.result); });
  child.stdin.write(`${JSON.stringify({jsonrpc: '2.0', id, method, params})}\n`);
});
const call = async (name: string, args: Record<string, unknown>, ms = 200_000) => {
  const result = await rpc('tools/call', {name, arguments: args}, ms);
  const body = result?.structuredContent ?? (() => { try { return JSON.parse(result?.content?.[0]?.text ?? 'null'); } catch { return result?.content?.[0]?.text; } })();
  if (result?.isError) throw new Error(`${name} failed: ${JSON.stringify(body).slice(0, 1500)}`);
  return body;
};
const show = (label: string, value: unknown) => console.log(`\n== ${label}\n${JSON.stringify(value, null, 2)}`);
const memberOf = (body: any) => (body?.team ?? body)?.members?.find((member: any) => member.id === 'm1');
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const cmp = (a: string, b: string) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0); return 0; };

let teamId: string | null = null, failed = false;
try {
  const init = await rpc('initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'check-teams-effort-auto-live', version: '1'}});
  child.stdin.write(`${JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'})}\n`);
  const version = String(init?.serverInfo?.version ?? '').split('+')[0]!;
  const tools = (await rpc('tools/list', {})).tools as any[];
  const operations = tools.find(tool => tool.name === 'agentstoz_use_team_member')?.inputSchema?.properties?.operation?.enum ?? [];
  show('server', {version: init?.serverInfo?.version, phaseOperation: operations.includes('phase')});
  if (!version || cmp(version, '1.160.0') < 0 || !operations.includes('phase')) throw new Error('The installed MCP server predates 1.160.0 (team_member phase). Install a build with this branch first.');
  const created = await call('agentstoz_use_create_team', createArgs);
  teamId = created?.team?.id ?? null;
  if (!teamId) throw new Error(`create_team returned no team: ${JSON.stringify(created).slice(0, 1500)}`);
  show('created · m1 starting setting', {teamId, state: memberOf(created)?.state, model: memberOf(created)?.model, setting: memberOf(created)?.setting, error: memberOf(created)?.error});
  const deadline = Date.now() + timeoutS * 1000;
  let member: any = null;
  while (Date.now() < deadline) {
    member = memberOf(await call('agentstoz_use_read_team', {teamId}));
    if (member?.session === 'running' && member?.setting?.effortFrom && member.setting.effortFrom !== 'team-record') break;
    if (member && ['failed', 'exited', 'unknown'].includes(member.state)) break;
    await sleep(5_000);
  }
  show('read_team · m1 observed start (model/effort as its CLI shows them)', {state: member?.state, session: member?.session, setting: member?.setting});
  while (Date.now() < deadline) {
    const waited = await call('agentstoz_use_wait_team', {teamId, until: 'all', timeoutMs: 45_000}, 60_000);
    member = memberOf(waited);
    if (member && !['starting', 'working'].includes(member.state)) break;
  }
  show('wait_team · m1 settled', {state: member?.state, report: member?.report});
  const phase = await call('agentstoz_use_team_member', {teamId, memberId: 'm1', operation: 'phase', phase: 'handoff', requestId: `live-phase-${stamp}`});
  show('team_member phase handoff · switch receipt', phase);
  const after = memberOf(await call('agentstoz_use_read_team', {teamId}));
  show('read_team · m1 after the phase boundary', {setting: after?.setting});
  if (!['applied', 'held'].includes(phase?.outcome)) { failed = true; console.log(`\nSwitch not applied (${phase?.receipt?.code}): the old setting was kept — see note above.`); }
  else if (after?.setting?.effortSource !== 'leader' || after?.setting?.appliesFrom !== 'next-request') { failed = true; console.log('\nread_team did not show the leader source / next-request timing.'); }
} catch (error) {
  failed = true; console.error(`\nLIVE check failed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  if (teamId) {
    try { show('close_team', await call('agentstoz_use_close_team', {teamId})); }
    catch (error) { failed = true; console.error(`close_team failed — close ${teamId} by hand: ${error instanceof Error ? error.message : error}`); }
  }
  child.stdin.end(); child.kill();
}
console.log(failed ? '\nRESULT: FAIL (read the output above)' : '\nRESULT: PASS');
process.exit(failed ? 1 : 0);
