import {afterEach, expect, test} from 'bun:test';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {initializeProjectMemory,detectProjectMemory,writeMemoryDocument,recordProjectMemoryFeedback} from '../project-memory-server';
import {parseProjectMemoryEntries} from '../src/projectMemoryRecall';
import {readControlProfileAccess} from '../src/controlProfileStore';
import {CONTROL_PROFILE_CONTROLLER, CONTROL_PROFILE_HEADER} from '../src/controlProfileContract';
import {agentsToZUseMcpActionForTool,handleAgentsToZUseMcpRequest} from '../agentstoz-use-mcp-server';
import {startTestApiServer} from './startTestApiServer';
import type {DotLocalStatus} from '../src/dotLocalConnection';
import {MANAGED_SESSION_DISCOVERY_HEADER,managedMcpHeaders} from '../src/managedMcpSession';

const dirs: string[] = [], children: Bun.Subprocess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) { child.kill(); await child.exited; }
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});

async function fixture(registered = true, entrypoint = 'tests/fixtures/ops-surface-api.ts', dashboardFails = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ops-surface-'))); dirs.push(home);
  const data = join(home, 'app-data'), root = join(home, 'AgentsToZ-Control'), dev = join(home, 'development');
  mkdirSync(data); mkdirSync(dev); if (registered) mkdirSync(root);
  const ports = [];
  for (const [id, path] of [['dev-project', dev], ...(registered ? [['ops-project', root]] : [])]) {
    expect(Bun.spawnSync(['git', 'init', '-q', path!]).success).toBe(true);
    initializeProjectMemory({folderPath: path!, projectName: id!, autoBackup: false});
    ports.push({id, name: id, folderPath: path});
  }
  writeFileSync(join(data, 'ports.json'), JSON.stringify(ports));
  if (registered) writeFileSync(join(root, 'CONTROL.md'), '# AgentsToZ OPS fixture\n');
  const bin = join(home, '.local', 'bin'); mkdirSync(bin, {recursive: true});
  for (const agent of ['codex', 'claude', 'hermes', 'agy']) {
    const path = join(bin, agent);
    writeFileSync(path, `#!/bin/sh\nstty -echo\nprintf 'READY:${agent} CWD:%s PID:%s\\n' "$PWD" "$$"\nwhile IFS= read -r line; do printf 'GOT:${agent}:%s\\n' "$line"; done\n`);
    chmodSync(path, 0o755);
  }
  const env = {...process.env, HOME: home, APP_DATA_DIR: data, NODE_ENV: 'test', AGENTSTOZ_SKIP_CONTROL_BOOTSTRAP: '1', AGENTSTOZ_SKIP_OUTPUT_STYLE_SYNC: '1', AGENTSTOZ_SKIP_HERMES_SYNC: '1', AGENTSTOZ_TEST_SURFACE_LOG: '1', AGENTSTOZ_TEST_DASHBOARD_FAILURE: dashboardFails ? '1' : '0'};
  const {baseUrl, child} = await startTestApiServer({cwd: join(import.meta.dir, '..'), env, entrypoint}); children.push(child);
  const post = async (path: string, body: unknown, token?: string) => {
    const r = await fetch(baseUrl + path, {method: 'POST', headers: {'Content-Type': 'application/json', ...(token ? {[CONTROL_PROFILE_HEADER]: token} : {})}, body: JSON.stringify(body)});
    return {status: r.status, body: await r.json() as any};
  };
  const prepared = await post('/api/control-profile/prepare', {});
  expect(prepared.body.profile.state).toBe('ready');
  expect(prepared.body.profile.backend).toBe(registered ? 'control-folder' : 'app-data');
  const access = readControlProfileAccess(data)!;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await handleAgentsToZUseMcpRequest({id: 1, method: 'tools/call', params: {name: `agentstoz_use_${name}`, arguments: args}}, {...env, AGENTSTOZ_USE_ENDPOINT: baseUrl + '/api/agentstoz-use/action'}) as any;
    if (r.result.structuredContent) return r.result.structuredContent as any;
    const error = JSON.parse(r.result.content[0].text);
    return error.data ?? error;
  };
  const launches = () => existsSync(join(home, 'surface-launches.jsonl')) ? readFileSync(join(home, 'surface-launches.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  return {home, data, root, dev, ports, baseUrl, post, call, launches, access, profile: prepared.body.profile};
}

test.skipIf(process.platform!=='darwin')('Workroom MCP vault request reaches only its own local card and status', async () => {
  const f=await fixture();
  const quote=(s:string)=>"'"+s.replaceAll("'","'\\''")+"'";
  const resultFile=join(f.home,'vault-mcp-result.json');
  const payload=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'agentstoz_use_account_vault',arguments:{operation:'request-entry',kind:'site',originHint:'https://example.test'}}});
  const fakeCli=join(f.home,'.local','bin','codex');
  writeFileSync(fakeCli,`#!/bin/sh\nstty -echo\nprintf 'READY:codex CWD:%s PID:%s\\n' "$PWD" "$$"\nwhile IFS= read -r line; do\n if [ "$line" = 'fixture-vault-request' ]; then\n  printf '%s\\n' ${quote(payload)} | env APP_DATA_DIR=${quote(f.data)} AGENTSTOZ_USE_ENDPOINT=${quote(f.baseUrl+'/api/agentstoz-use/action')} ${quote(process.execPath)} ${quote(join(import.meta.dir,'..','agentstoz-use-mcp-server.ts'))} > ${quote(resultFile)}\n  printf 'MCP_DONE\\n'\n fi\ndone\n`);
  chmodSync(fakeCli,0o755);
  const started=await f.call('start_workroom_session',{target:'ops',agent:'codex',surface:'internal',requestId:'vault_fixture_start'});
  expect(started.success).toBe(true);
  const sessionId=started.session.id;
  let text='';
  for(let i=0;i<60&&!/PID:\d+/.test(text);i++){const read=await f.call('read_workroom_session',{target:'ops',sessionId});text=String(read.text??'');if(!/PID:\d+/.test(text))await Bun.sleep(50);}
  const pid=/PID:(\d+)/.exec(text)?.[1];expect(pid).toBeDefined();
  const call=async(body:unknown,headers:Record<string,string>)=>{const r=await fetch(f.baseUrl+'/api/agentstoz-use/action',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});return {status:r.status,body:await r.json() as any};};
  const headers={[CONTROL_PROFILE_HEADER]:f.access.token,'X-AgentsToZ-Caller-Processes':pid!};
  const sent=await f.call('send_workroom_instruction',{target:'ops',sessionId,instruction:'fixture-vault-request',requestId:'vault_fixture_input'});expect(sent.success).toBe(true);
  for(let i=0;i<100&&!existsSync(resultFile);i++)await Bun.sleep(50);
  expect(existsSync(resultFile)).toBe(true);
  // The MCP process is a real descendant of the disposable Workroom CLI, so the host resolves its actual caller.
  for(let i=0;i<100;i++){const read=await f.call('read_workroom_session',{target:'ops',sessionId});if(String(read.text??'').includes('MCP_DONE'))break;await Bun.sleep(50);}
  const reply=JSON.parse(readFileSync(resultFile,'utf8').trim().split('\n').at(-1)!);
  expect(reply.result?.structuredContent,JSON.stringify(reply)).toMatchObject({state:'pending'});
  const requestId=reply.result.structuredContent.requestId;
  const local=async(body:unknown)=>{const r=await fetch(f.baseUrl+'/api/agent-runtime/account-vault',{method:'POST',headers:{'Content-Type':'application/json','Origin':'http://tauri.localhost'},body:JSON.stringify(body)});return {status:r.status,body:await r.json() as any};};
  expect((await local({operation:'pending',sessionId,targetId:'ops-project'})).body.request.requestId).toBe(requestId);
  expect((await local({operation:'claim',sessionId,targetId:'ops-project',requestId})).body.request.state).toBe('opening');
  expect((await local({operation:'finish',sessionId,targetId:'ops-project',requestId,result:'saved',exports:{apple:'off',google:'off'}})).body.request.state).toBe('saved');
  const statusAction=agentsToZUseMcpActionForTool('agentstoz_use_account_vault',{operation:'status',requestId},CONTROL_PROFILE_CONTROLLER);
  const status=await call(statusAction,headers);expect(status.body).toMatchObject({success:true,state:'saved',origin:'https://example.test',exports:{apple:'off',google:'off'}});
  expect(JSON.stringify(status.body)).not.toContain('password');
  expect((await call(statusAction,{[CONTROL_PROFILE_HEADER]:f.access.token})).status).toBe(403);
  const registry=async(body:unknown)=>{const r=await fetch(f.baseUrl+'/api/agent-runtime/mail-accounts',{method:'POST',headers:{'Content-Type':'application/json','Origin':'http://tauri.localhost'},body:JSON.stringify(body)});return {status:r.status,body:await r.json() as any};};
  const foreign=await fetch(f.baseUrl+'/api/agent-runtime/mail-accounts',{method:'POST',headers:{'Content-Type':'application/json','Origin':'https://evil.example'},body:JSON.stringify({operation:'registry-list'})});expect(foreign.status).toBe(403);
  expect((await registry({operation:'registry-register',address:'fixture@naver.com',password:'fixture-secret'})).status).toBe(400);
  expect((await registry({operation:'registry-register',address:'fixture@naver.com'})).status).toBe(200);
  expect((await registry({operation:'registry-bind',agent:'codex',accountId:'host-default',address:'fixture@naver.com'})).status).toBe(200);
  const loginAction=agentsToZUseMcpActionForTool('agentstoz_use_account_vault',{operation:'request-login',agent:'codex',accountId:'host-default'},CONTROL_PROFILE_CONTROLLER);
  const login=await call(loginAction,headers);expect(login.body).toMatchObject({success:true,state:'pending'});const loginId=login.body.requestId;
  expect((await local({operation:'login-pending',sessionId,targetId:'ops-project'})).body.request).toMatchObject({requestId:loginId,mailAddress:'fixture@naver.com'});
  expect((await local({operation:'login-claim',sessionId,targetId:'ops-project',requestId:loginId})).body.request.state).toBe('approving');
  // Fake native approval proves routing only; the real app's native registry rejects this synthetic capability.
  const grantId='b'.repeat(64);
  expect((await local({operation:'login-finish',sessionId,targetId:'ops-project',requestId:loginId,result:'approved',grantId})).body.request).toMatchObject({state:'approved',flow:'human-turn'});
  const useAction=agentsToZUseMcpActionForTool('agentstoz_use_account_vault',{operation:'credential-fill',grantId},CONTROL_PROFILE_CONTROLLER);
  const use=await call(useAction,headers);expect(use.body).toMatchObject({success:true,state:'pending'});const useId=use.body.requestId;
  expect((await local({operation:'use-claim',sessionId,targetId:'ops-project',requestId:useId})).body.request.state).toBe('working');
  expect((await local({operation:'use-finish',sessionId,targetId:'ops-project',requestId:useId,result:'human-turn'})).body.request.state).toBe('human-turn');
  expect((await call(useAction,headers)).status).toBe(403);
},30000);

