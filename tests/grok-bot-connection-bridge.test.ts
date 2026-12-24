import {afterEach, describe, expect, test} from 'bun:test';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {AGENTSTOZ_CALL_RECEIPTS_FILE} from '../src/agentstozCallReceipts';
import {GROK_BOT_BUNDLE_ID, grokBotSetupMessage} from '../src/grokBotConnection';
import {startTestApiServer} from './startTestApiServer';
import {WORKROOM_ACTIVITY_SAMPLE_MS,WORKROOM_STARTING_IDLE_QUIET_MS} from '../src/aiTerminalActivity';

/**
 * The Grok Bot bridge end to end, against this checkout (2026-11-08): the real API in an isolated HOME and app-data
 * folder, a launcher at the fixed path that runs this checkout's MCP server, and the exact check command the setup
 * message hands the Bot — run by `sh` from `/`, the way 「이 컴퓨터에서 실행」 runs it. Grok Bot itself is not driven and
 * nothing under ~/.grokbot is read or written; the real app's receipts file is never the target (APP_DATA_DIR is a
 * temporary folder). `connect` is not called — it would overwrite the clipboard and open Grok Bot.
 */
const root = join(import.meta.dir, '..');
const dirs: string[] = [], children: Bun.Subprocess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) { child.kill(); await child.exited; }
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});

