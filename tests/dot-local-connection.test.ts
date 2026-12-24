import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {activeDotProfile, manageDotLocal, recordDotUse} from '../src/dotLocalConnection';
import {runAgentsToZUseCallCommand} from '../src/agentstozUseCallCommand';
import {matchHelpdeskDevGuide} from '../src/helpdeskDevGuides';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });

function fixture(platform: NodeJS.Platform = 'darwin') {
  const dir = mkdtempSync(join(tmpdir(), 'dot-local-'));
  dirs.push(dir);
  const ctx = {dir, profileId: crypto.randomUUID() as string | null, launcherReady: true, platform};
  const status = () => manageDotLocal(ctx, {operation: 'status'});
  const connect = () => manageDotLocal(ctx, {operation: 'connect', revision: status().revision});
  const disconnect = () => manageDotLocal(ctx, {operation: 'disconnect', revision: status().revision});
  return {ctx, status, connect, disconnect};
}

test('connection is device-local, persists, requires a successful use and cannot be revived with stale input', () => {
  const f = fixture(), other = fixture('win32');
  const before = f.status();
  expect(before.state).toBe('off');
  const first = f.connect();
  expect(first.state).toBe('pending');
  expect(first.setup).toContain('cd / && "$HOME/.agentstoz/bin/agentstoz-use-mcp" dot ' + first.revision);
  expect(first.setup).not.toContain(f.ctx.profileId!);
  expect(other.connect().setup).toContain('agentstoz-use-mcp.cmd" dot ');
  expect(activeDotProfile(other.ctx.dir, first.revision)).toBeNull();
  expect(recordDotUse(f.ctx.dir, first.revision, new Date().toISOString())).toBeTrue();
  expect(f.status().state).toBe('verified');
  f.ctx.launcherReady = false;
  f.ctx.profileId = null;
  expect(f.status().state).toBe('blocked');
  expect(f.disconnect().state).toBe('off');
  expect(recordDotUse(f.ctx.dir, first.revision, new Date().toISOString())).toBeFalse();
  f.ctx.launcherReady = true;
  f.ctx.profileId = crypto.randomUUID();
  expect(() => manageDotLocal(f.ctx, {operation: 'connect', revision: before.revision})).toThrow();
  const next = f.connect();
  expect(next.revision).not.toBe(first.revision);
  expect(next.lastUsedAt).toBeNull();
  expect(activeDotProfile(f.ctx.dir, first.revision)).toBeNull();
  expect(() => manageDotLocal(f.ctx, {operation: 'disconnect', revision: first.revision})).toThrow();
  expect(f.status().state).toBe('pending');
  expect(other.status().state).toBe('pending');
});

test('invalid data, wrong platform, changed profile and caller-supplied options fail closed', () => {
  const f = fixture('linux');
  expect(() => f.connect()).toThrow();
  f.ctx.platform = 'darwin';
  f.ctx.launcherReady = false;
  expect(() => f.connect()).toThrow();
  f.ctx.launcherReady = true;
  expect(() => manageDotLocal(f.ctx, {operation: 'connect', revision: 'initial', agent: 'codex'})).toThrow();
  const stale = f.status();
  f.ctx.profileId = crypto.randomUUID();
  expect(() => manageDotLocal(f.ctx, {operation: 'connect', revision: stale.revision})).toThrow();
  const link = f.connect();
  f.ctx.profileId = crypto.randomUUID();
  expect(f.status().state).toBe('blocked');
  writeFileSync(join(f.ctx.dir, 'dot-local-connection.json'), 'bad');
  expect(activeDotProfile(f.ctx.dir, link.revision)).toBeNull();
  expect(f.status().state).toBe('blocked');
  expect(f.disconnect().state).toBe('off');
  expect(matchHelpdeskDevGuide('Dot 연결 끊기')?.id).toBe('dev-dot-local');
});

test('disconnect while a request is pending suppresses its result and all later reads', async () => {
  const f = fixture(), link = f.connect();
  let output = '', calls = 0;
  const code = await runAgentsToZUseCallCommand(['dot', link.revision], {
    launcherPath: '/fixture', dotContext: () => f.ctx, readStdin: async () => '',
    write: async s => {output += s;}, writeError: async () => {},
    async handle(request) {
      if (request.method !== 'tools/call') return {result: {}};
      ++calls;
      f.disconnect();
      f.connect();
      return {result: {content: [{type: 'text', text: 'private'}]}};
    },
  });
  expect(calls).toBe(1);
  expect(code).toBe(1);
  expect(JSON.parse(output)).toEqual({success: false, code: 'DOT_DISCONNECTED'});
  expect(f.status().state).toBe('pending');
});