test('opt-in OPS and exact DEV relations stay in their own current memory and respect withdrawn source versions', async () => {
  const f = await fixture(), ops = detectProjectMemory(f.root), dev = detectProjectMemory(f.dev);
  const a = 'a'.repeat(24), b = 'b'.repeat(24);
  const document = '# Memory\n\n## Decisions\n\n### Retry failure\n<!-- memory-entry-id:' + a + ' -->\nInspect [[socket epoch]].\n\n### Durable identity\n<!-- memory-entry-id:' + b + ' -->\nPersist [[socket epoch]].\n';
  writeMemoryDocument(f.root, ops.memoryPath!, document);
  writeMemoryDocument(f.dev, dev.memoryPath!, document.replace('Persist [[socket epoch]].', 'DEV ONLY [[socket epoch]].'));
  const base = await f.call('recall_control_context', {query: 'Retry'});
  expect(base).not.toHaveProperty('relations');
  const related = await f.call('recall_control_context', {query: 'Retry', includeRelations: true});
  expect(related.hits).toEqual(base.hits);
  expect(related.projectMemoryIncluded).toBe(false);
  expect(related.relations).toMatchObject({state: 'ready', memoryId: ops.config!.memoryId, grantsAuthority: false});
  expect(related.relations.hits[0]).toMatchObject({entryId: b, body: 'Persist [[socket epoch]].', via: {fromEntryId: a, kind: 'shared-concept'}});
  expect(JSON.stringify(related.relations)).not.toContain('DEV ONLY');
  const opsReference = await f.call('read_reference', {role: 'ops', query: 'Retry', includeRelations: true});
  expect(opsReference.reference.relations).toEqual(related.relations);
  const devReference = await f.call('read_reference', {role: 'dev', portId: 'dev-project', query: 'Retry', includeRelations: true});
  expect(devReference.reference.relations.memoryId).toBe(dev.config!.memoryId);
  expect(devReference.reference.relations.hits[0].body).toBe('DEV ONLY [[socket epoch]].');
  const withdrawn = parseProjectMemoryEntries(document)[1]!;
  recordProjectMemoryFeedback({folderPath: f.root, entryKey: withdrawn.entryKey, contentVersionHash: withdrawn.contentVersionHash,
    kind: 'corrected', evidence: 'This identity rule failed.'});
  expect((await f.call('recall_control_context', {query: 'Retry', includeRelations: true})).relations.hits).toEqual([]);
  const denied = await f.post('/api/agentstoz-use/action', {action: 'read-reference', controllerPortId: CONTROL_PROFILE_CONTROLLER,
    reference: {role: 'dev', portId: 'dev-project', query: 'Retry', includeRelations: true}});
  expect(denied.status).toBe(403);
  const unknown = await f.call('read_reference', {role: 'dev', portId: 'unknown-project', query: 'Retry', includeRelations: true});
  expect(unknown.success).toBe(false);
  expect(unknown).not.toHaveProperty('reference');
}, 30_000);