async function fixture({bundled = false, projects = false, withProject = false} = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'grok-bridge-'))); dirs.push(home);
  const data = join(home, 'app-data');
  mkdirSync(data);
  const registered = ['Grok fixture', 'Other fixture'].map((name, index) => ({
    id: `grok-project-${index}`, name, folderPath: join(home, `project-${index}`),
  }));
  if (projects) {
    const bin = join(home, '.local', 'bin');
    mkdirSync(bin, {recursive: true});
    writeFileSync(join(bin, 'codex'), `#!/bin/sh
stty -echo
printf 'READY\\n'
while IFS= read -r line; do printf 'REPLY:%s\\n' "$line"; done
`, {mode: 0o755});
    const capturedAt = new Date().toISOString();
    const rolloutDir = join(home, '.codex', 'sessions', ...capturedAt.slice(0, 10).split('-'));
    const claudeDir = join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions', crypto.randomUUID(), crypto.randomUUID());
    mkdirSync(rolloutDir, {recursive: true});
    mkdirSync(claudeDir, {recursive: true});
    for (const project of registered) {
      mkdirSync(project.folderPath);
      const subfolder = join(project.folderPath, 'subfolder');
      mkdirSync(subfolder);
      const sessionId = `local_${crypto.randomUUID()}`;
      writeFileSync(join(claudeDir, `${sessionId}.json`), JSON.stringify({
        sessionId, cliSessionId: crypto.randomUUID(), cwd: project.folderPath, title: project.name,
        model: 'claude-sonnet-5-5', effort: 'medium', isArchived: false, lastActivityAt: Date.now(),
        completedTurns: 1, lastAssistantUuid: crypto.randomUUID(),
      }));
      const id = crypto.randomUUID();
      const rollout = [
        {type: 'session_meta', payload: {id, cwd: subfolder, source: 'cli', timestamp: capturedAt}},
        {type: 'event_msg', payload: {type: 'token_count', info: {last_token_usage: {total_tokens: 12}, model_context_window: 100}}},
      ];
      writeFileSync(join(rolloutDir, `rollout-${id}.jsonl`), rollout.map(row => JSON.stringify({...row, timestamp: capturedAt})).join('\n') + '\n');
    }
  }
  writeFileSync(join(data, 'ports.json'), JSON.stringify(projects ? registered : []));
  if(withProject){
    const project=join(home,'test-project'),other=join(home,'other-project'),bin=join(home,'.local','bin');
    mkdirSync(project);mkdirSync(other);mkdirSync(bin,{recursive:true});
    writeFileSync(join(data,'ports.json'),JSON.stringify([
      {id:'test-project',name:'Test Project',folderPath:project},{id:'other-project',name:'Other Project',folderPath:other},
    ]));
    const executable=join(bin,'codex');
    writeFileSync(executable,`#!/usr/bin/python3
import os, select, sys, tty
if not os.isatty(0): sys.exit(0)
tty.setraw(0)
os.write(1, 'READY\\r\\n› '.encode())
line = b''
working = False
while True:
    readable, _, _ = select.select([0], [], [], 0.25 if working else None)
    if not readable:
        os.write(1, b'.')
        continue
    key = os.read(0, 1)
    if not key: break
    if key == b'\\x1b':
        working = False
        os.write(1, b'\\r\\nINTERRUPTED\\r\\n' + '› '.encode())
    elif key == b'\\r':
        working = True
        os.write(1, b'\\r\\nGOT:' + line + b'\\r\\nWorking (esc to interrupt)\\r\\n')
        line = b''
    else: line += key
`,{mode:0o755});
  }
  writeFileSync(join(data, 'portal.json'), JSON.stringify({deviceName: '아젠투지 시험'}));
  // The fixed launcher every AI uses, pointing at this checkout (an installed app points it at its bundled binary).
  const launcher = join(home, '.agentstoz', 'bin', 'agentstoz-use-mcp');
  const executable = bundled ? join(home, 'bundled-agentstoz-use-mcp') : launcher;
  mkdirSync(join(home, '.agentstoz', 'bin'), {recursive: true});
  writeFileSync(executable, `#!/bin/sh\nexec '${process.execPath}' '${join(root, 'agentstoz-use-mcp-server.ts')}' "$@"\n`);
  chmodSync(executable, 0o755);
  // A stand-in Grok Bot under ~/Applications with the real bundle id (only its Info.plist is read).
  const contents = join(home, 'Applications', 'Grok Bot.app', 'Contents');
  mkdirSync(contents, {recursive: true});
  writeFileSync(join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${GROK_BOT_BUNDLE_ID}</string></dict></plist>
`);
  const env = {...process.env, HOME: home, APP_DATA_DIR: data, NODE_ENV: 'test', AGENTSTOZ_USE_MCP_PATH: executable,
    ...(bundled ? {PORTMGR_BUNDLED_SIDECAR: '1', PORTMGR_AGENT_RUNTIME_CAPABILITY: 'grok-bundle-fixture-capability-only'} : {}),
    AGENTSTOZ_SKIP_CONTROL_BOOTSTRAP: '1', AGENTSTOZ_SKIP_OUTPUT_STYLE_SYNC: '1', AGENTSTOZ_SKIP_HERMES_SYNC: '1'};
  const {baseUrl, child} = await startTestApiServer({cwd: root, env, entrypoint: 'tests/fixtures/agentstoz-use-api.ts'}); children.push(child);
  if (!bundled) {
    const prepared = await (await fetch(`${baseUrl}/api/control-profile/prepare`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'})).json() as any;
    expect(prepared.profile.state).toBe('ready');
  }
  // What the Bot's shell has: this Mac's HOME and app data; the endpoint is the isolated API instead of 3001.
  const botEnv = {PATH: '/usr/bin:/bin', HOME: home, APP_DATA_DIR: data, AGENTSTOZ_USE_ENDPOINT: `${baseUrl}/api/agentstoz-use/action`};
  const shell = async (command: string) => {
    const proc = Bun.spawn(['/bin/sh', '-c', command], {cwd: home, env: botEnv, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe'});
    const timer = setTimeout(() => proc.kill(), 30_000);
    const [stdout, stderr, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    clearTimeout(timer);
    return {stdout, stderr, exit};
  };
  const status = async () => ((await (await fetch(`${baseUrl}/api/control-profile/grok-bot`)).json()) as any).grokBot;
  return {home, data, launcher, shell, status, baseUrl};
}

describe.skipIf(process.platform !== 'darwin')('Grok Bot bridge end to end (this checkout, isolated app data)', () => {
  test('the one-shot launcher finds external sessions and delivers an instruction once to an exact registered Workroom', async () => {
    const f = await fixture({projects: true});
    const call = async (tool: string, args: object) => {
      const result = await f.shell(`cd / && '${f.launcher}' call --client grok-bot ${tool} '${JSON.stringify(args)}'`);
      return { exit: result.exit, reply: JSON.parse(result.stdout) };
    };
    const projects = await call('agentstoz_use_list_projects', {});
    expect(projects).toMatchObject({exit: 0, reply: {effect: 'read-only', projects: [
      {projectId: 'grok-project-0', projectName: 'Grok fixture'},
      {projectId: 'grok-project-1', projectName: 'Other fixture'},
    ]}});
    expect(JSON.stringify(projects.reply)).not.toContain(f.home);
    const location = await call('agentstoz_use_find_project_devices', {projectName: 'grok  Fixture'});
    expect(location).toMatchObject({exit: 0, reply: {effect: 'read-only',
      local: {state: 'checked', projects: [{projectId: 'grok-project-0', name: 'Grok fixture'}]},
      directory: 'unavailable', allChecked: false, devices: [],
    }});
    expect(JSON.stringify(location.reply)).not.toContain(f.home);
    const resolved = await call('agentstoz_use_resolve_target', {targetAlias: 'Grok fixture'});
    expect(resolved.reply.resolution.projectId).toBe('grok-project-0');
    const portId = resolved.reply.resolution.projectId;
    const listed = await call('agentstoz_use_managed_sessions', {portId});
    expect(listed.exit).toBe(0);
    expect(listed.reply).not.toHaveProperty('selfSessionNumber');
    expect(listed.reply.sessions.map((row: {agent: string}) => row.agent).sort()).toEqual(['claude', 'codex']);
    expect(JSON.stringify(listed.reply)).not.toContain(f.home);
    for (const external of listed.reply.sessions) {
      expect(external.route.surface).toBe('observed');
      const exact = await call('agentstoz_use_managed_sessions', {portId, sessionNumber: external.sessionNumber});
      expect(exact.reply.sessions).toEqual([external]);
      const other = await call('agentstoz_use_managed_sessions', {portId: 'grok-project-1', sessionNumber: external.sessionNumber});
      expect(other).toMatchObject({exit: 1, reply: {success: false, data: {code: 'AGENTSTOZ_MANAGED_SESSION_NOT_FOUND'}}});
    }
    const bind = await call('agentstoz_use_managed_session_message', {portId, operation: 'bind'});
    expect(bind).toMatchObject({exit: 1, reply: {success: false, data: {code: 'MANAGED_SESSION_CONNECTION_REQUIRED'}}});
    const open = await call('agentstoz_use_open_dashboard', {portId});
    expect(open.reply).toMatchObject({success: true, projectId: portId, focusRequested: true, navigationConfirmed: false});
    expect(readFileSync(join(f.home, 'dashboard-opens.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);

    const started = await call('agentstoz_use_start_workroom_session', {
      portId, agent: 'codex', surface: 'internal', foreground: false, requestId: crypto.randomUUID(),
    });
    expect(started.reply).toMatchObject({success: true, session: {targetId: portId, agent: 'codex'}});
    const sessionId = started.reply.session.id;
    try {
      const current = await call('agentstoz_use_managed_sessions', {portId});
      const room = current.reply.sessions.find((row: {route: {surface: string}}) => row.route.surface === 'workroom');
      expect(room.route.sessionId).toBe(sessionId);
      const resolvedRoom = await call('agentstoz_use_managed_sessions', {portId, sessionNumber: room.sessionNumber});
      expect(resolvedRoom.reply.sessions).toEqual([room]);
      const request = {portId, sessionId, requestId: crypto.randomUUID(), instruction: 'Grok fixture check'};
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const sent = await call('agentstoz_use_send_workroom_instruction', request);
        expect(sent.reply).toMatchObject({success: true});
      }
      const waited = await call('agentstoz_use_wait_workroom_session', {portId, sessionId, idleMs: 1000, timeoutMs: 8000});
      expect(waited.reply.text.match(/REPLY:Grok fixture check/g)).toHaveLength(1);
    } finally {
      await call('agentstoz_use_close_workroom_session', {portId, sessionId});
    }
  }, 120_000);

  test('one-shot follow-up resolves an existing external app and cannot act without its Control approval', async () => {
    const f=await fixture({projects:true});
    expect(await f.status()).toMatchObject({state:'ready',projectTools:{
      localSessions:true, workroomFollowup:true, externalFollowup:true, remoteProjects:true, remoteOps:true,
    }});
    const call=async(tool:string,args:object)=>{
      const result=await f.shell(`cd / && '${f.launcher}' call --client grok-bot ${tool} '${JSON.stringify(args)}'`);
      return {exit:result.exit,reply:JSON.parse(result.stdout)};
    };
    const portId='grok-project-0';
    const listed=await call('agentstoz_use_managed_sessions',{portId});
    const external=listed.reply.sessions.find((row:{agent:string})=>row.agent==='claude');
    expect(external).toMatchObject({route:{surface:'observed'},canFollowUp:true,sendTool:'agentstoz_use_managed_session_followup'});
    expect(listed.reply.sessions.find((row:{agent:string})=>row.agent==='codex')).not.toHaveProperty('canFollowUp');

    const address={portId,sessionNumber:external.sessionNumber,requestId:crypto.randomUUID()};
    const result=()=>call('agentstoz_use_managed_session_followup',{operation:'result',...address,waitMs:1000});
    expect(await result()).toMatchObject({exit:1,reply:{data:{code:'MANAGED_SESSION_FOLLOWUP_NOT_FOUND'}}});
    const forbidden=await fetch(f.baseUrl+'/api/agentstoz-use/action',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:'managed-session-followup',controllerPortId:'agentstoz-control',
        portId,managedSessionFollowup:{operation:'send',sessionNumber:address.sessionNumber,requestId:address.requestId,text:'must not launch'}}),
    });
    expect(forbidden.status).toBe(403);

    const sent=await call('agentstoz_use_managed_session_followup',{operation:'send',...address,text:'Isolated native scope check'});
    expect(sent).toMatchObject({exit:0,reply:{receipt:{state:'submitting',accepted:false,sessionNumber:address.sessionNumber,requestId:address.requestId}}});
    let settled=await result();
    for(let step=0;step<8&&settled.reply.receipt?.state==='submitting';step++)settled=await result();
    expect(settled).toMatchObject({exit:0,reply:{receipt:{state:'blocked',accepted:false,requestId:address.requestId}}});
    expect(settled.reply.receipt).not.toHaveProperty('output');
    expect(await call('agentstoz_use_managed_session_followup',{operation:'result',...address,portId:'grok-project-1'}))
      .toMatchObject({exit:1,reply:{data:{code:'MANAGED_SESSION_FOLLOWUP_NOT_FOUND'}}});
    // The follow-up row is not the session action tool's to send. Its request ID answers there without a second send.
    const action=(args:object)=>call('agentstoz_use_managed_session_action',{portId,...args});
    expect(await action({operation:'status',sessionNumber:address.sessionNumber}))
      .toMatchObject({exit:0,reply:{sessions:[{instruct:false,sendTool:'agentstoz_use_managed_session_followup'}]}});
    expect(await action({operation:'instruct',sessionNumber:address.sessionNumber,requestId:address.requestId,instruction:'Isolated native scope check'}))
      .toMatchObject({exit:0,reply:{requestId:address.requestId,state:'not-sent',originalTool:'agentstoz_use_managed_session_followup'}});
  },30000);

  test('the Grok launcher finds, writes and interrupts an existing PTY without a replacement session',async()=>{
    const f=await fixture({withProject:true});
    const shellCall=async(name:string,args:object)=>{
      const result=await f.shell(`cd / && '${f.launcher}' call --client grok-bot agentstoz_use_${name} '${JSON.stringify(args)}'`);
      return JSON.parse(result.stdout);
    };
    const portId='test-project';
    const start=await shellCall('start_workroom_session',{portId,agent:'codex',surface:'internal',foreground:false,requestId:randomUUID()});
    expect(start).toMatchObject({success:true});
    const sessionId=start.session.id;
    const managed=(operation:string,extra:object={})=>shellCall('managed_session_action',{portId,operation,...extra});
    const listed=await managed('list');
    expect(listed).toMatchObject({success:true,sessions:[{agent:'codex',surface:'workroom',instruct:true,interrupt:true,
      sendTool:'agentstoz_use_managed_session_action'}]});
    const {sessionNumber}=listed.sessions[0];
    let status=await managed('status',{sessionNumber});
    // Eight 400ms sleeps could finish before the required five quiet seconds.
    // Allow startup plus the sampler tick without depending on shell call overhead.
    const idleBy=performance.now()+WORKROOM_STARTING_IDLE_QUIET_MS+3*WORKROOM_ACTIVITY_SAMPLE_MS;
    while(status.sessions?.[0]?.state!=='idle'&&performance.now()<idleBy){
      await Bun.sleep(400);status=await managed('status',{sessionNumber});
    }
    expect(status).toMatchObject({sessions:[{state:'idle'}]});
    const wrong=await shellCall('managed_session_action',{portId:'other-project',operation:'status',sessionNumber});
    expect(wrong).toMatchObject({success:false,data:{code:'AGENTSTOZ_MANAGED_SESSION_ACTION_REFUSED'}});
    const requestId=randomUUID();
    expect(await managed('instruct',{sessionNumber,requestId,instruction:'QA phrase'})).toMatchObject({state:'written'});
    expect(await managed('receipt',{requestId})).toMatchObject({state:'written'});
    expect(await managed('instruct',{sessionNumber,requestId,instruction:'QA phrase'})).toMatchObject({state:'written'});
    expect(await managed('status',{sessionNumber})).toMatchObject({sessions:[{state:'working'}]});
    expect(await managed('interrupt',{sessionNumber,requestId:randomUUID()})).toMatchObject({state:'interrupt-requested'});
    let read=await shellCall('read_workroom_session',{portId,sessionId});
    for(let attempt=0;!read.text?.includes('INTERRUPTED')&&attempt<6;attempt++){
      await Bun.sleep(150);read=await shellCall('read_workroom_session',{portId,sessionId});
    }
    expect(String(read.text).match(/GOT:QA phrase/g)).toHaveLength(1);
    expect(read.text).toContain('INTERRUPTED');
    expect((await managed('list')).sessions.map((row:{sessionNumber:string})=>row.sessionNumber)).toEqual([sessionNumber]);
    await shellCall('close_workroom_session',{portId,sessionId,requestId:randomUUID()});
  },90_000);
  test('reading Grok Bot status from the packaged API does not create or replace the shared launcher', async () => {
    const f = await fixture({bundled: true});
    // A packaged API can prepare the launcher during startup; remove only the disposable fixture's copy.
    rmSync(f.launcher, {force:true});
    expect(await f.status()).toMatchObject({state: 'ready'});
    expect(existsSync(f.launcher)).toBe(false);
    writeFileSync(f.launcher, 'untouched fixture launcher');
    expect(await f.status()).toMatchObject({state: 'ready'});
    expect(readFileSync(f.launcher, 'utf8')).toBe('untouched fixture launcher');
  }, 30_000);

  test('the pasted check runs, reports profile.state, and turns this Mac\'s line 「확인됨」; a later failure keeps it', async () => {
    const f = await fixture();
    expect(await f.status()).toMatchObject({state: 'ready', deviceName: '아젠투지 시험'});

    // The exact command line from the setup message, as the Bot's approval card would show it.
    const message = grokBotSetupMessage(f.launcher, '아젠투지 시험');
    const check = message.match(/cd \/ && '[^']+' call --client grok-bot agentstoz_use_get_control_profile '\{\}'/)?.[0];
    expect(check).toBe(`cd / && '${f.launcher}' call --client grok-bot agentstoz_use_get_control_profile '{}'`);
    const ok = await f.shell(check!);
    expect(ok.exit).toBe(0);
    const result = JSON.parse(ok.stdout);
    expect(result.success).toBe(true);
    expect(result.profile.state).toBe('ready');
    expect(result).not.toHaveProperty('state');

    const receipts = JSON.parse(readFileSync(join(f.data, AGENTSTOZ_CALL_RECEIPTS_FILE), 'utf8'));
    expect(Object.keys(receipts.clients)).toEqual(['grok-bot']);
    expect(receipts.clients['grok-bot']).toMatchObject({tool: 'agentstoz_use_get_control_profile', ok: true});
    const verified = await f.status();
    expect(verified).toMatchObject({state: 'verified', deviceName: '아젠투지 시험', lastCall: {tool: 'agentstoz_use_get_control_profile'}});
    expect(verified).not.toHaveProperty('lastFailure');

    // A tool error after that: exit 1 with the tool's JSON, and the line stays 「확인됨」 with the failure beside it.
    const failed = await f.shell(`cd / && '${f.launcher}' call --client grok-bot agentstoz_use_no_such_tool '{}'`);
    expect(failed.exit).toBe(1);
    expect(JSON.parse(failed.stdout).success).toBe(false);
    const after = await f.status();
    expect(after).toMatchObject({state: 'verified', lastCall: {tool: 'agentstoz_use_get_control_profile'}, lastFailure: {tool: 'agentstoz_use_no_such_tool'}});

    // A Bot that re-reads its skill keeps its label.
    const skill = await f.shell(`cd / && '${f.launcher}' skill --client grok-bot`);
    expect(skill.exit).toBe(0);
    expect(skill.stdout).toContain(`cd / && '${f.launcher}' call --client grok-bot <tool>`);
    // Nothing of Grok Bot's own was created by any of this.
    expect(existsSync(join(f.home, '.grokbot'))).toBe(false);
  }, 120_000);
});