test('real launcher returns aggregates only, rejects old links and does not forward arbitrary calls', async () => {
  const f = fixture(), link = f.connect(), {dir, profileId} = f.ctx;
  mkdirSync(join(dir, 'control-profile'));
  writeFileSync(join(dir, 'control-profile/access.json'), JSON.stringify({schemaVersion: 1, profileId, token: 'b'.repeat(64)}), {mode: 0o600});
  const calls: string[] = [];
  let duplicate = false, failed = false;
  const host = Bun.serve({hostname: '127.0.0.1', port: 0, async fetch(req) {
    const body = await req.json() as {action: string; portId?: string};
    calls.push(body.action);
    const projects = [{projectName: '내 프로젝트', projectId: 'private-id'}];
    if (duplicate) projects.push({projectName: '내 프로젝트', projectId: 'private-2'});
    const response = (data: object) => Response.json({success: true, performed: true, action: body.action, effect: 'read-only', ...data});
    switch (body.action) {
      case 'get-control-profile': return response({profile: {state: 'ready', profileId, core: 'private'}, thisDevice: {seat: '1호', appBuild: 4111, mcpContract: '1.2.3', platform: 'darwin'}});
      case 'list-projects': return failed ? Response.json({success:false, error:'private'}) : response({projectCount: projects.length, projects});
      case 'project-status': return response({openSessions: {total: 2, captureInstalled: true, sessions: [{presence:'recent'}, {presence:'live'}]}});
      case 'managed-sessions': return response({sessions: [{title: 'private'}], truncated: true});
      default: return Response.json({success: false});
    }
  }});
  const run = async (id: string, input?: string) => {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, '../agentstoz-use-mcp-server.ts'), 'dot', id, ...(input ? ['-'] : [])],
      {cwd: '/', stdin: input ? new Blob([input]) : 'ignore', stdout: 'pipe', stderr: 'pipe', env: {...process.env,
        APP_DATA_DIR: dir, HOME: dir, AGENTSTOZ_USE_ENDPOINT: `http://127.0.0.1:${host.port}/api/agentstoz-use/action`, AGENTSTOZ_CONTROLLER_PORT_ID:'fixture-controller'}});
    const [exit, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    expect(stdout).not.toContain('private');
    expect(stdout).not.toContain(profileId!);
    return {exit, ...JSON.parse(stdout)};
  };
  try {
    expect(await run(link.revision, '{"tool":"send"}')).toMatchObject({exit: 2, success: false});
    expect(calls).toHaveLength(0);
    failed = true;
    expect(await run(link.revision)).toMatchObject({exit: 1, success: false});
    expect(f.status().state).toBe('pending');
    failed = false;
    expect(await run(link.revision)).toMatchObject({exit: 0, success: true, seat: '1호', projectCount: 1, appBuild: 4111});
    expect(f.status().state).toBe('verified');
    const project = JSON.stringify({projectName:'내 프로젝트'});
    calls.length = 0;
    expect(await run(link.revision, project)).toMatchObject({exit: 0, matches: 1, openSessions: {live: 1, recent: 1},
      project: {returned: 1, truncated: true}, ops: {returned: 1, truncated: true}});
    expect(calls).toEqual(['get-control-profile', 'list-projects', 'project-status', 'managed-sessions', 'managed-sessions']);
    duplicate = true;
    calls.length = 0;
    expect(await run(link.revision, project)).toMatchObject({exit: 0, matches: 2});
    expect(calls).not.toContain('project-status');
    f.disconnect();
    calls.length = 0;
    expect(await run(link.revision)).toMatchObject({exit: 1, code: 'DOT_DISCONNECTED'});
    const fresh = f.connect();
    expect(await run(link.revision)).toMatchObject({exit: 1, code: 'DOT_DISCONNECTED'});
    expect(calls).toHaveLength(0);
    expect(await run(fresh.revision)).toMatchObject({exit: 0, success: true});
  } finally { host.stop(true); }
}, 25000);