test('OPS external-app/Orca adapters resolve the bound folder and preserve modes, warnings and errors', async () => {
  const f = await fixture();
  // Display names/roles never override the profile binding.
  writeFileSync(join(f.data, 'ports.json'), JSON.stringify(f.ports.map(p => ({...p, name: 'renamed', role: p.id === 'ops-project' ? 'managed' : 'ops'}))));
  for (const agent of ['codex', 'claude', 'hermes']) {
    const r = await f.call('open_code_app', {target: 'ops', agent, surface: 'app', ...(agent === 'hermes' ? {hermesVariant: 'default'} : {}), bypass: true, ...(agent === 'codex' ? {mode: 'prepare'} : {})});
    expect(r).toMatchObject({success: true, target: 'ops', projectId: 'ops-project', projectName: 'AgentsToZ OPS', bypassRequested: true});
    expect(r.permissionModeForwarded).toBe(agent === 'claude');
    expect(r.warnings.length).toBe(agent === 'claude' ? 0 : agent === 'codex' ? 2 : 1);
    if (agent === 'codex') {
      // A legacy OS-delivery receipt lacks membership/cwd proof and must warn.
      expect(r).toMatchObject({projectApplied: false, projectRegistered: false});
      expect(r.message).toContain('프로젝트 소속과 작업 폴더는 확인되지 않았습니다');
    }
    expect(JSON.stringify(r)).not.toContain(f.home); expect(JSON.stringify(r)).not.toContain(f.access.token);
    const launch = f.launches().at(-1);
    expect(launch).toMatchObject({path: '/api/open-code-app', body: {agent, folderPath: f.root, bypass: true}});
    expect(launch.body.mode).toBe(agent === 'codex' ? 'prepare' : agent === 'hermes' ? 'open' : undefined);
  }
  for (const surface of ['orca-floating', 'orca-worktree']) {
    const r = await f.call('open_code_app', {target: 'ops', agent: 'agy', surface, bypass: false});
    expect(r).toMatchObject({success: true, surface, orcaSurface: 'floating', reused: true});
    expect(r.fallbackNotice).toBe(surface === 'orca-worktree' ? 'selector_not_found: AgentsToZ OPS → Floating' : null);
    expect(r.warnings).toContain('Orca 창에서 해당 탭을 직접 확인하세요.');
    expect(f.launches().at(-1)).toEqual({path: '/api/open-orca-agent', body: {agent: 'agy', folderPath: f.root, name: 'AgentsToZ OPS', bypass: false, floating: surface === 'orca-floating'}});
  }
  // Antigravity app: launch-only through /api/open-code-app, never «opened the project».
  const agyApp = await f.call('open_code_app', {target: 'ops', agent: 'agy', surface: 'app'});
  expect(agyApp).toMatchObject({success: true, agent: 'agy', surface: 'app', launchVerified: true, projectApplied: false});
  expect(f.launches().at(-1)).toEqual({path: '/api/open-code-app', body: {agent: 'agy', folderPath: f.root}});
  // A task reaches the sidecar unchanged; Codex reports the prefill and a new conversation, the others say it was not delivered.
  const prefilled = await f.call('open_code_app', {target: 'ops', agent: 'codex', surface: 'app', task: '로그인 화면을 고쳐 주세요.'});
  expect(prefilled).toMatchObject({success: true, mode: 'new', taskApplied: 'prefilled'});
  expect(prefilled).not.toHaveProperty('taskNote');
  expect(f.launches().at(-1)).toEqual({path: '/api/open-code-app', body: {agent: 'codex', folderPath: f.root, mode: 'new', task: '로그인 화면을 고쳐 주세요.'}});
  for (const agent of ['claude', 'hermes', 'agy']) {
    const r = await f.call('open_code_app', {target: 'ops', agent, surface: 'app', ...(agent === 'hermes' ? {hermesVariant: 'default'} : {}), task: '로그인 화면을 고쳐 주세요.'});
    expect(r).toMatchObject({success: true, taskApplied: false, taskReason: 'unsupported-app'});
    expect(r.warnings.some((w: string) => w.startsWith('작업 요청은 앱에 전달되지 않았습니다'))).toBe(true);
    expect(f.launches().at(-1).body.task).toBe('로그인 화면을 고쳐 주세요.');
  }
  // Rejected before any app is touched.
  const before = f.launches().length;
  for (const args of [{agent: 'codex', task: '!ls'}, {agent: 'hermes', surface: 'orca-floating', task: '고쳐'}, {agent: 'codex', mode: 'prepare', task: '고쳐'}]) {
    const r = await f.call('open_code_app', {target: 'ops', surface: 'app', ...args});
    expect(r.success).not.toBe(true);
  }
  expect(f.launches().length).toBe(before);
  for (const projectApplied of [false, true]) {
    writeFileSync(join(f.home, 'surface-result.json'), JSON.stringify({status: 200, body: {success: true, mode: 'new', projectRegistered: true, projectApplied, projectNote: `연결 상태: ${f.root}`}}));
    const result = await f.call('open_code_app', {target: 'ops', agent: 'codex', surface: 'app', mode: 'new'});
    expect(result).toMatchObject({success: true, projectApplied, projectRegistered: true});
    expect(result.warnings.length).toBe(projectApplied ? 0 : 1);
    expect(JSON.stringify(result)).not.toContain(f.root);
  }
  writeFileSync(join(f.home, 'surface-result.json'), JSON.stringify({status: 409, body: {success: false, projectApplied: false,
    backendRegistered: true, backendProjectId: 'retained-project', desktopProjectVisible: false,
    code: 'CODEX_DESKTOP_PROJECT_CATALOG_PENDING', error: `목록 반영 대기: ${f.root}`}}));
  const unregistered = await f.call('open_code_app', {target: 'ops', agent: 'codex', surface: 'app', mode: 'prepare'});
  expect(unregistered).toMatchObject({success: false, performed: false, projectApplied: false, backendRegistered: true,
    backendProjectId: 'retained-project', desktopProjectVisible: false, code: 'CODEX_DESKTOP_PROJECT_CATALOG_PENDING'});
  expect(JSON.stringify(unregistered)).not.toContain(f.root);
  writeFileSync(join(f.home, 'surface-result.json'), JSON.stringify({status: 409, body: {success: false, code: 'CLAUDE_REMOTE_SESSION_PERMISSION_MODE_MISMATCH', error: `기존 모드와 다름: ${f.root}`}}));
  const failed = await f.call('open_code_app', {target: 'ops', agent: 'claude', surface: 'app', bypass: true});
  expect(failed).toMatchObject({success: false, performed: false, code: 'CLAUDE_REMOTE_SESSION_PERMISSION_MODE_MISMATCH'});
  expect(JSON.stringify(failed)).not.toContain(f.root);
}, 30_000);

