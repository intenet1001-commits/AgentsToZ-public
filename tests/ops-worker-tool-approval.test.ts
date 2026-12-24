import {afterEach,describe,expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AGENTSTOZ_USE_MCP_SERVER_NAME,AGENTSTOZ_USE_MCP_TOOLS} from '../agentstoz-use-mcp-server';
import {aiTerminalLaunchArgs} from '../src/aiTerminalLaunchArgs';
import {AiTerminalService} from '../src/aiTerminalService';
import {AGENTSTOZ_USE_MCP_SERVER,OPS_WORKER_PREAPPROVED_TOOLS,TEAM_MEMBER_PREAPPROVED_TOOLS,codexConfigDefinesAgentsToZUse,opsWorkerApprovalArgs,teamMemberApprovalArgs} from '../src/opsWorkerToolApproval';
import {createWorkroomTeamHost} from '../src/workroomTeamHost';

// 2026-10-31: an OPS task 3호 handed to 1호 sat at 「승인·확인 필요」 — the receiving Codex, started without the bypass,
// asked 「Allow the agentstoz_use MCP server to run tool …?」 at every AgentsToZ call. The person chose to pre-approve
// only the tools a handover needs, for that one worker launch.
const cleanup:(()=>Promise<unknown>)[]=[];afterEach(async()=>{for(const c of cleanup.splice(0).reverse())await c();});
const codexKey=(tool:string)=>`mcp_servers.agentstoz_use.tools.${tool}.approval_mode="approve"`;