test('all four OPS Workroom agents use real isolated sessions with exact target and request identity', async () => {
  const deadline = performance.now() + 30_000;
  const f = await fixture();
  // `running` proves the process was started, not that its asynchronous PTY output is ready.
  // All four handshakes share this test's existing total budget; never restart a slow child.
  const readUntil = async (sessionId: string, ready: (text: string) => boolean) => {
    let output: any;
    do {
      output = await f.call('read_workroom_session', {target: 'ops', sessionId});
      if (ready(String(output.text))) break;
      const remaining = deadline - performance.now();
      if (remaining <= 0) break;
      await Bun.sleep(Math.min(50, remaining));
    } while (performance.now() < deadline);
    return output;
  };
  for (const agent of ['codex', 'claude', 'hermes', 'agy']) {
    const args = {target: 'ops', agent, surface: 'internal', ...(agent === 'hermes' ? {hermesVariant: 'default'} : {}), requestId: `ops_start_${agent}_123`};
    const started = await f.call('start_workroom_session', args);
    expect(started).toMatchObject({success: true, target: 'ops', projectId: 'ops-project', session: {targetId: 'ops-project', agent, state: 'running'}});
    const sessionId = started.session.id;
    expect((await f.call('start_workroom_session', args)).session.id).toBe(sessionId);
    // Without a cursor, read returns the recent plain-text tail (contract 1.21.0); with one, the raw stream.
    const initial = await readUntil(sessionId, text => text.includes(`READY:${agent}`) && text.includes(`CWD:${f.root}`));
    expect(initial).toMatchObject({view: 'tail', target: 'ops', state: 'running'});
    expect(initial.text).toContain(`CWD:${f.root}`);
    expect(JSON.stringify((await f.call('read_workroom_session', {target: 'ops', sessionId, after: 0})).chunks)).toContain(`CWD:${f.root}`);
    const sent = await f.call('send_workroom_instruction', {target: 'ops', sessionId, requestId: `ops_send_${agent}_123`, instruction: '운영 상태 확인'});
    expect(sent).toMatchObject({success: true, target: 'ops', session: {id: sessionId}});
    const output = await readUntil(sessionId, text => text.includes(`GOT:${agent}:운영 상태 확인`));
    expect(output.text).toContain(`GOT:${agent}:운영 상태 확인`);
    const wrong = await f.call('read_workroom_session', {portId: 'dev-project', sessionId});
    expect(wrong).toMatchObject({success: false, code: 'AGENTSTOZ_USE_WORKROOM_SESSION_NOT_FOUND'});
  }
  const list = await f.call('list_workroom_sessions', {target: 'ops'});
  expect(list).toMatchObject({success: true, target: 'ops', sessionCount: 4});
  expect(list.sessions.every((s: any) => s.targetId === 'ops-project')).toBe(true);
}, 30_000);

test('OPS Buzz reuses the bound Control project and reports the exact-channel limitation', async () => {
  const f = await fixture();
  const channelId = '123e4567-e89b-42d3-a456-426614174000';
  const connected = await f.call('connect_buzz_channel', {target: 'ops', channelId, channelName: 'OPS 운영'});
  expect(connected).toMatchObject({
    success: true,
    target: 'ops',
    connection: {projectId: 'ops-project', channel: {channelId, channelName: 'OPS 운영'}},
  });
  const opened = await f.call('open_buzz_dev', {target: 'ops'});
  expect(opened).toMatchObject({
    success: true,
    target: 'ops',
    projectId: 'ops-project',
    channelId,
    channelName: 'OPS 운영',
    exactChannelOpened: false,
  });
  expect(opened.message).toContain('OPS 운영 채널');
  expect(f.launches().at(-1)).toEqual({path: 'buzz://foreground'});
  expect(JSON.stringify(opened)).not.toContain(f.root);
  expect(JSON.stringify(opened)).not.toContain(f.access.token);
}, 30_000);

test('OPS launch fails closed on missing authentication, changed registration or memory identity', async () => {
  const f = await fixture();
  const action = {action: 'open-code-app', controllerPortId: CONTROL_PROFILE_CONTROLLER, target: 'ops', agent: 'codex'};
  expect((await f.post('/api/agentstoz-use/action', action)).status).toBe(403);
  expect((await f.post('/api/agentstoz-use/action', action, 'a'.repeat(64))).status).toBe(403);
  const local = {action: 'open-code-app', agent: 'hermes', expectedProfileId: f.profile.profileId};
  expect((await f.post('/api/control-profile/open', {...local, expectedProfileId: 'stale-profile'})).body.code).toBe('CONTROL_PROFILE_SURFACE_MISMATCH');
  expect((await f.post('/api/control-profile/open', {...local, folderPath: f.dev})).status).toBe(400);
  writeFileSync(join(f.data, 'ports.json'), JSON.stringify(f.ports.map(p => p.id === 'ops-project' ? {...p, folderPath: f.dev} : p)));
  expect((await f.call('open_code_app', {target: 'ops', agent: 'hermes', surface: 'app', hermesVariant: 'default'})).success).toBe(false);
  expect(f.launches()).toEqual([]);
  writeFileSync(join(f.data, 'ports.json'), JSON.stringify(f.ports));
  const configPath = join(f.root, '.agent-memory', 'config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  writeFileSync(configPath, JSON.stringify({...config, memoryId: crypto.randomUUID()}));
  expect((await f.call('start_workroom_session', {target: 'ops', agent: 'codex', surface: 'internal', requestId: 'never_start_123'})).success).toBe(false);
  expect(f.launches()).toEqual([]);
}, 30_000);

test('local-only OPS keeps dashboard/memory available and reports launch gaps without registration or replacement memory', async () => {
  const f = await fixture(false);
  const binding = readFileSync(join(f.data, 'control-profile', 'binding.json'), 'utf8');
  const dashboard = await f.call('open_dashboard', {target: 'ops'});
  expect(dashboard).toMatchObject({success: true, target: 'ops', panel: 'ops', focusRequested: true});
  const nav = await fetch(f.baseUrl + '/api/agentstoz-use/workroom-navigation').then(r => r.json()) as any;
  expect(nav.navigation).toMatchObject({panel: 'ops'}); expect(nav.navigation).not.toHaveProperty('targetId');
  for (const [name, args] of [['open_code_app', {agent: 'codex', surface: 'app'}], ['open_code_app', {agent: 'hermes', surface: 'orca-floating', hermesVariant: 'default'}], ['start_workroom_session', {agent: 'agy', surface: 'internal', requestId: 'local_only_start'}]] as const) {
    expect(await f.call(name, {target: 'ops', ...args})).toMatchObject({success: false, code: 'CONTROL_PROFILE_SURFACE_UNAVAILABLE'});
  }
  expect((await f.call('get_control_profile')).profile.memoryId).toBe(f.profile.memoryId);
  expect((await f.call('recall_control_context', {query: '운영'})).success).toBe(true);
  expect(readFileSync(join(f.data, 'control-profile', 'binding.json'), 'utf8')).toBe(binding);
  expect(JSON.parse(readFileSync(join(f.data, 'ports.json'), 'utf8'))).toEqual(f.ports);
  expect(existsSync(f.root)).toBe(false); expect(f.launches()).toEqual([]);
}, 30_000);

test('the local OPS panel uses the same authenticated launch dispatcher without exposing the credential', async () => {
  const f = await fixture();
  const r = await f.post('/api/control-profile/open', {action: 'open-code-app', agent: 'hermes', expectedProfileId: f.profile.profileId});
  expect(r).toMatchObject({status: 200, body: {success: true, target: 'ops', projectId: 'ops-project'}});
  expect(f.launches()).toHaveLength(1); expect(f.launches()[0].body.folderPath).toBe(f.root);
  expect(JSON.stringify(r)).not.toContain(f.access.token); expect(JSON.stringify(r)).not.toContain(f.root);
}, 30_000);

test('generic project-memory writes cannot bypass shared OPS candidate review', async () => {
  const f = await fixture();
  const nested=join(f.root,'nested');mkdirSync(nested);
  for (const [path, body] of [
    ['/api/project-memory/init', {folderPath: f.root, projectName: 'AgentsToZ'}],
    ['/api/project-memory/update', {folderPath: f.root, projectName: 'AgentsToZ', agent: 'codex'}],
    ['/api/project-memory/push', {folderPath: f.root, projectName: 'AgentsToZ'}],
    ['/api/project-memory/feedback', {folderPath: f.root, kind: 'corrected', evidence: 'failure cause and next action'}],
    ['/api/project-memory/feedback', {folderPath: nested, kind: 'contradicted', evidence: 'failure cause and next action'}],
    ['/api/project-memory/pull', {folderPath: f.root, projectName: 'AgentsToZ'}],
    ['/api/project-memory/session-end', {folderPath: f.root, projectName: 'AgentsToZ', agent: 'codex'}],
  ] as const) {
    const response = await f.post(path, body);
    expect(response.body.code).toBe('CONTROL_PROFILE_REVIEW_REQUIRED');
  }
  const nestedUpdate=await f.post('/api/project-memory/update',{folderPath:nested,projectName:'AgentsToZ',agent:'codex'});
  expect(nestedUpdate.body.code).toBe('CONTROL_PROFILE_REVIEW_REQUIRED');
}, 30_000);

/**
 * Memory audit 2026-11-06: the desktop routes above refuse, but the phone save, the Community 70% checkpoint,
 * V2 automatic memory and the legacy automatic checkpoint called the save engine directly. These paths live in
 * api-server closures that only run inside the bundled sidecar, so their guard is held as a source contract.
 */
test('phone saves, checkpoints and automatic memory never write the shared OPS root',()=>{
  const source=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
  const body=(start:string,length=900)=>{const at=source.indexOf(start);expect(at).toBeGreaterThan(-1);return source.slice(at,at+length);};
  expect(body('async function saveWorkspaceMemory(',400)).toMatch(/\{\s*\/\/[^\n]*\n\s*assertGenericProjectMemoryMutationAllowed\(path\);\s*return withScheduledMemorySave\(/);
  expect(body('    enabled:(cwd,completedAt)=>{',400)).toContain('if(controlProfileHost.store.protectsSharedRoot(cwd))return false;');
  expect(body('  resolve:async id=>{\n    const target=await resolveAiTerminalRegisteredTarget(id),memory=await detectProjectMemoryIdentity(target.cwd);',600))
    .toContain('protectsSharedRoot(target.cwd)||controlProfileHost.store.protectsSharedRoot(memory.projectRoot))return null;');
  expect(body('const prepareAutomaticMemoryWriterResolver = () =>',300)).toContain('excluded: root => controlProfileHost.store.protectsSharedRoot(root)');
  const coordinator=body('const codexAutoRememberCoordinator:CodexAutoRememberCoordinator = new CodexAutoRememberCoordinator({',2600);
  expect(coordinator).toContain('prepareProjectResolver: prepareAutomaticMemoryWriterResolver,');
  expect(coordinator).not.toContain('prepareCodexAutoRememberProjectResolver');
  expect(body('const terminalMemoryQueue = new TerminalMemoryQueue(',1400)).toContain('await prepareAutomaticMemoryWriterResolver();');
});

test('shared OPS capture stays pending until the authenticated panel reviews it',async()=>{
  const f=await fixture();
  const proposed=await f.call('propose_control_memory',{requestId:'shared_ops_memory_1',title:'검증 우선',body:'검증 결과를 확인한 뒤 완료를 보고한다.',evidence:'사용자의 명시적 운영 지시',expectedRevision:f.profile.revision});
  expect(proposed).toMatchObject({success:true,saved:false,effect:'proposed-memory',proposal:{state:'pending'}});
  expect(readFileSync(join(f.root,'.agent-memory','CORE.md'),'utf8')).not.toContain('검증 결과를 확인한 뒤');
  const listed=await f.call('list_control_memory_candidates');
  expect(listed.proposals.map((proposal:any)=>proposal.id)).toContain(proposed.proposal.id);
  const reviewed=await f.post('/api/control-profile/review',{id:proposed.proposal.id,accept:true,expectedRevision:f.profile.revision});
  expect(reviewed).toMatchObject({status:200,body:{success:true,proposal:{state:'saved'}}});
  expect(readFileSync(join(f.root,'.agent-memory','CORE.md'),'utf8')).toContain('검증 결과를 확인한 뒤 완료를 보고한다.');
},30_000);

test('a foreground failure retains the started Workroom receipt and never reports the panel as opened', async () => {
  const f = await fixture(true, 'tests/fixtures/ops-surface-api.ts', true);
  expect(await f.call('open_dashboard', {target: 'ops'})).toMatchObject({success:false, performed:false, code:'AGENTSTOZ_USE_DASHBOARD_OPEN_FAILED'});
  expect((await fetch(f.baseUrl+'/api/agentstoz-use/workroom-navigation').then(r=>r.json()) as any).navigation).toBeNull();
  const args={target:'ops',agent:'codex',surface:'internal',requestId:'ops_foreground_failure'};
  const started=await f.call('start_workroom_session',args);
  expect(started).toMatchObject({success:true, performed:true, openedWorkroom:false, session:{targetId:'ops-project'}});
  expect(started.navigationWarning).toContain('새 세션을 다시 만들지');
  expect((await f.call('start_workroom_session',args)).session.id).toBe(started.session.id);
}, 30_000);

test('OPS traverses the actual Orca launcher: selector_not_found falls back once and later reuses the same floating terminal', async () => {
  const f = await fixture(true, 'tests/fixtures/ops-orca-api.ts');
  const args = {target: 'ops', agent: 'claude', surface: 'orca-worktree'};
  const opened = await f.call('open_code_app', args);
  expect(opened).toMatchObject({success: true, orcaSurface: 'floating', reused: false});
  expect(opened.fallbackNotice).toContain('AgentsToZ OPS');
  const reused = await f.call('open_code_app', args);
  expect(reused).toMatchObject({success: true, orcaSurface: 'floating', reused: true});
  expect(JSON.stringify(reused)).not.toContain(f.root);
  const commands: string[] = readFileSync(join(f.home, 'orca-processes.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const created = commands.filter(c => c.includes("'terminal' 'create'") && c.includes("'--worktree' 'id:global-floating-terminal'"));
  expect(created).toHaveLength(1); expect(created[0]).toContain(f.root);
  expect(commands.some(c => c.includes("'terminal' 'switch'") && c.includes('fixture-orca-handle'))).toBe(true);
  expect(commands.some(c => c.includes("'terminal' 'send'"))).toBe(false);
}, 30_000);

test.skipIf(process.platform !== 'darwin')('the sidecar resolves a real Workroom by its managed session number and project', async () => {
  const f = await fixture();
  const portId = 'dev-project';
  const started = await f.call('start_workroom_session', {
    portId, agent: 'codex', surface: 'internal', requestId: 'managed_session_start', foreground: false,
  });
  expect(started.success).toBe(true);
  const sessionId = started.session.id as string;
  let listed = await f.call('managed_sessions', { portId });
  for (let i = 0; i < 20 && listed.success && !listed.sessions.length; i++) {
    await Bun.sleep(100);
    listed = await f.call('managed_sessions', { portId });
  }
  expect(listed).toMatchObject({ success: true, projectId: portId, sessions: [{ route: { surface: 'workroom', sessionId } }] });
  const sessionNumber = listed.sessions[0].sessionNumber as string;
  const resolved = await f.call('managed_sessions', { portId, sessionNumber });
  expect(resolved.sessions).toEqual(listed.sessions);
  expect((await f.call('managed_sessions', { target: 'ops', sessionNumber })).code).toBe('AGENTSTOZ_MANAGED_SESSION_NOT_FOUND');
  expect((await f.post('/api/agentstoz-use/action', { action: 'managed-sessions', controllerPortId: portId, portId })).status)
    .toBe(403);

  const duplicatePaths = ['duplicate-first', 'duplicate-second'].map(name => {
    const folderPath = join(f.home, name);
    mkdirSync(folderPath);
    return {id: 'duplicate-project', name, folderPath};
  });
  writeFileSync(join(f.data, 'ports.json'), JSON.stringify([...f.ports, ...duplicatePaths]));
  expect(await f.call('managed_sessions', { portId, sessionNumber }))
    .toMatchObject({success: true, truncated: true, sessions: listed.sessions});

  const sent = await f.call('send_workroom_instruction', {
    portId, sessionId: resolved.sessions[0].route.sessionId, instruction: 'managed-session-live-marker', requestId: 'managed_session_followup',
  });
  expect(sent.success).toBe(true);
  let observed = '';
  for (let i = 0; i < 20 && !observed.includes('GOT:codex:managed-session-live-marker'); i++) {
    const read = await f.call('read_workroom_session', { portId, sessionId });
    observed = String(read.text ?? '');
    if (!observed.includes('GOT:codex:managed-session-live-marker')) await Bun.sleep(100);
  }
  expect(observed).toContain('GOT:codex:managed-session-live-marker');
  expect((await f.call('close_workroom_session', { portId, sessionId, requestId: 'managed_session_close' })).success).toBe(true);
  expect((await f.call('managed_sessions', { portId, sessionNumber })).code).toBe('AGENTSTOZ_MANAGED_SESSION_NOT_FOUND');
}, 30_000);

test.skipIf(process.platform !== 'darwin')('the sidecar gives existing Codex app and Paseo conversations distinct numbers in the registered project', async () => {
  const f = await fixture();
  const portId = 'dev-project';
  const threadId = '01ac95b4-37a1-47ab-a414-9c3477eafb7e';
  const agentId = '12345678-0000-4000-8000-000000000001';
  const now = new Date(Date.now() - 1000);
  const rolloutDirectory = join(f.home, '.codex', 'sessions', ...now.toISOString().slice(0, 10).split('-'));
  const paseoHome = join(f.home, '.paseo');
  const paseoDirectory = join(paseoHome, 'agents', 'project');
  mkdirSync(rolloutDirectory, { recursive: true });
  mkdirSync(paseoDirectory, { recursive: true });
  const events = [
    { type: 'session_meta', payload: { id: threadId, cwd: f.dev, originator: 'Codex Desktop' } },
    { type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 123 }, model_context_window: 1000 } } },
  ];
  writeFileSync(join(rolloutDirectory, `rollout-${now.toISOString().slice(0, 10)}T00-00-00-${threadId}.jsonl`),
    events.map(event => JSON.stringify({ timestamp: now.toISOString(), ...event })).join('\n') + '\n');
  writeFileSync(join(paseoHome, 'server-id'), 'srv_managedFixture\n');
  writeFileSync(join(paseoDirectory, agentId + '.json'), JSON.stringify({
    id: agentId, cwd: f.dev, title: 'Existing task', provider: 'claude', lastStatus: 'idle',
    updatedAt: now.toISOString(), launchEnv: { TOKEN: 'never part of a directory response' },
  }));

  const listed = await f.call('managed_sessions', { portId });
  expect(listed.success).toBe(true);
  expect(listed.sessions.map((row: { route: unknown }) => row.route)).toEqual([
    { surface: 'codex-app', threadId },
    { surface: 'paseo', serverId: 'srv_managedFixture', agentId },
  ]);
  expect(JSON.stringify(listed)).not.toContain(f.home);
  expect(JSON.stringify(listed)).not.toContain('never part of a directory response');
  for (const row of listed.sessions) {
    expect((await f.call('managed_sessions', { portId, sessionNumber: row.sessionNumber })).sessions).toEqual([row]);
  }
  expect((await f.call('managed_sessions', { target: 'ops' })).sessions).toEqual([]);
}, 30_000);

test('two different MCP clients in one registered project exchange a durable message without opening either app', async () => {
  const f = await fixture();
  const appFolder = join(f.dev, 'editor-workspace');
  mkdirSync(appFolder);
  const a = managedMcpHeaders('d49207b1-bb82-4fbb-9a70-fe90a33679f9', appFolder, 'Arbitrary MCP Editor');
  const b = managedMcpHeaders('1a4a4034-cccd-4513-92ae-eab51e39c0b1', '/', 'Another MCP App');
  const base = { portId: 'dev-project', controllerPortId: CONTROL_PROFILE_CONTROLLER };
  const call = async (headers: Record<string, string>, body: Record<string, unknown>, origin?: string) => {
    const response = await fetch(f.baseUrl + '/api/agentstoz-use/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CONTROL_PROFILE_HEADER]: f.access.token, ...headers, ...(origin ? { Origin: origin } : {}) },
      body: JSON.stringify({ ...base, ...body }),
    });
    return { status: response.status, body: await response.json() as any };
  };
  const msg = (managedSessionMessage: Record<string, unknown>) => ({ action: 'managed-session-message', managedSessionMessage });
  const listedA = await call(a, { action: 'managed-sessions' });
  expect(listedA.body.selfSessionNumber).toMatch(/^atzs_[a-f0-9]{32}$/);
  expect(listedA.body.sessions).toContainEqual(expect.objectContaining({ title: 'Arbitrary MCP Editor', route: { surface: 'mcp' } }));
  const resultB = await call(b, msg({ operation: 'bind' }));
  expect(resultB.body.selfSessionNumber).toMatch(/^atzs_[a-f0-9]{32}$/);
  const from = listedA.body.selfSessionNumber;
  const to = resultB.body.selfSessionNumber;
  expect(from).not.toBe(to);
  const legacy = await call({}, { action: 'managed-sessions' });
  expect(legacy.body.selfSessionNumber).toBeUndefined();
  expect(legacy.body.sessions.every((row: {route:{surface:string}}) => ['workroom','codex-app','paseo'].includes(row.route.surface))).toBe(true);
  const discovery = { [MANAGED_SESSION_DISCOVERY_HEADER]: '1' };
  const expanded = await call(discovery, { action: 'managed-sessions' });
  expect(expanded.body.selfSessionNumber).toBeUndefined();
  expect(expanded.body.sessions).toContainEqual(expect.objectContaining({ sessionNumber: from, route: { surface: 'mcp' } }));
  expect((await call(discovery, msg({ operation: 'bind' }))).status).toBe(403);
  expect((await call(discovery, { action: 'managed-sessions' }, 'http://127.0.0.1:9000')).status).toBe(403);
  const send = msg({ operation: 'send', sessionNumber: to, requestId: 'team-follow-up', text: 'Check the selected branch.' });
  const waiting = call(b, msg({ operation: 'wait', waitMs: 4000 }));
  const queued = await call(a, send);
  expect(queued.body).toMatchObject({ effect: 'queued-session-message', receipt: { from, to, state: 'queued' } });
  expect(JSON.stringify(queued)).not.toContain('Check the selected branch.');
  expect((await call(a, msg({ operation: 'inbox' }))).body.messages).toEqual([]);
  expect((await call({}, msg({ operation: 'inbox' }))).status).toBe(403);
  expect((await call(b, msg({ operation: 'inbox' }), 'http://127.0.0.1:9000')).status).toBe(403);
  const inbox = await call(b, msg({ operation: 'inbox' }));
  const messageId = queued.body.receipt.id;
  expect((await waiting).body).toMatchObject({ timedOut: false, messages: [{ id: messageId, from, to }] });
  expect(inbox.body).toMatchObject({ messages: [{ id: messageId, from, to, text: 'Check the selected branch.' }] });
  const ack = msg({ operation: 'ack', messageId });
  expect((await call(a, ack)).status).toBe(404);
  expect((await call(b, { ...ack, portId: undefined, target: 'ops' })).status).toBe(409);
  expect((await call(b, ack)).body.receipt.state).toBe('acknowledged');
  expect((await call(a, send)).body.receipt.id).toBe(messageId);
  expect((await call(b, msg({ operation: 'inbox' }))).body.messages).toEqual([]);

  const unverified = managedMcpHeaders('a9be2052-3e8d-42d7-8eb2-a3e2cec051f0', join(f.dev, 'missing-folder'));
  expect((await call(unverified, msg({ operation: 'bind' }))).body.code).toBe('MANAGED_SESSION_PROJECT_CONFLICT');
  expect(Bun.spawnSync(['git', 'init', '-q', appFolder]).success).toBe(true);
  initializeProjectMemory({folderPath:appFolder,projectName:'nested project',autoBackup:false});
  writeFileSync(join(f.data, 'ports.json'), JSON.stringify([...f.ports, {id:'nested-project',name:'nested project',folderPath:appFolder}]));
  expect((await call(a, { action: 'managed-sessions' })).body.selfSessionNumber).toBeUndefined();
  expect((await call(a, msg({ operation: 'inbox' }))).body.code).toBe('MANAGED_SESSION_PROJECT_CONFLICT');
  expect(f.launches()).toEqual([]);
}, 45_000);

// T2 phase 1. One AI conversation has two numbers: its app conversation's row, and its AgentsToZ tool connection's
// message inbox (selfSessionNumber). An MCP that predates connection identification sends no instance header, so it
// never sees inbox rows, and looking an inbox number up only answered "not found". The host now says what happened.
test('a header-less managed_sessions caller is told its tool connection predates identification, and an inbox number is named without its owner', async () => {
  const f = await fixture();
  const appFolder = join(f.dev, 'editor-workspace');
  mkdirSync(appFolder);
  const instance = 'd49207b1-bb82-4fbb-9a70-fe90a33679f9';
  const a = managedMcpHeaders(instance, appFolder, 'Arbitrary MCP Editor');
  const call = async (headers: Record<string, string>, body: Record<string, unknown>) => {
    const response = await fetch(f.baseUrl + '/api/agentstoz-use/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [CONTROL_PROFILE_HEADER]: f.access.token, ...headers },
      body: JSON.stringify({ controllerPortId: CONTROL_PROFILE_CONTROLLER, ...body }),
    });
    return { status: response.status, body: await response.json() as any };
  };
  const dev = { portId: 'dev-project', action: 'managed-sessions' };
  const listed = await call(a, dev);
  const inbox = listed.body.selfSessionNumber;
  expect(inbox).toMatch(/^atzs_[a-f0-9]{32}$/);
  // The listing alone explains selfSessionNumber; an identified connection gets no legacy note.
  expect(listed.body.selfSessionNumberNote).toContain('message inbox');
  expect(listed.body.selfSessionNumberNote).toContain('not your app conversation');
  expect(listed.body.connection).toBeUndefined();
  // Message operations also return selfSessionNumber, but repeat no note on every poll.
  const polled = await call(a, { portId: 'dev-project', action: 'managed-session-message', managedSessionMessage: { operation: 'inbox' } });
  expect(polled.body.selfSessionNumber).toBe(inbox);
  expect(polled.body.selfSessionNumberNote).toBeUndefined();

  const legacy = await call({}, dev);
  expect(legacy.status).toBe(200);
  expect(legacy.body.connection).toEqual({ identified: false, note: expect.stringContaining('predates connection identification') });
  expect(legacy.body.connection.note).toContain('open a new conversation or restart this AI session');
  expect(legacy.body.selfSessionNumberNote).toBeUndefined();
  // A discovery read is not a legacy client.
  expect((await call({ [MANAGED_SESSION_DISCOVERY_HEADER]: '1' }, dev)).body.connection).toBeUndefined();

  // The legacy lookup of that inbox number: same code and status, with what the number is and the restart note first.
  const lookup = await call({}, { ...dev, managedSessionNumber: inbox });
  expect(lookup.status).toBe(404);
  expect(lookup.body).toMatchObject({ code: 'AGENTSTOZ_MANAGED_SESSION_NOT_FOUND', numberKind: 'ai-tool-inbox', inboxTitle: 'Arbitrary MCP Editor' });
  expect(lookup.body.connection).toEqual(legacy.body.connection);
  expect(lookup.body.inboxProjectId).toBeUndefined();
  expect(lookup.body.error).toContain('메시지함');
  expect(lookup.body.error.indexOf('다시 시작')).toBeLessThan(lookup.body.error.indexOf('메시지함 번호'));
  for (const hidden of [instance, f.home, appFolder]) expect(JSON.stringify(lookup.body)).not.toContain(hidden);

  // Under the OPS target the same number names the project it belongs to.
  const ops = await call(a, { target: 'ops', action: 'managed-sessions', managedSessionNumber: inbox });
  expect(ops.status).toBe(404);
  expect(ops.body).toMatchObject({ code: 'AGENTSTOZ_MANAGED_SESSION_NOT_FOUND', numberKind: 'ai-tool-inbox', inboxTitle: 'Arbitrary MCP Editor',
    inboxProjectId: 'dev-project', inboxProjectName: 'dev-project' });
  expect(ops.body.connection).toBeUndefined();
  for (const hidden of [instance, f.home, appFolder]) expect(JSON.stringify(ops.body)).not.toContain(hidden);

  // A number nobody holds keeps the plain answer.
  const random = await call(a, { ...dev, managedSessionNumber: 'atzs_' + '0'.repeat(32) });
  expect(random.status).toBe(404);
  expect(random.body.code).toBe('AGENTSTOZ_MANAGED_SESSION_NOT_FOUND');
  expect(random.body.numberKind).toBeUndefined();
  expect(random.body.connection).toBeUndefined();
  expect(f.launches()).toEqual([]);
}, 45_000);