describe('an OPS worker pre-approves only the AgentsToZ tools a handover needs',()=>{
  test('every listed tool is a real tool of the real server',()=>{
    expect(AGENTSTOZ_USE_MCP_SERVER).toBe(AGENTSTOZ_USE_MCP_SERVER_NAME);
    const names=new Set(AGENTSTOZ_USE_MCP_TOOLS.map(tool=>tool.name));
    for(const tool of OPS_WORKER_PREAPPROVED_TOOLS)expect(names.has(tool)).toBe(true);
    expect(new Set(OPS_WORKER_PREAPPROVED_TOOLS).size).toBe(OPS_WORKER_PREAPPROVED_TOOLS.length);
  });
  test('tools that answer prompts, leave the Mac or act for the person still ask',()=>{
    for(const tool of ['agentstoz_use_send_workroom_keys','agentstoz_use_submit_ops_request','agentstoz_use_computer_session','agentstoz_use_computer',
      'agentstoz_use_send_shared_shell_command','agentstoz_use_create_github_repository','agentstoz_use_register_existing_project',
      'agentstoz_use_create_team','agentstoz_use_service_operation','agentstoz_use_platform_cli','agentstoz_use_send_dialogue_message',
      'agentstoz_use_propose_control_memory','agentstoz_use_manage_common_memory','agentstoz_use_open_code_app',
      'agentstoz_use_create_mission','agentstoz_use_transition_mission','agentstoz_use_create_project'])
      expect((OPS_WORKER_PREAPPROVED_TOOLS as readonly string[]).includes(tool)).toBe(false);
  });
  // 2026-11-08: project work goes to a 업무 스레드, so listing the roots and opening the thread do not ask.
  // 2026-12-11 (cross-device governance row J, src/deviceReachPolicy.ts): creating a project is the receiving Mac
  // person's decision, so it asks again — as registering an existing folder and creating a GitHub repository always did.
  test('project work is handed to a 업무 스레드: listing roots and opening the thread do not ask; creating a project asks',()=>{
    for(const tool of ['agentstoz_use_list_workspace_roots','agentstoz_use_start_ops_thread'])
      expect((OPS_WORKER_PREAPPROVED_TOOLS as readonly string[]).includes(tool)).toBe(true);
    expect((OPS_WORKER_PREAPPROVED_TOOLS as readonly string[]).includes('agentstoz_use_create_project')).toBe(false);
    for(const ceo of [false,true])for(const agent of ['codex','claude'] as const)
      expect(opsWorkerApprovalArgs(agent,ceo).some(arg=>arg.includes('agentstoz_use_create_project'))).toBe(false);
    expect((OPS_WORKER_PREAPPROVED_TOOLS as readonly string[]).includes('agentstoz_use_get_ops_request_threads')).toBe(false);
  });
  test('Codex gets one per-tool override each; Claude one --allowedTools; Hermes and agy nothing',()=>{
    const codex=opsWorkerApprovalArgs('codex');
    expect(codex).toEqual(OPS_WORKER_PREAPPROVED_TOOLS.flatMap(tool=>['-c',codexKey(tool)]));
    // Never the whole server: 3호 measured that a per-tool key leaves every other tool asking.
    expect(codex.some(arg=>arg.includes('default_tools_approval_mode'))).toBe(false);
    expect(opsWorkerApprovalArgs('claude')).toEqual(['--allowedTools',OPS_WORKER_PREAPPROVED_TOOLS.map(tool=>`mcp__agentstoz_use__${tool}`).join(',')]);
    expect(opsWorkerApprovalArgs('hermes')).toEqual([]);expect(opsWorkerApprovalArgs('agy')).toEqual([]);
  });
  test('the launch keeps its normal policy and the prompt stays last',()=>{
    const args=aiTerminalLaunchArgs('codex','s','작업',false,null,null,false,null,null,true);
    expect(args.slice(args.indexOf('--ask-for-approval'),args.indexOf('--ask-for-approval')+4)).toEqual(['--ask-for-approval','on-request','--sandbox','workspace-write']);
    expect(args).toContain(codexKey('agentstoz_use_complete_ops_request'));
    expect(args).toContain(codexKey('agentstoz_use_list_missions'));
    expect(args.slice(-2)).toEqual(['--','작업']);
    const claude=aiTerminalLaunchArgs('claude','s','작업',false,null,null,false,null,null,true);
    expect(claude).toContain('--allowedTools');expect(claude.slice(-2)).toEqual(['--','작업']);
    expect(claude.slice(claude.indexOf('--permission-mode'),claude.indexOf('--permission-mode')+2)).toEqual(['--permission-mode','default']);
    // Not an OPS worker: byte-identical to before.
    expect(aiTerminalLaunchArgs('codex','s','작업',false,null,null,false,null,null,false)).toEqual(aiTerminalLaunchArgs('codex','s','작업'));
    // A bypass launch or a restricted (duty) launch never takes them.
    expect(aiTerminalLaunchArgs('codex','s','작업',true,null,null,false,null,null,true)).toEqual(aiTerminalLaunchArgs('codex','s','작업',true));
    const profile={tools:['Read'],permissionMode:'default',allowedTools:['Read'],disallowedTools:[]} as any;
    expect(aiTerminalLaunchArgs('claude','s','작업',false,null,profile,false,null,null,true)).toEqual(aiTerminalLaunchArgs('claude','s','작업',false,null,profile));
  });
});