test('Dot management is local-only and a revoked setup command cannot read the real fixture host', async () => {
  const f = await fixture();
  const endpoint = f.baseUrl + '/api/control-profile/dot-local';
  const manage = async (operation: string, revision?: string) => {
    const response = await fetch(endpoint, {method: 'POST', headers: {Origin: 'tauri://localhost', 'Content-Type':'application/json'},
      body: JSON.stringify({operation, revision})});
    expect(response.headers.get('cache-control')).toContain('no-store');
    if (!response.ok) throw Error('Dot management returned ' + response.status);
    return await response.json() as {success: true; dot: DotLocalStatus};
  };
  const denied = await fetch(endpoint, {method: 'POST', body: '{"operation":"status"}'});
  expect(denied.status).toBe(403);
  const first = await manage('status');
  expect(first.dot.state).toBe('off');
  const launcher = join(f.home, '.agentstoz/bin/agentstoz-use-mcp');
  mkdirSync(join(f.home,'.agentstoz/bin'), {recursive:true});
  writeFileSync(launcher, '#!/bin/sh\nexec "$DOT_TEST_BUN" "$DOT_TEST_SERVER" "$@"\n', {mode: 0o700});
  const start = await manage('connect', first.dot.revision);
  expect(start.dot.state).toBe('pending');
  const command = start.dot.setup?.split('\n')[1] ?? '';
  expect(command).toMatch(/^cd \/ && "\$HOME\/.agentstoz\/bin\/agentstoz-use-mcp" dot [0-9a-f-]{36}$/);
  async function query() {
    const proc = Bun.spawn(['sh', '-c', command], {cwd: '/', stdin:'ignore', stdout:'pipe', stderr:'pipe',
      env: {...process.env, HOME:f.home, APP_DATA_DIR:f.data, DOT_TEST_BUN:process.execPath,
        DOT_TEST_SERVER:join(import.meta.dir, '../agentstoz-use-mcp-server.ts'), AGENTSTOZ_USE_ENDPOINT:f.baseUrl+'/api/agentstoz-use/action'}});
    const [exit, output] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
    return {exit, ...JSON.parse(output)};
  }
  expect(await query()).toMatchObject({success:true, exit:0});
  expect((await manage('status')).dot.state).toBe('verified');
  expect((await manage('disconnect', start.dot.revision)).dot.state).toBe('off');
  await expect(manage('connect', first.dot.revision)).rejects.toThrow('Dot management returned 409');
  expect(await query()).toEqual({success:false, code:'DOT_DISCONNECTED', exit:1});
  expect((await f.call('get_control_profile')).profile.state).toBe('ready');
  expect(f.launches()).toEqual([]);
}, 30000);