describe('only this Mac’s OPS host can ask for it',()=>{
  function fixture(questionProbe = false, slowFirstProbe = false){
    const root=mkdtempSync(join(tmpdir(),'ops-worker-approval-')),launches:string[][]=[];
    const executable=questionProbe ? join(root,'fixture-codex') : '/fixture/codex';
    if(questionProbe) writeFileSync(executable, `#!/bin/sh
case "$*" in
  *mcp_servers.sample.enabled=false*) printf '%s' '[{"name":"agentstoz_use","enabled":true},{"name":"sample","enabled":false}]' ;;
  *) ${slowFirstProbe ? '/bin/sleep 3; ' : ''}printf '%s' '[{"name":"agentstoz_use","enabled":true},{"name":"sample","enabled":true}]' ;;
esac
`,{mode:0o700});
    const service=new AiTerminalService({resolveTarget:async()=>({cwd:root}),executable:()=>executable,
      effortHelperMcpCommand:()=>'/fixture/agentstoz-mcp',codexHookTrustSupported:async()=>false,
      spawn:(args,options:any)=>{launches.push(args);let exit!:(n:number)=>void;const exited=new Promise<number>(r=>{exit=r;});
        queueMicrotask(()=>options.terminal.data(null,new TextEncoder().encode('› ')));
        return {pid:700002,exited,kill:()=>exit(143),terminal:{write:(text:string)=>Buffer.byteLength(text),resize(){},close(){exit(0);}}} as any;}});
    cleanup.push(async()=>{await service.shutdown();rmSync(root,{recursive:true,force:true});});
    const start=(extra:Record<string,unknown>={},options:Record<string,unknown>={opsWorker:true},authority?:any)=>service.perform({operation:'start',requestId:crypto.randomUUID(),
      targetId:'project-ops-worker-01',agent:'codex',prompt:'다른 기기의 작업',cols:100,rows:28,bypassPermissions:false,...extra},authority,options as any);
    return {launches,start};
  }
  test('the host start carries the per-tool approvals; an ordinary start does not',async()=>{
    const f=fixture();
    await f.start();expect(f.launches[0]).toContain(codexKey('agentstoz_use_start_workroom_session'));
    await f.start({},{});expect(f.launches[1]!.some(arg=>arg.includes('approval_mode="approve"'))).toBe(false);
  });
  test('a slow Codex tool listing still reaches the restricted profile through the normal terminal entry point', async () => {
    if (process.platform === 'win32') return;
    const f = fixture(true, true);
    await f.start({}, {opsWorker: 'question'});
    expect(f.launches[0]).toContain('features.shell_tool=false');
    expect(f.launches[0]).toContain('features.apps=false');
    expect(f.launches[0]).toContain('mcp_servers.sample.enabled=false');
    expect(f.launches[0]).toContain('read-only');
    expect(f.launches[0]).toContain('never');
    expect(f.launches[0]).not.toContain(codexKey('agentstoz_use_start_workroom_session'));
    const claude = aiTerminalLaunchArgs('claude','s','질문',false,null,null,false,null,null,'question');
    expect(claude).toContain('--restricted');
    expect(claude.slice(claude.indexOf('--tools'),claude.indexOf('--tools')+4)).toEqual(['--tools','','--permission-mode','dontAsk']);
    expect(() => aiTerminalLaunchArgs('hermes','s','질문',false,null,null,false,null,null,'question')).toThrow();
  }, 12_000);
  // 2026-12-06: Vooy asked 1호 one question and read 「알 수 없음」 nine times. The OPS host started the question worker
  // with skipCorrections, which the service accepts only for a host submission, so every external question threw before
  // its CLI ran and the receipt could only say the start was unconfirmed.
  test('an external question worker starts with options a start accepts', async () => {
    if (process.platform === 'win32') return;
    const source=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
    const host=source.slice(source.indexOf('const opsRequestHost:'),source.indexOf('const opsRequestDispatchDeps='));
    expect(host).toContain("...(access===OPS_EXTERNAL_QUESTION_ACCESS?{opsWorker:'question' as const}:{}),");
    expect(host.match(/^\s*\.\.\.\(access===OPS_EXTERNAL_QUESTION_ACCESS[^\n]*$/m)?.[0]).not.toContain('skipCorrections');
    const f = fixture(true);
    await expect(f.start({}, {opsWorker: 'question', skipCorrections: true})).rejects.toThrow('교정 문맥 생략');
    expect(f.launches).toEqual([]);
    await f.start({}, {opsWorker: 'question'});
    expect(f.launches).toHaveLength(1);
    expect(f.launches[0]).toContain('features.shell_tool=false');
  });
  test('the OPS host starts its worker with it and without the bypass',()=>{
    const source=readFileSync(join(import.meta.dir,'..','api-server.ts'),'utf8');
    const host=source.slice(source.indexOf('const opsRequestHost:'),source.indexOf('const opsRequestDispatchDeps='));
    // taskText (the task as sent, for 「에포트 자동」) never reaches the wire request either (tests/ops-effort-task-text.test.ts).
    expect(host.includes('const {origin,taskText,access,...launch}=input;')).toBe(true);
    expect(host.includes("aiTerminalService.perform({operation:'start',...launch,cols:100,rows:28,bypassPermissions:false},undefined,{opsWorker:true")).toBe(true);
    expect(source.match(/opsWorker:true/g)?.length).toBe(1);
  });
  test('a remote caller or a bypass launch cannot ask for it',async()=>{
    const f=fixture();
    await expect(f.start({bypassPermissions:true})).rejects.toThrow('OPS 작업 도구 허용');
    const remote={owner:'remote-device-01',targets:new Set(['project-ops-worker-01']),deviceConsentActive:()=>true};
    await expect(f.start({},{opsWorker:true},remote)).rejects.toThrow('OPS 작업 도구 허용');
    expect(f.launches).toEqual([]);
  });
});

// 2026-12-06, real Teams check on 1호: a fresh Claude member stopped at 「Allow the agentstoz_use MCP server to run tool
// agentstoz_use_report_team_task?」 and the team waited for a person. The person had asked (2026-11-29) that only the Teams
// completion report run without an approval window.
describe('a team member pre-approves only its completion report',()=>{
  test('exactly the report tool, a real tool of the real server; Hermes and agy keep their prompts',()=>{
    expect([...TEAM_MEMBER_PREAPPROVED_TOOLS]).toEqual(['agentstoz_use_report_team_task']);
    const names=new Set(AGENTSTOZ_USE_MCP_TOOLS.map(tool=>tool.name));
    for(const tool of TEAM_MEMBER_PREAPPROVED_TOOLS)expect(names.has(tool)).toBe(true);
    expect(teamMemberApprovalArgs('codex')).toEqual(['-c',codexKey('agentstoz_use_report_team_task')]);
    expect(teamMemberApprovalArgs('claude')).toEqual(['--allowedTools','mcp__agentstoz_use__agentstoz_use_report_team_task']);
    expect(teamMemberApprovalArgs('hermes')).toEqual([]);expect(teamMemberApprovalArgs('agy')).toEqual([]);
    // The OPS worker's own list is unchanged by it.
    expect((OPS_WORKER_PREAPPROVED_TOOLS as readonly string[]).includes('agentstoz_use_report_team_task')).toBe(false);
  });
  test('the launch keeps its normal policy; a bypass or restricted launch takes nothing',()=>{
    const claude=aiTerminalLaunchArgs('claude','s','작업',false,null,null,false,null,null,'team-member');
    expect(claude.slice(claude.indexOf('--allowedTools'),claude.indexOf('--allowedTools')+2)).toEqual(['--allowedTools','mcp__agentstoz_use__agentstoz_use_report_team_task']);
    expect(claude.slice(claude.indexOf('--permission-mode'),claude.indexOf('--permission-mode')+2)).toEqual(['--permission-mode','default']);
    expect(claude.slice(-2)).toEqual(['--','작업']);
    const codex=aiTerminalLaunchArgs('codex','s','작업',false,null,null,false,null,null,'team-member');
    expect(codex.filter(arg=>arg.includes('approval_mode="approve"'))).toEqual([codexKey('agentstoz_use_report_team_task')]);
    expect(codex.slice(codex.indexOf('--ask-for-approval'),codex.indexOf('--ask-for-approval')+4)).toEqual(['--ask-for-approval','on-request','--sandbox','workspace-write']);
    expect(aiTerminalLaunchArgs('claude','s','작업',true,null,null,false,null,null,'team-member')).toEqual(aiTerminalLaunchArgs('claude','s','작업',true));
    expect(aiTerminalLaunchArgs('codex','s','작업',true,null,null,false,null,null,'team-member')).toEqual(aiTerminalLaunchArgs('codex','s','작업',true));
    const profile={tools:['Read'],permissionMode:'default',allowedTools:['Read'],disallowedTools:[]} as any;
    expect(aiTerminalLaunchArgs('claude','s','작업',false,null,profile,false,null,null,'team-member')).toEqual(aiTerminalLaunchArgs('claude','s','작업',false,null,profile));
  });
  const SERVER_TOML='[mcp_servers.agentstoz_use]\ncommand = "/fixture/agentstoz-mcp"\n';
  function codexHome(root:string,name:string,toml:string|null){
    const home=join(root,name);mkdirSync(home,{recursive:true});if(toml!==null)writeFileSync(join(home,'config.toml'),toml);return home;
  }
  // A hermetic CODEX_HOME: never this Mac's own ~/.codex. `account` stands in for an added CLI account: `toml` is its own
  // config.toml; `linkHost` is a shared-setup account, whose config.toml is a link to this Mac's (src/cliAccountSetup.ts).
  function memberFixture(hostToml:string|null=SERVER_TOML,account?:{toml:string|null}|{linkHost:true}){
    const root=mkdtempSync(join(tmpdir(),'team-member-approval-')),launches:string[][]=[];
    const hostHome=codexHome(root,'host-codex',hostToml),env={...process.env,CODEX_HOME:hostHome};
    const accountHome=!account?null:codexHome(root,'account-codex','linkHost' in account?null:account.toml);
    if(account&&'linkHost' in account)symlinkSync(join(hostHome,'config.toml'),join(accountHome!,'config.toml'));
    const accounts=account?{launch:async(_target:string,_agent:string,_id:string|undefined,base:Record<string,string|undefined>)=>({accountId:'acct_fixture_own_setup',
      label:'fixture',env:{...base,CODEX_HOME:accountHome!},args:[]}),validateLaunch(){},store:{selected:()=>'acct_fixture_own_setup'}}:undefined;
    const service=new AiTerminalService({resolveTarget:async()=>({cwd:root}),executable:()=>'/fixture/agent',codexHookTrustSupported:async()=>false,env,
      ...(accounts?{accounts:accounts as any}:{}),
      spawn:(args,options:any)=>{launches.push(args);let exit!:(n:number)=>void;const exited=new Promise<number>(r=>{exit=r;});
        queueMicrotask(()=>options.terminal.data(null,new TextEncoder().encode('› ')));
        return {pid:700003,exited,kill:()=>exit(143),terminal:{write:(text:string)=>Buffer.byteLength(text),resize(){},close(){exit(0);}}} as any;}});
    cleanup.push(async()=>{await service.shutdown();rmSync(root,{recursive:true,force:true});});
    const host=createWorkroomTeamHost({terminal:service,gitPath:'fixture-git',resolveProject:async()=>{throw Error('not used');},targetCwd:async()=>null,
      ensureExclude:async()=>{},seedConfig(){},withLease:async(_p,_l,work)=>work()});
    const member=(agent:'claude'|'codex',extra:Record<string,unknown>={})=>host.start({requestId:crypto.randomUUID(),targetId:'fixture-project-1',agent,
      prompt:'팀원 작업',effort:{requestText:'팀원 작업'},reportPreapproved:true,...extra} as any);
    const start=(extra:Record<string,unknown>,options:Record<string,unknown>,authority?:any)=>service.perform({operation:'start',requestId:crypto.randomUUID(),
      targetId:'fixture-project-1',agent:'codex',prompt:'팀원 작업',cols:100,rows:28,...extra},authority,options as any);
    return {launches,member,start};
  }
  test('the team host starts a Claude or Codex member with it, and a bypass member without it',async()=>{
    const f=memberFixture();
    await f.member('claude');await f.member('codex');await f.member('codex',{bypassPermissions:true});
    expect(f.launches[0]).toContain('mcp__agentstoz_use__agentstoz_use_report_team_task');
    expect(f.launches[0]!.filter(arg=>arg.startsWith('mcp__'))).toEqual(['mcp__agentstoz_use__agentstoz_use_report_team_task']);
    expect(f.launches[1]!.filter(arg=>arg.includes('approval_mode="approve"'))).toEqual([codexKey('agentstoz_use_report_team_task')]);
    expect(f.launches[2]!.some(arg=>arg.includes('report_team_task'))).toBe(false);
    expect(f.launches[2]).toContain('--dangerously-bypass-approvals-and-sandbox');
    // The team did not read the connection as configured: the launch is the plain one, so a Codex without the server starts.
    await f.member('codex',{reportPreapproved:undefined});
    expect(f.launches[3]!.some(arg=>arg.includes('approval_mode="approve"'))).toBe(false);
  });
  test('a remote Teams start on this Mac carries it too; another caller cannot ask for it',async()=>{
    const f=memberFixture();
    await f.member('codex',{guard:{active:()=>true,beforeEffect:async()=>{}}});
    expect(f.launches[0]).toContain(codexKey('agentstoz_use_report_team_task'));
    const remote={owner:'remote-device-01',targets:new Set(['fixture-project-1']),deviceConsentActive:()=>true};
    await expect(f.start({},{opsWorker:'team-member'},remote)).rejects.toThrow('팀원 보고 도구 허용');
    await expect(f.start({bypassPermissions:true},{opsWorker:'team-member'})).rejects.toThrow('팀원 보고 도구 허용');
    await expect(f.start({agent:'hermes'},{opsWorker:'team-member'})).rejects.toThrow('팀원 보고 도구 허용');
    expect(f.launches).toHaveLength(1);
  });
  // Re-review 2026-12-06: a per-tool key for a server the launch's own config lacks stops Codex from starting
  // ("invalid transport", codex-cli 0.170) — also when only an added account's CODEX_HOME lacks it.
  test('a Codex member whose launch config lacks agentstoz_use starts without the key; Claude keeps its allowedTools',async()=>{
    const f=memberFixture('model = "fixture"\n');
    await f.member('codex');await f.member('claude');
    expect(f.launches[0]!.some(arg=>arg.includes('approval_mode="approve"'))).toBe(false);
    expect(f.launches[1]).toContain('mcp__agentstoz_use__agentstoz_use_report_team_task');
    // An own-setup account reads its own file, not this Mac's: without the server there, no key; with it, the key.
    const own=memberFixture(SERVER_TOML,{toml:'model = "fixture"\n'});
    await own.member('codex');
    expect(own.launches[0]!.some(arg=>arg.includes('approval_mode="approve"'))).toBe(false);
    const ownWithServer=memberFixture('model = "fixture"\n',{toml:SERVER_TOML});
    await ownWithServer.member('codex');
    expect(ownWithServer.launches[0]).toContain(codexKey('agentstoz_use_report_team_task'));
    // A shared-setup account follows its link to this Mac's config.toml, both ways.
    const shared=memberFixture(SERVER_TOML,{linkHost:true});
    await shared.member('codex');
    expect(shared.launches[0]).toContain(codexKey('agentstoz_use_report_team_task'));
    const sharedWithout=memberFixture('model = "fixture"\n',{linkHost:true});
    await sharedWithout.member('codex');
    expect(sharedWithout.launches[0]!.some(arg=>arg.includes('approval_mode="approve"'))).toBe(false);
  });
  test('the config check reads only a defined server, and anything it cannot read is false',()=>{
    const root=mkdtempSync(join(tmpdir(),'codex-config-check-'));cleanup.push(async()=>rmSync(root,{recursive:true,force:true}));
    const check=(toml:string|null)=>codexConfigDefinesAgentsToZUse(codexHome(root,crypto.randomUUID(),toml));
    expect(check(SERVER_TOML)).toBe(true);
    expect(check('[mcp_servers.agentstoz_use]\nurl = "http://127.0.0.1:9/mcp"\n')).toBe(true);
    expect(check('[mcp_servers.agentstoz_use.tools.agentstoz_use_report_team_task]\napproval_mode = "approve"\n')).toBe(false);
    expect(check('[mcp_servers.agentstoz]\ncommand = "/x"\n')).toBe(false);
    expect(check('[mcp_servers.agentstoz_use]\ncommand = ""\n')).toBe(false);
    expect(check('this is = = not toml')).toBe(false);
    expect(check(null)).toBe(false);
    // A link is followed; a broken one is false.
    const target=codexHome(root,'link-target',SERVER_TOML),linked=codexHome(root,'linked',null),broken=codexHome(root,'broken',null);
    symlinkSync(join(target,'config.toml'),join(linked,'config.toml'));symlinkSync(join(root,'missing.toml'),join(broken,'config.toml'));
    expect(codexConfigDefinesAgentsToZUse(linked)).toBe(true);
    expect(codexConfigDefinesAgentsToZUse(broken)).toBe(false);
  });
});
